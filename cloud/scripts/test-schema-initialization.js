const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Client } = require('pg');
const { startAdminUserFixture } = require('./lib/admin-user-fixture');
const { loadSchema } = require('./lib/load-schema');
const { initializeSchema, configureSchemaTimeouts, SCHEMA_LOCK } = require('./lib/initialize-schema');

async function main() {
  const fixture = await startAdminUserFixture();
  const clients = [];
  const checks = [];
  try {
    await fixture.owner.query('CREATE DATABASE schema_initialization_test');
    const connection = {
      ...fixture.owner.options,
      password: fixture.owner.options.password,
      database: 'schema_initialization_test'
    };
    const db = new Client(connection);
    const other = new Client(connection);
    clients.push(db, other);
    await Promise.all(clients.map(client => client.connect()));
    await Promise.all([initializeSchema(db), initializeSchema(other)]);
    assert.equal((await db.query("SELECT to_regclass('accounts') AS table_name")).rows[0].table_name, 'accounts');
    assert.equal((await db.query("SELECT to_regclass('admin.backups') AS table_name")).rows[0].table_name, 'admin.backups');
    checks.push('concurrent startup initializes the business and admin schemas on a fresh database');

    await db.query(`INSERT INTO accounts(account_id,issuer,subject,email,status)
      VALUES ('schema-user','https://identity.example.test','schema-subject','preserved@example.test','disabled');
      INSERT INTO spaces(account_id,id,revision) VALUES ('schema-user','schema-space',42);
      INSERT INTO sync_entities(account_id,space_id,table_name,entity_key,version,value)
      VALUES ('schema-user','schema-space','tasks','preserved-task',7,'{"title":"preserved task"}');
      INSERT INTO admin.backups(id,status,metadata)
      VALUES ('11111111-1111-4111-8111-111111111111','verified','{"preserved":true}');
      SET lock_timeout='3s'; SET statement_timeout='4s'`);
    const snapshot = async () => (await db.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(a)) FROM accounts a) AS accounts,
      (SELECT jsonb_agg(to_jsonb(s)) FROM spaces s) AS spaces,
      (SELECT jsonb_agg(to_jsonb(e)) FROM sync_entities e) AS entities,
      (SELECT jsonb_agg(to_jsonb(b)) FROM admin.backups b) AS backups`)).rows[0];
    const settings = async () => (await db.query(`SELECT
      current_setting('lock_timeout') AS lock_timeout,
      current_setting('statement_timeout') AS statement_timeout`)).rows[0];
    const before = await snapshot();
    const limits = await settings();
    await initializeSchema(db);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await settings(), limits);
    assert.equal((await db.query("SELECT to_regclass('admin.schema_migrations') AS journal")).rows[0].journal, null);
    checks.push('restart preserves account, sync and backup data and restores connection timeouts');

    const adminSchemaPath = path.join(fixture.directory, 'invalid-admin-schema.sql');
    await fs.writeFile(adminSchemaPath, `CREATE TABLE admin.rollback_probe(id INTEGER);
      UPDATE accounts SET email='rollback@example.test';
      SELECT 1/0;`, 'utf8');
    await assert.rejects(initializeSchema(db, { adminSchemaPath }), error => error.code === '22012');
    assert.equal((await db.query("SELECT to_regclass('admin.rollback_probe') AS probe")).rows[0].probe, null);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await settings(), limits);
    checks.push('SQL failure rolls back both DDL and data and leaves the connection usable');

    await other.query('BEGIN');
    await other.query('SELECT pg_advisory_xact_lock($1::integer,$2::integer)', SCHEMA_LOCK);
    try {
      await assert.rejects(initializeSchema(db, { lockTimeoutMs: 100, statementTimeoutMs: 2000 }),
        error => error.code === '55P03');
    } finally { await other.query('ROLLBACK'); }
    assert.deepEqual(await settings(), limits);
    await initializeSchema(db);
    checks.push('startup lock contention times out and permits a successful retry');

    const schemaPath = path.join(fixture.directory, 'slow-schema.sql');
    await fs.writeFile(schemaPath, `${await loadSchema()}
      CREATE TABLE initialization_timeout_probe(id INTEGER); SELECT pg_sleep(1);`, 'utf8');
    await assert.rejects(initializeSchema(db, { schemaPath, lockTimeoutMs: 50, statementTimeoutMs: 100 }),
      error => error.code === '57014');
    assert.equal((await db.query("SELECT to_regclass('initialization_timeout_probe') AS probe")).rows[0].probe, null);
    assert.deepEqual(await settings(), limits);
    await initializeSchema(db);
    assert.equal((await other.query('SELECT pg_try_advisory_xact_lock($1::integer,$2::integer) AS acquired', SCHEMA_LOCK))
      .rows[0].acquired, true);
    checks.push('statement timeout rolls back schema changes and releases the transaction lock');

    for (const options of [{ lockTimeoutMs: 0 }, { lockTimeoutMs: 60001 }, { statementTimeoutMs: 0 },
      { statementTimeoutMs: 600001 }, { lockTimeoutMs: 500, statementTimeoutMs: 100 }, { lockTimeoutMs: 'invalid' }]) {
      await assert.rejects(configureSchemaTimeouts(db, options), /Schema timeouts/);
    }
    await assert.rejects(initializeSchema(fixture.owner), /connected pg Client/);
    assert.deepEqual(await snapshot(), before);
    checks.push('invalid timeouts and pooled connection misuse are rejected');
    console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
  } finally {
    for (const client of clients) await client.end();
    await fixture.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
