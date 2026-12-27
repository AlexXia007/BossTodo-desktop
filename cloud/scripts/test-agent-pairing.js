const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { Pool } = require('pg');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { freePort } = require('./lib/test-cloud-runtime');
const { loadSchema } = require('./lib/load-schema');
const { stopTestPostgres } = require('./lib/stop-test-postgres');
const SystemTestPostgres = process.env.BOSSTODO_PG_BIN ? require('./lib/system-test-postgres.cjs') : null;
const CloudSyncService = require('../src/sync-service');
const { AgentDomainService } = require('../src/agent-domain-service');
const { createApp } = require('../src/app');
const { createVerifier } = require('../src/auth');

async function main() {
  const { default: EmbeddedPostgres } = process.env.BOSSTODO_PG_BIN ? {} : await import('embedded-postgres');
  const { generateKeyPair, exportJWK, SignJWT } = await import('jose');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-pairing-test-'));
  const password = crypto.randomBytes(24).toString('hex');
  const port = await freePort();
  const options = { databaseDir: path.join(directory, 'db'), user: 'test_admin', password, port,
    persistent: true, authMethod: 'scram-sha-256', initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-h', '127.0.0.1'], onLog() {}, onError() {} };
  const postgres = process.env.BOSSTODO_PG_BIN ? new SystemTestPostgres(options) : new EmbeddedPostgres(options);
  let admin, pool, app, jwks, started = false;
  const clients = [];
  let passes = 0;
  const pass = name => console.log(`PASS ${++passes} ${name}`);
  try {
    await postgres.initialise();
    await postgres.start();
    started = true;
    admin = new Pool({ host: '127.0.0.1', port, database: 'postgres', user: 'test_admin', password });
    await admin.query(await loadSchema());
    await admin.query("CREATE ROLE bosstodo_app LOGIN PASSWORD '" + password + "' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE");
    await admin.query('GRANT USAGE ON SCHEMA public TO bosstodo_app');
    await admin.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO bosstodo_app');
    pool = new Pool({ host: '127.0.0.1', port, database: 'postgres', user: 'bosstodo_app', password });
    const sync = new CloudSyncService(pool);
    const domain = new AgentDomainService(sync, { ownerClientId: 'desktop' });
    const keys = await generateKeyPair('RS256');
    const key = { ...await exportJWK(keys.publicKey), kid: 'test', alg: 'RS256', use: 'sig' };
    jwks = http.createServer((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ keys: [key] }));
    });
    await new Promise(resolve => jwks.listen(0, '127.0.0.1', resolve));
    const issuer = `http://127.0.0.1:${jwks.address().port}`;
    const verify = createVerifier({ issuer, audience: 'bosstodo-cloud', jwksUrl: issuer, allowLoopback: true,
      agentTokenSecret: domain.agentTokenSecret });
    const sign = (subject, clientId) => new SignJWT({ email: `${subject}@example.test`, email_verified: true,
      sid: `${subject}-${clientId}`, azp: clientId, scope: '' })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' }).setSubject(subject).setIssuer(issuer)
      .setAudience('bosstodo-cloud').setIssuedAt().setExpirationTime('10m').sign(keys.privateKey);
    const ownerToken = await sign('alice', 'desktop');
    const bobToken = await sign('bob', 'desktop');
    const origin = `http://127.0.0.1:${await freePort()}`;
    app = createApp({ service: sync, verify, agentDomain: domain, metadata: { origin, issuer, clientId: 'desktop' } });
    await app.listen({ host: '127.0.0.1', port: Number(new URL(origin).port) });
    const request = async (route, { body, token, method = body ? 'POST' : 'GET' } = {}) => {
      const response = await fetch(`${origin}${route}`, { method,
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() };
    };
    const createPairing = async (input = {}, token = ownerToken) => request('/v1/agent-pairings', {
      token, body: { scopes: ['tasks:read', 'tasks:write'], ...input }
    });
    const exchange = (pairing, input = {}) => request(`/agent-pairings/${pairing.pairingId}/exchange`, {
      body: { accountId: pairing.accountId, pairingCode: pairing.pairingCode, clientName: 'Codex', deviceName: '办公电脑', ...input }
    });
    const connect = async token => {
      const client = new Client({ name: 'pairing-test', version: '1.0.0' });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } }
      }));
      clients.push(client);
      return client;
    };

    const created = await createPairing();
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.status, 'pending');
    assert.equal(created.body.token, undefined);
    assert.match(created.body.setupInstructions, /boss-todo-3\.0\.0\/BossTodo-Skills-3\.0\.0\.zip/);
    assert.match(created.body.setupInstructions, /get_context/);
    assert(created.body.expiresAt);
    const wrong = await exchange(created.body, { pairingCode: 'wrong' });
    assert.equal(wrong.status, 401, JSON.stringify(wrong.body));
    const concurrent = await Promise.all([exchange(created.body), exchange(created.body)]);
    assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 410]);
    const issued = concurrent.find(result => result.status === 200).body;
    assert.match(issued.token, /^bosstodo_at_/);
    assert.equal(issued.agent.display_name, 'Codex · 办公电脑');
    assert.equal(issued.body, undefined);
    pass('one-time atomic exchange and automatic connection name');

    const replay = await exchange(created.body);
    assert.equal(replay.status, 410);
    const status = await request(`/v1/agent-pairings/${created.body.pairingId}`, { token: ownerToken });
    assert.equal(status.body.status, 'consumed');
    assert.equal(status.body.verified, false);
    assert.equal(status.body.pairingCode, undefined);
    assert.equal(status.body.token, undefined);
    const foreign = await request(`/v1/agent-pairings/${created.body.pairingId}`, { token: bobToken });
    assert.equal(foreign.status, 404);
    pass('replay rejection and account-isolated pairing status');

    const client = await connect(issued.token);
    assert((await client.listTools()).tools.some(tool => tool.name === 'get_context'));
    const result = await client.callTool({ name: 'get_context', arguments: {} });
    const envelope = JSON.parse(result.content[0].text);
    assert.equal(envelope.code, 'OK');
    const listed = await request('/v1/agents', { token: ownerToken });
    const connected = listed.body.agents.find(agent => agent.agent_id === issued.agent.agent_id);
    assert(connected.last_used_at);
    assert.equal((await request(`/v1/agent-pairings/${created.body.pairingId}`, { token: ownerToken })).body.verified, true);
    assert.deepEqual(connected.scopes, ['tasks:read', 'tasks:write']);
    pass('persistent access verifies through real MCP and records recent use');

    const secondCreated = await createPairing({ scopes: ['tasks:read'] });
    const secondIssued = await exchange(secondCreated.body, { clientName: 'Claude Code', deviceName: '笔记本' });
    assert.equal(secondIssued.status, 200);
    assert.equal(secondIssued.body.agent.display_name, 'Claude Code · 笔记本');
    const paired = await createPairing({ agentId: issued.agent.agent_id, scopes: ['tasks:read'] });
    assert.equal(paired.status, 200);
    const renewed = await exchange(paired.body);
    assert.equal(renewed.status, 200);
    await assert.rejects(connect(issued.token));
    const renewedClient = await connect(renewed.body.token);
    assert.equal(JSON.parse((await renewedClient.callTool({ name: 'get_context', arguments: {} })).content[0].text).code, 'OK');
    assert.equal((await request('/v1/agents', { token: ownerToken })).body.agents.find(
      agent => agent.agent_id === issued.agent.agent_id).scopes.length, 1);
    pass('re-pairing rotates only the selected connection and applies new permissions');

    const revoked = await request(`/v1/agents/${issued.agent.agent_id}`, { token: ownerToken, method: 'DELETE' });
    assert.equal(revoked.status, 200);
    const stillConnected = await connect(secondIssued.body.token);
    assert.equal(JSON.parse((await stillConnected.callTool({ name: 'get_context', arguments: {} })).content[0].text).code, 'OK');
    pass('revoking one assistant leaves other assistants connected');

    const expiredCreated = await createPairing();
    await admin.query("UPDATE agent_pairings SET expires_at=now()-interval '1 second' WHERE pairing_id=$1", [expiredCreated.body.pairingId]);
    assert.equal((await exchange(expiredCreated.body)).status, 410);
    const cancelledCreated = await createPairing();
    assert.equal((await request(`/v1/agent-pairings/${cancelledCreated.body.pairingId}`, {
      token: ownerToken, method: 'DELETE' })).status, 200);
    assert.equal((await exchange(cancelledCreated.body)).status, 410);
    pass('expired and cancelled pairing credentials cannot be exchanged');

    const rls = await pool.query("SELECT policyname FROM pg_policies WHERE tablename='agent_pairings' AND policyname='account_isolation'");
    assert.equal(rls.rowCount, 1);
    pass('pairing records have account row-level security');

    const acceptanceDir = process.env.BOSSTODO_CLIENT_ACCEPTANCE_DIR;
    if (acceptanceDir) {
      const clients = {};
      for (const clientName of ['Codex', 'Claude Code', 'WorkBuddy']) {
        const createdForClient = await createPairing();
        const exchanged = await exchange(createdForClient.body, { clientName, deviceName: '验收电脑' });
        assert.equal(exchanged.status, 200);
        clients[clientName] = { mcpUrl: `${origin}/mcp`, token: exchanged.body.token };
      }
      await fs.mkdir(acceptanceDir, { recursive: true, mode: 0o700 });
      await fs.writeFile(path.join(acceptanceDir, 'clients.json'), JSON.stringify(clients), { mode: 0o600 });
      console.log(`CLIENT_FIXTURE_READY ${origin}`);
      const stopFile = path.join(acceptanceDir, 'stop');
      while (!await fs.access(stopFile).then(() => true, () => false)) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      await fs.rm(path.join(acceptanceDir, 'clients.json'), { force: true });
    }
    console.log(JSON.stringify({ ok: true, checks: passes }));
  } finally {
    for (const client of clients) await client.close().catch(() => {});
    await app?.close();
    await pool?.end();
    await admin?.end();
    if (jwks) await new Promise(resolve => jwks.close(resolve));
    if (started) await stopTestPostgres(postgres);
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
