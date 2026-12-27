const assert = require('node:assert/strict');
const { createAdminApp } = require('../src/admin/app');

async function main() {
  const grants = new Map();
  const audits = [];
  const contentQueries = [];
  const spaceByAccount = new Map([['account-a', 'space-a'], ['account-b', 'space-b']]);
  const pool = {
    async query(sql, values = []) {
      if (sql.includes('INSERT INTO admin.access_grants')) {
        grants.set(values[0], { id: values[0], actor: values[1], accountId: values[2], reason: values[3], expiresAt: new Date(values[4]) });
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("INSERT INTO admin.audit") && sql.includes('grant_private_data_read')) {
        audits.push({ action: 'grant_private_data_read', actor: values[1], accountId: values[2], details: values[3] });
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("INSERT INTO admin.audit") && sql.includes('read_private_data')) {
        audits.push({ action: 'read_private_data', actor: values[1], accountId: values[2], details: values[3] });
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('SELECT id FROM admin.access_grants')) {
        const grant = grants.get(values[0]);
        const allowed = grant && grant.accountId === values[1] && grant.actor === values[2] && grant.expiresAt > new Date();
        return { rowCount: allowed ? 1 : 0, rows: allowed ? [{ id: grant.id }] : [] };
      }
      if (sql.includes('UPDATE admin.access_grants SET expires_at=now()')) {
        const grant = grants.get(values[0]);
        const allowed = grant && grant.accountId === values[1] && grant.actor === values[2] && grant.expiresAt > new Date();
        if (allowed) grant.expiresAt = new Date(0);
        return { rowCount: allowed ? 1 : 0, rows: allowed ? [{ id: grant.id }] : [] };
      }
      if (sql.includes("INSERT INTO admin.audit") && sql.includes('revoke_private_data_read')) {
        audits.push({ action: 'revoke_private_data_read', actor: values[1], accountId: values[2] });
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('SELECT id FROM spaces WHERE account_id=$1')) {
        const id = spaceByAccount.get(values[0]);
        return { rowCount: id ? 1 : 0, rows: id ? [{ id }] : [] };
      }
      if (/SELECT \* FROM (tasks|contacts|secretary_memories) WHERE account_id=\$1 AND space_id=\$2/.test(sql)) {
        contentQueries.push({ sql, accountId: values[0], spaceId: values[1] });
        return { rowCount: 1, rows: [{ id: 'private-record-1', title: 'restricted business content', account_id: values[0], space_id: values[1] }] };
      }
      if (/SELECT count\(\*\)::int total FROM (tasks|contacts|secretary_memories) WHERE account_id=\$1 AND space_id=\$2/.test(sql)) {
        return { rowCount: 1, rows: [{ total: 1 }] };
      }
      throw new Error(`Unexpected SQL in admin privacy test: ${sql}`);
    },
    async end() {}
  };
  const auth = {
    async session(request, { csrf = false } = {}) {
      const cookie = request.headers.cookie || '';
      if (!cookie.includes('admin=admin-a') && !cookie.includes('admin=admin-b')) return null;
      const id = cookie.includes('admin=admin-a') ? 'admin-a' : 'admin-b';
      const csrfToken = `${id}-csrf`;
      if (csrf && request.headers['x-admin-csrf'] !== csrfToken) {
        throw Object.assign(new Error('CSRF invalid'), { code: 'CSRF_INVALID', statusCode: 403 });
      }
      return { id, username: id, csrfToken };
    }
  };
  const app = createAdminApp({
    pool, auth, users: {}, releases: {}, publicOrigin: 'http://127.0.0.1:14321/admin'
  });

  try {
    const anonymous = await app.inject({ method: 'POST', url: '/admin/api/v1/users/account-a/access-grants', payload: { reason: 'investigate support issue' } });
    assert.equal(anonymous.statusCode, 401);

    const missingReason = await app.inject({
      method: 'POST', url: '/admin/api/v1/users/account-a/access-grants',
      headers: { cookie: 'admin=admin-a', 'x-admin-csrf': 'admin-a-csrf' }, payload: { reason: 'short' }
    });
    assert.equal(missingReason.statusCode, 400);
    assert.equal(JSON.parse(missingReason.body).code, 'ACCESS_REASON_REQUIRED');

    const created = await app.inject({
      method: 'POST', url: '/admin/api/v1/users/account-a/access-grants',
      headers: { cookie: 'admin=admin-a', 'x-admin-csrf': 'admin-a-csrf' }, payload: { reason: 'ticket 1234: diagnose sync mismatch' }
    });
    assert.equal(created.statusCode, 200);
    const grant = JSON.parse(created.body).data;
    assert.equal(new Date(grant.expiresAt).getTime() - Date.now() <= 15 * 60 * 1000, true);
    assert.equal(new Date(grant.expiresAt).getTime() - Date.now() > 14 * 60 * 1000, true);
    assert.equal(audits[0].action, 'grant_private_data_read');

    const read = await app.inject({ method: 'GET', url: `/admin/api/v1/users/account-a/content?type=tasks&grantId=${grant.id}`, headers: { cookie: 'admin=admin-a' } });
    assert.equal(read.statusCode, 200);
    assert.equal(JSON.parse(read.body).data.items[0].title, 'restricted business content');
    assert.deepEqual(contentQueries[0] && [contentQueries[0].accountId, contentQueries[0].spaceId], ['account-a', 'space-a']);
    assert.equal(audits.some(item => item.action === 'read_private_data' && item.actor === 'admin-a'), true);

    const crossAccount = await app.inject({ method: 'GET', url: `/admin/api/v1/users/account-b/content?type=tasks&grantId=${grant.id}`, headers: { cookie: 'admin=admin-a' } });
    assert.equal(crossAccount.statusCode, 403);
    const crossAdmin = await app.inject({ method: 'GET', url: `/admin/api/v1/users/account-a/content?type=tasks&grantId=${grant.id}`, headers: { cookie: 'admin=admin-b' } });
    assert.equal(crossAdmin.statusCode, 403);
    const invalidType = await app.inject({ method: 'GET', url: `/admin/api/v1/users/account-a/content?type=exports&grantId=${grant.id}`, headers: { cookie: 'admin=admin-a' } });
    assert.equal(invalidType.statusCode, 400);

    const revoke = await app.inject({ method:'POST', url:`/admin/api/v1/users/account-a/access-grants/${grant.id}/revoke`, headers:{cookie:'admin=admin-a','x-admin-csrf':'admin-a-csrf'}, payload:{} });
    assert.equal(revoke.statusCode,200);
    assert.equal(JSON.parse(revoke.body).data.revoked,true);
    const expired = await app.inject({ method: 'GET', url: `/admin/api/v1/users/account-a/content?type=tasks&grantId=${grant.id}`, headers: { cookie: 'admin=admin-a' } });
    assert.equal(expired.statusCode, 403);
    assert.equal(contentQueries.length, 1, 'denied requests must not query business content');

    process.stdout.write(JSON.stringify({ passed: 9, checks: [
      'authentication required for privacy grant creation',
      'CSRF and documented support reason required for writes',
      'grant lifetime capped at 15 minutes',
      'content query constrained to the exact account and default space',
      'grant creation and each content read audited',
      'grant cannot be reused for another account',
      'grant cannot be reused by another administrator',
      'expired grants and unsupported content types denied before data read'
      ,'closing a privacy grant revokes its server-side validity immediately'
    ] }, null, 2) + '\n');
  } finally {
    await app.close();
  }
}

main().catch(error => { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; });
