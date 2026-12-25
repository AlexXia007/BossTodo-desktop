'use strict';
// Real Electron captures using fictional, isolated records. This does not call
// an AI model, connect to production, or modify the user's running profile.
const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'output/readme-current');
const screenshots = path.join(output, 'screenshots');
const fixtures = require('./fixtures/product-screenshots.json');
const now = '2026-12-14T14:00:00+08:00';
const clock = `globalThis.__demoNow=Date.parse(${JSON.stringify(now)});const RealDate=Date;globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[globalThis.__demoNow]))}static now(){return globalThis.__demoNow}};`;
async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return String(port);
}
async function windowFor(app, fragment) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const page = app.windows().find(item => item.url().includes(fragment));
    if (page) return page;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Window missing: ${fragment}`);
}
async function main() {
  await fs.mkdir(screenshots, { recursive: true });
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-public-images-'));
  const entry = path.join(output, 'entry.cjs');
  const schedulerPath = path.join(root, 'src/infrastructure/notification/bosstodo-reminder-scheduler.js');
  await fs.writeFile(entry, `${clock}\nconst Scheduler=require(${JSON.stringify(schedulerPath)});const refresh=Scheduler.prototype.refresh;Scheduler.prototype.refresh=function(...args){globalThis.__demoScheduler=this;return refresh.apply(this,args)};\nrequire(${JSON.stringify(path.join(root, 'src/main/main.js'))});\n`);
  const app = await electron.launch({ executablePath: require('electron'), cwd: root, args: [entry], env: {
    ...process.env, NODE_ENV: 'production', BOSSTODO_USER_DATA_DIR: profile,
    BOSSTODO_CACHE_DIR: path.join(profile, 'cache'), BOSSTODO_API_PORT: await freePort(),
    BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1', BOSSTODO_E2E_DISABLE_GPU: '1'
  } });
  const captures = [];
  try {
    await app.context().addInitScript(clock);
    const manager = await windowFor(app, 'task-manager');
    manager.setDefaultTimeout(9000);
    await manager.reload();
    await manager.locator('.workspace').waitFor();
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().includes('task-manager'));
      if (win.isMaximized()) win.unmaximize();
      win.setContentSize(1420, 880);
    });
    assert.equal((await manager.evaluate(() => window.bosstodo.snapshot())).tasks.length, 0);
    const records = {};
    for (const record of fixtures.scenarios) {
      records[record.scenarioId] = await manager.evaluate(async record => {
        const api = window.bosstodo, people = {};
        for (const contact of record.contacts) {
          const saved = await api.contacts.save({ name: contact.name, title: contact.title, relationType: contact.relationType });
          people[contact.key] = saved.id;
        }
        const group = await api.lists.save({ name: record.scenarioId === 'meeting' ? '会议安排' : record.scenarioId === 'delegation' ? '团队交付' : '客户提案', color: record.scenarioId === 'project' ? '#329679' : '#4986d8' });
        const adapt = task => {
          const value = { ...task, listId: group.id };
          delete value.ownerContactKey;
          if (task.ownerContactKey) value.ownerContactId = people[task.ownerContactKey];
          return value;
        };
        const result = await api.tasks.createPlan({ confirmationId: `fictional-docs-${record.scenarioId}`, source: 'demo',
          mainTask: adapt(record.plan.mainTask), subtasks: record.plan.subtasks.map(adapt) });
        return { rootTaskId: result.rootTaskId, task: await api.tasks.get(result.rootTaskId) };
      }, record);
    }
    const meeting = records.meeting.task;
    assert.deepEqual(meeting.reminders.map(r => r.rule.beforeMinutes).sort((a,b) => a-b), [3, 10]);
    assert.deepEqual(meeting.reminders.map(r => Date.parse(r.remindAt)).sort(),
      ['2026-12-14T14:50:00+08:00', '2026-12-14T14:57:00+08:00'].map(Date.parse));
    const project = records.project.task;
    assert.equal(project.children.length, 5);
    const requirements = project.children.find(task => task.title.includes('收齐'));
    const quotation = project.children.find(task => task.title.includes('报价') && !task.title.includes('审定'));
    const presentation = project.children.find(task => task.title.includes('演示稿') && !task.title.includes('审定'));
    const approval = project.children.find(task => task.title.includes('审定'));
    assert(approval.dependencyIds.includes(quotation.id) && approval.dependencyIds.includes(presentation.id));
    await manager.evaluate(id => window.bosstodo.tasks.complete(id, '虚构演示：需求已收齐。'), requirements.id);
    const openTask = async id => {
      await manager.evaluate(taskId => window.bosstodo.windows.showTaskManager({ timeFilter: 'all', taskId }), id);
      await manager.locator('.sidebar [data-filter-dimension="time"][data-filter-value="all"]').click();
      await manager.locator(`.task-row[data-task-id="${id}"] .task-title`).click();
      await manager.locator('.detail-panel .title-input').waitFor();
    };
    const shot = async (page, name) => {
      await page.waitForTimeout(350);
      const bytes = await page.screenshot({ path: path.join(screenshots, name), animations: 'disabled', scale: 'css' });
      captures.push({ file: name, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length });
      console.log(`CAPTURE ${name}`);
    };
    await manager.reload();
    await manager.locator('.task-row').first().waitFor();
    const nav = manager.locator('.sidebar .nav-groups');
    assert.deepEqual(await nav.locator('button span').allTextContents(), ['收集箱', '今天', '明天', '最近 7 天', '全部', '我负责', '我分配']);
    assert.equal(await nav.locator('[data-filter-dimension="status"]').count(), 0);
    await openTask(meeting.id);
    await shot(manager, '01-workspace-meeting.png');
    await manager.locator('.schedule-summary').click();
    await manager.locator('.schedule-editor').waitFor();
    await shot(manager, '02-meeting-reminders.png');
    await manager.locator('.schedule-editor .editor-close').click();
    await manager.getByRole('button', { name: '自定义导航', exact: true }).click();
    await manager.getByRole('checkbox', { name: '任务状态', exact: true }).waitFor();
    await shot(manager, '11-sidebar-options.png');
    await manager.keyboard.press('Escape');
    await manager.reload();
    await manager.locator('.workspace').waitFor();
    await manager.getByRole('button', { name: '甘特图', exact: true }).click();
    await manager.locator('.project-plan').waitFor();
    await manager.getByRole('button', { name: '展开全部项目层级', exact: true }).click();
    await shot(manager, '03-project-plan.png');
    await manager.getByRole('button', { name: '日历', exact: true }).click();
    await manager.locator('.calendar-view').waitFor();
    await shot(manager, '04-calendar.png');
    await manager.getByRole('button', { name: '番茄时间', exact: true }).click();
    await manager.locator('.pomodoro-panel').waitFor();
    await shot(manager, '05-focus.png');
    await manager.evaluate(() => window.bosstodo.windows.showSettings({ tab: 'personalization' }));
    const settings = await windowFor(app, 'settings');
    await settings.getByRole('button', { name: '秘书个性化', exact: true }).click();
    await settings.locator('#user-address').fill('我');
    await settings.getByRole('button', { name: '保存显示名称', exact: true }).click();
    await settings.getByText('界面显示名称已保存', { exact: true }).waitFor();
    await settings.locator('#secretary-address').fill('夏总');
    await settings.getByRole('button', { name: '保存秘书称呼', exact: true }).click();
    await settings.getByText('秘书称呼已保存在本机，联网后会自动同步。', { exact: true }).waitFor();
    await settings.locator('main').evaluate(el => { el.scrollTop = 0; });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('#/settings')).setContentSize(1000, 820));
    await shot(settings, '10-personalization.png');
    await settings.getByRole('button', { name: '关闭', exact: true }).click();
    await manager.getByRole('button', { name: '任务', exact: true }).click();
    await manager.getByRole('button', { name: '任务视图', exact: true }).click();
    const advance = async at => {
      await app.evaluate((_electron, at) => { globalThis.__demoNow = Date.parse(at); }, at);
      await manager.evaluate(at => { globalThis.__demoNow = Date.parse(at); }, at);
      await app.evaluate(async () => { globalThis.__demoScheduler.clear(); await globalThis.__demoScheduler.refresh(); });
    };
    await advance('2026-12-14T14:50:00+08:00');
    let panel = await windowFor(app, 'task-panel');
    await panel.evaluate(() => { globalThis.__demoNow = Date.parse('2026-12-14T14:50:00+08:00'); });
    await panel.locator('.briefing').waitFor();
    await panel.getByRole('button', { name: '固定窗口', exact: true }).click();
    await shot(panel, '06-meeting-alert.png');
    await panel.getByRole('button', { name: '开始处理', exact: true }).click();
    await manager.waitForFunction(async id => (await window.bosstodo.tasks.get(id)).status === 'doing', meeting.id);
    const delegation = records.delegation.task.children[0];
    await manager.evaluate(async keep => {
      for (const task of (await window.bosstodo.snapshot()).tasks) {
        if (task.id === keep) continue;
        for (const reminder of task.reminders || []) if (['scheduled', 'fired'].includes(reminder.status)) {
          await window.bosstodo.reminders.resolve(reminder.id, 'skip_without_followup', { confirmSkip: true, note: '虚构演示分场，已在其他图片展示。' });
        }
      }
    }, delegation.id);
    // Leave the task editor before jumping to the next fictional day. A live
    // edit draft belongs to the earlier scene, not the follow-up scene.
    await manager.getByRole('button', { name: '番茄时间', exact: true }).click();
    await manager.locator('.pomodoro-panel').waitFor();
    await manager.waitForTimeout(500);
    for (const page of app.windows()) if (page.url().includes('task-panel')) await page.close().catch(() => {});
    await advance('2026-12-15T16:00:00+08:00');
    panel = await windowFor(app, 'task-panel');
    await panel.evaluate(() => { globalThis.__demoNow = Date.parse('2026-12-15T16:00:00+08:00'); });
    await panel.locator('.reminder-title').filter({ hasText: delegation.title }).waitFor();
    await panel.getByRole('button', { name: '固定窗口', exact: true }).click();
    await shot(panel, '07-follow-up.png');
    await panel.getByRole('button', { name: '已联系，等回复', exact: true }).click();
    await panel.getByRole('group', { name: '常用提醒时间' }).waitFor();
    await shot(panel, '08-waiting-reply.png');
    await panel.getByText('补充进展（选填）', { exact: true }).click();
    await panel.getByLabel('补充进展', { exact: true }).fill('虚构演示：已联系小王，等待客户方案的最终交付时间。');
    await panel.getByRole('button', { name: '30 分钟后', exact: true }).click();
    // The receipt is rendered only after the write, scheduler refresh and IPC
    // response have completed. Polling task events can observe a transaction
    // in flight because the repository reads task/event tables separately.
    await panel.locator('.receipt').waitFor();
    await manager.waitForFunction(async id => {
      const task = await window.bosstodo.tasks.get(id);
      return task.events.some(e => e.eventType === 'asked_waiting')
        && task.reminders.some(r => r.kind === 'waiting_reply' && r.status === 'scheduled');
    }, delegation.id);
    const updated = await manager.evaluate(id => window.bosstodo.tasks.get(id), delegation.id);
    assert(updated.reminders.some(r => r.kind === 'waiting_reply' && r.status === 'scheduled'
      && Date.parse(r.remindAt) === Date.parse('2026-12-15T16:30:00+08:00')),
      JSON.stringify(updated.reminders.map(r => ({ kind: r.kind, status: r.status, at: r.remindAt }))));
    await manager.getByRole('button', { name: '任务', exact: true }).click();
    await openTask(delegation.id);
    const progress = manager.getByRole('button', { name: /^进展/ });
    if (await progress.count()) await progress.first().click();
    await shot(manager, '09-follow-up-history.png');
    const version = require('../package.json').version;
    const report = { passed: true, sourceVersion: version, capturedAt: new Date().toISOString(),
      fictional: true, isolated: true, simulatedClock: now, modelRun: false, productionDataTouched: false,
      sidebar: ['收集箱', '今天', '明天', '最近 7 天', '全部', '我负责', '我分配'], statusInitiallyHidden: true,
      captures, meeting: { dueAt: meeting.dueAt, reminders: meeting.reminders.map(r => r.remindAt) },
      followup: { recorded: updated.events.some(e => e.eventType === 'asked_waiting'), nextAt: '2026-12-15T16:30:00+08:00' } };
    await fs.writeFile(path.join(output, 'capture-report.json'), JSON.stringify(report, null, 2));
    console.log(`PASS ${captures.length} current Electron screenshots, compact navigation and reminder readbacks`);
  } finally { await app.close(); }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
