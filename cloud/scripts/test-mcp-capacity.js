'use strict';
const assert = require('node:assert/strict');
const net = require('node:net');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { createApp } = require('../src/app');
const { DOMAIN_SERVICE_METHODS } = require('../src/mcp/domain-service');
const { TOOL_NAMES } = require('../src/mcp/constants');

async function main() {
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const observedSessions = [];
  let observedPool;
  const operations = {
    async readiness() { return { ok: true, checks: {} }; },
    observe(_request, _status, _duration) {},
    observeMcpSessions(active, max) { observedSessions.push({ active, max }); },
    observeRuntime(pool) { observedPool = pool; },
    metricsAuthorized() { return true; },
    renderMetrics() { return ''; }
  };
  const principal = accountId => ({ accountId, clientId: 'capacity-agent',
    issuer: 'https://issuer.test', subject: accountId, sessionId: `session-${accountId}`,
    emailVerified: true, scopes: ['bosstodo'] });
  const calls = [];
  const domain = Object.fromEntries(DOMAIN_SERVICE_METHODS.map(name => [name, async (input, context) => {
    calls.push({ name, accountId: context.accountId });
    return { accountId: context.accountId, spaceId: input.spaceId || '' };
  }]));
  const service = { pool: { totalCount: 0, idleCount: 0, waitingCount: 0, options: { max: 7 } } };
  const app = createApp({ service,
    verify: async authorization => {
      if (authorization === 'Bearer a') return principal('account-a');
      if (authorization === 'Bearer b') return principal('account-b');
      throw Object.assign(new Error('invalid'), { code: 'AUTH_INVALID' });
    }, metadata: { origin, mcpOrigin: origin,
      issuer: 'https://identity.example.test', clientId: 'bosstodo-desktop' }, operations,
    agentDomain: { ...domain, authorize: async value => value, assertOwner() {} },
    ipRateLimits: { api: 20, mcp: 40 }, accountRateLimits: { api: 20, mcp: 40 },
    mcpOptions: { maxSessions: 2, onSessionCount: (active, max) => observedSessions.push({ active, max }),
      enableDnsRebindingProtection: false } });
  await app.listen({ host: '127.0.0.1', port });
  const clients = [];
  try {
    assert.equal((await (await fetch(`${origin}/.well-known/bosstodo`)).json()).mcpUrl, `${origin}/mcp`);
    assert.equal((await fetch(`${origin}/health/ready`)).status, 200);
    const token = { authorization: 'Bearer a' };
    const api = await fetch(`${origin}/v1/capabilities`, { headers: token });
    assert.equal(api.status, 200);
    const makeClient = async authorization => {
      const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { requestInit: { headers: { authorization } } });
      const client = new Client({ name: 'cohost-capacity-test', version: '1.0.0' });
      await client.connect(transport);
      clients.push({ client, transport });
      return { client, transport };
    };
    const first = await makeClient('Bearer a');
    assert.deepEqual((await first.client.listTools()).tools.map(tool => tool.name), TOOL_NAMES);
    const context = JSON.parse((await first.client.callTool({ name: 'get_context', arguments: { spaceId: 'space-a' } })).content[0].text);
    assert.equal(context.code, 'OK');
    assert.equal(context.data.accountId, 'account-a');
    assert.equal(calls.length, 1);
    await makeClient('Bearer b');
    const third = await fetch(`${origin}/mcp`, { method: 'POST', headers: { authorization: 'Bearer b', accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'third', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'capacity-check', version: '1.0.0' } } }) });
    assert.equal(third.status, 503);
    assert.equal((await third.json()).code, 'MCP_SESSION_LIMIT');
    assert.equal(observedPool.maximum, service.pool.options.max);
    assert.equal(observedSessions.at(-1).active, 2);
    assert.equal(app.requestLimiter.snapshot().accountBuckets, 3);
    assert(observedSessions.some(sample => sample.active === 2 && sample.max === 2));
    await clients[0].client.close();
    await clients[1].client.close();
    console.log('MCP cohost passed: discovery, protected tools, per-account admission, capped sessions and capacity gauges');
  } finally {
    await Promise.allSettled(clients.map(({ client }) => client.close()));
    await app.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
