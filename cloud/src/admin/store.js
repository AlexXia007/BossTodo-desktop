const crypto = require('node:crypto');

function fail(code, message, statusCode = 400) { return Object.assign(new Error(message), { code, statusCode }); }
function pagination(query = {}) {
  const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
  const pageSize = Math.max(1, Math.min(100, Number(query.pageSize) || 25));
  return { page, pageSize, offset: (page - 1) * pageSize };
}
function clean(value) {
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/password|token|cookie|secret|authorization|credential/i.test(key)).map(([k, v]) => [k, clean(v)]));
  return value;
}
class AdminStore {
  constructor(pool) { this.pool = pool; }
  async scoped(accountId, fn) {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SELECT set_config('bosstodo.account_id',$1,true)", [accountId]);
      await db.query("SET LOCAL statement_timeout='15s'");
      const result = await fn(db); await db.query('COMMIT'); return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; } finally { db.release(); }
  }
  async audit(actor, action, target = '', details = {}, outcome = 'succeeded') {
    const id = crypto.randomUUID();
    await this.pool.query('INSERT INTO admin.audit(id,actor,action,target,outcome,details) VALUES($1,$2,$3,$4,$5,$6)',
      [id, typeof actor === 'string' ? actor : actor.id || actor.subject, action, String(target), outcome, clean(details)]);
    return id;
  }
  async runOperation(actor, kind, target, input, execute) {
    const id = crypto.randomUUID();
    await this.pool.query('INSERT INTO admin.operations(id,actor,kind,target,input) VALUES($1,$2,$3,$4,$5)',
      [id, typeof actor === 'string' ? actor : actor.id || actor.subject, kind, target, clean(input)]);
    try {
      const result = await execute({ id });
      await this.pool.query("UPDATE admin.operations SET status='succeeded',result=$2,updated_at=now() WHERE id=$1", [id, clean(result)]);
      await this.audit(actor, kind, target, { operationId: id });
      return { ...result, operationId: id };
    } catch (error) {
      await this.pool.query("UPDATE admin.operations SET status='failed',error_code=$2,updated_at=now() WHERE id=$1", [id, String(error.code || 'OPERATION_FAILED').slice(0,120)]);
      await this.audit(actor, kind, target, { operationId: id, code: error.code || 'OPERATION_FAILED' }, 'failed');
      error.operationId = id; throw error;
    }
  }
}
module.exports = { AdminStore, pagination, fail, clean };
