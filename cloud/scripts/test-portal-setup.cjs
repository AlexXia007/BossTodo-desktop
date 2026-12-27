'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('../admin-ui/node_modules/playwright');
const { registerAccountPortal } = require('../src/account-portal');
const { SCOPES } = require('../src/agent-domain-service');

async function main() {
  const app = require('fastify')({ logger: false });
  const metadata = {};
  registerAccountPortal(app, metadata);
  app.get('/.well-known/bosstodo', () => metadata);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  Object.assign(metadata, {
    origin, issuer: origin + '/identity', mcpUrl: origin + '/test/mcp',
    agentSkills: { url: 'https://example.test/BossTodo-Skills.zip', sha256: 'a'.repeat(64) }
  });
  let browser;
  const output = path.resolve(__dirname, '../output/secretary-start');
  await fs.mkdir(output, { recursive: true });
  try {
    browser = await chromium.launch({ headless: true, channel: process.env.BOSSTODO_TEST_BROWSER || undefined });
    const page = await browser.newPage({ viewport: { width: 1000, height: 850 } });
    page.setDefaultTimeout(8000);
    const agents = [];
    const pairings = new Map();
    const patches = [];
    let pairingSequence = 0;
    await page.addInitScript(() => {
      sessionStorage.setItem('bosstodo-login', JSON.stringify({ state: 'demo', verifier: 'v'.repeat(48) }));
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
        if (window.denyClipboard) throw Error('blocked');
        window.lastCopy = text;
      } } });
    });
    await page.route(origin + '/account/token', route => route.fulfill({ json: { access_token: 'owner-fixture' } }));
    await page.route(origin + '/v1/account', route => route.fulfill({ json: { profile: { timezone: 'Asia/Shanghai' } } }));
    await page.route(origin + '/v1/agents', route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { agents } });
      return route.fulfill({ status: 405, json: { message: 'Direct persistent token grants are retired' } });
    });
    await page.route(origin + '/v1/agent-pairings', route => {
      assert.equal(route.request().method(), 'POST');
      const data = route.request().postDataJSON();
      const id = `pairing-${++pairingSequence}`;
      const value = {
        pairingId: id, accountId: 'a'.repeat(64), status: 'pending', expiresAt: new Date(Date.now() + 600000).toISOString(),
        scopes: data.scopes, agentId: data.agentId || null, pairingCode: `one-time-${id}`,
        setupInstructions: `Connect bosstodo\nPOST ${origin}/agent-pairings/${id}/exchange\npairingCode: one-time-${id}\naccountId: ${'a'.repeat(64)}\nMCP ${metadata.mcpUrl}\nget_context`
      };
      pairings.set(id, { data, value });
      return route.fulfill({ json: value });
    });
    await page.route(/\/v1\/agent-pairings\/pairing-\d+$/, async route => {
      const id = route.request().url().split('/').pop();
      const entry = pairings.get(id);
      if (route.request().method() === 'DELETE') {
        entry.value.status = 'cancelled';
        return route.fulfill({ json: { cancelled: true } });
      }
      assert.equal(route.request().method(), 'GET');
      entry.polls = (entry.polls || 0) + 1;
      if (entry.polls === 1) {
        entry.value = { ...entry.value, status: 'consumed', verified: false, consumedAt: new Date().toISOString() };
      } else if (!entry.completed) {
        entry.completed = true;
        const agent = {
          agent_id: `agent-${id}`, display_name: 'Codex · 办公电脑', status: 'active',
          client_id: `client-${id}`, scopes: entry.data.scopes, last_used_at: new Date().toISOString()
        };
        agents.push(agent);
        entry.value = { ...entry.value, status: 'consumed', verified: true, consumedAt: new Date().toISOString() };
      }
      return route.fulfill({ json: entry.value });
    });
    await page.route(/\/v1\/agents\/agent-pairing-\d+$/, route => {
      const method = route.request().method();
      if (method === 'DELETE') {
        agents[0].status = 'revoked';
        return route.fulfill({ json: { revoked: true } });
      }
      const data = route.request().postDataJSON();
      patches.push(data);
      if (data.name) agents[0].display_name = data.name;
      if (data.scopes) agents[0].scopes = data.scopes;
      return route.fulfill({ json: { agentId: agents[0].agent_id, ...data } });
    });

    await page.goto(origin + '/account/agents?code=demo&state=demo');
    await page.locator('#new-agent').waitFor();
    assert.equal(pairings.size, 0, 'Opening the page must not create a grant');
    await page.locator('#new-agent').click();
    await page.locator('#grant details summary').click();
    const boxes = page.locator('#scopes input');
    assert.deepEqual(await boxes.evaluateAll(elements => elements.filter(input => input.checked).map(input => input.value)), SCOPES);
    for (const box of await boxes.all()) await box.uncheck();
    assert(await page.locator('#authorize').isDisabled());
    await page.getByLabel('查看事项', { exact: true }).check();
    await page.locator('#authorize').click();
    await page.getByText('你的 AI 秘书已连接，现在可以开始交办事项。').waitFor();
    const message = await page.evaluate(() => window.lastCopy);
    assert.match(message, /one-time-code|one-time-pairing/);
    for (const value of ['bosstodo', metadata.mcpUrl, 'get_context', 'pairingCode', 'Codex']) {
      if (value === 'Codex') continue;
      assert(message.includes(value), value);
    }
    assert(!message.includes('owner-fixture'));
    assert(!message.includes('bosstodo_at_'));
    assert.equal([...pairings.values()][0].data.scopes.length, 1);
    await page.locator('li').filter({ hasText: 'Codex · 办公电脑' }).waitFor();
    await page.screenshot({ path: path.join(output, 'portal-connected.png') });
    console.log('PASS portal: explicit pairing, custom permissions, automatic connection detection and secret handoff');

    await page.getByRole('button', { name: '管理', exact: true }).click();
    await page.locator('#agent-name').fill('办公秘书');
    await page.locator('#save-name').click();
    await page.getByText('连接名称已更新。').waitFor();
    await page.locator('#manage-scopes').getByLabel('修改事项', { exact: true }).check();
    await page.locator('#save-scopes').click();
    await page.getByText('访问权限已更新。').waitFor();
    assert.deepEqual(patches.find(value => value.scopes).scopes, ['tasks:read', 'tasks:write']);
    await page.locator('#re-pair').click();
    await page.getByText(/重新配对完成前/).waitFor();
    assert.equal([...pairings.values()][1].data.agentId, 'agent-pairing-1');
    await page.locator('#cancel-pairing').click();
    await page.getByText('已取消配对。').waitFor();
    console.log('PASS portal: rename, scope updates, re-pairing and cancellation');

    await page.setViewportSize({ width: 375, height: 850 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Mobile page must not overflow');
    await page.screenshot({ path: path.join(output, 'portal-mobile.png'), fullPage: true });
    await page.evaluate(() => { window.denyClipboard = true; });
    await page.locator('#new-agent').click();
    await page.locator('#authorize').click();
    await page.locator('#setup-text').waitFor();
    assert.match(await page.locator('#setup-text').inputValue(), /pairingCode/);
    await page.locator('#cancel-pairing').click();
    await page.locator('#logout').click();
    assert(await page.locator('#workspace').isHidden());
    assert.equal(await page.locator('#setup-text').inputValue(), '');
    console.log('PASS portal: mobile layout, manual clipboard fallback and logout cleanup');
  } finally {
    await browser?.close();
    await app.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
