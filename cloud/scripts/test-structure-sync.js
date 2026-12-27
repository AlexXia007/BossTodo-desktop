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
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-structure-sync-'));
  const checks = [], devices = [];
  const pass = (label) => { checks.push(label); console.log(`PASS ${label}`); };
  let identity, cloud;
  try {
    const keys = await generateKeyPair('RS256');
    const jwk = { ...await exportJWK(keys.publicKey), kid: 'structure-test', alg: 'RS256', use: 'sig' };
    identity = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise((resolve) => identity.listen(0, '127.0.0.1', resolve));
    const issuer = `http://127.0.0.1:${identity.address().port}/realms/structure-test`;
    cloud = await startCloud({ issuer, clientId: 'structure-test' });
    const open = async (name, uploadExisting, subject = 'structure-user') => {
      const token = await new SignJWT({ email: `${subject}@example.test`, email_verified: true, sid: `session-${name}` })
        .setProtectedHeader({ alg: 'RS256', kid: 'structure-test' }).setIssuer(issuer).setSubject(subject)
        .setAudience('bosstodo-cloud').setIssuedAt().setExpirationTime('15m').sign(keys.privateKey);
      const deviceId = `structure-device-${name}`;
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
      const client = new SyncClient({ repository, getSession: async () => session });
      const device = { repository, service: new Service(repository), client, session, request };
      devices.push(device);
      await repository.sync.bind(session, { consent: true, uploadExisting });
      return device;
    };
    const a = await open('alpha', true), b = await open('beta', false);
    const sync = async (device, expected = 'synced') => {
      const result = await device.client.syncOnce();
      assert.equal(result.phase, expected, JSON.stringify(result));
    };
    const first = await a.service.createTask({ title: '隔离测试：准备方案' });
    const second = await a.service.createTask({ title: '隔离测试：审核方案' });
    await sync(a);
    await sync(b);
    await a.service.updateTask(first.id, { dependencyIds: [second.id] });
    await b.service.updateTask(second.id, { dependencyIds: [first.id] });
    await sync(a);
    await sync(b, 'conflict');
    const [conflict] = await b.repository.sync.conflicts();
    const preview = await b.client.previewConflict(conflict.operationId);
    assert.equal(preview.structure.code, 'DEPENDENCY_CYCLE');
    assert.equal(preview.structure.relations.length, 2);
    assert(preview.structure.relations.every((item) => item.title && item.targetTitle));
    assert.equal(preview.changes.filter((change) => change.conflicts.length).length, 0);
    pass('两端各自合法的前置调整合并成循环时进入可处理冲突，不永久卡在同步错误');

    const cloudRelation = preview.structure.relations.find((item) => item.taskId === first.id);
    const input = {
      operationId: preview.operationId, resolutionId: crypto.randomUUID(), revision: preview.revision,
      choices: [], removeRelations: [{ table: cloudRelation.table, key: cloudRelation.key, targetId: cloudRelation.targetId }]
    };
    const base = `/v1/spaces/${b.session.spaceId}`;
    const beforeRevision = (await b.request('/v1/account')).body.revision;
    const incomplete = await b.request(`${base}/sync/resolve`, { ...input, removeRelations: [] });
    assert.equal(incomplete.status, 400);
    assert.equal(incomplete.body.code, 'DEPENDENCY_CYCLE');
    assert.equal((await b.request('/v1/account')).body.revision, beforeRevision);
    const foreignChoice = await b.request(`${base}/sync/resolve`, {
      ...input, removeRelations: [{ ...input.removeRelations[0], targetId: 'unrelated-task' }]
    });
    assert.equal(foreignChoice.status, 400);
    assert.equal(foreignChoice.body.code, 'INVALID_STRUCTURE_CHOICE');
    assert.equal((await b.repository.sync.pending()).length, 1);
    pass('未解除循环或冒充其他关系的选择被拒绝，云端版本和本机修改保持原样');

    await b.service.updateTask(second.id, { detail: '隔离测试：冲突期间新增详情必须保留' });
    const originalFetch = b.client.fetch;
    let committedResponseLost = false;
    b.client.fetch = async (url, options) => {
      const response = await originalFetch(url, options);
      if (url.endsWith('/sync/resolve') && response.ok && !committedResponseLost) {
        committedResponseLost = true;
        throw new Error('Isolated committed response loss');
      }
      return response;
    };
    await b.repository.sync.stageResolution(input);
    await sync(b, 'error');
    const appliedRevision = (await b.request('/v1/account')).body.revision;
    await b.client.stop();
    await b.repository.close();
    b.repository = new Repository(path.join(directory, 'beta.db'));
    await b.repository.initialize();
    b.service = new Service(b.repository);
    b.client = new SyncClient({ repository: b.repository, getSession: async () => b.session });
    assert.deepEqual(await b.repository.sync.resolution(), input);
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      assert.deepEqual((await device.service.getTask(first.id)).dependencyIds, []);
      assert.deepEqual((await device.service.getTask(second.id)).dependencyIds, [first.id]);
      assert.equal((await device.service.getTask(second.id)).detail, '隔离测试：冲突期间新增详情必须保留');
      assert.equal((await device.repository.sync.conflicts()).length, 0);
    }
    assert.equal((await b.request('/v1/account')).body.revision, appliedRevision + 1, 'Only the later detail edit creates another revision');
    const replay = await b.request(`${base}/sync/resolve`, input);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.replayed, true);
    pass('明确取消云端反向关系后两端保留本机顺序，丢响应重启幂等且冲突后的新详情不丢失');

    const parent = await a.service.createTask({ title: '隔离测试：客户交付' });
    const child = await a.service.createTask({ title: '隔离测试：准备材料' });
    await sync(a);
    await sync(b);
    await a.service.moveTask({ taskId: parent.id, parentTaskId: child.id });
    await b.service.moveTask({ taskId: child.id, parentTaskId: parent.id });
    await sync(a);
    await sync(b, 'conflict');
    const parentConflict = (await b.repository.sync.conflicts())[0];
    const parentPreview = await b.client.previewConflict(parentConflict.operationId);
    assert.equal(parentPreview.structure.relations.length, 2);
    const localParent = parentPreview.structure.relations.find((item) => item.taskId === child.id);
    assert.equal(localParent.table, 'tasks');
    assert.equal(localParent.source, 'local');
    const outsider = await open('outsider', false, 'other-structure-account');
    assert.equal((await outsider.request(`${base}/sync/conflicts/${parentConflict.operationId}`)).status, 404);
    const otherDevice = await a.request(`${base}/sync/conflicts/${parentConflict.operationId}`);
    assert.equal(otherDevice.status, 400);
    assert.equal(otherDevice.body.code, 'CONFLICT_NOT_FOUND');
    const parentInput = {
      operationId: parentPreview.operationId, resolutionId: crypto.randomUUID(), revision: parentPreview.revision,
      choices: [], removeRelations: [{ table: localParent.table, key: localParent.key, targetId: localParent.targetId }]
    };
    assert.equal((await outsider.request(`${base}/sync/resolve`, parentInput)).status, 404);
    await a.service.updateTask(parent.id, { expectedResult: '隔离测试：预览之后的新交付要求' });
    await sync(a);
    await b.repository.sync.stageResolution(parentInput);
    await sync(b, 'error');
    assert.equal(b.client.state.errorCode, 'CONFLICT_PREVIEW_CHANGED');
    assert.equal(await b.repository.sync.resolution(), null);
    assert.equal((await b.repository.sync.pending()).length, 1);
    const refreshed = await b.client.previewConflict(parentConflict.operationId);
    await b.repository.sync.stageResolution({ ...parentInput, resolutionId: crypto.randomUUID(), revision: refreshed.revision });
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      assert.equal((await device.service.getTask(parent.id)).parentTaskId, child.id);
      assert.equal((await device.service.getTask(child.id)).parentTaskId, null);
      assert.equal((await device.service.getTask(parent.id)).expectedResult, '隔离测试：预览之后的新交付要求');
    }
    pass('互相嵌套的子任务可以取消本机父子关系恢复；预览过期、其他账号和同账号其他设备均不能代替本机提交');

    const nodes = [];
    for (const name of ['初稿', '数据', '审批', '复核']) nodes.push(await a.service.createTask({ title: `隔离测试：多环${name}` }));
    await sync(a);
    await sync(b);
    await a.repository.transaction(async () => {
      await a.service.updateTask(nodes[0].id, { dependencyIds: [nodes[1].id, nodes[3].id] });
      await a.service.updateTask(nodes[1].id, { dependencyIds: [nodes[2].id] });
    });
    await b.repository.transaction(async () => {
      await b.service.updateTask(nodes[2].id, { dependencyIds: [nodes[0].id] });
      await b.service.updateTask(nodes[3].id, { dependencyIds: [nodes[0].id] });
    });
    await sync(a);
    await sync(b, 'conflict');
    const multi = await b.client.previewConflict((await b.repository.sync.conflicts())[0].operationId);
    assert.equal(multi.structure.relations.length, 5, 'All edges in both overlapping cycles must be visible');
    const removals = multi.structure.relations.filter((item) => [nodes[2].id, nodes[3].id].includes(item.taskId))
      .map(({ table, key, targetId }) => ({ table, key, targetId }));
    const multiInput = {
      operationId: multi.operationId, resolutionId: crypto.randomUUID(), revision: multi.revision,
      choices: [], removeRelations: removals
    };
    const partial = await b.request(`${base}/sync/resolve`, { ...multiInput, removeRelations: removals.slice(0, 1) });
    assert.equal(partial.status, 400);
    assert.equal(partial.body.code, 'DEPENDENCY_CYCLE');
    assert.equal((await b.request('/v1/account')).body.revision, multi.revision);
    await b.repository.sync.stageResolution(multiInput);
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      assert.deepEqual((await device.service.getTask(nodes[0].id)).dependencyIds.sort(), [nodes[1].id, nodes[3].id].sort());
      assert.deepEqual((await device.service.getTask(nodes[1].id)).dependencyIds, [nodes[2].id]);
      assert.deepEqual((await device.service.getTask(nodes[2].id)).dependencyIds, []);
      assert.deepEqual((await device.service.getTask(nodes[3].id)).dependencyIds, []);
    }
    pass('多个相交循环完整列出关系，只解除一个循环不会半提交；取消所选本机关联后其余云端顺序完整保留');

    const mixedFirst = await a.service.createTask({ title: '隔离测试：混合冲突第一步' });
    const mixedSecond = await a.service.createTask({ title: '隔离测试：混合冲突第二步' });
    await sync(a);
    await sync(b);
    await a.service.updateTask(mixedFirst.id, { dependencyIds: [mixedSecond.id] });
    await a.service.updateTask(mixedSecond.id, { detail: '云端说明' });
    await b.service.updateTask(mixedSecond.id, { dependencyIds: [mixedFirst.id], detail: '本机详细说明' });
    await sync(a);
    await sync(b, 'conflict');
    const mixed = await b.client.previewConflict((await b.repository.sync.conflicts())[0].operationId);
    assert.equal(mixed.structure, null, 'Do not guess which content the user will keep');
    const mixedChoices = mixed.changes.filter((change) => change.conflicts.length)
      .map(({ table, key }) => ({ table, key, side: 'local' }));
    const mixedInput = {
      operationId: mixed.operationId, resolutionId: crypto.randomUUID(), revision: mixed.revision, choices: mixedChoices
    };
    await b.repository.sync.stageResolution(mixedInput);
    await sync(b, 'conflict');
    const review = b.client.conflictReview;
    assert.equal(review.structure.relations.length, 2);
    assert.deepEqual(review.selectedChoices, mixedChoices);
    assert.equal(await b.repository.sync.resolution(), null);
    assert.equal((await b.request('/v1/account')).body.revision, mixed.revision, 'Content selection must not partially commit');
    const drop = review.structure.relations.find((item) => item.taskId === mixedFirst.id);
    await b.repository.sync.stageResolution({
      ...mixedInput, resolutionId: crypto.randomUUID(),
      removeRelations: [{ table: drop.table, key: drop.key, targetId: drop.targetId }]
    });
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      assert.deepEqual((await device.service.getTask(mixedFirst.id)).dependencyIds, []);
      const result = await device.service.getTask(mixedSecond.id);
      assert.deepEqual(result.dependencyIds, [mixedFirst.id]);
      assert.equal(result.detail, '本机详细说明');
    }
    pass('文字差异与循环同时发生时，先保留明确内容选择再核对实际关系，两个阶段不会分开落库');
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
