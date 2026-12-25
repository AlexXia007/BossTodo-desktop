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
    const displayName = settings.getByLabel(/^界面显示名称/);
    const secretaryName = settings.getByLabel(/^秘书如何称呼你/);
    await displayName.fill('我');
    await settings.getByRole('button', { name: '保存显示名称', exact: true }).click();
    await settings.getByText('界面显示名称已保存', { exact: true }).waitFor();
    const task = await manager.evaluate(() => window.bosstodo.tasks.create({ title: '独立称呼验收事项', ownerType: 'boss' }));
    const row = manager.locator('.task-row').filter({ hasText: '独立称呼验收事项' });
    await row.locator('.owner').getByText('我', { exact: true }).waitFor();
    await secretaryName.fill('夏总');
    await settings.getByLabel(/个人基本信息/).fill('尚未保存的草稿');
    await settings.getByRole('button', { name: '保存秘书称呼', exact: true }).click();
    await settings.getByText('秘书称呼已保存在本机，联网后会自动同步。', { exact: true }).waitFor();
    const nameOnly = await settings.evaluate(() => window.bosstodo.cloud.personalization());
    assert.equal(nameOnly.fields.preferredName, '夏总');
    assert.equal(nameOnly.fields.personalInfo, '', 'Saving the secretary name must not submit unrelated draft fields');
    await settings.getByLabel(/个人基本信息/).fill('隔离测试：负责小团队经营');
    await settings.getByLabel(/安排习惯/).fill('会议默认提前10分钟和2分钟提醒');
    await settings.getByLabel(/助手设置/).fill('只问关键问题，提醒先说时间');
    await settings.getByRole('button', { name: '保存个性化', exact: true }).click();
    await settings.getByText('秘书个性化已保存在本机，联网后会自动同步。', { exact: true }).waitFor();
    const reread = await settings.evaluate(() => window.bosstodo.cloud.personalization());
    assert.equal(reread.syncState, 'pending');
    assert.equal(reread.fields.assistantSettings, '只问关键问题，提醒先说时间');
    assert.equal(reread.fields.preferredName, '夏总');
    assert.equal((await settings.evaluate(() => window.bosstodo.cloud.userAddress())).address, '我');
    assert.equal((await manager.evaluate(id => window.bosstodo.tasks.get(id), task.id)).ownerType, 'boss');
    await row.locator('.owner').getByText('我', { exact: true }).waitFor();
    const invalidNames = await settings.evaluate(async () => {
      const fields = (await window.bosstodo.cloud.personalization()).fields;
      const results = [];
      for (const preferredName of ['夏总\n额外一行', '甲'.repeat(25)]) {
        try { await window.bosstodo.cloud.savePersonalization({ ...fields, preferredName }); results.push(false); }
        catch { results.push(true); }
      }
      return results;
    });
    assert.deepEqual(invalidNames, [true, true]);
    assert.equal((await settings.evaluate(() => window.bosstodo.cloud.personalization())).fields.preferredName, '夏总');
    await settings.reload();
    await settings.getByRole('button', { name: '秘书个性化', exact: true }).click();
    await settings.getByLabel(/助手设置/).waitFor();
    await settings.waitForFunction(() => [...document.querySelectorAll('textarea')].some(el => el.value === '只问关键问题，提醒先说时间'));
    assert.equal(await settings.locator('#user-address').inputValue(), '我');
    assert.equal(await settings.locator('#secretary-address').inputValue(), '夏总');
    await settings.locator('#secretary-address').fill('');
    await settings.getByRole('button', { name: '保存个性化', exact: true }).click();
    await settings.waitForFunction(() => !document.querySelector('.personalization-form button[type=submit]')?.disabled);
    assert.equal((await settings.evaluate(() => window.bosstodo.cloud.personalization())).fields.preferredName, '');
    assert.equal((await settings.evaluate(() => window.bosstodo.cloud.userAddress())).address, '我');
    await settings.locator('#secretary-address').fill('夏总');
    await settings.getByRole('button', { name: '保存个性化', exact: true }).click();
    await settings.waitForFunction(() => !document.querySelector('.personalization-form button[type=submit]')?.disabled);
    for (const width of [900, 760]) {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()
        .find(win => win.webContents.getURL().includes('#/settings')).setSize(width, 720), width);
      await settings.locator('main').evaluate(el => { el.scrollTop = 0; });
      const explanation = settings.getByRole('complementary', { name: '个性化使用说明' });
      if (!(await explanation.locator('details').evaluate(el => el.open))) await explanation.locator('summary').click();
      assert(await settings.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Settings content overflowed');
      assert(await explanation.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Explanation overflowed');
      await settings.screenshot({ path: path.join(output, `personalization-rules-${width}.png`) });
      await explanation.locator('summary').click();
      await settings.locator('main').evaluate(el => { el.scrollTop = 0; });
      await settings.screenshot({ path: path.join(output, `personalization-${width}.png`) });
    }
    await fs.writeFile(path.join(output, 'acceptance.json'), JSON.stringify({ passed: true,
      isolatedProfile: true, productionDataTouched: false, gui: true,
      checks: ['independent interface and secretary names', 'task owner display updates without changing owner identity', 'name length and single-line validation', 'clear and reload persistence', 'memory guidance', 'actual save and IPC readback', '900px and 760px layout'],
      modelBehaviorEvaluated: false }, null, 2));
    console.log('PASS personalization guide, disclosure, real save/readback, reload and two window sizes');
  } finally { await app.close(); }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
