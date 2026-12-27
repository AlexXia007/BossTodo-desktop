const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { createOperations } = require('../src/observability');
const { loadSecret } = require('../src/secrets');

const REQUIRED_TABLES = ['accounts', 'spaces', 'devices', 'sync_entities', 'sync_operations', 'sync_conflicts'];

function poolReturning({ missing = [], error = null } = {}) {
  return {
    async query() {
      if (error) throw error;
      return {
        rows: REQUIRED_TABLES.map((name) => ({
          name, present: !missing.includes(name), rls: true, forced: true
        }))
      };
    }
  };
}

function jwksReturning({ ok = true, keys = [{}] } = {}) {
  return async () => ({ ok, status: ok ? 200 : 503, json: async () => ({ keys }) });
}

async function makeApp({ pool = poolReturning(), fetchImpl = jwksReturning() } = {}) {
  const operations = createOperations({
    pool,
    jwksUrl: 'https://identity.example.test/certs',
    metricsToken: 'observability-token-at-least-32-characters',
    requiredTables: REQUIRED_TABLES,
    fetchImpl
  });
  const app = createApp({
    service: {},
    verify: async () => ({ accountId: 'secret-account-id' }),
    metadata: { serviceName: 'BossTodo Cloud', protocolVersion: 'test' },
    operations
  });
  await app.ready();
  return { app, operations };
}

async function main() {
  {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-observability-'));
    const secretFile = path.join(directory, 'token.txt');
    try {
      await fs.writeFile(secretFile, 'file-token-at-least-32-characters\n', 'utf8');
      assert.equal(loadSecret({
        value: 'environment-token-at-least-32-characters',
        file: secretFile,
        name: 'OBSERVABILITY_TOKEN'
      }), 'file-token-at-least-32-characters');
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  }

  {
    const { app } = await makeApp();
    assert.equal((await app.inject({ method: 'GET', url: '/health/live' })).statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: '/metrics' })).statusCode, 401);
    assert.equal((await app.inject({ method: 'GET', url: '/metrics', headers: {
      authorization: 'Bearer wrong-token'
    } })).statusCode, 401);

    await app.inject({ method: 'GET', url: '/v1/capabilities', headers: {
      authorization: 'Bearer never-record-this-token'
    } });
    const metrics = await app.inject({ method: 'GET', url: '/metrics', headers: {
      authorization: 'Bearer observability-token-at-least-32-characters'
    } });
    assert.equal(metrics.statusCode, 200);
    assert.match(metrics.body, /bosstodo_http_requests_total/);
    assert.match(metrics.body, /bosstodo_http_request_duration_seconds_sum/);
    assert.match(metrics.body, /bosstodo_ready 1/);
    assert.doesNotMatch(metrics.body, /secret-account-id|never-record-this-token|任务标题/);
    await app.close();
  }

  {
    const { app } = await makeApp({ pool: poolReturning({ error: new Error('database unavailable') }) });
    const response = await app.inject({ method: 'GET', url: '/health/ready' });
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().checks.database.ok, false);
    await app.close();
  }

  {
    const { app } = await makeApp({ pool: poolReturning({ missing: ['sync_conflicts'] }) });
    const response = await app.inject({ method: 'GET', url: '/health/ready' });
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().checks.schema.ok, false);
    await app.close();
  }

  {
    const { app } = await makeApp({ fetchImpl: jwksReturning({ ok: false, keys: [] }) });
    const response = await app.inject({ method: 'GET', url: '/health/ready' });
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().checks.oidc.ok, false);
    await app.close();
  }

  {
    const { app, operations } = await makeApp();
    operations.beginShutdown();
    assert.equal((await app.inject({ method: 'GET', url: '/health/live' })).statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode, 503);
    await app.close();
  }

  console.log(JSON.stringify({
    status: 'passed',
    checks: [
      '存活检查与就绪检查分离',
      '数据库不可用时就绪失败',
      '当前业务表缺失时就绪失败',
      'OIDC 公钥不可用时就绪失败',
      '优雅退出期间立即撤销就绪状态',
      '指标端点需要独立令牌且不记录用户内容',
      'Docker Secret 文件优先于环境变量并安全去除换行'
    ]
  }, null, 2));
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
