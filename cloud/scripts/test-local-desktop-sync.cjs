'use strict';

// Exercise the running local Compose stack through real Electron IPC and OIDC.
// Never accepts a public origin or loads a user's existing desktop data.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { freePort } = require('./lib/test-cloud-runtime');
const desktop = process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(__dirname, '../../MoliTodo-source');
const { _electron: electron, chromium } = require(path.join(desktop, 'node_modules/playwright'));
const cloud = 'http://127.0.0.1:14318';
const output = path.resolve(__dirname, '../output/local-desktop-sync');

async function until(operation, label, timeout = 150000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { const result = await operation(); if (result) return result; } catch (error) { last = error; }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`${label}: ${last?.message || 'timeout'}`);
}

async function main() {
  await fs.mkdir(output, { recursive: true });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-local-sync-'));
  const realm = JSON.parse(await fs.readFile(path.resolve(__dirname, '../docker/local-keycloak/bosstodo-mcp-realm.json'), 'utf8'));
  const user = realm.users.find(item => item.email === 'boss@local.bosstodo');
  assert(user, 'Local acceptance user must be present');
  const checks = [];
  const pass = name => { checks.push(name); console.log(`PASS ${name}`); };
  const apps = new Set();
  let browser;
  let lastDevice;
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: false, status: 'running' }));
  async function open(name) {
    const app = await electron.launch({
      executablePath: path.join(desktop, 'node_modules/electron/dist/electron.exe'),
      args: [path.join(__dirname, 'lib/electron-test-entry.cjs')], cwd: desktop,
      env: { ...process.env, NODE_ENV: 'production', BOSSTODO_DESKTOP_ROOT: desktop,
        BOSSTODO_USER_DATA_DIR: path.join(directory, name), BOSSTODO_API_PORT: String(await freePort()),
        BOSSTODO_E2E_DISABLE_GPU: '1', BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1',
        BOSSTODO_CLOUD_ORIGIN: cloud, BOSSTODO_ALLOW_LOOPBACK_CLOUD: '1' }
    });
    apps.add(app);
    const page = await until(() => app.windows().find(item => item.url().includes('task-manager')), 'Task window');
    await page.locator('.workspace').waitFor();
    const device = { app, page };
    lastDevice = device;
    return device;
  }
  async function login(device) {
    await device.app.evaluate(({ shell }) => {
      globalThis.acceptanceAuthUrls = [];
      shell.openExternal = async url => { globalThis.acceptanceAuthUrls.push(url); };
    });
    await device.page.evaluate(() => window.bosstodo.windows.showSettings({ tab: 'account', section: 'sync' }));
    const settings = await until(() => device.app.windows().find(item => item.url().includes('settings')), 'Settings');
    device.settings = settings;
    await settings.locator('#cloud-service-url').waitFor();
    assert.equal(await settings.locator('#cloud-service-url').inputValue(), cloud);
    await settings.getByRole('checkbox').check();
    await settings.getByRole('button', { name: '登录并自动同步', exact: true }).click();
    const authUrl = await until(() => device.app.evaluate(() => globalThis.acceptanceAuthUrls.shift()), 'Authorization URL');
    const url = new URL(authUrl);
    assert.equal(url.origin, 'http://127.0.0.1:18081');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(authUrl);
      await page.locator('#username').fill(user.email);
      await page.locator('#password').fill(user.credentials[0].value);
      await page.locator('#kc-login').click();
      await page.waitForURL(url => url.pathname === '/callback', { timeout: 30000 });
      await until(async () => {
        const state = await device.page.evaluate(() => window.bosstodo.cloud.state());
        if (state.error) throw new Error(state.error);
        return !state.busy && state.sync.phase === 'synced' && state.profiles.find(p => p.id === state.activeId)?.signedIn;
      }, 'Desktop login and first sync');
    } finally { await context.close(); }
  }
  const tasks = device => device.page.evaluate(() => window.bosstodo.snapshot()).then(s => s.tasks);
  try {
    for (const origin of [cloud, 'http://127.0.0.1:14319']) {
      const response = await fetch(`${origin}/health/ready`);
      assert(response.ok && (await response.json()).ok);
    }
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-proxy-server'] });
    const a = await open('device-a');
    const guest = await a.page.evaluate(() => window.bosstodo.cloud.state());
    assert(guest.access.guest);
    await assert.rejects(() => a.page.evaluate(() => window.bosstodo.cloud.agentConnection()), /请先登录/);
    const stamp = require('node:crypto').randomUUID().slice(0, 8);
    const guestTask = await a.page.evaluate(title => window.bosstodo.tasks.create({ title }), `Guest only ${stamp}`);
    assert((await tasks(a)).some(task => task.id === guestTask.id));
    pass('Guest offline workspace works and Agent requires login with a clear message');
    await login(a);
    assert(!(await tasks(a)).some(task => task.id === guestTask.id), 'Guest data must stay separate');
    const connection = await a.page.evaluate(() => window.bosstodo.cloud.agentConnection());
    assert.equal(connection.mcpUrl, 'http://127.0.0.1:14319/mcp');
    pass('Real Keycloak PKCE login, secure session, automatic cloud connection and MCP discovery');
    const task = await a.page.evaluate(title => window.bosstodo.tasks.create({ title }), `Sync acceptance ${stamp}`);
    assert(task.id, 'Created task must have an ID');
    await until(async () => {
      const state = await a.page.evaluate(() => window.bosstodo.cloud.state());
      if (state.sync.phase === 'error') throw new Error(`Upload failed: ${state.sync.errorCode}`);
      return state.sync.phase === 'synced' && state.sync.pending === 0;
    }, 'First device automatic upload');
    pass('First device drained the outbox automatically');
    const b = await open('device-b');
    await login(b);
    await until(async () => {
      const list = await tasks(b);
      return list.some(t => t.id === task.id);
    }, 'Second device download');
    await b.page.evaluate(({ id, title }) => window.bosstodo.tasks.update(id, { title }), { id: task.id, title: `Second device ${stamp}` });
    await until(async () => (await tasks(a)).some(t => t.id === task.id && t.title === `Second device ${stamp}`), 'Automatic reverse sync');
    pass('Two real Electron clients automatically upload, download and read back the same task');
    await a.app.evaluate(({ net }) => { globalThis.acceptanceOnline = net.isOnline; net.isOnline = () => false; });
    const offline = await a.page.evaluate(title => window.bosstodo.tasks.create({ title }), `Offline queue ${stamp}`);
    await until(async () => {
      const state = await a.page.evaluate(() => window.bosstodo.cloud.state());
      return state.sync.phase === 'offline' && state.sync.pending > 0 && state.access.allowed;
    }, 'Offline queue retained');
    assert(!(await tasks(b)).some(t => t.id === offline.id));
    await a.app.evaluate(({ net }) => { net.isOnline = globalThis.acceptanceOnline; });
    await until(async () => (await tasks(b)).some(t => t.id === offline.id), 'Automatic reconnect upload');
    pass('Offline changes stay local and automatically upload after connectivity returns');
    await a.app.close(); apps.delete(a.app);
    const restarted = await open('device-a');
    await until(async () => {
      const state = await restarted.page.evaluate(() => window.bosstodo.cloud.state());
      return state.sync.phase === 'synced' && state.access.allowed;
    }, 'Restart resumed encrypted session');
    assert((await tasks(restarted)).some(t => t.id === offline.id));
    pass('Restart preserves tasks, encrypted login and automatic synchronization');
    await restarted.page.evaluate(() => window.bosstodo.windows.showSettings({ tab: 'account', section: 'sync' }));
    const settings = await until(() => restarted.app.windows().find(w => w.url().includes('settings')), 'Synced settings');
    await settings.locator('.state-badge').filter({ hasText: '已同步' }).waitFor();
    await settings.screenshot({ path: path.join(output, 'synced.png') });
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: true, checks, cloud, productionDataTouched: false, isolatedDesktopData: true }, null, 2));
  } catch (error) {
    const state = await lastDevice?.page.evaluate(() => window.bosstodo.cloud.state()).catch(() => null);
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: false, checks, error: error.message, state, productionDataTouched: false }, null, 2));
    throw error;
  } finally {
    await browser?.close();
    for (const app of apps) await app.close().catch(() => {});
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
