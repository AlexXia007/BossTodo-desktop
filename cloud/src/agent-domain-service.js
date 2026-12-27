const crypto = require('node:crypto');
const timeContext = require('./time-context');
function affectedAuditData(data) {
  if (!data.records) return {};
  return {
    affectedEntities: data.records.map(record=>({table:record.table,key:record.key})),
    affectedTaskIds: [...new Set(data.records.flatMap(record=>record.table==='tasks' && record.value
      ? [record.value.id] : record.value?.task_id ? [record.value.task_id] : []))]
  };
}
const { entityKey, validateGraph, validateRow, PROTOCOL_VERSION } = require('@bosstodo/sync-contract');
const { checkpoint } = require('./sync-history');
const { DOMAIN_METHODS, WRITE_TOOLS, CONFIRMATION_REQUIRED_TOOLS } = require('./mcp/constants');
const { automaticMemory, appendAutomaticMemory } = require('./automatic-memory');
const { planSchema, patchSchema, parse, fail, hash, row, fields, recordId, assertTask, assertReminderContact, makeReminder, normalizeTimeReminders, makePlan } = require('./agent-plan');
const { changeReminder } = require('./reminders/action');
const { CloudReminderStore } = require('./reminders/store');
const { issueAgentToken } = require('./agent-token');
const { assertDirectInstruction } = require('./direct-instruction');
const { PERSONALIZATION_POLICY, personalizationPrompt, withPersonalization } = require('./secretary-personalization');

const PERSONALIZATION_KEY = 'secretary.personalization';
const PERSONALIZATION_LIMITS = Object.freeze({
  preferredName: 24,
  personalInfo: 1200,
  schedulingHabits: 1600,
  assistantSettings: 1600
});

function personalizationFields(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('INVALID_PERSONALIZATION', '个性化内容必须为有效字段');
  const source = value.fields && typeof value.fields === 'object' ? value.fields : value;
  for (const key of Object.keys(PERSONALIZATION_LIMITS)) {
    if (source[key] !== undefined && typeof source[key] !== 'string') throw fail('INVALID_PERSONALIZATION', '个性化字段必须是文本');
  }
  const fields = {
    preferredName: String(source.preferredName ?? '').trim(),
    personalInfo: String(source.personalInfo ?? source.personal_info ?? '').trim(),
    schedulingHabits: String(source.schedulingHabits ?? source.scheduling_habits ?? '').trim(),
    assistantSettings: String(source.assistantSettings ?? source.assistant_settings ?? '').trim()
  };
  if (/[\r\n\t\x00-\x1f\x7f]/.test(fields.preferredName)) throw fail('INVALID_PERSONALIZATION', '秘书称呼只能填写一行');
  for (const [key, limit] of Object.entries(PERSONALIZATION_LIMITS)) {
    if (fields[key].length > limit) throw fail('PERSONALIZATION_TOO_LONG', `${{preferredName:'秘书称呼',personalInfo:'个人基本信息',schedulingHabits:'安排习惯',assistantSettings:'助手设置'}[key]}超过 ${limit} 字，请先压缩后再保存`);
  }
  return fields;
}

function normalizedPersonalization(value = {}, version = 0, updatedAt = null) {
  const fields = personalizationFields(value);
  return { schemaVersion: 1, version: Number(version) || 0, fields,
    prompt: personalizationPrompt(fields), policy: PERSONALIZATION_POLICY, updatedAt: updatedAt || null };
}

async function readPersonalization(db, accountId, spaceId) {
  const result = await db.query(`SELECT memory_id,content,updated_at
    FROM secretary_memories WHERE account_id=$1 AND space_id=$2 AND memory_key=$3`,
  [accountId, spaceId, PERSONALIZATION_KEY]);
  if (!result.rows[0]) return normalizedPersonalization();
  const row = result.rows[0];
  return { ...normalizedPersonalization(row.content || {}, row.content?.version, row.updated_at), memoryId: row.memory_id };
}

async function writePersonalization(db, accountId, spaceId, value, expectedVersion = null, source = 'owner') {
  const current = await readPersonalization(db, accountId, spaceId);
  if (expectedVersion !== null && expectedVersion !== undefined
    && Number(expectedVersion) !== current.version) throw fail('PERSONALIZATION_CONFLICT', '秘书个性化资料已在其他设备更新，请先重新读取');
  const next = normalizedPersonalization(value, current.version + 1);
  const memoryId = crypto.randomUUID();
  const result = await db.query(`INSERT INTO secretary_memories(account_id,space_id,memory_id,memory_key,content,source)
    VALUES($1,$2,$3,$4,$5::jsonb,$6)
    ON CONFLICT(account_id,space_id,memory_key) DO UPDATE SET
      content=EXCLUDED.content, source=EXCLUDED.source, updated_at=now()
    RETURNING memory_id,content,updated_at`,
  [accountId, spaceId, memoryId, PERSONALIZATION_KEY, JSON.stringify({ schemaVersion: 1, version: next.version, fields: next.fields }), source]);
  const saved = result.rows[0];
  if (hash(saved.content.fields) !== hash(next.fields)) throw fail('READBACK_MISMATCH', '个性化资料回读不一致，尚未确认保存成功');
  return { ...normalizedPersonalization(saved.content, saved.content?.version, saved.updated_at), memoryId: saved.memory_id };
}

const SCOPES = Object.freeze(['tasks:read', 'tasks:write', 'contacts:read', 'contacts:write',
  'reminders:read', 'reminders:write', 'memory:read', 'memory:write', 'audit:read']);
const required = {
  get_context: ['tasks:read'], search_tasks: ['tasks:read'], search_contacts: ['contacts:read'],
  preview_task_plan: [], commit_task_plan: ['tasks:write'], update_task: ['tasks:write'],
  complete_task: ['tasks:write'], review_task: ['tasks:write'], abandon_task: ['tasks:write'],
  delete_task: ['tasks:write'], reorder_task_chain: ['tasks:write'],
  create_reminder: ['reminders:write'], resolve_reminder: ['reminders:write'],
  get_memory: ['memory:read'], save_memory: ['memory:write'], save_automatic_memory: ['memory:read', 'memory:write'],
  get_sync_status: ['tasks:read'], get_audit_records: ['audit:read']
};
const recordsOf = rows => rows.map(r => ({ table: r.table_name, key: r.entity_key, value: r.value,
  version: Number(r.version), fieldVersions: r.field_versions }));

function taskRecords(records) {
  return records.filter(record => record.table === 'tasks' && record.value).map(record => record.value);
}

function subtreeTaskIds(records, rootId) {
  const tasks = taskRecords(records);
  const ids = [rootId];
  for (let index = 0; index < ids.length; index += 1) {
    for (const task of tasks) {
      if (task.parent_task_id === ids[index] && !ids.includes(task.id)) ids.push(task.id);
    }
  }
  return ids;
}

function dependencyComponent(records, startId) {
  const tasks = new Set(taskRecords(records).filter(task => !task.is_deleted).map(task => task.id));
  if (!tasks.has(startId)) return new Set();
  const neighbours = new Map([...tasks].map(id => [id, new Set()]));
  for (const record of records.filter(item => item.table === 'task_dependencies' && item.value)) {
    const { task_id: taskId, depends_on_task_id: dependencyId } = record.value;
    if (!tasks.has(taskId) || !tasks.has(dependencyId)) continue;
    neighbours.get(taskId).add(dependencyId);
    neighbours.get(dependencyId).add(taskId);
  }
  const component = new Set([startId]);
  const queue = [startId];
  while (queue.length) {
    const current = queue.shift();
    for (const neighbour of neighbours.get(current) || []) {
      if (!component.has(neighbour)) {
        component.add(neighbour);
        queue.push(neighbour);
      }
    }
  }
  return component;
}

