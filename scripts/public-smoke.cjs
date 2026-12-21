'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('playwright');

async function run() {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-public-'));
  const app = await electron.launch({
    executablePath: require('electron'), args: ['.'], cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, NODE_ENV: 'production', BOSSTODO_USER_DATA_DIR: data,
      BOSSTODO_CACHE_DIR: path.join(data, 'cache'), BOSSTODO_API_PORT: '0',
      BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1', BOSSTODO_E2E_DISABLE_GPU: '1',
      BOSSTODO_CLOUD_ORIGIN: '' }
  });
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    const result = await app.evaluate(async ({ app, BrowserWindow }) => ({
      name: app.getName(), version: app.getVersion(),
      windows: BrowserWindow.getAllWindows().map(item => ({ title: item.getTitle(), destroyed: item.isDestroyed() }))
    }));
    assert.equal(result.name, 'BossTodo');
    assert.equal(result.version, '3.0.0-dev.1');
    assert(result.windows.some(item => !item.destroyed));
    console.log(JSON.stringify({ ok: true, name: result.name, version: result.version, windows: result.windows.length, isolatedData: true }));
  } finally {
    await app.close();
    await fs.rm(data, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
