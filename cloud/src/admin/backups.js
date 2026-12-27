const crypto = require('node:crypto');
const { fail } = require('./store');

class AdminBackups {
  constructor({ store, driver = null }) {
    Object.assign(this, { store, driver });
    this.pending = new Set();
  }

  capabilities() {
    const enabled = Boolean(this.driver);
    return { executionEnabled: enabled, createEnabled: enabled, verifyEnabled: enabled, restoreTestEnabled: enabled,
      reason: enabled ? '' : '尚未配置完整备份的密钥和隔离恢复环境，请联系系统维护人员。' };
  }

  async execute(actor, input) {
    if (!this.driver) throw fail('BACKUP_NOT_CONFIGURED', this.capabilities().reason, 503);
    const action = input.action;
    if (!['create', 'verify', 'restore-test'].includes(action)) throw fail('BACKUP_ACTION_INVALID', '请选择有效备份操作');
    const id = action === 'create' ? crypto.randomUUID() : String(input.backupId || '');
    if (!/^[a-f0-9-]{36}$/.test(id)) throw fail('BACKUP_NOT_FOUND', '备份记录不存在', 404);
    if (action !== 'create') {
      const row = await this.store.pool.query('SELECT status FROM admin.backups WHERE id=$1', [id]);
      if (!row.rowCount || !['ready', 'verified', 'restored'].includes(row.rows[0].status)) throw fail('BACKUP_NOT_READY', '备份尚未创建完成或已失效', 409);
    }
    if (action === 'restore-test' && input.confirmation !== id) throw fail('RESTORE_CONFIRMATION_REQUIRED', '请确认所选备份后再开始隔离恢复验证');
    const operationId = crypto.randomUUID();
    await this.store.pool.query("INSERT INTO admin.operations(id,actor,kind,target,input,status) VALUES($1,$2,$3,$4,$5,'running')",
      [operationId, actor.id, `backup_${action}`, id, { action, backupId: id }]);
    if (action === 'create') await this.store.pool.query("INSERT INTO admin.backups(id,operation_id,status) VALUES($1,$2,'creating')", [id, operationId]);
    const job = this.run(actor, action, id, operationId);
    this.pending.add(job);
    job.finally(() => this.pending.delete(job)).catch(() => {});
    return { operationId, backupId: id, status: 'running' };
  }

  async run(actor, action, id, operationId) {
    const db = await this.store.pool.connect();
    let locked = false;
    try {
      locked = (await db.query('SELECT pg_try_advisory_lock(1886022761, 2) AS locked')).rows[0].locked;
      if (!locked) throw fail('BACKUP_ALREADY_RUNNING', '已有备份作业正在执行');
      const result = action === 'create' ? await this.driver.create(id)
        : action === 'verify' ? await this.driver.verify(id) : await this.driver.restoreTest(id);
      await db.query(`UPDATE admin.backups SET status=$2,metadata=metadata || $3::jsonb,verified_at=now(),operation_id=$4 WHERE id=$1`,
        [id, action === 'restore-test' ? 'restored' : action === 'verify' ? 'verified' : 'ready', result, operationId]);
      await db.query("UPDATE admin.operations SET status='succeeded',result=$2,updated_at=now() WHERE id=$1", [operationId, { backupId: id, ...result }]);
      await this.store.audit(actor, `backup_${action}`, id, { operationId, includes: result.includes, restored: result.restored });
    } catch (error) {
      const code = /^[A-Z_]{3,80}$/.test(error.code || '') ? error.code : 'BACKUP_OPERATION_FAILED';
      if (action === 'create') await db.query("UPDATE admin.backups SET status='failed',metadata=$2 WHERE id=$1", [id, { errorCode: code }]);
      const verification = error.verification && {
        component: error.verification.component,
        schemaMatches: error.verification.schemaMatches === true,
        changedTables: error.verification.changedTables,
      };
      await db.query("UPDATE admin.operations SET status='failed',error_code=$2,result=$3,updated_at=now() WHERE id=$1", [operationId, code, verification ? { verification } : null]);
      await this.store.audit(actor, `backup_${action}`, id, { operationId, code }, 'failed');
    } finally {
      if (locked) await db.query('SELECT pg_advisory_unlock(1886022761, 2)').catch(() => {});
      db.release();
    }
  }

  async close() { await Promise.allSettled([...this.pending]); }
}

module.exports = { AdminBackups };
