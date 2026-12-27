'use strict';
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { DOMAIN_SERVICE_METHODS } = require('../src/mcp-server');
const { registerAccountPortal } = require('../src/account-portal');
const Fastify = require('fastify');

async function main() {
  const canonical = 'https://ai.zhongcaowa.cn/bosstodo';
  const issuer = `${canonical}/identity/realms/bosstodo`;
  const metadata = { origin: canonical, issuer, clientId: 'bosstodo-desktop', mcpOrigin: canonical };
  const app = createApp({ service: {}, verify: async () => { throw new Error('unexpected auth'); },
    agentDomain: Object.fromEntries(DOMAIN_SERVICE_METHODS.map(name => [name, async () => { throw new Error('unexpected domain call'); }])), metadata });
  try {
    const response = await app.inject({ url: '/.well-known/bosstodo' });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().mcpUrl, `${canonical}/mcp`);
    assert.equal(response.json().issuer, issuer);
    assert.equal((await app.inject({ url: '/.well-known/molitodo' })).statusCode, 404);
    console.log('PASS canonical discovery and account identity');
  } finally { await app.close(); }
  const portal = Fastify();
  registerAccountPortal(portal, metadata);
  const originalFetch = global.fetch;
  let exchanged = 0;
  global.fetch = async (_url, options) => {
    assert.equal(options.body.get('redirect_uri'), `${canonical}/account/agents`);
    exchanged++;
    return { ok: true, json: async () => ({ access_token: 'SYNTHETIC-TEST-TOKEN', expires_in: 60 }) };
  };
  try {
    const body = { code: 'synthetic-code', verifier: 'a'.repeat(43) };
    const ok = await portal.inject({ method: 'POST', url: '/account/token', headers: { origin: 'https://ai.zhongcaowa.cn' }, payload: body });
    assert.equal(ok.statusCode, 200);
    assert.equal(exchanged, 1);
    const forbidden = await portal.inject({ method: 'POST', url: '/account/token', headers: { origin: 'https://other.example' }, payload: body });
    assert.equal(forbidden.statusCode, 400);
    assert.equal(exchanged, 1);
    console.log('PASS portal accepts the real browser Origin, uses the registered callback and rejects foreign origins');
  } finally { global.fetch = originalFetch; await portal.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
