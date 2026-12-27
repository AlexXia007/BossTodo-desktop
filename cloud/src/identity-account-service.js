const { requireSync } = require('@bosstodo/sync-contract');

class IdentityAccountService {
  constructor({ baseUrl = '', fetchImpl = globalThis.fetch } = {}) {
    this.baseUrl = String(baseUrl || '').replace(/\/$/, '');
    this.fetch = fetchImpl;
  }

  endpoint(principal, path) {
    const base = this.baseUrl || principal.issuer;
    const url = new URL(`bosstodo-account${path || ''}`, `${base.replace(/\/$/, '')}/`);
    requireSync(url.protocol === 'https:' || url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === 'keycloak',
      'IDENTITY_ENDPOINT_INVALID', '身份服务地址不安全');
    return url.href;
  }

  async request(principal, authorization, path, { method = 'GET', body } = {}) {
    requireSync(typeof authorization === 'string' && /^Bearer\s+[^\s]+$/i.test(authorization),
      'IDENTITY_SESSION_REQUIRED', '登录会话已失效，请重新登录');
    const response = await this.fetch(this.endpoint(principal, path), {
      method,
      signal: AbortSignal.timeout(15_000),
      headers: {
        Accept: 'application/json',
        Authorization: authorization,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    if (response.ok) {
      if (response.status === 204) return {};
      try { return await response.json(); } catch { return {}; }
    }
    let detail = {};
    try { detail = await response.json(); } catch {}
    const code = detail.code || (response.status === 401 ? 'IDENTITY_SESSION_REQUIRED'
      : response.status === 409 ? 'IDENTITY_CONFLICT' : 'IDENTITY_UPDATE_FAILED');
    const message = response.status === 401 ? '登录会话已失效，请重新登录'
      : response.status === 400 ? '身份资料校验失败，请检查输入内容'
        : '身份资料暂时无法修改，请稍后重试';
    throw Object.assign(new Error(/[\u4e00-\u9fff]/.test(detail.message || '') ? detail.message : message), { code, statusCode: response.status });
  }

  async updateEmail(principal, authorization, email, currentPassword) {
    return this.request(principal, authorization, '/email', { method: 'POST', body: { email, currentPassword } });
  }

  async updatePassword(principal, authorization, input) {
    return this.request(principal, authorization, '/password', { method: 'POST', body: input });
  }
}

module.exports = IdentityAccountService;