function linearDependencyChain(records, startId) {
  const tasks = new Map(taskRecords(records).filter(task => !task.is_deleted).map(task => [task.id, task]));
  const component = dependencyComponent(records, startId);
  if (component.size < 2) return new Set();
  const first = tasks.get(startId);
  if (!first || ![...component].every(id => {
    const task = tasks.get(id);
    return task && task.parent_task_id === first.parent_task_id && task.list_id === first.list_id;
  })) return new Set();
  const predecessors = new Map([...component].map(id => [id, []]));
  const successors = new Map([...component].map(id => [id, []]));
  for (const record of records.filter(item => item.table === 'task_dependencies' && item.value)) {
    const { task_id: taskId, depends_on_task_id: dependencyId } = record.value;
    if (component.has(taskId) && component.has(dependencyId)) {
      predecessors.get(taskId).push(dependencyId);
      successors.get(dependencyId).push(taskId);
    }
  }
  if ([...component].some(id => predecessors.get(id).length > 1 || successors.get(id).length > 1)) return new Set();
  if ([...component].filter(id => predecessors.get(id).length === 0).length !== 1
    || [...component].filter(id => successors.get(id).length === 0).length !== 1) return new Set();
  return component;
}

function schedulePreview(records, changes) {
  const projection = new Map(records.map(record => [recordId(record),record]));
  for (const change of changes) projection.set(recordId(change),{ table:change.table,value:change.after });
  const affected = new Set(changes.flatMap(change => change.table === 'tasks' ? [change.after?.id]
    : change.table === 'task_reminders' ? [change.after?.task_id] : []).filter(Boolean));
  const reminders = changes.filter(change => change.table === 'task_reminders' && change.after).map(change => change.after);
  return [...projection.values()].filter(record => record.table==='tasks' && record.value && affected.has(record.value.id)).map(({value:task}) => ({
    title: task.title, status: task.status, scheduleMode: task.schedule_mode,
    dueAt: task.due_at, startAt: task.start_at, endAt: task.end_at,
    reminders: reminders.filter(reminder => reminder.task_id === task.id).map(reminder => ({
      remindAt: reminder.remind_at, kind: reminder.kind, status: reminder.status,
      message: reminder.message, reason: reminder.reason, nextAction: reminder.next_action
    }))
  }));
}

class AgentDomainService {
  constructor(sync, { ownerClientId, ownerClientIds = [], ownerOrigin, confirmationTtlMs = 30 * 60000, agentTokenSecret = '', clock = () => new Date() } = {}) {
    this.sync = sync;
    this.ownerClientId = ownerClientId;
    this.ownerClientIds = new Set([ownerClientId, ...ownerClientIds].filter(Boolean));
    this.ownerOrigin = ownerOrigin;
    this.confirmationTtlMs = confirmationTtlMs;
    this.agentTokenSecret = agentTokenSecret || crypto.randomBytes(32).toString('base64url');
    this.clock = clock;
    for (const [tool, method] of Object.entries(DOMAIN_METHODS)) this[method] = (input, context) => this.invoke(tool, input, context);
  }

  assertOwner(principal) {
    if (!this.ownerClientIds.size || !this.ownerClientIds.has(principal.clientId)) throw Object.assign(fail('OWNER_REQUIRED', '请由老板在账号设置中确认，Agent 不能自行授权'),{statusCode:403});
  }

  // First-party clients such as the iOS app use the same mutation rules as MCP,
  // but do not need an Agent grant or a conversational confirmation draft.
  async ownerMutation(principal, { spaceId, deviceId, tool, input = {} }) {
    this.assertOwner(principal);
    if (!deviceId || !WRITE_TOOLS.has(tool) || ['save_memory', 'save_automatic_memory', 'commit_task_plan'].includes(tool)) {
      throw fail('INVALID_OWNER_ACTION', '移动端动作不受支持，请回到秘书确认流程');
    }
    return this.sync.scoped(principal, async db => {
      const space = await this.sync.space(db, principal, spaceId, true);
      await this.sync.assertDevice(db, principal, spaceId, deviceId);
      const records = recordsOf((await db.query('SELECT * FROM sync_entities WHERE account_id=$1 AND space_id=$2', [principal.accountId, spaceId])).rows);
      const now = this.clock(principal).toISOString();
      const changes = this.mutation(tool, { ...input, taskId: input.taskId || undefined }, records, now);
      const result = await this.sync.pushInTransaction(db, principal, spaceId, deviceId,
        { protocolVersion: PROTOCOL_VERSION, operationId: `mobile_${crypto.randomUUID()}`, changes },
        await checkpoint(db, principal.accountId, spaceId, Number(space.revision)), Number(space.restore_generation));
      if (!result.ok) throw fail(result.code || 'SYNC_CONFLICT', '移动端修改存在同步差异，请先处理差异', result.conflicts);
      const readback = recordsOf((await db.query('SELECT * FROM sync_entities WHERE account_id=$1 AND space_id=$2 AND version=$3', [principal.accountId, spaceId, result.revision])).rows);
      await this.audit(db, { principal, spaceId, deviceId, taskId: input.taskId || '', agentId: null, auditId: crypto.randomUUID() }, tool, 'succeeded', {
        source: 'first_party_mobile', affectedTaskIds: changes.filter(change => change.table === 'tasks').map(change => change.after?.id || change.before?.id).filter(Boolean)
      }, 'owner');
      return { verified: true, revision: result.revision, records: readback, checkpoint: result.checkpoint, source: 'first_party_mobile' };
    });
  }

  async getPersonalization(principal) {
    this.assertOwner(principal);
    const account = await this.sync.account(principal);
    return this.sync.scoped(principal, db => readPersonalization(db, principal.accountId, account.spaceId));
  }

