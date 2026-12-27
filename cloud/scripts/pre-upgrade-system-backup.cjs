'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { SystemBackup } = require('../src/operations/system-backup');

async function main() {
  const env = Object.fromEntries((await fs.readFile('/run/secrets/previous.env', 'utf8')).split(/\r?\n/)
    .filter(line => /^[A-Z][A-Z0-9_]*=/.test(line)).map(line => {
      const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)];
    }));
  if (!env.PUBLIC_ORIGIN?.startsWith('https://') || !env.POSTGRES_ADMIN_PASSWORD) throw new Error('Invalid existing deployment configuration');
  const connection = database => {
    const value = new URL(`postgresql://postgres:5432/${database}`);
    value.username = 'bosstodo_admin';
    value.password = env.POSTGRES_ADMIN_PASSWORD;
    return value.href;
  };
  const driver = new SystemBackup({ directory: '/backups', keyFile: '/run/secrets/system-backup.key',
    keyId: 'pre-upgrade-v1', backupSetId: `pre-upgrade-${crypto.createHash('sha256').update(env.PUBLIC_ORIGIN).digest('hex').slice(0, 24)}`,
    binDir: '/usr/lib/postgresql/16/bin', businessUrl: connection('bosstodo'), identityUrl: connection('keycloak'),
    restoreUrl: connection('postgres'), allowPrivateNetwork: true });
  const id = crypto.randomUUID();
  const created = await driver.create(id);
  const restored = await driver.restoreTest(id);
  const report = { id, created, restored, sourceDeploymentModified: false, finishedAt: new Date().toISOString() };
  await fs.writeFile(`/backups/${id}/pre-upgrade-report.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(report));
}
main().catch(error => { console.error(JSON.stringify({ code: error.code || 'PRE_UPGRADE_BACKUP_FAILED', verification: error.verification })); process.exitCode = 1; });
