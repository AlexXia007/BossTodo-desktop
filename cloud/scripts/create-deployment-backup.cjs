'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');
const { AdminBackups } = require('../src/admin/backups');
const { AdminStore } = require('../src/admin/store');
const { SystemBackup } = require('../src/operations/system-backup');

async function main() {
  const pool = new Pool({ connectionString: process.env.ADMIN_DATABASE_URL, max: 3 });
  const driver = new SystemBackup({ directory: process.env.ADMIN_BACKUP_DIR,
    keyFile: process.env.ADMIN_BACKUP_KEY_FILE, keyId: process.env.ADMIN_BACKUP_KEY_ID || 'system-v1',
    backupSetId: process.env.ADMIN_BACKUP_SET_ID, binDir: '/usr/lib/postgresql/16/bin',
    businessUrl: process.env.ADMIN_BACKUP_BUSINESS_URL, identityUrl: process.env.ADMIN_BACKUP_IDENTITY_URL,
    restoreUrl: process.env.ADMIN_BACKUP_RESTORE_URL, allowPrivateNetwork: true });
  const backups = new AdminBackups({ store: new AdminStore(pool), driver });
  const actor = { id: 'deployment:20261109-admin-010600' };
  const checks = [];
  try {
    let backupId;
    for (const action of ['create', 'verify', 'restore-test']) {
      const started = await backups.execute(actor, { action, backupId, confirmation: backupId });
      backupId = started.backupId;
      await backups.close();
      const operation = (await pool.query('SELECT status,error_code,result FROM admin.operations WHERE id=$1', [started.operationId])).rows[0];
      assert.equal(operation.status, 'succeeded', operation.error_code || action);
      checks.push({ action, operationId: started.operationId, ...operation.result });
    }
    const row = (await pool.query('SELECT status FROM admin.backups WHERE id=$1', [backupId])).rows[0];
    assert.equal(row.status, 'restored');
    const report = { status: 'passed', backupId, checks, visibleInAdminBackupList: true, finishedAt: new Date().toISOString() };
    await fs.writeFile(path.join(process.env.ADMIN_BACKUP_DIR, backupId, 'deployment-backup-report.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
    console.log(JSON.stringify(report));
  } finally { await backups.close(); await pool.end(); }
}
main().catch(error => { console.error(JSON.stringify({ code: error.code || 'DEPLOYMENT_BACKUP_FAILED', message: error.message })); process.exitCode = 1; });
