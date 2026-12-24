const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

async function dragAcross(page, selector, deltaX) {
  const handle = page.locator(selector)
  await handle.waitFor({ state: 'visible', timeout: 10000 })
  const box = await handle.boundingBox()
  assert(box, `${selector} 没有可拖动区域`)
  const startX = box.x + box.width / 2
  const startY = box.y + Math.min(box.height / 2, 240)
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + deltaX, startY, { steps: 5 })
  await page.mouse.up()
}

async function checkSidebarDrops(page, outputDir) {
  const { task, child, group, contact, blocked } = await page.evaluate(async () => {
    const api = window.bosstodo
    const contact = await api.contacts.save({ name: '拖放验收负责人' })
    const group = await api.lists.save({ name: '拖放验收分组' })
    const task = await api.tasks.create({ title: '拖放验收主任务' })
    const child = await api.tasks.create({ title: '拖放验收子任务', parentTaskId: task.id, isRequired: false })
    const blocked = await api.tasks.create({ title: '拖放验收阻塞任务', dependencyIds: [child.id] })
    return { task, child, group, contact, blocked }
  })
  const read = (id = task.id) => page.evaluate(async id => {
    const snapshot = await window.bosstodo.snapshot({ includeDeleted: true })
    return snapshot.tasks.find(task => task.id === id)
  }, id)
  const expectField = (id, key, value) => page.waitForFunction(async ({ id, key, value }) => {
    const snapshot = await window.bosstodo.snapshot({ includeDeleted: true })
    return snapshot.tasks.some(task => task.id === id && task[key] === value)
  }, { id, key, value })
  const row = (id) => page.locator(`.task-row[data-task-id="${id}"]`).first()
  const target = (value) => page.locator(`.sidebar [data-drop-category="${value}"]`)
  const drag = async (id, destination, highlight = true) => {
    await row(id).scrollIntoViewIfNeeded()
    const from = await row(id).boundingBox()
    await page.mouse.move(from.x + from.width * .55, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width * .55 - 12, from.y + from.height / 2, { steps: 3 })
    await destination.scrollIntoViewIfNeeded()
    const to = await destination.boundingBox()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
    if (highlight) await destination.locator('xpath=self::*[contains(@class,"sidebar-drop-target")]').waitFor({ timeout: 2000 })
    await page.mouse.up()
  }

  await drag(task.id, target('responsibility:mine'))
  await expectField(task.id, 'ownerType', 'boss')
  await drag(task.id, target('responsibility:assigned'))
  const owner = page.getByRole('dialog', { name: '选择负责人' })
  await owner.getByRole('button', { name: '取消' }).click()
  assert.equal((await read()).ownerType, 'boss')
  await drag(task.id, target('responsibility:assigned'))
  await owner.getByRole('searchbox').fill('验收负责人')
  await page.screenshot({ path: path.join(outputDir, 'sidebar-choose-owner.png') })
  await owner.getByRole('button', { name: contact.name }).click()
  await expectField(task.id, 'ownerContactId', contact.id)
  const assigned = await read()
  assert(assigned.assignedByActorId)
  await row(task.id).click()
  const ownerField = page.locator('.detail-panel').getByRole('button', { name: '负责人', exact: true })
  await ownerField.waitFor()
  await drag(task.id, target('responsibility:mine'))
  await expectField(task.id, 'ownerType', 'boss')
  await ownerField.getByText('我负责').waitFor()
  await page.locator('.title-input').fill('拖放验收主任务已编辑')
  await page.locator('.detail-collapse-button').click()
  assert.equal((await read()).ownerType, 'boss')
  assert.equal((await read()).title, '拖放验收主任务已编辑')
  await page.getByRole('button', { name: '自定义导航' }).click()
  await page.getByRole('checkbox', { name: '我创建', exact: true }).check()
  await page.keyboard.press('Escape')
  await drag(task.id, page.locator('.sidebar [data-responsibility="responsibility:created"]'), false)
  assert.equal((await read()).creatorActorId, assigned.creatorActorId)
  assert.equal((await read()).ownerType, 'boss')

  await drag(task.id, target(`list:${group.id}`))
  await expectField(task.id, 'listId', group.id)
  await expectField(child.id, 'listId', group.id)
  assert.equal((await read(child.id)).parentTaskId, task.id)
  await drag(task.id, target('list:inbox'))
  await expectField(task.id, 'listId', 'inbox')
  assert.equal((await read()).dueAt, task.dueAt)

  await drag(blocked.id, target('done'))
  await page.locator('.toast').filter({ hasText: /前置事项/ }).waitFor({ timeout: 5000 })
  assert.equal((await read(blocked.id)).status, 'todo')
  await drag(task.id, target('done'))
  await expectField(task.id, 'status', 'done')
  await page.locator('.archive-toggle').click()
  await drag(child.id, target('abandoned'))
  await page.getByRole('dialog', { name: '放弃任务' }).getByRole('button', { name: '放弃任务' }).click()
  await expectField(child.id, 'isAbandoned', true)
  await drag(blocked.id, target('trash'))
  const trash = page.getByRole('dialog', { name: '移入垃圾箱' })
  await trash.getByRole('button', { name: '取消' }).click()
  assert.equal((await read(blocked.id)).isDeleted, false)
  await drag(blocked.id, target('trash'))
  await trash.getByRole('button', { name: '移入垃圾箱' }).click()
  await expectField(blocked.id, 'isDeleted', true)
}

