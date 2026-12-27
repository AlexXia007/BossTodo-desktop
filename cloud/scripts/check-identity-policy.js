const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const policy = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/identity-realm.json'), 'utf8'));
assert.equal(policy.sslRequired, 'all');
assert(policy.verifyEmail && policy.registrationAllowed && policy.resetPasswordAllowed);
assert(policy.registrationEmailAsUsername && !policy.duplicateEmailsAllowed);
assert(policy.bruteForceProtected && policy.failureFactor <= 5);
assert(policy.revokeRefreshToken && policy.refreshTokenMaxReuse === 0);
assert(policy.accessTokenLifespan <= 300);
assert(policy.actionTokenGeneratedByUserLifespan <= 900);
assert(policy.passwordPolicy.includes('length(8)'));
assert(!policy.users && !policy.smtpServer, 'Account or SMTP credentials must not be stored in policy');
assert.equal(policy.clients.length, 1);
const client = policy.clients[0];
assert(client.publicClient && !client.secret && client.standardFlowEnabled);
assert(!client.implicitFlowEnabled && !client.directAccessGrantsEnabled && !client.serviceAccountsEnabled);
assert.equal(client.fullScopeAllowed, false);
assert.deepEqual(client.redirectUris, ['http://127.0.0.1/callback']);
assert.deepEqual(client.webOrigins, []);
assert.equal(client.attributes['pkce.code.challenge.method'], 'S256');
assert(client.defaultClientScopes.includes('basic'));
assert(client.optionalClientScopes.includes('offline_access'));
console.log(JSON.stringify({ ok: true, source: 'config/identity-realm.json',
  runtimeVerified: false, note: 'Static policy gate; run both real identity journeys before release.' }, null, 2));
