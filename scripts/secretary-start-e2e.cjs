'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { _electron: electron } = require('playwright');
const root = path.resolve(__dirname, '..');
const endpoint = 'https://sync.example.test/team/mcp';
const pairingCode = 'one-time-pairing-fixture';

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function main() {
  const out = path.join(root, 'output', 'secretary-start');
  await fs.mkdir(out, { recursive: true });
  const data = await fs.mkdtemp(path.join(out, 'test-profile-'));
  const apiPort = await freePort();
  const executablePath = process.env.BOSSTODO_TEST_EXECUTABLE || require('electron');
  const app = await electron.launch({
    executablePath, args: process.env.BOSSTODO_TEST_EXECUTABLE ? [] : ['.'], cwd: root,
    env: { ...process.env, BOSSTODO_USER_DATA_DIR: data, BOSSTODO_CACHE_DIR: path.join(data, 'cache'),
      BOSSTODO_API_PORT: String(apiPort), NODE_ENV: 'production',
      BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1', BOSSTODO_E2E_DISABLE_GPU: '1' }
  });
  try {
    const windowFor = name => app.windows().find(page => page.url().includes(name)) ||
      app.waitForEvent('window', { predicate: page => page.url().includes(name), timeout: 12000 });
    const main = await windowFor('task-manager');
    main.setDefaultTimeout(10000);
    const health = await fetch(`http://127.0.0.1:${apiPort}/api/health`);
    assert.equal((await health.json()).mode, 'diagnostics-only');
    const welcome = main.getByRole('dialog', { name: '欢迎使用 BossTodo' });
    await welcome.waitFor();
    await main.screenshot({ path: path.join(out, '01-welcome.png') });
    await welcome.getByRole('button', { name: '登录 / 注册' }).click();
    const settings = await windowFor('settings');
    settings.setDefaultTimeout(10000);
    await settings.locator('#cloud-service-url').waitFor();
    const login = settings.getByRole('button', { name: '登录并自动同步' });
    assert(await login.isDisabled(), 'Sync consent must be explicit');

    await app.evaluate(({ ipcMain, BrowserWindow }, { state, endpoint, pairingCode }) => {
      const records = [];
      const calls = [];
      const handle = (name, action) => {
        const channel = 'bosstodo:' + name;
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, _context, ...args) => action(...args));
      };
      handle('app:open-external', url => { globalThis.setupDownload = url; return true; });
      handle('clipboard:write-text', value => { globalThis.setupCopy = value; return true; });
      handle('cloud:state', () => state);
      handle('cloud:deletion-status', () => null);
      handle('cloud:login', () => {
        state.access = { allowed: true, guest: false };
        state.activeId = 'fixture';
        state.profiles = [{ id: 'fixture', signedIn: true, initialized: true, email: 'demo@example.test', serverUrl: 'https://sync.example.test/team' }];
        for (const window of BrowserWindow.getAllWindows()) window.webContents.send('bosstodo:cloud-state', state);
      });
      handle('cloud:agent-connection', () => ({ mcpUrl: endpoint, account: 'demo@example.test', skills: null }));
      handle('cloud:agent-list', () => ({ agents: records }));
      handle('cloud:agent-pairing-create', input => {
        globalThis.setupPairingConsumed = false;
        globalThis.setupPairingInput = input;
        return {
          pairingId: 'pairing-fixture', accountId: 'a'.repeat(64), status: 'pending', expiresAt: new Date(Date.now() + 600000).toISOString(),
          pairingCode, scopes: input.scopes,
          setupInstructions: `Connect bosstodo\nMCP ${endpoint}\npairingCode ${pairingCode}\naccountId ${'a'.repeat(64)}\ntools/list and get_context`
        };
      });
      handle('cloud:agent-pairing-status', () => {
        if (!globalThis.setupPairingConsumed) return { pairingId: 'pairing-fixture', status: 'pending',
          expiresAt: new Date(Date.now() + 600000).toISOString() };
        records.push({ agent_id: 'agent-fixture', display_name: 'Codex · 办公电脑', status: 'active',
          scopes: ['tasks:read'], last_used_at: new Date().toISOString() });
        return { pairingId: 'pairing-fixture', status: 'consumed', verified: true, agentId: 'agent-fixture' };
      });
      handle('cloud:agent-pairing-cancel', () => ({ cancelled: true }));
      handle('cloud:agent-rename', (id, name) => { calls.push(['rename', id, name]); records[0].display_name = name; return { agentId: id, displayName: name }; });
      handle('cloud:agent-update', (id, input) => { calls.push(['scopes', id, input]); records[0].scopes = input.scopes; return { agentId: id, scopes: input.scopes }; });
      handle('cloud:agent-revoke', id => { calls.push(['revoke', id]); records[0].status = 'revoked'; return { revoked: true }; });
      globalThis.setupAgentCalls = calls;
    }, { state: await settings.evaluate(() => window.bosstodo.cloud.state()), endpoint, pairingCode });

    await settings.locator('.consent-label input').check();
    await login.click();
    const connect = main.getByRole('dialog', { name: '连接我的 AI 秘书' });
    await connect.waitFor();
    await connect.getByText('自定义权限').click();
    await connect.getByLabel('修改联系人').uncheck();
    await connect.getByRole('button', { name: '一键复制给 AI' }).click();
    await connect.getByText('正在等待你的 AI 助手连接……', { exact: true }).waitFor();
    const text = await app.evaluate(() => globalThis.setupCopy);
    for (const item of [endpoint, pairingCode, 'bosstodo', 'tools/list', 'get_context']) assert(text.includes(item), item);
    assert(!text.includes('bosstodo_at_'));
    const pairing = await app.evaluate(() => globalThis.setupPairingInput);
    assert.equal(pairing.scopes.length, 8);
    assert(!pairing.scopes.includes('contacts:write'));
    assert.equal(pairing.name, undefined);
    assert.equal(pairing.clientId, undefined);
    assert.equal(await main.getByRole('button', { name: '复制密钥' }).count(), 0);
    await main.screenshot({ path: path.join(out, '02-waiting.png') });
    await connect.getByRole('button', { name: '重新复制' }).click();
    await main.getByText('已复制。把内容发给你常用的 AI 助手，它会完成接入。').waitFor();
    const copiedAgain = await app.evaluate(() => globalThis.setupCopy);
    assert(copiedAgain.includes(pairingCode), 'copy again must keep the one-time pairing code');
    assert.equal(await main.getByText('云端尚未返回完整的配对指令，请更新云服务后重试。').count(), 0);
    console.log('PASS Electron: welcome, explicit sign-in, automatic pairing name and scoped one-time handoff');

    await app.evaluate(() => { globalThis.setupPairingConsumed = true; });
    await main.getByRole('heading', { name: '你的 AI 秘书已就位' }).waitFor();
    await main.screenshot({ path: path.join(out, '03-connected.png') });
    await main.getByRole('button', { name: '开始使用 BossTodo' }).click();
    assert.equal(await main.getByRole('dialog', { name: '连接我的 AI 秘书' }).count(), 0);
    await main.locator('.workspace').waitFor();
    console.log('PASS Electron: automatic connection detection and first-value handoff');

    await main.evaluate(() => window.bosstodo.windows.showSettings({ tab: 'account', section: 'agent' }));
    await settings.getByRole('tab', { name: 'AI 秘书' }).click();
    await settings.getByText('Codex · 办公电脑').waitFor();
    assert.equal(await settings.getByRole('button', { name: '复制密钥' }).count(), 0);
    await settings.screenshot({ path: path.join(out, '04-manage-connections.png') });
    await settings.getByRole('button', { name: '管理', exact: true }).click();
    await settings.locator('#agent-connection-name').fill('办公秘书');
    await settings.getByRole('button', { name: '保存名称' }).click();
    await settings.getByText('办公秘书', { exact: true }).waitFor();
    await settings.getByLabel('修改事项').check();
    await settings.getByRole('button', { name: '保存权限' }).click();
    await settings.getByText('访问权限已更新。').waitFor();
    await settings.getByRole('button', { name: '重新配对' }).click();
    const modal = settings.getByRole('dialog', { name: '复制给 AI 助手' });
    await modal.waitFor();
    await modal.getByRole('button', { name: '复制指令' }).click();
    await modal.getByText('已复制到剪贴板，可以直接粘贴。').waitFor();
    await modal.getByRole('button', { name: '取消配对' }).click();
    await settings.getByText('已取消配对。').waitFor();
    const calls = await app.evaluate(() => globalThis.setupAgentCalls);
    assert(calls.some(call => call[0] === 'rename' && call[2] === '办公秘书'));
    assert(calls.some(call => call[0] === 'scopes' && call[2].scopes.includes('tasks:write')));
    console.log('PASS Electron: connection list, rename, scopes and re-pairing without persistent-key UI');
    assert.equal(await settings.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  } catch (error) {
    console.error('Onboarding state', JSON.stringify(await main.evaluate(async key => ({
      access: (await window.bosstodo.cloud.state()).access,
      dismissed: localStorage.getItem(key),
      tasks: (await window.bosstodo.snapshot()).tasks.length,
      dialogs: document.querySelectorAll('[role="dialog"]').length
    }), key).catch(() => null)));
    await main.screenshot({ path: path.join(out, 'packaged-failure.png') }).catch(() => {});
    throw error;
  } finally {
    await app.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
