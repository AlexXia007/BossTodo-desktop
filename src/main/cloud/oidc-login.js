const http = require('node:http');
const crypto = require('node:crypto');
const { PROTOCOL_VERSION, SyncError, requireSync } = require('../../shared/sync-contract');

function trustedUrl(value, { allowLoopback = false, originOnly = false } = {}) {
  let url;
  try { url = new URL(value); } catch {}
  requireSync(url && !url.username && !url.password && !url.hash
    && (url.protocol === 'https:' || (allowLoopback && url.protocol === 'http:' && url.hostname === '127.0.0.1'))
    && (!originOnly || (!url.search && url.pathname === '/')),
  'INVALID_CLOUD_URL', '服务地址必须使用 HTTPS；本机开发服务仅支持 127.0.0.1');
  return url;
}

function isLoopbackCloudUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'http:' && url.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

function serviceOrigin(value, { allowLoopback = false } = {}) {
  const url = trustedUrl(value, { allowLoopback });
  requireSync(!url.search, 'INVALID_CLOUD_URL', '云服务地址不能包含查询参数，请填写服务地址');
  // Keep a deployment prefix such as /bosstodo. The discovery document may
  // advertise the canonical prefix when the user entered only the domain.
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${pathname}`;
}

class OidcLogin {
  constructor({ openExternal, fetchImpl = globalThis.fetch, allowLoopback = false,
    timeoutMs = Number.parseInt(process.env.BOSSTODO_LOGIN_TIMEOUT_MS || '900000', 10) }) {
    this.openExternal = openExternal;
    this.fetch = fetchImpl;
    this.allowLoopback = allowLoopback;
    this.timeoutMs = Number.isFinite(timeoutMs) && timeoutMs >= 30_000 ? timeoutMs : 900_000;
    this.active = null;
    this.configs = new Map();
  }

  async library() {
    globalThis.crypto ||= crypto.webcrypto;
    return import('openid-client');
  }

  async json(url, options = {}, { initialLogin = false } = {}) {
    trustedUrl(String(url), { allowLoopback: this.allowLoopback });
    const response = await this.fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      let body;
      try { body = await response.json(); } catch {}
      const messages = {
        RATE_LIMIT: '请求较频繁，请稍后重试。本地资料已保留。',
        REMINDER_POLICY_CHANGED: '提醒设备设置已被其他设备修改，请刷新后重新选择',
        REMINDER_DEVICE_UNAVAILABLE: '所选设备不可用或已撤销，请刷新设备列表',
        INVALID_REMINDER_POLICY: '请选择有效的提醒方式和设备',
        DEVICE_UNAUTHORIZED: '当前设备未授权或已撤销，请重新登录并连接',
        DEVICE_REVOKED: '当前设备已撤销，请重新登录并连接'
      };
      const code = response.status === 401 ? (initialLogin ? 'LOGIN_REJECTED' : 'SIGNED_OUT') : response.status === 429 ? 'RATE_LIMIT'
        : Object.hasOwn(messages, body?.code) ? body.code : 'CLOUD_UNAVAILABLE';
      const serverMessage = typeof body?.message === 'string' && body.message.length <= 300
        ? body.message.trim() : '';
      throw new SyncError(code, serverMessage || (code === 'SIGNED_OUT' ? '登录已失效，请重新登录'
        : code === 'LOGIN_REJECTED' ? '云端没有接受这次登录凭证，请重新登录；如果仍失败，请检查邮箱是否已验证'
        : messages[code] || '暂时无法连接云服务，本地资料未受影响'));
    }
    return response.json();
  }

  async discover(serverUrl) {
    const origin = serviceOrigin(serverUrl, { allowLoopback: this.allowLoopback });
    const metadata = await this.json(`${origin}/.well-known/bosstodo`);
    requireSync(metadata.protocolVersion === PROTOCOL_VERSION && typeof metadata.clientId === 'string' && metadata.clientId.length > 0
      && typeof metadata.region === 'string', 'INVALID_CLOUD_METADATA', '云服务尚未配置完整的桌面登录信息');
    const canonicalOrigin = typeof metadata.origin === 'string'
      ? serviceOrigin(metadata.origin, { allowLoopback: this.allowLoopback })
      : origin;
    requireSync(new URL(canonicalOrigin).origin === new URL(origin).origin,
      'CLOUD_ORIGIN_MISMATCH', '云服务返回的地址与当前服务不是同一站点');
    const issuer = trustedUrl(metadata.issuer, { allowLoopback: this.allowLoopback });
    const client = await this.library();
    const fetchIdentity = (url, init) => {
      const endpoint = trustedUrl(String(url), { allowLoopback: this.allowLoopback });
      requireSync(endpoint.origin === issuer.origin, 'UNTRUSTED_IDENTITY_ENDPOINT', '身份服务地址与发行者不一致');
      return this.fetch(url, { ...init, redirect: 'error' });
    };
    const config = await client.discovery(issuer, metadata.clientId, undefined, client.None(), {
      [client.customFetch]: fetchIdentity,
      timeout: 15,
      ...(issuer.protocol === 'http:' ? { execute: [client.allowInsecureRequests] } : {})
    });
    requireSync(config.serverMetadata().issuer === issuer.href.replace(/\/$/, '')
      || config.serverMetadata().issuer === issuer.href, 'ISSUER_MISMATCH', '身份服务发行者不一致');
    const value = { client, config, metadata, serverUrl: canonicalOrigin };
    this.configs.set(`${canonicalOrigin}:${metadata.issuer}:${metadata.clientId}`, value);
    return value;
  }

  async configuration(session) {
    const key = `${session.serverUrl}:${session.issuer}:${session.clientId}`;
    const cached = this.configs.get(key);
    if (cached) return cached;
    const discovered = await this.discover(session.serverUrl);
    requireSync(discovered.metadata.issuer === session.issuer && discovered.metadata.clientId === session.clientId,
      'IDENTITY_CONFIG_CHANGED', '云服务的登录配置已变化，请重新确认服务并登录');
    return discovered;
  }

  async login(serverUrl) {
    requireSync(!this.active, 'LOGIN_IN_PROGRESS', '登录窗口已打开，请先完成或取消本次登录');
    // A user who explicitly enters the local Docker address should not need
    // a hidden build-time flag. Loopback is limited to 127.0.0.1; public HTTP
    // endpoints remain rejected by trustedUrl and still require HTTPS.
    if (isLoopbackCloudUrl(serverUrl)) this.allowLoopback = true;
    const attempt = { cancel: null };
    this.active = attempt;
    let server;
    let timer;
    try {
      const { client, config, metadata, serverUrl: origin } = await this.discover(serverUrl);
      requireSync(this.active === attempt, 'LOGIN_CANCELLED', '已取消登录');
      const verifier = client.randomPKCECodeVerifier();
      const challenge = await client.calculatePKCECodeChallenge(verifier);
      const state = client.randomState();
      const nonce = client.randomNonce();
      let resolveCallback, rejectCallback;
      const callback = new Promise((resolve, reject) => { resolveCallback = resolve; rejectCallback = reject; });
      callback.catch(() => {});
      attempt.cancel = () => rejectCallback(new SyncError('LOGIN_CANCELLED', '已取消登录'));
      let redirectUri;
      let accepted = false;
      server = http.createServer((request, response) => {
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
        const url = new URL(request.url, redirectUri);
        if (request.method !== 'GET' || request.headers.host !== new URL(redirectUri).host
          || url.pathname !== '/callback' || url.searchParams.get('state') !== state || accepted) {
          response.writeHead(400);
          response.end('登录回调无效，请回到原登录窗口继续。');
          return;
        }
        accepted = true;
        response.end('登录信息已收到，请返回 BossTodo 查看结果。');
        resolveCallback(url);
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
      const authorizationUrl = client.buildAuthorizationUrl(config, {
        redirect_uri: redirectUri, scope: 'openid email profile offline_access',
        code_challenge: challenge, code_challenge_method: 'S256', state, nonce,
        prompt: 'select_account'
      });
      requireSync(trustedUrl(authorizationUrl.href, { allowLoopback: this.allowLoopback }).origin === new URL(metadata.issuer).origin,
        'UNTRUSTED_IDENTITY_ENDPOINT', '登录页面地址与身份服务不一致');
      timer = setTimeout(() => rejectCallback(new SyncError('LOGIN_TIMEOUT', '登录等待超时，可以重新打开登录窗口')), this.timeoutMs);
      await this.openExternal(authorizationUrl.href);
      const url = await callback;
      const tokens = await client.authorizationCodeGrant(config, url, {
        pkceCodeVerifier: verifier, expectedState: state, expectedNonce: nonce, idTokenExpected: true
      });
      requireSync(this.active === attempt, 'LOGIN_CANCELLED', '已取消登录');
      const claims = tokens.claims();
      requireSync(claims && typeof claims.sub === 'string' && typeof tokens.refresh_token === 'string',
        'LOGIN_INCOMPLETE', '身份服务未返回完整凭证，请检查桌面客户端的离线访问配置');
      const account = await this.json(`${origin}/v1/account`, { headers: { Authorization: `Bearer ${tokens.access_token}` } }, { initialLogin: true });
      requireSync(account.accountId && account.issuer === claims.iss && account.subject === claims.sub
        && account.spaceId && account.sessionId,
        'ACCOUNT_MISMATCH', '身份服务与资料空间的账号不一致，已停止连接');
      return {
        serverUrl: origin, issuer: claims.iss, clientId: metadata.clientId,
        accountId: account.accountId,
        subject: claims.sub, spaceId: account.spaceId, sessionId: account.sessionId,
        email: account.email, region: metadata.region, serviceName: metadata.serviceName || 'BossTodo Cloud',
        username: account.profile?.username || claims.preferred_username || '',
        displayName: account.profile?.displayName || claims.name || '',
        avatarUrl: account.profile?.avatarUrl || claims.picture || '',
        phone: account.profile?.phone || claims.phone_number || '',
        timezone: account.profile?.timezone || claims.zoneinfo || 'Asia/Shanghai',
        accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
        expiresAt: Date.now() + Math.max(0, (tokens.expires_in || 60) - 15) * 1000
      };
    } catch (error) {
      if (error instanceof SyncError) throw error;
      const failure = new SyncError('LOGIN_FAILED', '登录未完成，请检查身份服务配置或重新登录');
      Object.defineProperty(failure, 'cause', { value: error });
      throw failure;
    } finally {
      clearTimeout(timer);
      if (server?.listening) await new Promise((resolve) => server.close(resolve));
      if (this.active === attempt) this.active = null;
    }
  }

  cancel() {
    this.active?.cancel?.();
    this.active = null;
  }

  async refresh(session) {
    const { client, config } = await this.configuration(session);
    try {
      const tokens = await client.refreshTokenGrant(config, session.refreshToken);
      const claims = tokens.claims();
      requireSync(!claims || (claims.sub === session.subject && claims.iss === session.issuer),
        'ACCOUNT_MISMATCH', '刷新后的账号与资料库不一致');
      return {
        ...session, accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token || session.refreshToken,
        expiresAt: Date.now() + Math.max(0, (tokens.expires_in || 60) - 15) * 1000
      };
    } catch (error) {
      if (error instanceof SyncError) throw error;
      throw new SyncError('SIGNED_OUT', '登录已失效，请重新登录；本地修改已保留');
    }
  }

  async logout(session) {
    let cloudRevoked = false;
    let identityRevoked = false;
    try {
      await this.json(`${session.serverUrl}/v1/session/logout`, {
        method: 'POST', headers: { Authorization: `Bearer ${session.accessToken}` }
      });
      cloudRevoked = true;
    } catch {}
    try {
      const { client, config } = await this.configuration(session);
      await client.tokenRevocation(config, session.refreshToken, { token_type_hint: 'refresh_token' });
      identityRevoked = true;
    } catch {}
    return { cloudRevoked, identityRevoked };
  }
}

module.exports = { OidcLogin, trustedUrl, serviceOrigin };
