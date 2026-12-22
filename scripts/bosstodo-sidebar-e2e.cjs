const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const net = require('node:net')
const { _electron: electron } = require('playwright')

const root = path.resolve(__dirname, '..')
const output = path.join(root, 'output', 'sidebar')

async function freePort() {
  const server = net.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return String(port)
}

async function seed() {
  const { tasks, contacts, lists, snapshot } = window.bosstodo
  if ((await snapshot()).tasks.length) throw new Error('Expected an empty test profile')
  const contact = await contacts.save({ name: '小王' })
  const client = await lists.save({ name: '客户跟进', color: '#4986d8' })
  const team = await lists.save({ name: '团队例会', color: '#329679' })
  const at = offset => {
    const date = new Date()
    date.setDate(date.getDate() + offset)
    date.setHours(0, 0, 0, 0)
    return { dueAt: date.toISOString(), scheduleMode: 'date' }
  }
  const delegated = { ownerType: 'contact', ownerContactId: contact.id, listId: client.id }
  const meeting = await tasks.create({ title: '确认周会的三个议题', listId: team.id, ...at(0) })
  const quote = await tasks.create({ title: '给星河发新版报价', ...delegated, ...at(0) })
  await tasks.start(quote.id)
  const call = await tasks.create({ title: '和客户敲定演示时间', ...delegated, ...at(1) })
  const notes = await tasks.create({ title: '整理客户反馈', ownerType: 'unassigned' })
  const done = await tasks.create({ title: '发出会议邀请', listId: team.id, ...at(0) })
  await tasks.complete(done.id)
  return { client: client.id, meeting: meeting.id, quote: quote.id, call: call.id, notes: notes.id, done: done.id }
}

async function run() {
  await fs.mkdir(output, { recursive: true })
  const temp = path.join(root, 'tmp', 'sidebar-tests')
  await fs.mkdir(temp, { recursive: true })
  const profile = await fs.mkdtemp(path.join(temp, 'profile-'))
  const app = await electron.launch({ executablePath: require('electron'), cwd: root, args: ['.'],
    env: { ...process.env, NODE_ENV: 'production', BOSSTODO_USER_DATA_DIR: profile,
      BOSSTODO_CACHE_DIR: path.join(profile, 'cache'), BOSSTODO_API_PORT: await freePort(),
      BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1', BOSSTODO_E2E_DISABLE_GPU: '1' } })
  try {
    assert.equal(path.resolve(await app.evaluate(({ app }) => app.getPath('userData'))), profile)
    const page = app.windows().find(w => w.url().includes('task-manager')) ||
      await app.waitForEvent('window', { predicate: w => w.url().includes('task-manager'), timeout: 15000 })
    page.setDefaultTimeout(6000)
    await page.locator('.workspace').waitFor()
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('task-manager'))
      if (win.isMaximized()) win.unmaximize()
      win.setContentSize(1120, 680)
    })
    const ids = await page.evaluate(seed)
    const row = name => page.locator(`.task-row[data-task-id="${ids[name]}"]`)
    const filter = (key, value) => page.locator(`[data-filter-dimension="${key}"][data-filter-value="${value}"]`)
    const shot = name => page.screenshot({ path: path.join(output, `${name}.png`), animations: 'disabled', scale: 'css' })
    await page.reload()
    await row('quote').waitFor()
    await shot('sidebar')
    const sidebar = page.locator('.sidebar')
    const button = name => page.getByRole('button', { name, exact: true })
    const select = name => page.getByRole('combobox', { name, exact: true })
    const all = filter('time', 'all')
    const customize = button('自定义导航')
    const check = name => page.getByRole('checkbox', { name, exact: true })
    const expectRows = async (...keys) => {
      const expected = keys.map(key => ids[key]).sort()
      await page.waitForFunction(want => JSON.stringify([...document.querySelectorAll('.task-row')]
        .map(row => row.dataset.taskId).sort()) === JSON.stringify(want), expected)
    }
    assert.deepEqual(await sidebar.locator('.nav-groups button span').allTextContents(),
      ['收集箱', '今天', '明天', '最近 7 天', '全部', '我负责', '我分配'])
    assert.equal(await sidebar.locator('.active').count(), 1)
    assert(await sidebar.locator('.sidebar-scroll').evaluate(el => el.scrollHeight <= el.clientHeight + 1))
    await expectRows('meeting', 'quote', 'call', 'notes')
    await filter('time', 'unscheduled').click()
    await expectRows('notes')
    await filter('time', 'today').click()
    await filter('responsibility', 'assigned').click()
    await expectRows('quote')
    await button('筛选事项').click()
    await select('处理状态筛选').selectOption('doing')
    await shot('filter-panel')
    await button('筛选事项').click()
    await expectRows('quote')
    await shot('filtered')
    await button('取消筛选：进行中').click()
    await filter('responsibility', 'assigned').click()
    await expectRows('meeting', 'quote')
    await sidebar.locator(`[data-list-filter="list:${ids.client}"]`).click()
    await expectRows('quote')
    await all.click()
    await expectRows('meeting', 'quote', 'call', 'notes')
    await button('筛选事项').click()
    await select('处理状态筛选').selectOption('done')
    await expectRows('done')
    await select('处理状态筛选').selectOption('all')
    await select('责任筛选').selectOption('unassigned')
    await expectRows('notes')
    await button('清除筛选').click()
    await button('筛选事项').click()
    await customize.click()
    await check('任务状态').check()
    await check('我负责、我分配').uncheck()
    await shot('customize')
    await page.keyboard.press('Escape')
    await page.reload()
    await filter('status', 'doing').click()
    await expectRows('quote')
    assert.equal(await sidebar.locator('[data-filter-dimension="responsibility"]').count(), 0)
    await customize.click()
    await check('任务状态').uncheck()
    await check('我负责、我分配').check()
    await page.keyboard.press('Escape')
    await button('取消筛选：进行中').click()
    await expectRows('meeting', 'quote', 'call', 'notes')
    const source = await row('notes').locator('.task-title').boundingBox()
    await page.mouse.move(source.x + 5, source.y + 5)
    await page.mouse.down()
    await page.mouse.move(source.x + 24, source.y + 5, { steps: 3 })
    const drop = sidebar.locator('[data-drop-category="doing"]')
    await drop.waitFor()
    const target = await drop.boundingBox()
    await page.mouse.move(target.x + 8, target.y + 8, { steps: 10 })
    await shot('drag')
    const nav = await sidebar.boundingBox()
    assert((await page.locator('[data-drag-ghost]').boundingBox()).x >= nav.x + nav.width, 'Drag preview overlaps the navigation')
    await page.mouse.up()
    await drop.waitFor({ state: 'hidden' })
    await row('notes').locator('[data-status="doing"]').waitFor()
    assert.equal(await page.evaluate(async id => (await window.bosstodo.tasks.get(id)).status, ids.notes), 'doing')
    console.log('Sidebar: navigation, stacked filters, reset, preferences, drag and persistence passed')
  } catch (error) {
    const page = app.windows().find(w => w.url().includes('task-manager'))
    await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {})
    throw error
  } finally {
    await app.close()
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
