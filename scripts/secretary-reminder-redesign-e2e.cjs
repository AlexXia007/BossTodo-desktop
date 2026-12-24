const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { _electron: electron } = require('playwright');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'output', 'reminder-redesign');
const checks = [];
async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return String(port);
}
const future = minutes => new Date(Date.now() + minutes * 60_000).toISOString();
function localTime(value) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
async function main() {
  await fs.mkdir(output, { recursive: true });
  const temp = path.join(root, 'tmp', 'reminder-redesign', 'profiles');
  await fs.mkdir(temp, { recursive: true });
  const profile = await fs.mkdtemp(path.join(temp, 'test-'));
  const app = await electron.launch({ executablePath: require('electron'), cwd: root, args: ['.'], env: {
    ...process.env, NODE_ENV: 'production', BOSSTODO_USER_DATA_DIR: profile,
    BOSSTODO_CACHE_DIR: path.join(profile, 'cache'), BOSSTODO_API_PORT: await freePort(),
    BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1', BOSSTODO_E2E_DISABLE_GPU: '1'
  } });
  let panel;
  try {
    assert.equal(path.resolve(await app.evaluate(({ app }) => app.getPath('userData'))), profile);
    const manager = app.windows().find(page => page.url().includes('task-manager'))
      || await app.waitForEvent('window', { predicate: page => page.url().includes('task-manager') });
    await manager.locator('.workspace').waitFor();
    const person = await manager.evaluate(() => window.bosstodo.contacts.save({ name: '张明', relationType: 'internal' }));
    const create = async (data = {}) => {
      const nextPanel = app.waitForEvent('window', { predicate: page => page.url().includes('task-panel'), timeout: 15000 });
      const task = await manager.evaluate(async input => {
        const at = new Date(Date.now() + 1100).toISOString();
        const { kind = 'do', message = '', reason = '', nextAction = '', ...taskFields } = input;
        return window.bosstodo.tasks.create({ title: '提醒测试事项', ...taskFields,
          reminders: [{ remindAt: at, kind, message, reason, nextAction }] });
      }, data);
      panel = await nextPanel;
      panel.setDefaultTimeout(6500);
      await panel.locator('.briefing').waitFor();
      await panel.getByRole('button', { name: '固定窗口', exact: true }).click();
      return task;
    };
    const read = id => manager.evaluate(taskId => window.bosstodo.tasks.get(taskId), id);
    const close = async () => {
      if (panel.isClosed()) return;
      const closed = panel.waitForEvent('close');
      await panel.getByRole('button', { name: '关闭', exact: true }).click();
      await closed;
    };
    const receipt = async () => { await panel.locator('.receipt').waitFor(); };
    const finished = async () => { if (!panel.isClosed()) await panel.waitForEvent('close', { timeout: 6000 }); };
    const shot = async name => { await panel.waitForTimeout(180); await panel.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' }); };
    const assertFits = async () => {
      const fit = await panel.evaluate(() => {
        const buttons = [...document.querySelectorAll('.actions > button, .time-options button, .reply-actions button')]
          .filter(element => element.getClientRects().length);
        return { horizontal: document.documentElement.scrollWidth <= innerWidth,
          buttons: buttons.every(element => { const r = element.getBoundingClientRect(); return r.width >= 40 && r.height >= 38 && r.left >= 0 && r.right <= innerWidth + 1; }) };
      });
      assert(fit.horizontal && fit.buttons, JSON.stringify(fit));
    };
    const delegated = { ownerType: 'contact', ownerContactId: person.id };
    const task = await create({ title: '确认合同初稿进度', ...delegated, kind: 'follow_up',
      detail: '先核对付款条款，再联系张明。', expectedResult: '取得可审核的合同初稿',
      nextAction: '确认初稿能否按时交付', reason: '约定今天交付，明天上午需要审核。' });
    assert.equal(await panel.getByRole('heading', { level: 1 }).innerText(), task.title);
    assert.equal(await panel.locator('.actions > button').count(), 2);
    assert.equal(await panel.locator('.actions > button.primary').count(), 1);
    assert.equal(await panel.locator('.task-detail').isVisible(), false);
    assert.equal(await panel.locator('.task-context').innerText(), '张明负责\n查看事项');
    await assertFits();
    await shot('01-follow-up');
    await panel.locator('.supporting-details summary').click();
    assert.match(await panel.locator('.task-detail').innerText(), /付款条款/);
    await panel.getByRole('button', { name: '已联系，等回复', exact: true }).click();
    assert.equal(await panel.locator('.time-options button:visible').count(), 4);
    assert.equal(await panel.locator('input[type=datetime-local]').isVisible(), false);
    assert.equal(await panel.locator('textarea').isVisible(), false);
    await shot('02-next-reminder');
    await panel.getByRole('button', { name: '30 分钟后', exact: true }).click();
    await receipt();
    assert.match(await panel.locator('.receipt').innerText(), /已安排查看回复/);
    await shot('03-saved');
    const saved = await read(task.id);
    assert(saved.events.some(event => event.eventType === 'asked_waiting'));
    const waiting = saved.reminders.find(reminder => reminder.status === 'scheduled' && reminder.kind === 'waiting_reply');
    assert(waiting && Math.abs(Date.parse(waiting.remindAt) - Date.now() - 30 * 60_000) < 12000);
    await finished();
    checks.push('跟进首屏、资料展开、四个常用时间、直接保存与原事项回读');

    const draftTask = await create({ title: '确认客户回款日期', ...delegated, kind: 'follow_up' });
    await panel.getByRole('button', { name: '已联系，等回复', exact: true }).click();
    await panel.getByText('更多时间', { exact: true }).click();
    await panel.locator('input[type=datetime-local]').fill(localTime(future(60)));
    await panel.getByText('补充进展（选填）', { exact: true }).click();
    await panel.locator('textarea').fill('已电话联系，正在核对回款日期');
    await close();
    const draftState = await read(draftTask.id);
    const fired = draftState.reminders.find(reminder => reminder.status === 'fired');
    assert.match(fired.interactionState.draft.note, /正在核对/);
    const reopened = app.waitForEvent('window', { predicate: page => page.url().includes('task-panel') });
    await manager.evaluate(async id => {
      const task = await window.bosstodo.tasks.get(id);
      await window.bosstodo.windows.showTaskPanel({ mode: 'reminder', reminder: {
        ...task.reminders.find(reminder => reminder.status === 'fired'), taskId: task.id } });
    }, draftTask.id);
    panel = await reopened;
    await panel.locator('.followup-form').waitFor();
    await panel.getByRole('button', { name: '固定窗口', exact: true }).click();
    assert.equal(await panel.locator('textarea').inputValue(), '已电话联系，正在核对回款日期');
    await panel.getByRole('button', { name: '按这个时间提醒', exact: true }).click();
    await receipt(); await finished();
    checks.push('自定义时间和选填进展关闭后恢复，草稿继续提交');

    for (const final of [false, true]) {
      const replyTask = await create({ title: final ? '确认报价结果' : '等待客户审批', ...delegated, kind: 'waiting_reply' });
      await panel.getByRole('button', { name: '记下回复', exact: true }).click();
      await panel.getByRole('button', { name: final ? '记录并完成' : '记录，继续安排', exact: true }).click();
      assert.equal(await panel.getByRole('alert').innerText(), '请写下回复内容。');
      await panel.getByRole('textbox', { name: '回复内容', exact: true }).fill(final ? '报价已确认' : '客户还在审批');
      if (!final) { await assertFits(); await shot('04-record-reply'); }
      await panel.getByRole('button', { name: final ? '记录并完成' : '记录，继续安排', exact: true }).click();
      await receipt();
      const result = await read(replyTask.id);
      if (final) assert.equal(result.status, 'done');
      else { assert.notEqual(result.status, 'done'); assert.equal(result.needsCodexAttention, true); }
      assert(result.events.some(event => event.eventType === 'reply_received'));
      await finished();
    }
    checks.push('回复仅写一次，通过两个明确动作分别完成或标记待秘书处理');

    const reviewTask = await create({ title: '验收经营分析初稿', status: 'pending_review', acceptanceRequired: true, kind: 'review' });
    await panel.getByRole('button', { name: '退回修改', exact: true }).click();
    await panel.getByRole('textbox', { name: '修改意见', exact: true }).fill('补齐成本拆分');
    await panel.getByRole('button', { name: '退回修改', exact: true }).click();
    assert.match(await panel.getByRole('alert').innerText(), /返工交付时间/);
    await panel.locator('input[type=datetime-local]').fill(localTime(future(1440)));
    await shot('05-rework');
    await panel.getByRole('button', { name: '退回修改', exact: true }).click();
    await receipt();
    assert((await read(reviewTask.id)).children.some(child => child.title.includes('按审核意见修改')));
    await finished();
    checks.push('验收退回保留修改意见和交付时间要求，原事项生成返工');

    const meetingTask = await create({ title: '参加客户方案会', kind: 'meeting', nextAction: '带上报价单和演示材料' });
    await shot('06-meeting');
    await panel.getByRole('button', { name: '准备好了', exact: true }).click();
    await receipt();
    assert.notEqual((await read(meetingTask.id)).status, 'done');
    await finished();
    checks.push('会前准备只记录准备状态，不提前完成会议');

    const skipTask = await create({ title: '确认供应商交付', ...delegated, kind: 'follow_up' });
    await panel.locator('.more-actions summary').click();
    await panel.getByRole('button', { name: '结束本次提醒', exact: true }).click();
    await panel.getByRole('button', { name: '结束本次提醒', exact: true }).click();
    assert.match(await panel.getByRole('alert').innerText(), /勾选确认/);
    await panel.getByRole('checkbox', { name: '确认结束本次提醒', exact: true }).check();
    await panel.getByRole('button', { name: '结束本次提醒', exact: true }).click();
    await receipt();
    const skipped = await read(skipTask.id);
    assert.equal(skipped.status, 'todo');
    assert.equal(skipped.reminders[0].resolvedAction, 'skip_without_followup');
    await finished();
    checks.push('结束提醒名称准确，保留确认和任务，不冒充稍后提醒');

    const blocker = await manager.evaluate(() => window.bosstodo.tasks.create({ title: '先确认合同条款' }));
    await create({ title: '把正式报价发给客户', dependencyIds: [blocker.id], kind: 'do' });
    await panel.getByText('先完成前面的事', { exact: true }).waitFor();
    assert.equal(await panel.getByRole('button', { name: '开始处理', exact: true }).count(), 0);
    assert.equal(await panel.getByRole('button', { name: '先确认合同条款', exact: true }).count(), 1);
    await shot('07-blocked'); await close();
    checks.push('前置阻塞保留具体事项入口，不显示不可执行的推进动作');

    // Resolve the isolated blocked reminder so it does not remain in the next queue.
    await manager.evaluate(async id => {
      const task = await window.bosstodo.tasks.get(id);
      const reminder = task.reminders.find(item => item.status === 'fired');
      if (reminder) await window.bosstodo.reminders.resolve(reminder.id, 'defer', {
        followupAt: new Date(Date.now() + 3600000).toISOString()
      });
    }, (await manager.evaluate(async () => (await window.bosstodo.snapshot()).tasks
      .find(task => task.title === '把正式报价发给客户').id)));
    const narrowTask = await create({ title: '向客户确认方案、报价与下一次演示安排', kind: 'do',
      detailMode: 'checklist', detailItems: ['核对报价版本', '确认演示时间', '检查会议材料', '发送会议邀请']
        .map((text, index) => ({ id: `preview-item-${index}`, text, done: index === 0 })),
      nextAction: '核对资料后再联系客户', reason: '客户需要在本周确定方案。' });
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('task-panel'));
      window.setContentSize(352, window.getContentSize()[1]);
    });
    await assertFits();
    await panel.locator('.supporting-details summary').click();
    assert.equal(await panel.locator('.checklist li').count(), 4);
    await shot('08-narrow-checklist');
    await panel.getByRole('button', { name: '稍后提醒', exact: true }).click();
    await assertFits();
    await panel.getByText('更多时间', { exact: true }).click();
    await panel.locator('input[type=datetime-local]').fill(localTime(future(-10)));
    await panel.getByRole('button', { name: '按这个时间提醒', exact: true }).click();
    assert.equal(await panel.getByRole('alert').innerText(), '请选择一个未来时间。');
    await panel.getByRole('button', { name: '返回提醒', exact: true }).click();
    const queuedTask = await manager.evaluate(() => window.bosstodo.tasks.create({
      title: '队列中的第二条提醒',
      reminders: [{ remindAt: new Date(Date.now() + 1000).toISOString(), kind: 'do' }]
    }));
    await panel.waitForFunction(() => document.querySelector('.queue-count')?.textContent.includes('另 1 条'));
    await panel.locator('.more-actions summary').click();
    await panel.getByRole('button', { name: '已完成', exact: true }).click();
    await receipt();
    await panel.waitForFunction(() => document.querySelector('.reminder-title')?.textContent === '队列中的第二条提醒');
    assert.equal((await read(narrowTask.id)).status, 'done');
    assert.equal((await read(queuedTask.id)).status, 'todo');
    await panel.getByRole('button', { name: '开始处理', exact: true }).click();
    await receipt();
    assert.equal((await read(queuedTask.id)).status, 'doing');
    await finished();
    checks.push('窄窗口无横向溢出，完整清单可展开，过去时间拒绝提交，提醒队列逐条处理');

    const report = { passed: checks.length, checks, screenshots: (await fs.readdir(output)).filter(name => name.endsWith('.png')),
      productionDataTouched: false, profile };
    await fs.writeFile(path.join(output, 'acceptance.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    if (panel && !panel.isClosed()) await panel.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    throw error;
  } finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
