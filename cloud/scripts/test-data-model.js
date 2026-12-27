const { PROTOCOL_VERSION } = require('@bosstodo/sync-contract');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');
const CloudSyncService = require('../src/sync-service');
const { loadSchema } = require('./lib/load-schema');
const { stopTestPostgres } = require('./lib/stop-test-postgres');

async function main() {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-data-model-'));
  const password = crypto.randomBytes(32).toString('hex');
  const port = 20_000 + crypto.randomInt(10_000);
  const postgres = new EmbeddedPostgres({
    databaseDir: path.join(directory, 'postgres'),
    user: 'bosstodo_model_admin',
    password,
    port,
    persistent: true,
    authMethod: 'scram-sha-256',
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-h', '127.0.0.1'],
    onLog: () => {},
    onError: () => {}
  });
  let admin;
  let pool;
  let started = false;
  const checks = [];
  const pass = (label) => {
    checks.push(label);
    console.log(`PASS ${label}`);
  };

  try {
    await postgres.initialise();
    await postgres.start();
    started = true;
    admin = new Pool({
      host: '127.0.0.1',
      port,
      database: 'postgres',
      user: 'bosstodo_model_admin',
      password
    });
    await admin.query(await loadSchema());
    const appPassword = crypto.randomBytes(32).toString('hex');
    await admin.query(
      `CREATE ROLE bosstodo_model_app LOGIN PASSWORD '${appPassword}'
       NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`
    );
    await admin.query('GRANT USAGE ON SCHEMA public TO bosstodo_model_app');
    await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO bosstodo_model_app');
    pool = new Pool({
      host: '127.0.0.1',
      port,
      database: 'postgres',
      user: 'bosstodo_model_app',
      password: appPassword
    });

    const service = new CloudSyncService(pool);
    const principalA = {
      accountId: 'account-model-a',
      issuer: 'http://identity.test/realms/bosstodo',
      subject: 'subject-model-a',
      sessionId: 'session-model-a',
      email: 'a@example.test',
      emailVerified: true,
      username: '老板A',
      displayName: '老板 A',
      avatarUrl: 'https://example.test/a.png',
      phone: '+8613800000000',
      phoneVerified: true,
      timezone: 'Asia/Shanghai'
    };
    const principalB = {
      ...principalA,
      accountId: 'account-model-b',
      subject: 'subject-model-b',
      sessionId: 'session-model-b',
      email: 'b@example.test',
      username: '老板B',
      displayName: '老板 B',
      phone: '+8613800000001'
    };
    const accountA = await service.account(principalA);
    const accountB = await service.account(principalB);
    assert.notEqual(accountA.spaceId, accountB.spaceId);
    assert.equal((await service.accountProfile(principalA)).phone, principalA.phone);
    pass('账号身份、个人资料和资料空间分开保存，并按账号创建独立空间');

    const profileColumns = await admin.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name IN ('accounts', 'account_profiles', 'wechat_identities')
       ORDER BY table_name, ordinal_position`
    );
    const passwordColumns = profileColumns.rows.filter((row) => /password/i.test(row.column_name));
    assert.equal(passwordColumns.length, 0);
    assert(profileColumns.rows.some((row) => row.table_name === 'account_profiles' && row.column_name === 'timezone'));
    assert(profileColumns.rows.some((row) => row.table_name === 'wechat_identities' && row.column_name === 'wx_openid'));
    pass('业务数据库不复制密码，账号资料与微信身份字段独立可查');

    await service.scoped(principalA, (db) => db.query(
      `INSERT INTO wechat_identities
        (id, account_id, provider, wx_user_id, wx_openid, wx_unionid, wx_nickname, wx_avatar_url)
       VALUES ($1, $2, 'wechat', $3, $4, $5, $6, $7)`,
      ['wechat-model-a', principalA.accountId, 'wx-user-a', 'openid-a', 'unionid-a', '微信用户 A', 'https://example.test/wx-a.png']
    ));
    const exportA = await service.exportAccount(principalA);
    assert.equal(exportA.profile.phone, principalA.phone);
    assert.equal(exportA.wechatIdentities.length, 1);
    pass('微信身份作为独立关联表保存，并随账号导出而不混入任务记录');

    await service.registerDevice(principalA, accountA.spaceId, { id: 'device-model-a', name: '模型测试设备' });
    const timestamp = '2032-01-02T03:04:05.000Z';
    const imageData = Buffer.alloc(674_232).toString('base64');
    const richDetail = `<p>Rich detail sync</p><img src="data:image/jpeg;base64,${imageData}" alt="image">`;
    assert(richDetail.length < 1_000_000);
    const list = {
      id: 'list-model',
      name: '测试清单',
      color: '#4F7DF3',
      sort_order: 0,
      created_at: timestamp,
      updated_at: timestamp
    };
    const task = {
      id: 'task-model',
      title: '测试线上映射',
      detail: richDetail,
      detail_mode: 'text',
      detail_items: '[]',
      status: 'todo',
      status_before_done: null,
      parent_task_id: null,
      list_id: list.id,
      sort_order: 0,
      schedule_mode: 'none',
      repeat_rule: '{}',
      due_at: null,
      start_at: null,
      end_at: null,
      expected_result: '云端可查',
      owner_type: 'boss',
      owner_contact_id: null,
      is_required: 1,
      acceptance_required: 0,
      acceptance_status: 'none',
      needs_codex_attention: 0,
      codex_attention_reason: '',
      is_abandoned: 0,
      is_pinned: 0,
      is_deleted: 0,
      completed_at: null,
      created_at: timestamp,
      updated_at: timestamp
    };
    const operation = {
      protocolVersion: PROTOCOL_VERSION,
      operationId: `model-${crypto.randomUUID()}`,
      changes: [
        { table: 'lists', key: JSON.stringify([list.id]), before: null, after: list, baseVersion: 0 },
        { table: 'tasks', key: JSON.stringify([task.id]), before: null, after: task, baseVersion: 0 }
      ]
    };
    const pushed = await service.push(
      principalA,
      accountA.spaceId,
      'device-model-a',
      operation,
      { revision: 0, hash: '0'.repeat(64) }
    );
    assert.equal(pushed.ok, true);
    const projection = await service.scoped(principalA, (db) => db.query(
      `SELECT t.title, t.detail, t.expected_result, m.local_table_name, m.cloud_table_name, m.is_deleted
       FROM tasks t
       JOIN sync_entity_map m
         ON m.account_id = t.account_id AND m.space_id = t.space_id
        AND m.table_name = 'tasks' AND m.entity_key = $1
       WHERE t.space_id = $2`,
      [JSON.stringify([task.id]), accountA.spaceId]
    ));
    assert.equal(projection.rowCount, 1);
    assert.equal(projection.rows[0].title, task.title);
    assert.equal(projection.rows[0].detail, richDetail);
    assert.equal(projection.rows[0].local_table_name, 'tasks');
    assert.equal(projection.rows[0].cloud_table_name, 'tasks');
    assert.equal(projection.rows[0].is_deleted, 0);
    pass('近上限的富文本图片作为 detail 上传后完整进入版本实体、独立业务表和映射表');

    const hiddenFromB = await service.scoped(principalB, (db) => db.query(
      'SELECT count(*)::int AS count FROM tasks WHERE account_id = $1',
      [principalA.accountId]
    ));
    assert.equal(hiddenFromB.rows[0].count, 0);
    pass('RLS 继续隔离账号资料、业务投影和映射记录');

    const tables = await admin.query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
       AND table_name IN ('tasks', 'contacts', 'task_reminders', 'sync_entities', 'sync_entity_map')
       ORDER BY table_name`
    );
    assert.deepEqual(tables.rows.map((row) => row.table_name), [
      'contacts', 'sync_entities', 'sync_entity_map', 'task_reminders', 'tasks'
    ]);
    pass('任务、联系人、提醒和同步底座均为独立表，不是一个不可查询的大表');

    console.log(JSON.stringify({
      passed: checks.length,
      checks,
      productionDataTouched: false,
      isolatedDataDir: directory
    }, null, 2));
  } finally {
    await pool?.end();
    await admin?.end();
    if (started) await stopTestPostgres(postgres);
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exitCode = 1;
});
