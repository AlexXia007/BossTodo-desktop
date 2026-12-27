const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');

const compose = (...args) => {
  const result = spawnSync('docker', ['compose', '-f', 'docker-compose.local.yml', ...args], { stdio: 'inherit', shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`docker compose ${args.join(' ')} 失败`);
};

async function waitFor(url, label, predicate = (response) => response.ok, attempts = 60) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (predicate(response)) return response;
      lastError = new Error(`${label} 返回 HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`${label} 未就绪：${lastError?.message || '未知错误'}`);
}

function decodeHtmlAttribute(value) {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
}

function rememberCookies(jar, response) {
  const values = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')].filter(Boolean);
  for (const value of values) {
    const pair = value.split(';', 1)[0];
    const separator = pair.indexOf('=');
    if (separator > 0) jar.set(pair.slice(0, separator), pair.slice(separator + 1));
  }
}

async function browserFetch(jar, url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (jar.size) headers.set('Cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '));
  const response = await fetch(url, { ...options, headers, redirect: 'manual' });
  rememberCookies(jar, response);
  return response;
}

async function loginWithPkce(metadata) {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(24).toString('base64url');
  const nonce = crypto.randomBytes(24).toString('base64url');
  const redirectUri = 'http://127.0.0.1:39123/callback';
  const authorization = new URL(metadata.authorization_endpoint);
  authorization.search = new URLSearchParams({
    client_id: 'bosstodo-desktop', redirect_uri: redirectUri, response_type: 'code',
    scope: 'openid email profile offline_access', state, nonce, code_challenge: challenge, code_challenge_method: 'S256'
  });

  const cookies = new Map();
  const loginPage = await browserFetch(cookies, authorization);
  if (!loginPage.ok) throw new Error(`OIDC 登录页返回 HTTP ${loginPage.status}`);
  const html = await loginPage.text();
  const action = /<form[^>]+id="kc-form-login"[^>]+action="([^"]+)"/i.exec(html)?.[1];
  if (!action) throw new Error('OIDC 登录页缺少登录表单');

  const login = await browserFetch(cookies, new URL(decodeHtmlAttribute(action), authorization), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      username: 'boss@local.bosstodo', password: 'bosstodo-local-password', credentialId: ''
    })
  });
  const location = login.headers.get('location');
  if (!location) throw new Error(`OIDC 登录未返回授权码，HTTP ${login.status}`);
  const callback = new URL(location);
  if (callback.searchParams.get('state') !== state) throw new Error('OIDC 登录 state 校验失败');
  const code = callback.searchParams.get('code');
  if (!code) throw new Error(`OIDC 登录失败：${callback.searchParams.get('error') || '缺少授权码'}`);

  const token = await fetch(metadata.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: 'bosstodo-desktop', code,
      redirect_uri: redirectUri, code_verifier: verifier
    })
  });
  const payload = await token.json();
  if (!token.ok || !payload.access_token) {
    throw new Error(`OIDC 令牌交换失败：${payload.error_description || payload.error || token.status}`);
  }
  if (!payload.refresh_token) throw new Error('OIDC 令牌交换成功但没有刷新令牌，offline_access 未生效');
  return payload.access_token;
}

async function main() {
  const docker = spawnSync('docker', ['version'], { stdio: 'ignore', shell: false });
  if (docker.error || docker.status !== 0) {
    throw new Error('Docker 引擎未运行。请先启动 Docker Desktop，再执行 npm run docker:acceptance');
  }

  compose('up', '-d', '--build');
  try {
    const cloudOrigin = process.env.CLOUD_ACCEPTANCE_ORIGIN || 'http://127.0.0.1:14318';
    const identityOrigin = process.env.IDENTITY_ACCEPTANCE_ORIGIN || 'http://127.0.0.1:18081';
    const live = await waitFor(`${cloudOrigin}/health/live`, 'BossTodo 云服务存活检查');
    const liveHealth = await live.json();
    if (liveHealth.ok !== true) throw new Error('云服务存活响应不正确');

    const cloud = await waitFor(`${cloudOrigin}/health/ready`, 'BossTodo 云服务就绪检查');
    const health = await cloud.json();
    if (health.ok !== true || health.checks?.database?.ok !== true
      || health.checks?.schema?.ok !== true || health.checks?.oidc?.ok !== true) {
      throw new Error('云服务就绪响应不完整');
    }

    const discovery = await waitFor(
      `${identityOrigin}/realms/bosstodo-mcp/.well-known/openid-configuration`,
      '本地 OIDC 服务'
    );
    const metadata = await discovery.json();
    if (!metadata.issuer.endsWith('/realms/bosstodo-mcp') || !metadata.authorization_endpoint) {
      throw new Error('OIDC discovery 响应不完整');
    }

    const accessToken = await loginWithPkce(metadata);
    const authenticated = await fetch(`${cloudOrigin}/v1/capabilities`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!authenticated.ok) {
      const body = await authenticated.text();
      throw new Error(`真实 OIDC 令牌无法通过云服务鉴权：HTTP ${authenticated.status} ${body}`);
    }

    const cloudMetadata = await (await fetch(`${cloudOrigin}/.well-known/bosstodo`)).json();
    if (!cloudMetadata.capabilities?.includes('recovery-commit-v1')) {
      throw new Error('云服务能力合同未加载');
    }
    const unauthorized = await fetch(`${cloudOrigin}/v1/account`);
    if (unauthorized.status !== 401) throw new Error('未登录请求没有被拒绝');

    const metricsUnauthorized = await fetch(`${cloudOrigin}/metrics`);
    if (metricsUnauthorized.status !== 401) throw new Error('监控指标未阻止匿名访问');
    const metrics = await fetch(`${cloudOrigin}/metrics`, {
      headers: { Authorization: 'Bearer local-test-observability-token-2026-only' }
    });
    const metricsBody = await metrics.text();
    if (!metrics.ok || !metricsBody.includes('bosstodo_http_requests_total')
      || !metricsBody.includes('bosstodo_ready 1')) {
      throw new Error('监控指标响应不正确');
    }

    console.log(JSON.stringify({
      status: 'passed',
      checks: [
        'Docker PostgreSQL、Keycloak、BossTodo 云服务已启动',
        '云服务存活检查通过',
        '数据库、当前 RLS 结构和 OIDC 公钥就绪检查通过',
        '本地 OIDC discovery 可用',
        '真实 OIDC 授权码 + PKCE 登录令牌通过云服务鉴权',
        '云服务能力合同可读',
        '未登录请求被拒绝',
        '监控指标需要独立令牌且可被采集'
      ],
      note: '此命令验证本地容器基础闭环；双 Electron 登录、授权上传、冲突、恢复和备份验收仍需执行专项命令。'
    }, null, 2));
  } catch (error) {
    compose('ps');
    throw error;
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
