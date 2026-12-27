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
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-recurring-sync-'));
  const checks = [];
  const pass = (label) => { checks.push(label); console.log(`PASS ${label}`); };
  const devices = [];
  let cloud, identity;
  try {
    const keys = await generateKeyPair('RS256');
    const jwk = { ...await exportJWK(keys.publicKey), kid: 'recurring-test', alg: 'RS256', use: 'sig' };
    identity = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise((resolve) => identity.listen(0, '127.0.0.1', resolve));
    const issuer = `http://127.0.0.1:${identity.address().port}/realms/recurring-test`;
    cloud = await startCloud({ issuer, clientId: 'recurring-test' });
    const open = async (name, uploadExisting) => {
      const token = await new SignJWT({ email: 'recurring@example.test', email_verified: true, sid: `session-${name}` })
        .setProtectedHeader({ alg: 'RS256', kid: 'recurring-test' }).setIssuer(issuer).setSubject('recurring-user')
        .setAudience('bosstodo-cloud').setIssuedAt().setExpirationTime('15m').sign(keys.privateKey);
      const request = async (route, body) => {
        const response = await fetch(`${cloud.origin}${route}`, {
          method: body ? 'POST' : 'GET',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {})
        });
        assert(response.ok, `Cloud request failed: ${response.status}`);
        return response.json();
      };
      const account = await request('/v1/account');
      const deviceId = `recurring-device-${name}`;
      await request(`/v1/spaces/${account.spaceId}/devices`, { id: deviceId, name });
      const repository = new Repository(path.join(directory, `${name}.db`));
      await repository.initialize();
      const session = { serverUrl: cloud.origin, issuer, accountId: account.accountId, subject: 'recurring-user', spaceId: account.spaceId, deviceId, accessToken: token };
      const client = new SyncClient({ repository, getSession: async () => session });
      const device = { repository, service: new Service(repository), client, session, request };
      devices.push(device);
      await repository.sync.bind(session, { consent: true, uploadExisting });
      return device;
    };
    const a = await open('alpha', true);
    const b = await open('beta', false);
    const sync = async (device, phase = 'synced') => {
      await cloud.waitForRateBudget();
      const state = await device.client.syncOnce();
      assert.equal(state.phase, phase, JSON.stringify(state));
    };
    const resolve = async (device, side) => {
      const [conflict] = await device.repository.sync.conflicts();
      assert(conflict, 'Expected persisted conflict');
      const preview = await device.client.previewConflict(conflict.operationId);
      await device.repository.sync.stageResolution({
        operationId: preview.operationId, resolutionId: crypto.randomUUID(), revision: preview.revision,
        choices: preview.changes.filter((change) => change.conflicts.length)
          .map((change) => ({ table: change.table, key: change.key, side }))
      });
      await sync(device);
    };
    const task = await a.service.createTask({
      title: '隔离测试：每日检查供应商进度',
      scheduleMode: 'point', dueAt: '2027-01-10T10:00:00+08:00',
      repeatRule: { type: 'daily' },
      reminders: [{ rule: { mode: 'relative', beforeMinutes: 30 }, kind: 'do' }]
    });
    await sync(a);
    await sync(b);
    await a.service.completeTask(task.id, '本次检查完成');
    await b.service.completeTask(task.id, '本次检查完成');
    await sync(a);
    await sync(b, 'conflict');
    await resolve(b, 'remote');
    await sync(a);
    for (const device of devices) {
      const result = await device.service.getTask(task.id);
      assert.equal(result.dueAt, '2027-01-11T02:00:00.000Z');
      assert.equal(result.reminders.filter((item) => item.status === 'scheduled').length, 1,
        'Concurrent completion must not leave duplicate next-occurrence reminders');
      assert.equal(result.events.filter((item) => item.eventType === 'recurrence_advanced').length, 1,
        'Concurrent completion must retain exactly one occurrence-advanced event');
    }
    pass('两端离线完成同一次重复事项，明确保留云端后只保留一次下一期及一组提醒');

    await a.service.completeTask(task.id, '电脑 A 检查完成');
    await b.service.completeTask(task.id, '电脑 B 的详细反馈');
    await sync(a);
    await sync(b, 'conflict');
    await resolve(b, 'local');
    await sync(a);
    for (const device of devices) {
      const result = await device.service.getTask(task.id);
      assert.equal(result.dueAt, '2027-01-12T02:00:00.000Z');
      assert.equal(result.reminders.filter((item) => item.status === 'scheduled').length, 1);
      const history = result.events.filter((item) => item.eventType === 'recurrence_advanced');
      assert.equal(history.length, 2);
      assert.equal(history.find((event) => event.data.occurrenceSequence === 2).content, '电脑 B 的详细反馈');
    }
    pass('下一次再次双端完成并选择本机，保留明确选择的反馈，不重复推进日期或复制提醒');

    const dueReminder = (await a.service.getTask(task.id)).reminders.find((item) => item.status === 'scheduled');
    await a.repository.updateReminder(dueReminder.id, { status: 'fired' });
    await a.service.resolveReminder(dueReminder.id, 'complete', { note: '从真实业务提醒入口完成本次' });
    await sync(a);
    await sync(b);
    for (const device of devices) {
      const result = await device.service.getTask(task.id);
      assert.equal(result.dueAt, '2027-01-13T02:00:00.000Z');
      const active = result.reminders.filter((item) => ['scheduled', 'fired'].includes(item.status));
      assert.equal(active.length, 1);
      assert.equal(active[0].remindAt, '2027-01-13T01:30:00.000Z');
      assert.equal(result.reminders.find((item) => item.id === dueReminder.id).status, 'resolved');
    }
    pass('从已弹出的提醒完成重复事项，旧提醒关闭，已处理规则只生成一次下一次提醒');

    const multiple = await a.service.createTask({
      title: '隔离测试：每日两次检查入口',
      scheduleMode: 'point', dueAt: '2027-02-10T10:00:00+08:00', repeatRule: { type: 'daily' },
      reminders: [
        { kind: 'do', rule: { mode: 'relative', beforeMinutes: 0 } },
        { kind: 'do', rule: { mode: 'relative', beforeMinutes: 30 } },
        { kind: 'do', rule: { mode: 'absolute', remindAt: '2027-02-10T00:00:00.000Z' } }
      ]
    });
    for (let round = 0; round < 4; round++) {
      const current = await a.service.getTask(multiple.id);
      const reminder = current.reminders.find((item) => item.status === 'scheduled' && item.rule.mode === 'relative');
      await a.service.resolveReminder(reminder.id, 'complete');
      const next = await a.service.getTask(multiple.id);
      assert.equal(next.reminders.filter((item) => item.status === 'scheduled').length, 2);
      assert.equal(next.events.filter((item) => item.eventType === 'recurrence_advanced').length, round + 1);
    }
    await sync(a);
    await sync(b);
    assert.deepEqual(
      (await a.service.getTask(multiple.id)).reminders.map((item) => [item.id, item.status]).sort(),
      (await b.service.getTask(multiple.id)).reminders.map((item) => [item.id, item.status]).sort()
    );
    pass('多提醒连续完成四次仍保持两条相对提醒，历史规则不成倍复制，固定提醒不擅自重复');

    const currentMultiple = await a.service.getTask(multiple.id);
    const onTime = currentMultiple.reminders.find((item) => item.status === 'scheduled' && item.rule.beforeMinutes === 0);
    await a.service.updateTask(multiple.id, { reminders: [onTime] });
    await a.service.completeTask(multiple.id);
    await sync(a);
    await sync(b);
    for (const device of devices) {
      const next = await device.service.getTask(multiple.id);
      const active = next.reminders.filter((item) => item.status === 'scheduled');
      assert.equal(active.length, 1);
      assert.equal(active[0].rule.beforeMinutes, 0);
    }
    pass('删除当前周期的提前提醒后，下一周期不会从历史记录中复活已经移除的提醒规则');

    await a.service.completeTask(multiple.id);
    const pending = await a.repository.sync.prepareUpload();
    const legacy = structuredClone(pending);
    legacy.operationId = crypto.randomUUID();
    legacy.changes.find((change) => change.table === 'task_events' && change.after?.event_type === 'recurrence_advanced').after.data = '{}';
    const beforeRevision = (await a.request('/v1/account')).revision;
    const rejected = await fetch(`${cloud.origin}/v1/spaces/${a.session.spaceId}/sync/push`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${a.session.accessToken}`, 'X-Device-Id': a.session.deviceId, 'Content-Type': 'application/json',
        'X-BossTodo-History': JSON.stringify(await a.repository.sync.historyCheckpoint()) },
      body: JSON.stringify(legacy)
    });
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).code, 'RECURRENCE_IDENTITY_REQUIRED');
    assert.equal((await a.request('/v1/account')).revision, beforeRevision);
    assert.equal((await a.repository.sync.pending()).length, 1);
    const tampered = structuredClone(pending);
    tampered.operationId = crypto.randomUUID();
    const nextReminder = tampered.changes.find((change) => change.table === 'task_reminders' && !change.before);
    nextReminder.after.id = `reminder_tampered_${crypto.randomUUID()}`;
    nextReminder.key = JSON.stringify([nextReminder.after.id]);
    const invalidIdentity = await fetch(`${cloud.origin}/v1/spaces/${a.session.spaceId}/sync/push`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${a.session.accessToken}`, 'X-Device-Id': a.session.deviceId, 'Content-Type': 'application/json',
        'X-BossTodo-History': JSON.stringify(await a.repository.sync.historyCheckpoint()) },
      body: JSON.stringify(tampered)
    });
    assert.equal(invalidIdentity.status, 400);
    assert.equal((await invalidIdentity.json()).code, 'INVALID_RECURRENCE_IDENTITY');
    assert.equal((await a.request('/v1/account')).revision, beforeRevision);
    assert.equal((await a.repository.sync.pending()).length, 1);
    await sync(a);
    await sync(b);
    pass('服务端拒绝缺少循环身份或篡改下一次提醒标识的完成操作，不改变云端修订，也不丢本机待上传修改');

    const lagging = await a.service.createTask({
      title: '隔离测试：离线设备补回旧周期',
      scheduleMode: 'point', dueAt: '2027-04-10T10:00:00+08:00', repeatRule: { type: 'daily' },
      reminders: [{ kind: 'do', rule: { mode: 'relative', beforeMinutes: 10 } }]
    });
    await sync(a);
    await sync(b);
    await b.service.completeTask(lagging.id);
    await a.service.completeTask(lagging.id);
    await a.service.completeTask(lagging.id);
    await sync(a);
    await sync(b, 'conflict');
    await resolve(b, 'remote');
    await sync(a);
    for (const device of devices) {
      const next = await device.service.getTask(lagging.id);
      assert.equal(next.dueAt, '2027-04-12T02:00:00.000Z');
      assert.equal(next.reminders.filter((item) => item.status === 'scheduled').length, 1);
      assert.equal(next.events.filter((item) => item.eventType === 'recurrence_advanced').length, 2);
    }
    pass('云端已完成两个周期后旧离线设备才提交第一次完成，保留云端不倒退日期、不复活旧提醒');

    const paginated = await a.service.createTask({ title: '隔离测试：分页前的事项' });
    await sync(a);
    await sync(b);
    const beforeDownload = (await b.repository.sync.binding()).cursor;
    for (let index = 1; index <= 55; index++) {
      await a.service.updateTask(paginated.id, { title: `隔离测试：第 ${index} 次修改` });
    }
    await sync(a);
    const targetRevision = (await a.repository.sync.binding()).cursor;
    assert.equal(targetRevision - beforeDownload, 55);
    let changed = 0;
    b.client.onChanged = () => { changed++; };
    b.client.fetch = async (url, options) => {
      if (new URL(url).searchParams.has('through')) throw new Error('Isolated network interruption after first real page');
      return fetch(url, options);
    };
    await sync(b, 'error');
    const interrupted = await b.repository.sync.downloads.state();
    assert.equal(interrupted.targetRevision, targetRevision);
    assert.equal(interrupted.cursor, beforeDownload + 50);
    assert.equal((await b.repository.sync.binding()).cursor, beforeDownload);
    assert.equal((await b.service.getTask(paginated.id)).title, '隔离测试：分页前的事项');
    assert.equal(changed, 0);
    await b.client.stop();
    await b.repository.close();
    b.repository = new Repository(path.join(directory, 'beta.db'));
    await b.repository.initialize();
    b.service = new Service(b.repository);
    assert.deepEqual(await b.repository.sync.downloads.state(), interrupted);
    const requestedTargets = [];
    b.client = new SyncClient({
      repository: b.repository, getSession: async () => b.session,
      onChanged: () => { changed++; },
      fetchImpl: (url, options) => {
        if (new URL(url).pathname.endsWith('/sync/pull')) requestedTargets.push(new URL(url).searchParams.get('through'));
        return fetch(url, options);
      }
    });
    await a.service.updateTask(paginated.id, { title: '隔离测试：下载目标以后的新修改' });
    await sync(a);
    await sync(b);
    assert.deepEqual(requestedTargets, [String(targetRevision)]);
    assert.equal((await b.repository.sync.binding()).cursor, targetRevision);
    assert.equal((await b.service.getTask(paginated.id)).title, '隔离测试：第 55 次修改');
    assert.equal(changed, 1);
    assert.equal(await b.repository.sync.downloads.state(), null);
    await sync(b);
    assert.equal((await b.service.getTask(paginated.id)).title, '隔离测试：下载目标以后的新修改');
    assert.equal(changed, 2);
    pass('真实分页下载中断不更新半份资料，关闭重启后续传固定目标，新云端修改在下一轮同步');

    await a.service.updateTask(paginated.id, { title: '隔离测试：云端标题继续更新' });
    await sync(a);
    let editedDuringDownload = false;
    b.client.fetch = async (url, options) => {
      const response = await fetch(url, options);
      if (new URL(url).pathname.endsWith('/sync/pull') && !editedDuringDownload) {
        editedDuringDownload = true;
        await b.service.updateTask(paginated.id, { detail: '隔离测试：下载时老板新增的本机详情' });
      }
      return response;
    };
    const oldCursor = (await b.repository.sync.binding()).cursor;
    await sync(b, 'pending');
    assert.equal(b.client.state.errorCode, 'LOCAL_CHANGES_PENDING');
    assert.equal((await b.repository.sync.binding()).cursor, oldCursor);
    assert.equal((await b.service.getTask(paginated.id)).title, '隔离测试：下载目标以后的新修改');
    assert.equal((await b.service.getTask(paginated.id)).detail, '隔离测试：下载时老板新增的本机详情');
    const staleTarget = (await b.repository.sync.downloads.state()).targetRevision;
    await sync(b);
    await sync(a);
    assert((await b.repository.sync.binding()).cursor > staleTarget);
    assert.equal(await b.repository.sync.downloads.state(), null);
    for (const device of devices) {
      const result = await device.service.getTask(paginated.id);
      assert.equal(result.title, '隔离测试：云端标题继续更新');
      assert.equal(result.detail, '隔离测试：下载时老板新增的本机详情');
      assert.equal((await device.repository.sync.pending()).length, 0);
    }
    pass('下载期间继续编辑不会被覆盖，新修改上传确认后废弃旧下载并完整合并双方不同字段');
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
