'use strict';

// Run: node scripts/test-admin-live.cjs
// Existing admin password: ADMIN_LIVE_PASSWORD. Optional first replacement:
// ADMIN_LIVE_NEW_PASSWORD. Windows caches the replacement using user DPAPI;
// other platforms require ADMIN_LIVE_NEW_PASSWORD for bootstrap/repeated runs.
// ADMIN_LIVE_OPERATION_TIMEOUT_MS controls async backup polling (default 5 min).
// ADMIN_LIVE_SCOPE=admin-pages skips isolated user creation and backup execution.
// ADMIN_LIVE_SCOPE=users-releases repeats user/release checks without a known-failing backup.
// ADMIN_LIVE_RESUME_RELEASE_REPORT permits publishing only this runner's proven,
// fully uploaded local draft after a browser interruption; files are never overwritten.
// ADMIN_LIVE_SCOPE=release-withdraw plus ADMIN_LIVE_RELEASE_EVIDENCE withdraws
// only the local acceptance release with proven publication/download evidence.
// Fresh acceptance: ADMIN_LIVE_RELEASE_VERSION=2.0.4 and ADMIN_LIVE_INSTALLER
// must reference the real NSIS build; its matching .exe.blockmap is required.
// This runner never mocks HTTP, starts compose, seeds SQL, or edits UI sources.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const root = path.resolve(__dirname, '..');
const { chromium } = require(path.join(root, 'admin-ui/node_modules/playwright'));
const composeArgs = ['compose', '-f', path.join(root, 'docker-compose.local.yml')];
const adminOrigin = process.env.ADMIN_LIVE_ORIGIN || 'http://127.0.0.1:14321';
const cloudOrigin = process.env.ADMIN_LIVE_CLOUD_ORIGIN || 'http://127.0.0.1:14318';
const identityOrigin = process.env.ADMIN_LIVE_IDENTITY_ORIGIN || 'http://127.0.0.1:18081';
const base = `${adminOrigin}/admin/`;
const adminIssuer = `${identityOrigin}/realms/bosstodo-admin`;
const userIssuer = `${identityOrigin}/realms/bosstodo-mcp`;
const scope = process.env.ADMIN_LIVE_SCOPE || 'full';
const runId = `admin-test-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${crypto.randomBytes(3).toString('hex')}`;
const output = path.join(root, 'admin-ui/output/playwright/admin-live', runId);
const credentialFile = process.env.ADMIN_LIVE_CREDENTIAL_FILE || path.join(
  process.env.LOCALAPPDATA || os.homedir(), 'BossTodoAdminLive',
  `${crypto.createHash('sha256').update(adminIssuer + base).digest('hex').slice(0, 16)}.dpapi.json`,
);
const secrets = new Set(['123456']);
const report = {
  runId, mode: 'live-docker-no-mocks', scope, startedAt: new Date().toISOString(),
  origins: { admin: adminOrigin, cloud: cloudOrigin, identity: identityOrigin },
  status: 'running', checks: [], screenshots: [], requests: [],
  gaps: [
    'Empty lists prove endpoint/rendering availability, not populated sync/reminder/agent workflows.',
    'Production reverse proxy and /bosstodo/admin/ are not exercised by this local /admin/ run.',
    'The 15-minute grant expiry is checked from the server timestamp; this runner does not wait 15 minutes.',
  ],
};
let browser, adminContext, adminPage, userContext, ordinaryToken, ordinaryPassword, testAccount, testAvatarUrl;
const browserErrors = [];

