'use strict';

const crypto = require('node:crypto');
const { SCOPES } = require('./agent-domain-service');
const { issueAgentToken } = require('./agent-token');

const PAIRING_TTL_MS = 10 * 60 * 1000;
const DEFAULT_SKILLS = Object.freeze({
  url: 'https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.0/BossTodo-Skills-3.0.0.zip',
  sha256: '53d7380168756e0046370df20e1d0823aee029a72eef25bf13ba2d467b1c4cda'
});

function pairingError(code, message, statusCode = 400) {
  return Object.assign(new Error(message), { code, statusCode });
}

function cleanLabel(value, fallback, max = 60) {
  const label = String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  return label || fallback;
}

function safeSkills(value = {}) {
  const url = new URL(value.url || DEFAULT_SKILLS.url);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('BossTodo Skill 下载地址无效');
  return { url: url.href, sha256: /^[a-f0-9]{64}$/.test(value.sha256) ? value.sha256 : '' };
}

function setupInstructions({ mcpUrl, pairingUrl, pairingId, pairingCode, accountId, skills }) {
  return [
    '请帮助我连接 BossTodo AI 秘书，只配置当前助手，保留已有自定义文件和其他连接。',
    '1. 检查当前客户端的 Skill 与远程 MCP 安装方式。',
    `2. 安装完整的 bosstodo Skill。优先使用本机 BossTodo 的 resources/skills/bosstodo；否则下载 ${skills.url}，${skills.sha256 ? `核对 SHA-256：${skills.sha256}，不匹配就停止。` : '下载后检查压缩包路径和文件完整性。'}`,
    '3. 使用下面的地址和一次性配对凭证发起 POST JSON，字段为 accountId、pairingCode、clientName、deviceName。clientName 填当前助手名称，deviceName 填当前设备名称。不要使用浏览器 GET，也不要把凭证写进日志。',
    `配对地址：${pairingUrl}`,
    `pairingId：${pairingId}`,
    `accountId：${accountId}`,
    `pairingCode：${pairingCode}`,
    '4. 兑换成功后，响应中的 token 是持续访问凭证。将它保存到当前客户端支持的受保护密钥配置；如果客户端只支持环境变量，使用仅当前用户可读的配置文件加载。不得在回复、任务或普通日志中回显。',
    `5. 登记 Streamable HTTP MCP "bosstodo"，地址为 ${mcpUrl}，以 Bearer 使用上述持续凭证。`,
    '6. 重新加载当前客户端，确认 bosstodo Skill 已发现，调用 tools/list 和只读 get_context 核对账号、默认空间、当前时间与权限。',
    '7. 只报告实际连接结果和未完成步骤，不创建测试事项。若当前客户端不能自动配置，明确说明需要手动完成的步骤。'
  ].join('\n');
}

class AgentPairingService {
  constructor(sync, { agentTokenSecret, ttlMs = PAIRING_TTL_MS, skills = {} } = {}) {
    this.sync = sync;
    this.agentTokenSecret = agentTokenSecret;
    this.ttlMs = ttlMs;
    this.skills = safeSkills(skills);
    this.mcpUrl = '';
    this.pairingOrigin = '';
  }

