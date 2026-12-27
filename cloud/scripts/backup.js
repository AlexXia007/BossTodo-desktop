const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { createBackup, restoreBackup } = require('../src/operations/database-backup');
const { readKey, openVerifiedArchive } = require('../src/operations/backup-archive');
const { retentionPlan, applyRetention } = require('../src/operations/backup-retention');
const { fail } = require('../src/operations/backup-inventory');

const MESSAGES = {
  BACKUP_AUTHENTICATION_FAILED: '备份验密失败。请检查密钥或重新取得完整备份，未执行恢复。',
  BACKUP_KEY_ID_MISMATCH: '备份与所选密钥编号不一致。',
  BACKUP_SET_MISMATCH: '备份所属环境与目标不一致。',
  RESTORE_CONFIRMATION_REQUIRED: '需要明确指定恢复目标数据库、备份环境和独立业务角色。',
  RESTORE_TARGET_NOT_EMPTY: '目标数据库不是空库，已拒绝覆盖。',
  RESTORE_TARGET_IN_USE: '目标数据库仍有其他连接，请隔离后再恢复。',
  RESTORE_TARGET_DEFAULT_PRIVILEGES: '恢复角色存在自动授权设置，请使用没有自定义默认权限的隔离空库。',
  RESTORE_APP_ROLE_UNSAFE: '业务角色权限过高或配置不完整。',
  RESTORE_VERIFICATION_FAILED: '恢复内容与备份摘要不一致，不能接入业务服务。',
  BACKUP_SCHEMA_UNSUPPORTED: '数据库结构超出当前备份合同，请先更新并验收备份工具。',
  BACKUP_TLS_REQUIRED: '远程数据库必须启用证书校验。',
  RETENTION_PLAN_CHANGED: '备份目录或清理方案已变化，请重新预览。',
  RETENTION_CONFIRMATION_REQUIRED: '先预览保留方案，再携带确认摘要执行清理。',
  RETENTION_ALREADY_RUNNING: '目录已有保留操作锁，请先核查上次操作。',
  BACKUP_TOOL_UNAVAILABLE: '找不到备份工具，请配置 PostgreSQL 工具目录。',
  BACKUP_TOO_LARGE: '备份超过当前单文件限制，未发布备份，请使用经验证的分块或物理备份方案。',
  BACKUP_CONFIG_INVALID: '配置格式无效，请按私有运维文档配置绝对路径。',
  BACKUP_SECRET_PERMISSIONS: '密钥或密码文件类型、大小或权限不符合要求。'
};

async function secretFile(filename) {
  if (!path.isAbsolute(filename || '')) throw fail('BACKUP_CONFIG_INVALID');
  const stat = await fs.lstat(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8192
    || (process.platform !== 'win32' && (stat.mode & 0o077))) throw fail('BACKUP_SECRET_PERMISSIONS');
  const value = (await fs.readFile(filename, 'utf8')).replace(/\r?\n$/, '');
  if (!value || /[\0\r\n]/.test(value)) throw fail('BACKUP_SECRET_PERMISSIONS');
  return value;
}

function args(argv) {
  const [command, ...parts] = argv;
  if (!['create', 'verify', 'restore', 'retention-plan', 'retention-apply'].includes(command)) throw fail('BACKUP_CONFIG_INVALID');
  const result = { command };
  const allowed = new Set(['config', 'file', 'confirm-database', 'confirm-retention']);
  for (let i = 0; i < parts.length; i += 2) {
    const name = parts[i]?.replace(/^--/, '');
    if (!parts[i]?.startsWith('--') || !allowed.has(name) || result[name] || !parts[i + 1]) throw fail('BACKUP_CONFIG_INVALID');
    result[name] = parts[i + 1];
  }
  if (!result.config || !path.isAbsolute(result.config)) throw fail('BACKUP_CONFIG_INVALID');
  return result;
}

