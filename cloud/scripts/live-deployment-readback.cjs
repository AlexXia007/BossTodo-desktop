'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('../admin-ui/node_modules/playwright');

async function main() {
  const root = path.resolve(__dirname, '..');
  const filename = process.env.BOSSTODO_INITIAL_ACCOUNT_FILE || path.join(root, 'output/server-deploy/initial-account.txt');
  const credential = await fs.readFile(filename, 'utf8');
  const username = credential.match(/^\u8d26\u53f7\uff1a(.+)$/m)?.[1]?.trim();
  const password = credential.match(/^\u521d\u59cb\u5bc6\u7801\uff1a(.+)$/m)?.[1]?.trim();
  assert(username && password, 'Protected acceptance account unavailable');
  const origin = 'https://ai.zhongcaowa.cn/bosstodo';
  const report = { startedAt: new Date().toISOString(), checks: [], businessWrites: false };
  const browser = await chromium.launch({ headless: true });
  let agent, token;
  const api = async (method, endpoint, body) => {
    const response = await fetch(origin + endpoint, { method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    assert(response.ok, `Owner endpoint ${endpoint.split('?')[0]} returned ${response.status}`);
    return response.status === 204 ? null : response.json();
  };
  try {
    const page = await browser.newPage();
    const verifier = crypto.randomBytes(48).toString('base64url');
    const state = crypto.randomUUID();
    const redirectUri = origin + '/account/agents';
    const url = new URL(origin + '/identity/realms/bosstodo/protocol/openid-connect/auth');
    url.search = new URLSearchParams({ client_id: 'bosstodo-desktop', response_type: 'code',
      scope: 'openid profile email', redirect_uri: redirectUri, state,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    await page.goto(url.href);
    await page.locator('#username').fill(username);
    await page.locator('#password').fill(password);
    await page.locator('#kc-login').click();
    await page.waitForURL(value => value.searchParams.get('state') === state && value.searchParams.has('code'), { timeout: 30000 });
    const callback = new URL(page.url());
    const exchanged = await fetch(origin + '/identity/realms/bosstodo/protocol/openid-connect/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: 'bosstodo-desktop', grant_type: 'authorization_code',
        code: callback.searchParams.get('code'), redirect_uri: redirectUri, code_verifier: verifier }),
      signal: AbortSignal.timeout(20000),
    });
    assert.equal(exchanged.status, 200);
    token = (await exchanged.json()).access_token;
    assert(token);
    report.checks.push('Existing ordinary user completed real browser OIDC and PKCE token exchange');
    const account = await api('GET', '/v1/account');
    assert(account.accountId);
    report.checks.push('Original cloud account endpoint accepted ordinary user identity');
    if (process.env.DEPLOYMENT_CLEANUP_AGENT_ID) {
      const cleanupId = process.env.DEPLOYMENT_CLEANUP_AGENT_ID;
      assert(/^[a-f0-9-]{36}$/.test(cleanupId));
      await api('DELETE', `/v1/agents/${cleanupId}`);
      report.checks.push('Prior interrupted deployment test Agent removed');
    }
    agent = await api('POST', '/v1/agents', { name: `deployment-readback-${Date.now()}`,
      clientId: `deployment-${crypto.randomBytes(6).toString('hex')}`,
      scopes: ['tasks:read', 'contacts:read', 'reminders:read', 'memory:read', 'audit:read'] });
    assert(agent.token && agent.agentId);
    report.temporaryAgentId = agent.agentId;
    let session;
    const mcp = async body => {
      const response = await fetch(origin + '/mcp', { method: 'POST',
        headers: { authorization: `Bearer ${agent.token}`, accept: 'application/json, text/event-stream',
          'content-type': 'application/json', ...(session ? { 'MCP-Session-Id': session } : {}) },
        body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
      assert(response.ok, `MCP returned ${response.status}`);
      session ||= response.headers.get('mcp-session-id');
      return response.status === 202 ? null : response.json();
    };
    const initialized = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'deployment-readback', version: '1.0.0' } } });
    assert(initialized.result?.protocolVersion && session);
    await mcp({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
    const listed = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    assert(listed.result.tools.some(item => item.name === 'get_context'));
    const context = await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_context', arguments: {} } });
    assert(JSON.stringify(context).includes(account.accountId));
    assert(JSON.stringify(context).includes('personalization'));
    report.checks.push('Temporary read-only Agent initialized MCP, discovered tools and read matching account context');
    const denied = await fetch(origin + '/admin/api/v1/overview', { headers: { authorization: `Bearer ${agent.token}` }, signal: AbortSignal.timeout(20000) });
    assert([401, 403].includes(denied.status));
    report.checks.push('Agent cannot access administrator endpoints');
    await api('DELETE', `/v1/agents/${encodeURIComponent(agent.agentId)}`);
    const revoked = await fetch(origin + '/mcp', { headers: { authorization: `Bearer ${agent.token}` }, signal: AbortSignal.timeout(20000) });
    assert([401, 403].includes(revoked.status));
    agent = null;
    report.checks.push('Temporary Agent removed and credential rejected immediately');
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.error = String(error.message).replace(/https?:\/\/[^\s]+/g, '[URL]');
    throw error;
  } finally {
    if (agent && token) await api('DELETE', `/v1/agents/${encodeURIComponent(agent.agentId)}`).catch(() => { report.temporaryAgentCleanupFailed = true; });
    await browser.close();
    report.finishedAt = new Date().toISOString();
    await fs.mkdir(path.join(root, 'output/production-admin'), { recursive: true });
    await fs.writeFile(path.join(root, 'output/production-admin/ordinary-user-mcp.json'), JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report));
  }
}
main().catch(() => { process.exitCode = 1; });
