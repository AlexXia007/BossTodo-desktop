const { TOOL_NAMES, DOMAIN_METHODS, WRITE_TOOLS, CONFIRMATION_REQUIRED_TOOLS } = require('./constants');
const { TOOL_SCHEMAS } = require('./schemas');

const DESCRIPTIONS = Object.freeze({
  get_context: '读取当前授权账号、默认空间、时区、本地日期 localDate、本地时间 localTime 及有效权限。具有 memory:read 权限时，每个工具结果由程序自动附带最新 personalization（含偏好及适用规则），无需为加载偏好额外调用本工具。相对日期按本地日期计算，不截取 UTC now 的日期。',
  search_tasks: '检索当前账号的事项，空格分隔的关键词按任一命中检索、命中更多的优先。返回父子关系、前置、提醒、版本及分页游标。硬门禁：任何新建任务、单条提醒、改期、修改提醒或去重请求，哪怕只有一个简单提醒，也必须先成功调用本工具，再调用 preview_task_plan；处理已有事项时，未命中须换核心关键词或空查询再查，不能直接视为新任务。',
  search_contacts: '检索联系人；出现专名先核验身份。查不到不代表不是人，身份不明时先问老板，不猜测负责人。',
  preview_task_plan: '信息充分后生成真实草稿，不写业务事项。硬门禁：如果这是新建、提醒、改期或去重，且此前没有成功 search_tasks，禁止调用本工具；已有事项和提醒必须先查并在计划中复用、修改或明确不重复。已有草稿收到新日期语义时，必须传真实 replacesConfirmationId 生成替换预览，不能只在文字里建议，也不能让旧草稿继续有效。模糊的“周一上午/明天下午”没有分钟时，选择一个可调整的建议时刻并生成预览，不要先追问分钟。调用前核对：负责人绑定；老板审核用 acceptanceRequired 或依赖审核子任务，不能只写文字；未来提醒不能挂在已完成动作。交付物已经收到但不合格时，必须在 actions 中使用 review_task accepted:false；不能用 update_task 改详情来代替验收退回。若主事项尚未进入 pending_review，先在同一 actions 中完成对应交付/主事项，再按顺序调用 review_task。返回确认编号及 schedulePreview 的计算时刻，据此展示。专名先澄清；失败响应没有草稿编号。',
  commit_task_plan: '提交服务端当前草稿。简单事项（单个新事项、本人执行、明确未来时间、一次性、无联系人/委派/验收/外部动作）使用 confirmationMode=direct_instruction 并原样提供老板 userInstruction；先查重、内部预览后直接提交，不再追问确认。服务端再次核验原话、时间和范围，不符合返回 DIRECT_INSTRUCTION_NOT_ELIGIBLE 后回到预览确认，不能伪造 conversation。其他安排在展示后获老板“好/确认/安排吧”时用 conversation；仅主动网页确认用 account_page。只传确认编号、幂等编号、预期版本、确认来源和必要的原话，不复抄 plan。成功后必须回读。',
  update_task: '修改任务字段并联动相对提醒；先通过 preview_task_plan 预览变更并由老板确认。',
  complete_task: '记录完成并返回后继责任检查提示；前置未完成时拒绝，需验收的事项进入待验收。',
  review_task: '处理待验收事项。通过会关闭当前事项；交付物已经收到但不合格时必须调用本工具退回，不能用 update_task 写“退回”代替。退回必须写验收意见并提供返工交付时间，服务端会在原任务下创建返工子任务，整个变更一次确认、原子写入并回读。',
  abandon_task: '放弃事项及其子任务，关闭关联提醒并保留审计记录；这是破坏性状态变更，先预览并由老板确认。',
  delete_task: '将事项及其子任务移入垃圾箱，关闭关联提醒并保留同步删除记录；这是破坏性操作，先预览并由老板确认。',
  reorder_task_chain: '调整现有完整任务链的先后顺序，同时重建链内前置关系和同层排序；不接受不完整链、跨层级或分支依赖。',
  create_reminder: '为尚未完成的任务创建相对或固定提醒；已完成动作产生新责任时，提醒挂在未完成主事项或新建后继事项，不恢复旧动作。先预览并由老板确认，不创建 Agent 平台自动化。',
  resolve_reminder: '处理或延后提醒；先预览并确认，延后必须提供明确未来时刻。',
  get_memory: '读取当前账号的长期秘书记忆，不返回其他账号的信息。',
  save_memory: '保存已获老板确认的长期记忆，禁止存入密码、令牌或另建事项台账。',
  save_automatic_memory: '自动保存老板明确表达的低风险稳定偏好，不需要二次确认或预览。仅限 scheduling_habit 安排习惯、assistant_preference 助手偏好、preferred_name 常用称呼；需 memory:read 与 memory:write。必须提供完整用户原话 sourceText，content 只摘录其中的稳定偏好；原话含不要记忆、仅本次或敏感资料时不调用。不推断、不替换已有称呼、不保存任务台账。expectedVersion 使用最近工具结果的 personalization.version，尚未取得版本时用 get_context 读取，不能用任务 revision；还需稳定 idempotencyKey。只追加到现有个性化栏，成功后 get_memory 或 get_context 回读；冲突先重读，不能静默覆盖。',
  get_sync_status: '读取默认空间的云端修订号与历史校验点。',
  get_audit_records: '按事项、时间段和分页游标查询当前账号的操作审计记录。'
});

const TOOL_DEFINITIONS = Object.freeze(TOOL_NAMES.map((name) => ({
  name,
  title: name.replaceAll('_', ' '),
  description: DESCRIPTIONS[name],
  inputSchema: TOOL_SCHEMAS[name],
  domainMethod: DOMAIN_METHODS[name],
  write: WRITE_TOOLS.has(name),
  confirmationRequired: CONFIRMATION_REQUIRED_TOOLS.has(name),
  destructive: ['abandon_task', 'delete_task'].includes(name)
})));

module.exports = { TOOL_DEFINITIONS };
