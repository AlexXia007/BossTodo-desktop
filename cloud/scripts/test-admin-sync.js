const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createAdminApp } = require('../src/admin/app');
const { startAdminUserFixture } = require('./lib/admin-user-fixture');

async function main() {
  const fixture = await startAdminUserFixture();
  let app;
  try {
    await fixture.owner.query("CREATE POLICY admin_fixture_read ON sync_conflicts FOR SELECT USING (current_user='bosstodo_admin_fixture')");
    for (const id of ['account-a', 'account-b']) {
      await fixture.owner.query('INSERT INTO accounts(account_id,issuer,subject,email) VALUES($1,$2,$1,$3)', [id, 'https://identity.example.test', `${id}@example.test`]);
      await fixture.owner.query('INSERT INTO spaces(account_id,id) VALUES($1,$2)', [id, `space-${id}`]);
    }
    const confidential = 'PRIVATE_TASK_BODY_MUST_NOT_LEAK';
    const cases = [
      ['fields', [{ fields: ['title'], base: { title: confidential }, local: confidential, remote: confidential }], 'FIELD_CONFLICT'],
      ['record', [{ fields: ['__record__'], key: confidential }], 'RECORD_CONFLICT'],
      ['cycle', [{ code: 'DEPENDENCY_CYCLE', fields: ['__structure__'], title: confidential }], 'DEPENDENCY_CYCLE'],
      ['references', [{ code: 'MISSING_REFERENCES', groups: [{ title: confidential }] }], 'MISSING_REFERENCES'],
      ['structure', [{ fields: ['__structure__'] }], 'STRUCTURE_CONFLICT'],
      ['ordering', [{ code: 'ORDERING_CONFLICT' }], 'ORDERING_CONFLICT'],
      ['state', [{ code: 'TASK_STATE_CONFLICT' }], 'TASK_STATE_CONFLICT'],
      ['unknown-code', [{ code: confidential, fields: [confidential] }], 'FIELD_CONFLICT'],
      ['legacy', { message: confidential }, 'UNKNOWN_CONFLICT'],
      ['empty', [], 'UNKNOWN_CONFLICT']
    ];
    for (const [index, [id, details]] of cases.entries()) {
      await fixture.owner.query(`INSERT INTO sync_conflicts(account_id,space_id,operation_id,details,created_at,resolved_at)
        VALUES('account-a','space-account-a',$1,$2::jsonb,$3,$4)`, [id, JSON.stringify(details), new Date(Date.UTC(2026, 10, 9, 0, index)), id === 'cycle' ? new Date() : null]);
    }
    await fixture.owner.query("INSERT INTO sync_conflicts(account_id,space_id,operation_id,details) VALUES('account-b','space-account-b','other','[]'::jsonb)");
    app = createAdminApp({ pool: { query: fixture.pool.query.bind(fixture.pool), async end() {} }, auth: { async session(request) { return request.headers.cookie === 'admin=test' ? { id: 'admin' } : null; } }, users: {}, releases: {}, publicOrigin: 'http://127.0.0.1/admin' });
    const request = url => app.inject({ method: 'GET', url: '/admin/api/v1/sync/conflicts' + url, headers: { cookie: 'admin=test' } });
    assert.equal((await app.inject({ method: 'GET', url: '/admin/api/v1/sync/conflicts' })).statusCode, 401);
    const response = await request('?accountId=account-a&pageSize=100');
    assert.equal(response.statusCode, 200);
    assert(!response.body.includes(confidential));
    assert(!response.body.includes('"details"'));
    assert(!response.body.includes('"local"'));
    const page = response.json().data;
    assert.equal(page.total, cases.length);
    for (const [id, , code] of cases) {
      const row = page.items.find(item => item.operation_id === id);
      assert.deepEqual(row.reasonCodes, [code]);
      assert(row.reason.length > 4);
      assert.equal(row.account_id, 'account-a');
    }
    assert.equal((await request('?status=resolved')).json().data.total, 1);
    assert.equal((await request('?status=unresolved')).json().data.total, cases.length);
    const first = (await request('?accountId=account-a&pageSize=2&sort=createdAt&order=asc')).json().data;
    const second = (await request('?accountId=account-a&pageSize=2&page=2&sort=createdAt&order=asc')).json().data;
    assert.deepEqual(first.items.map(row => row.operation_id), ['fields', 'record']);
    assert.deepEqual(second.items.map(row => row.operation_id), ['cycle', 'references']);
    assert.equal((await request('?status=invalid')).statusCode, 400);
    assert.equal((await request('?sort=details')).statusCode, 400);
    const report = { status: 'passed', checks: ['anonymous access denied', 'real PostgreSQL conflict classification', 'business text and snapshots excluded', 'unknown and legacy details handled without disclosure', 'account and status filtering', 'stable date sorting and pagination', 'invalid query rejected'], completedAt: new Date().toISOString() };
    const folder = path.resolve(__dirname, '../output/admin-sync');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report));
  } finally {
    await app?.close();
    await fixture.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
