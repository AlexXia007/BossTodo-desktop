'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');
const { SystemBackup, inventory } = require('../src/operations/system-backup');
const { readKey, openVerifiedArchive } = require('../src/operations/backup-archive');

async function main() {
  const id = process.env.PRE_UPGRADE_BACKUP_ID;
  assert(/^[a-f0-9-]{36}$/.test(id || ''));
  const temporary = await fs.mkdtemp('/tmp/bosstodo-upgrade-verify-');
  const key = await readKey(process.env.ADMIN_BACKUP_KEY_FILE);
  const archive = await openVerifiedArchive(path.join('/preupgrade', id, 'business.bossbak'), key, temporary, 'pre-upgrade-v1');
  const pool = new Pool({ connectionString: process.env.ADMIN_DATABASE_URL, max: 1 });
  const db = await pool.connect();
  const compared = [];
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const current = await inventory(db, ['public']);
    // Account/device administrative columns are intentionally added by this upgrade.
    for (const table of ['public.spaces', 'public.account_login_identifiers', 'public.tasks', 'public.contacts', 'public.task_reminders',
      'public.task_chains', 'public.task_chain_nodes', 'public.task_dependencies', 'public.task_progress']) {
      const previous = archive.manifest.inventory.tables[table];
      if (!previous) continue;
      assert.deepEqual(current.tables[table], previous, `${table} changed during upgrade`);
      compared.push({ table, ...previous });
    }
    for (const [table, added] of [
      ['accounts', ['credentials_valid_after', 'disabled_at', 'notification_resume_after']],
      ['account_profiles', ['identity_managed_at']],
    ]) {
      const previous = archive.manifest.inventory.tables[`public.${table}`];
      const rows = (await db.query(`SELECT (to_jsonb(t)-$1::text[])::text AS value FROM public.${table} t
        ORDER BY (to_jsonb(t)-$1::text[])::text COLLATE "C"`, [added])).rows;
      const digest = crypto.createHash('sha256');
      for (const row of rows) digest.update(row.value, 'utf8').update('\n');
      const projected = { count: rows.length, sha256: digest.digest('hex') };
      assert.deepEqual(projected, previous, `${table} original fields changed during upgrade`);
      const unset = await db.query(`SELECT count(*)::integer AS count FROM public.${table} t
        WHERE EXISTS(SELECT 1 FROM unnest($1::text[]) k WHERE to_jsonb(t)->k <> 'null'::jsonb)`, [added]);
      assert.equal(unset.rows[0].count, 0);
      compared.push({ table: `public.${table}`, ...projected, addedAdministrativeFieldsNull: true });
    }
    assert(compared.some(entry => entry.table === 'public.tasks'));
    assert(compared.some(entry => entry.table === 'public.contacts'));
    await db.query('COMMIT');
  } finally {
    db.release(); await pool.end(); await archive.close(); key.fill(0);
    await fs.rm(temporary, { recursive: true, force: true });
  }
  const driver = new SystemBackup({ directory: process.env.ADMIN_BACKUP_DIR,
    keyFile: process.env.ADMIN_BACKUP_KEY_FILE, backupSetId: process.env.ADMIN_BACKUP_SET_ID,
    binDir: '/usr/lib/postgresql/16/bin', businessUrl: process.env.ADMIN_BACKUP_BUSINESS_URL,
    identityUrl: process.env.ADMIN_BACKUP_IDENTITY_URL, restoreUrl: process.env.ADMIN_BACKUP_RESTORE_URL,
    allowPrivateNetwork: true });
  const backupId = crypto.randomUUID();
  const created = await driver.create(backupId);
  const restored = await driver.restoreTest(backupId);
  const report = { verified: true, compared, backupId, created, restored,
    completedAt: new Date().toISOString(), firstAdministratorPasswordChanged: false };
  await fs.writeFile(path.join(process.env.ADMIN_BACKUP_DIR, backupId, 'post-upgrade-report.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(report));
}
main().catch(error => { console.error(JSON.stringify({ code: error.code || 'POST_UPGRADE_VERIFICATION_FAILED',
  message: String(error.message).replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[REDACTED_DATABASE]') })); process.exitCode = 1; });
