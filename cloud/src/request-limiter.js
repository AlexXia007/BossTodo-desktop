'use strict';

const WINDOW_MS = 60_000;
const SWEEP_MS = 30_000;

function positiveLimit(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function createRequestLimiter({ lanes = {}, clock = Date.now, maxIpEntries = 20_000,
  sweepIntervalMs = SWEEP_MS } = {}) {
  const normalized = Object.fromEntries(Object.entries(lanes).map(([name, lane]) => [name, {
    perIp: positiveLimit(lane.perIp, 240),
    perAccount: positiveLimit(lane.perAccount, 240),
    maxAccounts: positiveLimit(lane.maxAccounts, 10_000)
  }]));
  const ipWindows = new Map();
  const accountWindows = new Map();

  function laneFor(route) {
    const value = String(route || '').split('?', 1)[0];
    if (value === '/mcp' || value.startsWith('/mcp/')) return '/mcp';
    if (value.startsWith('/v1/')) return '/v1/';
    return '*';
  }
  function expire(map, now) {
    for (const [key, value] of map) if (now >= value.resetAt) map.delete(key);
  }
  function bucketResult(bucket, now) {
    return bucket ? { allowed: true, bucket } : null;
  }
  function consume(map, key, limit, now, maxEntries) {
    let bucket = map.get(key);
    if (bucket && now >= bucket.resetAt) { map.delete(key); bucket = null; }
    if (bucket && bucket.count >= limit) return { allowed: false,
      retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
    if (!bucket) {
      if (map.size >= maxEntries) expire(map, now);
      if (map.size >= maxEntries) return { allowed: false, retryAfter: 60 };
      bucket = { count: 0, resetAt: now + WINDOW_MS };
    }
    bucket.count++;
    map.set(key, bucket);
    return { allowed: true };
  }
  function limitsFor(route) {
    const lane = laneFor(route);
    return { lane, limits: normalized[lane] || normalized['*'] || {
      perIp: 240, perAccount: 240, maxAccounts: 10_000
    } };
  }
  function admitIp(ipValue, route) {
    const { lane, limits } = limitsFor(route);
    const ip = String(ipValue || 'unknown').slice(0, 128);
    return { ...consume(ipWindows, `${lane}:${ip}`, limits.perIp, clock(), maxIpEntries), lane };
  }
  function admitAccount(principal, route) {
    const { lane, limits } = limitsFor(route);
    if (typeof principal?.accountId !== 'string' || !principal.accountId) return { allowed: true, lane };
    const client = typeof principal.clientId === 'string' ? principal.clientId : '';
    const key = `${lane}:${principal.accountId}\u0000${client}`;
    return { ...consume(accountWindows, key, limits.perAccount, clock(), limits.maxAccounts), lane };
  }
  const timer = setInterval(() => {
    const now = clock();
    expire(ipWindows, now);
    expire(accountWindows, now);
  }, positiveLimit(sweepIntervalMs, SWEEP_MS));
  timer.unref?.();
  return {
    admitIp, admitAccount,
    close: () => { clearInterval(timer); ipWindows.clear(); accountWindows.clear(); },
    snapshot: () => ({ ipBuckets: ipWindows.size, accountBuckets: accountWindows.size })
  };
}

module.exports = { createRequestLimiter };
