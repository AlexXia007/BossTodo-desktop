const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

async function waitForWindow(app, predicate, timeout = 10000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const window = app.windows().find(predicate)
    if (window) return window
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('设置窗口未打开')
}

async function openSection(settings, section) {
  const expectedHeading = {
    profile: '个人资料',
    security: '登录与安全',
    sync: '云端同步',
    agent: 'Agent 连接'
  }[section]
  const urlChange = settings.waitForURL(url => url.toString().includes(`section=${section}`), { timeout: 10000 })
  await settings.evaluate(sectionValue => window.bosstodo.windows.showSettings({ tab: 'account', section: sectionValue }), section)
  await urlChange
  await settings.waitForLoadState('domcontentloaded')
  try {
    await settings.locator('.account-content').getByRole('heading', { name: expectedHeading, exact: true }).first().waitFor({ timeout: 10000 })
  } catch (error) {
    console.error('section render mismatch', { section, url: settings.url(), text: (await settings.locator('main').innerText()).slice(0, 500) })
    throw error
  }
}

async function main() {
  const root = path.resolve(__dirname, '..')
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-account-settings-'))
  let app
  try {
    app = await electron.launch({
      executablePath: process.env.BOSSTODO_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
      args: process.env.BOSSTODO_E2E_EXECUTABLE ? [] : ['--disable-gpu', '--no-sandbox', '.'], cwd: root,
      env: { ...process.env, NODE_ENV: 'production', BOSSTODO_USER_DATA_DIR: userDataDir,
        BOSSTODO_API_PORT: '12436', BOSSTODO_E2E_DISABLE_GPU: '1', BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1' }
    })
    const taskManager = await waitForWindow(app, window => window.url().includes('task-manager'))
    await taskManager.locator('.workspace').waitFor()
    await taskManager.evaluate(() => window.bosstodo.windows.showSettings({ tab: 'account', section: 'sync' }))
    const settings = await waitForWindow(app, window => window.url().includes('settings'))
    await settings.waitForLoadState('domcontentloaded')
    await settings.locator('.account-center').waitFor()

    assert.equal(await settings.getByRole('button', { name: '账号中心', exact: true }).count(), 1)
    assert.equal(await settings.locator('.settings-body > nav > button').count(), 5, '一级设置包含秘书个性化和账号中心，不重复账号入口')
    assert.equal(await settings.getByRole('heading', { name: '云端同步', exact: true }).count(), 1)

    await settings.getByRole('tab', { name: 'Agent 连接', exact: true }).click()
    await settings.getByRole('heading', { name: 'Agent 连接', exact: true }).waitFor()
    await settings.getByRole('tab', { name: '云端同步', exact: true }).click()
    await settings.getByRole('heading', { name: '云端同步', exact: true }).waitFor()

    await openSection(settings, 'agent')
    console.log('agent route', settings.url(), (await settings.locator('main').innerText()).slice(0, 240))
    assert.equal(await settings.getByRole('heading', { name: 'Agent 连接', exact: true }).count(), 1)
    assert.equal(await settings.getByRole('button', { name: '先登录账号与同步', exact: true }).count(), 1)
    assert.equal(await settings.evaluate(() => window.bosstodo.clipboard.writeText('BossTodo clipboard regression')), true, 'Electron 原生剪贴板通道可用')

    await openSection(settings, 'security')
    assert.equal(await settings.getByRole('heading', { name: '登录与安全', exact: true }).count(), 1)
    assert.equal(await settings.getByRole('heading', { name: '修改密码', exact: true }).count(), 0, '未登录不展示密码表单')
    assert.equal(await settings.getByRole('heading', { name: '尚未登录', exact: true }).count(), 1, '未登录只显示登录引导')
    assert.equal(await settings.getByRole('button', { name: '登录并同步', exact: true }).count(), 1)

    await openSection(settings, 'profile')
    assert.equal(await settings.locator('.account-heading h2').textContent(), '个人资料')
    assert.equal(await settings.getByRole('heading', { name: '尚未登录', exact: true }).count(), 1)
    assert.equal(await settings.getByLabel('手机号').count(), 0, '未登录不展示缓存手机号')
    assert.equal(await settings.locator('.identity-card').count(), 0, '未登录不重复展示账号卡')
    await settings.getByRole('button', { name: '秘书个性化', exact: true }).click()
    await settings.getByRole('heading', { name: '秘书个性化', exact: true }).waitFor()
    const address = settings.locator('#user-address')
    await address.waitFor()
    assert.equal(await address.inputValue(), '老板')
    const testTask = await taskManager.evaluate(() => window.bosstodo.tasks.create({ title: '给老板的原文', ownerType: 'boss' }))
    const row = taskManager.locator('.task-row').filter({ hasText: '给老板的原文' })
    await row.locator('.owner').getByText('老板', { exact: true }).waitFor()
    await address.fill('我')
    await settings.getByRole('button', { name: '保存显示名称' }).click()
    await row.locator('.owner').getByText('我', { exact: true }).waitFor()
    assert.equal((await taskManager.evaluate(id => window.bosstodo.tasks.get(id), testTask.id)).ownerType, 'boss')
    await settings.reload()
    await settings.getByRole('button', { name: '秘书个性化', exact: true }).click()
    await settings.waitForFunction(() => document.querySelector('#user-address')?.value === '我')
    const output = await fs.mkdtemp(path.join(root, 'output', 'playwright', 'user-address-'))
    await settings.screenshot({ path: path.join(output, 'user-address.png') })
    console.log('PASS user address saved, task window updated, reload persisted', output)
    assert.equal(await settings.getByLabel(/个人基本信息/).count(), 1)
    assert.equal(await settings.getByLabel(/安排习惯/).count(), 1)
    assert.equal(await settings.getByLabel(/助手设置/).count(), 1)
    assert.equal(await settings.getByText(/1200/).count(), 1)
    const localPersonalization = await settings.evaluate(() => window.bosstodo.cloud.personalization())
    assert.equal(localPersonalization.fields.personalInfo, '')
    const savedPersonalization = await settings.evaluate(() => window.bosstodo.cloud.savePersonalization({
      personalInfo: '隔离测试老板', schedulingHabits: '重要事项提前一天提醒', assistantSettings: '只问关键问题'
    }))
    assert.equal(savedPersonalization.syncState, 'pending')
    const rereadPersonalization = await settings.evaluate(() => window.bosstodo.cloud.personalization())
    assert.equal(rereadPersonalization.fields.personalInfo, '隔离测试老板')
    console.log('PASS account center navigation, profile fields, security panel and Agent login gate')
  } finally {
    await app?.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
