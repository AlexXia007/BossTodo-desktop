const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { Pool } = require('pg');
const CloudSyncService = require('../../src/sync-service');
const { createVerifier } = require('../../src/auth');
const { createApp } = require('../../src/app');
const { stopTestPostgres } = require('./stop-test-postgres');
const { loadSchema } = require('./load-schema');

async function freePort() {
  for (let attempt = 0; attempt < 30; attempt++) {
    const server = net.createServer();
    const port = crypto.randomInt(20_000, 60_000);
    try {
      await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
      await new Promise((resolve) => server.close(resolve));
      return port;
    } catch (error) {
      if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error;
    }
  }
  throw new Error('No available test port');
}

async function startCloud({ issuer, clientId }) {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-identity-cloud-'));
  const password = crypto.randomBytes(32).toString('hex');
  const port = await freePort();
  const postgres = new EmbeddedPostgres({
    databaseDir: path.join(directory, 'postgres'), user: 'identity_test_admin', password, port,
    persistent: true, authMethod: 'scram-sha-256',
    initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-h', '127.0.0.1'],
    onLog() {}, onError() {}
  });
  let started = false;
  let admin, pool, app;
  const responses = {};
  let rateWindow = { until: 0, count: 0 };
  const close = async () => {
    await app?.close();
    await pool?.end();
    await admin?.end();
    if (started) await stopTestPostgres(postgres);
  };
  try {
    await postgres.initialise();
    await postgres.start();
    started = true;
    admin = new Pool({ host: '127.0.0.1', port, database: 'postgres', user: 'identity_test_admin', password });
    await admin.query(await loadSchema());
    const appPassword = crypto.randomBytes(32).toString('hex');
    await admin.query(`CREATE ROLE bosstodo_app LOGIN PASSWORD '${appPassword}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
    await admin.query('GRANT USAGE ON SCHEMA public TO bosstodo_app');
    await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO bosstodo_app');
    pool = new Pool({ host: '127.0.0.1', port, database: 'postgres', user: 'bosstodo_app', password: appPassword });
    const service = new CloudSyncService(pool);
    await service.assertSafeRole();
    app = createApp({
      service, verify: createVerifier({ issuer, audience: 'bosstodo-cloud', jwksUrl: `${issuer}/protocol/openid-connect/certs`, allowLoopback: true }),
      metadata: { issuer, clientId, region: '本机隔离测试', serviceName: 'BossTodo Test Cloud' }
    });
    app.addHook('onResponse', async (_request, reply) => {
      responses[reply.statusCode] = (responses[reply.statusCode] || 0) + 1;
      const now = Date.now();
      if (now >= rateWindow.until) rateWindow = { until: now + 60_000, count: 0 };
      rateWindow.count++;
    });
    const origin = await app.listen({ host: '127.0.0.1', port: await freePort() });
    return {
      directory, origin, admin, close, diagnostics: () => ({ responses: { ...responses } }),
      async waitForRateBudget() {
        // Keep the real production limit; long scripted journeys wait between bursts.
        if (rateWindow.count >= 120) {
          await new Promise((resolve) => setTimeout(resolve, Math.max(0, rateWindow.until - Date.now()) + 250));
        }
      }
    };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { freePort, startCloud };
