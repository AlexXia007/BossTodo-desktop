const PROTOCOL_VERSION = 3;
const MAX_CHANGES = 2000;
const MAX_OPERATION_BYTES = 4 * 1024 * 1024;
const MIN_CLIENT_VERSION = '3.0.0';
const REQUIRED_CAPABILITIES = Object.freeze([
  'history-checkpoint-v1',
  'recovery-snapshot-v1',
  'recovery-commit-v1',
  'restore-generation-v1'
]);
const { recurrenceIdentity, recurrenceReminderId, validateRecurrenceOperation } = require('./recurrence');
const { parentStateReason, taskStateGroups } = require('./task-state');

function table(keys, columns, options = {}) {
  return Object.freeze({
    keys: keys.split(' '),
    columns: columns.split(' '),
    nullable: options.nullable || [],
    numbers: options.numbers || [],
    json: options.json || {}
  });
}

const TABLES = Object.freeze({
  lists: table('id', 'id name color sort_order created_at updated_at', { numbers: ['sort_order'] }),
  contacts: table('id',
    'id name nickname aliases relation_type relation_tags organization department title responsibilities common_tasks phone email wechat notes created_at updated_at',
    { json: { aliases: 'array', relation_tags: 'array' } }),
  contact_relation_tags: table('name', 'name created_at'),
  tasks: table('id',
    'id title detail detail_mode detail_items status status_before_done parent_task_id list_id sort_order schedule_mode repeat_rule due_at start_at end_at expected_result owner_type owner_contact_id is_required acceptance_required acceptance_status needs_codex_attention codex_attention_reason is_abandoned is_pinned is_deleted completed_at created_at updated_at',
    {
      nullable: ['status_before_done', 'parent_task_id', 'due_at', 'start_at', 'end_at', 'owner_contact_id', 'completed_at'],
      numbers: ['sort_order', 'is_required', 'acceptance_required', 'needs_codex_attention', 'is_abandoned', 'is_pinned', 'is_deleted'],
      json: { detail_items: 'array', repeat_rule: 'object' }
    }),
  task_dependencies: table('task_id depends_on_task_id', 'task_id depends_on_task_id created_at'),
  task_participants: table('task_id contact_id role', 'task_id contact_id role'),
  task_reminders: table('id',
    'id task_id remind_at rule kind message reason next_action suggested_followups status resolved_at resolved_action resolution_note created_at updated_at',
    {
      nullable: ['resolved_at', 'resolved_action'],
      json: { rule: 'object', suggested_followups: 'array' }
    }),
  task_events: table('id', 'id task_id event_type content data created_at', { json: { data: 'object' } }),
  task_plan_confirmations: table('confirmation_id', 'confirmation_id root_task_id payload_hash created_at')
});

class SyncError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
    this.details = details;
  }
}

function requireSync(condition, code, message, details) {
  if (!condition) throw new SyncError(code, message, details);
}

function validateReminderPolicy(policy) {
  requireSync(isObject(policy)
    && Object.keys(policy).length === 5
    && ['version', 'mode', 'deviceId', 'deviceName', 'deviceAvailable'].every((key) => Object.hasOwn(policy, key))
    && Number.isSafeInteger(policy.version) && policy.version >= 1
    && ['single', 'all'].includes(policy.mode)
    && (policy.mode === 'single' ? typeof policy.deviceId === 'string' && policy.deviceId.length > 0
      && policy.deviceId.length <= 100 : policy.deviceId === null)
    && typeof policy.deviceName === 'string' && policy.deviceName.length <= 80
    && typeof policy.deviceAvailable === 'boolean',
  'INVALID_REMINDER_POLICY', '云端提醒设备设置无效，本机不会擅自开启提醒');
  return policy;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function compareVersions(left, right) {
  const parse = (value) => {
    const [core, prerelease] = String(value).split('-', 2);
    const numbers = core.split('.').map((part) => {
      const match = part.match(/^\d+/);
      return Number(match ? match[0] : 0);
    });
    return { numbers, prerelease: prerelease || '' };
  };
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.numbers.length, b.numbers.length); index++) {
    const difference = (a.numbers[index] || 0) - (b.numbers[index] || 0);
    if (difference) return difference;
  }
  if (!a.prerelease || !b.prerelease) {
    if (a.prerelease === b.prerelease) return 0;
    return a.prerelease ? -1 : 1;
  }
  return comparePrerelease(a.prerelease, b.prerelease);
}