function remember(value) { if (typeof value === 'string' && value) secrets.add(value); return value; }
function safe(value) {
  let text = String(value || '');
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) text = text.split(secret).join('[REDACTED]');
  return text.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED_TOKEN]')
    .replace(/([?&](?:code|state|session_state|nonce|client_data|tab_id|session_code)=)[^&\s"']+/g, '$1[REDACTED]')
    .slice(0, 1800);
}
async function persistReport() {
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
}
async function check(name, fn, fatal = false) {
  const started = Date.now();
  try {
    const detail = await fn();
    report.checks.push({ ...detail, name, status: 'passed', ms: Date.now() - started });
    console.log(`PASS ${name}`);
    await persistReport();
    return true;
  } catch (error) {
    const message = safe(error.message);
    report.checks.push({ name, status: 'failed', ms: Date.now() - started, error: message });
    console.log(`FAIL ${name}: ${message}`);
    await persistReport();
    if (fatal) throw new Error(`${name} failed; see report.json`);
    return false;
  }
}
function skip(name, reason) {
  report.checks.push({ name, status: 'skipped', reason });
  console.log(`SKIP ${name}: ${reason}`);
}
function localUrl(value) {
  const url = new URL(value);
  assert(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'This runner only permits loopback services');
  assert.equal(url.protocol, 'http:', 'This runner is reserved for the local Docker test realm');
  assert(!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash, 'Origins must contain no path or credentials');
}
function docker(args) {
  return execFileSync('docker', [...composeArgs, ...args], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
}
async function waitContainers() {
  const deadline = Date.now() + Number(process.env.ADMIN_LIVE_READY_TIMEOUT_MS || 120000);
  let containers = [];
  while (Date.now() < deadline) {
    containers = docker(['ps', '--format', 'json']).trim().split(/\r?\n/).filter(Boolean).flatMap(line => {
      const parsed = JSON.parse(line); return Array.isArray(parsed) ? parsed : [parsed];
    });
    if (['postgres', 'keycloak', 'cloud', 'admin'].every(name => containers.some(container => container.Service === name && container.State === 'running'))) return containers;
    await delay(1000);
  }
  throw new Error(`Docker services not running: ${['postgres', 'keycloak', 'cloud', 'admin'].filter(name => !containers.some(container => container.Service === name && container.State === 'running')).join(', ')}`);
}
async function waitReady(url) {
  const deadline = Date.now() + Number(process.env.ADMIN_LIVE_READY_TIMEOUT_MS || 120000);
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2500) });
      if (response.ok) return await response.json();
    } catch {}
    await delay(1000);
  }
  throw new Error(`Service not ready: ${new URL(url).origin}; prepare with docker-compose.local.yml`);
}
function dpapi(value, decrypt = false) {
  const script = '$ErrorActionPreference="Stop";[void][Reflection.Assembly]::LoadWithPartialName("System.Security");$v=[Console]::In.ReadToEnd();' + (decrypt
    ? '$b=[Convert]::FromBase64String($v);$r=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Write([Text.Encoding]::UTF8.GetString($r))'
    : '$b=[Text.Encoding]::UTF8.GetBytes($v);$r=[Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Write([Convert]::ToBase64String($r))');
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      input: value, encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch { throw new Error('Windows current-user DPAPI operation failed; no plaintext credential was saved'); }
}
async function readPassword() {
  if (process.env.ADMIN_LIVE_PASSWORD) return { password: remember(process.env.ADMIN_LIVE_PASSWORD), source: 'environment' };
  if (process.platform === 'win32') {
    try {
      const saved = JSON.parse(await fs.readFile(credentialFile, 'utf8'));
      assert.equal(saved.scope, adminIssuer + base, 'Cached credential belongs to another local realm');
      return { password: remember(dpapi(saved.protectedPassword, true)), source: 'current-user-dpapi', pending: saved.pending === true };
    } catch (error) { if (error.code !== 'ENOENT') throw new Error('Cannot read the local encrypted credential; set ADMIN_LIVE_PASSWORD explicitly'); }
  }
  return { password: '123456', source: 'local-bootstrap' };
}
async function savePassword(password, pending) {
  if (process.platform !== 'win32') {
    assert(process.env.ADMIN_LIVE_NEW_PASSWORD, 'Set ADMIN_LIVE_NEW_PASSWORD before changing the initial admin password on this platform');
    return;
  }
  const directory = path.dirname(credentialFile);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const script = '$ErrorActionPreference="Stop";$p=[Console]::In.ReadToEnd();$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$a=[Security.AccessControl.DirectorySecurity]::new();$a.SetOwner($sid);$a.SetAccessRuleProtection($true,$false);$r=[Security.AccessControl.FileSystemAccessRule]::new($sid,"FullControl","ContainerInherit,ObjectInherit","None","Allow");[void]$a.AddAccessRule($r);[IO.Directory]::SetAccessControl($p,$a)';
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      input: directory, windowsHide: true, timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch { throw new Error('Cannot restrict the local credential directory to the current Windows user'); }
  const protectedPassword = dpapi(password);
  assert.equal(dpapi(protectedPassword, true), password, 'Local encrypted credential roundtrip failed');
  const next = `${credentialFile}.next`;
  await fs.writeFile(next, JSON.stringify({ scope: adminIssuer + base, pending, protectedPassword }), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(next, credentialFile);
  report.adminCredential = { file: credentialFile, storage: 'windows-current-user-dpapi', directoryAccess: 'current-windows-user-only', pending };
  await persistReport();
}
async function jsonResponse(response, label) {
  assert(response.ok(), `${label}: HTTP ${response.status()}`);
  const envelope = await response.json();
  assert([undefined, 0, '0', 'OK', 'ok', 200, '200'].includes(envelope.code), `${label}: application rejected request`);
  return envelope.data ?? envelope;
}
async function adminApi(endpoint, { method = 'GET', data, csrf = true } = {}) {
  const headers = {};
  if (method !== 'GET' && csrf) headers['x-admin-csrf'] = report.csrfReady ? adminContext._liveCsrf : '';
  return adminContext.request.fetch(`${base}api/v1/${endpoint}`, { method, headers, ...(data === undefined ? {} : { data }), failOnStatusCode: false });
}
function apiResponse(page, endpoint, method = 'GET') {
  return page.waitForResponse(response => response.url().split('?')[0] === `${base}api/v1/${endpoint}` && response.request().method() === method);
}
async function adminLogin() {
  const credential = await readPassword();
  await adminPage.goto(`${base}login`);
  await adminPage.getByRole('button', { name: /使用统一身份登录/ }).click();
  await adminPage.waitForURL(url => url.origin === identityOrigin && url.pathname.includes('/realms/bosstodo-admin/'));
  const authorization = new URL(adminPage.url());
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
  assert(authorization.searchParams.get('state') && authorization.searchParams.get('nonce'));
  const candidates = [credential.password];
  if (credential.pending && credential.password !== '123456') candidates.push('123456');
  let acceptedPassword;
  for (const candidate of candidates) {
    await adminPage.locator('#username').fill('admin');
    await adminPage.locator('#password').fill(candidate);
    await Promise.all([
      adminPage.waitForNavigation({ waitUntil: 'domcontentloaded' }),
      adminPage.locator('#kc-login').click(),
    ]);
    if (!await adminPage.locator('#input-error').isVisible().catch(() => false)) { acceptedPassword = candidate; break; }
  }
  if (await adminPage.locator('#input-error').isVisible().catch(() => false)) {
    throw new Error('Admin password already changed or invalid; provide ADMIN_LIVE_PASSWORD or the matching local DPAPI credential. No existing password was reset.');
  }
  const forced = await adminPage.locator('#password-new').isVisible().catch(() => false);
  if (forced) {
    assert(acceptedPassword === '123456', 'Only the default local admin initial-password action may be changed automatically');
    const replacement = remember(process.env.ADMIN_LIVE_NEW_PASSWORD || (credential.pending ? credential.password : '') || `AdminLive!${crypto.randomBytes(24).toString('base64url')}`);
    assert(replacement.length >= 8 && replacement !== '123456', 'Replacement password does not satisfy the local policy');
    await savePassword(replacement, true);
    await adminPage.locator('#password-new').fill(replacement);
    await adminPage.locator('#password-confirm').fill(replacement);
    await Promise.all([
      adminPage.waitForNavigation({ waitUntil: 'domcontentloaded' }),
      adminPage.locator('input[type="submit"],button[type="submit"]').first().click(),
    ]);
    assert(!await adminPage.locator('#password-new').isVisible().catch(() => false), 'Keycloak rejected the replacement password');
    await savePassword(replacement, false);
  } else if (credential.pending) await savePassword(credential.password, false);
  let verifiedInitialProfile = false;
  if (new URL(adminPage.url()).origin === identityOrigin && new URL(adminPage.url()).searchParams.get('execution') === 'VERIFY_PROFILE') {
    for (const [id, value] of Object.entries({ firstName: 'Local', lastName: 'Administrator' })) {
      const field = adminPage.locator(`[id="${id}"]`);
      if (await field.isVisible() && !await field.inputValue()) await field.fill(value);
    }
    await Promise.all([
      adminPage.waitForNavigation({ waitUntil: 'domcontentloaded' }),
      adminPage.locator('input[type="submit"],button[type="submit"]').first().click(),
    ]);
    verifiedInitialProfile = true;
  }
  await adminPage.waitForURL(url => url.origin === adminOrigin && url.pathname === '/admin/', { waitUntil: 'domcontentloaded' });
  await adminPage.getByRole('heading', { name: '运营总览' }).waitFor();
  const session = await jsonResponse(await adminApi('session'), 'admin session');
  assert.equal(session.admin.username, 'admin');
  assert(session.csrfToken);
  adminContext._liveCsrf = remember(session.csrfToken);
  report.csrfReady = true;
  return { oidcPkce: true, forcedInitialPasswordChanged: forced, verifiedInitialProfile, credentialSource: credential.source, credentialStorage: process.platform === 'win32' && (forced || credential.source === 'current-user-dpapi') ? 'current-user-dpapi-restricted-directory' : 'environment', passwordDisclosure: false };
}
async function registerOrdinaryUser() {
  const verifier = remember(crypto.randomBytes(48).toString('base64url'));
  const state = remember(crypto.randomBytes(24).toString('base64url'));
  const nonce = remember(crypto.randomBytes(24).toString('base64url'));
  const password = remember(`UserLive!${crypto.randomBytes(24).toString('base64url')}`);
  ordinaryPassword = password;
  const callback = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    response.writeHead(url.pathname === '/callback' ? 200 : 404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    response.end('Local acceptance callback received.');
  });
  await new Promise(resolve => callback.listen(0, '127.0.0.1', resolve));
  const redirectUri = `http://127.0.0.1:${callback.address().port}/callback`;
  try {
    userContext = await browser.newContext();
    const page = await userContext.newPage();
    const registration = new URL(`${userIssuer}/protocol/openid-connect/registrations`);
    registration.search = new URLSearchParams({ client_id: 'bosstodo-desktop', response_type: 'code', redirect_uri: redirectUri, scope: 'openid email profile', state, nonce, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    await page.goto(registration.href);
    const icon = await page.locator('link[rel~="icon"]').first().getAttribute('href').catch(() => null);
    if (icon) testAvatarUrl = new URL(icon, identityOrigin).href;
    const profile = { username: runId, email: `${runId}@example.test`, firstName: runId, lastName: 'Acceptance' };
    for (const [id, value] of Object.entries(profile)) {
      const input = page.locator(`[id="${id}"]`);
      if (await input.isVisible()) await input.fill(value);
    }
    await page.locator('#password').fill(password);
    await page.locator('#password-confirm').fill(password);
    await page.locator('input[type="submit"],button[type="submit"]').first().click();
    await page.waitForURL(url => url.origin === new URL(redirectUri).origin && url.pathname === '/callback');
    const returned = new URL(page.url());
    assert.equal(returned.searchParams.get('state'), state, 'User registration OIDC state mismatch');
    const code = remember(returned.searchParams.get('code'));
    assert(code, 'User registration did not return an authorization code');
    const tokenResponse = await fetch(`${userIssuer}/protocol/openid-connect/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'bosstodo-desktop', code, redirect_uri: redirectUri, code_verifier: verifier }),
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(tokenResponse.status, 200, 'Ordinary user authorization code exchange failed');
    const tokens = await tokenResponse.json();
    ordinaryToken = remember(tokens.access_token);
    remember(tokens.refresh_token); remember(tokens.id_token);
    assert(ordinaryToken, 'Ordinary user access token missing');
    const accountResponse = await userContext.request.get(`${cloudOrigin}/v1/account`, { headers: { Authorization: `Bearer ${ordinaryToken}` } });
    testAccount = await jsonResponse(accountResponse, 'ordinary user cloud account');
    assert.equal(testAccount.issuer, userIssuer);
    assert.equal(testAccount.email, profile.email);
    assert.equal(testAccount.accountId, crypto.createHash('sha256').update(JSON.stringify([userIssuer, testAccount.subject])).digest('hex'));
    report.testUser = { username: runId, accountId: testAccount.accountId, subject: testAccount.subject, retained: true };
    const device = await userContext.request.post(`${cloudOrigin}/v1/spaces/${testAccount.spaceId}/devices`, {
      headers: { Authorization: `Bearer ${ordinaryToken}` }, data: { id: `${runId}-device`, name: `${runId}-desktop` },
    });
    await jsonResponse(device, 'isolated device registration');
    return { user: runId, accountInitialized: true, deviceCreated: true };
  } finally { await new Promise(resolve => callback.close(resolve)); }
}
function ownIdentity(action = 'read') {
  assert(testAccount && runId.startsWith('admin-test-'));
  assert(/^[a-f0-9-]{36}$/.test(testAccount.subject));
  assert(['read', 'verify-test-email'].includes(action));
  const program = `
    const {AdminIdentity}=require('./src/admin/identity');
    const [subject,runId,action]=process.argv.slice(1);
    (async()=>{
      if(!/^admin-test-[a-z0-9-]+$/.test(runId)||!['read','verify-test-email'].includes(action))throw Error('TEST_SCOPE_INVALID');
      const identity=new AdminIdentity({baseUrl:process.env.ADMIN_IDENTITY_BASE_URL,realm:process.env.ADMIN_IDENTITY_REALM,clientId:process.env.ADMIN_IDENTITY_CLIENT_ID,clientSecret:process.env.ADMIN_IDENTITY_CLIENT_SECRET});
      let user=await identity.getUser(subject);
      if(user.id!==subject||![runId+'@example.test',runId+'-changed@example.test'].includes(user.email))throw Error('TEST_USER_SCOPE_MISMATCH');
      if(action==='verify-test-email'){
        await identity.updateUser(subject,{emailVerified:true});
        user=await identity.getUser(subject);
      }
      console.log(JSON.stringify({id:user.id,username:user.username,email:user.email,emailVerified:user.emailVerified,enabled:user.enabled,requiredActions:user.requiredActions||[]}));
    })().catch(error=>{console.error(error.code||'TEST_IDENTITY_CHECK_FAILED');process.exitCode=1});
  `;
  try {
    return JSON.parse(docker(['exec', '-T', 'admin', 'node', '-e', program, testAccount.subject, runId, action]).trim());
  } catch (error) { throw new Error(`Isolated identity ${action} failed: ${safe(error.stderr || error.message)}`); }
}
async function ownerRequest(endpoint = '/v1/account', token = ordinaryToken) {
  return userContext.request.get(`${cloudOrigin}${endpoint}`, { headers: { Authorization: `Bearer ${token}` } });
}
async function ownerLogin(password = ordinaryPassword, expectPasswordUpdate = false) {
  const identity = ownIdentity();
  const verifier = remember(crypto.randomBytes(48).toString('base64url'));
  const state = remember(crypto.randomBytes(24).toString('base64url'));
  const nonce = remember(crypto.randomBytes(24).toString('base64url'));
  const callback = http.createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    response.end('Local acceptance callback received.');
  });
  await new Promise(resolve => callback.listen(0, '127.0.0.1', resolve));
  const redirectUri = `http://127.0.0.1:${callback.address().port}/callback`;
  const context = await browser.newContext();
  let retained = false;
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(25000);
    const authorization = new URL(`${userIssuer}/protocol/openid-connect/auth`);
    authorization.search = new URLSearchParams({ client_id: 'bosstodo-desktop', response_type: 'code', redirect_uri: redirectUri, scope: 'openid email profile', prompt: 'login', state, nonce, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    await page.goto(authorization.href);
    await page.locator('#username').fill(identity.username);
    await page.locator('#password').fill(password);
    await page.locator('#kc-login').click();
    if (expectPasswordUpdate) {
      await page.locator('#password-new').waitFor({ state: 'visible' });
      assert.equal(new URL(page.url()).origin, identityOrigin);
      assert(identity.requiredActions.includes('UPDATE_PASSWORD'));
      return { requiredAction: 'UPDATE_PASSWORD', browserPasswordForm: true, passwordCompleted: false };
    }
    await page.waitForURL(url => url.origin === new URL(redirectUri).origin && url.pathname === '/callback');
    const returned = new URL(page.url());
    assert.equal(returned.searchParams.get('state'), state, 'Owner login OIDC state mismatch');
    const code = remember(returned.searchParams.get('code'));
    assert(code);
    const response = await fetch(`${userIssuer}/protocol/openid-connect/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'bosstodo-desktop', code, redirect_uri: redirectUri, code_verifier: verifier }),
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, 200, 'Owner authorization code exchange failed');
    const tokens = await response.json();
    const token = remember(tokens.access_token);
    remember(tokens.id_token); remember(tokens.refresh_token);
    const account = await jsonResponse(await context.request.get(`${cloudOrigin}/v1/account`, { headers: { Authorization: `Bearer ${token}` } }), 'fresh owner cloud account');
    assert.equal(account.accountId, testAccount.accountId);
    assert.equal(account.subject, testAccount.subject);
    await userContext.close();
    userContext = context; ordinaryToken = token; retained = true;
    return account;
  } finally {
    if (!retained) await context.close();
    await new Promise(resolve => callback.close(resolve));
  }
}
async function mutationReadback(response, label) {
  const envelope = await response.json();
  const data = envelope.data ?? envelope;
  remember(data.temporaryPassword);
  const detail = { label, httpStatus: response.status(), applicationCode: envelope.code, operationId: data.operationId ?? envelope.operationId };
  if (detail.operationId) {
    const op = await jsonResponse(await adminApi(`operations/${detail.operationId}`), `${label} operation`);
    detail.operationState = op.status; detail.errorCode = op.error_code || null;
  }
  report.testUser.mutations ??= [];
  report.testUser.mutations.push(detail);
  await persistReport();
  assert(response.ok(), `${label}: HTTP ${response.status()} / ${detail.errorCode || envelope.code}`);
  return data;
}
async function screenshot(name, page = adminPage) {
  await page.evaluate(() => document.fonts.ready);
  const metrics = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth }));
  assert(metrics.scroll <= metrics.viewport + 1, `${name}: horizontal overflow`);
  const filename = `${name}.png`;
  await page.screenshot({ path: path.join(output, filename), fullPage: true, animations: 'disabled', caret: 'hide', mask: [page.locator('input[type="password"],.one-time-secret')] });
  report.screenshots.push({ name, file: filename, ...metrics });
}
async function screen(name, route, heading, endpoint) {
  await check(`screen:${name}`, async () => {
    const pending = apiResponse(adminPage, endpoint);
    await adminPage.goto(`${base}${route}`);
    await adminPage.getByRole('heading', { name: heading, exact: true }).waitFor();
    const response = await pending;
    await adminPage.waitForFunction(() => [...document.querySelectorAll('.el-loading-mask')].every(node => !node.getClientRects().length));
    await screenshot(name);
    const data = await jsonResponse(response, endpoint);
    if (endpoint !== 'overview') { assert(Array.isArray(data.items)); assert(Number.isFinite(data.total)); }
    if (endpoint === 'audit' && data.items.length) {
      const latest = data.items[0];
      const row = adminPage.locator('.el-table__row').filter({ hasText: latest.action }).first();
      const status = row.locator('.status-badge');
      await status.waitFor({ state: 'visible' });
      const expected = { succeeded: '已完成', failed: '失败', success: '成功' }[latest.outcome ?? latest.status] || (latest.outcome ?? latest.status);
      assert.equal((await status.innerText()).trim(), expected, 'Audit outcome does not match the real API');
    }
    const errors = adminPage.locator('.el-alert--error:visible');
    assert.equal(await errors.count(), 0, `${name}: visible API error`);
    return { statusCode: 200, ...(Array.isArray(data.items) ? { total: data.total } : {}), rendered: true };
  });
}
async function readOwnProfile() {
  return jsonResponse(await userContext.request.get(`${cloudOrigin}/v1/account/profile`, { headers: { Authorization: `Bearer ${ordinaryToken}` } }), 'owner profile readback');
}
async function runUserChecks() {
  const id = testAccount.accountId;
  const target = `users/${encodeURIComponent(id)}`;
  const userAvailable = await check('user-list-search-and-detail', async () => {
    const listed = await jsonResponse(await adminApi(`users?search=${encodeURIComponent(runId)}&q=${encodeURIComponent(runId)}&page=1&pageSize=20`), 'search users');
    assert.equal(listed.total, 1, 'Isolated user search must return one record');
    assert.equal(listed.items[0].accountId, id);
    await adminPage.goto(`${base}users`);
    const pending = adminPage.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/admin/api/v1/users' && (url.searchParams.get('q') === runId || url.searchParams.get('search') === runId);
    });
    await adminPage.getByRole('textbox', { name: '搜索记录' }).fill(runId);
    await adminPage.getByRole('button', { name: '搜索', exact: true }).click();
    const search = await jsonResponse(await pending, 'UI users search');
    assert.equal(search.total, 1);
    const detailPending = apiResponse(adminPage, target);
    await adminPage.locator('.table-primary-link').filter({ hasText: runId }).click();
    const detail = await jsonResponse(await detailPending, 'UI user detail');
    assert.equal(detail.accountId ?? detail.account?.id, id);
    report.testUser.initialDetail = { profile: detail.profile, stats: detail.stats, lastSeenAt: detail.stats?.lastSeenAt, onboarded: detail.onboarded, registrationState: detail.registrationState };
    assert(Array.isArray(detail.devices) && detail.devices.some(device => (device.deviceId ?? device.id) === `${runId}-device`));
    await adminPage.getByRole('heading', { name: '基本资料', exact: true }).waitFor();
    return { total: search.total, correctAccount: true, realDevicePresent: true };
  });
  if (!userAvailable) {
    const reason = 'User list/detail unavailable; dependent browser checks were not executed';
    for (const name of ['isolated-email-verified-baseline', 'csrf-rejects-missing-and-invalid-token', 'ui-profile-update-server-owner-and-postgres-readback', 'ui-email-change-preserves-identity-and-clears-verification', 'private-grant-reason-and-real-readonly-content', 'user-detail-tabs-and-audit-readback', 'ui-disable-restore-direct-cloud-enforcement', 'ui-password-reset-revokes-owner-and-forces-update']) skip(name, reason);
    report.gaps.push(reason);
    return;
  }
  const verifiedBaseline = await check('isolated-email-verified-baseline', async () => {
    const identity = ownIdentity('verify-test-email');
    assert.equal(identity.emailVerified, true);
    await ownerLogin();
    const detail = await jsonResponse(await adminApi(target), 'verified baseline');
    assert.equal(detail.profile.emailVerified, true);
    assert(detail.profile.emailVerifiedAt);
    report.testUser.emailVerifiedBaseline = { subject: identity.id, email: identity.email, emailVerifiedAt: detail.profile.emailVerifiedAt };
    return { onlyFreshTestUserChanged: true, realIdentityVerified: true, freshOwnerLogin: true, adminReadback: true };
  });
  await check('csrf-rejects-missing-and-invalid-token', async () => {
    const before = await jsonResponse(await adminApi(target), 'profile before CSRF checks');
    const missing = await adminApi(`${target}/profile`, { method: 'PATCH', data: { displayName: `${runId}-blocked` }, csrf: false });
    assert.equal(missing.status(), 403);
    const invalid = await adminContext.request.patch(`${base}api/v1/${target}/profile`, { headers: { 'x-admin-csrf': 'invalid-live-csrf' }, data: { displayName: `${runId}-blocked` } });
    assert.equal(invalid.status(), 403);
    const after = await jsonResponse(await adminApi(target), 'profile after CSRF checks');
    assert.equal(after.profile.displayName, before.profile.displayName);
    return { missing: 403, invalid: 403, unchangedReadback: true };
  });
  await check('ui-profile-update-server-owner-and-postgres-readback', async () => {
    await adminPage.goto(`${base}${target}`);
    const changed = `${runId}-edited`;
    const phone = `+1${crypto.randomInt(1000000000, 10000000000)}`;
    await adminPage.getByLabel('显示名称', { exact: true }).fill(changed);
    await adminPage.getByLabel('联系电话', { exact: true }).fill(phone);
    if (testAvatarUrl) await adminPage.getByLabel('头像地址', { exact: true }).fill(testAvatarUrl);
    await adminPage.getByLabel('时区', { exact: true }).fill('Asia/Shanghai');
    const saved = apiResponse(adminPage, `${target}/profile`, 'PATCH');
    await adminPage.getByRole('button', { name: '保存修改', exact: true }).click();
    const response = await saved;
    const responseBody = await response.json();
    report.testUser.profileUpdate = { body: response.request().postDataJSON(), httpStatus: response.status(), applicationCode: responseBody.code, operationId: responseBody.operationId ?? responseBody.data?.operationId };
    if (report.testUser.profileUpdate.operationId) {
      const operation = await jsonResponse(await adminApi(`operations/${report.testUser.profileUpdate.operationId}`), 'profile operation readback');
      report.testUser.profileUpdate.operation = { operationState: operation.status, errorCode: operation.error_code || null };
    }
    assert.equal(response.request().headers()['x-admin-csrf'], adminContext._liveCsrf);
    const detail = await jsonResponse(await adminApi(target), 'admin profile readback');
    report.testUser.updatedDetail = { profile: detail.profile, stats: detail.stats, lastSeenAt: detail.stats?.lastSeenAt, onboarded: detail.onboarded, registrationState: detail.registrationState };
    const owner = await readOwnProfile();
    report.testUser.ownerProfile = owner.profile ?? owner;
    assert(/^[a-f0-9-]{36}$/.test(testAccount.subject));
    const attributesSql = `SELECT coalesce(json_object_agg(name,value),'{}'::json) FROM user_attribute WHERE user_id='${testAccount.subject}' AND name IN ('phone_number','phone_number_verified','zoneinfo','picture')`;
    report.testUser.identityAttributes = JSON.parse(docker(['exec', '-T', 'postgres', 'psql', '-XAt', '-U', 'bosstodo_admin', '-d', 'keycloak', '-c', attributesSql]).trim());
    await persistReport();
    await screenshot('09-user-detail');
    assert(response.ok(), `UI profile patch: HTTP ${response.status()} / ${report.testUser.profileUpdate.operation?.errorCode || responseBody.code}`);
    await jsonResponse(response, 'UI profile patch');
    assert.equal(detail.profile.displayName, changed);
    assert.equal(detail.profile.phone, phone);
    if (testAvatarUrl) assert.equal(detail.profile.avatarUrl, testAvatarUrl);
    assert.equal(detail.profile.timezone, 'Asia/Shanghai');
    const ownerProfile = owner.profile ?? owner;
    assert.equal(ownerProfile.displayName ?? ownerProfile.display_name, changed);
    assert.equal(ownerProfile.phone, phone);
    assert.equal(ownerProfile.timezone, 'Asia/Shanghai');
    if (testAvatarUrl) assert.equal(ownerProfile.avatarUrl ?? ownerProfile.avatar_url, testAvatarUrl);
    assert.equal(report.testUser.identityAttributes.phone_number, phone, 'Keycloak did not retain phone_number');
    assert.equal(report.testUser.identityAttributes.zoneinfo, 'Asia/Shanghai', 'Keycloak did not retain zoneinfo');
    if (testAvatarUrl) assert.equal(report.testUser.identityAttributes.picture, testAvatarUrl, 'Keycloak did not retain picture');
    assert(/^[a-f0-9]{64}$/.test(id));
    const sql = `SELECT json_build_object('displayName',p.display_name,'phone',p.phone,'managed',p.identity_managed_at IS NOT NULL,'tasks',(SELECT count(*) FROM tasks WHERE account_id='${id}')) FROM account_profiles p WHERE p.account_id='${id}'`;
    const row = JSON.parse(docker(['exec', '-T', 'postgres', 'psql', '-XAt', '-U', 'bosstodo_admin', '-d', 'bosstodo', '-c', sql]).trim());
    assert.equal(row.displayName, changed); assert.equal(row.phone, phone); assert.equal(row.managed, true); assert.equal(row.tasks, 0);
    await adminPage.reload();
    await adminPage.getByRole('heading', { name: changed, exact: true }).waitFor();
    return { browserWrite: true, csrfHeader: true, adminReadback: true, ownerReadback: true, postgresReadback: true, testUserTasks: 0 };
  });
  if (verifiedBaseline) await check('ui-email-change-preserves-identity-and-clears-verification', async () => {
    const before = await jsonResponse(await adminApi(target), 'email change before');
    assert.equal(before.profile.emailVerified, true, 'Email must be verified before testing verification clearing');
    const previousToken = ordinaryToken;
    const email = `${runId}-changed@example.test`;
    await adminPage.goto(`${base}${target}`);
    await adminPage.getByLabel('邮箱', { exact: true }).fill(email);
    const pending = apiResponse(adminPage, `${target}/profile`, 'PATCH');
    await adminPage.getByRole('button', { name: '保存修改', exact: true }).click();
    await mutationReadback(await pending, 'email update');
    const detail = await jsonResponse(await adminApi(target), 'changed email detail');
    const identity = ownIdentity();
    report.testUser.emailChange = { email, accountId: detail.accountId, subject: detail.subject, emailVerified: detail.profile.emailVerified, emailVerifiedAt: detail.profile.emailVerifiedAt, identity };
    assert.equal(detail.accountId, id); assert.equal(detail.subject, testAccount.subject);
    assert.equal(detail.spaceId, before.spaceId);
    assert.equal(detail.profile.email, email); assert.equal(detail.username, email);
    assert.equal(detail.profile.emailVerified, false); assert.equal(detail.profile.emailVerifiedAt, null);
    assert.equal(identity.email, email); assert.equal(identity.username, email); assert.equal(identity.emailVerified, false);
    const sql = `SELECT json_build_object('email',p.email,'emailVerifiedAt',p.email_verified_at,'identifierVerifiedAt',i.verified_at) FROM account_profiles p JOIN account_login_identifiers i ON i.account_id=p.account_id AND i.kind='email' WHERE p.account_id='${id}'`;
    const row = JSON.parse(docker(['exec', '-T', 'postgres', 'psql', '-XAt', '-U', 'bosstodo_admin', '-d', 'bosstodo', '-c', sql]).trim());
    assert.equal(row.email, email); assert.equal(row.emailVerifiedAt, null); assert.equal(row.identifierVerifiedAt, null);
    await jsonResponse(await ownerRequest('/v1/account', previousToken), 'stale verified owner token account read');
    const afterStaleToken = await jsonResponse(await adminApi(target), 'email state after stale token');
    assert.equal(afterStaleToken.profile.email, email); assert.equal(afterStaleToken.profile.emailVerified, false);
    assert.equal(afterStaleToken.profile.emailVerifiedAt, null);
    const account = await ownerLogin();
    assert.equal(account.email, email);
    return { browserWrite: true, accountIdUnchanged: true, subjectUnchanged: true, realVerifiedToUnverified: true, identityReadback: true, postgresReadback: true, staleClaimsDidNotRestoreVerification: true, newEmailLogin: true };
  });
  else skip('ui-email-change-preserves-identity-and-clears-verification', 'Verified baseline unavailable; false-to-false would not prove clearing');
  await check('private-grant-reason-and-real-readonly-content', async () => {
    const short = await adminApi(`${target}/access-grants`, { method: 'POST', data: { reason: 'short' } });
    assert.equal(short.status(), 400);
    const ungranted = await adminApi(`${target}/content?grantId=${crypto.randomUUID()}&type=tasks&page=1`);
    assert.equal(ungranted.status(), 403);
    await adminPage.goto(`${base}${target}`);
    await adminPage.getByRole('button', { name: /同步与内容/ }).click();
    await adminPage.getByRole('button', { name: '申请 15 分钟只读权限' }).click();
    await adminPage.getByLabel('操作原因').fill(`${runId}: verify isolated account content permissions`);
    const pending = apiResponse(adminPage, `${target}/access-grants`, 'POST');
    await adminPage.getByRole('button', { name: '申请 15 分钟访问' }).click();
    const grant = await jsonResponse(await pending, 'real private grant');
    const lifetime = Date.parse(grant.expiresAt) - Date.now();
    assert(lifetime > 14 * 60000 && lifetime <= 15 * 60000);
    for (const type of ['tasks', 'contacts', 'memories']) {
      const data = await jsonResponse(await adminApi(`${target}/content?grantId=${encodeURIComponent(grant.id)}&type=${type}&page=1`), `${type} private read`);
      assert(Array.isArray(data.items)); assert.equal(data.total, 0, 'This run must not create business tasks, contacts, or memories');
    }
    const revokePending = apiResponse(adminPage, `${target}/access-grants/${encodeURIComponent(grant.id)}/revoke`, 'POST');
    await adminPage.getByRole('button', { name: '立即关闭权限', exact: true }).click();
    const revoked = await jsonResponse(await revokePending, 'UI private grant revocation');
    assert.equal(revoked.revoked, true);
    const closed = await adminApi(`${target}/content?grantId=${encodeURIComponent(grant.id)}&type=tasks&page=1`);
    assert.equal(closed.status(), 403, 'Closed private grant remains usable');
    await adminPage.getByRole('button', { name: '申请 15 分钟只读权限', exact: true }).waitFor();
    return { shortReasonRejected: 400, invalidGrantRejected: 403, grantSeconds: Math.floor(lifetime / 1000), contentTypes: 3, revokedThroughUi: true, closedGrantRejected: 403, businessWrites: 0 };
  });
  await check('user-detail-tabs-and-audit-readback', async () => {
    await adminPage.goto(`${base}${target}`);
    for (const label of [/^安全$/, /^设备 /, /^Agent /, /^同步与内容$/]) {
      await adminPage.getByRole('button', { name: label }).click();
      assert.equal(await adminPage.locator('.el-alert--error:visible').count(), 0);
    }
    const pending = apiResponse(adminPage, `${target}/audit`);
    await adminPage.getByRole('button', { name: '审计', exact: true }).click();
    const audit = await jsonResponse(await pending, 'user audit');
    assert(audit.items.some(row => row.action === 'user.profile.update'));
    assert(audit.items.some(row => row.action === 'grant_private_data_read'));
    assert(audit.items.some(row => row.action === 'revoke_private_data_read'));
    return { tabsVisited: 5, profileAuditPresent: true, grantAuditPresent: true, grantRevokeAuditPresent: true };
  });
  await check('ui-disable-restore-direct-cloud-enforcement', async () => {
    await ownerLogin();
    const oldToken = ordinaryToken;
    await jsonResponse(await ownerRequest(), 'owner accepted before disable');
    async function changeStatus(status) {
      await adminPage.goto(`${base}users`);
      const pendingSearch = adminPage.waitForResponse(response => {
        const url = new URL(response.url());
        return url.pathname === '/admin/api/v1/users' && (url.searchParams.get('q') === runId || url.searchParams.get('search') === runId);
      });
      await adminPage.getByRole('textbox', { name: '搜索记录' }).fill(runId);
      await adminPage.getByRole('button', { name: '搜索', exact: true }).click();
      const result = await jsonResponse(await pendingSearch, 'status target search');
      assert.equal(result.total, 1); assert.equal(result.items[0].accountId, id);
      const row = adminPage.locator('.el-table__row').filter({ has: adminPage.locator(`a[href="/admin/users/${id}"]`) });
      const label = status === 'disabled' ? '禁用账号' : '恢复账号';
      await row.getByRole('button', { name: label, exact: true }).click();
      const dialog = adminPage.getByRole('dialog', { name: status === 'disabled' ? '禁用用户账号' : '恢复用户账号', exact: true });
      await dialog.getByLabel('操作原因').fill(`${runId}: verify isolated account ${status}`);
      const pending = apiResponse(adminPage, `${target}/status`, 'POST');
      await dialog.getByRole('button', { name: label, exact: true }).click();
      await mutationReadback(await pending, `account ${status}`);
      const detail = await jsonResponse(await adminApi(target), `${status} readback`);
      assert.equal(detail.status, status); assert.equal(detail.identityEnabled, status === 'active');
      assert.equal(ownIdentity().enabled, status === 'active');
      return detail;
    }
    let disableAttempted = false, disabledCodes;
    try {
      disableAttempted = true;
      await changeStatus('disabled');
      disabledCodes = [];
      for (const endpoint of ['/v1/account', '/v1/account/profile']) {
        const response = await ownerRequest(endpoint, oldToken);
        const body = await response.json();
        disabledCodes.push({ endpoint, httpStatus: response.status(), code: body.code });
        assert([401, 403].includes(response.status()), 'Disabled owner token accepted by direct cloud');
      }
      report.testUser.disabledCloud = disabledCodes;
    } finally {
      if (disableAttempted) {
        const detail = await jsonResponse(await adminApi(target), 'restore safety readback');
        if (detail.status === 'disabled' || ownIdentity().enabled === false) await changeStatus('active');
      }
    }
    const old = await ownerRequest('/v1/account', oldToken);
    assert.equal(old.status(), 401, 'Restoring account must not restore revoked sessions');
    const account = await ownerLogin();
    assert.equal(account.accountId, id);
    const detail = await jsonResponse(await adminApi(target), 'restored device readback');
    assert.equal(detail.status, 'active');
    report.testUser.restored = { accountId: account.accountId, subject: account.subject, accountStatus: detail.status, identityEnabled: detail.identityEnabled, freshOwnerAccepted: true };
    const device = detail.devices.find(item => (item.deviceId ?? item.id) === `${runId}-device`);
    assert(device?.revokedAt || device?.revoked_at, 'Restoring account must not restore its revoked device');
    return { browserDisableAndRestore: true, disabledCodes, revokedSessionRemainsRejected: 401, newOwnerLoginAccepted: true, originalDeviceStillRevoked: true };
  });
  await check('ui-password-reset-revokes-owner-and-forces-update', async () => {
    await jsonResponse(await ownerRequest(), 'owner accepted immediately before password reset');
    const oldToken = ordinaryToken;
    await adminPage.goto(`${base}${target}`);
    await adminPage.getByRole('button', { name: '安全', exact: true }).click();
    const beforeRequests = report.requests.filter(item => item.path.endsWith(`/${id}/password-reset`)).length;
    await adminPage.getByRole('button', { name: '重置登录凭据', exact: true }).click();
    const confirmation = adminPage.getByRole('dialog', { name: '重置登录密码', exact: true });
    await confirmation.waitFor({ state: 'visible' });
    assert.equal(report.requests.filter(item => item.path.endsWith(`/${id}/password-reset`)).length, beforeRequests, 'Reset occurred before confirmation');
    const pending = apiResponse(adminPage, `${target}/password-reset`, 'POST');
    await confirmation.getByRole('button', { name: '确认重置', exact: true }).click();
    const reset = await mutationReadback(await pending, 'password reset');
    const temporary = remember(reset.temporaryPassword);
    assert(temporary && reset.forcePasswordChange && reset.sessionsRevoked && reset.verified);
    const secret = adminPage.locator('.one-time-secret code');
    await secret.waitFor({ state: 'visible' });
    assert(await secret.textContent() === temporary, 'One-time password differs from server response');
    await screenshot('10-password-reset-masked');
    await adminPage.getByRole('button', { name: '已交付并关闭', exact: true }).click();
    await secret.waitFor({ state: 'hidden' });
    const rejected = await ownerRequest('/v1/account', oldToken);
    const rejection = await rejected.json();
    assert.equal(rejected.status(), 401, 'Password reset did not invalidate old owner token');
    const identity = ownIdentity();
    assert(identity.requiredActions.includes('UPDATE_PASSWORD'));
    const login = await ownerLogin(temporary, true);
    report.testUser.passwordReset = { temporaryPasswordPersisted: false, oldTokenStatus: rejected.status(), oldTokenCode: rejection.code, requiredActions: identity.requiredActions, browserUpdateRequired: login.browserPasswordForm, operationId: reset.operationId };
    report.testUser.retainedState = 'active, temporary password update pending; credentials not persisted';
    return { confirmedBeforeReset: true, oneTimeDisplayClosed: true, temporaryPasswordPersisted: false, oldOwnerTokenRejected: 401, realKeycloakUpdatePasswordForm: true };
  });
}
async function pollOperation(id, action) {
  assert(/^[a-f0-9-]{36}$/.test(id), `${action}: operation id missing`);
  const started = Date.now();
  const deadline = started + Number(process.env.ADMIN_LIVE_OPERATION_TIMEOUT_MS || 300000);
  let polls = 0, lastProgress = started;
  while (Date.now() < deadline) {
    const operation = await jsonResponse(await adminApi(`operations/${id}`), `backup ${action} operation`);
    polls++;
    if (operation.status === 'succeeded' || operation.status === 'failed') {
      report.backup.operations.push({ action, id, operationState: operation.status, errorCode: operation.error_code || null, kind: operation.kind, target: operation.target, result: operation.result, polls, ms: Date.now() - started });
      await persistReport();
      assert.equal(operation.status, 'succeeded', `backup ${action} operation failed: ${operation.error_code || 'UNKNOWN'}`);
      return operation;
    }
    assert(['running', 'pending', 'queued'].includes(operation.status), `backup ${action}: unknown operation status`);
    if (Date.now() - lastProgress >= 20000) { console.log(`WAIT backup-${action}: ${operation.status}, ${Math.floor((Date.now() - started) / 1000)}s`); lastProgress = Date.now(); }
    await delay(1000);
  }
  report.backup.operations.push({ action, id, operationState: 'timed-out', errorCode: 'TEST_OPERATION_TIMEOUT', polls, ms: Date.now() - started });
  throw new Error(`backup ${action}: timed out polling operation ${id}; the server operation may still be running`);
}
function businessRecordFingerprint() {
  const sql = ['tasks', 'contacts', 'secretary_memories'].map(table =>
    `SELECT json_build_object('table','${table}','count',count(*),'digest',md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' ORDER BY md5(to_jsonb(t)::text)),''))) FROM ${table} t`).join(' UNION ALL ');
  return docker(['exec', '-T', 'postgres', 'psql', '-XAt', '-U', 'bosstodo_admin', '-d', 'bosstodo', '-c', sql]).trim().split(/\r?\n/).map(line => JSON.parse(line));
}
async function runBackupChecks() {
  report.backup = { operations: [], createdInRun: runId, reusesExistingBackup: false };
  await check('live-backup-runtime-ordinal-fix', async () => {
    const program = "const fs=require('fs'),crypto=require('crypto');const source=fs.readFileSync('src/operations/system-backup.js','utf8');console.log(JSON.stringify({ordinalInventoryFix:source.includes('row_number() OVER (PARTITION BY a.attrelid ORDER BY a.attnum)'),sourceSha256:crypto.createHash('sha256').update(source).digest('hex')}))";
    report.backup.runtime = JSON.parse(docker(['exec', '-T', 'admin', 'node', '-e', program]).trim());
    assert.equal(report.backup.runtime.ordinalInventoryFix, true, 'Running admin image does not contain the live-column ordinal fix');
    return report.backup.runtime;
  });
  const capabilitiesOk = await check('live-backup-capabilities', async () => {
    const capabilities = await jsonResponse(await adminApi('backups/capabilities'), 'backup capabilities');
    for (const flag of ['executionEnabled', 'createEnabled', 'verifyEnabled', 'restoreTestEnabled']) assert.equal(capabilities[flag], true, `Backup capability disabled: ${flag}`);
    return { executionEnabled: true, createEnabled: true, verifyEnabled: true, restoreTestEnabled: true };
  });
  if (!capabilitiesOk) {
    for (const action of ['create', 'verify', 'restore-test']) skip(`live-backup-${action}`, 'Backup execution capability unavailable');
    return;
  }
  const before = businessRecordFingerprint();
  report.backup.businessRecordsBefore = before;
  const restoreDatabases = () => docker(['exec', '-T', 'postgres', 'psql', '-XAt', '-U', 'bosstodo_admin', '-d', 'postgres', '-c', "SELECT datname FROM pg_database WHERE datname LIKE 'bosstodo_restore_%' ORDER BY datname"]).trim().split(/\r?\n/).filter(Boolean);
  const databasesBefore = restoreDatabases();
  let dependencyReady = true;
  for (const action of ['create', 'verify', 'restore-test']) {
    if (!dependencyReady) { skip(`live-backup-${action}`, 'Previous backup action did not succeed'); continue; }
    dependencyReady = await check(`live-backup-${action}`, async () => {
      const body = { action, reason: `${runId}: real Docker system backup ${action}` };
      if (action !== 'create') body.backupId = report.backup.id;
      if (action === 'restore-test') body.confirmation = report.backup.id;
      const ticket = await jsonResponse(await adminApi('backups', { method: 'POST', data: body }), `backup ${action} submission`);
      assert(/^[a-f0-9-]{36}$/.test(ticket.backupId));
      if (action === 'create') report.backup.id = ticket.backupId;
      assert.equal(ticket.backupId, report.backup.id, 'Only this run\'s created backup may be verified or restore-tested');
      const operation = await pollOperation(ticket.operationId, action);
      assert.equal(operation.kind, `backup_${action}`);
      assert.equal(operation.target, report.backup.id);
      assert.equal(operation.result.backupId, report.backup.id);
      assert.equal(operation.result.verified, true);
      if (action === 'restore-test') {
        assert.equal(operation.result.restored, true);
        assert.equal(operation.result.isolated, true);
        assert.equal(operation.result.productionDataTouched, false);
        assert.deepEqual(operation.result.components.map(part => part.component).sort(), ['business', 'identity']);
        assert(operation.result.components.every(part => part.structureAndDataMatch && part.tables > 0));
        report.backup.restoreComponents = operation.result.components.map(({ component, tables, structureAndDataMatch }) => ({ component, tables, structureAndDataMatch }));
      } else {
        assert.deepEqual([...operation.result.includes].sort(), ['admin', 'business', 'identity']);
      }
      const listed = await jsonResponse(await adminApi('backups?page=1&pageSize=100'), `backup ${action} list readback`);
      const row = listed.items.find(item => item.id === report.backup.id);
      assert(row, 'Created backup missing from real list');
      assert.equal(row.status, action === 'create' ? 'ready' : action === 'verify' ? 'verified' : 'restored');
      assert.equal(row.operation_id, ticket.operationId);
      assert(row.created_at && row.verified_at);
      if (action === 'restore-test') assert.equal(row.metadata.restored, true);
      return { backupId: report.backup.id, operationId: ticket.operationId, backupStatus: row.status, polled: true, listReadback: true, ...(action === 'restore-test' ? { isolated: true, businessAndKeycloakMatched: true } : { includes: operation.result.includes }) };
    });
  }
  await check('backup-preserves-business-records-and-cleans-isolated-databases', async () => {
    const after = businessRecordFingerprint();
    report.backup.businessRecordsAfter = after;
    assert.deepEqual(after, before, 'Tasks, contacts, or memories changed while running backup checks');
    assert.deepEqual(restoreDatabases(), databasesBefore, 'Isolated restore database cleanup incomplete');
    return { businessTableFingerprintsMatched: 3, temporaryDatabasesCleaned: true };
  });
  await check('backup-actions-audit-readback', async () => {
    const audit = await jsonResponse(await adminApi('audit?page=1&pageSize=100'), 'backup audit readback');
    for (const operation of report.backup.operations.filter(item => item.operationState === 'succeeded')) {
      assert(audit.items.some(row => row.target === report.backup.id && row.action === `backup_${operation.action}` && row.outcome === 'succeeded'), `Missing audit for backup ${operation.action}`);
    }
    return { backupId: report.backup.id, successfulActions: report.backup.operations.filter(item => item.operationState === 'succeeded').length };
  });
}
async function fileHashes(filename) {
  const sha256 = crypto.createHash('sha256'), sha512 = crypto.createHash('sha512');
  let size = 0;
  for await (const chunk of createReadStream(filename)) { size += chunk.length; sha256.update(chunk); sha512.update(chunk); }
  return { size, sha256: sha256.digest('hex'), sha512: sha512.digest('base64') };
}
async function runReleaseChecks() {
  const version = process.env.ADMIN_LIVE_RELEASE_VERSION || '2.0.3';
  assert(['2.0.3', '2.0.4'].includes(version), 'Only explicitly authorized local acceptance versions may be tested');
  const installer = process.env.ADMIN_LIVE_INSTALLER || 'E:/BaiduSyncdisk/mycode/xiaoliya/output/desktop-update/installed-upgrade/20261109002725177-2298d2/packages/2.0.3/BossTodo Setup 2.0.3.exe';
  const blockmap = `${installer}.blockmap`;
  report.release = { version, localOnly: true, withdrawn: false, withdrawalHeldForInstalledUpdater: false };
  const prepared = await check('real-release-artifacts-and-existing-version-safety', async () => {
    assert.equal(path.basename(installer), `BossTodo Setup ${version}.exe`);
    const artifacts = await Promise.all([fileHashes(installer), fileHashes(blockmap)]);
    assert(artifacts[0].size > 1000000 && artifacts[1].size > 0);
    report.release.artifacts = [{ name: path.basename(installer), ...artifacts[0] }, { name: path.basename(blockmap), ...artifacts[1] }];
    const listed = await jsonResponse(await adminApi(`releases?search=${version}&pageSize=100`), 'existing release inspection');
    const existing = listed.items.find(row => row.version === version);
    if (existing) {
      report.release.id = existing.id; report.release.reused = true; report.release.existingStatus = existing.status;
      if (process.env.ADMIN_LIVE_RESUME_RELEASE_REPORT && existing.status === 'draft') {
        const evidence = path.resolve(process.env.ADMIN_LIVE_RESUME_RELEASE_REPORT);
        assert(evidence.startsWith(`${path.resolve(root, 'admin-ui/output/playwright/admin-live')}${path.sep}`));
        const previous = JSON.parse(await fs.readFile(evidence, 'utf8'));
        assert.equal(previous.mode, 'live-docker-no-mocks');
        assert.equal(previous.origins.admin, adminOrigin); assert.equal(previous.origins.cloud, cloudOrigin);
        assert.equal(previous.release?.createdByThisRun, true); assert.equal(previous.release.id, existing.id);
        assert.equal(previous.release.version, version); assert(existing.notes.includes(previous.runId));
        assert.deepEqual(previous.release.artifacts, report.release.artifacts);
        const uploaded = Object.values(existing.files || {});
        for (const file of report.release.artifacts) {
          const stored = uploaded.find(item => item.name === file.name);
          assert(stored, 'Resumed draft must already contain both artifacts');
          for (const key of ['size', 'sha256', 'sha512']) assert.equal(stored[key], file[key], 'Resumed draft hashes differ from original upload');
        }
        report.release.resumeEvidence = evidence;
        report.release.ownedInterruptedDraft = true;
        report.previousBackupEvidence = { report: evidence, backup: previous.backup };
      }
    }
    return { source: installer, installerBytes: artifacts[0].size, blockmapBytes: artifacts[1].size, existingVersionReusedWithoutMutation: Boolean(existing) };
  });
  if (!prepared) {
    for (const action of ['create-upload', 'publish', 'public-current-and-full-download-hashes', 'withdraw-dialog-held']) skip(`live-release-${action}`, 'Real release artifacts or existing-version inspection unavailable');
    return;
  }
  if (report.release.existingStatus === 'withdrawn') {
    skip('live-release-create-upload', `Immutable ${version} already withdrawn; no overwrite or new browser upload is possible`);
    skip('live-release-publish', 'Withdrawn releases cannot be republished; verify original real publication and download evidence');
    await verifyCompletedReleaseLifecycle();
    return;
  }
  if (report.release.reused) {
    skip('live-release-create-upload', `${version} already exists; never overwrite existing release or files`);
    skip('live-release-publish', `Existing release left unchanged (${report.release.existingStatus})`);
    await adminPage.goto(`${base}releases`);
    await adminPage.getByRole('button', { name: `管理版本 ${version}`, exact: true }).click();
    await screenshot('11-release-existing-reused');
    if (report.release.ownedInterruptedDraft) await check('live-release-publish-resumed-owned-draft', async () => {
      await screenshot('13-release-upload-readback');
      await adminPage.getByRole('button', { name: '发布此版本', exact: true }).click();
      const dialog = adminPage.getByRole('dialog', { name: '发布软件版本', exact: true });
      await dialog.getByLabel(`输入 ${version} 确认`, { exact: true }).fill(version);
      await screenshot('14-release-publish-confirmation');
      const pending = apiResponse(adminPage, `releases/${report.release.id}/publish`, 'POST');
      await dialog.getByRole('button', { name: '确认发布', exact: true }).click();
      const release = await jsonResponse(await pending, 'publish recovered own draft');
      assert.equal(release.status, 'published'); report.release.publishedByThisRun = true;
      await adminPage.getByRole('button', { name: '撤回此版本', exact: true }).waitFor({ state: 'visible' });
      await screenshot('15-release-published');
      return { releaseId: release.id, version, originalEvidence: report.release.resumeEvidence, filesOverwritten: 0, browserPublish: true, localDockerOnly: true };
    });
  } else {
    const uploaded = await check('live-release-create-upload', async () => {
      await adminPage.goto(`${base}releases`);
      await adminPage.getByRole('button', { name: '新建版本草稿', exact: true }).click();
      const dialog = adminPage.getByRole('dialog', { name: '新建版本草稿', exact: true });
      await dialog.getByLabel('版本号', { exact: true }).fill(version);
      await dialog.getByLabel('更新说明', { exact: true }).fill(`ACCEPTANCE ONLY - local Docker installer upload and download verification; ${runId}; withdraw after installed-updater acceptance.`);
      await screenshot('11-release-create');
      const created = apiResponse(adminPage, 'releases', 'POST');
      await dialog.getByRole('button', { name: '创建草稿', exact: true }).click();
      const release = await jsonResponse(await created, 'real release create');
      assert.equal(release.version, version); assert.equal(release.status, 'draft');
      report.release.id = release.id; report.release.createdByThisRun = true;
      const drawer = adminPage.getByRole('dialog', { name: `版本草稿 · ${version}`, exact: true });
      await drawer.locator('input[type=file]').nth(0).setInputFiles(installer);
      await drawer.locator('input[type=file]').nth(1).setInputFiles(blockmap);
      await screenshot('12-release-upload-selected');
      const uploadedFiles = Promise.allSettled(report.release.artifacts.map(file => adminPage.waitForResponse(response => {
        const url = new URL(response.url());
        return decodeURIComponent(url.pathname) === `/admin/api/v1/releases/${release.id}/files/${file.name}` && response.request().method() === 'PUT';
      }, { timeout: 180000 })));
      await drawer.getByRole('button', { name: '上传所选文件', exact: true }).click();
      const results = await uploadedFiles;
      for (let i = 0; i < results.length; i++) {
        assert.equal(results[i].status, 'fulfilled', `Missing browser upload response ${report.release.artifacts[i].name}`);
        const response = results[i].value;
        assert(response.ok(), `Upload ${report.release.artifacts[i].name}: HTTP ${response.status()}`);
        assert.equal(response.request().headers()['content-type'], 'application/octet-stream');
      }
      // Chromium can evict network bodies after a 100 MB browser upload. Read
      // the persisted metadata through the real API instead of inspector cache.
      const listed = await jsonResponse(await adminApi(`releases?search=${version}&pageSize=100`), 'uploaded release readback');
      const stored = listed.items.find(row => row.id === release.id);
      assert(stored);
      for (let i = 0; i < report.release.artifacts.length; i++) {
        const result = Object.values(stored.files || {}).find(file => file.name === report.release.artifacts[i].name);
        assert(result);
        for (const key of ['size', 'sha256', 'sha512']) assert.equal(result[key], report.release.artifacts[i][key], `Stored ${key} differs from real artifact`);
      }
      await drawer.getByRole('button', { name: '发布此版本', exact: true }).waitFor({ state: 'visible' });
      await adminPage.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent.trim() === '\u53d1\u5e03\u6b64\u7248\u672c' && !button.disabled));
      await screenshot('13-release-upload-readback');
      return { browserUpload: true, rawOctetStream: true, files: 2, storedFileHashesMatched: true, releaseId: release.id };
    });
    if (uploaded) await check('live-release-publish', async () => {
      assert(report.release.createdByThisRun);
      await adminPage.getByRole('button', { name: '发布此版本', exact: true }).click();
      const dialog = adminPage.getByRole('dialog', { name: '发布软件版本', exact: true });
      await dialog.getByLabel(`输入 ${version} 确认`, { exact: true }).fill(version);
      await screenshot('14-release-publish-confirmation');
      const pending = apiResponse(adminPage, `releases/${report.release.id}/publish`, 'POST');
      await dialog.getByRole('button', { name: '确认发布', exact: true }).click();
      const release = await jsonResponse(await pending, 'real release publish');
      assert.equal(release.status, 'published');
      report.release.publishedByThisRun = true;
      await adminPage.getByRole('button', { name: '撤回此版本', exact: true }).waitFor({ state: 'visible' });
      await screenshot('15-release-published');
      return { releaseId: release.id, version, browserPublish: true, localDockerOnly: true };
    });
    else skip('live-release-publish', 'Real browser create/upload did not succeed');
  }
  const downloaded = await check('live-release-public-current-and-full-download-hashes', async () => {
    const response = await fetch(`${cloudOrigin}/releases/windows-x64/current`, { signal: AbortSignal.timeout(20000) });
    assert.equal(response.status, 200);
    const envelope = await response.json();
    const current = Object.hasOwn(envelope, 'data') ? envelope.data : envelope;
    report.release.publicCurrent = current;
    assert(current, 'No publicly available release on real cloud proxy');
    assert.equal(current.version, version); assert.equal(current.releaseId, report.release.id); assert.equal(current.published, true);
    const manifest = await fetch(`${cloudOrigin}/releases/windows-x64/latest.yml`, { signal: AbortSignal.timeout(20000) });
    assert.equal(manifest.status, 200);
    const yaml = await manifest.text();
    assert(yaml.includes(version) && yaml.includes(report.release.artifacts[0].sha512));
    report.release.downloads = [];
    for (const file of report.release.artifacts) {
      const metadata = current.files.find(row => row.name === file.name);
      assert(metadata);
      for (const key of ['size', 'sha256', 'sha512']) assert.equal(metadata[key], file[key], `Public ${key} does not match real local artifact`);
      const downloadPath = `/releases/files/${current.releaseId}/${encodeURIComponent(file.name)}`;
      const download = await fetch(`${cloudOrigin}${downloadPath}`, { signal: AbortSignal.timeout(180000) });
      assert.equal(download.status, 200);
      const sha256 = crypto.createHash('sha256'), sha512 = crypto.createHash('sha512');
      let size = 0;
      for await (const chunk of download.body) { size += chunk.length; sha256.update(chunk); sha512.update(chunk); }
      const actual = { name: file.name, size, sha256: sha256.digest('hex'), sha512: sha512.digest('base64') };
      report.release.downloads.push(actual);
      for (const key of ['size', 'sha256', 'sha512']) assert.equal(actual[key], file[key], `Full download ${key} mismatch`);
    }
    report.release.fullDownloadVerified = true;
    return { cloudPort: new URL(cloudOrigin).port, manifest: true, fullFilesDownloaded: 2, totalBytes: report.release.downloads.reduce((sum, file) => sum + file.size, 0), sha256AndSha512Matched: true };
  });
  if (downloaded && report.release.publishedByThisRun) {
    await persistReport();
    await runReleaseWithdrawal(path.join(output, 'report.json'));
  } else {
    skip('live-release-withdraw-through-browser', 'A successful owned publication and complete download proof are required before automatic withdrawal');
    report.gaps.push('Release withdrawal was not submitted; owned publication and full-download prerequisites were not satisfied.');
  }
}
async function verifyCompletedReleaseLifecycle() {
  const currentRelease = report.release;
  await check('completed-release-real-browser-evidence-chain', async () => {
    const publicationPath = path.resolve(process.env.ADMIN_LIVE_RELEASE_EVIDENCE || '');
    const withdrawalPath = path.resolve(process.env.ADMIN_LIVE_WITHDRAWAL_EVIDENCE || '');
    const evidenceRoot = `${path.resolve(root, 'admin-ui/output/playwright/admin-live')}${path.sep}`;
    for (const filename of [publicationPath, withdrawalPath]) assert(filename.startsWith(evidenceRoot), 'Original live publication and withdrawal evidence required');
    const publication = JSON.parse(await fs.readFile(publicationPath, 'utf8'));
    const withdrawal = JSON.parse(await fs.readFile(withdrawalPath, 'utf8'));
    const creationPath = path.resolve(publication.release?.resumeEvidence || publicationPath);
    assert(creationPath.startsWith(evidenceRoot));
    const creation = JSON.parse(await fs.readFile(creationPath, 'utf8'));
    for (const item of [creation, publication, withdrawal]) {
      assert.equal(item.mode, 'live-docker-no-mocks');
      assert.equal(item.origins.admin, adminOrigin); assert.equal(item.origins.cloud, cloudOrigin);
      assert.equal(item.release.id, currentRelease.id); assert.equal(item.release.version, currentRelease.version);
    }
    assert.equal(creation.release.createdByThisRun, true);
    assert.equal(publication.release.publishedByThisRun, true); assert.equal(publication.release.fullDownloadVerified, true);
    assert.equal(withdrawal.release.browserWithdrawalSubmitted, true); assert.equal(withdrawal.release.withdrawn, true);
    assert.deepEqual(publication.release.artifacts, currentRelease.artifacts);
    for (const file of currentRelease.artifacts) {
      assert(creation.requests.some(request => request.method === 'PUT' && decodeURIComponent(request.path) === `/admin/api/v1/releases/${currentRelease.id}/files/${file.name}` && (request.httpStatus ?? request.status) === 200), 'Missing original successful real browser upload');
      const downloaded = publication.release.downloads.find(item => item.name === file.name);
      assert.deepEqual(downloaded, file, 'Original full download did not match real current local artifact');
    }
    assert(publication.requests.some(request => request.method === 'POST' && request.path === `/admin/api/v1/releases/${currentRelease.id}/publish` && (request.httpStatus ?? request.status) === 200));
    assert(withdrawal.requests.some(request => request.method === 'POST' && request.path === `/admin/api/v1/releases/${currentRelease.id}/withdraw` && (request.httpStatus ?? request.status) === 200));
    currentRelease.priorLiveEvidence = { creation: creationPath, publicationAndFullDownload: publicationPath, browserWithdrawal: withdrawalPath, originalFullDownloadVerified: true, originalBrowserWithdrawalSubmitted: true };
    report.release = currentRelease;
    return { source: 'previous-actual-browser-runs-not-replayed', filesUploaded: 2, filesFullyDownloaded: 2, browserPublished: true, browserWithdrawn: true, newMutations: 0, filesOverwritten: 0, ...currentRelease.priorLiveEvidence };
  });
  await check('completed-release-current-live-audit-lifecycle', async () => {
    const found = [];
    for (let page = 1; page <= 20; page++) {
      const audit = await jsonResponse(await adminApi(`audit?page=${page}&pageSize=100`), 'release lifecycle audit');
      found.push(...audit.items.filter(item => item.target === currentRelease.id && item.action.startsWith('release.')));
      if (page * 100 >= audit.total) break;
    }
    for (const action of ['release.create', 'release.upload', 'release.publish', 'release.withdraw']) assert(found.some(item => item.action === action && ['success', 'succeeded'].includes(item.outcome)), `Missing real audit event ${action}`);
    for (const file of currentRelease.artifacts) assert(found.some(item => item.action === 'release.upload' && item.details?.name === file.name && item.details?.size === file.size));
    currentRelease.auditLifecycle = found.map(({ id, action, outcome, created_at }) => ({ id, action, outcome, createdAt: created_at }));
    return { releaseId: currentRelease.id, source: 'current-live-admin-api', lifecycleEvents: found.length, successfulActions: 4, uploadedFileAuditEvents: 2 };
  });
  await runReleaseWithdrawal();
}
async function runReleaseWithdrawal(evidenceFile = process.env.ADMIN_LIVE_RELEASE_EVIDENCE || '') {
  const evidencePath = path.resolve(evidenceFile);
  assert(evidencePath.startsWith(`${path.resolve(root, 'admin-ui/output/playwright/admin-live')}${path.sep}`), 'Withdrawal requires this runner\'s original local evidence');
  const evidence = JSON.parse(await fs.readFile(evidencePath, 'utf8'));
  assert.equal(evidence.mode, 'live-docker-no-mocks');
  assert.equal(evidence.origins.admin, adminOrigin); assert.equal(evidence.origins.cloud, cloudOrigin);
  const release = evidence.release;
  assert(['2.0.3', '2.0.4'].includes(release?.version)); assert.equal(release.localOnly, true);
  assert(release.publishedByThisRun && release.fullDownloadVerified, 'Publish and full-download proof is required before withdrawal');
  assert(/^[a-f0-9-]{36}$/.test(release.id));
  report.release = { ...(report.release || {}), id: release.id, version: release.version, originalEvidence: evidencePath, localOnly: true, withdrawn: false, withdrawalHeldForInstalledUpdater: false };
  const eligible = await check('acceptance-release-withdrawal-ownership-and-live-state', async () => {
    const listed = await jsonResponse(await adminApi(`releases?search=${release.version}&pageSize=100`), 'withdrawal target inspection');
    const target = listed.items.find(item => item.id === release.id);
    assert(target && target.version === release.version && target.notes.startsWith('ACCEPTANCE ONLY - local Docker'));
    assert(target.notes.includes(evidence.runId) || (release.resumeEvidence && target.notes.includes(path.basename(path.dirname(release.resumeEvidence)))), 'Release notes do not match original acceptance run');
    for (const file of release.artifacts) {
      const stored = Object.values(target.files || {}).find(item => item.name === file.name);
      assert(stored);
      for (const key of ['size', 'sha256', 'sha512']) assert.equal(stored[key], file[key]);
    }
    assert(['published', 'withdrawn'].includes(target.status));
    report.release.beforeStatus = target.status;
    return { releaseId: target.id, releaseStatus: target.status, originalFilesMatched: 2, otherReleasesChanged: 0 };
  });
  if (!eligible) { skip('live-release-withdraw-through-browser', 'Acceptance release identity could not be confirmed'); return; }
  await check('live-release-withdraw-through-browser', async () => {
    await adminPage.goto(`${base}releases`);
    await adminPage.getByRole('button', { name: `管理版本 ${release.version}`, exact: true }).click();
    if (report.release.beforeStatus === 'published') {
      await adminPage.getByRole('button', { name: '撤回此版本', exact: true }).click();
      const dialog = adminPage.getByRole('dialog', { name: '撤回已发布版本', exact: true });
      await dialog.getByLabel('操作原因').fill(`${runId}: local acceptance installer publish and full-download validation completed; withdrawal authorized after isolated installer exercise`);
      await screenshot('17-release-withdraw-confirmation');
      const pending = apiResponse(adminPage, `releases/${release.id}/withdraw`, 'POST');
      await dialog.getByRole('button', { name: '确认撤回', exact: true }).click();
      const result = await jsonResponse(await pending, 'real browser release withdrawal');
      assert.equal(result.id, release.id); assert.equal(result.status, 'withdrawn');
      report.release.browserWithdrawalSubmitted = true;
      await dialog.waitFor({ state: 'hidden' });
      await adminPage.locator('.release-meta .status-badge').filter({ hasText: '已撤回' }).waitFor({ state: 'visible' });
    }
    const listed = await jsonResponse(await adminApi(`releases?search=${release.version}&pageSize=100`), 'withdrawn release readback');
    const target = listed.items.find(item => item.id === release.id);
    assert.equal(target?.status, 'withdrawn'); assert(target.withdrawnAt);
    report.release.withdrawn = true; report.release.withdrawnAt = target.withdrawnAt;
    await screenshot('18-release-withdrawn');
    return { releaseId: release.id, releaseStatus: target.status, browserSubmitted: report.release.browserWithdrawalSubmitted === true, alreadyWithdrawn: report.release.beforeStatus === 'withdrawn', readback: true, source: report.release.beforeStatus === 'withdrawn' ? 'current-live-readback-only' : 'current-real-browser-mutation' };
  });
  await check('withdrawn-release-unavailable-on-real-cloud-proxy', async () => {
    const currentResponse = await fetch(`${cloudOrigin}/releases/windows-x64/current`, { signal: AbortSignal.timeout(15000) });
    assert.equal(currentResponse.status, 200);
    const currentEnvelope = await currentResponse.json();
    const current = Object.hasOwn(currentEnvelope, 'data') ? currentEnvelope.data : currentEnvelope;
    assert.equal(current, null, 'Withdrawn release remains public current');
    const endpoints = ['/releases/windows-x64/latest.yml', ...release.artifacts.map(file => `/releases/files/${release.id}/${encodeURIComponent(file.name)}`)];
    report.release.publicRejections = [];
    for (const endpoint of endpoints) {
      const response = await fetch(`${cloudOrigin}${endpoint}`, { signal: AbortSignal.timeout(15000) });
      report.release.publicRejections.push({ path: endpoint, httpStatus: response.status });
      await response.arrayBuffer();
      assert.equal(response.status, 404, 'Withdrawn release manifest or artifact remains downloadable');
    }
    return { cloudPort: new URL(cloudOrigin).port, currentIsNull: true, manifestStatus: 404, installerStatus: 404, blockmapStatus: 404 };
  });
  await check('release-withdrawal-audit-readback', async () => {
    const audit = await jsonResponse(await adminApi('audit?page=1&pageSize=100'), 'release withdrawal audit');
    assert(audit.items.some(item => item.target === release.id && item.action === 'release.withdraw' && ['success', 'succeeded'].includes(item.outcome)));
    return { releaseId: release.id, withdrawalAuditPresent: true };
  });
}
async function main() {
  await fs.mkdir(output, { recursive: true });
  await persistReport();
  try {
    await check('docker-and-loopback-prerequisites', async () => {
      [adminOrigin, cloudOrigin, identityOrigin].forEach(localUrl);
      assert(['full', 'admin-pages', 'users-releases', 'releases', 'backups', 'release-withdraw'].includes(scope), 'Unsupported ADMIN_LIVE_SCOPE');
      const containers = await waitContainers();
      const health = await waitReady(`${cloudOrigin}/health/ready`);
      assert.equal(health.ok, true);
      const adminHealth = await waitReady(`${adminOrigin}/health/ready`);
      assert.equal(adminHealth.ok, true);
      const metadata = await waitReady(`${adminIssuer}/.well-known/openid-configuration`);
      assert.equal(metadata.issuer, adminIssuer);
      return { containers: containers.map(({ Service, State, Health }) => ({ service: Service, state: State, health: Health })), realDatabase: true, realIdentity: true };
    }, true);
    report.businessRecordsBefore = businessRecordFingerprint();
    browser = await chromium.launch({ headless: true });
    adminContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
    adminPage = await adminContext.newPage();
    adminPage.setDefaultTimeout(20000);
    adminPage.on('pageerror', error => browserErrors.push(safe(error.message)));
    adminPage.on('response', response => {
      const url = new URL(response.url());
      if (url.origin === adminOrigin && url.pathname.startsWith('/admin/api/v1/')) report.requests.push({ method: response.request().method(), path: url.pathname, httpStatus: response.status() });
    });
    await check('anonymous-admin-access-denied', async () => {
      const context = await browser.newContext();
      try {
        for (const endpoint of ['session', 'overview', 'users']) assert.equal((await context.request.get(`${base}api/v1/${endpoint}`)).status(), 401);
      } finally { await context.close(); }
      return { endpoints: 3, statusCode: 401 };
    });
    await check('real-admin-oidc-and-initial-password', adminLogin, true);
    await check('business-realm-management-identity-readonly', async () => {
      const configuration = JSON.parse(docker(['exec', '-T', 'admin', 'node', '-p', 'JSON.stringify({realm:process.env.ADMIN_IDENTITY_REALM,clientId:process.env.ADMIN_IDENTITY_CLIENT_ID})']).trim());
      for (const field of ['realm', 'clientId']) assert.equal(typeof configuration[field], 'string', `Missing admin identity ${field} configuration`);
      const literal = value => `'${value.replaceAll("'", "''")}'`;
      const realm = literal(configuration.realm), client = literal(configuration.clientId);
      const sql = `SELECT json_build_object('realmExists',EXISTS(SELECT 1 FROM realm WHERE name=${realm}),'clientPresent',EXISTS(SELECT 1 FROM client c JOIN realm r ON r.id=c.realm_id WHERE r.name=${realm} AND c.client_id=${client}),'serviceAccountPresent',EXISTS(SELECT 1 FROM user_entity u JOIN client c ON c.id=u.service_account_client_link JOIN realm r ON r.id=c.realm_id WHERE r.name=${realm} AND c.client_id=${client}))`;
      report.businessRealm = { ...configuration, ...JSON.parse(docker(['exec', '-T', 'postgres', 'psql', '-XAt', '-U', 'bosstodo_admin', '-d', 'keycloak', '-c', sql]).trim()) };
      assert(report.businessRealm.realmExists, 'Existing business realm not found');
      assert(report.businessRealm.clientPresent && report.businessRealm.serviceAccountPresent, 'Business realm is missing the configured management client and/or linked service account; read-only inspection only');
      return { ...report.businessRealm, mutations: 0 };
    });
    if (scope === 'full' || scope === 'users-releases') {
    const registered = await check('real-keycloak-test-user-registration-and-cloud-account', registerOrdinaryUser);
    if (registered) {
      await check('ordinary-token-cannot-access-admin', async () => {
        for (const endpoint of ['session', 'overview', 'users']) {
          const response = await userContext.request.get(`${base}api/v1/${endpoint}`, { headers: { Authorization: `Bearer ${ordinaryToken}` } });
          assert([401, 403].includes(response.status()), `${endpoint} accepted an ordinary user token`);
        }
        const response = await userContext.request.patch(`${base}api/v1/users/${testAccount.accountId}/profile`, {
          headers: { Authorization: `Bearer ${ordinaryToken}` }, data: { displayName: `${runId}-forbidden` },
        });
        assert([401, 403].includes(response.status()));
        return { realOwnerTokenAcceptedByCloud: true, rejectedAdminReads: 3, rejectedAdminWrites: 1 };
      });
      await runUserChecks();
    } else report.gaps.push('User registration failed; user mutation/readback and ordinary-token checks were not run.');
    if (scope === 'full') await runBackupChecks();
    else { skip('live-backup-execution', 'Focused user/release retry; prior RESTORE_VERIFICATION_FAILED evidence is retained'); report.gaps.push('Backup restore failure from the preceding full run is unresolved and was not repeated in this focused run.'); }
    await runReleaseChecks();
    } else if (scope === 'releases') await runReleaseChecks();
    else if (scope === 'backups') await runBackupChecks();
    else if (scope === 'release-withdraw') await runReleaseWithdrawal();
    else {
      const reason = 'Requested admin-pages scope; isolated user writes and backup execution deferred';
      skip('isolated-user-workflows', reason);
      skip('live-backup-execution', reason);
      report.gaps.push(reason);
    }
    if (scope !== 'release-withdraw') {
    for (const args of [
      ['01-overview', '', '运营总览', 'overview'],
      ['02-users', 'users', '用户', 'users'],
      ['03-devices', 'devices', '设备', 'devices'],
      ['04-agents', 'agents', 'Agent 授权', 'agents'],
      ['05-sync', 'sync', '同步运维', 'sync/operations'],
      ['06-reminders', 'reminders', '提醒投递', 'reminders'],
      ['07-releases', 'releases', '版本发布', 'releases'],
      ['08-system', 'system', '审计与系统安全', 'audit'],
    ]) await screen(...args);
    await check('live-sync-conflict-reasons-and-private-content-boundary', async () => {
      await adminPage.goto(`${base}sync`);
      const pending = apiResponse(adminPage, 'sync/conflicts');
      await adminPage.getByRole('tab', { name: '冲突记录', exact: true }).click();
      const conflicts = await jsonResponse(await pending, 'conflict diagnostics');
      assert(Array.isArray(conflicts.items));
      await adminPage.getByRole('columnheader', { name: '冲突原因', exact: true }).waitFor();
      for (const row of conflicts.items) {
        assert(Array.isArray(row.reasonCodes) && row.reasonCodes.length);
        assert(typeof row.reason === 'string' && row.reason.length > 4);
        for (const field of ['details', 'operation_payload', 'local', 'remote', 'base']) assert(!Object.hasOwn(row, field));
      }
      if (conflicts.items.length) await adminPage.getByText(conflicts.items[0].reason, { exact: true }).first().waitFor();
      await screenshot('19-sync-conflict-reasons');
      return { populatedRows: conflicts.items.length, reasonColumnRendered: true, privateSnapshotsReturned: false, routeInterceptions: 0 };
    });
    await check('system-backup-list-and-eight-character-password-form', async () => {
      await adminPage.goto(`${base}system`);
      const pending = apiResponse(adminPage, 'backups');
      await adminPage.getByRole('tab', { name: '备份作业' }).click();
      const backups = await jsonResponse(await pending, 'real backup list');
      assert(Array.isArray(backups.items));
      await adminPage.getByRole('tab', { name: '管理员凭据' }).click();
      await adminPage.getByRole('button', { name: '修改密码', exact: true }).click();
      await adminPage.getByLabel('当前密码', { exact: true }).fill('form-check-only');
      await adminPage.getByLabel('新密码', { exact: true }).fill('abcdefgh');
      await adminPage.getByLabel('确认新密码', { exact: true }).fill('abcdefgh');
      assert.equal(await adminPage.getByRole('button', { name: '更新密码', exact: true }).isEnabled(), true);
      await adminPage.getByRole('button', { name: '取消', exact: true }).click();
      return { backupTotal: backups.total, eightCharacterFormAccepted: true, passwordSubmitted: false };
    });
    }
    await check('real-logout-invalidates-admin-session', async () => {
      await adminPage.goto(base);
      await adminPage.getByRole('heading', { name: '运营总览', exact: true }).waitFor();
      const cookies = await adminContext.cookies(base);
      const cookie = cookies.find(item => item.name === 'bosstodo_admin_session');
      assert(cookie); remember(cookie.value);
      const events = await Promise.allSettled([
        apiResponse(adminPage, 'logout', 'POST'),
        adminPage.waitForRequest(request => request.url().split('?')[0] === `${base}auth/login`),
        adminPage.getByRole('button', { name: '退出登录', exact: true }).click(),
      ]);
      for (const event of events) assert.equal(event.status, 'fulfilled', 'Logout browser click, response or redirect missing');
      const response = events[0].value;
      assert.equal(response.status(), 200, 'Real logout request failed');
      const oldSession = await fetch(`${base}api/v1/session`, { headers: { Cookie: `${cookie.name}=${cookie.value}` }, signal: AbortSignal.timeout(10000) });
      assert.equal(oldSession.status, 401);
      return { oldSessionRejected: 401, browserRedirected: true, identitySsoMayReauthenticate: true };
    });
    await check('browser-runtime-without-mocks', async () => { assert.equal(browserErrors.length, 0, browserErrors.join('; ')); return { pageErrors: 0, routeInterceptions: 0 }; });
    await check('existing-business-records-unchanged-throughout-run', async () => {
      report.businessRecordsAfter = businessRecordFingerprint();
      assert.deepEqual(report.businessRecordsAfter, report.businessRecordsBefore, 'Tasks, contacts, or memories changed during this run');
      return { businessTableFingerprintsMatched: 3 };
    });
  } catch (error) {
    report.fatalError = safe(error.message);
  } finally {
    await browser?.close();
    report.finishedAt = new Date().toISOString();
    report.status = report.fatalError || report.checks.some(item => item.status === 'failed') ? 'failed' : 'passed';
    await persistReport();
    console.log(JSON.stringify({ status: report.status, passed: report.checks.filter(item => item.status === 'passed').length, failed: report.checks.filter(item => item.status === 'failed').length, skipped: report.checks.filter(item => item.status === 'skipped').length, screenshots: report.screenshots.length, report: path.join(output, 'report.json'), mode: report.mode }, null, 2));
    if (report.status !== 'passed') process.exitCode = 1;
  }
}

main().catch(error => { console.error(safe(error.message)); process.exitCode = 1; });