async function main(argv = process.argv.slice(2)) {
  const input = args(argv);
  const config = JSON.parse(await fs.readFile(input.config, 'utf8'));
  if (!config || typeof config !== 'object'
    || !['binDir', 'outputDir', 'workDir', 'keyFile', 'auditFile'].every((name) => path.isAbsolute(config[name] || ''))
    || !/^[a-zA-Z0-9_-]{8,100}$/.test(config.backupSetId || '')
    || !/^[a-zA-Z0-9_-]{1,80}$/.test(config.keyId || '')
    || config.database?.password !== undefined || config.connectionString) throw fail('BACKUP_CONFIG_INVALID');
  const started = Date.now();
  const operationId = crypto.randomUUID();
  let key;
  const audit = async (entry) => fs.appendFile(config.auditFile, `${JSON.stringify({
    at: new Date().toISOString(), operationId, operation: input.command, backupSetId: config.backupSetId,
    ...entry, durationMs: Date.now() - started
  })}\n`, { encoding: 'utf8', mode: 0o600 });
  await audit({ status: 'started' });
  try {
    key = await readKey(config.keyFile);
    await fs.mkdir(config.workDir, { recursive: true, mode: 0o700 });
    const common = { binDir: config.binDir, outputDir: config.outputDir, workDir: config.workDir,
      key, keyId: config.keyId, backupSetId: config.backupSetId };
    let result;
    if (input.command === 'create' || input.command === 'restore') {
      const password = await secretFile(config.database?.passwordFile);
      const { passwordFile, ...database } = config.database;
      const connection = { ...database, password };
      if (input.command === 'create') {
        const backup = await createBackup({ ...common, connection });
        result = { filename: backup.filename, createdAt: backup.manifest.createdAt, bytes: backup.bytes, verified: true };
      } else {
        if (!path.isAbsolute(input.file || '')) throw fail('BACKUP_CONFIG_INVALID');
        result = await restoreBackup({ ...common, connection, filename: input.file,
          expectedDatabase: input['confirm-database'], appRole: config.appRole });
      }
    } else if (input.command === 'verify') {
      if (!path.isAbsolute(input.file || '')) throw fail('BACKUP_CONFIG_INVALID');
      const archive = await openVerifiedArchive(input.file, key, config.workDir, config.keyId);
      try {
        if (archive.manifest.backupSetId !== config.backupSetId) throw fail('BACKUP_SET_MISMATCH');
        result = { verified: true, createdAt: archive.manifest.createdAt,
          note: '完整验密通过，不等于已完成数据库恢复演练。' };
      } finally { await archive.close(); }
    } else {
      const retention = { ...common, keepLatest: config.retention?.keepLatest, keepDays: config.retention?.keepDays };
      result = input.command === 'retention-plan'
        ? await retentionPlan(retention)
        : await applyRetention({ ...retention, confirmation: input['confirm-retention'] });
    }
    await audit({ status: 'succeeded', ...(result.bytes ? { bytes: result.bytes } : {}),
      ...(result.filename ? { file: path.basename(result.filename) } : {}),
      ...(result.removed ? { removed: result.removed } : {}) });
    return { ok: true, operation: input.command, operationId, ...result };
  } catch (error) {
    const code = typeof error.code === 'string' && /^[A-Z_]{3,80}$/.test(error.code) ? error.code : 'BACKUP_OPERATION_FAILED';
    await audit({ status: 'failed', code });
    throw Object.assign(new Error(MESSAGES[code] || '操作未完成，请检查私有运维配置；未输出数据库或密钥明文。'), { code });
  } finally { key?.fill(0); }
}

if (require.main === module) {
  main().then((result) => console.log(JSON.stringify(result, null, 2))).catch((error) => {
    const code = typeof error.code === 'string' && /^[A-Z_]{3,80}$/.test(error.code) ? error.code : 'BACKUP_OPERATION_FAILED';
    console.error(JSON.stringify({ ok: false, code, message: MESSAGES[code] || '操作未完成，请检查私有运维配置。' }));
    process.exitCode = 1;
  });
}

module.exports = { main };
