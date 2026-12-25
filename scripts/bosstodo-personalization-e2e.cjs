const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { _electron: electron } = require('playwright');

async function freePort() {
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return String(port);
}

async function windowFor(app, name) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const page = app.windows().find(item => item.url().includes(name));
    if (page) return page;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Window did not open: ${name}`);
}

async function main() {
  const root = path.resolve(__dirname, '..');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-personalization-ui-'));
  const output = path.join(root, 'output/personalization-program');
  await fs.mkdir(output, { recursive: true });
  const app = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'),
    cwd: root, args: ['--disable-gpu', '--no-sandbox', '.'], env: {
      ...process.env, NODE_ENV: 'production', BOSSTODO_USER_DATA_DIR: profile,
      BOSSTODO_API_PORT: await freePort(), BOSSTODO_E2E_DISABLE_GPU: '1', BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1'
    } });
  try {
    const manager = await windowFor(app, 'task-manager');
    await manager.locator('.workspace').waitFor();
    await manager.evaluate(() => window.bosstodo.windows.showSettings({ tab: 'personalization' }));
    const settings = await windowFor(app, 'settings');
    await settings.getByRole('button', { name: '秘书个性化', exact: true }).click();
    const guide = settings.getByRole('complementary', { name: '个性化使用说明' });
    await guide.waitFor();
    assert.match(await guide.innerText(), /请记住/);
    assert.equal(await guide.locator('details').getAttribute('open'), null);
    await guide.locator('summary').click();
    await guide.getByText(/本次明确的要求优先于长期习惯/).waitFor();
    assert.match(await guide.innerText(), /取决于所用 Agent/);
    await settings.getByLabel(/个人基本信息/).fill('隔离测试：负责小团队经营');
    await settings.getByLabel(/安排习惯/).fill('会议默认提前10分钟和2分钟提醒');
    await settings.getByLabel(/助手设置/).fill('只问关键问题，提醒先说时间');
    await settings.getByRole('button', { name: '保存个性化', exact: true }).click();
    await settings.getByText('秘书个性化已保存在本机，联网后会自动同步。', { exact: true }).waitFor();
    const reread = await settings.evaluate(() => window.bosstodo.cloud.personalization());
    assert.equal(reread.syncState, 'pending');
    assert.equal(reread.fields.assistantSettings, '只问关键问题，提醒先说时间');
    await settings.reload();
    await settings.getByRole('button', { name: '秘书个性化', exact: true }).click();
    await settings.getByLabel(/助手设置/).waitFor();
    await settings.waitForFunction(() => [...document.querySelectorAll('textarea')].some(el => el.value === '只问关键问题，提醒先说时间'));
    for (const width of [900, 760]) {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()
        .find(win => win.webContents.getURL().includes('#/settings')).setSize(width, 720), width);
      const explanation = settings.getByRole('complementary', { name: '个性化使用说明' });
      if (!(await explanation.locator('details').evaluate(el => el.open))) await explanation.locator('summary').click();
      assert(await settings.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Settings content overflowed');
      assert(await explanation.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Explanation overflowed');
      await settings.screenshot({ path: path.join(output, `personalization-rules-${width}.png`) });
      await explanation.locator('summary').click();
      await settings.screenshot({ path: path.join(output, `personalization-${width}.png`) });
    }
    await fs.writeFile(path.join(output, 'acceptance.json'), JSON.stringify({ passed: true,
      isolatedProfile: true, productionDataTouched: false, gui: true,
      checks: ['memory guidance', 'expandable precedence explanation', 'actual save and IPC readback', 'reload persistence', '900px and 760px layout'],
      modelBehaviorEvaluated: false }, null, 2));
    console.log('PASS personalization guide, disclosure, real save/readback, reload and two window sizes');
  } finally { await app.close(); }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
