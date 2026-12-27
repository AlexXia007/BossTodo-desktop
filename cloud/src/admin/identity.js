const { fail } = require('./store');
const { decodeJwt } = require('jose');

class AdminIdentity {
  constructor({ baseUrl, realm, clientId, clientSecret, fetchImpl = fetch }) {
    Object.assign(this, { baseUrl: baseUrl.replace(/\/$/, ''), realm, clientId, clientSecret, fetch: fetchImpl });
  }
  async managementToken() {
    if (this.cached && this.cached.until > Date.now()) return this.cached.token;
    const response = await this.fetch(`${this.baseUrl}/realms/${encodeURIComponent(this.realm)}/protocol/openid-connect/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.clientId, client_secret: this.clientSecret }), signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw fail('IDENTITY_UNAVAILABLE', '账号服务暂时不可用', 503);
    const result = await response.json();
    this.cached = { token: result.access_token, until: Date.now() + Math.max(10, result.expires_in - 20) * 1000 };
    return this.cached.token;
  }
  async request(path, { method = 'GET', body } = {}) {
    const token = await this.managementToken();
    const response = await this.fetch(`${this.baseUrl}/admin/realms/${encodeURIComponent(this.realm)}${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw fail(response.status === 409 ? 'IDENTITY_CONFLICT' : 'IDENTITY_UPDATE_FAILED',
      response.status === 409 ? '该登录账号或邮箱已被使用' : '账号服务未完成此操作，请重试', response.status === 404 ? 404 : response.status === 409 ? 409 : 502);
    if (response.status === 204 || response.headers.get('content-length') === '0') return {};
    return response.json();
  }
  async managementSubject() {
    // The credential grant comes directly from the configured realm's token endpoint.
    const { sub } = decodeJwt(await this.managementToken());
    if (typeof sub !== 'string' || !sub) throw fail('IDENTITY_INVALID_RESPONSE', '账号服务未返回管理账号标识', 502);
    return sub;
  }
  listUsers({ search = '', first = 0, max = 100 } = {}) { return this.request(`/users?${new URLSearchParams({ search, first: String(first), max: String(max) })}`); }
  countUsers({ search = '' } = {}) { return this.request(`/users/count?${new URLSearchParams({ search })}`); }
  getUser(id) { return this.request(`/users/${encodeURIComponent(id)}`); }
  updateUser(id, patch) { return this.request(`/users/${encodeURIComponent(id)}`, { method: 'PUT', body: patch }); }
  resetPassword(id, password, temporary = true) { return this.request(`/users/${encodeURIComponent(id)}/reset-password`, { method: 'PUT', body: { type: 'password', value: password, temporary } }); }
  logoutUser(id) { return this.request(`/users/${encodeURIComponent(id)}/logout`, { method: 'POST' }); }
  listSessions(id) { return this.request(`/users/${encodeURIComponent(id)}/sessions`); }
}
module.exports = { AdminIdentity };
