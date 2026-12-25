'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('playwright');
const manifest = require('../package.json');
const { PUBLIC_CLOUD_URL } = require('../src/main/cloud/default-cloud');
const expectedDefaultUrl = process.env.NODE_ENV === 'development' ? 'http://127.0.0.1:14318/bosstodo' : PUBLIC_CLOUD_URL;

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function run() {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-public-'));
  const executable = process.env.BOSSTODO_TEST_EXECUTABLE;
  const app = await electron.launch({
    executablePath: executable || require('electron'),
    args: executable ? [] : ['.'],
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, NODE_ENV: 'production', BOSSTODO_USER_DATA_DIR: data,
      BOSSTODO_CACHE_DIR: path.join(data, 'cache'), BOSSTODO_API_PORT: String(await freePort()),
      BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1', BOSSTODO_E2E_DISABLE_GPU: '1',
      BOSSTODO_CLOUD_ORIGIN: '' }
  });
  try {
    const window = app.windows().find(page => page.url().includes('task-manager'))
      || await app.waitForEvent('window', { predicate: page => page.url().includes('task-manager') });
    await window.locator('.workspace').waitFor();
    const result = await app.evaluate(({ app }) => ({ name: app.getName(), version: app.getVersion() }));
    assert.equal(result.name, 'BossTodo');
    assert.equal(result.version, manifest.version);
    const state = await window.evaluate(() => window.bosstodo.cloud.state());
    assert.equal(state.defaultServerUrl, expectedDefaultUrl);
    await window.evaluate(() => window.bosstodo.windows.showSettings({ tab: 'account', section: 'sync' }));
    const settings = app.windows().find(page => page.url().includes('settings'))
      || await app.waitForEvent('window', { predicate: page => page.url().includes('settings') });
    await settings.locator('#cloud-service-url').waitFor();
    assert.equal(await settings.locator('#cloud-service-url').inputValue(), expectedDefaultUrl);
    await settings.locator('#cloud-service-url').fill('https://sync.example.test/bosstodo');
    assert.equal(await settings.locator('#cloud-service-url').inputValue(), 'https://sync.example.test/bosstodo');
    await settings.locator('#cloud-service-url').fill(expectedDefaultUrl);
    if (process.env.NODE_ENV === 'development') {
      assert.match(await settings.locator('.service-url-hint').innerText(), /127\.0\.0\.1:14318\/bosstodo/);
      assert.match(await settings.locator('.service-url-hint').innerText(), /15432/);
      assert.match(await settings.locator('.service-url-hint').innerText(), /不是登录地址/);
    }
    if (process.env.BOSSTODO_TEST_SCREENSHOT) {
      await fs.mkdir(path.dirname(process.env.BOSSTODO_TEST_SCREENSHOT), { recursive: true });
      await settings.screenshot({ path: process.env.BOSSTODO_TEST_SCREENSHOT });
    }
    console.log(JSON.stringify({ ok: true, ...result, defaultServerUrl: state.defaultServerUrl,
      settingsValueVerified: true, customServerEditable: true, packaged: Boolean(executable), isolatedData: true }));
  } finally {
    await app.close();
    await fs.rm(data, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