function comparePrerelease(left, right) {
  const a = left.split('.');
  const b = right.split('.');
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    if (a[index] === undefined) return -1;
    if (b[index] === undefined) return 1;
    if (a[index] === b[index]) continue;
    const numericLeft = /^\d+$/.test(a[index]);
    const numericRight = /^\d+$/.test(b[index]);
    if (numericLeft && numericRight) return Math.sign(Number(a[index]) - Number(b[index]));
    if (numericLeft !== numericRight) return numericLeft ? -1 : 1;
    return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

function validateCapabilities(capabilities, clientVersion = MIN_CLIENT_VERSION) {
  requireSync(isObject(capabilities), 'INVALID_CAPABILITIES', '云服务能力信息无效，已停止同步');
  requireSync(capabilities.protocolVersion === PROTOCOL_VERSION,
    'PROTOCOL_VERSION', '云服务协议版本不兼容，请更新客户端或服务端');
  requireSync(typeof capabilities.minClientVersion === 'string'
    && compareVersions(clientVersion, capabilities.minClientVersion) >= 0,
  'CLIENT_VERSION', '当前客户端版本过低，请更新后再同步');
  requireSync(Number.isSafeInteger(capabilities.maxOperationBytes)
    && capabilities.maxOperationBytes >= MAX_OPERATION_BYTES,
  'CAPABILITY_LIMIT', '云服务同步批次限制不兼容，请更新客户端或服务端');
  requireSync(Number.isSafeInteger(capabilities.maxBatchChanges)
    && capabilities.maxBatchChanges >= MAX_CHANGES,
  'CAPABILITY_LIMIT', '云服务变更数量限制不兼容，请更新客户端或服务端');
  requireSync(Array.isArray(capabilities.capabilities)
    && REQUIRED_CAPABILITIES.every((name) => capabilities.capabilities.includes(name)),
  'MISSING_CAPABILITY', '云服务缺少当前同步所需能力，已停止同步');
  return capabilities;
}

function schemaFor(name) {
  requireSync(Object.hasOwn(TABLES, name), 'INVALID_TABLE', '不支持同步这类数据');
  return TABLES[name];
}

function entityKey(name, row) {
  return JSON.stringify(schemaFor(name).keys.map((key) => row[key]));
}

function validateRow(name, row) {
  const schema = schemaFor(name);
  requireSync(isObject(row), 'INVALID_ROW', '同步记录格式无效');
  requireSync(Object.keys(row).length === schema.columns.length
    && schema.columns.every((column) => Object.hasOwn(row, column)),
  'INVALID_FIELDS', '同步字段与当前版本不一致', { table: name });
  for (const column of schema.columns) {
    const value = row[column];
    if (value === null && schema.nullable.includes(column)) continue;
    if (schema.numbers.includes(column)) {
      requireSync(Number.isSafeInteger(value), 'INVALID_FIELD', '数值字段无效', { table: name, column });
    } else {
      requireSync(typeof value === 'string' && value.length <= 1_000_000,
        'INVALID_FIELD', '文字字段无效或过长', { table: name, column });
    }
    if (schema.json[column]) {
      let parsed;
      try { parsed = JSON.parse(value); } catch { /* Report the field, never its private contents. */ }
      requireSync(schema.json[column] === 'array' ? Array.isArray(parsed) : isObject(parsed),
        'INVALID_JSON_FIELD', '结构化字段格式无效', { table: name, column });
    }
  }
  requireSync(schema.keys.every((key) => typeof row[key] === 'string' && row[key].length > 0 && row[key].length <= 256),
    'INVALID_KEY', '同步记录标识无效');
  if (name === 'task_reminders') {
    requireSync(['scheduled', 'resolved'].includes(row.status), 'INVALID_REMINDER_STATE',
      '设备弹窗状态不能作为共享提醒状态');
  }
  if (name === 'tasks') {
    requireSync(['todo', 'doing', 'paused', 'pending_review', 'done'].includes(row.status),
      'INVALID_TASK_STATE', '事项状态无效');
    requireSync(['boss', 'contact'].includes(row.owner_type),
      'INVALID_OWNER', '负责人类型无效');
    requireSync(['none', 'date', 'point', 'range'].includes(row.schedule_mode),
      'INVALID_SCHEDULE', '事项时间类型无效');
    for (const key of schema.numbers.filter((key) => key !== 'sort_order')) {
      requireSync(row[key] === 0 || row[key] === 1, 'INVALID_FLAG', '事项标记无效', { column: key });
    }
  }
  return row;
}

function validateOperation(operation) {
  requireSync(isObject(operation) && operation.protocolVersion === PROTOCOL_VERSION,
    'PROTOCOL_VERSION', '同步协议版本不兼容，请更新客户端');
  requireSync(typeof operation.operationId === 'string' && /^[a-zA-Z0-9_-]{16,100}$/.test(operation.operationId),
    'INVALID_OPERATION_ID', '同步操作标识无效');
  requireSync(Array.isArray(operation.changes) && operation.changes.length > 0
    && operation.changes.length <= MAX_CHANGES, 'INVALID_BATCH', '同步批次大小无效');
  requireSync(Buffer.byteLength(JSON.stringify(operation), 'utf8') <= MAX_OPERATION_BYTES,
    'BATCH_TOO_LARGE', '本次变更过大，请拆分操作');
  const seen = new Set();
  for (const change of operation.changes) {
    requireSync(isObject(change), 'INVALID_CHANGE', '同步变更格式无效');
    schemaFor(change.table);
    requireSync(Number.isSafeInteger(change.baseVersion) && change.baseVersion >= 0,
      'INVALID_VERSION', '同步记录版本无效');
    if (change.fieldBaseVersions !== undefined) {
      requireSync(isObject(change.fieldBaseVersions) && Object.entries(change.fieldBaseVersions).every(([field, version]) =>
        TABLES[change.table].columns.includes(field) && Number.isSafeInteger(version) && version >= 0),
      'INVALID_VERSION', '同步字段版本无效');
    }
    requireSync(change.before !== null || change.after !== null, 'EMPTY_CHANGE', '同步变更不能为空');
    for (const row of [change.before, change.after]) {
      if (row === null) continue;
      validateRow(change.table, row);
      requireSync(change.key === entityKey(change.table, row), 'KEY_MISMATCH', '同步记录标识不一致');
    }
    const id = `${change.table}:${change.key}`;
    requireSync(!seen.has(id), 'DUPLICATE_CHANGE', '同一批次包含重复记录');
    seen.add(id);
  }
  validateOrderingGroups(operation);
  validateRecurrenceOperation(operation, requireSync);
  return operation;
}

function validateOrderingGroups(operation) {
  if (operation.orderingGroups === undefined) return;
  requireSync(Array.isArray(operation.orderingGroups) && operation.orderingGroups.length <= MAX_CHANGES,
    'INVALID_ORDERING_GROUP', '任务顺序分组无效');
  const scopes = new Set(), members = new Set();
  const tasks = new Map(operation.changes.filter((item) => item.table === 'tasks').map((item) => [item.after?.id, item]));
  for (const group of operation.orderingGroups) {
    requireSync(isObject(group) && Object.keys(group).length === 4
      && (group.parentId === null || typeof group.parentId === 'string')
      && typeof group.listId === 'string' && group.listId.length > 0
      && typeof group.includeDependencies === 'boolean'
      && Array.isArray(group.memberIds) && group.memberIds.length > 1 && group.memberIds.length <= MAX_CHANGES,
    'INVALID_ORDERING_GROUP', '任务顺序分组无效');
    const scope = JSON.stringify([group.parentId, group.listId]);
    requireSync(!scopes.has(scope), 'INVALID_ORDERING_GROUP', '同一层事项不能重复调整顺序');
    scopes.add(scope);
    for (const id of group.memberIds) {
      const change = tasks.get(id);
      requireSync(typeof id === 'string' && !members.has(id) && change?.before && change.after
        && !change.before.is_deleted && !change.after.is_deleted
        && [change.before, change.after].every((row) => row.parent_task_id === group.parentId && row.list_id === group.listId),
      'INVALID_ORDERING_GROUP', '任务顺序必须包含同一层事项的完整记录');
      members.add(id);
    }
    const inScope = (row) => row && !row.is_deleted && row.parent_task_id === group.parentId && row.list_id === group.listId;
    requireSync(operation.changes.filter((change) => change.table === 'tasks' && (inScope(change.before) || inScope(change.after)))
      .every((change) => group.memberIds.includes(change.after?.id)),
    'INVALID_ORDERING_GROUP', '跨层级移动或新增删除需要单独核对，不能混入顺序选择');
    requireSync(group.memberIds.some((id) => tasks.get(id).before.sort_order !== tasks.get(id).after.sort_order)
      || (group.includeDependencies && operation.changes.some((change) => change.table === 'task_dependencies'
        && group.memberIds.includes((change.after || change.before).task_id)
        && (!change.before || !change.after))),
    'INVALID_ORDERING_GROUP', '顺序分组必须包含真实的顺序调整');
  }
}

function changedFields(before, after) {
  if (!before || !after) return Object.keys(after || before || {});
  return Object.keys(after).filter((key) => key !== 'updated_at' && after[key] !== before[key]);
}

function mergeChange(change, current) {
  const { before, after } = change;
  const value = current?.value || null;
  const conflict = (fields) => ({
    ok: false,
    conflict: { table: change.table, key: change.key, fields, base: before, local: after, remote: value, version: current?.version || 0 }
  });
  if (!before) {
    if (current) return conflict(['__record__']);
    return { ok: true, value: after, fields: Object.keys(after) };
  }
  if (!value) return conflict(['__record__']);
  if (!after) {
    if (current.version > change.baseVersion || Object.keys(before).some((key) => key !== 'updated_at' && value[key] !== before[key])) {
      return conflict(['__record__']);
    }
    return { ok: true, value: null, fields: ['__record__'] };
  }
  const fields = changedFields(before, after);
  const remoteChanged = (field) =>
    value[field] !== before[field]
    || (current.fieldVersions?.[field] || 0) > (change.fieldBaseVersions?.[field] ?? change.baseVersion);
  if (change.table === 'tasks' && (
    (remoteChanged('is_deleted') && fields.length)
    || (fields.includes('is_deleted') && Object.keys(before).some((field) => field !== 'updated_at' && remoteChanged(field)))
  )) return conflict(['__record__']);
  const conflicting = new Set(fields.filter(remoteChanged));
  const coupled = change.table === 'tasks' ? [
    ['schedule_mode', 'due_at', 'start_at', 'end_at', 'repeat_rule'],
    ['owner_type', 'owner_contact_id'],
    ['status', 'status_before_done', 'completed_at', 'acceptance_status', 'acceptance_required', 'is_abandoned']
  ] : change.table === 'task_reminders' ? [
    ['remind_at', 'rule'],
    ['status', 'resolved_at', 'resolved_action', 'resolution_note']
  ] : [];
  for (const group of coupled) {
    if (group.some((field) => fields.includes(field)) && group.some(remoteChanged)) {
      for (const field of group) conflicting.add(field);
    }
  }
  if (conflicting.size) return conflict([...conflicting]);
  const merged = { ...value };
  for (const field of fields) merged[field] = after[field];
  if (fields.length && Object.hasOwn(after, 'updated_at')) merged.updated_at = after.updated_at;
  return { ok: true, value: merged, fields };
}

function validateGraph(records) {
  const groups = Object.fromEntries(Object.keys(TABLES).map((name) => [name, new Map()]));
  for (const record of records) {
    if (record.value === null) continue;
    const row = validateRow(record.table, record.value);
    const key = entityKey(record.table, row);
    requireSync(!groups[record.table].has(key), 'DUPLICATE_RECORD', '同步资料包含重复记录');
    groups[record.table].set(key, row);
  }
  const has = (name, id) => groups[name].has(JSON.stringify([id]));
  const reference = (ok) => requireSync(ok, 'INVALID_REFERENCE', '关联记录不在当前资料库内');
  const edges = new Map();
  for (const row of groups.tasks.values()) {
    reference(has('lists', row.list_id));
    if (row.parent_task_id) reference(has('tasks', row.parent_task_id));
    if (row.owner_contact_id) reference(has('contacts', row.owner_contact_id));
    requireSync(row.owner_type !== 'contact' || Boolean(row.owner_contact_id),
      'INVALID_OWNER', '指定负责人必须关联联系人');
    if (row.schedule_mode === 'range') {
      requireSync(Number.isFinite(Date.parse(row.start_at)) && Number.isFinite(Date.parse(row.end_at))
        && Date.parse(row.end_at) > Date.parse(row.start_at),
      'INVALID_SCHEDULE', '事项时间段必须有有效的开始和结束时间，且结束晚于开始');
    }
    edges.set(row.id, row.parent_task_id ? [row.parent_task_id] : []);
  }
  // Parent and prerequisite edges share a graph: depending on one's descendant is also a cycle.
  for (const row of groups.task_dependencies.values()) {
    reference(has('tasks', row.task_id) && has('tasks', row.depends_on_task_id));
    edges.get(row.task_id).push(row.depends_on_task_id);
  }
  const color = new Map();
  for (const id of edges.keys()) {
    if (color.get(id) === 2) continue;
    const stack = [[id, false]];
    while (stack.length) {
      const [node, exiting] = stack.pop();
      if (exiting) { color.set(node, 2); continue; }
      requireSync(color.get(node) !== 1, 'DEPENDENCY_CYCLE', '任务层级或前置关系形成循环');
      if (color.get(node) === 2) continue;
      color.set(node, 1);
      stack.push([node, true]);
      for (const next of edges.get(node) || []) stack.push([next, false]);
    }
  }
  for (const row of groups.task_participants.values()) reference(has('tasks', row.task_id) && has('contacts', row.contact_id));
  for (const name of ['task_reminders', 'task_events']) {
    for (const row of groups[name].values()) reference(has('tasks', row.task_id));
  }
  for (const row of groups.task_reminders.values()) {
    const task = groups.tasks.get(JSON.stringify([row.task_id]));
    const rule = JSON.parse(row.rule);
    // Resolved reminders retain historical times; active relative reminders must follow their task.
    if (row.status !== 'scheduled' || ['snooze', 'defer'].includes(row.resolved_action) || rule.mode !== 'relative'
      || !['point', 'range'].includes(task.schedule_mode)) continue;
    const anchor = task.schedule_mode === 'range'
      ? rule.anchor === 'end' ? task.end_at : task.start_at : task.due_at;
    requireSync(Number.isSafeInteger(rule.beforeMinutes) && rule.beforeMinutes >= 0
      && Number.isFinite(Date.parse(anchor))
      && Date.parse(row.remind_at) === Date.parse(anchor) - rule.beforeMinutes * 60_000,
    'INVALID_REMINDER_TIME', '事项时间与相对提醒不一致，请一起核对时间和提醒的保留方案');
  }
  for (const row of groups.task_plan_confirmations.values()) reference(has('tasks', row.root_task_id));
  requireSync(taskStateGroups(records).length === 0, 'TASK_STATE_CONFLICT',
    '主事项状态与子事项不一致，请核对是否独立保留子事项或重新打开主事项');
  return true;
}

module.exports = {
  PROTOCOL_VERSION, MIN_CLIENT_VERSION, REQUIRED_CAPABILITIES,
  MAX_CHANGES, MAX_OPERATION_BYTES, TABLES,
  SyncError, requireSync, schemaFor, entityKey, validateRow,
  validateOperation, changedFields, mergeChange, validateGraph, validateReminderPolicy,
  compareVersions, validateCapabilities,
  recurrenceIdentity, recurrenceReminderId, parentStateReason, taskStateGroups
};
