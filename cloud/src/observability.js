const crypto = require('node:crypto');

function escapeLabel(value) {
  return String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n');
}

class Metrics {
  constructor() {
    this.requests = new Map();
    this.errors = new Map();
    this.durations = new Map();
    this.syncDurations = new Map();
    this.gauges = new Map();
  }

  increment(map, key, initial) {
    const current = map.get(key) || initial;
    current.count += 1;
    map.set(key, current);
    return current;
  }

  observe({ method, route, statusCode, durationSeconds }) {
    const normalizedMethod = String(method || 'UNKNOWN').toUpperCase();
    const normalizedRoute = route || 'unmatched';
    const status = String(statusCode || 0);
    this.increment(this.requests, JSON.stringify([normalizedMethod, normalizedRoute, status]), { count: 0 });
    if (statusCode >= 400) {
      this.increment(this.errors, JSON.stringify([normalizedMethod, normalizedRoute, status]), { count: 0 });
    }
    const duration = this.increment(
      this.durations,
      JSON.stringify([normalizedMethod, normalizedRoute]),
      { count: 0, sum: 0 }
    );
    duration.sum += durationSeconds;
    if (normalizedRoute.includes('/sync/')) {
      const sync = this.increment(
        this.syncDurations,
        JSON.stringify([normalizedMethod, normalizedRoute, status]),
        { count: 0, sum: 0 }
      );
      sync.sum += durationSeconds;
    }
  }

  setGauge(name, value, help) {
    this.gauges.set(`bosstodo_${name}`, { value: Number(value) || 0, help });
  }

  render(ready) {
    const lines = [
      '# HELP bosstodo_ready Whether the service is ready to receive traffic.',
      '# TYPE bosstodo_ready gauge',
      `bosstodo_ready ${ready ? 1 : 0}`,
      '# HELP bosstodo_process_uptime_seconds Process uptime in seconds.',
      '# TYPE bosstodo_process_uptime_seconds gauge',
      `bosstodo_process_uptime_seconds ${process.uptime().toFixed(3)}`,
      '# HELP bosstodo_http_requests_total HTTP responses grouped only by route template, method and status.',
      '# TYPE bosstodo_http_requests_total counter'
    ];
    for (const [key, value] of this.requests) {
      const [method, route, status] = JSON.parse(key);
      lines.push(`bosstodo_http_requests_total{method="${escapeLabel(method)}",route="${escapeLabel(route)}",status="${status}"} ${value.count}`);
    }
    lines.push(
      '# HELP bosstodo_http_errors_total HTTP error responses grouped only by route template, method and status.',
      '# TYPE bosstodo_http_errors_total counter'
    );
    for (const [key, value] of this.errors) {
      const [method, route, status] = JSON.parse(key);
      lines.push(`bosstodo_http_errors_total{method="${escapeLabel(method)}",route="${escapeLabel(route)}",status="${status}"} ${value.count}`);
    }
    lines.push(
      '# HELP bosstodo_http_request_duration_seconds HTTP request duration without request bodies or account identifiers.',
      '# TYPE bosstodo_http_request_duration_seconds summary'
    );
    for (const [key, value] of this.durations) {
      const [method, route] = JSON.parse(key);
      const labels = `method="${escapeLabel(method)}",route="${escapeLabel(route)}"`;
      lines.push(`bosstodo_http_request_duration_seconds_count{${labels}} ${value.count}`);
      lines.push(`bosstodo_http_request_duration_seconds_sum{${labels}} ${value.sum.toFixed(6)}`);
    }
    lines.push(
      '# HELP bosstodo_sync_request_duration_seconds Synchronization request duration without user content.',
      '# TYPE bosstodo_sync_request_duration_seconds summary'
    );
    for (const [key, value] of this.syncDurations) {
      const [method, route, status] = JSON.parse(key);
      const labels = `method="${escapeLabel(method)}",route="${escapeLabel(route)}",status="${status}"`;
      lines.push(`bosstodo_sync_request_duration_seconds_count{${labels}} ${value.count}`);
      lines.push(`bosstodo_sync_request_duration_seconds_sum{${labels}} ${value.sum.toFixed(6)}`);
    }
    for (const [name, gauge] of this.gauges) {
      lines.push(`# HELP ${name} ${gauge.help}`, `# TYPE ${name} gauge`, `${name} ${gauge.value}`);
    }
    return `${lines.join('\n')}\n`;
  }
}