  async create(principal, input = {}) {
    const account = await this.sync.account(principal);
    const scopes = [...new Set(input.scopes || [])];
    if (!scopes.length || scopes.some(scope => !SCOPES.includes(scope))) {
      throw pairingError('INVALID_GRANT', '请至少选择一项有效的访问权限');
    }
    const pairingId = crypto.randomUUID();
    const pairingCode = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + this.ttlMs);
    await this.sync.scoped(principal, async db => {
      if (input.agentId) {
        const agent = await db.query(
          "SELECT agent_id FROM agent_authorizations WHERE account_id=$1 AND agent_id=$2 AND status='active'",
          [principal.accountId, input.agentId]);
        if (!agent.rowCount) throw pairingError('AGENT_NOT_FOUND', '要重新配对的助手不存在', 404);
        await db.query(
          "UPDATE agent_pairings SET status='cancelled' WHERE account_id=$1 AND agent_id=$2 AND status='pending'",
          [principal.accountId, input.agentId]);
      }
      await db.query(
        `INSERT INTO agent_pairings(account_id,pairing_id,space_id,agent_id,code_hash,scopes,expires_at)
         VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)`,
        [principal.accountId, pairingId, account.spaceId, input.agentId || null,
          crypto.createHash('sha256').update(pairingCode).digest('hex'), JSON.stringify(scopes), expiresAt]);
    });
    return this.response({ account_id: principal.accountId, pairing_id: pairingId, expires_at: expiresAt,
      scopes, status: 'pending', agent_last_used_at: null }, pairingCode);
  }

  async status(principal, pairingId) {
    return this.sync.scoped(principal, async db => {
      const row = (await db.query(
        `SELECT p.account_id,p.pairing_id,p.status,p.expires_at,p.consumed_at,p.agent_id,p.scopes,a.last_used_at AS agent_last_used_at
         FROM agent_pairings p LEFT JOIN agent_authorizations a ON a.account_id=p.account_id AND a.agent_id=p.agent_id
         WHERE p.account_id=$1 AND p.pairing_id=$2`,
        [principal.accountId, pairingId])).rows[0];
      if (!row) throw pairingError('PAIRING_NOT_FOUND', '配对不存在或不属于当前账号', 404);
      return this.response(row);
    });
  }

  async cancel(principal, pairingId) {
    return this.sync.scoped(principal, async db => {
      const result = await db.query(
        "UPDATE agent_pairings SET status='cancelled' WHERE account_id=$1 AND pairing_id=$2 AND status='pending' RETURNING pairing_id",
        [principal.accountId, pairingId]);
      if (!result.rowCount) throw pairingError('PAIRING_NOT_PENDING', '这次配对已经结束，请重新发起', 409);
      return { cancelled: true };
    });
  }

  async exchange(pairingId, input = {}) {
    if (!/^[a-f0-9-]{36}$/.test(pairingId || '')) throw pairingError('PAIRING_INVALID', '配对凭证无效');
    const accountId = String(input.accountId || '');
    if (!/^[a-f0-9]{64}$/.test(accountId)) throw pairingError('PAIRING_INVALID', '配对账号信息无效，请重新发起');
    return this.sync.scoped({ accountId, sessionId: `pairing:${pairingId}`, clientId: 'agent-pairing' }, async db => {
      const row = (await db.query('SELECT * FROM agent_pairings WHERE account_id=$1 AND pairing_id=$2 FOR UPDATE',
        [accountId, pairingId])).rows[0];
      if (!row || row.account_id !== accountId) throw pairingError('PAIRING_INVALID', '配对不存在，请重新发起');
      if (row.status !== 'pending' || new Date(row.expires_at).getTime() <= Date.now()) {
        throw pairingError('PAIRING_EXPIRED', '配对凭证已使用或已过期，请重新发起', 410);
      }
      const supplied = crypto.createHash('sha256').update(String(input.pairingCode || '')).digest();
      const expected = Buffer.from(row.code_hash, 'hex');
      if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
        throw pairingError('PAIRING_INVALID', '一次性配对凭证不正确', 401);
      }
      const agent = await this.connectAgent(db, row, {
        clientName: cleanLabel(input.clientName, 'AI 助手'),
        deviceName: cleanLabel(input.deviceName, '新设备')
      });
      const consumed = await db.query(
        "UPDATE agent_pairings SET status='consumed',consumed_at=now(),agent_id=$2 WHERE pairing_id=$1 AND status='pending' RETURNING pairing_id",
        [pairingId, agent.agent_id]);
      if (!consumed.rowCount) throw pairingError('PAIRING_EXPIRED', '配对凭证已被使用，请重新发起', 410);
      return {
        token: issueAgentToken({
          accountId, agentId: agent.agent_id, clientId: agent.client_id,
          scopes: row.scopes, tokenVersion: Number(agent.token_version)
        }, this.agentTokenSecret),
        tokenType: 'Bearer',
        agent: { agent_id: agent.agent_id, display_name: agent.display_name, scopes: row.scopes }
      };
    });
  }

  async connectAgent(db, pairing, identity) {
    if (pairing.agent_id) {
      const result = await db.query(
        `UPDATE agent_authorizations SET status='active',revoked_at=NULL,last_used_at=NULL,token_version=token_version+1,updated_at=now()
         WHERE account_id=$1 AND agent_id=$2 AND status='active' RETURNING *`,
        [pairing.account_id, pairing.agent_id]);
      if (!result.rowCount) throw pairingError('AGENT_NOT_FOUND', '要重新配对的助手不存在', 404);
      await db.query('DELETE FROM agent_authorization_scopes WHERE account_id=$1 AND agent_id=$2', [pairing.account_id, pairing.agent_id]);
      for (const scope of pairing.scopes) {
        await db.query('INSERT INTO agent_authorization_scopes(account_id,agent_id,scope) VALUES($1,$2,$3)',
          [pairing.account_id, pairing.agent_id, scope]);
      }
      return result.rows[0];
    }
    const base = identity.deviceName && identity.deviceName !== '新设备'
      ? `${identity.clientName} · ${identity.deviceName}` : identity.clientName;
    const existing = await db.query(
      "SELECT display_name FROM agent_authorizations WHERE account_id=$1 AND status='active'", [pairing.account_id]);
    const names = new Set(existing.rows.map(row => row.display_name.toLocaleLowerCase('zh-CN')));
    let displayName = base;
    for (let count = 2; names.has(displayName.toLocaleLowerCase('zh-CN')); count++) displayName = `${base} ${count}`;
    const agentId = crypto.randomUUID();
    const clientId = `pair-${agentId}`;
    const result = await db.query(
      `INSERT INTO agent_authorizations(account_id,agent_id,client_id,display_name,token_version)
       VALUES($1,$2,$3,$4,1) RETURNING *`,
      [pairing.account_id, agentId, clientId, displayName]);
    for (const scope of pairing.scopes) {
      await db.query('INSERT INTO agent_authorization_scopes(account_id,agent_id,scope) VALUES($1,$2,$3)',
        [pairing.account_id, agentId, scope]);
    }
    return result.rows[0];
  }

  response(row, pairingCode = '') {
    const pairingUrl = `${this.pairingOrigin}/agent-pairings/${encodeURIComponent(row.pairing_id)}/exchange`;
    return {
        accountId: row.account_id,
      pairingId: row.pairing_id,
      status: row.status,
      verified: row.status === 'consumed' && Boolean(row.agent_last_used_at),
      expiresAt: row.expires_at,
      consumedAt: row.consumed_at || null,
      scopes: row.scopes,
      ...(row.agent_id ? { agentId: row.agent_id } : {}),
      ...(pairingCode ? {
        pairingCode,
        setupInstructions: setupInstructions({ mcpUrl: this.mcpUrl, pairingUrl,
          pairingId: row.pairing_id, pairingCode, accountId: row.account_id, skills: this.skills })
      } : {})
    };
  }

  set endpoints({ mcpUrl, pairingOrigin }) {
    this.mcpUrl = mcpUrl;
    this.pairingOrigin = pairingOrigin;
  }
}

module.exports = { AgentPairingService, PAIRING_TTL_MS, setupInstructions, DEFAULT_SKILLS };
