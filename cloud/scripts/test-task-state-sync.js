const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { startCloud } = require('./lib/test-cloud-runtime');

async function main() {
  const desktop = process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(__dirname, '../../MoliTodo-source');
  const Repository = require(path.join(desktop, 'src/infrastructure/persistence/bosstodo-repository'));
  const Service = require(path.join(desktop, 'src/domain/services/bosstodo-service'));
  const SyncClient = require(path.join(desktop, 'src/infrastructure/sync/sync-client'));
  const { generateKeyPair, exportJWK, SignJWT } = await import('jose');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-task-state-sync-'));
  const devices = [], checks = [];
  const pass = (label) => { checks.push(label); console.log(`PASS ${label}`); };
  let identity, cloud;
  try {
    const keys = await generateKeyPair('RS256');
    const jwk = { ...await exportJWK(keys.publicKey), kid: 'state-test', alg: 'RS256', use: 'sig' };
    identity = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise((resolve) => identity.listen(0, '127.0.0.1', resolve));
    const issuer = `http://127.0.0.1:${identity.address().port}/realms/state-test`;
    cloud = await startCloud({ issuer, clientId: 'state-test' });
    const open = async (name, uploadExisting, subject = 'state-user') => {
      const token = await new SignJWT({ email: `${subject}@example.test`, email_verified: true, sid: `session-${name}` })
        .setProtectedHeader({ alg: 'RS256', kid: 'state-test' }).setIssuer(issuer).setSubject(subject)
        .setAudience('bosstodo-cloud').setIssuedAt().setExpirationTime('15m').sign(keys.privateKey);
      const deviceId = `task-state-device-${name}`;
      let repository;
      const request = async (route, body) => {
        const response = await fetch(`${cloud.origin}${route}`, {
          method: body ? 'POST' : 'GET',
          headers: { Authorization: `Bearer ${token}`, 'X-Device-Id': deviceId, 'Content-Type': 'application/json',
            ...(route.includes('/sync/') ? { 'X-BossTodo-History': JSON.stringify(await device.repository.sync.historyCheckpoint()) } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {})
        });
        return { status: response.status, body: await response.json() };
      };
      const account = (await request('/v1/account')).body;
      assert.equal((await request(`/v1/spaces/${account.spaceId}/devices`, { id: deviceId, name })).status, 200);
      repository = new Repository(path.join(directory, `${name}.db`));
      await repository.initialize();
      const session = { serverUrl: cloud.origin, issuer, accountId: account.accountId, subject, spaceId: account.spaceId, deviceId, accessToken: token };
      const device = { repository, service: new Service(repository), session, request };
      device.client = new SyncClient({ repository, getSession: async () => session });
      devices.push(device);
      await repository.sync.bind(session, { consent: true, uploadExisting });
      return device;
    };
    const a = await open('alpha', true), b = await open('beta', false);
    const sync = async (device, phase = 'synced') => {
      await cloud.waitForRateBudget();
      const result = await device.client.syncOnce();
      assert.equal(result.phase, phase, JSON.stringify(result));
    };
    const statePreview = async (device = b) => {
      let value = await device.client.previewConflict((await device.repository.sync.conflicts())[0].operationId);
      if (!value.structure) {
        const choices = value.changes.filter((change) => change.conflicts.length)
          .map(({ table, key }) => ({ table, key, side: 'remote' }));
        await device.repository.sync.stageResolution({
          operationId: value.operationId, resolutionId: crypto.randomUUID(), revision: value.revision, choices
        });
        await sync(device, 'conflict');
        value = device.client.conflictReview;
      }
      assert.equal(value?.structure?.code, 'TASK_STATE_CONFLICT');
      return value;
    };
    const resolution = (value, action) => ({
      operationId: value.operationId, resolutionId: crypto.randomUUID(), revision: value.revision,
      choices: value.selectedChoices || [],
      referenceChoices: value.selectedReferenceChoices || [], removeRelations: value.selectedRemoveRelations || [],
      stateChoices: value.structure.groups.map(({ parentId }) => ({ parentId, action }))
    });
    const parent = await a.service.createTask({ title: '隔离测试：已取消项目', acceptanceRequired: true });
    await sync(a);
    await sync(b);
    await a.service.deleteTask(parent.id);
    const child = await b.service.createTask({
      title: '隔离测试：离线新增交付', parentTaskId: parent.id,
      dueAt: '2027-08-20T10:00:00+08:00',
      reminders: [{ kind: 'do', rule: { mode: 'relative', beforeMinutes: 10 } }]
    });
    await sync(a);
    await sync(b, 'conflict');
    const preview = await statePreview();
    assert.equal(preview.structure.groups[0].parentId, parent.id);
    assert.equal(preview.structure.groups[0].stateLabel, '已删除');
    assert.deepEqual(preview.structure.groups[0].children.map((item) => item.id), [child.id]);
    await b.repository.sync.stageResolution(resolution(preview, 'detach'));
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      assert.equal((await device.service.getTask(parent.id)).isDeleted, true);
      const result = await device.service.getTask(child.id);
      assert.equal(result.parentTaskId, null);
      assert.equal(result.isDeleted, false);
      assert.equal(result.reminders[0].remindAt, '2027-08-20T01:50:00.000Z');
    }
    pass('父事项删除与离线新增子事项进入明确核对，保持删除时子事项及提前提醒完整独立保留');

    const root = await a.service.createTask({
      title: '隔离测试：需恢复整个项目', acceptanceRequired: true,
      dueAt: '2027-08-21T10:00:00+08:00', reminders: [{ kind: 'do', rule: { mode: 'relative', beforeMinutes: 0 } }]
    });
    const middle = await a.service.createTask({ title: '隔离测试：原阶段', parentTaskId: root.id, acceptanceRequired: true });
    await sync(a);
    await sync(b);
    await a.service.deleteTask(root.id);
    const nested = await b.service.createTask({ title: '隔离测试：离线新增的下级工作', parentTaskId: middle.id });
    await sync(a);
    await sync(b, 'conflict');
    const nestedPreview = await statePreview();
    assert.deepEqual(nestedPreview.structure.groups[0].reopens.map((item) => item.id), [middle.id, root.id]);
    const nestedRequest = resolution(nestedPreview, 'reopen');
    const base = `/v1/spaces/${b.session.spaceId}`;
    for (const stateChoices of [
      [{ parentId: 'not-in-this-space', action: 'reopen' }],
      [...nestedRequest.stateChoices, ...nestedRequest.stateChoices],
      [{ parentId: middle.id, action: 'delete' }]
    ]) {
      const invalid = await b.request(`${base}/sync/resolve`, { ...nestedRequest, stateChoices });
      assert.equal(invalid.status, 400);
      assert.equal(invalid.body.code, 'INVALID_TASK_STATE_CHOICE');
    }
    assert.equal((await b.request('/v1/account')).body.revision, nestedPreview.revision);
    const anotherDevice = await a.request(`${base}/sync/resolve`, nestedRequest);
    assert.equal(anotherDevice.body.code, 'CONFLICT_NOT_FOUND');
    const outsider = await open('outsider', true, 'other-state-user');
    assert.equal((await outsider.request(`${base}/sync/resolve`, nestedRequest)).body.code, 'SPACE_NOT_FOUND');
    pass('状态处理拒绝未知目标、重复选择、非法动作、同账号其他设备及跨账号提交，拒绝后没有部分写入');

    await a.service.createTask({ title: '隔离测试：旧预览过期' });
    await sync(a);
    await b.repository.sync.stageResolution(nestedRequest);
    await sync(b, 'error');
    assert.equal(b.client.state.errorCode, 'CONFLICT_PREVIEW_CHANGED');
    assert.equal(await b.repository.sync.resolution(), null);
    const updatedRequest = resolution(await statePreview(), 'reopen');
    await b.service.updateTask(nested.id, { detail: '隔离测试：确认之前又补充的交付要求' });
    await b.repository.sync.stageResolution(updatedRequest);
    let lost = false;
    b.client.fetch = async (url, options) => {
      const response = await fetch(url, options);
      if (url.endsWith('/sync/resolve') && response.ok && !lost) {
        lost = true;
        throw new Error('Isolated response loss after task state repair');
      }
      return response;
    };
    await sync(b, 'error');
    const appliedRevision = (await b.request('/v1/account')).body.revision;
    assert.equal(appliedRevision, updatedRequest.revision + 1);
    await b.client.stop();
    await b.repository.close();
    b.repository = new Repository(path.join(directory, 'beta.db'));
    await b.repository.initialize();
    b.service = new Service(b.repository);
    b.client = new SyncClient({ repository: b.repository, getSession: async () => b.session });
    assert.deepEqual(await b.repository.sync.resolution(), updatedRequest);
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      const results = await Promise.all([root.id, middle.id, nested.id].map((id) => device.service.getTask(id)));
      assert(results.every((task) => !task.isDeleted));
      assert.equal(results[1].parentTaskId, root.id);
      assert.equal(results[2].parentTaskId, middle.id);
      assert.equal(results[2].detail, '隔离测试：确认之前又补充的交付要求');
      assert.equal(results[0].reminders.filter((item) => item.status === 'scheduled').length, 0);
      assert.equal(results[0].reminders.filter((item) => item.status === 'resolved').length, 1);
    }
    assert.equal((await b.request(`${base}/sync/resolve`, updatedRequest)).body.replayed, true);
    pass('恢复多层父事项明确列出必要上级，不重启已关闭提醒；旧预览拒绝，丢响应重启后幂等且后续详情保留');

    for (const closedState of ['done', 'pending_review', 'abandoned']) {
      const parentTask = await a.service.createTask({ title: `隔离测试：${closedState}父事项`, acceptanceRequired: true });
      const existing = closedState === 'pending_review'
        ? await a.service.createTask({ title: '隔离测试：原有必要工作', parentTaskId: parentTask.id }) : null;
      await sync(a);
      await sync(b);
      if (closedState === 'done') await a.service.completeTask(parentTask.id);
      if (closedState === 'pending_review') await a.service.completeTask(existing.id);
      if (closedState === 'abandoned') await a.service.abandonTask(parentTask.id);
      const newChild = await b.service.createTask({ title: `隔离测试：${closedState}后离线工作`, parentTaskId: parentTask.id });
      await sync(a);
      await sync(b, 'conflict');
      const value = await statePreview();
      assert.equal(value.structure.groups[0].state, closedState);
      const action = closedState === 'pending_review' ? 'detach' : 'reopen';
      await b.repository.sync.stageResolution(resolution(value, action));
      await sync(b);
      await sync(a);
      for (const device of [a, b]) {
        const result = await device.service.getTask(parentTask.id);
        const childResult = await device.service.getTask(newChild.id);
        assert.equal(childResult.parentTaskId, action === 'detach' ? null : parentTask.id);
        assert.equal(childResult.status, 'todo');
        assert.equal(childResult.isAbandoned, false);
        if (action === 'reopen') {
          assert(['todo', 'doing', 'paused'].includes(result.status));
          assert.equal(result.isAbandoned, false);
          assert.equal(result.completedAt, null);
          assert.equal(result.acceptanceStatus, 'none');
        } else assert.equal(result.status, 'pending_review');
      }
    }
    pass('已完成、待验收、已放弃父事项与新增工作必须核对，明确重新打开或独立保留，不自动完成子事项');

    const reversedParent = await a.service.createTask({ title: '隔离测试：反向上传顺序', acceptanceRequired: true });
    await sync(a);
    await sync(b);
    await a.service.deleteTask(reversedParent.id);
    const reverseChild = await b.service.createTask({ title: '隔离测试：先上传的子事项', parentTaskId: reversedParent.id });
    await sync(b);
    await sync(a, 'conflict');
    const reversePreview = await statePreview(a);
    assert.equal(reversePreview.structure.groups[0].parentId, reversedParent.id);
    await a.repository.sync.stageResolution(resolution(reversePreview, 'detach'));
    await sync(a);
    await sync(b);
    for (const device of [a, b]) {
      assert.equal((await device.service.getTask(reversedParent.id)).isDeleted, true);
      assert.equal((await device.service.getTask(reverseChild.id)).parentTaskId, null);
    }
    pass('离线子事项先上传、删除父事项后上传时同样拦截矛盾状态，不依赖上传先后顺序');

    const reviewed = await a.service.createTask({ title: '隔离测试：已确认结束的事项' });
    await sync(a);
    await sync(b);
    await a.service.completeTask(reviewed.id);
    const laterWork = await b.service.createTask({ title: '隔离测试：新增必要审核', parentTaskId: reviewed.id });
    await sync(a);
    await sync(b, 'conflict');
    const afterContent = await statePreview();
    assert(afterContent.selectedChoices.length > 0);
    assert.equal((await a.service.getTask(reviewed.id)).status, 'done');
    assert.equal(await a.repository.getTask(laterWork.id), null);
    await b.repository.sync.stageResolution(resolution(afterContent, 'reopen'));
    await sync(b);
    await sync(a);
    assert.equal((await a.service.getTask(reviewed.id)).status, 'todo');
    assert.equal((await a.service.getTask(laterWork.id)).parentTaskId, reviewed.id);
    pass('内容状态取舍后继续核对新子事项，不在第一步提前结束或覆盖整组修改');

    const historical = await a.service.createTask({ title: '隔离测试：历史已完成主事项', acceptanceRequired: true });
    await sync(a);
    await sync(b);
    await a.service.completeTask(historical.id);
    await a.repository.transaction(() => a.repository.db.run('DELETE FROM tasks WHERE id = ?', historical.id));
    const historicalChild = await b.service.createTask({ title: '隔离测试：等待恢复主事项的新工作', parentTaskId: historical.id });
    await sync(a);
    await sync(b, 'conflict');
    const missing = await b.client.previewConflict((await b.repository.sync.conflicts())[0].operationId);
    assert.equal(missing.structure.code, 'MISSING_REFERENCES');
    const referenceChoices = missing.structure.groups.map(({ table, key }) => ({ table, key, action: 'restore' }));
    await b.repository.sync.stageResolution({
      operationId: missing.operationId, resolutionId: crypto.randomUUID(), revision: missing.revision, choices: [], referenceChoices
    });
    await sync(b, 'conflict');
    const afterRestore = b.client.conflictReview;
    assert.equal(afterRestore.structure.code, 'TASK_STATE_CONFLICT');
    assert.deepEqual(afterRestore.selectedReferenceChoices, referenceChoices);
    assert.equal((await b.request('/v1/account')).body.revision, missing.revision);
    assert.equal(await a.repository.getTask(historical.id, { includeDeleted: true }), null);
    await b.repository.sync.stageResolution(resolution(afterRestore, 'reopen'));
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      assert.equal((await device.service.getTask(historical.id)).status, 'todo');
      assert.equal((await device.service.getTask(historicalChild.id)).parentTaskId, historical.id);
    }
    pass('恢复历史已完成主事项后仍需明确状态选择，两阶段没有中间业务写入，最终新工作与主事项一起恢复');

    const cycleParent = await a.service.createTask({ title: '隔离测试：循环之后的状态核对', acceptanceRequired: true });
    const first = await a.service.createTask({ title: '隔离测试：顺序甲' });
    const second = await a.service.createTask({ title: '隔离测试：顺序乙' });
    await sync(a);
    await sync(b);
    await a.service.deleteTask(cycleParent.id);
    await a.service.updateTask(first.id, { dependencyIds: [second.id] });
    let cycleChild;
    await b.repository.transaction(async () => {
      cycleChild = await b.service.createTask({ title: '隔离测试：带顺序冲突的新工作', parentTaskId: cycleParent.id });
      await b.service.updateTask(second.id, { dependencyIds: [first.id] });
    });
    await sync(a);
    await sync(b, 'conflict');
    const cyclePreview = await b.client.previewConflict((await b.repository.sync.conflicts())[0].operationId);
    assert.equal(cyclePreview.structure.code, 'DEPENDENCY_CYCLE');
    const edge = cyclePreview.structure.relations.find((item) => item.taskId === first.id);
    const removeRelations = [{ table: edge.table, key: edge.key, targetId: edge.targetId }];
    await b.repository.sync.stageResolution({
      operationId: cyclePreview.operationId, resolutionId: crypto.randomUUID(), revision: cyclePreview.revision,
      choices: [], removeRelations
    });
    await sync(b, 'conflict');
    const afterCycle = b.client.conflictReview;
    assert.equal(afterCycle.structure.code, 'TASK_STATE_CONFLICT');
    assert.deepEqual(afterCycle.selectedRemoveRelations, removeRelations);
    assert.equal((await b.request('/v1/account')).body.revision, cyclePreview.revision);
    await b.repository.sync.stageResolution(resolution(afterCycle, 'detach'));
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      assert.deepEqual((await device.service.getTask(first.id)).dependencyIds, []);
      assert.deepEqual((await device.service.getTask(second.id)).dependencyIds, [first.id]);
      assert.equal((await device.service.getTask(cycleChild.id)).parentTaskId, null);
      assert.equal((await device.service.getTask(cycleParent.id)).isDeleted, true);
    }
    pass('解除任务链循环后继续核对父事项状态，关系选择保留且内容、关系和状态最终只提交一次');

    const optionalParent = await a.service.createTask({ title: '隔离测试：允许留存的可选工作', acceptanceRequired: true });
    const optional = await a.service.createTask({ title: '隔离测试：可选资料补充', parentTaskId: optionalParent.id, isRequired: false });
    await a.service.completeTask(optionalParent.id);
    await sync(a);
    await sync(b);
    assert.equal((await b.service.getTask(optionalParent.id)).status, 'done');
    assert.equal((await b.service.getTask(optional.id)).status, 'todo');
    pass('非必要子事项未完成不阻止主事项完成，保留原有必做与可选工作语义');
  } finally {
    for (const device of devices) {
      await device.client.stop();
      await device.repository.close();
    }
    await cloud?.close();
    if (identity) await new Promise((resolve) => identity.close(resolve));
  }
  console.log(JSON.stringify({ passed: checks.length, checks, directory, productionDataTouched: false, cleanupCompleted: true }, null, 2));
}
main().catch((error) => { console.error(error); process.exitCode = 1; setImmediate(() => process.exit(1)); });
