const crypto = require('node:crypto');
const { PREFIX, verifyAgentToken } = require('./agent-token');

function accountId(issuer, subject) {
  return crypto.createHash('sha256').update(JSON.stringify([issuer, subject])).digest('hex');
}

function createVerifier({ issuer, audience, jwksUrl, allowLoopback = false, agentTokenSecret = '', requireEmailVerified = true }) {
  const jwks = new URL(jwksUrl);
  const localHost = ['127.0.0.1', 'localhost', 'host.docker.internal', 'keycloak'].includes(jwks.hostname);
  if (jwks.protocol !== 'https:' && !(allowLoopback && jwks.protocol === 'http:' && localHost)) {
    throw new Error('OIDC JWKS must use HTTPS');
  }
  const setup = import('jose').then(({ createRemoteJWKSet, jwtVerify }) => ({
    jwtVerify, key: createRemoteJWKSet(jwks, { timeoutDuration: 5000, cooldownDuration: 30_000 })
  }));
  return async (authorization) => {
    const match = /^Bearer ([^\s]+)$/i.exec(authorization || '');
    if (!match) throw Object.assign(new Error('请先登录'), { statusCode: 401, code: 'AUTH_REQUIRED' });
    if (match[1].startsWith(PREFIX)) {
      try {
        const token = verifyAgentToken(match[1], agentTokenSecret);
        return {
          tokenType: 'agent', accountId: token.accountId, issuer: 'bosstodo-agent', subject: token.agentId,
          sessionId: `agent:${token.jti}`, clientId: token.clientId, agentId: token.agentId,
          tokenVersion: token.tokenVersion, scopes: token.scopes, issuedAt: token.iat, expiresAt: token.exp,
          email: '', emailVerified: true, username: '', displayName: token.clientId,
          avatarUrl: '', phone: '', phoneVerified: false, timezone: ''
        };
      } catch {
        throw Object.assign(new Error('Agent Token 无效或已过期，请重新生成'), { statusCode: 401, code: 'AUTH_INVALID' });
      }
    }
    try {
      const { jwtVerify, key } = await setup;
      const { payload } = await jwtVerify(match[1], key, {
        issuer, audience, algorithms: ['RS256', 'ES256'],
        requiredClaims: ['sub', 'exp', 'iat', 'sid']
      });
      if ((requireEmailVerified && payload.email_verified !== true) || typeof payload.email !== 'string'
        || typeof payload.sub !== 'string' || typeof payload.sid !== 'string'
        || payload.sub.length > 1024 || payload.sid.length > 256) throw new Error('Invalid identity claims');
      return {
        accountId: accountId(issuer, payload.sub),
        issuer,
        subject: payload.sub,
        sessionId: payload.sid,
        clientId: typeof payload.azp === 'string' ? payload.azp : payload.client_id,
        scopes: typeof payload.scope === 'string' ? payload.scope.split(/\s+/).filter(Boolean) : [],
        issuedAt: payload.iat,
        expiresAt: payload.exp,
        email: payload.email,
        emailVerified: payload.email_verified === true,
        username: typeof payload.preferred_username === 'string' ? payload.preferred_username : '',
        displayName: typeof payload.name === 'string' ? payload.name : '',
        avatarUrl: typeof payload.picture === 'string' ? payload.picture : '',
        phone: typeof payload.phone_number === 'string' ? payload.phone_number : '',
        phoneVerified: payload.phone_number_verified === true,
        timezone: typeof payload.zoneinfo === 'string' ? payload.zoneinfo : ''
      };
    } catch {
      throw Object.assign(new Error('登录已失效或邮箱尚未验证，请重新登录'), { statusCode: 401, code: 'AUTH_INVALID' });
    }
  };
}

module.exports = { accountId, createVerifier };
