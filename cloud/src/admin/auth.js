const crypto = require('node:crypto');
const { createRemoteJWKSet, jwtVerify } = require('jose');
const { fail } = require('./store');

const COOKIE = 'bosstodo_admin_session';
const LOGIN_COOKIE = 'bosstodo_admin_login';
function readCookie(request) { return Object.fromEntries(String(request.headers.cookie||'').split(';').map(part=>part.trim()).filter(Boolean).map(part=>{const i=part.indexOf('=');try{return i<0?['','']:[part.slice(0,i),decodeURIComponent(part.slice(i+1))];}catch{return['',''];}})); }
const b64 = value => Buffer.from(value).toString('base64url');
class AdminAuth {
  constructor({ pool, issuer, audience, clientId, clientSecret, jwksUrl, tokenUrl, authorizeUrl, publicOrigin, secure = true, fetchImpl = fetch }) {
    Object.assign(this, { pool, issuer, audience, clientId, clientSecret, tokenUrl, authorizeUrl, publicOrigin: publicOrigin.replace(/\/$/, ''), secure, fetch: fetchImpl });
    this.jwks = createRemoteJWKSet(new URL(jwksUrl), { timeoutDuration: 5000 });
    this.loginLimiter = new Map();
    this.sessionTokens = new Map();
  }
  async start(request, reply) {
    this.rateLimit(request);
    const state = b64(crypto.randomBytes(32)), nonce = b64(crypto.randomBytes(24));
    const verifier = b64(crypto.randomBytes(48));
    const challenge = b64(crypto.createHash('sha256').update(verifier).digest());
    await this.pool.query('INSERT INTO admin.login_attempts(id,state,verifier,nonce,expires_at) VALUES($1,$2,$3,$4,now()+interval \'5 minutes\')',
      [crypto.randomUUID(), state, verifier, nonce]);
    const url = new URL(this.authorizeUrl);
    url.search = new URLSearchParams({ client_id: this.clientId, redirect_uri: `${this.publicOrigin}/auth/callback`, response_type: 'code', scope: 'openid profile email', state, nonce, code_challenge: challenge, code_challenge_method: 'S256' });
    const cookiePath = new URL(this.publicOrigin).pathname.replace(/\/$/, '') || '/';
    reply.header('Set-Cookie', `${LOGIN_COOKIE}=${state}; Path=${cookiePath}; HttpOnly; SameSite=Lax; Max-Age=300${this.secure ? '; Secure' : ''}`);
    return reply.redirect(url.href);
  }
  rateLimit(request) {
    const now = Date.now(), key = request.ip;
    let item = this.loginLimiter.get(key);
    if (!item || item.until <= now) item = { count: 0, until: now + 60000 };
    item.count++; this.loginLimiter.set(key, item);
    if (item.count > 12) throw fail('RATE_LIMIT', '尝试次数过多，请稍后再试', 429);
  }
  async callback(request, reply) {
    this.rateLimit(request);
    const { code, state, error } = request.query || {};
    if (error || typeof code !== 'string' || typeof state !== 'string') throw fail('LOGIN_FAILED', '管理员登录未完成', 401);
    if (readCookie(request)[LOGIN_COOKIE] !== state) throw fail('LOGIN_STATE_INVALID', '请从当前浏览器重新开始登录', 401);
    await this.pool.query('DELETE FROM admin.login_attempts WHERE expires_at<=now()');
    const found = await this.pool.query('DELETE FROM admin.login_attempts WHERE state=$1 AND expires_at>now() RETURNING id,verifier,nonce', [state]);
    if (!found.rowCount) throw fail('LOGIN_STATE_INVALID', '登录已过期，请重新开始', 401);
    const redirectUri = `${this.publicOrigin}/auth/callback`;
    const response = await this.fetch(this.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: this.clientId, client_secret: this.clientSecret, code, redirect_uri: redirectUri, code_verifier: found.rows[0].verifier }), signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw fail('LOGIN_FAILED', '管理员登录凭证无效，请重试', 401);
    const token = await response.json();
    let payload;
    try { ({ payload } = await jwtVerify(token.id_token, this.jwks, { issuer: this.issuer, audience: this.clientId, algorithms: ['RS256','ES256'], requiredClaims: ['sub','exp','iat','nonce'] })); }
    catch { throw fail('LOGIN_FAILED', '管理员身份校验失败', 401); }
    if (payload.nonce !== found.rows[0].nonce || typeof payload.preferred_username !== 'string') throw fail('LOGIN_FAILED', '管理员身份校验失败', 401);
    const roles = payload.realm_access?.roles || [];
    if (!roles.includes('bosstodo-admin')) throw fail('ADMIN_FORBIDDEN', '此账号没有后台管理权限', 403);
    const user = await this.pool.query("INSERT INTO admin.admin_users(subject,username) VALUES($1,$2) ON CONFLICT(subject) DO UPDATE SET username=excluded.username,updated_at=now() RETURNING status", [payload.sub, payload.preferred_username]);
    if (user.rows[0].status !== 'active') throw fail('ADMIN_DISABLED', '管理员账号已停用', 403);
    const raw = b64(crypto.randomBytes(48)), id = crypto.createHash('sha256').update(raw).digest('hex'), csrf = b64(crypto.randomBytes(32));
    await this.pool.query('INSERT INTO admin.sessions(id,subject,username,csrf,expires_at) VALUES($1,$2,$3,$4,now()+interval \'8 hours\')', [id,payload.sub,payload.preferred_username,csrf]);
    this.sessionTokens.set(id,{accessToken:token.access_token,refreshToken:token.refresh_token,expiresAt:Date.now()+Number(token.expires_in||300)*1000});
    const cookiePath=new URL(this.publicOrigin).pathname.replace(/\/$/,'')||'/';
    reply.header('Set-Cookie',`${COOKIE}=${encodeURIComponent(raw)}; Path=${cookiePath}; HttpOnly; SameSite=Strict; Max-Age=28800${this.secure?'; Secure':''}`);
    return reply.redirect(`${this.publicOrigin}/`);
  }
  cookie(request) {
    const value = readCookie(request)[COOKIE];
    if (!value || value.length > 128) return null;
    return crypto.createHash('sha256').update(value).digest('hex');
  }
  async session(request, { csrf = false } = {}) {
    const id = this.cookie(request);
    if (!id) return null;
    const result = await this.pool.query('SELECT s.subject,s.username,s.csrf,u.status FROM admin.sessions s JOIN admin.admin_users u USING(subject) WHERE s.id=$1 AND s.expires_at>now() AND s.revoked_at IS NULL', [id]);
    if (!result.rowCount || result.rows[0].status !== 'active') return null;
    if (csrf && request.headers['x-admin-csrf'] !== result.rows[0].csrf) throw fail('CSRF_INVALID', '页面已过期，请刷新后重试', 403);
    return { id: result.rows[0].subject, sessionId: id, username: result.rows[0].username, csrfToken: result.rows[0].csrf };
  }
  async logout(request, reply) {
    const id = this.cookie(request);
    if (id) { await this.pool.query('UPDATE admin.sessions SET revoked_at=now() WHERE id=$1', [id]); this.sessionTokens.delete(id); }
    const cookiePath=new URL(this.publicOrigin).pathname.replace(/\/$/,'')||'/';
    reply.header('Set-Cookie',`${COOKIE}=; Path=${cookiePath}; HttpOnly; SameSite=Strict; Max-Age=0${this.secure?'; Secure':''}`); return { code:'OK',message:'已退出',data: { loggedOut: true } };
  }
  async changeOwnPassword(actor,currentPassword,newPassword) {
    const tokens=this.sessionTokens.get(actor.sessionId);
    if(!tokens||tokens.expiresAt<Date.now())throw fail('ADMIN_REAUTH_REQUIRED','登录已超过安全时限，请重新登录后修改密码',401);
    const internalRealm=this.tokenUrl.replace(/\/protocol\/openid-connect\/token$/, '');
    const passwordUrl=internalRealm===this.tokenUrl?`${this.issuer}/bosstodo-account/password`:`${internalRealm}/bosstodo-account/password`;
    const response=await this.fetch(passwordUrl,{method:'POST',headers:{authorization:`Bearer ${tokens.accessToken}`,'content-type':'application/json'},body:JSON.stringify({currentPassword,newPassword,confirmation:newPassword}),signal:AbortSignal.timeout(15000)});
    if(response.status===401)throw fail('ADMIN_PASSWORD_INVALID','当前密码不正确或登录已过期',401);
    if(!response.ok)throw fail('ADMIN_PASSWORD_CHANGE_FAILED','密码未能修改，请检查当前密码',400);
    return {changed:true};
  }
}
module.exports = { AdminAuth };
