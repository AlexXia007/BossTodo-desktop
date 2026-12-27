const crypto = require('node:crypto');

const PREFIX = 'bosstodo_at_';
const VERSION = 1;

function encode(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function sign(input, secret) {
  return crypto.createHmac('sha256', secret).update(input).digest('base64url');
}

function issueAgentToken({ accountId, agentId, clientId, scopes, tokenVersion, expiresInSeconds = 365 * 24 * 60 * 60 }, secret) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32) throw new Error('BossTodo Agent Token 密钥配置无效');
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: 'HS256', typ: 'BossTodoAgentToken', v: VERSION });
  const payload = encode({
    typ: 'bosstodo-agent',
    accountId,
    agentId,
    clientId,
    scopes,
    tokenVersion,
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + expiresInSeconds
  });
  const input = `${header}.${payload}`;
  return `${PREFIX}${input}.${sign(input, secret)}`;
}

function verifyAgentToken(token, secret) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32) throw new Error('BossTodo Agent Token 密钥配置无效');
  if (typeof token !== 'string' || !token.startsWith(PREFIX)) throw new Error('Agent Token 格式无效');
  const parts = token.slice(PREFIX.length).split('.');
  if (parts.length !== 3) throw new Error('Agent Token 格式无效');
  const [headerPart, payloadPart, signature] = parts;
  const expected = sign(`${headerPart}.${payloadPart}`, secret);
  const actualBytes = Buffer.from(signature);
  const expectedBytes = Buffer.from(expected);
  if (actualBytes.length !== expectedBytes.length || !crypto.timingSafeEqual(actualBytes, expectedBytes)) {
    throw new Error('Agent Token 签名无效');
  }
  const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
  const now = Math.floor(Date.now() / 1000);
  if (header?.typ !== 'BossTodoAgentToken' || header?.alg !== 'HS256' || header?.v !== VERSION
    || payload?.typ !== 'bosstodo-agent' || typeof payload.accountId !== 'string'
    || typeof payload.agentId !== 'string' || typeof payload.clientId !== 'string'
    || !Array.isArray(payload.scopes) || !Number.isSafeInteger(payload.tokenVersion)
    || typeof payload.jti !== 'string' || !Number.isSafeInteger(payload.exp) || payload.exp <= now) {
    throw new Error('Agent Token 内容无效或已过期');
  }
  return payload;
}

module.exports = { PREFIX, issueAgentToken, verifyAgentToken };
