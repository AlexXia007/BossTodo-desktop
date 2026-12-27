'use strict';
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { listConflicts } = require('../src/admin/sync-diagnostics');

async function main() {
  const admin = new Pool({ connectionString: process.env.ADMIN_DATABASE_URL, max: 1 });
  const business = new Pool({ connectionString: process.env.ADMIN_BACKUP_BUSINESS_URL, max: 1 });
  const identity = new Pool({ connectionString: process.env.ADMIN_BACKUP_IDENTITY_URL, max: 1 });
  try {
    const health = await fetch('http://127.0.0.1:4321/health/ready');
    assert.equal(health.status, 200);
    const counts = {};
    for (const table of ['accounts', 'spaces', 'tasks', 'contacts', 'task_reminders']) {
      counts[table] = (await business.query(`SELECT count(*)::int total FROM public.${table}`)).rows[0].total;
    }
    assert.deepEqual(counts, { accounts: 2, spaces: 2, tasks: 11, contacts: 4, task_reminders: 7 });
    const actions = (await identity.query(`SELECT a.required_action FROM user_required_action a
      JOIN user_entity u ON u.id=a.user_id JOIN realm r ON r.id=u.realm_id
      WHERE r.name='bosstodo-admin' AND u.username='admin'`)).rows.map(row => row.required_action);
    assert(actions.includes('UPDATE_PASSWORD'), 'The owner must retain the first password change');
    const conflicts = await listConflicts(admin, { pageSize: 10 });
    assert(conflicts.items.every(row => typeof row.reason === 'string' && !Object.hasOwn(row, 'details')));
    const release = (await admin.query(`SELECT r.id,r.version,r.status FROM admin.releases r
      JOIN admin.release_channels c ON c.release_id=r.id WHERE c.channel='stable'`)).rows[0];
    assert.equal(release.version, '2.0.2');
    assert.equal(release.status, 'published');
    const files = (await admin.query('SELECT name,size,sha256 FROM admin.release_files WHERE release_id=$1 ORDER BY name', [release.id])).rows;
    assert.equal(files.length, 2);
    const installer = files.find(row => row.name.endsWith('.exe'));
    assert.equal(Number(installer.size), 101058319);
    assert.equal(installer.sha256, '21d2d36f6c7836b7788cbc2bc296f10a3128ca98d5768c83d63cdfe142da0caa');
    const backup = (await admin.query('SELECT id,status FROM admin.backups WHERE id=$1', ['2daa6afa-1ea5-459a-8b6f-3642fb07fae4'])).rows[0];
    assert.equal(backup.status, 'restored');
    console.log(JSON.stringify({ status: 'passed', health: true, originalCounts: counts,
      ownerFirstPasswordChangeRequired: true, ownerFirstPasswordChanged: false,
      conflictDiagnostics: { total: conflicts.total, contentSnapshotsReturned: false },
      publishedRelease: release, formalBackup: backup, readOnly: true, completedAt: new Date().toISOString() }));
  } finally { await admin.end(); await business.end(); await identity.end(); }
}
main().catch(error => { console.error(error.code || 'FINAL_DEPLOYMENT_CHECK_FAILED', String(error.message).replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[REDACTED]')); process.exitCode = 1; });
