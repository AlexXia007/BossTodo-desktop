const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { generateKeyPair, exportJWK, SignJWT } = require('jose');
const { AdminAuth } = require('../src/admin/auth');
const { AdminIdentity } = require('../src/admin/identity');
const crypto = require('node:crypto');

function assertBootstrapPassword(credential) {
  const data = JSON.parse(credential.credentialData);
  const secret = JSON.parse(credential.secretData);
  assert.equal(data.algorithm, 'pbkdf2-sha256');
  assert.equal(crypto.pbkdf2Sync('123456', Buffer.from(secret.salt, 'base64'), data.hashIterations, 32, 'sha256').toString('base64'), secret.value);
  assert.equal(credential.value, undefined);
}

async function main() {
  const localRealm = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../docker/local-keycloak/bosstodo-admin-realm.json'), 'utf8'));
  const identityRealm = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../docker/local-keycloak/bosstodo-mcp-realm.json'), 'utf8'));
  const managementClient=identityRealm.clients.find(client=>client.clientId==='bosstodo-admin-service');
  assert.equal(managementClient.serviceAccountsEnabled,true);
  assert.equal(managementClient.directAccessGrantsEnabled,false);
  assert.equal(identityRealm.clientScopeMappings['realm-management'][0].client,'bosstodo-admin-service');
  const proxy=fs.readFileSync(path.resolve(__dirname,'../deploy/nginx-bosstodo-locations.conf'),'utf8');
  for(const entry of ['/bosstodo/admin/','/bosstodo/identity/realms/bosstodo-admin/']){
    const section=proxy.slice(proxy.indexOf(`location ^~ ${entry} {`)).split('}')[0];
    assert.match(section,/allow 127\.0\.0\.1;/);
    assert.match(section,/deny all;/);
  }
  const management = new AdminIdentity({baseUrl:'https://identity.example.test',realm:'users',clientId:'manager',clientSecret:'test-secret',fetchImpl:async(_url,options)=>{
    assert.equal(options.body.get('grant_type'),'client_credentials');
    assert.equal(options.body.has('username'),false);
    assert.equal(options.body.has('password'),false);
    return Response.json({access_token:'test-only',expires_in:300});
  }});
  assert.equal(await management.managementToken(),'test-only');
  const localAdmin = localRealm.users.find(user => user.username === 'admin');
  assert.equal(localRealm.registrationAllowed, false);
  assert.equal(localRealm.passwordPolicy.includes('length(8)'), true);
  assertBootstrapPassword(localAdmin.credentials[0]);
  assert.equal(localAdmin.credentials[0].temporary, true);
  assert.equal(localAdmin.requiredActions.includes('UPDATE_PASSWORD'), true);
  assert.equal(localRealm.clients[0].protocolMappers.some(mapper => mapper.protocolMapper === 'oidc-audience-mapper'
    && mapper.config['included.custom.audience'] === 'bosstodo-admin'), true);

  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bosstodo-admin-realm-'));
  try {
    const output = path.join(temporaryRoot, 'fresh-deploy');
    const generated = spawnSync(process.execPath, [path.resolve(__dirname, 'prepare-server-deploy.cjs'), output,
      'https://admin.example.test/bosstodo', 'owner@example.test'], { encoding: 'utf8', windowsHide: true });
    assert.equal(generated.status, 0, generated.stderr);
    for (const excluded of ['node_modules', 'output', 'dist']) {
      assert.equal(fs.existsSync(path.join(output, 'admin-ui', excluded)), false);
    }
    const deployedRealm = JSON.parse(fs.readFileSync(path.join(output, 'docker/server-keycloak/bosstodo-admin-realm.json'), 'utf8'));
    const deployedAdmin = deployedRealm.users.find(user => user.username === 'admin');
    assertBootstrapPassword(deployedAdmin.credentials[0]);
    assert.equal(deployedAdmin.credentials[0].temporary, true);
    assert.equal(deployedAdmin.requiredActions.includes('UPDATE_PASSWORD'), true);
    assert.equal(deployedRealm.passwordPolicy.includes('length(8)'), true);
    assert.equal(deployedRealm.clients[0].protocolMappers.some(mapper => mapper.protocolMapper === 'oidc-audience-mapper'
      && mapper.config['included.custom.audience'] === 'bosstodo-admin'), true);

    const preserved = path.join(temporaryRoot, 'preserved-deploy');
    fs.mkdirSync(preserved);
    const marker = path.join(preserved, 'keep.txt');
    fs.writeFileSync(marker, 'preserve existing deployment output', 'utf8');
    const refused = spawnSync(process.execPath, [path.resolve(__dirname, 'prepare-server-deploy.cjs'), preserved,
      'https://admin.example.test/bosstodo', 'owner@example.test'], { encoding: 'utf8', windowsHide: true });
    assert.notEqual(refused.status, 0);
    assert.equal(fs.readFileSync(marker, 'utf8'), 'preserve existing deployment output');
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }

  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'admin-auth-test-key';
  jwk.alg = 'RS256';
  jwk.use = 'sig';

  const issuer = 'http://identity.test/realms/bosstodo-admin';
  const clientId = 'bosstodo-admin';
  const attempts = new Map();
  const sessions = new Map();
  const admins = new Map();
  let roles = ['bosstodo-admin'];
  let pendingAttempt;
  const pool = {
    async query(sql, values = []) {
      if (sql.includes('INSERT INTO admin.login_attempts')) {
        attempts.set(values[1], { id: values[0], state: values[1], verifier: values[2], nonce: values[3] });
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('DELETE FROM admin.login_attempts WHERE expires_at<=now()')) return { rowCount: 0, rows: [] };
      if (sql.includes('DELETE FROM admin.login_attempts WHERE state=$1')) {
        const attempt = attempts.get(values[0]);
        attempts.delete(values[0]);
        return { rowCount: attempt ? 1 : 0, rows: attempt ? [attempt] : [] };
      }
      if (sql.includes('INSERT INTO admin.admin_users')) {
        admins.set(values[0], { username: values[1], status: 'active' });
        return { rowCount: 1, rows: [{ status: 'active' }] };
      }
      if (sql.includes('INSERT INTO admin.sessions')) {
        sessions.set(values[0], { subject: values[1], username: values[2], csrf: values[3], revoked: false });
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('SELECT s.subject,s.username,s.csrf,u.status FROM admin.sessions')) {
        const row = sessions.get(values[0]);
        return { rowCount: row && !row.revoked ? 1 : 0, rows: row && !row.revoked
          ? [{ subject: row.subject, username: row.username, csrf: row.csrf, status: admins.get(row.subject)?.status }]
          : [] };
      }
      if (sql.includes('SELECT id FROM admin.sessions WHERE subject=$1')) {
        const found = [...sessions.entries()].find(([, row]) => row.subject === values[0] && !row.revoked);
        return { rowCount: found ? 1 : 0, rows: found ? [{ id: found[0] }] : [] };
      }
      if (sql.includes('UPDATE admin.sessions SET revoked_at=now() WHERE id=$1')) {
        const row = sessions.get(values[0]);
        if (row) row.revoked = true;
        return { rowCount: row ? 1 : 0, rows: [] };
      }
      throw new Error(`Unexpected SQL in admin auth test: ${sql}`);
    }
  };

  const identity = http.createServer((request, response) => {
    if (request.url === '/jwks') {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise(resolve => identity.listen(0, '127.0.0.1', resolve));
  const { port } = identity.address();
  const auth = new AdminAuth({
    pool, issuer, audience: clientId, clientId, clientSecret: 'test-client-secret',
    jwksUrl: `http://127.0.0.1:${port}/jwks`, tokenUrl: 'http://identity.test/token',
    authorizeUrl: 'http://identity.test/authorize', publicOrigin: 'https://admin.test/bosstodo/admin',
    fetchImpl: async (_url, options) => {
      const body = new URLSearchParams(options.body);
      assert.equal(body.get('grant_type'), 'authorization_code');
      assert.equal(body.get('client_id'), clientId);
      assert.equal(body.get('redirect_uri'), 'https://admin.test/bosstodo/admin/auth/callback');
      assert.equal(body.get('code_verifier'), pendingAttempt.verifier);
      const idToken = await new SignJWT({ nonce: pendingAttempt.nonce, preferred_username: 'admin', realm_access: { roles } })
        .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
        .setIssuer(issuer).setAudience(clientId).setSubject('admin-subject').setIssuedAt().setExpirationTime('5m').sign(privateKey);
      return new Response(JSON.stringify({ id_token: idToken, access_token: 'access-test', refresh_token: 'refresh-test', expires_in: 300 }), {
        status: 200, headers: { 'content-type': 'application/json' }
      });
    }
  });

  try {
    const startReply = { headers: {}, header(name, value) { this.headers[name] = value; return this; }, redirect(value) { this.location = value; return this; } };
    await auth.start({ ip: '127.0.0.1' }, startReply);
    const authorization = new URL(startReply.location);
    const state = authorization.searchParams.get('state');
    pendingAttempt = attempts.get(state);
    assert.equal(authorization.searchParams.get('response_type'), 'code');
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorization.searchParams.get('redirect_uri'), 'https://admin.test/bosstodo/admin/auth/callback');
    assert.match(authorization.searchParams.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/);

    const callbackReply = { headers: {}, header(name, value) { this.headers[name] = value; return this; }, redirect(value) { this.location = value; return this; } };
    await assert.rejects(auth.callback({ ip: '127.0.0.1', headers: {}, query: { code: 'auth-code', state } }, callbackReply), { code: 'LOGIN_STATE_INVALID' });
    await auth.callback({ ip: '127.0.0.1', headers: { cookie: `bosstodo_admin_login=${state}` }, query: { code: 'auth-code', state } }, callbackReply);
    assert.equal(callbackReply.location, 'https://admin.test/bosstodo/admin/');
    const cookie = callbackReply.headers['Set-Cookie'];
    assert.match(cookie, /Path=\/bosstodo\/admin; HttpOnly; SameSite=Strict; Max-Age=28800; Secure/);
    const rawCookie = cookie.match(/^bosstodo_admin_session=([^;]+)/)[1];
    const request = { headers: { cookie: `bosstodo_admin_session=${rawCookie}` } };
    const actor = await auth.session(request);
    assert.equal(actor.username, 'admin');
    await assert.rejects(auth.session(request, { csrf: true }), { code: 'CSRF_INVALID' });
    request.headers['x-admin-csrf'] = actor.csrfToken;
    assert.equal((await auth.session(request, { csrf: true })).id, actor.id);
    await assert.rejects(auth.callback({ ip: '127.0.0.1', headers: { cookie: `bosstodo_admin_login=${state}` }, query: { code: 'auth-code', state } }, callbackReply), { code: 'LOGIN_STATE_INVALID' });

    const sessionId = [...sessions.entries()].find(([, row]) => row.subject === actor.id)[0];
    const passwordAuth = new AdminAuth({ pool, issuer, audience: clientId, clientId, clientSecret: 'test-client-secret',
      jwksUrl: `http://127.0.0.1:${port}/jwks`, tokenUrl: 'http://identity-internal.test/realms/bosstodo-admin/protocol/openid-connect/token',
      authorizeUrl: 'http://identity.test/authorize', publicOrigin: 'https://admin.test/bosstodo/admin',
      fetchImpl: async (url, options) => {
        assert.equal(String(url), 'http://identity-internal.test/realms/bosstodo-admin/bosstodo-account/password');
        assert.equal(options.headers.authorization, 'Bearer admin-access-token');
        assert.equal(JSON.parse(options.body).currentPassword, 'old-password');
        assert.equal(JSON.parse(options.body).newPassword.length >= 8, true);
        return new Response(null, { status: 204 });
      }
    });
    passwordAuth.sessionTokens.set(sessionId, { accessToken: 'admin-access-token', expiresAt: Date.now() + 60_000 });
    assert.deepEqual(await passwordAuth.changeOwnPassword(actor, 'old-password', 'new-password-8'), { changed: true });

    await auth.start({ ip: '127.0.0.2' }, startReply);
    pendingAttempt = attempts.get(new URL(startReply.location).searchParams.get('state'));
    roles = [];
    const otherState = new URL(startReply.location).searchParams.get('state');
    await assert.rejects(auth.callback({ ip: '127.0.0.2', headers: { cookie: `bosstodo_admin_login=${otherState}` }, query: { code: 'auth-code', state: otherState } }, callbackReply), { code: 'ADMIN_FORBIDDEN' });
    assert.equal(sessions.size, 1, 'non-admin login must not create a session');

    process.stdout.write(JSON.stringify({ passed: 12, checks: [
      'user management uses a scoped service account without a human username or password grant',
      'local and production bootstrap realms disable registration and require first-login password change at 8+ characters',
      'server package generation refuses to overwrite an existing output directory',
      'admin realm emits the dedicated audience required by password self-service',
      'OIDC authorization code flow with PKCE and exact callback URI',
      'one-time state and nonce validation',
      'signed ID token issuer and audience verification',
      'admin realm role required before session creation',
      'HttpOnly, SameSite and Secure session cookie attributes',
      'CSRF token required for state-changing requests',
      'administrator password change uses the admin realm session and dedicated self-service endpoint',
      'replayed authorization state rejected'
    ] }, null, 2) + '\n');
  } finally {
    await new Promise(resolve => identity.close(resolve));
  }
}

main().catch(error => { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; });
