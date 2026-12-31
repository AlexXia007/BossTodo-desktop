const { PROTOCOL_VERSION } = require('../src/shared/sync-contract');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Repository = require('../src/infrastructure/persistence/bosstodo-repository');
const Service = require('../src/domain/services/bosstodo-service');
const Scheduler = require('../src/infrastructure/notification/bosstodo-reminder-scheduler');
const { entityKey, mergeChange, validateGraph, validateOperation } = require('../src/shared/sync-contract');

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-sync-foundation-'));
  const repositories = [];
  const checks = [];
  const pass = (label) => checks.push(label);
  const open = async (name) => {
    const repository = new Repository(path.join(dir, `${name}.db`));
    await repository.initialize();
    repositories.push(repository);
    return repository;
  };
  const identity = (deviceId = 'device-a') => ({
    serverUrl: 'https://sync.example.test', issuer: 'https://identity.example.test',
    accountId: 'account-a', subject: 'account-a', spaceId: 'space-a', deviceId
  });
  try {
    let a = await open('device-a');
    let service = new Service(a);
    await service.saveContact({ name: '同步隔离测试联系人', relationTags: ['测试供应商'] });
    assert.equal((await a.sync.pending()).length, 0);
    assert.equal(await a.sync.binding(), undefined);
    pass('未授权同步时仍可保存联系人，不产生上传队列');

    await assert.rejects(a.sync.bind(identity()), { code: 'CONSENT_REQUIRED' });
    await assert.rejects(a.sync.bind({ ...identity(), accountId: undefined }, { consent: true }), { code: 'INVALID_IDENTITY' });
    await assert.rejects(a.sync.bind(identity(), { consent: true }), { code: 'NONEMPTY_PROFILE' });
    assert.equal(await a.sync.binding(), undefined);
    await a.sync.bind(identity(), { consent: true, uploadExisting: true });
    await assert.rejects(a.sync.bind({ ...identity(), subject: 'account-b' }, { consent: true }), { code: 'PROFILE_MISMATCH' });
    await assert.rejects(a.sync.bind({ ...identity(), accountId: 'account-b' }, { consent: true }), { code: 'PROFILE_MISMATCH' });
    await assert.rejects(a.sync.bind({ ...identity(), serverUrl: 'http://remote.example.test' }, { consent: true }), { code: 'INVALID_SERVER' });
    pass('首次导入必须授权，已有资料不被下载覆盖，队列不可跨账号换绑');

    const initial = (await a.sync.pending())[0];
    const initialRecords = initial.changes.map((change) => ({
      table: change.table, key: change.key, value: change.after, version: 1
    }));
    await assert.rejects(a.sync.acknowledge(initial.operationId, []), { code: 'INVALID_ACK' });
    assert.equal((await a.sync.pending()).length, 1);
    await a.sync.acknowledge(initial.operationId, initialRecords);
    assert.equal((await a.sync.pending()).length, 0);
    pass('上传回执必须覆盖整批数据，不完整确认不能丢弃待上传记录');

    const plan = await service.createTaskPlan({
      confirmationId: 'sync-plan-test',
      mainTask: { title: '为发布会准备资料', dueAt: '2031-09-23T02:00:00.000Z' },
      subtasks: [
        { ref: 'first', title: '汇总数据' },
        { ref: 'second', title: '检查数据', dependsOn: ['first'] }
      ]
    });
    const batch = (await a.sync.pending())[0];
    assert.equal((await a.sync.pending()).length, 1);
    assert.equal(batch.changes.filter((change) => change.table === 'tasks').length, 3);
    assert.equal(batch.changes.filter((change) => change.table === 'task_dependencies').length, 1);
    assert(batch.changes.some((change) => change.table === 'task_plan_confirmations'));
    validateOperation(batch);
    pass('主事项、子任务、进展和确认记录形成同一个持久化操作');

    const beforeRollback = (await a.listTasks()).length;
    await assert.rejects(a.transaction(async () => {
      await service.createTask({ title: '不应该保存的任务' });
      throw new Error('rollback-check');
    }), /rollback-check/);
    assert.equal((await a.listTasks()).length, beforeRollback);
    assert.equal((await a.sync.pending()).length, 1);
    const enqueue = a.sync.enqueue.bind(a.sync);
    a.sync.enqueue = async () => { throw new Error('outbox-disk-failure'); };
    await assert.rejects(service.createTask({ title: '队列失败也不应该保存' }), /outbox-disk-failure/);
    a.sync.enqueue = enqueue;
    assert.equal((await a.listTasks()).length, beforeRollback);
    pass('事务异常和待上传记录写入失败都会回滚业务数据');

    await assert.rejects(a.db.run('UPDATE tasks SET title = ? WHERE id = ?', '绕过事务', plan.rootTaskId || plan.id),
      /SYNC_TRANSACTION_REQUIRED/);
    pass('已绑定资料库拒绝绕过事务的直接修改，避免同步漏记');

    await a.close();
    a = await open('device-a');
    service = new Service(a);
    assert.equal((await a.sync.pending())[0].operationId, batch.operationId);
    assert.equal((await a.sync.pending()).length, 1);
    assert.equal((await a.listTasks()).length, beforeRollback);
    pass('关闭并重新打开数据库后，原操作编号和完整待上传内容保留');

    const b = await open('device-b');
    await b.sync.bind(identity('device-b'), { consent: true });
    const sourceRecords = (await a.sync.records()).map((record) => ({ ...record, version: 2 }));
    await b.sync.applyRemote({ expectedCursor: 0, cursor: 2, records: sourceRecords });
    assert.equal((await b.listTasks()).length, beforeRollback);
    assert.equal((await b.listContacts()).length, 1);
    assert.equal((await b.sync.pending()).length, 0);
    assert.equal((await b.sync.binding()).cursor, 2);
    pass('下载完整资料库和游标原子保存，下载不会产生回声上传');

    const invalidTask = sourceRecords.find((record) => record.table === 'tasks');
    await assert.rejects(b.sync.applyRemote({
      expectedCursor: 2, cursor: 3,
      records: [{ ...invalidTask, value: { ...invalidTask.value, owner_type: 'contact', owner_contact_id: 'other-account-contact' }, version: 3 }]
    }), { code: 'INVALID_REFERENCE' });
    assert.equal((await b.sync.binding()).cursor, 2);
    assert.equal((await b.getTask(invalidTask.value.id)).ownerType, invalidTask.value.owner_type);
    pass('不存在或其他账号的联系人引用被拒绝，整批下载和游标一起回滚');

    const rootRecord = sourceRecords.find((record) => record.table === 'tasks' && record.value.id === plan.rootTaskId);
    const legacyPausedRecord = { ...rootRecord, value: { ...rootRecord.value, status: 'paused' } };
    b.sync.validateRemote(legacyPausedRecord);
    assert.equal(legacyPausedRecord.value.status, 'paused');
    const legacyDevice = await open('legacy-download');
    await legacyDevice.sync.bind(identity('legacy-download'), { consent: true });
    await legacyDevice.sync.applyRemote({ expectedCursor: 0, cursor: 2, records: sourceRecords.map(record =>
      record.key === rootRecord.key && record.table === 'tasks' ? legacyPausedRecord : record) });
    assert.equal((await legacyDevice.getTask(plan.rootTaskId)).status, 'todo');
    const legacyShadow = await legacyDevice.db.get('SELECT value_json FROM sync_shadow WHERE table_name = ? AND entity_key = ?', 'tasks', rootRecord.key);
    assert.equal(JSON.parse(legacyShadow.value_json).status, 'paused');
    pass('下载旧云端事项时将 paused 状态转为待办中');
    for (const patch of [
      { is_deleted: 1 }, { is_abandoned: 1, status: 'todo' },
      { status: 'done', completed_at: '2031-09-23T02:00:00.000Z' },
      { status: 'pending_review', acceptance_status: 'pending' }
    ]) {
      await assert.rejects(b.sync.applyRemote({
        expectedCursor: 2, cursor: 3,
        records: [{ ...rootRecord, value: { ...rootRecord.value, ...patch }, version: 3 }]
      }), { code: 'TASK_STATE_CONFLICT' });
      assert.equal((await b.sync.binding()).cursor, 2);
      assert.equal((await b.getTask(plan.rootTaskId)).status, 'todo');
      assert.equal((await b.getTask(plan.rootTaskId)).isDeleted, false);
      assert.equal((await b.db.get('SELECT version FROM sync_shadow WHERE table_name = ? AND entity_key = ?',
        'tasks', rootRecord.key)).version, 2);
    }
    pass('下载拒绝删除、放弃、已完成及待验收父事项下面仍有必要活动子事项，业务资料与游标整体回滚');

    const bs = new Service(b);
    await bs.createTask({ title: '设备 B 的离线任务' });
    await assert.rejects(b.sync.applyRemote({ expectedCursor: 2, cursor: 3, records: [] }), { code: 'LOCAL_CHANGES_PENDING' });
    assert.equal((await b.sync.binding()).cursor, 2);
    pass('本地仍有待上传变更时，不用远端数据覆盖离线修改');

    const reminderTask = await service.createTask({
      title: '设备独立提醒测试',
      reminders: [{ remindAt: new Date(Date.now() - 1000).toISOString(), kind: 'do' }]
    });
    const pendingBeforeFire = (await a.sync.pending()).length;
    const displayed = [];
    const scheduler = new Scheduler(a, (payload) => displayed.push(payload.id));
    const due = (await a.listScheduledReminders()).find((record) => record.id === reminderTask.reminders[0].id);
    assert.equal(await scheduler.fire(due), false, '尚未获取云端提醒设备设置时不能自行开启');
    await a.sync.saveReminderPolicy({ version: 1, mode: 'single', deviceId: 'device-a', deviceName: 'A', deviceAvailable: true });
    assert(await scheduler.fire(due));
    assert.equal((await a.getReminder(due.id)).status, 'fired');
    assert.equal((await a.db.get('SELECT status FROM task_reminders WHERE id = ?', due.id)).status, 'scheduled');
    assert.equal((await a.sync.pending()).length, pendingBeforeFire);
    assert.equal((await a.sync.records()).find((record) => record.table === 'task_reminders' && record.value.id === due.id).value.status, 'scheduled');
    assert.equal(await scheduler.fire(due), false);
    assert.equal(displayed.length, 1);
    scheduler.clear();
    pass('弹窗只写本机投递表，共享提醒仍待处理，不上传投递事件且不重复弹出');

    await service.resolveReminder(due.id, 'complete', {});
    assert.equal((await a.getReminder(due.id)).status, 'resolved');
    assert.equal((await a.sync.pending()).length, pendingBeforeFire + 1);
    pass('老板处理提醒后，事项状态及提醒处理结果作为一个操作同步');

    const contact = sourceRecords.find((record) => record.table === 'contacts');
    const local = { ...contact.value, phone: '123456' };
    const change = { table: 'contacts', key: contact.key, before: contact.value, after: local, baseVersion: 2 };
    const remote = { ...contact.value, title: '采购负责人' };
    const merged = mergeChange(change, { value: remote, version: 3, fieldVersions: { title: 3 } });
    assert.equal(merged.ok, true);
    assert.equal(merged.value.phone, '123456');
    assert.equal(merged.value.title, '采购负责人');
    assert.equal(mergeChange(change, { value: { ...remote, phone: '999' }, version: 3, fieldVersions: { phone: 3 } }).ok, false);
    assert.equal(mergeChange(change, { value: remote, version: 4, fieldVersions: { phone: 4 } }).ok, false);
    assert.equal(mergeChange({ ...change, before: null }, { value: null, version: 4 }).ok, false);
    pass('不同字段可合并，同字段及改后恢复原值仍报告冲突，墓碑阻止旧设备复活记录');

    const tasks = sourceRecords.filter((record) => record.table === 'tasks');
    const baseTask = { ...tasks[0].value, schedule_mode: 'range',
      start_at: '2031-09-23T02:00:00.000Z', end_at: '2031-09-23T03:00:00.000Z' };
    const rangeConflict = mergeChange({
      table: 'tasks', key: tasks[0].key, before: baseTask,
      after: { ...baseTask, start_at: '2031-09-23T02:30:00.000Z' }, baseVersion: 2
    }, { value: { ...baseTask, end_at: '2031-09-23T02:15:00.000Z' }, version: 3, fieldVersions: { end_at: 3 } });
    assert.equal(rangeConflict.ok, false);
    assert(rangeConflict.conflict.fields.includes('start_at') && rangeConflict.conflict.fields.includes('end_at'));
    const deleteConflict = mergeChange({
      table: 'tasks', key: tasks[0].key, before: baseTask,
      after: { ...baseTask, title: '离线改名' }, baseVersion: 2
    }, { value: { ...baseTask, is_deleted: 1 }, version: 3, fieldVersions: { is_deleted: 3 } });
    assert.deepEqual(deleteConflict.conflict.fields, ['__record__']);
    pass('时间段作为整体冲突，删除对编辑作为整项冲突，不按独立字段静默合并');

    const cycle = [...sourceRecords, {
      table: 'task_dependencies',
      value: { task_id: tasks[0].value.id, depends_on_task_id: tasks[0].value.id, created_at: new Date().toISOString() }
    }];
    assert.throws(() => validateGraph(cycle), { code: 'DEPENDENCY_CYCLE' });
    assert.throws(() => validateOperation({
      protocolVersion: 1, operationId: crypto.randomUUID(), changes: [change]
    }), { code: 'PROTOCOL_VERSION' });
    assert.equal(entityKey('contacts', contact.value), contact.key);
    pass('公共合同拒绝循环依赖和不兼容协议，不依赖客户端自觉');

    const orderedTasks = tasks.slice(0, 2).map((task, index) => ({
      ...task.value, parent_task_id: null, list_id: 'inbox', is_deleted: 0, sort_order: index
    }));
    const ordering = {
      protocolVersion: PROTOCOL_VERSION, operationId: crypto.randomUUID(),
      changes: orderedTasks.map((before, index) => ({
        table: 'tasks', key: entityKey('tasks', before), before,
        after: { ...before, sort_order: 1 - index }, baseVersion: 1
      })),
      orderingGroups: [{
        parentId: null, listId: 'inbox', memberIds: orderedTasks.map((item) => item.id), includeDependencies: false
      }]
    };
    validateOperation(ordering);
    for (const groups of [
      [{ ...ordering.orderingGroups[0], memberIds: [orderedTasks[0].id, 'unknown'] }],
      [...ordering.orderingGroups, ...ordering.orderingGroups],
      [{ ...ordering.orderingGroups[0], memberIds: [orderedTasks[0].id, orderedTasks[0].id] }],
      [{ ...ordering.orderingGroups[0], listId: 'other-space' }],
      [{ ...ordering.orderingGroups[0], includeDependencies: 'yes' }]
    ]) assert.throws(() => validateOperation({ ...ordering, orderingGroups: groups }), { code: 'INVALID_ORDERING_GROUP' });
    const list = sourceRecords.find((record) => record.table === 'lists').value;
    assert.equal(mergeChange({ table: 'lists', key: entityKey('lists', list), before: list,
      after: { ...list, sort_order: list.sort_order + 1 }, baseVersion: 1 },
    { value: { ...list, sort_order: list.sort_order + 2 }, version: 2, fieldVersions: { sort_order: 2 } }).ok, false);
    pass('顺序快照拒绝未知成员、跨层级、重复分组和非法开关；不全局放开清单自身排序冲突');

    const staged = await open('staged-download');
    await staged.sync.bind(identity('staged-download'), { consent: true });
    await staged.sync.downloads.begin({ baseCursor: 0, targetRevision: 2 });
    const initialPage = sourceRecords.map((record) => ({ ...record, version: 1 }));
    await staged.sync.downloads.append({
      fromCursor: 0, targetRevision: 2, cursor: 1, hasMore: true,
      batches: [{ revision: 1, records: initialPage }]
    });
    await assert.rejects(staged.sync.downloads.commit(), { code: 'DOWNLOAD_INCOMPLETE' });
    await assert.rejects(staged.sync.historyCheckpoint(), { code: 'HISTORY_PROOF_REQUIRED' });
    assert.equal((await staged.sync.binding()).cursor, 0);
    assert.equal((await staged.listTasks()).length, 0);
    const beforeBadPage = await staged.sync.downloads.state();
    const changedTask = { ...invalidTask, version: 2, value: { ...invalidTask.value, title: '完整下载后才出现' } };
    await assert.rejects(staged.sync.downloads.append({
      fromCursor: 1, targetRevision: 2, cursor: 2, hasMore: false,
      batches: [{ revision: 2, records: [changedTask, changedTask] }]
    }), { code: 'INVALID_REMOTE_VERSION' });
    await assert.rejects(staged.sync.downloads.append({
      fromCursor: 1, targetRevision: 2, cursor: 3, hasMore: false,
      batches: [{ revision: 3, records: [] }]
    }), { code: 'INVALID_CURSOR' });
    await assert.rejects(staged.sync.downloads.append({
      fromCursor: 1, targetRevision: 3, cursor: 2, hasMore: true,
      batches: [{ revision: 2, records: [changedTask] }]
    }), { code: 'CURSOR_MISMATCH' });
    assert.deepEqual(await staged.sync.downloads.state(), beforeBadPage);
    await staged.sync.downloads.append({
      fromCursor: 1, targetRevision: 2, cursor: 2, hasMore: false,
      batches: [{ revision: 2, records: [changedTask] }]
    });
    assert.equal((await staged.listTasks()).length, 0);
    await staged.sync.downloads.commit();
    assert.equal((await staged.getTask(changedTask.value.id)).title, changedTask.value.title);
    assert.equal((await staged.sync.binding()).cursor, 2);
    assert.equal(await staged.sync.downloads.state(), null);
    assert.equal((await staged.sync.pending()).length, 0);
    pass('分页暂存不提前写业务库，重复记录、跳号和目标变化整页回滚，完整后一次发布且无回声上传');

    await staged.sync.downloads.begin({ baseCursor: 2, targetRevision: 3 });
    await staged.sync.downloads.append({
      fromCursor: 2, targetRevision: 3, cursor: 3, hasMore: false,
      batches: [{ revision: 3, records: [{
        ...changedTask, version: 3,
        value: { ...changedTask.value, owner_type: 'contact', owner_contact_id: 'missing-owner' }
      }] }]
    });
    await assert.rejects(staged.sync.downloads.commit(), { code: 'INVALID_REFERENCE' });
    assert.equal((await staged.sync.binding()).cursor, 2);
    assert.equal((await staged.getTask(changedTask.value.id)).ownerType, changedTask.value.owner_type);
    assert.equal((await staged.sync.downloads.state()).cursor, 3);
    assert.equal((await staged.db.get('SELECT version FROM sync_shadow WHERE table_name = ? AND entity_key = ?',
      'tasks', changedTask.key)).version, 2);
    pass('完整下载若引用无效，业务、影子版本和同步游标全部回滚，暂存保留便于诊断');

    const history = await open('history-proof');
    await history.sync.bind(identity('history-proof'), { consent: true, uploadExisting: true });
    assert.deepEqual(await history.sync.historyCheckpoint(), { revision: 0, hash: '0'.repeat(64) });
    const initialHistory = (await history.sync.pending())[0];
    const receipt = initialHistory.changes.map((change) => ({
      table: change.table, key: change.key, value: change.after, version: 1
    }));
    const proof1 = { revision: 1, hash: '1'.repeat(64) };
    await assert.rejects(history.sync.acknowledge(initialHistory.operationId, [], proof1), { code: 'INVALID_ACK' });
    assert.equal((await history.sync.binding()).history_revision, null);
    await assert.rejects(history.sync.acknowledge(initialHistory.operationId, receipt,
      { revision: 2, hash: '2'.repeat(64) }), { code: 'INVALID_ACK' });
    assert.equal((await history.sync.pending()).length, 1);
    await history.sync.acknowledge(initialHistory.operationId, receipt, proof1);
    assert.deepEqual(await history.sync.historyCheckpoint(), proof1);
    await assert.rejects(history.transaction(() => history.sync.saveHistoryCheckpoint({
      revision: 1, hash: 'f'.repeat(64)
    }), { source: 'remote' }), { code: 'SYNC_HISTORY_CHANGED' });
    assert.deepEqual(await history.sync.historyCheckpoint(), proof1);
    pass('历史凭据与上传确认同事务保存，无效回执不推进凭据也不清队列，同版异史拒绝');

    await history.sync.downloads.begin({ baseCursor: 0, targetRevision: 2 });
    await history.sync.downloads.append({ fromCursor: 0, targetRevision: 2, cursor: 1, hasMore: true,
      batches: [{ revision: 1, records: receipt }], checkpoint: proof1 });
    await assert.rejects(history.sync.downloads.append({
      fromCursor: 1, targetRevision: 2, cursor: 2, hasMore: false,
      batches: [{ revision: 2, records: [] }], checkpoint: { revision: 3, hash: '3'.repeat(64) }
    }), { code: 'INVALID_CURSOR' });
    assert.equal((await history.sync.downloads.state()).cursor, 1);
    const proof2 = { revision: 2, hash: '2'.repeat(64) };
    await history.sync.downloads.append({ fromCursor: 1, targetRevision: 2, cursor: 2, hasMore: false,
      batches: [{ revision: 2, records: [] }], checkpoint: proof2 });
    assert.equal((await history.sync.binding()).cursor, 0);
    assert.deepEqual(await history.sync.historyCheckpoint(), proof2);
    await history.sync.downloads.commit();
    assert.equal((await history.sync.binding()).cursor, 2);
    assert.deepEqual(await history.sync.historyCheckpoint(), proof2);
    await history.db.run('UPDATE sync_binding SET history_revision = NULL, history_hash = NULL WHERE id = 1');
    await assert.rejects(history.sync.historyCheckpoint(), { code: 'HISTORY_PROOF_REQUIRED' });
    assert.equal((await history.sync.binding()).cursor, 2);
    pass('分页历史证明与暂存一致，完整提交才推进业务游标；已有资料缺少凭据时不静默接纳新历史');

    console.log(JSON.stringify({ passed: checks.length, checks, isolatedDataDir: dir }, null, 2));
  } finally {
    for (const repository of repositories) if (repository.db) await repository.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