async function main() {
  const root = path.resolve(__dirname, '..')
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-pane-resize-'))
  const outputDir = path.join(root, 'output', 'playwright', 'bosstodo-pane-resize')
  await fs.mkdir(outputDir, { recursive: true })
  let app
  try {
    app = await electron.launch({
      executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'),
      args: ['--disable-gpu', '--no-sandbox', '.'],
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        BOSSTODO_USER_DATA_DIR: userDataDir,
        BOSSTODO_API_PORT: '12441',
        BOSSTODO_E2E_DISABLE_GPU: '1',
        BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1'
      }
    })
    const deadline = Date.now() + 15000
    let page
    while (Date.now() < deadline && !page) {
      page = app.windows().find((candidate) => candidate.url().includes('task-manager'))
      if (!page) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert(page, '任务管理窗口未出现')
    await page.waitForLoadState('domcontentloaded')
    await page.locator('.workspace').waitFor({ state: 'visible', timeout: 10000 })
    const collapsedDetail = page.locator('.detail-expand-button')
    await collapsedDetail.waitFor()
    assert(await collapsedDetail.isDisabled(), '没有选中任务时详情不能展开')
    assert((await collapsedDetail.boundingBox()).height <= 28, '详情展开入口应该是小按钮')
    const task = await page.evaluate(() => window.bosstodo.tasks.create({ title: '侧栏验收任务' }))
    const row = page.locator(`.task-row[data-task-id="${task.id}"]`)

    await dragAcross(page, '.sidebar-resizer', -90)
    await page.locator('.sidebar').waitFor({ state: 'hidden' })
    const collapsedSidebar = page.locator('.sidebar-expand-button')
    assert((await collapsedSidebar.boundingBox()).height <= 28, '导航展开入口应该是小按钮')
    const centerY = (box) => box.y + box.height / 2
    assert(Math.abs(centerY(await collapsedSidebar.boundingBox()) - centerY(await collapsedDetail.boundingBox())) < 1)
    await dragAcross(page, '.sidebar-expand-button', 48)
    await page.locator('.sidebar').waitFor({ state: 'visible' })
    await page.locator('.sidebar-collapse-button').click()
    await page.locator('.sidebar').waitFor({ state: 'hidden' })
    await collapsedSidebar.click()
    await page.locator('.sidebar').waitFor({ state: 'visible' })

    await row.click()
    await page.locator('.detail-panel').waitFor()
    for (const side of ['sidebar', 'detail']) {
      const button = await page.locator(`.${side}-collapse-button`).boundingBox()
      const divider = await page.locator(`.${side}-resizer`).boundingBox()
      assert(Math.abs(centerY(button) - centerY(divider)) < 1)
      assert(Math.abs(button.x + button.width / 2 - divider.x - divider.width / 2) < 1)
    }
    await page.waitForFunction(() => document.querySelector('.title-input')?.value === '侧栏验收任务')
    await page.locator('.title-input').fill('侧栏验收任务已修改')
    await dragAcross(page, '.detail-resizer', 120)
    await page.locator('.detail-panel').waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(async (id) => (await window.bosstodo.tasks.get(id)).title, task.id), '侧栏验收任务已修改')
    await dragAcross(page, '.detail-expand-button', -48)
    await page.locator('.detail-panel').waitFor()
    await page.locator('.detail-collapse-button').click()
    await page.locator('.detail-panel').waitFor({ state: 'hidden' })
    await collapsedDetail.click()
    await page.locator('.detail-panel').waitFor()
    await page.locator('.detail-collapse-button').click()
    await row.click()
    await page.locator('.detail-panel').waitFor()

    const screenshot = path.join(outputDir, 'pane-expanded.png')
    await page.screenshot({ path: screenshot })
    const tree = await page.locator('.task-list-body .task-tree').boundingBox()
    await page.mouse.click(tree.x + tree.width / 2, tree.y + tree.height - 12)
    await page.locator('.detail-panel').waitFor({ state: 'hidden' })
    assert(await collapsedDetail.isDisabled(), '点击任务列表空白应清空选择')
    await page.screenshot({ path: path.join(outputDir, 'pane-collapsed.png') })
    await checkSidebarDrops(page, outputDir)
    console.log(JSON.stringify({ passed: true, screenshot, userDataDir }, null, 2))
  } finally {
    await app?.close().catch(() => {})
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
