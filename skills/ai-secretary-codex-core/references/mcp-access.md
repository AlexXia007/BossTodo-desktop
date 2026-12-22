# BossTodo MCP 依赖

Agent 统一使用远程 MCP。秘书判断在 Codex 中完成；BossTodo 负责同一账号的业务数据和确定性提醒，不提供第二套秘书台账。

## 连接与合同

先读依赖 `bosstodo-mcp` 及其 `bosstodo-mcp/references/agent-access.md`、`bosstodo-mcp/references/api.md`。读取环境中的 MCP 地址和 Token，检查工具挂载，再只读 `get_context`。缺失时只报告具体缺口，不降级到本机 HTTP、CLI 或数据库。

## 办理顺序

1. `search_tasks` 查重，涉及人再 `search_contacts`，必要时 `get_memory`。
2. `preview_task_plan`，使用实际返回的 `confirmationId/expectedVersion/schedulePreview`。
3. 简单新事项按 `direct_instruction` 原话授权；其余当前预览得到“好”或明确执行选项“1”后，按 `conversation` 提交。不要重复索要确认。
4. `commit_task_plan` 或对应变更工具执行一次；沿用稳定幂等键。
5. 写后回读，逐一核验任务、负责人、时间、提醒和状态。失败只说尚未完成。

本机 `/api/health` 和 `/api/docs` 仅用于桌面开发诊断，不能作为 Agent 事项入口，也不能证明 MCP 已连接。没有秘书分析、动作节点、旧跟进节点或独立秘书历史路由。

自动记忆单独走 `save_automatic_memory`，不套任务预览流程；仅处理三类已允许的稳定偏好，带完整原话、个性化版本和幂等编号，再回读。普通 `save_memory` 继续预览确认。分类、拒绝记忆和失败处理见 `references/memory-database.md`。
