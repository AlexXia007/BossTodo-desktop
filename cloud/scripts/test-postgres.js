const { PROTOCOL_VERSION } = require('@bosstodo/sync-contract');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const net = require('node:net');
const { Pool } = require('pg');
const CloudSyncService = require('../src/sync-service');
const { createVerifier } = require('../src/auth');
const { createApp } = require('../src/app');
const { stopTestPostgres } = require('./lib/stop-test-postgres');
const { loadSchema } = require('./lib/load-schema');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function main() {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const { generateKeyPair, exportJWK, SignJWT } = await import('jose');
  const desktop = process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(__dirname, '../../MoliTodo-source');
  const Repository = require(path.join(desktop, 'src/infrastructure/persistence/bosstodo-repository'));
  const Service = require(path.join(desktop, 'src/domain/services/bosstodo-service'));
  const SyncClient = require(path.join(desktop, 'src/infrastructure/sync/sync-client'));
  const Scheduler = require(path.join(desktop, 'src/infrastructure/notification/bosstodo-reminder-scheduler'));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-cloud-postgres-'));
  const password = crypto.randomBytes(32).toString('hex');
  const port = await freePort();
  const postgres = new EmbeddedPostgres({
    databaseDir: path.join(directory, 'postgres'), user: 'bosstodo_test_admin', password, port,
    persistent: true, authMethod: 'scram-sha-256',
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-h', '127.0.0.1'],
    onLog: () => {}, onError: () => {}
  });
  const checks = [];
  const pass = (label) => { checks.push(label); console.log(`PASS ${label}`); };
  const repositories = [];
  const engines = [];
  let admin, pool, app, jwksServer;
  let report;
  let started = false;
  try {
    await postgres.initialise();
    await postgres.start();
    started = true;
    admin = new Pool({ host: '127.0.0.1', port, database: 'postgres', user: 'bosstodo_test_admin', password });
    const version = (await admin.query('SELECT version() AS version')).rows[0].version;
    await admin.query(await loadSchema());
    const appPassword = crypto.randomBytes(32).toString('hex');
    await admin.query(`CREATE ROLE bosstodo_app LOGIN PASSWORD '${appPassword}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
    await admin.query('GRANT USAGE ON SCHEMA public TO bosstodo_app');
    await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO bosstodo_app');
    pool = new Pool({ host: '127.0.0.1', port, database: 'postgres', user: 'bosstodo_app', password: appPassword, max: 6 });
    const service = new CloudSyncService(pool);
    await service.assertSafeRole();
    await assert.rejects(new CloudSyncService(admin).assertSafeRole(), { code: 'UNSAFE_DATABASE_ROLE' });
    pass('真实 PostgreSQL 使用受 RLS 约束的业务角色，拒绝超级用户连接');

    const keys = await generateKeyPair('RS256');
    const publicKey = { ...await exportJWK(keys.publicKey), kid: 'test-key', alg: 'RS256', use: 'sig' };
    jwksServer = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ keys: [publicKey] }));
    });
    await new Promise((resolve) => jwksServer.listen(0, '127.0.0.1', resolve));
    const issuer = `http://127.0.0.1:${jwksServer.address().port}/realms/test`;
    const verify = createVerifier({
      issuer, audience: 'bosstodo-cloud-test', jwksUrl: `${issuer}/jwks`, allowLoopback: true
    });
    const sign = (subject, session, overrides = {}) => new SignJWT({
      email: `${subject}@example.test`, email_verified: true, sid: session, ...overrides
    }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setSubject(subject).setIssuer(issuer)
      .setAudience('bosstodo-cloud-test').setIssuedAt().setExpirationTime('15m').sign(keys.privateKey);
    const tokenA = await sign('account-a', 'session-a1');
    const tokenA2 = await sign('account-a', 'session-a2');
    const tokenB = await sign('account-b', 'session-b1');
    app = createApp({ service, verify, metadata: { serviceName: 'Isolated test cloud', region: 'local-test' } });
    let rateWindowStart = Date.now(), requestCount = 0;
    app.addHook('onResponse', async () => {
      if (Date.now() >= rateWindowStart + 60_000) { rateWindowStart = Date.now(); requestCount = 0; }
      requestCount++;
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const proofs = new Map();
    const request = async (token, route, body, method = body ? 'POST' : 'GET', deviceId = 'device-a1') => {
      const response = await fetch(`${origin}${route}`, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          'X-Device-Id': deviceId
          , ...(route.includes('/sync/') ? { 'X-BossTodo-History': JSON.stringify(
            proofs.get(deviceId) || { revision: 0, hash: '0'.repeat(64) }) } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      const bodyResult = await response.json();
      return { status: response.status, body: bodyResult };
    };
    const waitForRateBudget = async () => {
      if (requestCount < 180) return;
      await new Promise((resolve) => setTimeout(resolve,
        Math.max(0, rateWindowStart + 60_000 - Date.now()) + 250));
    };
    assert.equal((await request(null, '/v1/account')).status, 401);
    assert.equal((await request(`${tokenA.slice(0, -20)}INVALID`, '/v1/account')).status, 401);
    assert.equal((await request(await sign('unverified', 'session-x', { email_verified: false }), '/v1/account')).status, 401);
    pass('真实 HTTP 和 JWKS 签名验证拒绝未登录、伪造令牌和未验证邮箱');

    const accountResultA = await request(tokenA, '/v1/account');
    const accountResultB = await request(tokenB, '/v1/account');
    assert.equal(accountResultA.status,200,JSON.stringify(accountResultA.body));
    assert.equal(accountResultB.status,200,JSON.stringify(accountResultB.body));
    const accountA = accountResultA.body;
    const accountB = accountResultB.body;
    assert(accountA.spaceId && accountB.spaceId && accountA.spaceId !== accountB.spaceId);
    assert.equal((await request(tokenA2, '/v1/account')).body.spaceId, accountA.spaceId);
    const aBase = `/v1/spaces/${accountA.spaceId}`;
    const bBase = `/v1/spaces/${accountB.spaceId}`;
    assert.equal((await request(tokenA, `${aBase}/devices`, { id: 'device-a1', name: '测试电脑 A1' })).status, 200);
    assert.equal((await request(tokenA2, `${aBase}/devices`, { id: 'device-a2', name: '测试电脑 A2' })).status, 200);
    assert.equal((await request(tokenB, `${bBase}/devices`, { id: 'device-b1', name: '测试电脑 B1' })).status, 200);
    assert.equal((await request(tokenB, `${aBase}/sync/pull?cursor=0`, null, 'GET', 'device-b1')).status, 404);
    assert.equal((await request(tokenB, `${aBase}/devices`, { id: 'intruder-device', name: '其他账号' })).status, 404);
    assert.equal((await pool.query('SELECT * FROM spaces')).rowCount, 0);
    const principalA = await verify(`Bearer ${tokenA}`);
    assert.equal(await service.scoped(principalA, async (db) =>
      (await db.query('SELECT * FROM spaces WHERE id = $1', [accountB.spaceId])).rowCount), 0);
    pass('不同账号空间隔离，同账号复用空间；HTTP 越权和无作用域 SQL 均读不到其他账号资料');

    const openDevice = async (name, deviceId) => {
      const repo = new Repository(path.join(directory, `${name}.db`));
      await repo.initialize();
      repositories.push(repo);
      return {
        repo, service: new Service(repo),
        identity: { serverUrl: origin, issuer, accountId: accountA.accountId, subject: 'account-a', spaceId: accountA.spaceId, deviceId }
      };
    };
    const a1 = await openDevice('a1', 'device-a1');
    const a2 = await openDevice('a2', 'device-a2');
    const engine1 = new SyncClient({
      repository: a1.repo, getSession: async () => ({ ...a1.identity, accessToken: tokenA })
    });
    const engine2 = new SyncClient({
      repository: a2.repo, getSession: async () => ({ ...a2.identity, accessToken: tokenA2 })
    });
    engines.push(engine1, engine2);
    const contact = await a1.service.saveContact({ name: '隔离测试协作人', title: '产品经理', relationTags: ['项目伙伴'] });
    const task = await a1.service.createTask({ title: '准备季度方案', ownerType: 'contact', ownerContactId: contact.id,participantIds:[contact.id] });
    const richDetail = '<p><strong>格式保留</strong></p><ol><li>第一步</li></ol><p><span class="detail-mention" data-mention="true" data-user-id="fixture-system-user">@系统联系人</span></p><img src="data:image/jpeg;base64,AA==" alt="隔离图片">';
    const richTask = await a1.service.createTask({ title: '富文本与图片同步', detail: richDetail, detailMode: 'text' });
    await a1.repo.sync.bind(a1.identity, { consent: true, uploadExisting: true });
    await a2.repo.sync.bind(a2.identity, { consent: true });
    const push = async (device, token, { loseResponse = false } = {}) => {
      const batch = (await device.repo.sync.pending())[0];
      if (!batch) return null;
      const payload = { protocolVersion: batch.protocolVersion, operationId: batch.operationId, changes: batch.changes };
      const result = await request(token, `${aBase}/sync/push`, payload, 'POST', device.identity.deviceId);
      if (result.status === 200 && !loseResponse) {
        await device.repo.sync.acknowledge(batch.operationId, result.body.records, result.body.checkpoint);
        proofs.set(device.identity.deviceId, await device.repo.sync.historyCheckpoint());
      }
      return result;
    };
    const pull = async (device, token) => {
      let more = true;
      while (more) {
        const cursor = (await device.repo.sync.binding()).cursor;
        const result = await request(token, `${aBase}/sync/pull?cursor=${cursor}`, null, 'GET', device.identity.deviceId);
        assert.equal(result.status, 200, JSON.stringify(result.body));
        for (const batch of result.body.batches) {
          await device.repo.sync.applyRemote({
            expectedCursor: (await device.repo.sync.binding()).cursor, cursor: batch.revision, records: batch.records
          });
        }
        await device.repo.transaction(() => device.repo.sync.saveHistoryCheckpoint(result.body.checkpoint), { source: 'remote' });
        proofs.set(device.identity.deviceId, await device.repo.sync.historyCheckpoint());
        more = result.body.hasMore;
      }
    };
    const lost = await push(a1, tokenA, { loseResponse: true });
    assert.equal(lost.status, 200, JSON.stringify(lost.body));
    assert.equal((await a1.repo.sync.pending()).length, 1);
    const retry = await push(a1, tokenA);
    assert.equal(retry.status, 200);
    assert.equal(retry.body.replayed, true);
    assert.equal(retry.body.revision, lost.body.revision);
    await pull(a2, tokenA2);
    assert.equal((await a2.repo.getTask(task.id)).title, task.title);
    assert.equal((await a2.repo.getTask(task.id)).participants[0].contactId,contact.id);
    assert.equal((await a2.repo.getTask(richTask.id)).detail, richDetail);
    assert.equal((await a2.repo.getTask(richTask.id)).detailMode, 'text');
    const relationTimestamp=(await a2.repo.db.get('SELECT created_at FROM task_participants WHERE task_id=?',task.id)).created_at;
    assert(Number.isFinite(Date.parse(relationTimestamp)));
    assert.equal((await a2.repo.getContact(contact.id)).relationTags[0], '项目伙伴');
    assert.equal((await a2.repo.sync.pending()).length, 0);
    const relationRecord=lost.body.records.find(record=>record.table==='task_participants');
    await a2.repo.sync.applyRemote({expectedCursor:(await a2.repo.sync.binding()).cursor,
      cursor:(await a2.repo.sync.binding()).cursor,records:[relationRecord]});
    assert.equal((await a2.repo.db.get('SELECT created_at FROM task_participants WHERE task_id=?',task.id)).created_at,relationTimestamp);
    assert.equal((await a2.repo.sync.pending()).length,0);
    pass('富文本格式、系统用户提及标记和内嵌图片经真实 PostgreSQL 从 SQLite A 上传并由 SQLite A2 原样下载；丢失响应重试不重复创建');

    await a1.service.saveContact({ id: contact.id, title: '项目负责人' });
    await a2.service.saveContact({ id: contact.id, phone: '10086' });
    assert.equal((await push(a1, tokenA)).status, 200);
    const merged = await push(a2, tokenA2);
    assert.equal(merged.status, 200, JSON.stringify(merged.body));
    await pull(a1, tokenA);
    await pull(a2, tokenA2);
    for (const device of [a1, a2]) {
      const value = await device.repo.getContact(contact.id);
      assert.equal(value.title, '项目负责人');
      assert.equal(value.phone, '10086');
      assert.equal((await device.repo.sync.pending()).length, 0);
    }
    pass('两端离线修改同一联系人的不同字段，合并后双方数据一致且无上传回声');

    await a1.service.saveContact({ id: contact.id, phone: '10010' });
    await a1.service.saveContact({ id: contact.id, phone: '10000' });
    engine1.fetch = async () => { throw new Error('offline-test'); };
    assert.equal((await engine1.syncOnce()).phase, 'error');
    assert.equal((await a1.repo.sync.pending()).length, 2);
    engine1.fetch = globalThis.fetch;
    assert.equal((await engine1.syncOnce()).phase, 'synced', JSON.stringify(engine1.state));
    assert.equal((await engine2.syncOnce()).phase, 'synced', JSON.stringify(engine2.state));
    assert.equal((await a2.repo.getContact(contact.id)).phone, '10000');
    assert.equal((await a1.repo.sync.pending()).length, 0);
    pass('正式同步客户端断网保留连续编辑，联网后自动按顺序补传，不把本机连续修改误报为冲突');

    const rangeTask = await a1.service.createTask({
      title: '连续调整时间段',
      scheduleMode: 'range', startAt: '2031-09-23T02:00:00.000Z', endAt: '2031-09-23T03:00:00.000Z'
    });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    await a1.service.updateTask(rangeTask.id, { startAt: '2031-09-23T02:15:00.000Z' });
    await a1.service.updateTask(rangeTask.id, { endAt: '2031-09-23T03:30:00.000Z' });
    assert.equal((await engine1.syncOnce()).phase, 'synced', JSON.stringify(engine1.state));
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    const rangeResult = await a2.repo.getTask(rangeTask.id);
    assert.equal(rangeResult.startAt, '2031-09-23T02:15:00.000Z');
    assert.equal(rangeResult.endAt, '2031-09-23T03:30:00.000Z');
    pass('时间段关联字段的本机连续编辑能顺序上传，不被误判为另一设备修改');

    const scheduledTask = await a1.service.createTask({
      title: '跨端调整会议与提前提醒', scheduleMode: 'point', dueAt: '2031-09-23T06:00:00.000Z',
      reminders: [{ kind: 'do', rule: { mode: 'relative', beforeMinutes: 30, anchor: 'start' } }]
    });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    await a1.service.updateTask(scheduledTask.id, { dueAt: '2031-09-23T07:00:00.000Z' });
    await a2.service.updateTask(scheduledTask.id, { dueAt: '2031-09-23T08:00:00.000Z' });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'conflict');
    const scheduleConflict = (await a2.repo.sync.conflicts())[0];
    const schedulePreview = await engine2.previewConflict(scheduleConflict.operationId);
    const mixedChoices = schedulePreview.changes.filter((item) => item.conflicts.length).map((item) => ({
      table: item.table, key: item.key, side: item.table === 'tasks' ? 'local' : 'remote'
    }));
    assert(mixedChoices.some((item) => item.table === 'tasks'));
    assert(mixedChoices.some((item) => item.table === 'task_reminders'));
    const makeScheduleResolution = (choices) => ({
      operationId: scheduleConflict.operationId, resolutionId: crypto.randomUUID(), revision: schedulePreview.revision, choices
    });
    await a2.repo.sync.stageResolution(makeScheduleResolution(mixedChoices));
    assert.equal((await engine2.syncOnce()).errorCode, 'INVALID_REMINDER_TIME');
    assert.equal(await a2.repo.sync.resolution(), null);
    await a2.repo.sync.stageResolution(makeScheduleResolution(mixedChoices.map((item) => ({ ...item, side: 'local' }))));
    assert.equal((await engine2.syncOnce()).phase, 'synced', JSON.stringify(engine2.state));
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    const scheduledResult = await a1.repo.getTask(scheduledTask.id);
    assert.equal(scheduledResult.dueAt, '2031-09-23T08:00:00.000Z');
    assert.equal(scheduledResult.reminders[0].remindAt, '2031-09-23T07:30:00.000Z');
    pass('不允许事项时间与相对提醒跨版本拼接，重新一致选择后仍准确提前三十分钟');

    const dateTask = await a1.service.createTask({
      title: '跨端同步日期事项与本地提醒',
      scheduleMode: 'date',
      dueAt: '2026-10-03T00:00:00.000',
      reminders: [{
        kind: 'do',
        rule: { mode: 'relative-date', beforeDays: 0, timeOfDay: '09:00' }
      }]
    });
    assert.equal(dateTask.scheduleMode, 'date');
    assert.equal(dateTask.dueAt, '2026-10-03T00:00:00.000');
    assert.equal(dateTask.reminders[0].remindAt, '2026-10-03T09:00:00.000');
    assert.deepEqual(dateTask.reminders[0].rule, {
      mode: 'relative-date', beforeDays: 0, timeOfDay: '09:00', continuous: false
    });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    const dateResult = await a2.repo.getTask(dateTask.id);
    assert.equal(dateResult.scheduleMode, 'date');
    assert.equal(dateResult.dueAt, '2026-10-03T00:00:00.000');
    assert.equal(dateResult.startAt, null);
    assert.equal(dateResult.endAt, null);
    assert.equal(dateResult.reminders[0].remindAt, '2026-10-03T09:00:00.000');
    assert.equal(dateResult.reminders[0].rule.mode, 'relative-date');
    const dateRecords = (await a2.repo.sync.records()).filter((record) =>
      (record.table === 'tasks' && record.value.id === dateTask.id)
      || (record.table === 'task_reminders' && record.value.task_id === dateTask.id));
    assert.equal(dateRecords.find((record) => record.table === 'tasks').value.due_at,
      '2026-10-03T00:00:00.000');
    assert.equal(dateRecords.find((record) => record.table === 'task_reminders').value.remind_at,
      '2026-10-03T09:00:00.000');
    const originalTimezone = process.env.TZ;
    for (const zone of ['Asia/Shanghai', 'America/Los_Angeles']) {
      process.env.TZ = zone;
      assert.equal(new Date(dateResult.dueAt).getFullYear(), 2026, `${zone} 日期年份不能变化`);
      assert.equal(new Date(dateResult.dueAt).getMonth(), 9, `${zone} 日期月份不能变化`);
      assert.equal(new Date(dateResult.dueAt).getDate(), 3, `${zone} 日期不能跨日`);
      assert.equal(new Date(dateResult.reminders[0].remindAt).getHours(), 9,
        `${zone} 日期提醒必须保持本地 09:00`);
    }
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
    pass('真实 PostgreSQL 双端同步保留日期型任务和本地 09:00 提醒；上海与洛杉矶显示同一天且不被转成 UTC 午夜');

    await a1.service.resolveReminder(scheduledResult.reminders[0].id, 'snooze', { followupAt: '2031-09-23T08:15:00.000Z' });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    assert.equal((await a2.repo.getTask(scheduledTask.id)).dueAt, '2031-09-23T08:00:00.000Z');
    assert.equal((await a2.repo.getReminder(scheduledResult.reminders[0].id)).remindAt, '2031-09-23T08:15:00.000Z');
    pass('明确稍后提醒可以单独延期并同步，不被相对提醒一致性校验误拦，也不擅自改事项时间');

    const reminderTask = await a1.service.createTask({
      title: '验证多设备提醒闭环',
      reminders: [{ remindAt: new Date(Date.now() - 1000).toISOString(), kind: 'do' }]
    });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    const scheduler = new Scheduler(a1.repo, () => {});
    const reminder = (await a1.repo.listScheduledReminders()).find((row) => row.id === reminderTask.reminders[0].id);
    await scheduler.fire(reminder);
    scheduler.clear();
    assert.equal((await a1.repo.getReminder(reminder.id)).status, 'fired');
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    assert.equal((await a2.repo.getReminder(reminder.id)).status, 'scheduled');
    await a1.service.resolveReminder(reminder.id, 'complete', {});
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    assert.equal((await a2.repo.getReminder(reminder.id)).status, 'resolved');
    assert.equal((await a2.repo.getTask(reminderTask.id)).status, 'done');
    pass('一台设备弹过提醒不压掉另一台的提醒，老板处理后的事项与提醒结果跨设备一致');

    const contactRow = (await a1.repo.sync.records()).find((record) => record.table === 'contacts' && record.value.id === contact.id);
    const outsider = await request(tokenB, `${bBase}/sync/push`, {
      protocolVersion: PROTOCOL_VERSION, operationId: crypto.randomUUID(),
      changes: [{
        table: 'contacts', key: contactRow.key, before: contactRow.value,
        after: { ...contactRow.value, name: '越权修改' }, baseVersion: 0
      }]
    }, 'POST', 'device-b1');
    assert.equal(outsider.status, 409);
    assert.equal((await a1.repo.getContact(contact.id)).name, '隔离测试协作人');
    pass('其他账号即使知道联系人编号也不能修改原记录');

    await a1.service.updateTask(task.id, { title: '方案 A' });
    await a2.service.updateTask(task.id, { title: '方案 B' });
    assert.equal((await push(a1, tokenA)).status, 200);
    assert.equal((await engine2.syncOnce()).phase, 'conflict');
    const conflict = (await a2.repo.sync.conflicts())[0];
    assert.equal(conflict.conflicts[0].local.title, '方案 B');
    assert.equal(conflict.conflicts[0].remote.title, '方案 A');
    assert.equal((await a2.repo.sync.pending()).length, 1);
    const stored = await service.scoped(principalA, async (db) =>
      (await db.query('SELECT details FROM sync_conflicts WHERE account_id = $1 AND resolved_at IS NULL', [principalA.accountId])).rows);
    assert.equal(stored.length, 1);
    pass('同字段冲突返回并保存双方版本，失败的一端保留待上传数据');

    const makeResolution = (preview, side) => ({
      operationId: preview.operationId, resolutionId: crypto.randomUUID(), revision: preview.revision,
      choices: preview.changes.filter((change) => change.conflicts.length).map((change) => ({
        table: change.table, key: change.key, side
      }))
    });
    const firstPreview = await engine2.previewConflict(conflict.operationId);
    assert.equal(firstPreview.changes.find((item) => item.table === 'tasks').remote.title, '方案 A');
    assert.equal((await request(tokenB, `${aBase}/sync/conflicts/${conflict.operationId}`, null, 'GET', 'device-b1')).status, 404);
    assert.equal((await request(tokenA, `${aBase}/sync/conflicts/${conflict.operationId}`)).body.code, 'CONFLICT_NOT_FOUND');
    const forbidden = await request(tokenB, `${aBase}/sync/resolve`, makeResolution(firstPreview, 'local'), 'POST', 'device-b1');
    assert.equal(forbidden.status, 404);
    pass('差异预览和处理都检查账号与来源设备，其他账号或同账号另一设备无法替本机决定');

    await a1.service.updateTask(task.id, { expectedResult: '云端刚补充的结果要求' });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    await a2.repo.sync.stageResolution(makeResolution(firstPreview, 'remote'));
    assert.equal((await engine2.syncOnce()).errorCode, 'CONFLICT_PREVIEW_CHANGED');
    assert.equal(await a2.repo.sync.resolution(), null);
    assert.equal((await a2.repo.sync.conflicts()).length, 1);
    assert.equal((await a2.repo.getTask(task.id)).title, '方案 B');
    pass('云端再次变化后拒绝旧预览，撤回旧选择但不丢本机修改与冲突证据');

    const latestPreview = await engine2.previewConflict(conflict.operationId);
    const chosen = makeResolution(latestPreview, 'remote');
    const frozen = await a2.repo.sync.prepareUpload();
    await a2.repo.sync.stageResolution(chosen);
    // This edit happens after the user chose an older operation, and must survive its acknowledgement.
    await a2.service.updateTask(task.id, { detail: '处理冲突期间继续写的详情' });
    let lostResolution;
    engine2.fetch = async (url, options) => {
      const response = await fetch(url, options);
      if (url.endsWith('/sync/resolve')) {
        assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
        lostResolution = await response.json();
        throw new Error('test-response-lost');
      }
      return response;
    };
    assert.equal((await engine2.syncOnce()).phase, 'error');
    assert.deepEqual(await a2.repo.sync.resolution(), chosen);
    await a2.repo.close();
    await a2.repo.initialize();
    assert.deepEqual(await a2.repo.sync.resolution(), chosen);
    engine2.fetch = globalThis.fetch;
    assert.equal((await engine2.syncOnce()).phase, 'synced', JSON.stringify(engine2.state));
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    for (const device of [a1, a2]) {
      const value = await device.repo.getTask(task.id);
      assert.equal(value.title, '方案 A');
      assert.equal(value.expectedResult, '云端刚补充的结果要求');
      assert.equal(value.detail, '处理冲突期间继续写的详情');
      assert.equal((await device.repo.sync.pending()).length, 0);
      assert.equal((await device.repo.sync.conflicts()).length, 0);
    }
    const replay = await request(tokenA2, `${aBase}/sync/resolve`, chosen, 'POST', 'device-a2');
    assert.equal(replay.body.replayed, true);
    assert.equal(replay.body.revision, lostResolution.revision);
    assert.equal((await request(tokenA2, `${aBase}/sync/resolve`, { ...chosen, choices: [] }, 'POST', 'device-a2')).body.code, 'RESOLUTION_REUSED');
    const oldRetry = await request(tokenA2, `${aBase}/sync/push`, frozen, 'POST', 'device-a2');
    assert.equal(oldRetry.body.replayed, true, JSON.stringify(oldRetry.body));
    pass('真实提交丢响应后重启 SQLite 幂等恢复，保留后续详情和远端结果要求；旧请求重试不重复提交');

    await a1.service.updateTask(task.id, { title: '远端第二版' });
    await a2.service.updateTask(task.id, { title: '本机第二版' });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'conflict');
    const secondConflict = (await a2.repo.sync.conflicts())[0];
    const secondPreview = await engine2.previewConflict(secondConflict.operationId);
    await a2.repo.sync.stageResolution(makeResolution(secondPreview, 'remote'));
    await a2.service.updateTask(task.id, { title: '本机后来第三版' });
    assert.equal((await engine2.syncOnce()).phase, 'conflict');
    const laterConflict = (await a2.repo.sync.conflicts())[0];
    assert.notEqual(laterConflict.operationId, secondConflict.operationId);
    assert.equal(laterConflict.conflicts[0].local.title, '本机后来第三版');
    assert.equal(laterConflict.conflicts[0].remote.title, '远端第二版');
    await a2.repo.sync.stageResolution(makeResolution(await engine2.previewConflict(laterConflict.operationId), 'local'));
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await a1.repo.getTask(task.id)).title, '本机后来第三版');
    pass('后续同字段修改不被旧选择吞掉或偷偷覆盖云端，再次明确选择后两端一致');

    const graphTask = await a1.service.createTask({ title: '被引用的父事项' });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    await a1.service.updateTask(graphTask.id, { title: '云端父事项改名' });
    await a2.repo.transaction(async () => {
      await a2.service.updateTask(graphTask.id, { title: '本机父事项改名' });
      await a2.service.createTask({ title: '必须与父事项一起提交的子事项', parentTaskId: graphTask.id });
    });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'conflict');
    const graphConflict = (await a2.repo.sync.conflicts())[0];
    const graphPreview = await engine2.previewConflict(graphConflict.operationId);
    const beforeRevision = (await request(tokenA, '/v1/account')).body.revision;
    const missing = { ...makeResolution(graphPreview, 'local'), choices: [] };
    assert.equal((await request(tokenA2, `${aBase}/sync/resolve`, missing, 'POST', 'device-a2')).body.code, 'INCOMPLETE_RESOLUTION');
    assert.equal((await request(tokenA, '/v1/account')).body.revision, beforeRevision);
    await a2.repo.sync.stageResolution(makeResolution(graphPreview, 'remote'));
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    const graphResult = await a1.repo.listTasks();
    assert.equal(graphResult.find((item) => item.id === graphTask.id).title, '云端父事项改名');
    assert(graphResult.some((item) => item.title === '必须与父事项一起提交的子事项' && item.parentTaskId === graphTask.id));
    pass('任务树冲突拒绝不完整选择，确认后主事项、子事项、进展作为整批原子同步');

    const deletionTask = await a1.service.createTask({ title: '删除冲突测试' });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    await a1.repo.transaction(() => a1.repo.db.run('UPDATE tasks SET is_deleted = 1 WHERE id = ?', deletionTask.id));
    await a2.service.updateTask(deletionTask.id, { title: '离线仍在编辑' });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'conflict');
    const deletionConflict = (await a2.repo.sync.conflicts())[0];
    assert(deletionConflict.conflicts[0].fields.includes('__record__'));
    await a2.repo.sync.stageResolution(makeResolution(await engine2.previewConflict(deletionConflict.operationId), 'remote'));
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    assert.equal((await a2.repo.db.get('SELECT is_deleted FROM tasks WHERE id = ?', deletionTask.id)).is_deleted, 1);
    pass('软删除与离线编辑需要明确整项取舍，选择云端后不会让事项悄悄复活');

    await waitForRateBudget();
    const removedParent = await a1.service.createTask({ title: '物理删除关联测试' });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    await a2.repo.transaction(async () => {
      await a2.service.updateTask(removedParent.id, { title: '本机保留父事项' });
      await a2.service.createTask({ title: '本机新增关联子事项', parentTaskId: removedParent.id });
    });
    await a1.repo.transaction(() => a1.repo.db.run('DELETE FROM tasks WHERE id = ?', removedParent.id));
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'conflict');
    const removedConflict = (await a2.repo.sync.conflicts())[0];
    const removedPreview = await engine2.previewConflict(removedConflict.operationId);
    const revisionBeforeInvalid = (await request(tokenA, '/v1/account')).body.revision;
    await a2.repo.sync.stageResolution(makeResolution(removedPreview, 'remote'));
    assert.equal((await engine2.syncOnce()).phase, 'conflict');
    const referenceReview = engine2.conflictReview;
    assert.equal(referenceReview.structure.code, 'MISSING_REFERENCES');
    assert.equal((await request(tokenA, '/v1/account')).body.revision, revisionBeforeInvalid);
    assert.equal(await a2.repo.sync.resolution(), null);
    assert.equal((await a2.repo.sync.conflicts()).length, 1);
    await a2.repo.sync.stageResolution({
      ...makeResolution(removedPreview, 'remote'),
      referenceChoices: referenceReview.structure.groups.map(({ table, key }) => ({ table, key, action: 'detach' }))
    });
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal(await a1.repo.getTask(removedParent.id), null);
    assert((await a1.repo.listTasks()).some((item) => item.title === '本机新增关联子事项' && item.parentTaskId === null));
    pass('保留父事项删除后继续预览失效关联，明确确认才把新子事项保留为独立事项，不自动复活父事项');

    const readPolicy = async (token = tokenA, deviceId = 'device-a1') =>
      (await request(token, `${aBase}/reminder-policy`, null, 'GET', deviceId)).body;
    const initialPolicy = await readPolicy();
    assert.equal(initialPolicy.mode, 'single');
    assert.equal(initialPolicy.deviceId, 'device-a1');
    assert.equal((await request(tokenB, `${aBase}/reminder-policy`, null, 'GET', 'device-b1')).status, 404);
    const policyRequest = {
      mode: 'all', deviceId: null, expectedVersion: initialPolicy.version, operationId: crypto.randomUUID()
    };
    const setAll = await request(tokenA, `${aBase}/reminder-policy`, policyRequest);
    assert.equal(setAll.status, 200, JSON.stringify(setAll.body));
    const replayPolicy = await request(tokenA, `${aBase}/reminder-policy`, policyRequest);
    assert.equal(replayPolicy.body.replayed, true);
    assert.equal(replayPolicy.body.policy.version, setAll.body.policy.version);
    const stalePolicy = await request(tokenA2, `${aBase}/reminder-policy`, {
      mode: 'single', deviceId: 'device-a2', expectedVersion: initialPolicy.version, operationId: crypto.randomUUID()
    }, 'POST', 'device-a2');
    assert.equal(stalePolicy.body.code, 'REMINDER_POLICY_CHANGED');
    assert.equal((await request(tokenA, `${aBase}/reminder-policy`, {
      mode: 'single', deviceId: 'device-b1', expectedVersion: setAll.body.policy.version, operationId: crypto.randomUUID()
    })).body.code, 'REMINDER_DEVICE_UNAVAILABLE');
    pass('提醒设备默认首台连接电脑，账号隔离、旧设置拒绝、跨账号设备拒绝和同请求幂等均生效');

    await waitForRateBudget();
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    const afterPolicy = await engine2.syncOnce();
    assert.equal(afterPolicy.phase, 'synced', JSON.stringify(afterPolicy));
    assert.equal((await a1.repo.sync.reminderDeliveryState()).allowed, true);
    assert.equal((await a2.repo.sync.reminderDeliveryState()).allowed, true);
    const groupTask = await a1.service.createTask({
      title: '所有设备提醒处理闭环',
      reminders: [{ kind: 'do', remindAt: new Date(Date.now() - 1000).toISOString() }]
    });
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    const shown1 = [], shown2 = [];
    const scheduler1 = new Scheduler(a1.repo, (value) => shown1.push(value));
    const scheduler2 = new Scheduler(a2.repo, (value) => shown2.push(value));
    for (const [device, scheduler] of [[a1, scheduler1], [a2, scheduler2]]) {
      const due = (await device.repo.listScheduledReminders()).find((item) => item.id === groupTask.reminders[0].id);
      assert.equal(await scheduler.fire(due), true);
      scheduler.clear();
    }
    assert.equal(shown1.length, 1);
    assert.equal(shown2.length, 1);
    await a1.service.resolveReminder(groupTask.reminders[0].id, 'complete', {});
    assert.equal((await engine1.syncOnce()).phase, 'synced');
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    await assert.rejects(a2.service.resolveReminder(groupTask.reminders[0].id, 'complete', {}), /已经处理过/);
    assert.equal((await a2.repo.getTask(groupTask.id)).status, 'done');
    assert.equal((await a2.repo.sync.pending()).length, 0);
    pass('真实云设置下所有设备各自投递，任一端完成同步后另一端不能再次处理或制造待上传动作');

    const selectFirst = await request(tokenA2, `${aBase}/reminder-policy`, {
      mode: 'single', deviceId: 'device-a1', expectedVersion: (await readPolicy()).version,
      operationId: crypto.randomUUID()
    }, 'POST', 'device-a2');
    assert.equal(selectFirst.status, 200, JSON.stringify(selectFirst.body));
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    assert.equal((await a2.repo.sync.reminderDeliveryState()).allowed, false);
    const revocation = await request(tokenA2, `${aBase}/devices/device-a1`, null, 'DELETE', 'device-a2');
    assert.equal(revocation.status, 200, JSON.stringify(revocation.body));
    assert.equal((await request(tokenA, '/v1/account')).status, 401);
    assert.equal((await request(tokenA, `${aBase}/devices`, { id: 'new-identity', name: '绕过撤销' })).status, 401);
    pass('撤销设备后旧会话立即失效，也不能换设备编号绕过');
    assert.equal((await engine1.syncOnce()).phase, 'signed_out');
    assert.equal((await a1.repo.sync.reminderDeliveryState()).allowed, false);
    const revokedPolicy = await readPolicy(tokenA2, 'device-a2');
    assert.equal(revokedPolicy.deviceId, 'device-a1');
    assert.equal(revokedPolicy.deviceAvailable, false);
    assert.equal((await engine2.syncOnce()).phase, 'synced');
    assert.equal((await a2.repo.sync.reminderDeliveryState()).allowed, false);
    pass('指定设备撤销后原设备停止提醒，其他设备显示不可用而不擅自接管或改成全设备');

    report = {
      passed: checks.length, checks, database: version, isolatedDataDir: directory,
      productionDataTouched: false,
      scope: 'Real PostgreSQL, signed JWT/JWKS, HTTP and two isolated SQLite clients; not browser login or Electron cloud UI acceptance.'
    };
  } finally {
    for (const engine of engines) await engine.stop();
    for (const repo of repositories) if (repo.db) await repo.close();
    if (app) await app.close();
    if (jwksServer) await new Promise((resolve) => jwksServer.close(resolve));
    if (pool) await pool.end();
    if (admin) await admin.end();
    if (started) await stopTestPostgres(postgres);
  }
  console.log(JSON.stringify({ ...report, cleanupCompleted: true }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  setImmediate(() => process.exit(1));
});
