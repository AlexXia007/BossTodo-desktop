const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const CloudSyncService = require('../src/sync-service');
const { accountId } = require('../src/auth');
const { startAdminUserFixture } = require('./lib/admin-user-fixture');

async function main() {
  const fixture = await startAdminUserFixture();
  try {
    const service = new CloudSyncService(fixture.owner);
    const issuer = 'https://identity.example.test/realms/bosstodo';
    const subject = `managed-profile-${crypto.randomUUID()}`;
    const principal = {
      issuer, subject, accountId: accountId(issuer, subject), sessionId: crypto.randomUUID(),
      email: 'old-claim@example.test', emailVerified: true, username: 'old-claim@example.test',
      displayName: 'Old token name', avatarUrl: 'https://old.example.test/avatar.png',
      phone: '+8613800000000', phoneVerified: true, timezone: 'Asia/Shanghai'
    };
    await service.account(principal);

    const managed = {
      email: 'corrected@example.test', username: 'corrected@example.test',
      displayName: '管理员修正后的昵称', avatarUrl: '', phone: '', timezone: 'America/Los_Angeles'
    };
    await fixture.owner.query(`UPDATE accounts SET email=$2 WHERE account_id=$1`, [principal.accountId, managed.email]);
    await fixture.owner.query(`UPDATE account_profiles SET username=$2,display_name=$3,avatar_url=$4,phone=$5,
      email=$6,timezone=$7,email_verified_at=NULL,phone_verified_at=NULL,identity_managed_at=now(),updated_at=now()
      WHERE account_id=$1`, [principal.accountId, managed.username, managed.displayName, managed.avatarUrl,
      managed.phone, managed.email, managed.timezone]);
    await fixture.owner.query(`UPDATE account_login_identifiers SET value_normalized=$2,value_display=$3,verified_at=NULL,updated_at=now()
      WHERE account_id=$1 AND kind='email'`, [principal.accountId, managed.email.toLowerCase(), managed.email]);
    await fixture.owner.query(`DELETE FROM account_login_identifiers WHERE account_id=$1 AND kind='phone'`, [principal.accountId]);

    const refreshed = await service.account({ ...principal, email: 'old-claim@example.test', emailVerified: true,
      username: 'old-claim@example.test', displayName: 'Old token name', avatarUrl: 'https://old.example.test/avatar.png',
      phone: '+8613800000000', phoneVerified: true, timezone: 'Asia/Shanghai' });
    assert.equal(refreshed.profile.email, managed.email);
    assert.equal(refreshed.profile.username, managed.username);
    assert.equal(refreshed.profile.displayName, managed.displayName);
    assert.equal(refreshed.profile.avatarUrl, managed.avatarUrl);
    assert.equal(refreshed.profile.phone, managed.phone);
    assert.equal(refreshed.profile.timezone, managed.timezone);
    assert.equal(refreshed.profile.emailVerifiedAt, null);
    assert.equal(refreshed.profile.phoneVerifiedAt, null);

    const identifiers = await fixture.owner.query('SELECT kind,value_normalized,verified_at FROM account_login_identifiers WHERE account_id=$1 ORDER BY kind', [principal.accountId]);
    assert.deepEqual(identifiers.rows.map(row => [row.kind, row.value_normalized]), [
      ['email', managed.email], ['username', managed.username]
    ]);
    assert.equal(identifiers.rows.every(row => row.verified_at === null), true);
    process.stdout.write('PASS login claim sync preserves admin-managed profile values, cleared fields and verification state\n');
  } finally {
    await fixture.close();
  }
}

main().catch(error => { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; });
