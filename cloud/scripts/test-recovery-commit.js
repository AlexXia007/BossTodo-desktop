const { PROTOCOL_VERSION } = require('@bosstodo/sync-contract');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { startCloud } = require('./lib/test-cloud-runtime');

async function main() {
  const desktop = process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(__dirname, '../../MoliTodo-source');
  const Repository = require(path.join(desktop, 'src/infrastructure/persistence/bosstodo-repository'));
  const Service = require(path.join(desktop, 'src/domain/services/bosstodo-service'));
  const SyncClient = require(path.join(desktop, 'src/infrastructure/sync/sync-client'));
  const RecoveryClient = require(path.join(desktop, 'src/infrastructure/sync/recovery-client'));
  const { generateKeyPair, exportJWK, SignJWT } = await import('jose');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-recovery-commit-'));
  const output = process.env.BOSSTODO_RECOVERY_REPORT_DIR
    ? path.resolve(process.env.BOSSTODO_RECOVERY_REPORT_DIR)
    : path.join(os.tmpdir(), 'bosstodo-recovery-commit-report');
  await fs.mkdir(output, { recursive: true });
  const report = { status: 'running', checks: [], directory, productionDataTouched: false };
  const save = () => fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  const pass = (text) => { report.checks.push(text); console.log(`PASS ${text}`); };
  const devices = [];
  let identity, cloud;
  await save();
  try {
    const keys = await generateKeyPair('RS256');
    const jwk = { ...await exportJWK(keys.publicKey), kid: 'recovery-commit', alg: 'RS256', use: 'sig' };
    identity = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise((resolve) => identity.listen(0, '127.0.0.1', resolve));
    const issuer = `http://127.0.0.1:${identity.address().port}/realms/recovery-commit`;
    cloud = await startCloud({ issuer, clientId: 'recovery-commit' });
    const open = async (name, subject = 'recovery-owner') => {
      const token = await new SignJWT({ email: `${subject}@example.test`, email_verified: true, sid: `session-${name}` })
        .setProtectedHeader({ alg: 'RS256', kid: 'recovery-commit' }).setIssuer(issuer).setSubject(subject)
        .setAudience('bosstodo-cloud').setIssuedAt().setExpirationTime('15m').sign(keys.privateKey);
      const deviceId = `commit-device-${name}`;
      let restoreGeneration = 0;
      const request = async (route, body) => {
        const response = await fetch(`${cloud.origin}${route}`, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            Authorization: `Bearer ${token}`, 'X-Device-Id': deviceId,
            'X-BossTodo-Restore-Generation': String(restoreGeneration),
            'Content-Type': 'application/json'
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        const result = { status: response.status, body: await response.json() };
        if (Number.isSafeInteger(result.body?.restoreGeneration)) restoreGeneration = result.body.restoreGeneration;
        return result;
      };
      const account = (await request('/v1/account')).body;
      restoreGeneration = account.restoreGeneration || 0;
      assert.equal((await request(`/v1/spaces/${account.spaceId}/devices`, { id: deviceId, name })).status, 200);
      const repository = new Repository(path.join(directory, `${name}.db`));
      await repository.initialize();
      const session = { serverUrl: cloud.origin, issuer, accountId: account.accountId, subject, spaceId: account.spaceId, deviceId, accessToken: token };
      await repository.sync.bind({ ...session, restoreGeneration: account.restoreGeneration || 0 },
        { consent: true, uploadExisting: name === 'alpha' });
      const device = { repository, session, request, service: new Service(repository) };
      device.sync = new SyncClient({ repository, getSession: async () => session });
      device.recovery = new RecoveryClient({ repository, getSession: async () => session });
      devices.push(device); return device;
    };
    const a = await open('alpha');
    const contact = await a.service.saveContact({ name: '恢复事务联系人', relationTags: ['重要合作方'] });
    const task = await a.service.createTask({ title: '同步后云端回退的工作', ownerType: 'contact', ownerContactId: contact.id });
    assert.equal((await a.sync.syncOnce()).phase, 'synced');
    const b = await open('beta');
    assert.equal((await b.sync.syncOnce()).phase, 'synced');
    const outsider = await open('outsider', 'other-owner');
    const base = `/v1/spaces/${a.session.spaceId}`;
    const sourceProof = await a.repository.sync.historyCheckpoint();
    // Actual PostgreSQL fork, not a mocked HTTP refusal. Local proof remains old.
    await cloud.admin.query("UPDATE sync_operations SET history_hash = repeat('f', 64) WHERE space_id = $1",
      [a.session.spaceId]);
    assert.equal((await a.sync.syncOnce()).errorCode, 'SYNC_HISTORY_CHANGED');
    const snapshot = await a.recovery.download();
    const original = await a.repository.sync.records();
    const changed = original.find((row) => row.table === 'tasks' && row.value.id === task.id);
    const request = { protocolVersion: PROTOCOL_VERSION, recoveryId: crypto.randomUUID(), confirmed: true,
      sourceCheckpoint: sourceProof, expectedCheckpoint: snapshot.checkpoint, expectedRestoreGeneration: 0,
      changes: [{ ...changed, version: 0, fieldVersions: {},
        value: { ...changed.value, title: '经过老板确认的恢复结果' } }] };
    const unchanged = async () => {
      const rows = (await cloud.admin.query(`SELECT table_name, entity_key, version, value, field_versions
        FROM sync_entities WHERE space_id = $1 ORDER BY table_name, entity_key`, [a.session.spaceId])).rows;
      const account = (await a.request('/v1/account')).body;
      return { rows, revision: account.revision };
    };
    const before = await unchanged();
    const noConsent = await a.request(`${base}/recovery/commit`, { ...request, confirmed: false });
    assert.equal(noConsent.body.code, 'RECOVERY_CONFIRMATION_REQUIRED');
    assert.deepEqual(await unchanged(), before);
    pass('未明确确认不能恢复，原云端资料和版本保持不变');

    const invalid = await a.request(`${base}/recovery/commit`, { ...request,
      changes: [{ ...original.find((row) => row.table === 'contacts' && row.value.id === contact.id),
        version: 0, fieldVersions: {}, value: null }] });
    assert.equal(invalid.body.code, 'INVALID_REFERENCE');
    assert.deepEqual(await unchanged(), before);
    const badProof = await a.request(`${base}/recovery/commit`, { ...request, expectedCheckpoint: sourceProof });
    assert.equal(badProof.status, 409);
    assert.equal(badProof.body.code, 'RECOVERY_SNAPSHOT_CHANGED');
    const duplicate = await a.request(`${base}/recovery/commit`, { ...request, changes: [...request.changes, ...request.changes] });
    assert.equal(duplicate.body.code, 'DUPLICATE_RECORD');
    pass('拒绝旧历史、重复记录及断开的任务图，不提前提交部分内容');

    assert.equal((await outsider.request(`${base}/recovery/commit`, request)).status, 404);
    const accepted = await a.request(`${base}/recovery/commit`, request);
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.ok, true);
    assert.equal(accepted.body.recoveryId, request.recoveryId);
    assert.equal(accepted.body.revision, before.revision + 1);
    assert.equal(accepted.body.restoreGeneration, 1);
    assert.equal(accepted.body.records[0].value.title, '经过老板确认的恢复结果');
    assert.deepEqual(await a.repository.sync.records(), original, 'Server acceptance must not change local data by itself');
    assert.equal((await a.sync.syncOnce()).errorCode, 'RECOVERY_GENERATION_CHANGED');
    assert.equal((await b.sync.syncOnce()).errorCode, 'RECOVERY_GENERATION_CHANGED');
    pass('真实恢复事务追加新历史和审计，旧分叉设备仍受保护，不凭成功响应自动接纳新基线');

    const replay = await a.request(`${base}/recovery/commit`, request);
    assert.equal(replay.body.replayed, true);
    assert.deepEqual(replay.body.records, accepted.body.records);
    assert.deepEqual(replay.body.checkpoint, accepted.body.checkpoint);
    assert.equal((await unchanged()).revision, accepted.body.revision);
    assert.equal((await b.request(`${base}/recovery/commit`, request)).body.code, 'RECOVERY_OPERATION_REUSED');
    assert.equal((await a.request(`${base}/recovery/commit`, { ...request, changes: [] })).body.code, 'RECOVERY_OPERATION_REUSED');
    pass('回执重试使用原编号得到原结果，不能换设备或换内容重用编号');

    const c = await open('fresh');
    assert.equal((await c.sync.syncOnce()).phase, 'synced');
    assert.equal((await c.repository.getTask(task.id)).title, '经过老板确认的恢复结果');
    const another = await c.service.createTask({ title: '恢复提交后的另一台新工作' });
    assert.equal((await c.sync.syncOnce()).phase, 'synced');
    const afterConcurrent = await unchanged();
    assert.equal((await a.request(`${base}/recovery/commit`, request)).body.replayed, true);
    assert.deepEqual(await unchanged(), afterConcurrent);
    const stale = await b.request(`${base}/recovery/commit`, { ...request, recoveryId: crypto.randomUUID() });
    assert.equal(stale.body.code, 'RECOVERY_GENERATION_CHANGED');
    assert.equal((await c.repository.getTask(another.id)).title, another.title);
    pass('恢复产生普通可下载记录，后续其他设备的新工作不被旧恢复或重试覆盖');

    const head = (await c.request(`${base}/recovery/snapshot`, { offset: 0 })).body.checkpoint;
    const noOp = await c.request(`${base}/recovery/commit`, { ...request,
      recoveryId: crypto.randomUUID(), expectedCheckpoint: head,
      expectedRestoreGeneration: 1, changes: [] });
    assert.equal(noOp.status, 200, JSON.stringify(noOp.body));
    assert.equal(noOp.body.records.length, 0);
    assert.equal(noOp.body.revision, head.revision + 1);
    assert.equal(noOp.body.restoreGeneration, 2);
    assert(noOp.body.checkpoint.hash !== head.hash);
    pass('内容相同的明确恢复也留有独立提交凭据，不靠静默重置游标恢复');

    // Force a real failure at the final journal write, after entities were updated.
    await cloud.admin.query(`CREATE FUNCTION fail_recovery_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.recovery_metadata IS NOT NULL THEN RAISE EXCEPTION 'test-recovery-write'; END IF; RETURN NEW; END $$`);
    await cloud.admin.query(`CREATE TRIGGER fail_recovery_receipt BEFORE INSERT ON sync_operations
      FOR EACH ROW EXECUTE FUNCTION fail_recovery_receipt()`);
    const failureBefore = await unchanged();
    const failed = await c.request(`${base}/recovery/commit`, { ...request,
      recoveryId: crypto.randomUUID(), expectedCheckpoint: noOp.body.checkpoint,
      expectedRestoreGeneration: noOp.body.restoreGeneration });
    assert.equal(failed.status, 500);
    assert.deepEqual(await unchanged(), failureBefore);
    await cloud.admin.query('DROP TRIGGER fail_recovery_receipt ON sync_operations; DROP FUNCTION fail_recovery_receipt()');
    pass('真实 PostgreSQL 最后一步写入故障整体回滚，业务数据及空间版本都不留下半份恢复');

    await cloud.admin.query('UPDATE devices SET revoked_at = now() WHERE id = $1', [a.session.deviceId]);
    assert.equal((await a.request(`${base}/recovery/commit`, request)).status, 403);
    pass('撤销设备后连旧恢复回执也不能重放读取');
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.error = error.message; throw error;
  } finally {
    for (const device of devices) { await device.recovery.stop(); await device.sync.stop(); await device.repository.close(); }
    await cloud?.close();
    if (identity) await new Promise((resolve) => identity.close(resolve));
    report.passed = report.checks.length; report.cleanupCompleted = true;
    await save(); console.log(JSON.stringify(report, null, 2));
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; setImmediate(() => process.exit(1)); });
