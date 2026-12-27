const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');
const { startAdminUserFixture } = require('./lib/admin-user-fixture');
const { SystemBackup } = require('../src/operations/system-backup');
const { AdminBackups } = require('../src/admin/backups');

async function main() {
  const fixture = await startAdminUserFixture();
  const keyFile = path.join(fixture.directory, 'system.key');
  const directory = path.join(fixture.directory, 'backups');
  const identityDb = `identity_${crypto.randomBytes(6).toString('hex')}`;
  let identity;
  try {
    const options = fixture.owner.options;
    await fixture.owner.query(`CREATE DATABASE ${identityDb}`);
    identity = new Pool({ host: options.host, port: options.port, user: options.user, password: options.password, database: identityDb });
    await identity.query('CREATE TABLE user_entity(id text PRIMARY KEY,obsolete text,username text NOT NULL); ALTER TABLE user_entity DROP COLUMN obsolete; CREATE TABLE credential(id text PRIMARY KEY, user_id text REFERENCES user_entity(id),obsolete_hash text,secret_data text); ALTER TABLE credential DROP COLUMN obsolete_hash; CREATE SEQUENCE identity_seq');
    await identity.query("INSERT INTO user_entity VALUES('identity-user','system-backup-user'); INSERT INTO credential VALUES('credential-1','identity-user','test-password-hash')");
    const backupPassword = crypto.randomBytes(32).toString('hex');
    await fixture.owner.query(`CREATE ROLE system_backup_fixture LOGIN PASSWORD '${backupPassword}' NOSUPERUSER NOCREATEROLE CREATEDB BYPASSRLS`);
    await fixture.owner.query('GRANT USAGE ON SCHEMA public,admin TO system_backup_fixture; GRANT SELECT ON ALL TABLES IN SCHEMA public,admin TO system_backup_fixture; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public,admin TO system_backup_fixture');
    await identity.query('GRANT USAGE ON SCHEMA public TO system_backup_fixture; GRANT SELECT ON ALL TABLES IN SCHEMA public TO system_backup_fixture; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO system_backup_fixture');
    await fixture.store.audit({ id: 'admin-test' }, 'backup-test-seed', 'system');
    await fs.writeFile(keyFile, crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
    const base = `postgresql://system_backup_fixture:${backupPassword}@127.0.0.1:${options.port}`;
    const driver = new SystemBackup({ directory, keyFile, keyId: 'test-system-v1', backupSetId: 'test-system-backup',
      binDir: process.env.BOSSTODO_PG_BIN || path.resolve(__dirname, '../.runtime/postgres-tools'),
      businessUrl: `${base}/postgres`, identityUrl: `${base}/${identityDb}`, restoreUrl: `${base}/postgres` });
    const backups = new AdminBackups({ store: fixture.store, driver });
    const actor = { id: 'admin-test' };
    const run = async input => {
      const ticket = await backups.execute(actor, input);
      assert.equal(ticket.status, 'running');
      await backups.close();
      const operation = (await fixture.pool.query('SELECT status,result,error_code FROM admin.operations WHERE id=$1', [ticket.operationId])).rows[0];
      assert.equal(operation.status, 'succeeded', operation.error_code);
      return ticket;
    };
    assert.equal(backups.capabilities().executionEnabled, true);
    const ticket = await run({ action: 'create' });
    const saved = (await fixture.pool.query('SELECT status,metadata FROM admin.backups WHERE id=$1', [ticket.backupId])).rows[0];
    assert.equal(saved.status, 'ready');
    assert.deepEqual(saved.metadata.includes, ['business','identity','admin']);
    await run({ action: 'verify', backupId: ticket.backupId });
    await assert.rejects(backups.execute(actor, { action: 'restore-test', backupId: ticket.backupId }), { code: 'RESTORE_CONFIRMATION_REQUIRED' });
    await run({ action: 'restore-test', backupId: ticket.backupId, confirmation: ticket.backupId });
    const restored = (await fixture.pool.query('SELECT status,metadata FROM admin.backups WHERE id=$1', [ticket.backupId])).rows[0];
    assert.equal(restored.status, 'restored');
    assert.equal(restored.metadata.components.length, 2);
    assert(restored.metadata.components.every(part => part.structureAndDataMatch));
    assert.equal((await fixture.owner.query("SELECT count(*)::int AS n FROM pg_database WHERE datname LIKE 'bosstodo_restore_%'")).rows[0].n, 0);
    assert.equal((await identity.query('SELECT count(*)::int AS n FROM credential')).rows[0].n, 1);
    assert.equal((await identity.query('SELECT secret_data FROM credential')).rows[0].secret_data, 'test-password-hash');
    const file = path.join(directory, ticket.backupId, 'identity.bossbak');
    const bytes = await fs.readFile(file);
    assert.equal(bytes.includes(Buffer.from('test-password-hash')), false);
    bytes[bytes.length - 30] ^= 1;
    await fs.writeFile(file, bytes);
    await assert.rejects(driver.restoreTest(ticket.backupId), { code: 'BACKUP_AUTHENTICATION_FAILED' });
    assert.equal((await fixture.owner.query("SELECT count(*)::int AS n FROM pg_database WHERE datname LIKE 'bosstodo_restore_%'")).rows[0].n, 0);
    await assert.rejects(driver.verify('../escape'), { code: 'BACKUP_NOT_FOUND' });
    console.log('PASS system backup: encrypted business + identity + admin snapshots; async audit jobs; full isolated restore/digest match including dropped-column schema history; tamper rejection before target creation; temporary databases cleaned; source data unchanged');
  } finally {
    await identity?.end();
    await fixture.owner.query(`DROP DATABASE IF EXISTS ${identityDb}`);
    await fixture.close();
  }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
