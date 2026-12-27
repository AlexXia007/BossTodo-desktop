const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');

const desktop = process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(__dirname, '../../MoliTodo-source');
const { chromium } = require(path.join(desktop, 'node_modules/playwright'));

async function main() {
  const cloud = `http://127.0.0.1:${process.env.CLOUD_PORT || 14318}`;
  const identity = `http://127.0.0.1:${process.env.KEYCLOAK_PORT || 18081}/realms/bosstodo-mcp`;
  const realm = JSON.parse(await fs.readFile(path.resolve(__dirname, '../docker/local-keycloak/bosstodo-mcp-realm.json'), 'utf8'));
  const user = realm.users[0];
  const oidc = await (await fetch(`${identity}/.well-known/openid-configuration`)).json();
  const browser = await chromium.launch({ headless: true, args: ['--no-proxy-server'] });
  let callbackServer;

  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const verifier = crypto.randomBytes(48).toString('base64url');
    const state = crypto.randomUUID();
    callbackServer = http.createServer((_request, response) => response.end('Login complete'));
    await new Promise(resolve => callbackServer.listen(0, '127.0.0.1', resolve));
    const redirect = `http://127.0.0.1:${callbackServer.address().port}/callback`;
    const url = new URL(oidc.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: 'bosstodo-desktop', redirect_uri: redirect, response_type: 'code',
      scope: 'openid profile email', state,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256'
    });
    await page.goto(url.href);
    await page.locator('#username').fill(user.email);
    await page.locator('#password').fill(user.credentials[0].value);
    await page.locator('#kc-login').click();
    await page.waitForURL(u => u.href.startsWith(redirect) || u.pathname.includes('consent'), { timeout: 15000 }).catch(() => {});
    if (!page.url().startsWith(redirect)) {
      const accept = page.locator('input[name="accept"],button[name="accept"]');
      if (await accept.count()) await accept.first().click();
    }
    await page.waitForURL(`${redirect}**`);
    const callback = new URL(page.url());
    assert.equal(callback.searchParams.get('state'), state);
    const tokenResponse = await fetch(oidc.token_endpoint, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', client_id: 'bosstodo-desktop',
        code: callback.searchParams.get('code'), redirect_uri: redirect, code_verifier: verifier
      })
    });
    assert(tokenResponse.ok, `token exchange HTTP ${tokenResponse.status}`);
    const { access_token: token } = await tokenResponse.json();
    await context.close();

    const request = async (route, options = {}) => {
      const response = await fetch(`${cloud}${route}`, {
        ...options,
        headers: { authorization: `Bearer ${token}`, ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers || {}) }
      });
      const data = await response.json();
      assert(response.ok, `${route}: ${data.code || response.status}`);
      return data;
    };

    const original = await request('/v1/account/profile');
    const stamp = crypto.randomUUID().slice(0, 8);
    const changed = {
      displayName: `${original.display_name || '老板'} 验证${stamp}`,
      phone: `+86138000${stamp.replace(/\D/g, '').padEnd(6, '0').slice(0, 6)}`
    };
    const saved = await request('/v1/account/profile', { method: 'PATCH', body: JSON.stringify(changed) });
    assert.equal(saved.display_name, changed.displayName);
    assert.equal(saved.phone, changed.phone);
    const accountAfterProfileChange = await request('/v1/account');
    assert.equal(accountAfterProfileChange.profile.displayName, changed.displayName);
    assert.equal(accountAfterProfileChange.profile.phone, changed.phone);
    await request('/v1/account/profile', {
      method: 'PATCH', body: JSON.stringify({ displayName: original.display_name, phone: original.phone })
    });

    const oldPassword = user.credentials[0].value;
    const temporaryPassword = `${oldPassword}-verify-${stamp}`;
    await request('/v1/account/password', {
      method: 'POST', body: JSON.stringify({ currentPassword: oldPassword, newPassword: temporaryPassword, confirmation: temporaryPassword })
    });
    await request('/v1/account/password', {
      method: 'POST', body: JSON.stringify({ currentPassword: temporaryPassword, newPassword: oldPassword, confirmation: oldPassword })
    });
    console.log('PASS account profile update, old-token preservation, password update and restoration');
  } finally {
    if (callbackServer) await new Promise(resolve => callbackServer.close(resolve));
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
