const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const BossTodoRepository = require('../src/infrastructure/persistence/bosstodo-repository');
const BossTodoService = require('../src/domain/services/bosstodo-service');

function future(minutes) {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

async function createReminderTask(service, input = {}) {
  return service.createTask({
    title: input.title || '确认合同初稿进度',
    ownerType: input.ownerType || 'boss',
    ownerContactId: input.ownerContactId || null,
    expectedResult: input.expectedResult || '拿到明确进度和交付结论',
    reminders: [{
      remindAt: future(input.minutes || 10),
      kind: input.kind || 'follow_up',
      message: input.message || '该问一下合同初稿进度了。',
      reason: input.reason || '今天约定交付，老板还需要留出验收时间。',
      nextAction: input.nextAction || '确认能否按时交付',
      suggestedFollowups: [{ label: '30 分钟后', remindAt: future(30) }]
    }]
  });
}

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secretary-reminder-closure-'));
  const dbPath = path.join(dir, 'test.db');
  let repository = new BossTodoRepository(dbPath);
  await repository.initialize();
  let service = new BossTodoService(repository);
  const passed = [];

  const employee = await service.saveContact({
    name: '张明', relationType: 'internal', organization: '本公司', title: '项目经理'
  });

  const followupTask = await createReminderTask(service, { ownerType: 'contact', ownerContactId: employee.id });
  const followupReminder = followupTask.reminders[0];
  await assert.rejects(
    () => service.resolveReminder(followupReminder.id, 'asked_waiting', { note: '已经微信问过张明' }),
    /下一次提醒时间/
  );
  const askedResult = await service.resolveReminder(followupReminder.id, 'asked_waiting', {
    note: '已经微信问过张明',
    followupAt: future(35)
  });
  let state = await service.getTask(followupTask.id);
  const waitingReminder = state.reminders.find((item) => item.id === askedResult.nextReminderId);
  assert.equal(waitingReminder.kind, 'waiting_reply');
  assert.equal(waitingReminder.status, 'scheduled');
  assert.match(askedResult.receipt, /再提醒您看回复/);
  passed.push('已问必须选择下一次时间，并生成等待回复提醒');

  const reviewRoot = await service.createTask({ title: '完成并确认报价单', expectedResult: '老板确认可发送的报价单' });
  const delivery = await service.createTask({
    title: '制作报价单', parentTaskId: reviewRoot.id, ownerType: 'contact', ownerContactId: employee.id,
    expectedResult: '可供老板审核的报价单', reminders: [{
      remindAt: future(15), kind: 'waiting_reply', message: '该看看张明有没有回复了。',
      reason: '报价单今天要交给老板审核。', nextAction: '拿到报价单初稿'
    }]
  });
  const replyReminder = delivery.reminders[0];
  await assert.rejects(
    () => service.resolveReminder(replyReminder.id, 'reply_received', { resultFinal: true }),
    /记录对方回复/
  );
  await service.resolveReminder(replyReminder.id, 'reply_received', {
    note: '张明已提交报价单初稿', resultFinal: true
  });
  assert.equal((await service.getTask(delivery.id)).status, 'done');
  assert.equal((await service.getTask(reviewRoot.id)).status, 'pending_review');
  passed.push('员工提交结果后完成子任务，并把主事项交回老板验收');

  const deferTask = await createReminderTask(service, { kind: 'do', title: '审阅合作协议' });
  await assert.rejects(() => service.resolveReminder(deferTask.reminders[0].id, 'defer', {}), /下一次提醒时间/);
  const deferred = await service.resolveReminder(deferTask.reminders[0].id, 'defer', { followupAt: future(45) });
  assert.match(deferred.receipt, /再提醒您/);
  assert.equal((await repository.getReminder(deferTask.reminders[0].id)).status, 'scheduled');
  passed.push('稍后处理没有时间不能提交，有时间则原提醒顺延');

  const reviewReminderId = await repository.insertReminder(reviewRoot.id, {
    remindAt: future(5), kind: 'review', message: '报价单等您验收。',
    reason: '张明已经提交初稿。', nextAction: '通过或给出明确修改意见'
  });
  await assert.rejects(() => service.resolveReminder(reviewReminderId, 'reject', { note: '' }), /修改.*意见|验收意见/);
  await assert.rejects(() => service.resolveReminder(reviewReminderId, 'reject', { note: '补成本拆分' }), /返工交付时间/);
  const rejected = await service.resolveReminder(reviewReminderId, 'reject', {
    note: '补齐成本拆分，并修改第三页结论', reworkDueAt: future(24 * 60)
  });
  const reviewAfterReject = await service.getTask(reviewRoot.id);
  const rework = reviewAfterReject.children.find((item) => item.title.includes('按审核意见修改'));
  assert(rework);
  assert.equal(rework.ownerContactId, employee.id);
  assert.equal(rework.reminders.filter((item) => item.status === 'scheduled').length, 1);
  assert.match(rejected.receipt, /退回修改/);
  passed.push('退回修改强制意见和期限，并沿用原交付人生成返工与提醒');

  const feedbackTask = await createReminderTask(service, { kind: 'risk', title: '处理客户范围变更' });
  await assert.rejects(() => service.resolveReminder(feedbackTask.reminders[0].id, 'record_feedback', { note: '' }), /新情况|反馈/);
  await service.resolveReminder(feedbackTask.reminders[0].id, 'record_feedback', {
    note: '客户新增了预算审批要求，需要重新判断负责人和时间'
  });
  const feedbackState = await service.getTask(feedbackTask.id);
  assert.equal(feedbackState.needsCodexAttention, true);
  assert.match(feedbackState.codexAttentionReason, /预算审批/);
  assert((await service.getWorkbench()).risk.some((item) => item.id === feedbackTask.id));
  passed.push('复杂反馈只写回原事项，并进入待 Codex 重新安排状态');

  const concurrent = await service.createTask({
    title: '同步两项关键节点', ownerType: 'contact', ownerContactId: employee.id, reminders: [
      { remindAt: future(20), kind: 'follow_up', message: '先问法务意见。', reason: '合同要定稿。', nextAction: '拿到法务结论' },
      { remindAt: future(40), kind: 'review', message: '再看报价结果。', reason: '报价需要最终确认。', nextAction: '确认最终报价' }
    ]
  });
  const [first, second] = concurrent.reminders;
  await service.resolveReminder(first.id, 'skip_without_followup', { confirmSkip: true });
  assert.equal((await repository.getReminder(first.id)).status, 'resolved');
  assert.equal((await repository.getReminder(second.id)).status, 'scheduled');
  passed.push('同一事项的多条提醒独立处理，当前动作不误伤其他提醒');

  await service.saveReminderDraft(second.id, {
    step: 'followup', action: 'defer', draft: { followupAt: future(90), note: '等会议结束后处理' }
  });
  await repository.close();
  repository = new BossTodoRepository(dbPath);
  await repository.initialize();
  service = new BossTodoService(repository);
  const restored = await repository.getReminder(second.id);
  assert.equal(restored.interactionState.step, 'followup');
  assert.match(restored.interactionState.draft.note, /会议结束/);
  passed.push('提醒第二步草稿在关闭数据库并重新启动后完整恢复');

  const receiptTask = await createReminderTask(service, { kind: 'meeting', title: '参加经营会' });
  const readyResult = await service.resolveReminder(receiptTask.reminders[0].id, 'meeting_ready', { note: '材料和发言提纲已准备好' });
  assert.match(readyResult.receipt, /会议事项没有被提前完成/);
  assert.notEqual((await service.getTask(receiptTask.id)).status, 'done');
  passed.push('会前准备只返回秘书回执，不提前完成会议事项');

  console.log(JSON.stringify({ passed: passed.length, total: 8, checks: passed }, null, 2));
  await repository.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
