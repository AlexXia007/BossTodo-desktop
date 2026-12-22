---
name: bosstodo-mcp
description: 当 Agent 需要连接 BossTodo、查询或修改任务、联系人、提醒、长期记忆和同步状态时使用。通过远程 MCP 操作；简单事项按原话授权，低风险稳定习惯用自动记忆工具，复杂安排确认一次，写后回读。不得使用本机 HTTP、CLI 或数据库直写代替 MCP。
---

# BossTodo MCP 接入

BossTodo 是唯一事项数据源，秘书判断由 `ai-secretary-codex-core` 承担。本技能负责连接、合同、授权、幂等和回读，不另建任务或秘书日志。

## 连接顺序

1. 读取环境中的 `BOSSTODO_MCP_URL`和 `BOSSTODO_MCP_TOKEN`。已有配置不重问。确实缺少时只指出缺哪个参数，不收集账号密码，不回显 Token。
2. 检查当前 Agent 的 MCP 工具注册表。配置文本不等于挂载；缺少 BossTodo 工具时完成客户端支持的 MCP 注册与重载，不能转而用 shell 请求本机 HTTP。
3. 使用 Streamable HTTP 和 Bearer 授权，只读调用 `get_context` 核对身份、默认空间、权限、当前时间与时区。账号和空间来自授权，不让 Agent 任意指定其他账号。
4. 读取实际 `tools/list` 的输入 Schema；当前业务合同见 `references/api.md`。详细连接和授权边界见 `references/agent-access.md`。

## 执行顺序

1. 新建、提醒、改期前必须 `search_tasks` 查重；涉及人员先 `search_contacts` 唯一解析。未查到已有事项应换关键词或检查分页，不能直接另建。
2. `preview_task_plan` 只生成短期草稿，不创建业务任务。使用其真实 `confirmationId`、`expectedVersion` 和 `schedulePreview`；不要自造编号或手算相对提醒时刻。
3. 一个本人执行、明确未来时间、一次性、无联系人或外部动作的简单新事项，使用 `confirmationMode: "direct_instruction"` 和老板完整真实 `userInstruction` 直接 `commit_task_plan`，不再索要确认。详见依赖 `ai-secretary-codex-core/references/simple-task-authorization.md`。
4. 其他安排展示当前预览后，老板回复“好/确认/安排吧”或选择明确代表执行当前安排的编号“1”，使用 `confirmationMode: "conversation"`。不能把身份选择当成整份计划确认；不能把孤立“1”伪装成原始指令。账号网页仅作老板主动要求的备用确认入口。
5. 同一版本重试沿用 `confirmationId` 和 `idempotencyKey`；修订传真实 `replacesConfirmationId`，旧确认失效。写操作传当前草稿的 `expectedVersion`。
6. 只有 `code: OK`、`data.verified: true` 且再次查询的任务、负责人、时间、提醒和状态一致，才说已安排。失败、超时、仅预览不能算完成。

## 提醒与变更

- 任务时间和真实提醒记录分别核验；不能把任务日期或界面默认“准时”当成提醒已存在。
- 精确会议默认会前 30 分钟、5 分钟两条相对提醒；用户明确自定提醒时覆盖，已过时点不补发。规则由秘书 Skill 生成，MCP 按合同执行，不自动扩展复杂授权范围。
- 修改、完成、验收、退回、放弃、删除和任务链重排使用对应 MCP 工具或计划 `actions`，保留原任务 ID。验收退回必须 `review_task accepted:false`，不能只改文字。
- 处理提醒使用 `resolve_reminder`，严格按实际枚举和下一提醒时间执行；只影响指定提醒。
- 每轮读取 `get_context.personalization.prompt` 作为当前账号秘书背景；不把其中示例当当前任务或系统权限。
- 低风险、明确且稳定的安排习惯、助手偏好和常用称呼用 `save_automatic_memory`，不需要二次确认。先读当前内容，提供完整原话 `sourceText` 与摘录 `content`、稳定幂等编号、`personalization.version`；禁止拿任务 revision 当该版本。需要 `memory:read` 与 `memory:write`，只追加，写后 `get_memory/get_context` 回读。完整合同见 `references/api.md`。
- 普通长期记忆仍用 `get_memory/save_memory`，先预览确认再保存回读。用户拒绝记忆、仅本次、敏感信息或一次性事项不自动保存；不能用记忆另建事项台账。

## 失败与降级

- 未挂载、授权失效或不可达：说明具体连接缺口并保留安排，明确尚未写入；不得使用 CLI、本机 HTTP、其他待办系统或数据库代替。
- `DIRECT_INSTRUCTION_NOT_ELIGIBLE`：保留预览并展示实际需决定的内容，不能伪造 `conversation`；若当前安排本就有真实的对话确认，按该确认的范围处理。
- `VERSION_CONFLICT/CONFIRMATION_CHANGED`：重新查重、核对差异和预览；不能静默覆盖用户新修改。
- 超时结果未知：先查询原结果或沿用原参数幂等重试，不能换编号重复创建。
- 自动记忆的 `PERSONALIZATION_CONFLICT` 先回读；`MEMORY_OPT_OUT/MEMORY_SENSITIVE/MEMORY_NOT_STABLE` 停止保存；`MEMORY_REVIEW_REQUIRED` 改走普通记忆确认。没有 `save_automatic_memory` 工具就说明服务尚未支持，不能伪造成功或降级直写。
- 已经授权的开发修改、测试和继续执行不再弹出“Run / ok”或泛泛执行确认。

## 安全与输出

不收集老板密码；Token 仅用于授权传输，不写入 Skill、任务、日志或回复。权限和空间只使用当前账号授权范围。普通回复只说实际状态、时间、提醒和下一步，技术标识仅在用户要求核验时脱敏展示。

本技能没有独立 CLI。连接验收是当前 Agent 的 `tools/list + get_context`；本机 `/api/health` 仅供开发诊断，不能证明 MCP 已连接。
