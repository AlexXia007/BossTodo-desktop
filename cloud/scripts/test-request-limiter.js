'use strict';
const assert = require('node:assert/strict');
const { createRequestLimiter } = require('../src/request-limiter');

let now = 1_000;
const limiter = createRequestLimiter({ clock: () => now, maxIpEntries: 4,
  sweepIntervalMs: 60_000, lanes: { '/v1/': { perIp: 3, perAccount: 2, maxAccounts: 3 },
    '/mcp': { perIp: 4, perAccount: 3, maxAccounts: 3 }, '*': { perIp: 3, perAccount: 2, maxAccounts: 3 } } });
try {
  assert.equal(limiter.admitIp('proxy-a', '/v1/account').allowed, true);
  assert.equal(limiter.admitIp('proxy-a', '/v1/account').allowed, true);
  assert.equal(limiter.admitIp('proxy-a', '/v1/account').allowed, true);
  const blockedApiIp = limiter.admitIp('proxy-a', '/v1/account');
  assert.equal(blockedApiIp.allowed, false);
  assert.equal(blockedApiIp.retryAfter, 60);
  assert.equal(limiter.admitIp('proxy-a', '/mcp').allowed, true, 'API and MCP IP windows are independent');
  const account = { accountId: 'account-a', clientId: 'boss-agent' };
  assert.equal(limiter.admitAccount(account, '/v1/account').allowed, true);
  assert.equal(limiter.admitAccount(account, '/v1/account').allowed, true);
  assert.equal(limiter.admitAccount(account, '/v1/account').allowed, false);
  assert.equal(limiter.admitAccount(account, '/mcp').allowed, true, 'API account traffic does not consume MCP quota');
  assert.equal(limiter.admitAccount({ accountId: 'account-a', clientId: 'other-agent' }, '/v1/account').allowed, true);
  now += 60_000;
  assert.equal(limiter.admitIp('proxy-a', '/v1/account').allowed, true, 'Expired IP window is replaced');
  assert.equal(limiter.admitAccount(account, '/v1/account').allowed, true, 'Expired account window is replaced');
  assert(limiter.snapshot().ipBuckets <= 4);
  assert(limiter.snapshot().accountBuckets <= 3);
  console.log('Request limiter passed: API/MCP isolation, per-account windows, boundary expiry and bounded maps');
} finally { limiter.close(); }
