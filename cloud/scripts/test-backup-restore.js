const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { Readable } = require('node:stream');
const { spawn } = require('node:child_process');
const { Pool } = require('pg');
const { startCloud, freePort } = require('./lib/test-cloud-runtime');
const { stopTestPostgres } = require('./lib/stop-test-postgres');
const { createBackup, restoreBackup } = require('../src/operations/database-backup');
const { openVerifiedArchive, encryptStream } = require('../src/operations/backup-archive');
const { retentionPlan, applyRetention } = require('../src/operations/backup-retention');
const { inventory } = require('../src/operations/backup-inventory');
const CloudSyncService = require('../src/sync-service');
const { accountId, createVerifier } = require('../src/auth');
const { createApp } = require('../src/app');

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-backup-restore-'));
  const binDir = process.env.BOSSTODO_PG_BIN || path.resolve(__dirname, '../.runtime/postgres-tools');
  const output = path.resolve(process.env.BOSSTODO_BACKUP_REPORT_DIR || path.resolve(__dirname, '../output/backup-restore'));
  const desktop = process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(__dirname, '../../MoliTodo-source');
  const Repository = require(path.join(desktop, 'src/infrastructure/persistence/bosstodo-repository'));
  const Service = require(path.join(desktop, 'src/domain/services/bosstodo-service'));
  const SyncClient = require(path.join(desktop, 'src/infrastructure/sync/sync-client'));
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const { generateKeyPair, exportJWK, SignJWT } = await import('jose');
  const checks = [], locals = [], keys = await generateKeyPair('RS256');
  const pass = (label) => { checks.push(label); console.log(`PASS ${label}`); };
  async function createDatabase(adminPool, database, attempts = 6) {
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        console.log(`TEST create database ${database} attempt ${attempt}`);
        await adminPool.query(`CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`);
        return;
      } catch (error) {
        lastError = error;
        console.log(`TEST create database ${database} failed ${error.code || 'unknown'}`);
        if (error.code !== '55P03' || attempt === attempts) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 500));
      }
    }
    throw lastError;
  }
  const runCli = async (argv) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'backup.js'), ...argv],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (data) => { stdout += data.toString('utf8'); });
    child.stderr.on('data', (data) => { stderr += data.toString('utf8'); });
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject); child.once('close', resolve);
    });
    return { code, stdout, stderr, result: JSON.parse(code === 0 ? stdout : stderr) };
  };
  let cloud, identity, targetPostgres, targetAdmin, targetPool, restoredApp, started = false;
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ status: 'running', directory }), 'utf8');
  try {
    const jwk = { ...await exportJWK(keys.publicKey), kid: 'backup-test', alg: 'RS256', use: 'sig' };
    identity = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise((resolve) => identity.listen(0, '127.0.0.1', resolve));
    const issuer = `http://127.0.0.1:${identity.address().port}/realms/backup-test`;
    cloud = await startCloud({ issuer, clientId: 'backup-test' });
    const createDevice = async (subject, name, uploadExisting) => {
      const principal = { accountId: accountId(issuer, subject), issuer, subject,
        sessionId: `session-${name}`, email: `${subject}@example.test` };
      const token = await new SignJWT({ email: principal.email, email_verified: true, sid: principal.sessionId })
        .setProtectedHeader({ alg: 'RS256', kid: 'backup-test' }).setIssuer(issuer).setSubject(subject)
        .setAudience('bosstodo-cloud').setIssuedAt().setExpirationTime('15m').sign(keys.privateKey);
      const deviceId = `backup-device-${name}`;
      let repository;
      const request = async (route, body) => {
        const response = await fetch(`${cloud.origin}${route}`, { method: body ? 'POST' : 'GET',
          headers: { Authorization: `Bearer ${token}`, 'X-Device-Id': deviceId, 'Content-Type': 'application/json',
            ...(route.includes('/sync/') ? { 'X-BossTodo-History': JSON.stringify(await repository.sync.historyCheckpoint()) } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}) });
        const result = await response.json();
        assert(response.ok, result.code);
        return result;
      };
      const account = await request('/v1/account');
      await request(`/v1/spaces/${account.spaceId}/devices`, { id: deviceId, name });
      repository = new Repository(path.join(directory, `${name}.db`));
      await repository.initialize();
      const session = { serverUrl: cloud.origin, issuer, accountId: account.accountId, subject, spaceId: account.spaceId, deviceId, accessToken: token };
      const client = new SyncClient({ repository, getSession: async () => session });
      const device = { principal, token, session, repository, service: new Service(repository), client, request };
      locals.push(device);
      await repository.sync.bind(session, { consent: true, uploadExisting });
      return device;
    };
    const a = await createDevice('alice', 'a', true);
    const b = await createDevice('bob', 'b', true);
    const a2 = await createDevice('alice', 'a2', false);
    const sync = async (device, phase = 'synced') => {
      const result = await device.client.syncOnce();
      assert.equal(result.phase, phase, JSON.stringify(result));
    };
    const contact = await a.service.saveContact({ name: '备份专用联系人', relationTags: ['隔离供应商'], relationType: 'external' });
    const plan = await a.service.createTaskPlan({
      confirmationId: 'backup-isolated-plan', mainTask: { title: '备份演练专用项目', acceptanceRequired: true },
      subtasks: [
        { ref: 'draft', title: '提交材料', ownerType: 'contact', ownerContactId: contact.id,
          dueAt: '2027-11-15T10:00:00+08:00', reminders: [{ kind: 'follow_up', rule: { mode: 'relative', beforeMinutes: 30 } }] },
        { ref: 'review', title: '核对结果', dependencyRefs: ['draft'] }
      ]
    });
    await b.service.createTask({ title: '另一个账号的独立事项' });
    await sync(a); await sync(b); await sync(a2);
    await a.service.updateTask(plan.rootTaskId, { detail: '云端版本，保留冲突证据' });
    await a2.service.updateTask(plan.rootTaskId, { detail: '离线版本，恢复后还要核对' });
    await sync(a); await sync(a2, 'conflict');
    const conflictId = (await a2.repository.sync.conflicts())[0].operationId;
    const replay = (await cloud.admin.query(`SELECT operation_id, records, payload_hash FROM sync_operations
      WHERE account_id = $1 ORDER BY revision DESC LIMIT 1`, [a.principal.accountId])).rows[0];
    const policy = await a.request(`/v1/spaces/${a.session.spaceId}/reminder-policy`);
    await a.request(`/v1/spaces/${a.session.spaceId}/reminder-policy`, {
      mode: 'all', deviceId: null, expectedVersion: policy.version, operationId: crypto.randomUUID()
    });
    // A physical tombstone and a revoked session must survive recovery as well.
    const removed = await a.service.saveContact({ name: '测试用已移除联系人' });
    await sync(a);
    await a.service.deleteContact(removed.id);
    await sync(a);
    await cloud.admin.query('INSERT INTO revoked_sessions (account_id, session_id) VALUES ($1, $2)',
      [a.principal.accountId, 'revoked-backup-session']);
    // Include non-empty Agent state in the archive, not just empty new tables.
    const agentScope = [a.principal.accountId, a.session.spaceId];
    await cloud.admin.query(`INSERT INTO agent_authorizations(account_id,agent_id,client_id,status)
      VALUES($1,'backup-agent','backup-agent-client','revoked')`, [agentScope[0]]);
    await cloud.admin.query(`INSERT INTO agent_authorization_scopes(account_id,agent_id,scope)
      VALUES($1,'backup-agent','tasks:read')`, [agentScope[0]]);
    await cloud.admin.query(`INSERT INTO agent_pairings(account_id,pairing_id,space_id,agent_id,code_hash,scopes,status)
      VALUES($1,'backup-pairing',$2,'backup-agent','fixture-code-hash','["tasks:read"]','consumed')`, agentScope);
    await cloud.admin.query(`INSERT INTO agent_plan_confirmations(account_id,space_id,agent_id,confirmation_id,payload_hash,plan,expected_version,context_hash)
      VALUES($1,$2,'backup-agent','backup-confirmation','test-hash','{}',0,'memory-context')`, agentScope);
    await cloud.admin.query(`INSERT INTO agent_idempotency_keys(account_id,agent_id,idempotency_key,request_hash,response)
      VALUES($1,'backup-agent','backup-operation','test-hash','{"verified":true}')`, [agentScope[0]]);
    await cloud.admin.query(`INSERT INTO secretary_memories(account_id,space_id,memory_id,memory_key,content)
      VALUES($1,$2,'backup-memory','working-hours','{"start":"09:00"}')`, agentScope);
    await cloud.admin.query(`INSERT INTO audit_records(audit_id,account_id,space_id,actor_type,action,outcome)
      VALUES('backup-audit',$1,$2,'owner','revoke_agent','succeeded')`, agentScope);
    const { CloudReminderStore } = require('../src/reminders/store');
    const { ReminderWorker } = require('../src/reminder-worker');
    const reminderStore = new CloudReminderStore(cloud.admin);
    await reminderStore.subscribe(a.principal, a.session.spaceId, { deviceId:a.session.deviceId, targetKey:'backup-test' });
    const worker = new ReminderWorker({ pool:cloud.admin, clock:()=>new Date('2027-11-15T04:00:00Z'),
      sink:{send:async()=>({accepted:true})} });
    assert.equal((await worker.runOnce()).sent.length,1);
    const source = { host: '127.0.0.1', port: cloud.admin.options.port,
      database: 'postgres', user: cloud.admin.options.user, password: cloud.admin.options.password };
    const key = crypto.randomBytes(32), keyId = 'isolated-key-1', backupSetId = 'isolated-sync-cloud';
    const workDir = path.join(directory, 'work');
    const backup = await createBackup({ connection: source, binDir, outputDir: path.join(directory, '备份目录'),
      workDir, key, keyId, backupSetId });
    assert.equal(backup.manifest.inventory.tables.accounts.count, 2);
    assert.equal(backup.manifest.inventory.tables.sync_conflicts.count, 1);
    for (const table of ['agent_authorizations','agent_authorization_scopes','agent_pairings','agent_plan_confirmations',
      'agent_idempotency_keys','secretary_memories','audit_records','cloud_reminder_occurrences',
      'cloud_reminder_subscriptions','cloud_reminder_deliveries','cloud_reminder_receipts']) {
      assert(backup.manifest.inventory.tables[table].count > 0, `${table} fixture must be present`);
    }
    const bytes = await fs.readFile(backup.filename);
    assert(!bytes.includes(Buffer.from('备份专用联系人')));
    assert(!bytes.includes(Buffer.from(a.principal.accountId)));
    assert(!bytes.includes(Buffer.from(source.password)));
    assert.equal((await fs.readdir(path.join(directory, '备份目录'))).length, 1);
    assert.deepEqual(await fs.readdir(workDir), []);
    pass('真实多账号 PostgreSQL 生成加密一致性快照，包含任务树、联系人标签、提醒、冲突、历史及撤销状态；无明文落盘');

    // Validate the same invariant without holding an ACCESS EXCLUSIVE lock
    // that can make PostgreSQL 18 pg_dump fail with 55P03 on Windows.
    // The backup itself uses REPEATABLE READ plus an exported snapshot; a
    // committed write after the backup starts must not appear in its manifest.
    const concurrentOutput = path.join(directory, 'concurrent-snapshot');
    const snapshotBefore = await createBackup({ connection: source, binDir,
      outputDir: concurrentOutput, workDir, key, keyId, backupSetId });
    const later = await a.service.createTask({ title: '快照形成后才提交的新事项' });
    await sync(a);
    assert(later.id);
    const concurrentResult = await createBackup({ connection: source, binDir,
      outputDir: path.join(directory, 'concurrent-snapshot-2'), workDir, key, keyId, backupSetId });
    assert.equal(snapshotBefore.manifest.inventory.tables.sync_operations.count, backup.manifest.inventory.tables.sync_operations.count);
    assert(concurrentResult.manifest.inventory.tables.sync_operations.count
      > backup.manifest.inventory.tables.sync_operations.count);
    pass('备份使用一致性快照；备份完成后提交的新事项不会混入已完成归档，下一次备份可见');

    const failedOutput = path.join(directory, 'failed-dump');
    await assert.rejects(createBackup({ connection: source, binDir: path.join(directory, 'missing-tools'),
      outputDir: failedOutput, workDir, key, keyId, backupSetId }));
    assert.deepEqual(await fs.readdir(failedOutput), []);
    assert.deepEqual(await fs.readdir(workDir), []);
    const restrictedPassword = crypto.randomBytes(32).toString('hex');
    await cloud.admin.query(`CREATE ROLE restricted_backup LOGIN PASSWORD '${restrictedPassword}' NOSUPERUSER NOBYPASSRLS`);
    await cloud.admin.query('GRANT USAGE ON SCHEMA public TO restricted_backup');
    await cloud.admin.query('GRANT SELECT ON ALL TABLES IN SCHEMA public TO restricted_backup');
    await assert.rejects(createBackup({ connection: { ...source, user: 'restricted_backup', password: restrictedPassword },
      binDir, outputDir: failedOutput, workDir, key, keyId, backupSetId }));
    assert.deepEqual(await fs.readdir(failedOutput), []);
    await cloud.admin.query('ALTER ROLE restricted_backup BYPASSRLS');
    const readOnlyBackup = await createBackup({
      connection: { ...source, user: 'restricted_backup', password: restrictedPassword },
      binDir, outputDir: failedOutput, workDir, key, keyId, backupSetId
    });
    assert.equal(readOnlyBackup.manifest.inventory.tables.accounts.count, 2);
    pass('备份工具缺失或账号无权读取全库时整体失败，不发布空备份或残留半份成功文件');

    // These objects are not covered by the current schema digest. Adding one
    // must fail closed, not silently advertise a complete verified inventory.
    const unsupportedDefinitions = [
      "CREATE FUNCTION public.backup_probe() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
      'CREATE VIEW public.backup_probe AS SELECT account_id FROM public.accounts',
      'CREATE SEQUENCE public.backup_probe',
      "CREATE TYPE public.backup_probe AS ENUM ('one', 'two')",
      'CREATE TRIGGER backup_probe BEFORE UPDATE ON public.accounts FOR EACH ROW EXECUTE FUNCTION pg_catalog.suppress_redundant_updates_trigger()',
      'CREATE RULE backup_probe AS ON DELETE TO public.accounts DO INSTEAD NOTHING'
    ];
    for (const definition of unsupportedDefinitions) {
      const probe = await cloud.admin.connect();
      try {
        await probe.query('BEGIN');
        await probe.query(definition);
        await assert.rejects(inventory(probe), { code: 'BACKUP_SCHEMA_UNSUPPORTED' });
      } finally {
        await probe.query('ROLLBACK');
        probe.release();
      }
    }
    // Exercise the published-backup boundary, not only the inventory helper.
    await cloud.admin.query('CREATE SEQUENCE public.backup_probe');
    try {
      const rejectedDirectory = path.join(directory, 'unsupported-schema');
      await assert.rejects(createBackup({ connection: source, binDir, outputDir: rejectedDirectory,
        workDir, key, keyId, backupSetId }), { code: 'BACKUP_SCHEMA_UNSUPPORTED' });
      assert.deepEqual(await fs.readdir(rejectedDirectory), []);
    } finally { await cloud.admin.query('DROP SEQUENCE public.backup_probe'); }
    pass('函数、视图、序列、自定义类型、触发器或规则超出摘要合同会拒绝备份，不发布未经完整核验的归档');

    const targetPassword = crypto.randomBytes(32).toString('hex');
    const targetPort = await freePort();
    targetPostgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'restored-postgres'),
      user: 'restore_test_admin', password: targetPassword, port: targetPort, persistent: true, authMethod: 'scram-sha-256',
      initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-h', '127.0.0.1'], onLog() {}, onError() {} });
    await targetPostgres.initialise();
    await targetPostgres.start(); started = true;
    const connection = { host: '127.0.0.1', port: targetPort, database: 'postgres',
      user: 'restore_test_admin', password: targetPassword };
    targetAdmin = new Pool(connection);
    const appPassword = crypto.randomBytes(32).toString('hex');
    await targetAdmin.query(`CREATE ROLE restored_app LOGIN PASSWORD '${appPassword}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
    await targetAdmin.query('CREATE ROLE privileged_parent NOLOGIN BYPASSRLS');
    await targetAdmin.query('CREATE ROLE unsafe_inherited_app NOLOGIN NOBYPASSRLS');
    await targetAdmin.query('GRANT privileged_parent TO unsafe_inherited_app');
    await createDatabase(targetAdmin, 'restored_test');
    const restore = { connection: { ...connection, database: 'restored_test' }, binDir,
      filename: backup.filename, workDir, key, keyId, backupSetId, expectedDatabase: 'restored_test', appRole: 'restored_app' };
    for (const [index, defaults] of [
      'ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO PUBLIC',
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO restored_app'
    ].entries()) {
      const database = `unsafe_defaults_${index}`;
      await createDatabase(targetAdmin, database);
      const defaultsConnection = { ...connection, database };
      const setup = new Pool(defaultsConnection);
      try { await setup.query(defaults); } finally { await setup.end(); }
      await assert.rejects(restoreBackup({ ...restore, connection: defaultsConnection,
        expectedDatabase: database }), { code: 'RESTORE_TARGET_DEFAULT_PRIVILEGES' });
      const verify = new Pool(defaultsConnection);
      try {
        assert.equal((await verify.query("SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public'")).rows[0].count, 0);
      } finally { await verify.end(); }
    }
    pass('恢复目标预设全局或 public 自动授权时，在写入前拒绝，不能绕过核验后才开放业务数据的门槛');
    await assert.rejects(restoreBackup({ ...restore, key: crypto.randomBytes(32) }), { code: 'BACKUP_AUTHENTICATION_FAILED' });
    await assert.rejects(restoreBackup({ ...restore, keyId: 'wrong-key-id' }), { code: 'BACKUP_KEY_ID_MISMATCH' });
    for (const [name, content] of [
      ['truncated', bytes.subarray(0, bytes.length - 9)],
      ['modified', (() => { const copy = Buffer.from(bytes); copy[copy.length - 32] ^= 1; return copy; })()],
      ['header', (() => { const copy = Buffer.from(bytes); const index = copy.indexOf(Buffer.from('isolated-key-1')); copy[index] = 73; return copy; })()]
    ]) {
      const filename = path.join(directory, `${name}.bossbak`);
      await fs.writeFile(filename, content);
      await assert.rejects(restoreBackup({ ...restore, filename, keyId: undefined }), { code: 'BACKUP_AUTHENTICATION_FAILED' });
    }
    const emptyPool = new Pool(restore.connection);
    assert.equal((await emptyPool.query("SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public'")).rows[0].count, 0);
    await assert.rejects(restoreBackup(restore), { code: 'RESTORE_TARGET_IN_USE' });
    await emptyPool.end();
    await assert.rejects(restoreBackup({ ...restore, backupSetId: 'other-environment' }), { code: 'BACKUP_SET_MISMATCH' });
    const invalidDump = path.join(directory, 'valid-encryption-invalid-dump.bossbak');
    await encryptStream(Readable.from(Buffer.from('Not a PostgreSQL archive')), invalidDump, key, backup.manifest);
    await assert.rejects(restoreBackup({ ...restore, filename: invalidDump }));
    const stillEmpty = new Pool(restore.connection);
    assert.equal((await stillEmpty.query("SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public'")).rows[0].count, 0);
    await stillEmpty.end();
    assert.deepEqual(await fs.readdir(workDir), []);
    pass('错误密钥、篡改内容/头部、截断文件全部在接触目标库前拒绝，临时加密副本清理且目标库仍为空');

    await assert.rejects(restoreBackup({ ...restore, expectedDatabase: 'wrong_database' }), { code: 'RESTORE_CONFIRMATION_REQUIRED' });
    await assert.rejects(restoreBackup({ ...restore, appRole: 'restore_test_admin' }), { code: 'RESTORE_CONFIRMATION_REQUIRED' });
    await assert.rejects(restoreBackup({ ...restore, appRole: 'unsafe_inherited_app' }), { code: 'RESTORE_APP_ROLE_UNSAFE' });
    await createDatabase(targetAdmin, 'occupied_test');
    const occupied = new Pool({ ...connection, database: 'occupied_test' });
    await occupied.query('CREATE TABLE do_not_touch (id integer)');
    await occupied.query('INSERT INTO do_not_touch VALUES (42)');
    await occupied.end();
    await assert.rejects(restoreBackup({ ...restore, connection: { ...connection, database: 'occupied_test' },
      expectedDatabase: 'occupied_test' }), { code: 'RESTORE_TARGET_NOT_EMPTY' });
    pass('恢复必须明确目标名称和独立业务角色，拒绝覆盖非空数据库');

    const sourceOrigin = cloud.origin;
    await cloud.close(); cloud = null;
    const result = await restoreBackup(restore);
    assert.equal(result.verified, true);
    assert.equal(result.requiresCutoverReview, true);
    assert.deepEqual(result.inventory, backup.manifest.inventory);
    targetPool = new Pool({ ...restore.connection, user: 'restored_app', password: appPassword });
    const service = new CloudSyncService(targetPool);
    await service.assertSafeRole();
    assert.equal((await targetPool.query('SELECT count(*)::int AS count FROM accounts')).rows[0].count, 0);
    assert.equal((await service.account(a.principal)).spaceId, a.session.spaceId);
    assert.equal((await service.account(b.principal)).spaceId, b.session.spaceId);
    await assert.rejects(service.pull(a.principal, b.session.spaceId, a.session.deviceId, 0), { code: 'SPACE_NOT_FOUND' });
    await assert.rejects(service.account({ ...a.principal, sessionId: 'revoked-backup-session' }), { code: 'SESSION_REVOKED' });
    const { AgentDomainService } = require('../src/agent-domain-service');
    await assert.rejects(new AgentDomainService(service).authorize({...a.principal,clientId:'backup-agent-client'}), {code:'AGENT_UNAUTHORIZED'});
    const restoredMemory=await service.scoped(a.principal,db=>db.query('SELECT content FROM secretary_memories WHERE memory_id=$1',['backup-memory']));
    assert.equal(restoredMemory.rows[0].content.start,'09:00');
    pass('关闭原服务器后恢复到全新 PostgreSQL 实例，所有表内容/结构摘要一致；RLS、账号空间和已撤销会话仍生效');

    restoredApp = createApp({ service,
      verify: createVerifier({ issuer, audience: 'bosstodo-cloud', jwksUrl: `${issuer}/jwks`, allowLoopback: true }),
      metadata: { serviceName: 'Backup recovery test', region: 'isolated-only' } });
    const restoredOrigin = await restoredApp.listen({ host: '127.0.0.1', port: Number(new URL(sourceOrigin).port) });
    const authenticated = async (device, route, body) => {
      const response = await fetch(`${restoredOrigin}${route}`, { method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${device.token}`, 'X-Device-Id': device.session.deviceId, 'Content-Type': 'application/json',
          ...(route.includes('/sync/') ? { 'X-BossTodo-History': JSON.stringify(await device.repository.sync.historyCheckpoint()) } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() };
    };
    const beforeAhead = await a.repository.sync.records();
    const sourceProof = await a.repository.sync.historyCheckpoint();
    const recoveredVersion = await service.scoped(a.principal, async (db) =>
      Number((await db.query('SELECT revision FROM spaces WHERE id = $1', [a.session.spaceId])).rows[0].revision));
    assert(sourceProof.revision > recoveredVersion, 'Fixture must have acknowledged post-snapshot work');
    assert.equal((await a.client.syncOnce()).errorCode, 'SYNC_HISTORY_CHANGED');
    assert.deepEqual(await a.repository.sync.records(), beforeAhead);
    pass('服务器刚恢复旧快照时领先游标立即停传，不先上传再发现回退，本机已确认的新工作保持不变');
    const preview = await authenticated(a2, `/v1/spaces/${a.session.spaceId}/sync/conflicts/${conflictId}`);
    assert.equal(preview.status, 200);
    const resolution = { operationId: preview.body.operationId, resolutionId: crypto.randomUUID(),
      revision: preview.body.revision, choices: preview.body.changes.filter((change) => change.conflicts.length)
        .map(({ table, key }) => ({ table, key, side: 'local' })) };
    const resolved = await authenticated(a2, `/v1/spaces/${a.session.spaceId}/sync/resolve`, resolution);
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.ok, true);
    const repeated = await authenticated(a2, `/v1/spaces/${a.session.spaceId}/sync/resolve`, resolution);
    assert.equal(repeated.body.replayed, true);
    const policyRestored = await authenticated(a, `/v1/spaces/${a.session.spaceId}/reminder-policy`);
    assert.equal(policyRestored.body.mode, 'all');
    const tombstones = await service.scoped(a.principal, async (db) => db.query(
      "SELECT count(*)::int AS count FROM sync_entities WHERE account_id = $1 AND value IS NULL", [a.principal.accountId]));
    assert(tombstones.rows[0].count >= 1);
    const historical = await service.scoped(a.principal, async (db) => db.query(
      'SELECT payload_hash FROM sync_operations WHERE operation_id = $1', [replay.operation_id]));
    assert.equal(historical.rows[0].payload_hash, replay.payload_hash);
    pass('恢复后真实签名 HTTP 可继续处理原冲突并幂等重试，原提醒设备策略、墓碑与历史回执没有丢失');
    await a2.repository.sync.stageResolution(resolution);
    await sync(a2);
    assert.equal((await a2.service.getTask(plan.rootTaskId)).detail, '离线版本，恢复后还要核对');
    const newDeviceId = 'backup-device-recovered-new';
    const registered = await authenticated(a, `/v1/spaces/${a.session.spaceId}/devices`, { id: newDeviceId, name: '恢复后新电脑' });
    assert.equal(registered.status, 200);
    const freshRepository = new Repository(path.join(directory, 'fresh-download.db'));
    await freshRepository.initialize();
    const freshSession = { ...a.session, serverUrl: restoredOrigin, deviceId: newDeviceId };
    const fresh = { repository: freshRepository, service: new Service(freshRepository),
      client: new SyncClient({ repository: freshRepository, getSession: async () => freshSession }) };
    locals.push(fresh);
    await fresh.repository.sync.bind(freshSession, { consent: true, uploadExisting: false });
    await sync(fresh);
    const restoredRoot = await fresh.service.getTask(plan.rootTaskId);
    assert.equal(restoredRoot.children.length, 2);
    assert.equal(restoredRoot.detail, '离线版本，恢复后还要核对');
    const newTask = await fresh.service.createTask({ title: '恢复服务器后新创建的工作' });
    await sync(fresh);
    await sync(a2);
    assert.equal((await a2.service.getTask(newTask.id)).title, newTask.title);
    pass('恢复后原冲突客户端沿同一地址重试成功；全新 SQLite 下载完整任务树并创建新事项，另一台回读一致');
    // A had acknowledged a post-snapshot write. The restored server has now
    // reused revisions for different operations: a numeric cursor is unsafe.
    const localOnly = await a.service.createTask({ title: '故障恢复期间继续保留的本机工作' });
    const beforeRecovery = {
      records: await a.repository.sync.records(), pending: await a.repository.sync.pending(),
      checkpoint: await a.repository.sync.historyCheckpoint()
    };
    const historyBefore = await service.scoped(a.principal, async (db) =>
      (await db.query('SELECT revision, history_hash FROM sync_operations ORDER BY revision')).rows);
    assert(Number(historyBefore.at(-1).revision) >= beforeRecovery.checkpoint.revision,
      'Fixture must actually reuse/exceed the lost revision, not merely be behind');
    const rejectedRecovery = await a.client.syncOnce();
    assert.equal(rejectedRecovery.phase, 'error');
    assert.equal(rejectedRecovery.errorCode, 'SYNC_HISTORY_CHANGED');
    assert.deepEqual(await a.repository.sync.records(), beforeRecovery.records);
    assert.deepEqual(await a.repository.sync.pending(), beforeRecovery.pending);
    assert.deepEqual(await a.repository.sync.historyCheckpoint(), beforeRecovery.checkpoint);
    const queueHead = await a.repository.sync.prepareUpload();
    const blockedWrite = await authenticated(a, `/v1/spaces/${a.session.spaceId}/sync/push`, queueHead);
    assert.equal(blockedWrite.body.code, 'SYNC_HISTORY_CHANGED');
    const missingProof = await fetch(`${restoredOrigin}/v1/spaces/${a.session.spaceId}/sync/pull?cursor=0`, {
      headers: { Authorization: `Bearer ${a.token}`, 'X-Device-Id': a.session.deviceId }
    });
    assert.equal((await missingProof.json()).code, 'HISTORY_PROOF_REQUIRED');
    const forgedProof = await fetch(`${restoredOrigin}/v1/spaces/${a.session.spaceId}/sync/check`, {
      headers: { Authorization: `Bearer ${a.token}`, 'X-Device-Id': a.session.deviceId,
        'X-BossTodo-History': JSON.stringify({ revision: 1, hash: 'f'.repeat(64) }) }
    });
    assert.equal((await forgedProof.json()).code, 'SYNC_HISTORY_CHANGED');
    const foreign = await authenticated(a, `/v1/spaces/${b.session.spaceId}/sync/check`);
    assert.equal(foreign.status, 404);
    await a.client.stop();
    await a.repository.close();
    a.repository = new Repository(path.join(directory, 'a.db'));
    await a.repository.initialize();
    a.service = new Service(a.repository);
    a.client = new SyncClient({ repository: a.repository, getSession: async () => a.session });
    assert.equal((await a.client.syncOnce()).errorCode, 'SYNC_HISTORY_CHANGED');
    assert.equal((await a.service.getTask(localOnly.id)).title, localOnly.title);
    assert.deepEqual(await a.repository.sync.pending(), beforeRecovery.pending);
    assert.deepEqual(await service.scoped(a.principal, async (db) =>
      (await db.query('SELECT revision, history_hash FROM sync_operations ORDER BY revision')).rows), historyBefore);
    pass('恢复旧备份并重用版本后领先客户端停止上传/下载；重启仍保留本机资料和队列，缺失/伪造历史被拒绝且跨账号不泄露');
    await assert.rejects(restoreBackup(restore), { code: 'RESTORE_TARGET_NOT_EMPTY' });
    const verified = await openVerifiedArchive(backup.filename, key, workDir, keyId);
    await verified.close();
    assert.deepEqual(await fs.readdir(workDir), []);
    pass('同一备份再次恢复不能覆盖已恢复资料；重复验密不改动原备份');

    // Verify the second archive made while a write committed is itself
    // restorable, not merely carrying an unchanged header.
    await createDatabase(targetAdmin, 'snapshot_test');
    const snapshotRestored = await restoreBackup({ ...restore, filename: concurrentResult.filename,
      connection: { ...connection, database: 'snapshot_test' }, expectedDatabase: 'snapshot_test' });
    assert.deepEqual(snapshotRestored.inventory, concurrentResult.manifest.inventory);
    pass('第二份归档可真实恢复且逐表摘要一致，备份内容与其生成时的提交保持一致，不仅检查头部元数据');

    const retentionDir = path.join(directory, 'retention');
    await fs.mkdir(retentionDir);
    const fixedNow = Date.now();
    const names = [];
    for (let index = 0; index < 6; index++) {
      const filename = path.join(retentionDir, `bosstodo-${crypto.randomUUID()}.bossbak`);
      names.push(filename);
      await encryptStream(Readable.from(Buffer.from(`test-archive-${index}`)), filename, key,
        { ...backup.manifest, createdAt: new Date(fixedNow - (index + 1) * 86400000).toISOString() });
    }
    const sentinel = path.join(retentionDir, 'do-not-delete.txt');
    await fs.writeFile(sentinel, 'unrelated', 'utf8');
    const retention = { outputDir: retentionDir, workDir, key, keyId, backupSetId, keepLatest: 3, keepDays: 7,
      now: fixedNow + 30 * 86400000 };
    const selection = await retentionPlan(retention);
    assert.equal(selection.keep.length, 3);
    assert.equal(selection.remove.length, 3);
    const changed = await fs.readFile(names.at(-1));
    changed[changed.length - 1] ^= 1;
    await fs.writeFile(names.at(-1), changed);
    await assert.rejects(applyRetention({ ...retention, confirmation: selection.confirmation }), { code: 'BACKUP_AUTHENTICATION_FAILED' });
    assert.equal((await fs.readdir(retentionDir)).filter((name) => name.endsWith('.bossbak')).length, 6);
    changed[changed.length - 1] ^= 1;
    await fs.writeFile(names.at(-1), changed);
    const newer = path.join(retentionDir, `bosstodo-${crypto.randomUUID()}.bossbak`);
    await encryptStream(Readable.from(Buffer.from('newer')), newer, key, { ...backup.manifest,
      createdAt: new Date(fixedNow).toISOString() });
    await assert.rejects(applyRetention({ ...retention, confirmation: selection.confirmation }), { code: 'RETENTION_PLAN_CHANGED' });
    const refreshed = await retentionPlan(retention);
    const applied = await applyRetention({ ...retention, confirmation: refreshed.confirmation });
    assert.equal(applied.retained, 3);
    assert.equal(applied.removed.length, 4);
    assert.equal(await fs.readFile(sentinel, 'utf8'), 'unrelated');
    assert.equal((await fs.readdir(retentionDir)).filter((name) => name.endsWith('.bossbak')).length, 3);
    pass('保留清理先全量验密与预览；篡改或新增备份使旧确认失效，明确执行只删除本目录已验证过期文件并至少留三份');

    const configPath = path.join(directory, '运维配置.json');
    const keyFile = path.join(directory, 'secret.key');
    const passwordFile = path.join(directory, 'db-password.txt');
    const auditFile = path.join(directory, 'audit.jsonl');
    await fs.writeFile(keyFile, key.toString('base64'), { encoding: 'utf8', mode: 0o600 });
    await fs.writeFile(passwordFile, targetPassword, { encoding: 'utf8', mode: 0o600 });
    const config = { binDir, outputDir: path.join(directory, 'cli-backups'), workDir, keyFile, keyId, backupSetId,
      auditFile, appRole: 'restored_app',
      database: { ...restore.connection, password: undefined, passwordFile }, retention: { keepLatest: 3, keepDays: 7 } };
    await fs.writeFile(configPath, JSON.stringify(config), 'utf8');
    const createdCli = await runCli(['create', '--config', configPath]);
    assert.equal(createdCli.code, 0, createdCli.stderr);
    assert.equal(createdCli.result.verified, true);
    const verifiedCli = await runCli(['verify', '--config', configPath, '--file', createdCli.result.filename]);
    assert.equal(verifiedCli.code, 0);
    const planCli = await runCli(['retention-plan', '--config', configPath]);
    assert.equal(planCli.result.remove.length, 0);
    const rejectedCli = await runCli(['restore', '--config', configPath, '--file', createdCli.result.filename,
      '--confirm-database', 'wrong_database']);
    assert.equal(rejectedCli.code, 1);
    assert.equal(rejectedCli.result.code, 'RESTORE_CONFIRMATION_REQUIRED');
    await createDatabase(targetAdmin, 'cli_restore_test');
    const restoreConfig = path.join(directory, '恢复配置.json');
    await fs.writeFile(restoreConfig, JSON.stringify({ ...config, database: {
      ...config.database, database: 'cli_restore_test'
    } }), 'utf8');
    const restoredCli = await runCli(['restore', '--config', restoreConfig, '--file', createdCli.result.filename,
      '--confirm-database', 'cli_restore_test']);
    assert.equal(restoredCli.code, 0, restoredCli.stderr);
    assert.equal(restoredCli.result.verified, true);
    assert.equal(restoredCli.result.requiresCutoverReview, true);
    const audit = await fs.readFile(auditFile, 'utf8');
    for (const sensitive of [key.toString('base64'), targetPassword, a.token, '备份专用联系人']) {
      assert(!audit.includes(sensitive));
      assert(!createdCli.stdout.includes(sensitive));
      assert(!rejectedCli.stderr.includes(sensitive));
    }
    const entries = audit.trim().split('\n').map(JSON.parse);
    assert.equal(entries.filter((item) => item.status === 'started').length, 5);
    assert.equal(entries.filter((item) => item.status === 'succeeded').length, 4);
    assert.equal(entries.filter((item) => item.status === 'failed').length, 1);
    pass('独立运维 CLI 支持中文配置路径、创建/验密/保留预览和错误退出；逐次审计不泄露密码、密钥、令牌或事项内容');
  } finally {
    for (const device of locals) { await device.client.stop(); await device.repository.close(); }
    await restoredApp?.close();
    await targetPool?.end();
    await targetAdmin?.end();
    if (started) await stopTestPostgres(targetPostgres);
    await cloud?.close();
    if (identity) await new Promise((resolve) => identity.close(resolve));
  }
  const report = { status: 'passed', passed: checks.length, checks, directory,
    productionDataTouched: false, realPostgres: true, encryptedArchive: true, cleanupCompleted: true,
    notCovered: ['production identity database recovery', 'offsite storage and scheduled backups', 'point-in-time recovery', 'client rollback epoch recovery'] };
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
}

main().catch(async (error) => {
  // Never print pg errors: they can contain SQL values or connection secrets.
  console.error(error.code || error.name || 'BACKUP_TEST_FAILED');
  if (error.name === 'AssertionError') console.error(error.stack?.split('\n').filter((line) => line.includes('test-backup-restore.js')).join('\n'));
  const failureOutput = path.resolve(process.env.BOSSTODO_BACKUP_REPORT_DIR || path.resolve(__dirname, '../output/backup-restore'));
  await fs.mkdir(failureOutput, { recursive: true });
  await fs.writeFile(path.join(failureOutput, 'report.json'),
    JSON.stringify({ status: 'failed', code: error.code || error.name, productionDataTouched: false }), 'utf8');
  process.exitCode = 1; setImmediate(() => process.exit(1));
});
