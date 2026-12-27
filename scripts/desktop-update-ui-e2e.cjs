const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { _electron: electron } = require('playwright');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'output', 'settings-updater');
const checks = [];
async function freePort() {
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}
async function windowFor(app, part) {
  return app.windows().find(page => page.url().includes(part))
    || app.waitForEvent('window', { predicate: page => page.url().includes(part), timeout: 15000 });
}
async function main() {
  const parent = path.join(root, 'tmp', 'settings-updater-tests');
  await fs.mkdir(parent, { recursive: true });
  await fs.mkdir(output, { recursive: true });
  const profile = await fs.mkdtemp(path.join(parent, 'profile-'));
  const fixture = Buffer.alloc(2 * 1024 * 1024, 0x5a);
  fixture.write('BossTodo isolated update fixture; never executed.');
  const sha512 = crypto.createHash('sha512').update(fixture).digest('base64');
  const releaseId = crypto.randomUUID();
  const version = '9.0.0';
  const name = 'BossTodo Setup 9.0.0.exe';
  const filePath = `/releases/files/${releaseId}/${encodeURIComponent(name)}`;
  let published = false;
  let corrupted = false;
  let holdFile;
  let releaseHold;
  const requests = [];
  const server = http.createServer(async (request, response) => {
    requests.push({ path: request.url, method: request.method });
    const route = new URL(request.url, 'http://127.0.0.1').pathname;
    if (route === '/releases/windows-x64/current') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ code: 'OK', message: '完成', data: published ? {
        published: true, publishedAt: '2026-12-25T00:00:00Z', version, releaseId,
        files: [{ name, size: fixture.length, sha512 }] } : null }));
    } else if (route === '/releases/windows-x64/latest.yml') {
      response.setHeader('content-type', 'text/yaml');
      response.end(`version: ${version}\nfiles:\n  - url: ${filePath}\n    sha512: ${sha512}\n    size: ${fixture.length}\npath: ${filePath}\nsha512: ${sha512}\nreleaseDate: '2026-12-25T00:00:00Z'\n`);
    } else if (route === filePath) {
      if (holdFile) await holdFile;
      const bytes = Buffer.from(fixture);
      if (corrupted) bytes[0] ^= 0xff;
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length });
      for (let offset = 0; offset < bytes.length; offset += 131072) {
        if (response.destroyed) break;
        response.write(bytes.subarray(offset, offset + 131072));
        await new Promise(resolve => setTimeout(resolve, 160));
      }
      response.end();
    } else { response.writeHead(404); response.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let app, settings;
  try {
    app = await electron.launch({ executablePath: require('electron'), cwd: root, args: ['.'],
      env: { ...process.env, NODE_ENV: 'production', BOSSTODO_USER_DATA_DIR: profile,
        BOSSTODO_CACHE_DIR: path.join(profile, 'cache'), BOSSTODO_API_PORT: String(await freePort()),
        BOSSTODO_CLOUD_ORIGIN: origin, BOSSTODO_ALLOW_LOOPBACK_CLOUD: '1',
        BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1', BOSSTODO_E2E_DISABLE_GPU: '1' } });
    assert.equal(path.resolve(await app.evaluate(({ app }) => app.getPath('userData'))), profile);
    const manager = await windowFor(app, 'task-manager');
    await manager.locator('.workspace').waitFor();
    await manager.evaluate(async () => {
      const list = await window.bosstodo.lists.save({ name: '客户方案' });
      await window.bosstodo.contacts.save({ name: '示例联系人' });
      await window.bosstodo.tasks.create({ title: '确认客户方案', listId: list.id,
        reminders: [{ remindAt: new Date(Date.now() + 86400000).toISOString(), kind: 'do' }] });
      await window.bosstodo.windows.showSettings({ tab: 'data' });
    });
    settings = await windowFor(app, 'settings');
    settings.setDefaultTimeout(12000);
    await settings.locator('.data-counts').waitFor();
    assert.deepEqual(await settings.locator('.data-counts dd').allTextContents(), ['1', '1', '2', '1']);
    const shot = async name => settings.screenshot({ path: path.join(output, `${name}.png`), scale: 'css', animations: 'disabled' });
    await shot('data-management');
    await settings.getByRole('button', { name: '清空本机资料', exact: true }).click();
    const confirm = settings.getByRole('dialog', { name: '清空本机工作区？' });
    await confirm.waitFor();
    await shot('clear-confirmation');
    await confirm.getByRole('button', { name: '取消', exact: true }).click();
    assert.deepEqual(await settings.locator('.data-counts dd').allTextContents(), ['1', '1', '2', '1']);
    await settings.getByRole('button', { name: '清空本机资料', exact: true }).click();
    await confirm.getByRole('button', { name: '确认清空', exact: true }).click();
    await settings.getByText('本机资料已清空。', { exact: true }).waitFor();
    assert.deepEqual(await settings.locator('.data-counts dd').allTextContents(), ['0', '0', '1', '0']);
    assert.equal((await manager.evaluate(() => window.bosstodo.snapshot({ includeDeleted: true }))).tasks.length, 0);
    checks.push('真实资料数量、取消清理、确认清理与业务回读');
    await settings.getByRole('button', { name: '基础设置', exact: true }).click();
    await settings.getByRole('region', { name: '桌面自动更新', exact: true }).waitFor();
    const telemetry = settings.getByRole('switch', { name: '分享设备诊断信息' });
    assert.equal(await telemetry.getAttribute('aria-checked'), 'false');
    await telemetry.click();
    assert.equal((await settings.evaluate(() => window.bosstodo.config.get())).updateTelemetryEnabled, true);
    checks.push('诊断信息默认关闭，可选启用且保留其他设置');

    // Use the real NSIS updater and Electron HTTP executor, in a dedicated
    // cache, with inert fixture bytes. Only installation/dialog decisions are
    // intercepted; no downloaded file can execute in this test.
    async function configureUpdater(cacheName) {
      await app.evaluate(async ({ app, BrowserWindow, ipcMain }, input) => {
        const require = process.mainModule.require('node:module').createRequire(`${input.root}/package.json`);
        const path = require('node:path');
        const fs = require('node:fs/promises');
        const { NsisUpdater } = require('electron-updater');
        const { DesktopUpdateService } = require(path.join(input.root, 'src/main/desktop-update-service'));
        globalThis.acceptanceUpdates?.service.dispose();
        const config = path.join(app.getPath('userData'), `${input.cacheName}.yml`);
        await fs.writeFile(config, `updaterCacheDirName: ${input.cacheName}\n`);
        const updater = new NsisUpdater();
        updater.forceDevUpdateConfig = true;
        updater.disableDifferentialDownload = true;
        updater.updateConfigPath = config;
        Object.defineProperty(updater.app, 'baseCachePath', { value: path.join(app.getPath('userData'), 'isolated-update-cache') });
        updater.logger = { info() {}, warn() {}, debug() {}, error() {} };
        const record = { updater, prompts: [], installs: [], states: [] };
        updater.quitAndInstall = (...args) => record.installs.push(args);
        record.service = new DesktopUpdateService({ app, updater,
          dialog: { showMessageBox: async options => { record.prompts.push(options); return { response: 1 }; } },
          getCloudBaseUrl: () => input.origin, platform: 'win32', arch: 'x64',
          onState: state => {
            record.states.push(state);
            for (const window of BrowserWindow.getAllWindows()) window.webContents.send('bosstodo:update-state', state);
          } });
        globalThis.acceptanceUpdates = record;
        ipcMain.removeHandler('bosstodo:app:update-state');
        ipcMain.handle('bosstodo:app:update-state', () => record.service.getState());
        ipcMain.removeHandler('bosstodo:app:update-check');
        ipcMain.handle('bosstodo:app:update-check', () => record.service.checkNow());
        void record.service.start();
      }, { root, origin, cacheName });
    }
    holdFile = new Promise(resolve => { releaseHold = resolve; });
    await configureUpdater('verified-fixture');
    const emptyLabel = settings.getByText(`当前版本 ${require('../package.json').version} · 暂无可用更新`, { exact: true });
    await emptyLabel.waitFor();
    const before = requests.length;
    await settings.getByRole('button', { name: '检查更新', exact: true }).click();
    await settings.waitForFunction(() => document.querySelector('.update-actions button')?.disabled === false);
    await emptyLabel.waitFor();
    assert(requests.length > before);
    assert(requests.every(request => request.path.endsWith('/current')));
    assert.equal(await settings.locator('.update-error').count(), 0);
    await shot('empty-channel');
    checks.push('空频道首次检查与手动复查均正常，不请求清单；发布后可再次检查');
    published = true;
    await settings.getByRole('button', { name: '检查更新', exact: true }).click();
    await settings.waitForFunction(() => document.querySelector('.update-copy small')?.textContent.includes('已发现新版本'));
    releaseHold(); holdFile = null;
    await settings.getByRole('progressbar').waitFor();
    await shot('automatic-download');
    await settings.getByText(/更新已下载并校验，可以安装/).waitFor({ timeout: 30000 });
    const completed = await app.evaluate(async ({ app }) => {
      const require = process.mainModule.require.bind(process.mainModule);
      const fs = require('node:fs/promises');
      const crypto = require('node:crypto');
      const record = globalThis.acceptanceUpdates;
      const file = record.updater.downloadedUpdateHelper.file;
      return { sha512: crypto.createHash('sha512').update(await fs.readFile(file)).digest('base64'),
        prompts: record.prompts, installs: record.installs,
        states: record.states.map(value => value.status), insideProfile: file.startsWith(app.getPath('userData')),
        interval: Boolean(record.service.timer) };
    });
    assert.equal(completed.sha512, sha512);
    assert(completed.insideProfile && completed.interval);
    assert.equal(completed.prompts.length, 1);
    assert.deepEqual(completed.prompts[0].buttons, ['重启并安装', '稍后']);
    assert.equal(completed.installs.length, 0);
    assert(completed.states.includes('downloading') && completed.states.includes('downloaded'));
    await shot('update-ready');
    await app.evaluate(async () => {
      const record = globalThis.acceptanceUpdates;
      await record.service.handleDownloaded({ version: '9.0.0' });
      await record.service.checkNow({ automatic: true });
    });
    assert.equal(await app.evaluate(() => globalThis.acceptanceUpdates.prompts.length), 1);
    checks.push('真实本机文件自动下载、SHA-512校验、自动提示、稍后不安装、自动检查不重复提示');
    published = false;
    await settings.getByRole('button', { name: '查看安装提示', exact: true }).click();
    await settings.getByText('此版本已撤回或无法核验，未安装。', { exact: true }).waitFor();
    assert.equal(await app.evaluate(() => globalThis.acceptanceUpdates.installs.length), 0);
    await shot('withdrawn-update');
    checks.push('已下载版本撤回后复核拦截安装');
    published = true; corrupted = true;
    await configureUpdater('corrupted-fixture');
    await settings.getByText('更新文件校验未通过，已阻止安装。', { exact: true }).waitFor({ timeout: 30000 });
    assert.equal(await app.evaluate(() => globalThis.acceptanceUpdates.prompts.length), 0);
    assert.equal(await app.evaluate(() => globalThis.acceptanceUpdates.installs.length), 0);
    checks.push('真实损坏文件被electron-updater哈希校验拒绝，无安装提示');
    assert(requests.some(request => request.path === filePath));
    assert.equal(await settings.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await fs.writeFile(path.join(output, 'acceptance.json'), JSON.stringify({ passed: true, checks,
      realFileDownload: true, realElectronUpdater: true, nativePromptOptionsVerified: true,
      installerExecuted: false, productionDataTouched: false, requests }, null, 2));
    console.log(JSON.stringify({ passed: true, checks, output }, null, 2));
  } catch (error) {
    if (app) console.error('Update acceptance diagnostics:', await app.evaluate(() => ({
      state: globalThis.acceptanceUpdates?.service.getState(),
      states: globalThis.acceptanceUpdates?.states,
      prompts: globalThis.acceptanceUpdates?.prompts.length
    })).catch(() => ({})), requests);
    if (settings && !settings.isClosed()) await settings.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    releaseHold?.();
    if (app) await app.evaluate(() => globalThis.acceptanceUpdates?.service.dispose()).catch(() => {});
    await app?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
