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
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-reference-sync-'));
  const devices = [], checks = [];
  const pass = (label) => { checks.push(label); console.log(`PASS ${label}`); };
  let identity, cloud;
  try {
    const keys = await generateKeyPair('RS256');
    const jwk = { ...await exportJWK(keys.publicKey), kid: 'reference-test', alg: 'RS256', use: 'sig' };
    identity = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise((resolve) => identity.listen(0, '127.0.0.1', resolve));
    const issuer = `http://127.0.0.1:${identity.address().port}/realms/reference-test`;
    cloud = await startCloud({ issuer, clientId: 'reference-test' });
    const open = async (name, uploadExisting, subject = 'reference-user') => {
      const token = await new SignJWT({ email: `${subject}@example.test`, email_verified: true, sid: `session-${name}` })
        .setProtectedHeader({ alg: 'RS256', kid: 'reference-test' }).setIssuer(issuer).setSubject(subject)
        .setAudience('bosstodo-cloud').setIssuedAt().setExpirationTime('15m').sign(keys.privateKey);
      const deviceId = `reference-device-${name}`;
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
      const result = await device.client.syncOnce();
      assert.equal(result.phase, phase, JSON.stringify(result));
    };
    const preview = async () => b.client.previewConflict((await b.repository.sync.conflicts())[0].operationId);
    const resolve = async (value, action, loseResponse = false) => {
      const request = {
        operationId: value.operationId, resolutionId: crypto.randomUUID(), revision: value.revision,
        choices: value.selectedChoices || [],
        referenceChoices: value.structure.groups.map(({ table, key }) => ({ table, key, action }))
      };
      await b.repository.sync.stageResolution(request);
      if (loseResponse) {
        b.client.fetch = async (url, options) => {
          const response = await fetch(url, options);
          if (url.endsWith('/sync/resolve') && response.ok) throw new Error('Isolated response loss after restoration');
          return response;
        };
        await sync(b, 'error');
        await b.client.stop();
        await b.repository.close();
        b.repository = new Repository(path.join(directory, 'beta.db'));
        await b.repository.initialize();
        b.service = new Service(b.repository);
        b.client = new SyncClient({ repository: b.repository, getSession: async () => b.session });
        assert.deepEqual(await b.repository.sync.resolution(), request);
      }
      await sync(b);
      await sync(a);
    };
    const contact = await a.service.saveContact({ name: '隔离测试联系人', relationType: 'external' });
    await sync(a);
    await sync(b);
    await a.service.deleteContact(contact.id);
    const assigned = await b.service.createTask({
      title: '隔离测试：离线委派方案', ownerType: 'contact', ownerContactId: contact.id
    });
    await sync(a);
    await sync(b, 'conflict');
    const missingContact = await preview();
    assert.equal(missingContact.structure.code, 'MISSING_REFERENCES');
    assert.equal(missingContact.structure.groups[0].title, contact.name);
    assert.equal(missingContact.structure.groups[0].canRestore, true);
    assert.equal(await a.repository.getContact(contact.id), null);
    await resolve(missingContact, 'detach');
    for (const device of [a, b]) {
      assert.equal(await device.repository.getContact(contact.id), null);
      const result = await device.service.getTask(assigned.id);
      assert.equal(result.ownerType, 'boss');
      assert.equal(result.ownerContactId, null);
      assert.equal(result.title, assigned.title);
    }
    pass('云端删除联系人与离线新委派冲突，保持删除后保留事项并归本人负责');

    const restoreContact = await a.service.saveContact({ name: '隔离测试：可恢复联系人', phone: '000-test-phone' });
    await sync(a);
    await sync(b);
    await a.service.deleteContact(restoreContact.id);
    const restoreTask = await b.service.createTask({
      title: '隔离测试：保留委派对象', ownerType: 'contact', ownerContactId: restoreContact.id
    });
    await sync(a);
    await sync(b, 'conflict');
    const initialRestore = await preview();
    const base = `/v1/spaces/${b.session.spaceId}`;
    const forged = await b.request(`${base}/sync/resolve`, {
      operationId: initialRestore.operationId, resolutionId: crypto.randomUUID(), revision: initialRestore.revision,
      choices: [], referenceChoices: [{ table: 'contacts', key: JSON.stringify(['not-in-this-conflict']), action: 'restore' }]
    });
    assert.equal(forged.status, 400);
    assert.equal(forged.body.code, 'INVALID_REFERENCE_CHOICE');
    assert.equal((await b.request('/v1/account')).body.revision, initialRestore.revision);
    await a.service.createTask({ title: '隔离测试：预览后的其他更新' });
    await sync(a);
    await b.repository.sync.stageResolution({
      operationId: initialRestore.operationId, resolutionId: crypto.randomUUID(), revision: initialRestore.revision,
      choices: [], referenceChoices: initialRestore.structure.groups.map(({ table, key }) => ({ table, key, action: 'restore' }))
    });
    await sync(b, 'error');
    assert.equal(b.client.state.errorCode, 'CONFLICT_PREVIEW_CHANGED');
    assert.equal(await b.repository.sync.resolution(), null);
    assert.equal((await b.repository.sync.pending()).length, 1);
    await resolve(await preview(), 'restore', true);
    for (const device of [a, b]) {
      assert.equal((await device.repository.getContact(restoreContact.id)).phone, '000-test-phone');
      assert.equal((await device.service.getTask(restoreTask.id)).ownerContactId, restoreContact.id);
    }
    pass('明确选择才恢复同账号联系人，越界选择与旧预览被拒绝，提交丢响应后重启恢复仍幂等');

    const list = await a.repository.saveList({ name: '隔离测试：旧项目清单' });
    await sync(a);
    await sync(b);
    await a.repository.deleteList(list.id);
    const listed = await b.service.createTask({
      title: '隔离测试：离线清单事项', listId: list.id, dueAt: '2027-08-20T10:00:00+08:00',
      reminders: [{ kind: 'do', rule: { mode: 'relative', beforeMinutes: 10 } }]
    });
    await sync(a);
    await sync(b, 'conflict');
    const missingList = await preview();
    assert(missingList.structure.groups[0].effects.some((text) => text.includes('转入收集箱')));
    await resolve(missingList, 'detach');
    for (const device of [a, b]) {
      const result = await device.service.getTask(listed.id);
      assert.equal(result.listId, 'inbox');
      assert.equal(result.reminders.length, 1);
      assert.equal(result.reminders[0].remindAt, '2027-08-20T01:50:00.000Z');
      assert.equal((await device.repository.listLists()).some((item) => item.id === list.id), false);
    }
    pass('保持清单删除时离线事项转入收集箱，任务时间和提前提醒不丢失、不漂移');

    const archiveList = await a.repository.saveList({ name: '隔离测试：归档清单' });
    const archiveContact = await a.service.saveContact({ name: '隔离测试：归档负责人' });
    const parent = await a.service.createTask({
      title: '隔离测试：归档主事项', listId: archiveList.id,
      ownerType: 'contact', ownerContactId: archiveContact.id, acceptanceRequired: true
    });
    await sync(a);
    await sync(b);
    await a.repository.transaction(() => a.repository.db.run('DELETE FROM tasks WHERE id = ?', parent.id));
    await a.service.deleteContact(archiveContact.id);
    await a.repository.deleteList(archiveList.id);
    const child = await b.service.createTask({
      title: '隔离测试：离线补充子事项', parentTaskId: parent.id, listId: 'inbox'
    });
    await sync(a);
    await sync(b, 'conflict');
    let restoreTree = await preview();
    if (!restoreTree.structure) {
      await b.repository.sync.stageResolution({
        operationId: restoreTree.operationId, resolutionId: crypto.randomUUID(), revision: restoreTree.revision,
        choices: restoreTree.changes.filter((change) => change.conflicts.length)
          .map(({ table, key }) => ({ table, key, side: 'remote' }))
      });
      await sync(b, 'conflict');
      restoreTree = b.client.conflictReview;
    }
    assert.deepEqual(restoreTree.structure.groups.map((group) => group.table).sort(), ['tasks']);
    const parentGroup = restoreTree.structure.groups.find((group) => group.table === 'tasks');
    assert.deepEqual(parentGroup.restores.map((item) => item.table).sort(), ['contacts', 'lists', 'tasks']);
    await resolve(restoreTree, 'restore');
    for (const device of [a, b]) {
      const result = await device.service.getTask(parent.id);
      assert.equal(result.ownerContactId, archiveContact.id);
      assert.equal(result.listId, archiveList.id);
      assert.equal((await device.service.getTask(child.id)).parentTaskId, parent.id);
      assert.equal((await device.service.getTask(child.id)).ownerType, 'boss');
      assert.equal((await device.service.getTask(child.id)).ownerContactId, null);
      assert(await device.repository.getContact(archiveContact.id));
    }
    pass('恢复缺失父事项时预览并整体恢复必要清单和负责人，不恢复半份带悬空引用的资料');

    await a.service.deleteContact(archiveContact.id);
    const afterContactDeletion = await a.service.getTask(parent.id);
    assert.equal(afterContactDeletion.ownerType, 'boss');
    assert.equal(afterContactDeletion.ownerContactId, null);
    await sync(a);
    await sync(b);
    assert.equal((await b.service.getTask(parent.id)).ownerType, 'boss');
    pass('正常删除事项负责人联系人时，关联事项归本人负责');

    const oldRoot = await a.service.createTask({ title: '隔离测试：原上级事项' });
    const oldChild = await a.service.createTask({ title: '隔离测试：原下级事项', parentTaskId: oldRoot.id });
    await sync(a);
    await sync(b);
    await a.repository.transaction(() => a.repository.db.run('DELETE FROM tasks WHERE id = ?', oldChild.id));
    await b.repository.transaction(async () => {
      await b.service.moveTask({ taskId: oldChild.id, parentTaskId: null });
      await b.service.moveTask({ taskId: oldRoot.id, parentTaskId: oldChild.id });
    });
    await sync(a);
    await sync(b, 'conflict');
    const reversed = await preview();
    const reverseChoices = reversed.changes.filter((change) => change.conflicts.length)
      .map(({ table, key }) => ({ table, key, side: 'remote' }));
    const reverseRequest = {
      operationId: reversed.operationId, resolutionId: crypto.randomUUID(), revision: reversed.revision,
      choices: reverseChoices
    };
    await b.repository.sync.stageResolution(reverseRequest);
    await sync(b, 'conflict');
    const referenceReview = b.client.conflictReview;
    assert.equal(referenceReview.structure.code, 'MISSING_REFERENCES');
    const selectedReferenceChoices = referenceReview.structure.groups.map(({ table, key }) => ({ table, key, action: 'restore' }));
    await b.repository.sync.stageResolution({
      ...reverseRequest, resolutionId: crypto.randomUUID(), referenceChoices: selectedReferenceChoices
    });
    await sync(b, 'conflict');
    const cyclicReview = b.client.conflictReview;
    assert.equal(cyclicReview.structure.code, 'DEPENDENCY_CYCLE');
    assert.deepEqual(cyclicReview.selectedReferenceChoices, selectedReferenceChoices);
    const obsoleteParent = cyclicReview.structure.relations.find((item) => item.taskId === oldChild.id);
    assert.equal(obsoleteParent.source, 'restored');
    await b.repository.sync.stageResolution({
      ...reverseRequest, resolutionId: crypto.randomUUID(), referenceChoices: selectedReferenceChoices,
      removeRelations: [{ table: obsoleteParent.table, key: obsoleteParent.key, targetId: obsoleteParent.targetId }]
    });
    await sync(b);
    await sync(a);
    for (const device of [a, b]) {
      assert.equal((await device.service.getTask(oldChild.id)).parentTaskId, null);
      assert.equal((await device.service.getTask(oldRoot.id)).parentTaskId, oldChild.id);
    }
    pass('恢复旧父子关系与本机调序再形成循环时继续核对，历史来源明确且全部选择一次落库');

    const outsider = await open('outsider', true, 'another-reference-user');
    const secret = await outsider.service.saveContact({ name: '另一账号的测试联系人', phone: 'private-test-phone' });
    await sync(outsider);
    await b.service.createTask({ title: '隔离测试：非法引用不能混入此事项' });
    const legitimate = await b.repository.sync.prepareUpload();
    const invalid = structuredClone(legitimate);
    invalid.operationId = crypto.randomUUID();
    const changed = invalid.changes.find((item) => item.table === 'tasks');
    changed.after.owner_type = 'contact';
    changed.after.owner_contact_id = secret.id;
    const response = await b.request(`${base}/sync/push`, invalid);
    assert.equal(response.status, 400);
    assert.equal(response.body.code, 'INVALID_REFERENCE');
    assert(!JSON.stringify(response.body).includes(secret.name));
    assert(!JSON.stringify(response.body).includes(secret.phone));
    await sync(b);
    await sync(a);
    pass('恢复入口不能探测或恢复其他账号的联系人，未知引用拒绝且不回显另一账号资料');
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
