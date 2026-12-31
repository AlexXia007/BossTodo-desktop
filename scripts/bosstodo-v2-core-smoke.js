const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const BossTodoRepository = require('../src/infrastructure/persistence/bosstodo-repository');
const BossTodoService = require('../src/domain/services/bosstodo-service');

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bosstodo-v2-'));
  const repository = new BossTodoRepository(path.join(dir, 'test.db'));
  await repository.initialize();
  const service = new BossTodoService(repository);
  const checks = [];
  const ok = (name) => checks.push(name);

  await assert.rejects(
    () => service.createTaskPlan({
      confirmationId: 'invalid-top-level-reminders',
      mainTask: { title: '错误提醒结构' },
      reminders: [{ remindAt: new Date(Date.now() + 60_000).toISOString() }]
    }),
    /mainTask\.reminders/
  );
  assert.equal((await repository.listTasks()).length, 0);
  ok('计划顶层提醒会被拒绝，避免静默丢失后假成功');

  const chairman = await service.saveContact({
    name: '石宏',
    nickname: '石总',
    aliases: ['石董'],
    relationType: 'internal',
    organization: '本公司',
    title: '董事长'
  });
  const association = await service.saveContact({
    name: '王辉',
    aliases: ['王会长'],
    relationType: 'external',
    organization: '辽宁省纺织服装协会',
    title: '会长'
  });
  assert.equal(chairman.relationType, 'internal');
  assert.equal(chairman.nickname, '石总');
  assert.equal(association.relationType, 'external');
  ok('联系人内外部关系按结构化输入保存');

  await assert.rejects(
    () => service.createTask({
      title: '没有联系人的跟进提醒',
      reminders: [{ remindAt: new Date(Date.now() + 60_000).toISOString(), kind: 'follow_up' }]
    }),
    /跟进提醒必须关联联系人/
  );
  const bossFollowup = await service.createTask({
    title: '老板跟进石总回复',
    ownerType: 'boss',
    participants: [{ contactId: chairman.id, role: 'recipient' }],
    reminders: [{ remindAt: new Date(Date.now() + 60_000).toISOString(), kind: 'follow_up' }]
  });
  assert.equal(bossFollowup.participants[0].contactId, chairman.id);
  ok('跟进提醒没有联系人证据时拒绝，有参与人时允许老板跟进');

  const firedReminder = bossFollowup.reminders[0];
  await repository.updateReminder(firedReminder.id, {
    status: 'fired',
    firedAt: new Date().toISOString()
  });
  await service.updateTask(bossFollowup.id, {
    participants: [
      { contactId: chairman.id, role: 'recipient' },
      { contactId: association.id, role: 'collaborator' }
    ],
    reminders: [{ ...firedReminder, status: 'scheduled' }]
  });
  const afterCollaboratorUpdate = await service.getTask(bossFollowup.id);
  assert.equal(afterCollaboratorUpdate.reminders.filter((item) => item.id === firedReminder.id).length, 1);
  assert.equal(afterCollaboratorUpdate.reminders.find((item) => item.id === firedReminder.id).status, 'fired');
  ok('添加协作人不会重建或重新触发已经到期的提醒');

  const plan = {
    confirmationId: 'confirm-meeting-001',
    mainTask: {
      title: '确认石总参加丹东产业对接会',
      expectedResult: '确认参会及主题分享意向',
      acceptanceRequired: true,
      dueAt: '2026-07-17T09:00:00+08:00'
    },
    subtasks: [
      {
        ref: 'ask-chairman',
        title: '向石总确认参会及主题分享安排',
        ownerType: 'boss',
        participants: [{ contactId: chairman.id, role: 'recipient' }],
        dueAt: '2026-07-15T10:00:00+08:00',
        reminders: [{ remindAt: '2026-07-15T09:30:00+08:00' }]
      },
      {
        ref: 'reply-chairman',
        title: '将石总确认结果回复王会长',
        ownerType: 'boss',
        participants: [{ contactId: association.id, role: 'recipient' }],
        dependsOn: ['ask-chairman'],
        dueAt: '2026-07-15T16:00:00+08:00'
      }
    ]
  };
  const created = await service.createTaskPlan(plan);
  assert.equal(created.idempotent, false);
  const repeated = await service.createTaskPlan(plan);
  assert.equal(repeated.idempotent, true);
  assert.equal(repeated.rootTaskId, created.rootTaskId);
  assert.equal((await repository.listTasks()).length, 4);
  ok('确认写入幂等且不会重复创建');

  let snapshot = await service.getSnapshot();
  const ask = snapshot.tasks.find((task) => task.title.startsWith('向石总'));
  const reply = snapshot.tasks.find((task) => task.title.startsWith('将石总'));
  assert.equal(reply.isLocked, true);
  assert.deepEqual(reply.dependencyIds, [ask.id]);
  ok('前置任务未完成时后续任务严格锁定');

  await assert.rejects(() => service.startTask(reply.id), /前置事项/);
  const lockedRoot = await service.createTask({ title: '带前置锁的主事项', dependencyIds: [ask.id] });
  const lockedChild = await service.createTask({ title: '主事项下的子任务', parentTaskId: lockedRoot.id });
  snapshot = await service.getSnapshot();
  assert.equal(snapshot.tasks.find((task) => task.id === lockedRoot.id).isLocked, true);
  assert.equal(snapshot.tasks.find((task) => task.id === lockedChild.id).isLocked, true);
  assert.equal(snapshot.tasks.find((task) => task.id === lockedChild.id).lockInherited, true);
  await assert.rejects(() => service.startTask(lockedChild.id), /上级事项/);
  await assert.rejects(() => service.completeTask(lockedChild.id), /上级事项/);
  ok('主事项前置锁会传递到所有未完成子任务并阻止提前操作');
  await service.completeTask(ask.id, '石总确认可以参加');
  snapshot = await service.getSnapshot();
  assert.equal(snapshot.tasks.find((task) => task.id === reply.id).isLocked, false);
  ok('前置完成后自动解锁后续任务');

  const abandonedBlocker = await service.createTask({ title: '已放弃的前置事项' });
  const afterAbandonedBlocker = await service.createTask({ title: '已放弃前置之后的任务', dependencyIds: [abandonedBlocker.id] });
  assert.equal((await service.getTask(afterAbandonedBlocker.id)).isLocked, true);
  await service.abandonTask(abandonedBlocker.id);
  const afterAbandonState = await service.getTask(afterAbandonedBlocker.id);
  assert.equal(afterAbandonState.isLocked, false);
  assert.deepEqual(afterAbandonState.blockingTasks, []);
  assert.deepEqual(afterAbandonState.dependencyIds, [abandonedBlocker.id], 'archived relation is preserved');
  assert.equal((await service.startTask(afterAbandonedBlocker.id)).status, 'doing');

  const deletedBlocker = await service.createTask({ title: '移入垃圾箱的前置事项' });
  const afterDeletedBlocker = await service.createTask({ title: '垃圾箱前置之后的任务', dependencyIds: [deletedBlocker.id] });
  assert.equal((await service.getTask(afterDeletedBlocker.id)).isLocked, true);
  await service.deleteTask(deletedBlocker.id);
  const afterDeleteState = await service.getTask(afterDeletedBlocker.id);
  assert.equal(afterDeleteState.isLocked, false);
  assert.deepEqual(afterDeleteState.blockingTasks, []);
  assert.deepEqual(afterDeleteState.dependencyIds, [deletedBlocker.id], 'trash relation is preserved');
  assert.equal((await service.startTask(afterDeletedBlocker.id)).status, 'doing');
  ok('放弃或删除前置事项会解除任务锁，保留关系记录并允许开始后续任务');

  await service.completeTask(reply.id, '已回复王会长');
  let root = await service.getTask(created.rootTaskId);
  assert.equal(root.status, 'pending_review');
  assert.equal(root.acceptanceStatus, 'pending');
  ok('全部必要子任务完成后主事项进入老板验收');

  const reworkDueAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
  const reworkRemindAt = new Date(Date.now() + 23 * 60 * 60_000).toISOString();
  const rejected = await service.reviewTask(root.id, {
    accepted: false,
    note: '补充主题分享题目',
    rework: {
      ownerType: 'contact',
      ownerContactId: chairman.id,
      dueAt: reworkDueAt,
      reminders: [{ remindAt: reworkRemindAt }]
    }
  });
  assert.equal(rejected.task.status, 'doing');
  assert.match(rejected.reworkTask.title, /补充主题分享题目/);
  assert.equal(rejected.reworkTask.ownerContactId, chairman.id);
  assert.equal(rejected.reworkTask.dueAt, reworkDueAt);
  assert.equal(rejected.reworkTask.reminders.length, 1);
  assert.equal(rejected.reworkTask.reminders[0].remindAt, reworkRemindAt);
  ok('验收退回会在原树一次生成带负责人、截止和提醒的返工子任务');

  await service.completeTask(rejected.reworkTask.id, '题目已补充');
  root = await service.getTask(root.id);
  assert.equal(root.status, 'pending_review');
  await service.reviewTask(root.id, { accepted: true, note: '确认完成' });
  root = await service.getTask(root.id);
  assert.equal(root.status, 'done');
  ok('返工后可再次提交并由老板验收闭环');

  const ambiguousReviewRoot = await service.createTask({ title: '多人交付的验收事项', acceptanceRequired: true });
  const ambiguousFirst = await service.createTask({
    title: '多人交付部分一', parentTaskId: ambiguousReviewRoot.id,
    ownerType: 'contact', ownerContactId: chairman.id
  });
  const ambiguousSecond = await service.createTask({
    title: '多人交付部分二', parentTaskId: ambiguousReviewRoot.id,
    ownerType: 'contact', ownerContactId: association.id
  });
  await service.completeTask(ambiguousFirst.id);
  await service.completeTask(ambiguousSecond.id);
  const ambiguousRejected = await service.reviewTask(ambiguousReviewRoot.id, {
    accepted: false,
    note: '请补齐两位交付人的共同结论',
    rework: { dueAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString() }
  });
  assert.equal(ambiguousRejected.reworkTask.ownerType, 'boss');
  assert.equal(ambiguousRejected.reworkTask.ownerContactId, null);
  assert.equal(ambiguousRejected.reworkTask.needsCodexAttention, true);
  const ambiguousWorkbench = await service.getWorkbench();
  assert(!ambiguousWorkbench.delegated.some((task) => task.id === ambiguousRejected.reworkTask.id));
  assert(ambiguousWorkbench.risk.some((task) => task.id === ambiguousRejected.reworkTask.id));
  ok('多人交付退回不会静默猜错返工负责人，而是标记待秘书重新安排');

  await assert.rejects(
    () => service.createTask({ title: '缺少负责人的委派事项', ownerType: 'contact' }),
    /必须选择负责人/
  );

  const delegated = await service.createTask({
    title: '让石总确认最终发言稿',
    ownerType: 'contact',
    ownerContactId: chairman.id,
    dueAt: new Date(Date.now() - 60_000).toISOString()
  });
  await assert.rejects(
    () => service.updateTask(delegated.id, { ownerType: 'contact', ownerContactId: null }),
    /必须选择负责人/
  );
  ok('委派事项没有负责人时禁止保存，避免进入错误的跟进队列');
  const workbench = await service.getWorkbench();
  assert.equal(delegated.reminders.length, 1);
  assert.equal(delegated.reminders[0].remindAt, delegated.dueAt);
  assert(workbench.followup.some((task) => task.id === delegated.id));
  assert(!workbench.delegated.some((task) => task.id === delegated.id));
  assert(workbench.risk.some((task) => task.id === delegated.id));
  ok('默认到点提醒的委派事项进入跟进与风险队列，不重复列入等待队列');

  const delegatedRoot = await service.createTask({ title: '老板委派事项主入口', ownerType: 'boss' });
  const delegatedChild = await service.createTask({
    title: '员工推进委派事项',
    parentTaskId: delegatedRoot.id,
    ownerType: 'contact',
    ownerContactId: chairman.id,
    status: 'doing',
    dueAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString()
  });
  const delegatedWorkbench = await service.getWorkbench();
  const delegatedEntry = delegatedWorkbench.delegated.find((task) => task.id === delegatedRoot.id);
  assert(delegatedEntry, '委派主事项必须保留老板入口');
  assert(!delegatedWorkbench.mine.some((task) => task.id === delegatedRoot.id), '有委派执行项的主事项不应混入需我处理');
  assert(!delegatedWorkbench.delegated.some((task) => task.id === delegatedChild.id), '已委派进行中不应把同一事项树平铺成两行');
  assert(delegatedEntry.delegatedChildNames.includes('石宏'), '主事项仍需保留执行负责人的进展摘要');
  ok('委派事项以主入口呈现，执行负责人和进展收拢在同一事项内');

  const inboxStart = await service.createTask({ title: '收集箱开始即记录当前时间' });
  const startedAt = Date.now();
  await service.startTask(inboxStart.id);
  const startedInboxTask = await service.getTask(inboxStart.id);
  assert.equal(startedInboxTask.status, 'doing');
  assert(startedInboxTask.dueAt);
  assert(Math.abs(new Date(startedInboxTask.dueAt).getTime() - startedAt) < 5_000);
  ok('收集箱事项开始后自动记录今天的当前时间');

  const reminderStart = await service.createTask({
    title: '通过提醒开始处理事项',
    reminders: [{ remindAt: new Date(Date.now() + 60_000).toISOString(), kind: 'do' }]
  });
  const startResult = await service.resolveReminder(reminderStart.reminders[0].id, 'start');
  const startedByReminder = await service.getTask(reminderStart.id);
  assert.equal(startedByReminder.status, 'doing');
  assert.notEqual(startedByReminder.status, 'done');
  assert.match(startResult.receipt, /还没有完成/);
  ok('提醒中的“开始处理”只推进状态，不会误完成事项');

  await service.updateTask(delegated.id, {
    reminders: [
      { remindAt: new Date(Date.now() + 60_000).toISOString() },
      { remindAt: new Date(Date.now() + 120_000).toISOString() }
    ]
  });
  const updatedDelegated = await service.getTask(delegated.id);
  const taskCountBeforeReminders = (await repository.listTasks()).length;
  const [firstReminder, secondReminder] = updatedDelegated.reminders;
  await service.resolveReminder(firstReminder.id, 'snooze', {
    remindAt: new Date(Date.now() + 10 * 60_000).toISOString()
  });
  await service.resolveReminder(secondReminder.id, 'asked_waiting', {
    note: '已询问石总，等待回复'
  });
  const reminderState = await service.getTask(delegated.id);
  const events = await repository.listEvents(delegated.id);
  assert.equal((await repository.listTasks()).length, taskCountBeforeReminders);
  assert.equal(reminderState.reminders.filter((item) => item.status === 'scheduled').length, 1);
  assert.equal(reminderState.reminders.filter((item) => item.status === 'resolved').length, 1);
  assert(events.some((event) => event.eventType === 'asked_waiting'));
  ok('多提醒独立处理，已问会复用既有后续提醒且不复制任务或提醒');

  const optionalParent = await service.createTask({ title: '准备季度经营会' });
  const optionalChild = await service.createTask({
    title: '可选：准备备用行业数据',
    parentTaskId: optionalParent.id,
    isRequired: false
  });
  await service.completeTask(optionalParent.id);
  assert.equal((await service.getTask(optionalParent.id)).status, 'done');
  assert.equal((await service.getTask(optionalChild.id)).status, 'todo');
  ok('非必要子任务未完成不会阻塞主事项完成');

  const reopenable = await service.createTask({ title: '完成后恢复原状态', status: 'doing' });
  await service.completeTask(reopenable.id);
  let reopenableState = await service.getTask(reopenable.id);
  assert.equal(reopenableState.status, 'done');
  assert.equal(reopenableState.statusBeforeDone, 'doing');
  assert(reopenableState.completedAt);
  await service.reopenTask(reopenable.id);
  reopenableState = await service.getTask(reopenable.id);
  assert.equal(reopenableState.status, 'doing');
  assert.equal(reopenableState.statusBeforeDone, null);
  assert.equal(reopenableState.completedAt, null);
  ok('已完成事项可撤销并恢复完成前状态');

  const parentReopen = await service.createTask({
    title: '子任务恢复时主事项同步回退',
    status: 'doing',
    acceptanceRequired: true,
    reminders: [{ remindAt: new Date(Date.now() + 30 * 60_000).toISOString() }]
  });
  const parentReopenChild = await service.createTask({ title: '先完成再恢复的必需子任务', parentTaskId: parentReopen.id });
  await service.completeTask(parentReopenChild.id);
  assert.equal((await service.getTask(parentReopen.id)).status, 'pending_review');
  assert.equal((await service.getTask(parentReopen.id)).reminders.filter((item) => item.status === 'scheduled').length, 0);
  await service.reopenTask(parentReopenChild.id);
  const reopenedParentState = await service.getTask(parentReopen.id);
  assert.equal(reopenedParentState.status, 'doing');
  assert.equal(reopenedParentState.acceptanceStatus, 'none');
  ok('主事项进入验收会关闭旧提醒，子任务恢复未完成时同步回到进行中');

  const projectList = await repository.saveList({ name: '重点项目' });
  const cascadeRoot = await service.createTask({ title: '整树操作主事项' });
  const cascadeChild = await service.createTask({ title: '整树操作子任务', parentTaskId: cascadeRoot.id });
  const cascadeGrandchild = await service.createTask({ title: '整树操作孙任务', parentTaskId: cascadeChild.id });
  await service.moveTask({ taskId: cascadeRoot.id, listId: projectList.id });
  let cascadeState = await repository.listTasks({ includeDeleted: true });
  assert(cascadeState.filter((item) => [cascadeRoot.id, cascadeChild.id, cascadeGrandchild.id].includes(item.id)).every((item) => item.listId === projectList.id));
  await service.abandonTask(cascadeRoot.id);
  cascadeState = await repository.listTasks({ includeDeleted: true });
  assert(cascadeState.filter((item) => [cascadeRoot.id, cascadeChild.id, cascadeGrandchild.id].includes(item.id)).every((item) => item.isAbandoned));
  await service.deleteTask(cascadeRoot.id);
  cascadeState = await repository.listTasks({ includeDeleted: true });
  assert(cascadeState.filter((item) => [cascadeRoot.id, cascadeChild.id, cascadeGrandchild.id].includes(item.id)).every((item) => item.isDeleted));
  ok('主事项移动清单、放弃和删除会作用于整棵子任务树');

  const dependencyA = await service.createTask({ title: '依赖事项 A' });
  const dependencyB = await service.createTask({ title: '依赖事项 B' });
  await service.updateTask(dependencyA.id, { dependencyIds: [dependencyB.id] });
  await assert.rejects(() => service.updateTask(dependencyB.id, { dependencyIds: [dependencyA.id] }), /循环依赖/);
  ok('前置事项阻止循环依赖');

  const parent = await service.createTask({ title: '父事项' });
  const child = await service.createTask({ title: '子事项', parentTaskId: parent.id });
  await assert.rejects(() => service.moveTask({ taskId: parent.id, parentTaskId: child.id }), /自己的下级/);
  ok('层级拖拽阻止循环嵌套');

  const chainParent = await service.createTask({ title: '任务链测试主事项' });
  const chainA = await service.createTask({ title: '链路第一项', parentTaskId: chainParent.id });
  const chainB = await service.createTask({ title: '链路第二项', parentTaskId: chainParent.id, dependencyIds: [chainA.id] });
  const chainC = await service.createTask({ title: '链路第三项', parentTaskId: chainParent.id, dependencyIds: [chainB.id] });
  const unrelated = await service.createTask({ title: '不属于任务链的普通事项', parentTaskId: chainParent.id });
  await service.moveTask({
    taskId: unrelated.id,
    parentTaskId: chainParent.id,
    listId: chainParent.listId,
    orderedIds: [chainA.id, unrelated.id, chainB.id, chainC.id]
  });
  await service.reorderDependencyChain({ orderedIds: [chainC.id, chainA.id, chainB.id] });
  let chainState = await repository.listTasks();
  assert.deepEqual(chainState.find((task) => task.id === chainC.id).dependencyIds, []);
  assert.deepEqual(chainState.find((task) => task.id === chainA.id).dependencyIds, [chainC.id]);
  assert.deepEqual(chainState.find((task) => task.id === chainB.id).dependencyIds, [chainA.id]);
  assert.deepEqual(
    chainState.filter((task) => task.parentTaskId === chainParent.id).sort((a, b) => a.sortOrder - b.sortOrder).map((task) => task.id),
    [chainC.id, chainA.id, chainB.id, unrelated.id]
  );
  await assert.rejects(
    () => service.reorderDependencyChain({ orderedIds: [chainC.id, chainA.id] }),
    /完整任务链/
  );
  ok('解锁编排会按新顺序原子重建完整任务链');

  await service.moveTaskGroup({
    taskIds: [chainC.id, chainA.id, chainB.id],
    parentTaskId: chainParent.id,
    listId: chainParent.listId,
    orderedIds: [unrelated.id, chainC.id, chainA.id, chainB.id]
  });
  chainState = await repository.listTasks();
  assert.deepEqual(
    chainState.filter((task) => task.parentTaskId === chainParent.id).sort((a, b) => a.sortOrder - b.sortOrder).map((task) => task.id),
    [unrelated.id, chainC.id, chainA.id, chainB.id]
  );
  assert.deepEqual(chainState.find((task) => task.id === chainA.id).dependencyIds, [chainC.id]);
  await assert.rejects(
    () => service.moveTaskGroup({
      taskIds: [chainC.id, chainA.id],
      parentTaskId: chainParent.id,
      listId: chainParent.listId,
      orderedIds: [unrelated.id, chainC.id, chainA.id, chainB.id]
    }),
    /完整任务链/
  );
  ok('锁定态整组移动保持链内依赖且拒绝遗漏成员');

  await service.insertTaskIntoDependencyChain({
    taskId: unrelated.id,
    chainIds: [chainC.id, chainA.id, chainB.id],
    orderedIds: [chainC.id, unrelated.id, chainA.id, chainB.id]
  });
  chainState = await repository.listTasks();
  assert.deepEqual(chainState.find((task) => task.id === chainC.id).dependencyIds, []);
  assert.deepEqual(chainState.find((task) => task.id === unrelated.id).dependencyIds, [chainC.id]);
  assert.deepEqual(chainState.find((task) => task.id === chainA.id).dependencyIds, [unrelated.id]);
  assert.deepEqual(chainState.find((task) => task.id === chainB.id).dependencyIds, [chainA.id]);
  assert.deepEqual(
    chainState.filter((task) => task.parentTaskId === chainParent.id).sort((a, b) => a.sortOrder - b.sortOrder).map((task) => task.id),
    [chainC.id, unrelated.id, chainA.id, chainB.id]
  );
  await assert.rejects(
    () => service.insertTaskIntoDependencyChain({
      taskId: unrelated.id,
      chainIds: [chainC.id, chainA.id],
      orderedIds: [chainC.id, unrelated.id, chainA.id]
    }),
    /完整任务链|已经属于.*任务链/
  );
  ok('解锁后普通事项可插入任务链并原子重建顺序');

  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
  await repository.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
