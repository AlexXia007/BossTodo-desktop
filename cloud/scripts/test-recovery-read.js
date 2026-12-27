const { PROTOCOL_VERSION } = require('@bosstodo/sync-contract');
const assert = require('node:assert/strict');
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
  const RecoveryClient = require(path.join(desktop, 'src/infrastructure/sync/recovery-client'));
  const { generateKeyPair, exportJWK, SignJWT } = await import('jose');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-recovery-read-'));
  const output = process.env.BOSSTODO_RECOVERY_REPORT_DIR
    ? path.resolve(process.env.BOSSTODO_RECOVERY_REPORT_DIR)
    : path.join(os.tmpdir(), 'bosstodo-recovery-read-report');
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ status: 'running', directory }), 'utf8');
  const devices = [], checks = [];
  const pass = (label) => { checks.push(label); console.log(`PASS ${label}`); };
  let identity, cloud;
  try {
    const keys = await generateKeyPair('RS256');
    const jwk = { ...await exportJWK(keys.publicKey), kid: 'recovery-test', alg: 'RS256', use: 'sig' };
    identity = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise((resolve) => identity.listen(0, '127.0.0.1', resolve));
    const issuer = `http://127.0.0.1:${identity.address().port}/realms/recovery-test`;
    cloud = await startCloud({ issuer, clientId: 'recovery-test' });
    const open = async (name, subject = 'recovery-user') => {
      const token = await new SignJWT({ email: `${subject}@example.test`, email_verified: true, sid: `session-${name}` })
        .setProtectedHeader({ alg: 'RS256', kid: 'recovery-test' }).setIssuer(issuer).setSubject(subject)
        .setAudience('bosstodo-cloud').setIssuedAt().setExpirationTime('15m').sign(keys.privateKey);
      const deviceId = `recovery-device-${name}`;
      const request = async (route, body, extra = {}) => {
        const response = await fetch(`${cloud.origin}${route}`, {
          method: body ? 'POST' : 'GET',
          headers: { Authorization: `Bearer ${token}`, 'X-Device-Id': deviceId, 'Content-Type': 'application/json', ...extra },
          ...(body ? { body: JSON.stringify(body) } : {})
        });
        return { status: response.status, body: await response.json() };
      };
      const account = (await request('/v1/account')).body;
      assert.equal((await request(`/v1/spaces/${account.spaceId}/devices`, { id: deviceId, name })).status, 200);
      const repository = new Repository(path.join(directory, `${name}.db`));
      await repository.initialize();
      const session = { serverUrl: cloud.origin, issuer, accountId: account.accountId, subject, spaceId: account.spaceId, deviceId, accessToken: token };
      await repository.sync.bind(session, { consent: true, uploadExisting: true });
      const device = { repository, session, request, service: new Service(repository) };
      device.sync = new SyncClient({ repository, getSession: async () => session });
      device.recovery = new RecoveryClient({ repository, getSession: async () => session });
      devices.push(device);
      return device;
    };
    const a = await open('alpha');
    const deletedContact = await a.service.saveContact({ name: '应保留删除记录的联系人' });
    for (let index = 0; index < 58; index++) await a.service.createTask({ title: `隔离恢复事项 ${index}` });
    assert.equal((await a.sync.syncOnce()).phase, 'synced');
    await a.service.deleteContact(deletedContact.id);
    assert.equal((await a.sync.syncOnce()).phase, 'synced');
    const base = `/v1/spaces/${a.session.spaceId}`;
    const initial = await a.request(`${base}/recovery/snapshot`, { offset: 0 });
    assert.equal(initial.status, 200);
    assert.equal(initial.body.records.length, 100);
    assert(initial.body.totalCount > 100 && initial.body.hasMore);
    const revision = (await a.request('/v1/account')).body.revision;
    const local = await a.repository.sync.records();
    const binding = await a.repository.sync.binding();
    const queued = await a.repository.sync.pending();
    const proof = initial.body.checkpoint;
    const next = await a.request(`${base}/recovery/snapshot`, { offset: initial.body.nextOffset, checkpoint: proof });
    assert.equal(next.status, 200);
    assert.equal(next.body.hasMore, false);
    assert.equal(next.body.nextOffset, initial.body.totalCount);
    pass('真实签名 HTTP 与 PostgreSQL 分页读取完整资料，固定同一历史身份');

    const downloaded = await a.recovery.download();
    assert.equal(downloaded.status, 'ready');
    assert.equal(downloaded.totalCount, initial.body.totalCount);
    assert.equal((await a.recovery.download()).id, downloaded.id, 'Completed preview must not be recopied on every read');
    const collected = await a.repository.sync.recovery.cloudRecords(downloaded.id);
    assert.equal(collected.length, initial.body.totalCount);
    assert(collected.some((record) => record.table === 'contacts' && record.key === JSON.stringify([deletedContact.id])
      && record.value === null), 'Recovery must retain tombstones, not mistake deletion for never existing');
    assert.deepEqual(await a.repository.sync.records(), local);
    assert.deepEqual(await a.repository.sync.binding(), binding);
    assert.deepEqual(await a.repository.sync.pending(), queued);
    assert.equal((await a.request('/v1/account')).body.revision, revision);
    pass('真实客户端只写恢复暂存，下载不会改事项、证明、游标、队列或云端修订');

    await a.service.createTask({ title: '仅在本机保存，恢复读取不得上传' });
    const saved = await a.repository.sync.recovery.capture('SYNC_HISTORY_CHANGED');
    const originalSnapshot = await a.repository.sync.recovery.read(saved.id);
    const engineFetch = a.recovery.fetch;
    let dropped = false;
    a.recovery.fetch = async (url, options) => {
      const response = await engineFetch(url, options);
      if (JSON.parse(options.body).offset > 0 && !dropped) {
        dropped = true;
        throw new Error('isolated interrupted page');
      }
      return response;
    };
    await assert.rejects(a.recovery.download({ restart: true }), /isolated interrupted page/);
    const interrupted = await a.repository.sync.recovery.cloudState();
    assert.equal(interrupted.status, 'downloading');
    assert.equal(interrupted.offset, 100);
    await assert.rejects(a.repository.sync.recovery.cloudRecords(interrupted.id), { code: 'RECOVERY_DOWNLOAD_INCOMPLETE' });
    await a.repository.close();
    await a.repository.initialize();
    a.recovery.fetch = engineFetch;
    const resumed = await a.recovery.download();
    assert.equal(resumed.id, interrupted.id);
    assert.equal(resumed.status, 'ready');
    assert((await a.repository.sync.pending()).length > 0);
    assert.deepEqual((await a.repository.sync.recovery.read(saved.id)).outbox, originalSnapshot.outbox);
    assert.equal((await a.repository.sync.pending()).length, 1);
    pass('网络中断不展示半份快照，重启从原页继续，已保护本机资料和离线修改不丢失');

    const beforeReview = {
      records: await a.repository.sync.records(), binding: await a.repository.sync.binding(),
      queue: await a.repository.db.all('SELECT * FROM sync_outbox ORDER BY sequence')
    };
    const review = await a.recovery.prepareReview();
    const reviewItems = [];
    let reviewOffset = 0;
    do {
      const page = await a.repository.sync.recovery.reviews.page(review.id, { offset: reviewOffset, limit: 50 });
      assert.equal(page.staleLocal, false);
      reviewItems.push(...page.items);
      reviewOffset = page.nextOffset;
      if (!page.hasMore) break;
    } while (true);
    assert(reviewItems.some((item) => item.classification === 'pending_local'
      && item.local.value?.title === '仅在本机保存，恢复读取不得上传'));
    assert(reviewItems.some((item) => item.table === 'contacts' && item.key === JSON.stringify([deletedContact.id])
      && item.local.state === 'deleted' && item.cloud.state === 'deleted' && item.classification === 'matching'));
    assert.deepEqual(await a.repository.sync.records(), beforeReview.records);
    assert.deepEqual(await a.repository.sync.binding(), beforeReview.binding);
    assert.deepEqual(await a.repository.db.all('SELECT * FROM sync_outbox ORDER BY sequence'), beforeReview.queue);
    assert.equal((await a.request('/v1/account')).body.revision, revision);
    pass('真实云快照生成持久化差异分页：保留未上传工作，双方已删除不误报恢复冲突，无业务写入');
    await a.recovery.verifyCheckpoint(review.cloudCheckpoint);

    await a.service.createTask({ title: '改变服务器供并发测试' });
    assert.equal((await a.sync.syncOnce()).phase, 'synced');
    const stale = await a.request(`${base}/recovery/snapshot`, { offset: 100, checkpoint: proof });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'RECOVERY_SNAPSHOT_CHANGED');
    await assert.rejects(a.recovery.verifyCheckpoint(review.cloudCheckpoint), { code: 'RECOVERY_SNAPSHOT_CHANGED' });
    const currentPage = (await a.request(`${base}/recovery/snapshot`, { offset: 0 })).body;
    await cloud.admin.query("UPDATE sync_operations SET history_hash = repeat('e', 64) WHERE revision = $1",
      [currentPage.checkpoint.revision]);
    const fork = await a.request(`${base}/recovery/snapshot`, { offset: 100, checkpoint: currentPage.checkpoint });
    assert.equal(fork.status, 409);
    assert.equal(fork.body.code, 'RECOVERY_SNAPSHOT_CHANGED');
    const recoveryAfterFork = await a.recovery.download({ restart: true });
    assert.equal(recoveryAfterFork.status, 'ready');
    assert.equal(recoveryAfterFork.checkpoint.hash, 'e'.repeat(64));
    assert.notEqual((await a.repository.sync.historyCheckpoint()).hash, 'e'.repeat(64));
    pass('云端新增和同版异史都拒绝续页，明确重读可取得新快照但不会采纳为本机同步证明');

    const outsider = await open('outsider', 'other-account');
    assert.equal((await outsider.request(`${base}/recovery/snapshot`, { offset: 0 })).status, 404);
    assert.equal((await a.request(`${base}/recovery/snapshot`, { offset: -1 })).status, 400);
    assert.equal((await a.request(`${base}/recovery/snapshot`, { offset: 1 })).status, 400);
    assert.equal((await a.request(`${base}/recovery/snapshot`, { offset: 100001, checkpoint: proof })).status, 400);
    assert.equal((await a.request(`${base}/recovery/snapshot`, { offset: 0 }, { 'X-Device-Id': 'unknown-device' })).status, 403);
    pass('跨账号、未知设备、负游标、无证明续页和越界游标不能读取');

    // Inject malformed pages at the SQLite boundary, not into the business database.
    const store = a.repository.sync.recovery.downloads;
    const fresh = await store.begin();
    const valid = (await a.request(`${base}/recovery/snapshot`, { offset: 0 })).body;
    const beforeLocal = await a.repository.sync.records();
    const beforeQueue = await a.repository.sync.pending();
    const beforeBinding = await a.repository.sync.binding();
    const duplicate = { ...valid, records: [valid.records[0], valid.records[0]], nextOffset: 2 };
    await assert.rejects(store.append(fresh.id, duplicate), { code: 'INVALID_RECOVERY_PAGE' });
    assert.equal((await store.state(fresh.id)).offset, 0);
    assert.equal((await a.repository.db.get('SELECT count(*) AS count FROM sync_recovery_remote_records WHERE download_id = ?', fresh.id)).count, 0);
    await assert.rejects(store.append(fresh.id, { ...valid, nextOffset: valid.nextOffset + 1 }), { code: 'INVALID_RECOVERY_PAGE' });
    await assert.rejects(store.append(fresh.id, { ...valid, checkpoint: { revision: 0, hash: '0'.repeat(64) } }), { code: 'INVALID_RECOVERY_PAGE' });
    await store.append(fresh.id, valid);
    const nextValid = (await a.request(`${base}/recovery/snapshot`, { offset: valid.nextOffset, checkpoint: valid.checkpoint })).body;
    await assert.rejects(store.append(fresh.id, { ...nextValid, checkpoint: { ...valid.checkpoint, hash: 'd'.repeat(64) } }),
      { code: 'RECOVERY_SNAPSHOT_CHANGED' });
    assert.equal((await store.state(fresh.id)).offset, 100);
    assert.deepEqual(await a.repository.sync.records(), beforeLocal);
    assert.deepEqual(await a.repository.sync.pending(), beforeQueue);
    assert.deepEqual(await a.repository.sync.binding(), beforeBinding);
    pass('重复记录、跳页、超前记录和混合历史整页回滚，不污染本机业务或确认基线');

    // Even a structurally invalid cloud result cannot become a ready preview.
    const corrupt = await store.begin();
    const full = await store.records(recoveryAfterFork.id);
    const shortened = full.filter((record) => record.table === 'tasks').slice(0, 1);
    await assert.rejects(store.append(corrupt.id, {
      protocolVersion: PROTOCOL_VERSION, checkpoint: valid.checkpoint, offset: 0, nextOffset: 1,
      totalCount: 1, hasMore: false, records: shortened
    }), { code: 'INVALID_REFERENCE' });
    assert.equal((await store.state(corrupt.id)).offset, 0);
    await a.repository.db.run("UPDATE sync_binding SET subject = 'wrong-account' WHERE id = 1");
    await assert.rejects(store.records(downloaded.id), { code: 'RECOVERY_SCOPE_MISMATCH' });
    await a.repository.db.run('UPDATE sync_binding SET subject = ? WHERE id = 1', a.session.subject);

    const failing = await store.begin();
    await a.repository.db.exec(`CREATE TRIGGER fail_remote_recovery BEFORE INSERT ON sync_recovery_remote_records
      BEGIN SELECT RAISE(ABORT, 'isolated-recovery-disk-failure'); END`);
    await assert.rejects(store.append(failing.id, valid), /isolated-recovery-disk-failure/);
    assert.equal((await store.state(failing.id)).offset, 0);
    await a.repository.db.exec('DROP TRIGGER fail_remote_recovery');
    const originalCapture = a.repository.sync.recovery.capture.bind(a.repository.sync.recovery);
    let protectedFetches = 0;
    a.recovery.fetch = async (...args) => { protectedFetches++; return engineFetch(...args); };
    a.repository.sync.recovery.capture = async () => { throw new Error('isolated local protection failure'); };
    await assert.rejects(a.recovery.download({ restart: true }), /isolated local protection failure/);
    assert.equal(protectedFetches, 0);
    a.repository.sync.recovery.capture = originalCapture;
    let entered;
    const reachedRequest = new Promise((resolve) => { entered = resolve; });
    a.recovery.fetch = async (_url, options) => {
      entered();
      return new Promise((_resolve, reject) => options.signal.addEventListener('abort',
        () => reject(new Error('isolated cancelled request')), { once: true }));
    };
    const cancelled = a.recovery.download({ restart: true });
    const cancelledAssertion = assert.rejects(cancelled, /isolated cancelled request/);
    await reachedRequest;
    await a.recovery.stop();
    await cancelledAssertion;
    assert.equal((await store.state()).offset, 0);
    assert.deepEqual(await a.repository.sync.records(), beforeLocal);
    assert.deepEqual(await a.repository.sync.binding(), beforeBinding);
    a.recovery.fetch = engineFetch;
    pass('删除墓碑完整保留，真实暂存写入失败回滚，本机保护失败不发请求，取消下载不应用任何资料');

    a.recovery.fetch = async () => new Response('not-json', { status: 200 });
    await assert.rejects(a.recovery.download({ restart: true }), { code: 'INVALID_RECOVERY_PAGE' });
    a.recovery.fetch = async () => new Response('x'.repeat(4 * 1024 * 1024 + 65537), { status: 200 });
    await assert.rejects(a.recovery.download({ restart: true }), { code: 'RECOVERY_SNAPSHOT_TOO_LARGE' });
    assert.equal((await store.state()).offset, 0);
    a.recovery.fetch = engineFetch;
    await cloud.admin.query(`INSERT INTO sync_entities
      (account_id, space_id, table_name, entity_key, version, value)
      SELECT account_id, id, 'contact_relation_tags', '["capacity-' || n || '"]', 1, NULL
      FROM spaces CROSS JOIN generate_series(1, 100001) AS n WHERE id = $1`, [a.session.spaceId]);
    const oversized = await a.request(`${base}/recovery/snapshot`, { offset: 0 });
    assert.equal(oversized.status, 400);
    assert.equal(oversized.body.code, 'RECOVERY_SNAPSHOT_TOO_LARGE');
    await cloud.admin.query(`DELETE FROM sync_entities WHERE space_id = $1
      AND table_name = 'contact_relation_tags' AND entity_key LIKE '["capacity-%'`, [a.session.spaceId]);
    pass('异常 JSON 和超大响应在客户端拒绝，真实十万条以上 PostgreSQL 快照受容量限制');

    await cloud.admin.query('UPDATE devices SET revoked_at = now() WHERE id = $1', [a.session.deviceId]);
    assert.equal((await a.request(`${base}/recovery/snapshot`, { offset: 0 })).status, 403);
    pass('缺失关联的整图不能进入就绪状态，切换账号不能读旧暂存，设备撤销立即拒绝恢复读取');
  } catch (error) {
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({
      status: 'failed', passed: checks.length, checks, directory, productionDataTouched: false
    }, null, 2), 'utf8');
    throw error;
  } finally {
    for (const device of devices) {
      await device.sync.stop();
      await device.repository.close();
    }
    await cloud?.close();
    if (identity) await new Promise((resolve) => identity.close(resolve));
  }
  const report = { status: 'passed', passed: checks.length, checks, directory, productionDataTouched: false,
    cleanupCompleted: true, realPostgres: true,
    notCovered: ['user confirmation and reconciliation commit', 'production identity recovery', 'full recovery UI'] };
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
}
main().catch((error) => { console.error(error); process.exitCode = 1; setImmediate(() => process.exit(1)); });