function createOperations({ pool, jwksUrl, metricsToken, requiredTables, fetchImpl = fetch }) {
  if (!pool || typeof pool.query !== 'function') throw new Error('Observability requires a database pool');
  if (!Array.isArray(requiredTables) || !requiredTables.length) throw new Error('Observability requires schema tables');
  if (typeof metricsToken !== 'string' || metricsToken.length < 32) {
    throw new Error('OBSERVABILITY_TOKEN must contain at least 32 characters');
  }
  const metrics = new Metrics();
  const expectedToken = Buffer.from(metricsToken);
  let shuttingDown = false;
  let lastReady = false;

  async function readiness() {
    const checks = {
      configuration: { ok: true },
      database: { ok: false },
      schema: { ok: false },
      oidc: { ok: false },
      shutdown: { ok: !shuttingDown }
    };
    if (shuttingDown) {
      lastReady = false;
      return { ok: false, checks };
    }
    try {
      const result = await pool.query(
        `WITH required(name) AS (SELECT unnest($1::text[]))
         SELECT required.name,
           to_regclass(format('%I.%I', current_schema(), required.name)) IS NOT NULL AS present,
           COALESCE(c.relrowsecurity, false) AS rls,
           COALESCE(c.relforcerowsecurity, false) AS forced
         FROM required
         LEFT JOIN pg_class c
           ON c.oid = to_regclass(format('%I.%I', current_schema(), required.name))`,
        [requiredTables]
      );
      checks.database.ok = true;
      const rows = new Map(result.rows.map((row) => [row.name, row]));
      const invalid = requiredTables.filter((name) => {
        const row = rows.get(name);
        return !row || row.present !== true || row.rls !== true || row.forced !== true;
      });
      checks.schema = invalid.length ? { ok: false, invalid } : { ok: true };
    } catch {
      checks.database = { ok: false };
      checks.schema = { ok: false };
    }
    try {
      const response = await fetchImpl(jwksUrl, { signal: AbortSignal.timeout(3000) });
      const payload = response.ok ? await response.json() : null;
      checks.oidc = { ok: response.ok && Array.isArray(payload?.keys) && payload.keys.length > 0 };
    } catch {
      checks.oidc = { ok: false };
    }
    lastReady = Object.values(checks).every((check) => check.ok === true);
    return { ok: lastReady, checks };
  }

  return {
    beginShutdown() {
      shuttingDown = true;
      lastReady = false;
    },
    readiness,
    observe(request, statusCode, durationSeconds) {
      metrics.observe({
        method: request.method,
        route: request.routeOptions?.url || 'unmatched',
        statusCode,
        durationSeconds
      });
    },
    observeMcpSessions(active, maximum) {
      metrics.setGauge('mcp_sessions_active', active, 'Active MCP sessions in this cloud process.');
      metrics.setGauge('mcp_sessions_limit', maximum, 'Maximum MCP sessions in this cloud process.');
    },
    observeRuntime(pool, limiter) {
      metrics.setGauge('db_pool_total', pool.total, 'Total PostgreSQL client connections in this cloud process.');
      metrics.setGauge('db_pool_idle', pool.idle, 'Idle PostgreSQL client connections in this cloud process.');
      metrics.setGauge('db_pool_waiting', pool.waiting, 'Requests waiting for a PostgreSQL client in this cloud process.');
      metrics.setGauge('db_pool_limit', pool.maximum, 'Maximum PostgreSQL client connections for this cloud process.');
      metrics.setGauge('request_limit_ip_buckets', limiter.ipBuckets, 'Bounded active IP rate-limit windows.');
      metrics.setGauge('request_limit_account_buckets', limiter.accountBuckets, 'Bounded active account rate-limit windows.');
    },
    metricsAuthorized(authorization) {
      const match = /^Bearer ([^\s]+)$/i.exec(authorization || '');
      if (!match) return false;
      const candidate = Buffer.from(match[1]);
      return candidate.length === expectedToken.length && crypto.timingSafeEqual(candidate, expectedToken);
    },
    renderMetrics() {
      return metrics.render(lastReady);
    }
  };
}

module.exports = { createOperations };
