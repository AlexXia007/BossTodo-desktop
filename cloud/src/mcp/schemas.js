const z = require('zod/v4');
const { planSchema, patchSchema, reminderSchema } = require('../agent-plan');

const spaceId = z.string().trim().min(1).max(256).optional().describe('可省略；只能使用授权账号的默认空间');
const taskId = z.string().trim().min(1).max(256).describe('Task identifier');
const contactId = z.string().trim().min(1).max(256).describe('Contact identifier');
const reminderId = z.string().trim().min(1).max(256).describe('Reminder identifier');
const memoryKey = z.string().trim().min(1).max(512).describe('Stable memory key');
const pageSize = z.number().int().min(1).max(100).optional().describe('Maximum number of records');
const arbitraryObject = z.record(z.string(), z.unknown());
const reworkSchema = z.object({
  title: z.string().trim().min(1).max(500).optional(),
  detail: z.string().max(12000).optional(),
  dueAt: z.iso.datetime({ offset: true }),
  expectedResult: z.string().max(12000).optional(),
  ownerType: z.enum(['boss', 'contact']).optional(),
  ownerContactId: z.string().trim().min(1).max(128).nullable().optional(),
  participantIds: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
  reminders: z.array(reminderSchema).max(30).optional()
}).strict();
const writeMeta = {
  confirmationId: z.string().min(1).max(128).optional(),
  idempotencyKey: z.string().min(1).max(128).optional(),
  expectedVersion: z.number().int().min(0).optional(),
  confirmationMode: z.enum(['conversation', 'account_page']).optional().describe('老板对当前预览明确回复“好/确认/安排吧”等肯定语时传 conversation；只有老板主动在账号确认页点过确认时才传 account_page。没有明确确认时省略。')
};

const TOOL_SCHEMAS = Object.freeze({
  get_context: {
    spaceId
  },
  search_tasks: {
    spaceId,
    query: z.string().trim().max(512).optional().describe('一个关键词或空格分隔的多个关键词；任一命中，相关度排序'),
    status: z.string().trim().max(64).optional(),
    limit: pageSize,
    cursor: z.string().max(512).optional()
  },
  search_contacts: {
    spaceId,
    query: z.string().trim().max(512).optional().describe('姓名、昵称或组织关键词；多个关键词用空格分隔，任一命中、相关度排序'),
    limit: pageSize,
    cursor: z.string().max(512).optional()
  },
  preview_task_plan: {
    spaceId,
    replacesConfirmationId: z.string().min(1).max(128).optional().describe('仅修订曾成功预览的草稿时填其真实 confirmationId；失败响应没有草稿，重试时省略，不填 auditId 或自造编号。新预览使原草稿及确认失效，不影响独立草稿'),
    plan: z.union([planSchema,z.object({mutation:z.object({tool:z.enum(['update_task','complete_task','review_task','abandon_task','delete_task','reorder_task_chain','create_reminder','resolve_reminder','save_memory']),input:arbitraryObject}).strict()}).strict()])
  },
  commit_task_plan: {
    ...writeMeta,
    spaceId,
    confirmationMode: z.enum(['conversation', 'account_page', 'direct_instruction']).optional().describe('简单事项的原始明确指令即授权时传 direct_instruction，并原样提供 userInstruction；仅限本人执行、明确时间、一次性、无联系人或外部动作的新事项。复杂安排仍用 conversation 或 account_page'),
    userInstruction: z.string().trim().min(1).max(4000).optional().describe('仅 direct_instruction 提交使用：老板当前真实原话，不能改写、伪造确认或用秘书建议代替。先预览但不再向老板索要第二次确认'),
    plan: planSchema.optional().describe('通常省略，服务端直接提交 confirmationId 对应的已确认草稿；若提供，必须与草稿完全一致')
  },
  update_task: {
    ...writeMeta,
    spaceId,
    taskId,
    patch: patchSchema
  },
  complete_task: {
    ...writeMeta,
    spaceId,
    taskId,
    result: z.unknown().optional(),
    note: z.string().max(4000).optional()
  },
  review_task: {
    ...writeMeta,
    spaceId,
    taskId,
    accepted: z.boolean(),
    note: z.string().max(4000).optional(),
    rework: reworkSchema.optional()
  },
  abandon_task: {
    ...writeMeta,
    spaceId,
    taskId,
    note: z.string().max(4000).optional()
  },
  delete_task: {
    ...writeMeta,
    spaceId,
    taskId,
    note: z.string().max(4000).optional()
  },
  reorder_task_chain: {
    ...writeMeta,
    spaceId,
    orderedIds: z.array(taskId).min(2).max(100)
  },
  create_reminder: {
    ...writeMeta,
    spaceId,
    taskId,
    reminder: reminderSchema
  },
  resolve_reminder: {
    ...writeMeta,
    spaceId,
    reminderId,
    action: z.string().trim().min(1).max(64),
    note: z.string().max(4000).optional(),
    followupAt: z.iso.datetime({offset:true}).optional()
  },
  get_memory: {
    spaceId,
    key: memoryKey.optional(),
    query: z.string().trim().max(512).optional(),
    limit: pageSize
  },
  save_memory: {
    ...writeMeta,
    spaceId,
    key: memoryKey,
    value: z.unknown()
  },
  save_automatic_memory: {
    spaceId,
    memoryType: z.enum(['scheduling_habit', 'assistant_preference', 'preferred_name']),
    content: z.string().trim().min(1).max(320),
    sourceText: z.string().trim().min(1).max(1000).describe('老板表达这条偏好的完整原话，保留仅本次或不要记忆等限定；content 必须摘录其中的稳定偏好，不能推断'),
    idempotencyKey: z.string().min(1).max(128).optional(),
    expectedVersion: z.number().int().min(0).optional()
  },
  get_sync_status: {
    spaceId
  },
  get_audit_records: {
    spaceId,
    taskId: taskId.optional(),
    limit: pageSize,
    cursor: z.string().max(512).optional(),
    from: z.iso.datetime({offset:true}).optional(),
    to: z.iso.datetime({offset:true}).optional()
  }
});

module.exports = { TOOL_SCHEMAS };
