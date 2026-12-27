const crypto = require('node:crypto');
const z = require('zod/v4');
const { TABLES, entityKey, validateRow, validateGraph } = require('@bosstodo/sync-contract');

const id = z.string().trim().min(1).max(128);
const text = z.string().max(12000);
const instant = z.iso.datetime({ offset: true });
const reminderSchema = z.object({
  remindAt: instant.optional(), beforeMinutes: z.number().int().min(0).max(525600).optional().describe('从任务开始倒推的总分钟数，程序计算绝对提醒时刻；有多个准备时段时先合计，不手算钟点'),
  kind: z.enum(['do', 'follow_up', 'waiting_reply', 'review']).default('do'),
  message: text.default(''), reason: text.default(''), nextAction: text.default('')
}).strict();
const taskFields = {
  title: z.string().trim().min(1).max(500), detail: text.default(''),
  detailMode: z.enum(['text', 'checklist']).default('text'), detailItems: z.array(z.unknown()).max(200).default([]),
  expectedResult: text.default(''), ownerType: z.enum(['boss', 'contact']).default('boss').describe('未明确指定他人时默认老板本人负责'),
  ownerContactId: id.nullable().default(null).describe('仅 contact 负责人填写真实联系人 ID 或本计划联系人 key；boss 留空或 null，不填空字符串'), listId: id.default('inbox'),
  scheduleMode: z.enum(['none', 'date', 'point', 'range']).default('none').describe('none:三个时间都为空；date:仅 dueAt 日期；point:仅 dueAt 带时区时间点；range:仅 startAt/endAt 完整时段，dueAt 留空'),
  dueAt: z.union([instant, z.iso.date()]).nullable().default(null).describe('date 填 YYYY-MM-DD，point 填带时区具体时刻；range/none 必须省略或 null'),
  startAt: instant.nullable().default(null).describe('仅 range 填写开始时刻；point/date/none 必须省略或 null'),
  endAt: instant.nullable().default(null).describe('仅 range 填写晚于 startAt 的结束时刻；其他模式省略或 null'),
  repeatRule: z.record(z.string(), z.unknown()).default({}).describe('重复模板，例如 weekly + weekdays；保存规则而不是一组漂移的固定提醒'),
  acceptanceRequired: z.boolean().default(false).describe('老板须最终审核/验收的主事项设 true，员工交付后仍须老板确认；只有已建独立老板审核子任务并依赖交付时才可设 false。审核不能仅写进标题或详情'), isRequired: z.boolean().default(true)
};
const taskSchema = z.object({
  ...taskFields, key: id, parentKey: id.optional(), dependsOn: z.array(id).max(100).default([]),
  participantIds: z.array(id).max(100).default([]), reminders: z.array(reminderSchema).max(30).default([])
}).strict();
const contactSchema = z.object({
  key: id, id: id.optional(), name: z.string().trim().min(1).max(200),
  relationType: z.enum(['internal', 'external', 'family', 'personal']),
  nickname: text.optional(), aliases: z.array(id).optional(), relationTags: z.array(id).optional(),
  organization: text.optional(), department: text.optional(), title: text.optional(),
  responsibilities: text.optional(), commonTasks: text.optional(), phone: text.optional(),
  email: text.optional(), wechat: text.optional(), notes: text.optional()
}).strict();
const planSchema = z.object({
  contacts: z.array(contactSchema).max(50).default([]),
  tasks: z.array(taskSchema).max(100).default([]),
  actions: z.array(z.object({
    tool: z.enum(['update_task','complete_task','review_task','abandon_task','delete_task','reorder_task_chain','create_reminder','resolve_reminder']),
    input: z.record(z.string(),z.unknown())
  }).strict()).max(50).default([]).describe('同一安排中的已有事项变更，按顺序执行并与新任务原子提交；每项 input 使用对应工具的字段')
}).strict().refine(p => p.tasks.length + p.contacts.length + p.actions.length > 0, '计划不能为空');

const DEFAULT_TIME_REMINDER = Object.freeze({
  beforeMinutes: 0,
  kind: 'do',
  message: '按任务时间提醒您处理该事项',
  reason: '任务到点，需要您处理',
  nextAction: '处理或确认该事项'
});

