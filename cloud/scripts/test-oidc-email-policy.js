const assert = require('node:assert/strict');
const http = require('node:http');
const { createVerifier } = require('../src/auth');

async function main() {
  const { generateKeyPair, exportJWK, SignJWT } = await import('jose');
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const key = { ...(await exportJWK(publicKey)), kid: 'email-policy-test', alg: 'RS256', use: 'sig' };
  const jwks = http.createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ keys: [key] }));
  });
  await new Promise((resolve) => jwks.listen(0, '127.0.0.1', resolve));
  const issuer = `http://127.0.0.1:${jwks.address().port}/realms/test`;
  const sign = (emailVerified) => new SignJWT({
    email: 'new-user@example.test', email_verified: emailVerified,
    sid: 'session-email-policy', azp: 'bosstodo-desktop'
  }).setProtectedHeader({ alg: 'RS256', kid: key.kid })
    .setSubject('new-user').setIssuer(issuer).setAudience('bosstodo-cloud')
    .setIssuedAt().setExpirationTime('10m').sign(privateKey);
  try {
    const token = await sign(false);
    const strict = createVerifier({ issuer, audience: 'bosstodo-cloud', jwksUrl: `${issuer}/jwks`, allowLoopback: true });
    await assert.rejects(strict(`Bearer ${token}`), { code: 'AUTH_INVALID' });

    const registrationMode = createVerifier({
      issuer, audience: 'bosstodo-cloud', jwksUrl: `${issuer}/jwks`,
      allowLoopback: true, requireEmailVerified: false
    });
    const principal = await registrationMode(`Bearer ${token}`);
    assert.equal(principal.emailVerified, false);
    assert.equal(principal.subject, 'new-user');
    console.log(JSON.stringify({ ok: true, strictRejectsUnverified: true, registrationModeAcceptsUnverified: true }));
  } finally {
    await new Promise((resolve) => jwks.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
