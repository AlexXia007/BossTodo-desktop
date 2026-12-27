const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createAdminApp } = require('../src/admin/app');
const { startAdminUserFixture } = require('./lib/admin-user-fixture');

async function main() {
  const fixture = await startAdminUserFixture();
  let app;
  try {
    await fixture.owner.query("INSERT INTO accounts(account_id,issuer,subject,email) VALUES('retry-account','https://identity.example.test','retry','retry@example.test')");
    await fixture.owner.query("INSERT INTO spaces(account_id,id) VALUES('retry-account','retry-space')");
    await fixture.owner.query("INSERT INTO devices(account_id,space_id,id,session_id,name) VALUES('retry-account','retry-space','retry-device','retry-session','Retry fixture')");
    await fixture.owner.query(`INSERT INTO tasks(account_id,space_id,id,title,detail,detail_mode,detail_items,status,list_id,sort_order,
      schedule_mode,repeat_rule,expected_result,owner_type,is_required,acceptance_required,acceptance_status,
      needs_codex_attention,codex_attention_reason,is_abandoned,is_pinned,is_deleted,created_at,updated_at)
      VALUES('retry-account','retry-space','retry-task','Retry fixture','','text','[]','todo','inbox',0,'none','{}','','boss',1,0,'none',0,'',0,0,0,$1,$1)`, [new Date().toISOString()]);
    await fixture.owner.query(`INSERT INTO cloud_reminder_subscriptions(account_id,space_id,subscription_id,device_id,target_key)
      VALUES('retry-account','retry-space','retry-subscription','retry-device','retry-target')`);
    for (const state of ['scheduled', 'delivered', 'dispatching', 'acknowledged', 'resolved', 'cancelled']) {
      await fixture.owner.query(`INSERT INTO cloud_reminder_occurrences(account_id,space_id,occurrence_id,reminder_id,task_id,remind_at,source_status,source_updated_at,source)
        VALUES('retry-account','retry-space',$1,$1,'retry-task',now(),'scheduled',now(),'{}'::jsonb)`, [state]);
      await fixture.owner.query(`INSERT INTO cloud_reminder_deliveries(account_id,space_id,delivery_id,occurrence_id,subscription_id,idempotency_key,state,last_error,next_attempt_at)
        VALUES('retry-account','retry-space',$1,$1,'retry-subscription',$2,$1,'known failure',now()+interval '1 hour')`, [state, `original-key-${state}`]);
    }
    app = createAdminApp({ pool: { query: (sql, values) => fixture.store.scoped('retry-account', db => db.query(sql, values)), async end() {} },
      auth: { async session(request) { return request.headers.cookie === 'admin=test' ? { id: 'admin' } : null; } },
      users: {}, releases: {}, publicOrigin: 'http://127.0.0.1/admin' });
    const retry = (id, reason = 'Confirmed transient provider failure') => app.inject({ method: 'POST', url: `/admin/api/v1/reminders/${id}/retry`, headers: { cookie: 'admin=test' }, payload: { reason } });
    assert.equal((await app.inject({ method: 'POST', url: '/admin/api/v1/reminders/scheduled/retry', payload: { reason: 'test' } })).statusCode, 401);
    assert.equal((await retry('scheduled', '')).statusCode, 400);
    const first = await retry('scheduled');
    assert.equal(first.statusCode, 200);
    assert.equal(first.json().data.idempotency_key, 'original-key-scheduled');
    assert.equal((await retry('scheduled')).statusCode, 409, 'a second click must not schedule another delivery');
    const row = (await fixture.owner.query("SELECT idempotency_key,last_error,next_attempt_at FROM cloud_reminder_deliveries WHERE delivery_id='scheduled'")).rows[0];
    assert.equal(row.idempotency_key, 'original-key-scheduled');
    assert.equal(row.last_error, '');
    assert(row.next_attempt_at <= new Date());
    assert.equal((await fixture.owner.query('SELECT count(*)::int total FROM cloud_reminder_deliveries')).rows[0].total, 6);
    for (const state of ['delivered', 'dispatching', 'acknowledged', 'resolved', 'cancelled']) {
      assert.equal((await retry(state)).statusCode, 409, `never retry ${state}`);
    }
    const makeRetryable = () => fixture.owner.query("UPDATE cloud_reminder_deliveries SET last_error='known failure' WHERE delivery_id='scheduled'");
    await makeRetryable();
    for (const [column, value, reset] of [['status', 'done', 'todo'], ['is_deleted', 1, 0], ['is_abandoned', 1, 0]]) {
      await fixture.owner.query(`UPDATE tasks SET ${column}=$1`, [value]);
      assert.equal((await retry('scheduled')).statusCode, 409);
      await fixture.owner.query(`UPDATE tasks SET ${column}=$1`, [reset]);
    }
    await fixture.owner.query("UPDATE accounts SET status='disabled'");
    assert.equal((await retry('scheduled')).statusCode, 409);
    await fixture.owner.query("UPDATE accounts SET status='active',notification_resume_after=now()+interval '1 minute'");
    assert.equal((await retry('scheduled')).statusCode, 409, 'do not replay accumulated disabled-account reminders');
    await fixture.owner.query('UPDATE accounts SET notification_resume_after=NULL');
    await fixture.owner.query("UPDATE cloud_reminder_subscriptions SET status='revoked'");
    assert.equal((await retry('scheduled')).statusCode, 409);
    await fixture.owner.query("UPDATE cloud_reminder_subscriptions SET status='active'");
    await fixture.owner.query('UPDATE devices SET revoked_at=now()');
    assert.equal((await retry('scheduled')).statusCode, 409);
    await fixture.owner.query('UPDATE devices SET revoked_at=NULL');
    await fixture.owner.query("UPDATE cloud_reminder_occurrences SET state='resolved' WHERE occurrence_id='scheduled'");
    assert.equal((await retry('scheduled')).statusCode, 409);
    const audit = (await fixture.owner.query("SELECT action,target FROM admin.audit WHERE action='retry_reminder'")).rows;
    assert.deepEqual(audit, [{ action: 'retry_reminder', target: 'scheduled' }]);
    const report = { status: 'passed', checks: ['authentication and reason required', 'known failure rescheduled with original idempotency key', 'duplicate click creates no extra delivery or audit success', 'delivered and in-flight states rejected', 'completed deleted and abandoned tasks rejected', 'disabled accounts and accumulated reminders rejected', 'revoked device subscription and resolved occurrence rejected'], completedAt: new Date().toISOString() };
    const output = path.resolve(__dirname, '../output/admin-reminder');
    await fs.mkdir(output, { recursive: true });
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report));
  } finally { await app?.close(); await fixture.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
