const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { issueAgentToken, verifyAgentToken } = require('../src/agent-token');

function main() {
  const secret = crypto.randomBytes(32).toString('base64url');
  const token = issueAgentToken({
    accountId: 'account-test', agentId: 'agent-test', clientId: 'codex',
    scopes: ['tasks:read'], tokenVersion: 1
  }, secret);
  assert.match(token, /^bosstodo_at_/);
  const payload = verifyAgentToken(token, secret);
  assert.equal(payload.accountId, 'account-test');
  assert.equal(payload.agentId, 'agent-test');
  assert.deepEqual(payload.scopes, ['tasks:read']);
  assert.throws(() => verifyAgentToken(token, `${secret}x`), /签名无效/);
  const expired = issueAgentToken({
    accountId: 'account-test', agentId: 'agent-test', clientId: 'codex',
    scopes: ['tasks:read'], tokenVersion: 1, expiresInSeconds: -1
  }, secret);
  assert.throws(() => verifyAgentToken(expired, secret), /已过期/);
  console.log(JSON.stringify({ passed: 4, checks: ['issue and verify', 'payload isolation', 'signature rejection', 'expiry rejection'] }, null, 2));
}

try { main(); } catch (error) { console.error(error); process.exitCode = 1; }