function normalizeTimeReminders(plan) {
  return {
    ...plan,
    tasks: (plan.tasks || []).map(task => (
      !task.reminders.length && ['point', 'range'].includes(task.scheduleMode)
        ? { ...task, reminders: [{ ...DEFAULT_TIME_REMINDER }] }
        : task
    ))
  };
}
const patchSchema = z.object(Object.fromEntries(Object.entries(taskFields).map(([key,schema]) =>
  [key, schema instanceof z.ZodDefault ? schema.removeDefault() : schema]))).partial().strict();
const mapping = {
  detailMode: 'detail_mode', detailItems: 'detail_items', expectedResult: 'expected_result', ownerType: 'owner_type',
  ownerContactId: 'owner_contact_id', listId: 'list_id', scheduleMode: 'schedule_mode', dueAt: 'due_at',
  startAt: 'start_at', endAt: 'end_at', repeatRule: 'repeat_rule', acceptanceRequired: 'acceptance_required', isRequired: 'is_required',
  relationType: 'relation_type', relationTags: 'relation_tags', commonTasks: 'common_tasks'
};
function fail(code, message, data) {
  return Object.assign(new Error(message), { code, publicMessage: message, statusCode: 400, data });
}
function parse(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) throw fail('INVALID_INPUT', '输入字段不符合工具合同', result.error.issues.map(i => ({ path: i.path, message: i.message })));
  return result.data;
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
  return value;
}
const hash = value => crypto.createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
const recordId = r => JSON.stringify([r.table, r.key]);
function row(table, values, now) {
  const s = TABLES[table];
  const result = Object.fromEntries(s.columns.map(k => [k, s.nullable.includes(k) ? null : s.numbers.includes(k) ? 0
    : s.json[k] === 'array' ? '[]' : s.json[k] === 'object' ? '{}' : '']));
  for (const k of ['created_at', 'updated_at']) if (s.columns.includes(k)) result[k] = now;
  return { ...result, ...values };
}
function fields(input, table) {
  const result = {};
  for (const [key, value] of Object.entries(input)) {
    const column = mapping[key] || key;
    if (!TABLES[table].columns.includes(column)) continue;
    result[column] = TABLES[table].json[column] ? JSON.stringify(value) : typeof value === 'boolean' ? Number(value) : value;
  }
  return result;
}
function assertTask(task) {
  if ((task.owner_type === 'contact') !== Boolean(task.owner_contact_id)) throw fail('CONTACT_REQUIRED', '指定负责人必须关联联系人；本人负责时不能绑定他人为负责人');
  const valid = task.schedule_mode === 'none' ? !task.due_at && !task.start_at && !task.end_at
    : task.schedule_mode === 'date' ? /^\d{4}-\d{2}-\d{2}$/.test(task.due_at || '') && !task.start_at && !task.end_at
    : task.schedule_mode === 'point' ? Number.isFinite(Date.parse(task.due_at)) && task.due_at.includes('T') && !task.start_at && !task.end_at
    : Number.isFinite(Date.parse(task.start_at)) && Date.parse(task.end_at) > Date.parse(task.start_at) && !task.due_at;
  if (!valid) throw fail('INVALID_SCHEDULE', '请明确任务日期、具体时刻或完整时间段，不要把提醒时间当作任务时间');
}
function makeReminder(input, task, now, idValue = crypto.randomUUID()) {
  const r = parse(reminderSchema, input);
  const relative = r.beforeMinutes !== undefined;
  const anchor = task.schedule_mode === 'range' ? task.start_at : task.due_at;
  if (relative && !['point', 'range'].includes(task.schedule_mode)) throw fail('REMINDER_TIME_REQUIRED', '只有日期时请确认具体提醒时刻');
  if (!relative && !r.remindAt) throw fail('REMINDER_TIME_REQUIRED', '请明确提醒时刻或提前分钟数');
  if (relative && r.remindAt) throw fail('AMBIGUOUS_REMINDER', '请使用相对规则或固定时刻之一');
  return row('task_reminders', { id: idValue, task_id: task.id,
    remind_at: relative ? new Date(Date.parse(anchor) - r.beforeMinutes * 60000).toISOString() : r.remindAt,
    // Keep the absolute timestamp inside the rule as well as remind_at. The
    // desktop editor and future schedule migrations need to distinguish a
    // fixed-time reminder from a relative reminder without losing its time.
    rule: JSON.stringify(relative
      ? { mode: 'relative', anchor: 'start', beforeMinutes: r.beforeMinutes }
      : { mode: 'absolute', remindAt: r.remindAt, source: 'agent' }),
    kind: r.kind, message: r.message, reason: r.reason, next_action: r.nextAction, status: 'scheduled'
  }, now);
}
function assertReminderContact(reminder, task, participants) {
  if (['follow_up', 'waiting_reply'].includes(reminder.kind) && task.owner_type !== 'contact' && !participants.length) {
    throw fail('CONTACT_REQUIRED', '跟进提醒需要明确的联系人');
  }
}
function makePlan(plan, records, now) {
  plan = normalizeTimeReminders(plan);
  const values = new Map(records.map(r => [recordId(r), r]));
  const changes = [];
  const add = (table, value) => {
    const key = entityKey(table, value), previous = values.get(recordId({ table, key }));
    const change = { table, key, before: previous?.value || null, after: value, baseVersion: previous?.version || 0 };
    changes.push(change);
    values.set(recordId(change), { table, key, value, version: previous?.version || 0 });
  };
  const contactIds = new Map();
  for (const c of plan.contacts) {
    if (contactIds.has(c.key)) throw fail('DUPLICATE_KEY', '联系人引用名重复');
    const contactId = c.id || crypto.randomUUID();
    if (c.id && !records.some(r => r.table === 'contacts' && r.value?.id === c.id)) throw fail('CONTACT_NOT_FOUND', '修改的联系人不存在');
    contactIds.set(c.key, contactId);
    const old = records.find(r => r.table === 'contacts' && r.value?.id === contactId)?.value;
    add('contacts', row('contacts', { ...old, ...fields(c, 'contacts'), id: contactId, updated_at: now }, now));
    for (const name of c.relationTags || []) if (!values.has(recordId({ table: 'contact_relation_tags', key: JSON.stringify([name]) }))) add('contact_relation_tags', { name, created_at: now });
  }
  const taskIds = new Map();
  for (const t of plan.tasks) {
    if (taskIds.has(t.key)) throw fail('DUPLICATE_KEY', '任务引用名重复');
    taskIds.set(t.key, crypto.randomUUID());
  }
  const taskRef = key => taskIds.get(key) || records.find(r => r.table === 'tasks' && r.value?.id === key)?.value.id;
  for (const [index, t] of plan.tasks.entries()) {
    if (!values.has(recordId({ table: 'lists', key: JSON.stringify([t.listId]) }))) {
      if (t.listId !== 'inbox') throw fail('LIST_NOT_FOUND', '清单不存在');
      add('lists', row('lists', { id: 'inbox', name: '收集箱', color: '#4F7DF3', sort_order: 0 }, now));
    }
    const parent = t.parentKey ? taskRef(t.parentKey) : null;
    if (t.parentKey && !parent) throw fail('PARENT_NOT_FOUND', '主任务不存在');
    const task = row('tasks', { ...fields(t, 'tasks'), id: taskIds.get(t.key), status: 'todo',
      owner_contact_id: contactIds.get(t.ownerContactId) || t.ownerContactId,
      parent_task_id: parent, sort_order: index, acceptance_status: 'none' }, now);
    assertTask(task);
    add('tasks', task);
    for (const key of t.dependsOn) {
      const predecessor = taskRef(key);
      if (!predecessor) throw fail('DEPENDENCY_NOT_FOUND', '前置任务不存在');
      add('task_dependencies', { task_id: task.id, depends_on_task_id: predecessor, created_at: now });
    }
    for (const key of t.participantIds) add('task_participants', { task_id: task.id, contact_id: contactIds.get(key) || key, role: 'collaborator' });
    for (const r of t.reminders) {
      assertReminderContact(r, task, t.participantIds);
      add('task_reminders', makeReminder(r, task, now));
    }
  }
  for (const change of changes) validateRow(change.table, change.after);
  validateGraph([...values.values()]);
  return changes;
}
module.exports = { planSchema, patchSchema, reminderSchema, parse, fail, hash, row, fields, recordId, assertTask, assertReminderContact, makeReminder, normalizeTimeReminders, makePlan };
