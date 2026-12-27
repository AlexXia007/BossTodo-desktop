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
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-ordering-sync-'));
  const devices = [], checks = [];
  const pass = (label) => { checks.push(label); console.log(`PASS ${label}`); };
  let identity, cloud;
  try {
    const keys = await generateKeyPair('RS256');
    const jwk = { ...await exportJWK(keys.publicKey), kid: 'ordering-test', alg: 'RS256', use: 'sig' };
    identity = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise((resolve) => identity.listen(0, '127.0.0.1', resolve));
    const issuer = `http://127.0.0.1:${identity.address().port}/realms/ordering-test`;
    cloud = await startCloud({ issuer, clientId: 'ordering-test' });
    const open = async (name, uploadExisting, subject = 'ordering-user') => {
      const token = await new SignJWT({ email: `${subject}@example.test`, email_verified: true, sid: `session-${name}` })
        .setProtectedHeader({ alg: 'RS256', kid: 'ordering-test' }).setIssuer(issuer).setSubject(subject)
        .setAudience('bosstodo-cloud').setIssuedAt().setExpirationTime('15m').sign(keys.privateKey);
      const deviceId = `ordering-device-${name}`;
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
    const tasks = [];
    for (const title of ['排序甲', '排序乙', '排序丙', '排序丁']) tasks.push(await a.service.createTask({ title }));
    await sync(a);
    await sync(b);
    await a.service.moveTask({ taskId: tasks[0].id, orderedIds: [tasks[1].id, tasks[2].id, tasks[3].id, tasks[0].id] });
    await b.service.moveTask({ taskId: tasks[3].id, orderedIds: [tasks[3].id, tasks[0].id, tasks[1].id, tasks[2].id] });
    await sync(a);
    await sync(b, 'conflict');
    const conflict = (await b.repository.sync.conflicts())[0];
    const preview = await b.client.previewConflict(conflict.operationId);
    assert.equal(preview.structure.code, 'ORDERING_CONFLICT');
    assert.equal(preview.structure.groups.length, 1);
    assert.equal(preview.structure.groups[0].localOrder.length, 4);
    assert.equal(preview.structure.groups[0].remoteOrder.length, 4);
    const group = preview.structure.groups[0];
    const base = `/v1/spaces/${b.session.spaceId}`;
    const incomplete = await b.request(`${base}/sync/resolve`, {
      operationId: preview.operationId, resolutionId: crypto.randomUUID(), revision: preview.revision,
      choices: [], orderingChoices: []
    });
    assert.equal(incomplete.status, 400);
    assert.equal(incomplete.body.code, 'ORDERING_CONFLICT');
    assert.equal((await b.request('/v1/account')).body.revision, preview.revision);
    pass('两台设备调整同一层任务顺序时进入整组排序冲突，未选择前不提交');

    await b.repository.sync.stageResolution({
      operationId: preview.operationId, resolutionId: crypto.randomUUID(), revision: preview.revision,
      choices: [], orderingChoices: [{ groupId: group.groupId, side: 'local' }]
    });
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      const result = await device.repository.listTasks({ includeDeleted: false });
      assert.deepEqual(result.filter((task) => task.parentTaskId === null).sort((x, y) => x.sortOrder - y.sortOrder)
        .map((task) => task.id), [tasks[3].id, tasks[0].id, tasks[1].id, tasks[2].id]);
    }
    const localOrder = await b.repository.listTasks({ includeDeleted: false });
    const localIds = localOrder.filter((task) => task.parentTaskId === null).sort((x, y) => x.sortOrder - y.sortOrder).map((task) => task.id);
    assert.deepEqual(localIds, [tasks[3].id, tasks[0].id, tasks[1].id, tasks[2].id]);
    pass('选择本机顺序后整组写回，四个事项完整保留且另一台回读相同顺序');

    const newA = await a.service.createTask({ title: '排序新增甲' });
    const newB = await b.service.createTask({ title: '排序新增乙' });
    await sync(a);
    await sync(b);
    await sync(a);
    const after = await Promise.all([a.repository.listTasks({ includeDeleted: false }), b.repository.listTasks({ includeDeleted: false })]);
    assert(after.every((items) => items.some((item) => item.id === newA.id) && items.some((item) => item.id === newB.id)));
    pass('两端各自新增同层事项不会覆盖对方，最终两条新事项都保留');

    const fixture = async (label, chain = false) => {
      const parent = await a.service.createTask({ title: `排序验收：${label}` });
      const children = [];
      for (const suffix of ['甲', '乙', '丙', '丁']) {
        children.push(await a.service.createTask({ title: `${label}${suffix}`, parentTaskId: parent.id,
          ...(chain && children.length ? { dependencyIds: [children.at(-1).id] } : {}) }));
      }
      await sync(a);
      await sync(b);
      return { parent, children, ids: children.map((task) => task.id) };
    };
    const move = (device, parent, ids) => device.service.moveTask({ taskId: ids[0], parentTaskId: parent.id, orderedIds: ids });
    const order = async (device, parent) => (await device.repository.listTasks()).filter((task) => task.parentTaskId === parent.id)
      .sort((x, y) => x.sortOrder - y.sortOrder || x.id.localeCompare(y.id)).map((task) => task.id);
    const previewFor = async () => b.client.previewConflict((await b.repository.sync.conflicts())[0].operationId);
    const choose = (value, side) => ({
      operationId: value.operationId, resolutionId: crypto.randomUUID(), revision: value.revision,
      choices: value.selectedChoices || [],
      orderingChoices: value.structure.groups.map(({ groupId }) => ({ groupId, side }))
    });
    const separate = await fixture('不相交交换');
    const [s0, s1, s2, s3] = separate.ids;
    await move(a, separate.parent, [s1, s0, s2, s3]);
    await move(b, separate.parent, [s0, s1, s3, s2]);
    const captured = (await b.repository.sync.pending())[0];
    assert.equal(captured.orderingGroups[0].memberIds.length, 4);
    assert.equal(captured.changes.filter((change) => change.table === 'tasks').length, 4);
    await sync(a);
    await sync(b, 'conflict');
    const separatePreview = await previewFor();
    assert.deepEqual(separatePreview.structure.groups[0].localOrder, [s0, s1, s3, s2]);
    assert.deepEqual(separatePreview.structure.groups[0].remoteOrder, [s1, s0, s2, s3]);
    const request = choose(separatePreview, 'remote');
    for (const orderingChoices of [
      [{ groupId: 'unknown-scope', side: 'local' }],
      [...request.orderingChoices, ...request.orderingChoices],
      [{ ...request.orderingChoices[0], side: 'both' }]
    ]) {
      assert.equal((await b.request(`${base}/sync/resolve`, { ...request, orderingChoices })).body.code, 'INVALID_ORDERING_CHOICE');
    }
    assert.equal((await a.request(`${base}/sync/resolve`, request)).body.code, 'CONFLICT_NOT_FOUND');
    const outsider = await open('outsider', true, 'other-ordering-user');
    assert.equal((await outsider.request(`${base}/sync/resolve`, request)).body.code, 'SPACE_NOT_FOUND');
    assert.equal((await b.request('/v1/account')).body.revision, separatePreview.revision);
    await b.repository.sync.stageResolution(request);
    await sync(b);
    await sync(a);
    for (const device of [a, b]) assert.deepEqual(await order(device, separate.parent), [s1, s0, s2, s3]);
    pass('互不重叠的两次交换仍按整组核对，保留云端不会拼接第三种顺序；伪造、重复、跨账号与其他设备选择拒绝');

    const chain = await fixture('前置链', true);
    for (const side of ['local', 'remote']) {
      const initial = await order(a, chain.parent);
      const remoteOrder = [initial[1], initial[2], initial[3], initial[0]];
      const localOrder = [initial[3], initial[0], initial[1], initial[2]];
      await a.service.reorderDependencyChain({ orderedIds: remoteOrder });
      await b.service.reorderDependencyChain({ orderedIds: localOrder });
      const payload = (await b.repository.sync.pending())[0];
      assert.equal(payload.orderingGroups[0].includeDependencies, true);
      await sync(a);
      await sync(b, 'conflict');
      const value = await previewFor();
      assert.equal(value.structure.code, 'ORDERING_CONFLICT');
      assert.equal(value.structure.groups[0].localRelations.length, 3);
      assert.equal(value.structure.groups[0].remoteRelations.length, 3);
      const input = choose(value, side);
      await b.repository.sync.stageResolution(input);
      await sync(b);
      await sync(a);
      const expected = side === 'local' ? localOrder : remoteOrder;
      for (const device of [a, b]) {
        assert.deepEqual(await order(device, chain.parent), expected);
        for (let index = 0; index < expected.length; index++) {
          const task = await device.service.getTask(expected[index]);
          assert.deepEqual(task.dependencyIds, index ? [expected[index - 1]] : []);
        }
      }
    }
    pass('两端重排前置链时同时展示并选择排名与前置关系，本机/云端两种选择均形成完整无环链');

    const sequential = await fixture('连续离线调整');
    await move(b, sequential.parent, [...sequential.ids].reverse());
    await move(b, sequential.parent, [sequential.ids[1], sequential.ids[3], sequential.ids[0], sequential.ids[2]]);
    await sync(b);
    await sync(a);
    assert.deepEqual(await order(a, sequential.parent), [sequential.ids[1], sequential.ids[3], sequential.ids[0], sequential.ids[2]]);
    pass('本机连续离线重排逐项确认后不会误报与自己的上一轮排序冲突');

    const durable = await fixture('故障恢复');
    await move(a, durable.parent, [...durable.ids].reverse());
    const durableLocal = [durable.ids[2], durable.ids[0], durable.ids[3], durable.ids[1]];
    await move(b, durable.parent, durableLocal);
    await sync(a);
    await sync(b, 'conflict');
    const stale = choose(await previewFor(), 'local');
    await a.service.updateTask(durable.ids[0], { expectedResult: '预览之后补充的交付标准' });
    await sync(a);
    await b.repository.sync.stageResolution(stale);
    await sync(b, 'error');
    assert.equal(b.client.state.errorCode, 'CONFLICT_PREVIEW_CHANGED');
    const durableRequest = choose(await previewFor(), 'local');
    await b.service.updateTask(durable.ids[1], { detail: '确认之后继续补充，不应丢失' });
    await b.repository.sync.stageResolution(durableRequest);
    let lost = false;
    b.client.fetch = async (url, options) => {
      const response = await fetch(url, options);
      if (url.endsWith('/sync/resolve') && response.ok && !lost) {
        lost = true;
        throw new Error('Isolated lost ordering receipt');
      }
      return response;
    };
    await sync(b, 'error');
    await b.client.stop();
    await b.repository.close();
    b.repository = new Repository(path.join(directory, 'beta.db'));
    await b.repository.initialize();
    b.service = new Service(b.repository);
    b.client = new SyncClient({ repository: b.repository, getSession: async () => b.session });
    assert.deepEqual(await b.repository.sync.resolution(), durableRequest);
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      assert.deepEqual(await order(device, durable.parent), durableLocal);
      assert.equal((await device.service.getTask(durable.ids[0])).expectedResult, '预览之后补充的交付标准');
      assert.equal((await device.service.getTask(durable.ids[1])).detail, '确认之后继续补充，不应丢失');
    }
    assert.equal((await b.request(`${base}/sync/resolve`, durableRequest)).body.replayed, true);
    pass('过期排序预览拒绝；已提交但响应丢失后重启可幂等恢复，双方后续内容均保留');

    await cloud.waitForRateBudget();
    const additions = await fixture('增删与排序');
    const wanted = [...additions.ids].reverse();
    await move(a, additions.parent, [additions.ids[0], additions.ids[2], additions.ids[1], additions.ids[3]]);
    await move(b, additions.parent, wanted);
    const added = await a.service.createTask({ title: '不能丢失的新事项', parentTaskId: additions.parent.id });
    await a.service.deleteTask(additions.ids[0]);
    await sync(a);
    await sync(b, 'conflict');
    const additionPreview = await previewFor();
    assert.equal(additionPreview.structure.code, 'ORDERING_CONFLICT');
    assert(!additionPreview.structure.groups[0].localOrder.includes(additions.ids[0]));
    assert(additionPreview.structure.groups[0].localOrder.includes(added.id));
    await b.repository.sync.stageResolution(choose(additionPreview, 'local'));
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      assert.equal((await device.service.getTask(additions.ids[0])).isDeleted, true);
      assert.deepEqual(await order(device, additions.parent), [...wanted.filter((id) => id !== additions.ids[0]), added.id]);
    }
    pass('排序冲突期间新增事项完整保留，已删除事项不因旧排序复活');

    const firstScope = await fixture('独立排序甲');
    const secondScope = await fixture('独立排序乙');
    await move(a, firstScope.parent, [...firstScope.ids].reverse());
    await move(b, secondScope.parent, [...secondScope.ids].reverse());
    await sync(a);
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      assert.deepEqual(await order(device, firstScope.parent), [...firstScope.ids].reverse());
      assert.deepEqual(await order(device, secondScope.parent), [...secondScope.ids].reverse());
    }
    pass('不同主事项下的排序可以直接合并，不会要求老板处理无关分组');

    const mixed = await fixture('内容与排序');
    const mixedLocal = [mixed.ids[1], mixed.ids[0], mixed.ids[3], mixed.ids[2]];
    await move(a, mixed.parent, [...mixed.ids].reverse());
    await a.service.updateTask(mixed.ids[0], { title: '云端的工作名称' });
    await b.repository.transaction(async () => {
      await move(b, mixed.parent, mixedLocal);
      await b.service.updateTask(mixed.ids[0], { title: '本机的工作名称' });
    });
    await sync(a);
    await sync(b, 'conflict');
    const mixedPreview = await previewFor();
    assert.equal(mixedPreview.structure, null);
    const contentChoices = mixedPreview.changes.filter((change) => change.conflicts.length)
      .map(({ table, key }) => ({ table, key, side: 'local' }));
    assert.equal(contentChoices.length, 1);
    await b.repository.sync.stageResolution({
      operationId: mixedPreview.operationId, resolutionId: crypto.randomUUID(),
      revision: mixedPreview.revision, choices: contentChoices
    });
    await sync(b, 'conflict');
    const mixedReview = b.client.conflictReview;
    assert.equal(mixedReview.structure.code, 'ORDERING_CONFLICT');
    assert.deepEqual(mixedReview.selectedChoices, contentChoices);
    assert.equal((await b.request('/v1/account')).body.revision, mixedPreview.revision);
    assert.equal((await a.service.getTask(mixed.ids[0])).title, '云端的工作名称');
    await b.repository.sync.stageResolution(choose(mixedReview, 'local'));
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      assert.deepEqual(await order(device, mixed.parent), mixedLocal);
      assert.equal((await device.service.getTask(mixed.ids[0])).title, '本机的工作名称');
    }
    pass('内容与排序同时冲突时先核对文字再选完整顺序，中间步骤不提前写入云端');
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