  async updatePersonalization(principal, input = {}) {
    this.assertOwner(principal);
    const account = await this.sync.account(principal);
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) throw fail('PERSONALIZATION_VERSION_REQUIRED', '请先读取当前个性化版本，再保存修改');
    return this.sync.scoped(principal, async db => {
      await this.sync.space(db, principal, account.spaceId, true);
      const saved = await writePersonalization(db, principal.accountId, account.spaceId, input.fields || input.personalization || input, input.expectedVersion);
      await this.audit(db, { principal, spaceId: account.spaceId, auditId: crypto.randomUUID() }, 'update_personalization', 'succeeded', { version: saved.version }, 'owner');
      return saved;
    });
  }

  async grant(principal, input) {
    this.assertOwner(principal);
    if (!/^[a-zA-Z0-9_.-]{3,100}$/.test(input.clientId || '') || input.clientId === this.ownerClientId
      || !Array.isArray(input.scopes) || !input.scopes.length || input.scopes.some(s => !SCOPES.includes(s))) throw fail('INVALID_GRANT', '请选择有效的 Agent 和授权范围');
    const account = await this.sync.account(principal);
    return this.sync.scoped(principal, async db => {
      const displayName = String(input.name || input.clientId).trim().slice(0, 100);
      const duplicate = await db.query(`SELECT 1 FROM agent_authorizations
        WHERE account_id=$1 AND status='active' AND lower(display_name)=lower($2)
          AND client_id<>$3 LIMIT 1`, [principal.accountId, displayName, input.clientId]);
      if (duplicate.rowCount) throw Object.assign(fail('AGENT_NAME_EXISTS', '这个 Agent 名称已经存在，请换一个名称'), { statusCode: 409 });
      const agentId = crypto.randomUUID();
      const result = await db.query(`INSERT INTO agent_authorizations (account_id,agent_id,client_id,display_name,token_version)
        VALUES ($1,$2,$3,$4,1) ON CONFLICT (account_id,client_id) DO UPDATE
        SET status='active', revoked_at=NULL, updated_at=now(), display_name=EXCLUDED.display_name,
            token_version=agent_authorizations.token_version + 1
        RETURNING agent_id,token_version`,
      [principal.accountId, agentId, input.clientId, displayName]);
      const id = result.rows[0].agent_id;
      const tokenVersion = Number(result.rows[0].token_version);
      await db.query('DELETE FROM agent_authorization_scopes WHERE account_id=$1 AND agent_id=$2', [principal.accountId,id]);
      for (const scope of new Set(input.scopes)) await db.query('INSERT INTO agent_authorization_scopes(account_id,agent_id,scope) VALUES($1,$2,$3)', [principal.accountId,id,scope]);
      await this.audit(db, { principal, spaceId: account.spaceId, agentId: id, auditId: crypto.randomUUID() }, 'grant_agent', 'succeeded', { scopes: input.scopes }, 'owner');
      return {
        agentId: id, spaceId: account.spaceId, scopes: input.scopes,
        tokenType: 'Bearer',
        token: issueAgentToken({ accountId: principal.accountId, agentId: id, clientId: input.clientId,
          scopes: [...new Set(input.scopes)], tokenVersion }, this.agentTokenSecret)
      };
    });
  }

  async revoke(principal, agentId) {
    this.assertOwner(principal);
    return this.sync.scoped(principal, async db => {
      const result = await db.query("UPDATE agent_authorizations SET status='revoked',revoked_at=now(),updated_at=now() WHERE account_id=$1 AND agent_id=$2 RETURNING agent_id", [principal.accountId,agentId]);
      if (!result.rowCount) throw fail('AGENT_NOT_FOUND', '授权不存在');
      await db.query("UPDATE agent_plan_confirmations SET status='expired' WHERE account_id=$1 AND agent_id=$2 AND status='draft'",[principal.accountId,agentId]);
      await db.query("UPDATE agent_pairings SET status='cancelled' WHERE account_id=$1 AND agent_id=$2 AND status='pending'",[principal.accountId,agentId]);
      await this.audit(db, { principal, agentId, auditId: crypto.randomUUID() }, 'revoke_agent', 'succeeded', {}, 'owner');
      return { revoked: true };
    });
  }

  async updateScopes(principal, agentId, scopes) {
    this.assertOwner(principal);
    if (!Array.isArray(scopes) || !scopes.length || scopes.some(scope => !SCOPES.includes(scope))) {
      throw fail('INVALID_GRANT', '请至少选择一项有效的访问权限');
    }
    return this.sync.scoped(principal, async db => {
      const result = await db.query(
        "SELECT agent_id FROM agent_authorizations WHERE account_id=$1 AND agent_id=$2 AND status='active' FOR UPDATE",
        [principal.accountId, agentId]);
      if (!result.rowCount) throw fail('AGENT_NOT_FOUND', 'Agent 连接不存在');
      const unique = [...new Set(scopes)];
      await db.query('DELETE FROM agent_authorization_scopes WHERE account_id=$1 AND agent_id=$2', [principal.accountId, agentId]);
      for (const scope of unique) {
        await db.query('INSERT INTO agent_authorization_scopes(account_id,agent_id,scope) VALUES($1,$2,$3)',
          [principal.accountId, agentId, scope]);
      }
      await this.audit(db, { principal, agentId, auditId: crypto.randomUUID() },
        'update_agent_scopes', 'succeeded', { scopes: unique }, 'owner');
      return { agentId, scopes: unique };
    });
  }

  async rename(principal, agentId, name) {
    this.assertOwner(principal);
    const displayName = String(name || '').trim();
    if (!displayName || displayName.length > 100) throw fail('INVALID_AGENT_NAME', '请填写 Agent 名称（不超过 100 个字）');
    return this.sync.scoped(principal, async db => {
      const duplicate = await db.query(`SELECT 1 FROM agent_authorizations
        WHERE account_id=$1 AND status='active' AND lower(display_name)=lower($2) AND agent_id<>$3 LIMIT 1`,
      [principal.accountId, displayName, agentId]);
      if (duplicate.rowCount) throw Object.assign(fail('AGENT_NAME_EXISTS', '这个 Agent 名称已经存在，请换一个名称'), { statusCode: 409 });
      const result = await db.query(`UPDATE agent_authorizations SET display_name=$3,updated_at=now()
        WHERE account_id=$1 AND agent_id=$2 AND status='active' RETURNING agent_id,display_name`,
      [principal.accountId, agentId, displayName]);
      if (!result.rowCount) throw fail('AGENT_NOT_FOUND', '这个 Agent 连接不存在');
      const account = await this.sync.account(principal);
      await this.audit(db, { principal, spaceId: account.spaceId, agentId, auditId: crypto.randomUUID() },
        'rename_agent', 'succeeded', { displayName }, 'owner');
      return { agentId, displayName };
    });
  }

  async authorize(principal) {
    return this.sync.scoped(principal, db => this.authorization(db, principal));
  }

  async authorization(db, principal) {
    const result = await db.query(
      principal.agentId
        ? 'SELECT * FROM agent_authorizations WHERE account_id=$1 AND agent_id=$2 FOR SHARE'
        : 'SELECT * FROM agent_authorizations WHERE account_id=$1 AND client_id=$2 FOR SHARE',
      [principal.accountId, principal.agentId || principal.clientId]);
    const grant = result.rows[0];
    if (!grant || grant.status !== 'active') throw fail('AGENT_UNAUTHORIZED', '此 Agent 尚未授权或授权已撤销');
    if (principal.agentId && Number(grant.token_version) !== Number(principal.tokenVersion)) {
      throw fail('AGENT_TOKEN_REVOKED', 'Agent Token 已失效，请重新生成');
    }
    const scopes = (await db.query('SELECT scope FROM agent_authorization_scopes WHERE account_id=$1 AND agent_id=$2', [principal.accountId,grant.agent_id])).rows.map(r => r.scope);
    if (!grant.last_used_at || Date.now() - new Date(grant.last_used_at).getTime() >= 60000) {
      await db.query('UPDATE agent_authorizations SET last_used_at=now() WHERE account_id=$1 AND agent_id=$2',
        [principal.accountId, grant.agent_id]);
    }
    return { ...grant, scopes };
  }

  async confirm(principal, confirmationId, payloadHash) {
    this.assertOwner(principal);
    return this.sync.scoped(principal, async db => {
      const draft = (await db.query('SELECT * FROM agent_plan_confirmations WHERE account_id=$1 AND confirmation_id=$2 FOR UPDATE', [principal.accountId,confirmationId])).rows[0];
      if (!draft || draft.payload_hash !== payloadHash) throw fail('CONFIRMATION_CHANGED', '预览已变化，请重新核对');
      const space = await this.sync.space(db, principal, draft.space_id, true);
      this.assertDraft(draft, space);
      await db.query('UPDATE agent_plan_confirmations SET confirmed_at=now() WHERE account_id=$1 AND confirmation_id=$2', [principal.accountId,confirmationId]);
      await this.audit(db, { principal, spaceId: draft.space_id, agentId: draft.agent_id, auditId: crypto.randomUUID() }, 'confirm_plan', 'succeeded', { confirmationId, payloadHash }, 'owner');
      return { confirmationId, expectedVersion: Number(draft.expected_version), confirmed: true };
    });
  }

  assertDraft(draft, space) {
    if (draft.status !== 'draft' || Date.now() - new Date(draft.created_at).getTime() > this.confirmationTtlMs)
      throw fail('CONFIRMATION_EXPIRED', '预览已过期或已使用，请重新预览');
    if (Number(draft.expected_version) !== Number(space.revision)) throw fail('VERSION_CONFLICT', '事项资料已经变化，请重新预览并确认');
  }

  async audit(db, ctx, action, outcome, details = {}, actor = 'agent') {
    await db.query(`INSERT INTO audit_records(audit_id,account_id,space_id,agent_id,actor_type,action,entity_id,request_id,outcome,details)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`, [ctx.auditId,ctx.principal.accountId,ctx.spaceId || null,
      ctx.agentId || null,actor,action,ctx.taskId || '',String(ctx.requestId || ''),outcome,JSON.stringify({...details,deviceId:ctx.deviceId || null,clientId:ctx.principal.clientId || null})]);
  }

  async writeDevice(db, ctx, grant) {
    const deviceId = `agent_${hash([ctx.agentId,ctx.principal.sessionId]).slice(0,40)}`;
    ctx.deviceId = deviceId;
    const device = (await db.query(`INSERT INTO devices(account_id,space_id,id,session_id,name) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(account_id,id) DO UPDATE SET last_seen_at=now() RETURNING revoked_at`,
    [ctx.principal.accountId,ctx.spaceId,deviceId,ctx.principal.sessionId,grant.display_name || 'Agent'])).rows[0];
    if (device.revoked_at) throw fail('DEVICE_UNAUTHORIZED', '此 Agent 会话设备已经撤销，请重新授权');
    return deviceId;
  }

  async invoke(tool, input, context) {
    const principal = context.principal;
    const ctx = { ...context, taskId: input.taskId };
    let requestPersonalization = null;
    try {
      return await this.sync.scoped(principal, async db => {
        const grant = await this.authorization(db, principal);
        ctx.agentId = grant.agent_id;
        const space = (await db.query('SELECT * FROM spaces WHERE account_id=$1 FOR UPDATE', [principal.accountId])).rows[0];
        if (!space || (input.spaceId && input.spaceId !== space.id)) throw fail('SPACE_SCOPE_DENIED', '不能访问其他账号或空间');
        ctx.spaceId = space.id;
        const demand = scopes => {
          if (scopes.some(s => !grant.scopes.includes(s) || !principal.scopes?.includes(s))) throw fail('SCOPE_DENIED', 'Agent 没有此操作的授权范围');
        };
        demand(required[tool]);
        // Re-read within the existing account transaction for every call. Do not
        // cache per MCP session: settings may change on another device/Agent.
        const readRequestPersonalization = async () => grant.scopes.includes('memory:read') && principal.scopes?.includes('memory:read')
          ? { ...(await readPersonalization(db, principal.accountId, space.id)), limits: PERSONALIZATION_LIMITS, key: PERSONALIZATION_KEY }
          : null;
        requestPersonalization = await readRequestPersonalization();
        const meta = context.requestMeta || {};
        const requestInput = { ...input };
        for (const key of ['spaceId','confirmationId','idempotencyKey','expectedVersion','confirmationMode']) delete requestInput[key];
        const requestHash = hash({ tool, input: requestInput, confirmationId: meta.confirmationId, expectedVersion: meta.expectedVersion,
          ...(input.confirmationMode === 'direct_instruction' ? { confirmationMode: 'direct_instruction' } : {}) });
        if (WRITE_TOOLS.has(tool)) {
          if (!meta.idempotencyKey || (CONFIRMATION_REQUIRED_TOOLS.has(tool) && !meta.confirmationId)
            || !Number.isSafeInteger(meta.expectedVersion) || meta.expectedVersion < 0) throw fail('WRITE_CONTEXT_REQUIRED', '写入需要幂等编号、有效预期版本；普通写入还需要确认编号');
          await this.writeDevice(db, ctx, grant);
          const previous = (await db.query('SELECT * FROM agent_idempotency_keys WHERE account_id=$1 AND agent_id=$2 AND idempotency_key=$3', [principal.accountId,ctx.agentId,meta.idempotencyKey])).rows[0];
          if (previous) {
            if (previous.request_hash !== requestHash) throw fail('IDEMPOTENCY_REUSED', '同一个幂等编号不能用于不同内容');
            await this.audit(db,ctx,tool,'succeeded',{ ...affectedAuditData(previous.response),replayed: true, originalAuditId: previous.response.auditId,
              confirmationSource: previous.response.confirmationSource, instructionHash: previous.response.instructionHash });
            return withPersonalization({ ...previous.response, replayed: true }, requestPersonalization);
          }
        }
        const records = recordsOf((await db.query('SELECT * FROM sync_entities WHERE account_id=$1 AND space_id=$2', [principal.accountId,space.id])).rows);
        const now = this.clock(principal).toISOString();
        const values = table => records.filter(r => r.table === table && r.value).map(r => ({ ...r.value, version: r.version }));
        let data;
        if (tool === 'get_context') data = { accountId: principal.accountId, spaceId: space.id, agentId: ctx.agentId, scopes: grant.scopes.filter(s=>principal.scopes?.includes(s)),
          revision: Number(space.revision), ...timeContext(now,(await db.query('SELECT timezone FROM account_profiles WHERE account_id=$1',[principal.accountId])).rows[0]?.timezone || 'Asia/Shanghai'),
          planSchema: { tasks: '任务数组，每项包含 key/title/ownerType/scheduleMode/repeatRule/reminders/parentKey/dependsOn', contacts: '联系人数组，每项包含 key/name/relationType；保存需要老板确认',
            actions:'关联已有事项的完成、改期、验收退回、放弃、删除、任务链重排和提醒放入 actions，一次确认并原子提交；交付物已收到但不合格必须使用 review_task accepted:false，不能只更新详情或新建返工任务；仅口头建议不会产生提醒' } };
        else if (tool === 'search_tasks' || tool === 'search_contacts') {
          const table = tool === 'search_tasks' ? 'tasks' : 'contacts';
          const terms = [...new Set((input.query || '').normalize('NFKC').toLocaleLowerCase().split(/\s+/u).filter(Boolean))];
          const offset = Number(input.cursor || 0);
          if (!Number.isSafeInteger(offset) || offset < 0) throw fail('INVALID_CURSOR','分页位置无效');
          const matches = values(table).filter(r => !r.is_deleted && (!input.status || r.status === input.status))
            .map(value => {
              const text = JSON.stringify(value).normalize('NFKC').toLocaleLowerCase();
              return { value, score: terms.filter(term => text.includes(term)).length };
            }).filter(match => !terms.length || match.score > 0)
            .sort((a,b) => b.score-a.score || a.value.id.localeCompare(b.value.id));
          const all = matches.map(match => match.value);
          const items=all.slice(offset,offset + (input.limit || 50));
          data = { items:table==='tasks'?items.map(task=>({...task,
            dependencies:values('task_dependencies').filter(r=>r.task_id===task.id).map(r=>r.depends_on_task_id),
            childIds:values('tasks').filter(r=>r.parent_task_id===task.id && !r.is_deleted).map(r=>r.id),
            participants:values('task_participants').filter(r=>r.task_id===task.id),
            ...(grant.scopes.includes('reminders:read') && principal.scopes?.includes('reminders:read')
              ?{reminders:values('task_reminders').filter(r=>r.task_id===task.id)}:{}),
            events:values('task_events').filter(r=>r.task_id===task.id).sort((a,b)=>a.created_at.localeCompare(b.created_at)).slice(-20)
          })):items, nextCursor: offset + (input.limit || 50) < all.length ? String(offset + (input.limit || 50)) : null };
        } else if (tool === 'get_sync_status') data = { revision: Number(space.revision), restoreGeneration: Number(space.restore_generation),
          checkpoint: await checkpoint(db,principal.accountId,space.id,Number(space.revision)) };
        else if (tool === 'get_audit_records') {
          let cursor=null;
          if (input.cursor) {
            try { cursor=JSON.parse(Buffer.from(input.cursor,'base64url').toString('utf8')); } catch { throw fail('INVALID_CURSOR','分页位置无效'); }
            if (!Array.isArray(cursor) || cursor.length!==2 || typeof cursor[0]!=='string' || !Number.isFinite(Date.parse(cursor[0])) || typeof cursor[1]!=='string' || cursor[1].length>128) throw fail('INVALID_CURSOR','分页位置无效');
          }
          if (input.from && input.to && Date.parse(input.from)>Date.parse(input.to)) throw fail('INVALID_RANGE','开始时间不能晚于结束时间');
          const limit=input.limit || 50;
          const rows=(await db.query(`SELECT audit_id,agent_id,action,entity_id,outcome,details,created_at,created_at::text AS cursor_time FROM audit_records
            WHERE account_id=$1 AND space_id=$2 AND ($3='' OR entity_id=$3 OR details->'affectedTaskIds' ? $3)
              AND ($4::timestamptz IS NULL OR created_at >= $4) AND ($5::timestamptz IS NULL OR created_at <= $5)
              AND ($6::timestamptz IS NULL OR (created_at,audit_id)<($6,$7))
            ORDER BY created_at DESC,audit_id DESC LIMIT $8`,
          [principal.accountId,space.id,input.taskId || '',input.from || null,input.to || null,cursor?.[0] || null,cursor?.[1] || null,limit+1])).rows;
          const last=rows[Math.min(limit,rows.length)-1];
          data={items:rows.slice(0,limit).map(({cursor_time,...r})=>r),nextCursor:rows.length>limit?Buffer.from(JSON.stringify([last.cursor_time,last.audit_id])).toString('base64url'):null};
        }
        else if (tool === 'get_memory') {
          const rows = (await db.query(`SELECT memory_id,memory_key,content,updated_at FROM secretary_memories
            WHERE account_id=$1 AND space_id=$2 AND ($3='' OR memory_key=$3) AND ($4='' OR content::text ILIKE '%' || $4 || '%') ORDER BY memory_key LIMIT $5`,
          [principal.accountId,space.id,input.key || '',input.query || '',input.limit || 50])).rows;
          if (!rows.some(row => row.memory_key === PERSONALIZATION_KEY) && input.key === PERSONALIZATION_KEY && !input.query) {
            const personalization = await readPersonalization(db, principal.accountId, space.id);
            rows.unshift({ memory_id: personalization.memoryId || PERSONALIZATION_KEY, memory_key: PERSONALIZATION_KEY,
              content: { schemaVersion: 1, version: personalization.version, fields: personalization.fields, prompt: personalization.prompt },
              updated_at: personalization.updatedAt });
          }
          data = { items: rows.slice(0, input.limit || 50) };
        }
        else if (tool === 'preview_task_plan') {
          let replaced;
          if(input.replacesConfirmationId) {
            replaced=(await db.query(`SELECT * FROM agent_plan_confirmations WHERE account_id=$1 AND space_id=$2
              AND agent_id=$3 AND confirmation_id=$4 FOR UPDATE`,
            [principal.accountId,space.id,ctx.agentId,input.replacesConfirmationId])).rows[0];
            if(!replaced)throw fail('CONFIRMATION_NOT_FOUND','要替换的草稿不属于当前账号或 Agent');
            if(replaced.status!=='draft')throw fail('CONFIRMATION_EXPIRED','原草稿已经使用或失效，请核对当前安排');
          }
          const normalized = this.normalizePreview(input.plan);
          if (normalized.tool === 'save_memory' && normalized.input.key === PERSONALIZATION_KEY) personalizationFields(normalized.input.value);
          demand(required[normalized.tool]);
          let previewChanges=[];
          if (normalized.tool === 'commit_task_plan') {
            previewChanges=await this.planChanges(normalized.input.plan,records,now,demand,db,principal,space.id);
          } else if (normalized.tool !== 'save_memory') {
            if (normalized.tool === 'resolve_reminder' && normalized.input.action === 'acknowledge') {
              await CloudReminderStore.assertAgentAcknowledgement(db,principal,space.id,normalized.input.reminderId);
            }
            previewChanges=this.mutation(normalized.tool,normalized.input,records,now);
          }
          const confirmationId = crypto.randomUUID(), payloadHash = hash(normalized);
          const memoryContext = normalized.tool==='save_memory'
            ? hash(normalized.input.key === PERSONALIZATION_KEY
              ? await readPersonalization(db, principal.accountId, space.id)
              : (await db.query('SELECT content FROM secretary_memories WHERE account_id=$1 AND space_id=$2 AND memory_key=$3',[principal.accountId,space.id,normalized.input.key])).rows[0]?.content ?? null)
            : '';
          await db.query(`INSERT INTO agent_plan_confirmations(account_id,space_id,agent_id,confirmation_id,payload_hash,plan,expected_version,context_hash)
            VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8)`, [principal.accountId,space.id,ctx.agentId,confirmationId,payloadHash,JSON.stringify(normalized),space.revision,memoryContext]);
          if(replaced)await db.query("UPDATE agent_plan_confirmations SET status='expired' WHERE account_id=$1 AND confirmation_id=$2",
            [principal.accountId,replaced.confirmation_id]);
          data = { confirmationId,payloadHash,expectedVersion:Number(space.revision),plan:normalized,
            schedulePreview:schedulePreview(records,previewChanges),confirmed:false,written:false,
            ...(replaced?{replacesConfirmationId:replaced.confirmation_id}:{}),
            ...(this.ownerOrigin ? {fallbackApprovalUrl:`${this.ownerOrigin}/account/agents?confirmation=${confirmationId}`} : {}) };
        } else if (tool === 'save_automatic_memory') {
          const candidate = automaticMemory(input);
          const current = await readPersonalization(db, principal.accountId, space.id);
          if (meta.expectedVersion !== current.version) throw fail('PERSONALIZATION_CONFLICT', '秘书个性化资料已更新，请重新读取后核对');
          const appended = appendAutomaticMemory(current.fields, candidate);
          const saved = appended.deduplicated ? current
            : await writePersonalization(db, principal.accountId, space.id, appended.fields, current.version, 'agent');
          const readback = await readPersonalization(db, principal.accountId, space.id);
          if (readback.version !== saved.version || hash(readback.fields) !== hash(appended.fields)) {
            throw fail('READBACK_MISMATCH', '自动记忆回读不一致，尚未确认保存成功');
          }
          data = { verified: true, automatic: true, deduplicated: appended.deduplicated,
            memoryType: input.memoryType, field: candidate.field, version: readback.version,
            confirmationSource: 'automatic_preference', personalization: readback,
            memory: { memory_id: readback.memoryId, memory_key: PERSONALIZATION_KEY,
              content: { schemaVersion: 1, version: readback.version, fields: readback.fields, prompt: readback.prompt } } };
        } else {
          const draft = (await db.query('SELECT * FROM agent_plan_confirmations WHERE account_id=$1 AND space_id=$2 AND confirmation_id=$3 FOR UPDATE', [principal.accountId,space.id,meta.confirmationId])).rows[0];
          const conversationalConfirmation = input.confirmationMode === 'conversation';
          const directInstruction = tool === 'commit_task_plan' && input.confirmationMode === 'direct_instruction';
          if (!draft || draft.agent_id !== ctx.agentId || (!draft.confirmed_at && !conversationalConfirmation && !directInstruction)) {
            throw fail('CONFIRMATION_REQUIRED','请先在当前对话中得到老板对这份安排的明确确认，或由老板主动在账号确认页确认');
          }
          this.assertDraft(draft,space);
          if (draft.plan.tool !== tool) throw fail('CONFIRMATION_CHANGED','操作类型与已确认草稿不同，请重新预览');
          const normalized = tool === 'commit_task_plan' ? this.normalizePreview(input.plan ?? draft.plan.input.plan) : { tool,input:requestInput };
          if (draft.payload_hash !== hash(normalized)) throw fail('CONFIRMATION_CHANGED','负责人、联系人、时间或内容已变化，请重新预览');
          if (Number(space.revision) !== meta.expectedVersion) throw fail('VERSION_CONFLICT','预期版本与当前版本不一致');
          if (directInstruction) {
            const timezone = (await db.query('SELECT timezone FROM account_profiles WHERE account_id=$1', [principal.accountId])).rows[0]?.timezone || 'Asia/Shanghai';
            assertDirectInstruction(normalized.input.plan, input.userInstruction, { now, timezone, records });
          } else if (input.userInstruction !== undefined) throw fail('INVALID_INPUT', '原始指令只用于简单事项直接提交');
          if (tool === 'save_memory') {
            if (typeof input.key !== 'string' || !input.key || JSON.stringify(input.value)?.length > 16000) throw fail('INVALID_MEMORY','记忆内容无效或过长');
            if (input.key === PERSONALIZATION_KEY) {
              const current = await readPersonalization(db, principal.accountId, space.id);
              if (draft.context_hash !== hash(current)) throw fail('VERSION_CONFLICT','秘书个性化资料已被修改，请重新核对，不能覆盖新内容');
              const saved = await writePersonalization(db, principal.accountId, space.id, input.value, current.version, 'agent');
              data = { verified: true, memory: { memory_id: saved.memoryId, memory_key: PERSONALIZATION_KEY,
                content: { schemaVersion: 1, version: saved.version, fields: saved.fields, prompt: saved.prompt }, updated_at: saved.updatedAt } };
            } else {
              const currentMemory=(await db.query('SELECT content FROM secretary_memories WHERE account_id=$1 AND space_id=$2 AND memory_key=$3',[principal.accountId,space.id,input.key])).rows[0]?.content ?? null;
              if(draft.context_hash!==hash(currentMemory))throw fail('VERSION_CONFLICT','这条记忆已被修改，请重新核对，不能覆盖新内容');
              await db.query(`INSERT INTO secretary_memories(account_id,space_id,memory_id,memory_key,content)
                VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(account_id,space_id,memory_key) DO UPDATE SET content=EXCLUDED.content,updated_at=now() RETURNING memory_id,memory_key,content`,
              [principal.accountId,space.id,crypto.randomUUID(),input.key,JSON.stringify(input.value)]);
              const memory = (await db.query('SELECT memory_id,memory_key,content FROM secretary_memories WHERE account_id=$1 AND space_id=$2 AND memory_key=$3',
                [principal.accountId,space.id,input.key])).rows[0];
              if (hash(memory?.content) !== hash(input.value)) throw fail('READBACK_MISMATCH','记忆回读核验不一致');
              data = { verified: true, memory };
            }
          } else {
            let changes;
            if (tool === 'commit_task_plan') {
              changes = await this.planChanges(normalized.input.plan,records,now,demand,db,principal,space.id);
            } else changes = this.mutation(tool,requestInput,records,now);
            if (changes.some(c => c.table === 'task_reminders')) demand(['reminders:write']);
            const deviceId = ctx.deviceId;
            if (tool === 'resolve_reminder' && input.action === 'acknowledge') {
              await CloudReminderStore.assertAgentAcknowledgement(db,principal,space.id,input.reminderId);
            }
            const result = await this.sync.pushInTransaction(db,principal,space.id,deviceId,
              { protocolVersion:PROTOCOL_VERSION,operationId:crypto.randomUUID(),changes },
              await checkpoint(db,principal.accountId,space.id,Number(space.revision)),Number(space.restore_generation));
            if (!result.ok) throw fail(result.code,'写入存在冲突，尚未完成',result.conflicts);
            const readback = recordsOf((await db.query('SELECT * FROM sync_entities WHERE account_id=$1 AND space_id=$2 AND version=$3', [principal.accountId,space.id,result.revision])).rows);
            for (const change of changes) {
              const received=readback.find(r => r.table===change.table && r.key===change.key)?.value;
              const businessValue=value=>value && Object.fromEntries(Object.entries(value).filter(([key])=>key!=='updated_at'));
              if (hash(businessValue(received))!==hash(businessValue(change.after))) throw fail('READBACK_MISMATCH','回读核验不一致');
            }
            data = { verified:true,revision:result.revision,records:readback,checkpoint:result.checkpoint };
            if (tool === 'resolve_reminder') data.receipt = await CloudReminderStore.recordAgentAction(db, principal, space.id, {
              reminderId: input.reminderId, action: input.action, followupAt: input.followupAt,
              note: input.note || '', idempotencyKey: meta.idempotencyKey, deviceId, now
            });
            if (tool === 'complete_task') data.successorReview = { required:true, message:'当前动作完成不等于整件事结束，请检查被解锁的任务和后继责任',
              existingTaskIds: records.filter(r => r.table === 'task_dependencies' && r.value?.depends_on_task_id === input.taskId).map(r => r.value.task_id) };
            if (tool === 'commit_task_plan') {
              data.actionResults=[];
              for(const [index,action]of normalized.input.plan.actions.entries()) {
                const outcome={tool:action.tool,taskId:action.input.taskId};
                if(action.tool==='resolve_reminder')outcome.receipt=await CloudReminderStore.recordAgentAction(db,principal,space.id,{
                  ...action.input,idempotencyKey:`${meta.idempotencyKey}:${index}`,deviceId,now
                });
                if(action.tool==='complete_task')outcome.successorReview={required:true,message:'请核对本次安排是否已覆盖解锁的后继责任'};
                data.actionResults.push(outcome);
              }
            }
          }
          data.confirmed = true;
          data.confirmationSource = directInstruction ? 'direct_instruction' : draft.confirmed_at ? 'account_page' : 'conversation';
          if (directInstruction) data.instructionHash = hash(input.userInstruction);
          await db.query("UPDATE agent_plan_confirmations SET status='committed',committed_at=now() WHERE account_id=$1 AND confirmation_id=$2",[principal.accountId,meta.confirmationId]);
        }
        if (WRITE_TOOLS.has(tool)) {
          data.auditId = ctx.auditId;
          await db.query('INSERT INTO agent_idempotency_keys(account_id,agent_id,idempotency_key,request_hash,response) VALUES($1,$2,$3,$4,$5::jsonb)',[principal.accountId,ctx.agentId,meta.idempotencyKey,requestHash,JSON.stringify(data)]);
        }
        await this.audit(db,ctx,tool,'succeeded',{ revision:data.revision, confirmed:data.confirmed, confirmationSource:data.confirmationSource, instructionHash:data.instructionHash, verified:data.verified,replacesConfirmationId:data.replacesConfirmationId,
          ...(tool === 'save_automatic_memory' ? { memoryType: data.memoryType, memoryKey: PERSONALIZATION_KEY,
            version: data.version, deduplicated: data.deduplicated, sourceHash: hash(input.sourceText) } : {}), ...affectedAuditData(data) });
        if (tool === 'save_memory' || tool === 'save_automatic_memory') requestPersonalization = await readRequestPersonalization();
        return withPersonalization(data, requestPersonalization);
      });
    } catch (error) {
      // The rejected transaction rolls back first; its audit uses a separate transaction.
      await this.sync.scoped(principal,db => this.audit(db,ctx,tool,'rejected',{ code:error.code || 'INTERNAL_ERROR' })).catch(() => {});
      if (error.name === 'SyncError') error.publicMessage = error.message;
      if (requestPersonalization) error.personalization = requestPersonalization;
      throw error;
    }
  }

  normalizePreview(plan) {
    if (plan?.mutation) {
      const { tool,input } = plan.mutation;
      if (!CONFIRMATION_REQUIRED_TOOLS.has(tool) || tool === 'commit_task_plan' || !input || typeof input !== 'object' || Array.isArray(input)) throw fail('INVALID_PLAN','变更预览类型无效');
      const clean = { ...input };
      for (const key of ['spaceId','confirmationId','idempotencyKey','expectedVersion','confirmationMode']) delete clean[key];
      // Preview and execution must use identical schema defaults and validation.
      const { TOOL_SCHEMAS } = require('./mcp/schemas');
      return { tool,input:parse(require('zod/v4').object(TOOL_SCHEMAS[tool]).strict(),clean) };
    }
    const parsed=normalizeTimeReminders(parse(planSchema,plan));
    parsed.actions=parsed.actions.map(action=>this.normalizePreview({mutation:action}));
    return { tool:'commit_task_plan',input:{ plan:parsed } };
  }

  async planChanges(plan,records,now,demand,db,principal,spaceId) {
    plan = normalizeTimeReminders(plan);
    if(plan.contacts.length)demand(['contacts:write']);
    if(plan.tasks.some(task=>task.reminders.length))demand(['reminders:write']);
    const working=new Map(records.map(record=>[recordId(record),record]));
    const changes=new Map();
    const apply=updates=>{
      for(const change of updates) {
        const key=recordId(change), first=changes.get(key);
        changes.set(key,first?{...change,before:first.before,baseVersion:first.baseVersion}:change);
        working.set(key,{table:change.table,key:change.key,value:change.after,version:change.baseVersion});
      }
    };
    apply(makePlan(plan,records,now));
    for(const action of plan.actions) {
      demand(required[action.tool]);
      if(action.tool==='resolve_reminder' && action.input.action==='acknowledge') {
        await CloudReminderStore.assertAgentAcknowledgement(db,principal,spaceId,action.input.reminderId);
      }
      apply(this.mutation(action.tool,action.input,[...working.values()],now));
    }
    if([...changes.values()].some(change=>change.table==='task_reminders'))demand(['reminders:write']);
    return [...changes.values()];
  }

  mutation(tool,input,records,now) {
    const original = new Map(records.map(record => [recordId(record), record]));
    const working = new Map(records.map(record => [recordId(record), record]));
    const changes = new Map();
    const get = (table,id) => [...working.values()].find(record => record.table === table && record.value?.id === id);
    const setChange = (table,value,key = value ? entityKey(table,value) : undefined) => {
      const id = JSON.stringify([table,key]);
      const base = original.get(id);
      const current = working.get(id);
      if (current?.value === null && value === null) return;
      if (current?.value && value && JSON.stringify(current.value) === JSON.stringify(value)) return;
      if (value !== null) validateRow(table,value);
      const change = { table,key,before:base?.value || null,after:value,baseVersion:base?.version || 0 };
      changes.set(id,change);
      working.set(id,{ table,key,value,version:base?.version || 0,fieldVersions:base?.fieldVersions || {} });
    };
    const add = (table,value) => setChange(table,value);
    const remove = (record) => setChange(record.table,null,record.key);
    const tasks = () => taskRecords([...working.values()]);
    const ensureTask = (id) => {
      const record = get('tasks',id);
      if (!record || record.value.is_deleted || record.value.is_abandoned) throw fail('TASK_NOT_FOUND','事项不存在或已删除、放弃');
      return record.value;
    };
    const ensureContact = (id) => {
      const record = get('contacts',id);
      if (!record) throw fail('CONTACT_NOT_FOUND','指定的联系人不存在');
      return record.value;
    };
    const closeReminders = (taskIds, action, note) => {
      for (const record of [...working.values()]) {
        if (record.table !== 'task_reminders' || !record.value || !taskIds.includes(record.value.task_id)
          || record.value.status !== 'scheduled') continue;
        add('task_reminders',{...record.value,status:'resolved',resolved_at:now,resolved_action:action,
          resolution_note:note || record.value.resolution_note,updated_at:now});
      }
    };
    const addEvent = (taskId,eventType,content,data = {}) => add('task_events',row('task_events',{
      id:crypto.randomUUID(),task_id:taskId,event_type:eventType,content,
      data:JSON.stringify(data)
    },now));
    if (tool === 'resolve_reminder') {
      const r = get('task_reminders',input.reminderId);
      if (!r) throw fail('REMINDER_NOT_FOUND','提醒不存在');
      add('task_reminders',changeReminder(r.value,input.action,{ now,followupAt:input.followupAt,note:input.note }));
    } else {
      const task = tool === 'reorder_task_chain' ? null : ensureTask(input.taskId);
      if (tool === 'update_task') {
        const updated = {...task,...fields(parse(patchSchema,input.patch),'tasks'),updated_at:now};
        assertTask(updated); add('tasks',updated);
        for (const r of records.filter(r => r.table === 'task_reminders' && r.value?.task_id === task.id && r.value.status === 'scheduled')) {
          assertReminderContact(r.value, updated, records.filter(p=>p.table==='task_participants' && p.value?.task_id===task.id));
          const rule = JSON.parse(r.value.rule);
          if (rule.mode === 'relative') {
            if (!['point','range'].includes(updated.schedule_mode)) throw fail('REMINDER_REVIEW_REQUIRED','改变为无具体时刻的任务时，请先重新确认提醒');
            const anchor = updated.schedule_mode === 'range' ? rule.anchor === 'end' ? updated.end_at : updated.start_at : updated.due_at;
            const remindAt=new Date(Date.parse(anchor)-rule.beforeMinutes*60000).toISOString();
            if (Date.parse(remindAt)!==Date.parse(r.value.remind_at)) add('task_reminders',{...r.value,remind_at:remindAt,updated_at:now});
          }
        }
      } else if (tool === 'complete_task') {
        if (task.status === 'done') throw fail('ALREADY_COMPLETED','事项已经完成');
        const incompleteChildren=records.filter(r=>r.table==='tasks' && r.value?.parent_task_id===task.id
          && r.value.is_required && !r.value.is_deleted && !r.value.is_abandoned && r.value.status!=='done');
        if(incompleteChildren.length)throw fail('CHILD_TASKS_INCOMPLETE','必要子任务尚未完成，不能关闭主事项');
        if (Object.keys(JSON.parse(task.repeat_rule || '{}')).length) throw fail('RECURRENCE_REVIEW_REQUIRED','重复事项需要先核对下一次安排');
        const ancestors = new Set([task.id]);
        let parent = task.parent_task_id;
        while (parent && !ancestors.has(parent)) { ancestors.add(parent); parent=get('tasks',parent)?.value.parent_task_id; }
        const blocked = records.some(r => r.table === 'task_dependencies' && r.value && ancestors.has(r.value.task_id)
          && get('tasks',r.value.depends_on_task_id)?.value.status !== 'done');
        if (blocked) throw fail('PREDECESSOR_INCOMPLETE','前置事项尚未完成，请先处理前置事项');
        add('tasks',{...task,status:task.acceptance_required ? 'pending_review' : 'done',status_before_done:task.status,
          completed_at:task.acceptance_required ? null : now,acceptance_status:task.acceptance_required ? 'pending' : task.acceptance_status,updated_at:now});
        for (const r of records.filter(r => r.table === 'task_reminders' && r.value?.task_id === task.id && r.value.status === 'scheduled')) add('task_reminders',{...r.value,status:'resolved',resolved_at:now,resolved_action:'complete',updated_at:now});
        add('task_events',row('task_events',{id:crypto.randomUUID(),task_id:task.id,event_type:'progress',content:input.note || '记录完成，检查后继责任',data:JSON.stringify({result:input.result ?? null,successorReviewRequired:true})},now));
      } else if (tool === 'review_task') {
        if (task.status !== 'pending_review') throw fail('REVIEW_NOT_AVAILABLE','当前事项不在待验收状态');
        if (input.accepted) {
          add('tasks',{...task,status:'done',status_before_done:task.status,acceptance_status:'accepted',completed_at:now,updated_at:now});
          closeReminders([task.id],'review_accepted',input.note || '老板验收通过');
          addEvent(task.id,'review_accepted',input.note || '老板验收通过');
        } else {
          const note = String(input.note || '').trim();
          const rework = input.rework;
          if (!note) throw fail('REVIEW_NOTE_REQUIRED','退回修改时请写明验收意见');
          if (!rework?.dueAt) throw fail('REWORK_TIME_REQUIRED','退回修改时请确定返工交付时间');
          const ownerType = rework.ownerType || task.owner_type || 'boss';
          const ownerContactId = ownerType === 'contact'
            ? (Object.hasOwn(rework,'ownerContactId') ? rework.ownerContactId : task.owner_contact_id)
            : null;
          if (ownerType === 'contact' && !ownerContactId) throw fail('CONTACT_REQUIRED','返工负责人必须关联联系人');
          if (ownerContactId) ensureContact(ownerContactId);
          const siblings = tasks().filter(item => !item.is_deleted && item.parent_task_id === task.id);
          const reworkTask = row('tasks',{
            id:crypto.randomUUID(),title:rework.title || `按审核意见修改：${note}`,detail:rework.detail || '',
            detail_mode:'text',detail_items:'[]',status:'todo',status_before_done:null,parent_task_id:task.id,
            list_id:task.list_id,sort_order:(Math.max(-1,...siblings.map(item => Number(item.sort_order) || 0)) + 1),
            schedule_mode:'point',repeat_rule:'{}',due_at:rework.dueAt,start_at:null,end_at:null,
            expected_result:rework.expectedResult || note,owner_type:ownerType,owner_contact_id:ownerContactId,
            is_required:1,acceptance_required:0,acceptance_status:'none',needs_codex_attention:0,
            codex_attention_reason:'',is_abandoned:0,is_pinned:0,is_deleted:0,completed_at:null
          },now);
          assertTask(reworkTask); add('tasks',reworkTask);
          const participantIds = [...new Set(rework.participantIds || [])];
          for (const contactId of participantIds) {
            ensureContact(contactId);
            add('task_participants',{task_id:reworkTask.id,contact_id:contactId,role:'collaborator'});
          }
          const reminders = rework.reminders?.length ? rework.reminders : [{
            beforeMinutes:60,kind:ownerType === 'contact' || participantIds.length ? 'follow_up' : 'do',
            message:`该看「${reworkTask.title}」的返工进度了。`,reason:`您已退回修改，返工需要在截止时间前交付。`,nextAction:reworkTask.expected_result
          }];
          const reminderParticipants = [...working.values()].filter(record => record.table === 'task_participants'
            && record.value?.task_id === reworkTask.id).map(record => record.value);
          for (const reminder of reminders) {
            assertReminderContact(reminder,reworkTask,reminderParticipants);
            add('task_reminders',makeReminder(reminder,reworkTask,now));
          }
          add('tasks',{...task,status:'doing',acceptance_status:'rejected',updated_at:now});
          addEvent(task.id,'review_rejected',note,{reworkTaskId:reworkTask.id});
        }
      } else if (tool === 'abandon_task' || tool === 'delete_task') {
        const ids = subtreeTaskIds([...working.values()],task.id);
        for (const id of ids) {
          const record = get('tasks',id);
          if (!record?.value) continue;
          const value = tool === 'abandon_task'
            ? {...record.value,is_abandoned:1,status:'paused',updated_at:now}
            : {...record.value,is_deleted:1,updated_at:now};
          add('tasks',value);
        }
        closeReminders(ids,tool === 'abandon_task' ? 'task_abandoned' : 'task_deleted',input.note || (tool === 'abandon_task' ? '事项已放弃' : '事项已删除'));
        addEvent(task.id,tool === 'abandon_task' ? 'abandoned' : 'deleted',input.note || (tool === 'abandon_task' ? '放弃事项' : '移入垃圾箱'));
      } else if (tool === 'reorder_task_chain') {
        const ids = input.orderedIds;
        if (new Set(ids).size !== ids.length) throw fail('INVALID_CHAIN_ORDER','任务链顺序不能重复');
        const chainTasks = ids.map(id => ensureTask(id));
        const first = chainTasks[0];
        if (!chainTasks.every(item => item.parent_task_id === first.parent_task_id && item.list_id === first.list_id)) {
          throw fail('INVALID_CHAIN_SCOPE','跨层级任务链不能调整先后顺序');
        }
        const component = linearDependencyChain([...working.values()],first.id);
        if (component.size !== ids.length || ids.some(id => !component.has(id))) throw fail('INVALID_CHAIN_ORDER','必须提交完整任务链，且任务链不能有分支');
        const desired = new Map(ids.map((id,index) => [id,index ? ids[index - 1] : null]));
        for (const id of ids) {
          const current = [...working.values()].find(record => record.table === 'task_dependencies' && record.value?.task_id === id);
          const predecessor = desired.get(id);
          if (current && current.value.depends_on_task_id === predecessor) continue;
          if (current) remove(current);
          if (predecessor) add('task_dependencies',{task_id:id,depends_on_task_id:predecessor,created_at:now});
        }
        const siblings = tasks().filter(item => !item.is_deleted && item.parent_task_id === first.parent_task_id && item.list_id === first.list_id)
          .sort((left,right) => Number(left.sort_order)-Number(right.sort_order));
        const chainSet = new Set(ids);
        const firstIndex = siblings.findIndex(item => chainSet.has(item.id));
        const insertionIndex = siblings.slice(0,firstIndex).filter(item => !chainSet.has(item.id)).length;
        const siblingOrder = siblings.filter(item => !chainSet.has(item.id)).map(item => item.id);
        siblingOrder.splice(insertionIndex,0,...ids);
        for (const [index,id] of siblingOrder.entries()) {
          const record = get('tasks',id);
          if (record && Number(record.value.sort_order) !== index) add('tasks',{...record.value,sort_order:index,updated_at:now});
        }
        addEvent(first.id,'chain_reordered','调整任务链先后顺序',{orderedIds:ids});
      } else if (tool === 'create_reminder') {
        if (task.status === 'done') throw fail('ALREADY_COMPLETED','目标事项已完成或将在本计划中完成。提醒应关联仍未完成的主事项或新建的后继事项，不能挂在已完成动作上；不需要为此恢复旧步骤。预览失败不会写入任何变更');
        assertReminderContact(input.reminder, task, records.filter(p=>p.table==='task_participants' && p.value?.task_id===task.id));
        add('task_reminders',makeReminder(input.reminder,task,now));
      }
      else throw fail('UNSUPPORTED_ACTION','尚不支持此变更');
    }
    validateGraph([...working.values()].filter(record => record.value));
    return [...changes.values()];
  }
}
module.exports = { AgentDomainService, SCOPES };
