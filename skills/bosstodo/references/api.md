# MCP 业务合同

实际输入以当前服务的 `tools/list` 为准。Agent 只调用已挂载的 BossTodo MCP，不调用本机 HTTP 或直接操作数据库。

## 查询

- `get_context`：账号、默认空间、权限、时区、当前本地日期时间与秘书个性化上下文。
- `search_tasks`：关键词、状态、分页；返回任务、版本、父子关系、前置和真实提醒。
- `search_contacts`：姓名、昵称、组织关键词，核对唯一联系人。
- `get_memory`：按 key 或关键词读取已授权记忆。
- `get_sync_status/get_audit_records`：同步与审计，不替代任务回读。

## 新计划结构

`preview_task_plan({plan})` 的 plan 使用 `contacts/tasks/actions`，不使用旧的 `mainTask/subtasks/source` HTTP 请求体。


```json
{
  "plan": {
    "contacts": [],
    "tasks": [{
      "key": "report",
      "title": "交报告",
      "ownerType": "boss",
      "scheduleMode": "point",
      "dueAt": "2026-11-25T15:00:00+08:00",
      "reminders": [{
        "beforeMinutes": 0,
        "kind": "do",
        "message": "提醒您交报告",
        "reason": "准时提醒",
        "nextAction": "交报告"
      }]
    }],
    "actions": []
  }
}
```

- 主任务没有 `parentKey`；子任务用 `parentKey` 引用同计划父任务 key，前置用 `dependsOn`。已有变更放 `actions`。
- 联系人每人有唯一 `key/name/relationType`；修改已有联系人再提供真实 `id`。同计划可引用联系人 key，计划外只能用回读真实 ID。
- `ownerType` 仅为 `boss` 或 `contact`，省略时默认 `boss`。`contact` 必须有真实联系人；不能把姓名或自造 ID 充当负责人。修改标题、时间、状态而未传负责人字段时保留原责任关系。
- 时间模式互斥：`none` 无时间；`date` 仅 dueAt 为 YYYY-MM-DD；`point` 仅 dueAt 为带时区时间点；`range` 仅 startAt/endAt，dueAt 省略或 null。
- 提醒用 `beforeMinutes` 或 `remindAt` 二选一。当前 kind 为 `do/follow_up/waiting_reply/review`；会议准备与入场使用 do。默认会议两条分别 30、5，由服务端 `schedulePreview` 计算，不创建已过时点。
- `message/reason/nextAction` 说明提醒用途；不要传当前合同不支持的 `suggestedFollowups` 或 `meeting/risk` 枚举。

## 提交与授权

1. 先成功 `search_tasks`，再预览。修订使用真实 `replacesConfirmationId`。
2. 简单事项原话授权使用 `commit_task_plan` 的 `direct_instruction` 和完整真实 `userInstruction`。复杂预览已获“好”或明确执行选项“1”时用 `conversation`；不再重复确认或要求网页。身份、时间等局部选择不扩大作用域。
3. 提交传服务端返回的 `confirmationId/expectedVersion` 及稳定 `idempotencyKey`，通常省略 plan，避免重新抄写导致哈希变化。
4. `code: OK` 和 `data.verified: true` 后，再 `search_tasks` 回读核对。没有业务写入则不得报告成功。

## 已有变更

- `update_task/complete_task/review_task/abandon_task/delete_task/reorder_task_chain` 分别修改、完成、验收、放弃、删除和重排，不以新建替代更新。
- 单变更先 `preview_task_plan({plan:{mutation:{tool,input}}})`，再使用同一工具及元数据执行。关联多变更放 plan.actions，一次确认、原子提交。
- `review_task` 退回用 `accepted:false`、具体 note 和含 dueAt 的 rework，留在原树。
- `create_reminder/resolve_reminder` 操作指定任务或提醒。延后提供未来 followupAt；不把一条提醒的处理应用到其他提醒。
- `save_memory` 先预览 mutation，授权后保存并 `get_memory` 回读。

## 自动记忆

`save_automatic_memory` 独立于任务计划，仅自动追加一条低风险稳定偏好；不传确认编号，不调用计划预览，也不能放进 `actions`。必须同时有 `memory:read` 和 `memory:write`。

```json
{
  "memoryType": "assistant_preference",
  "content": "以后回答尽量简短",
  "sourceText": "以后回答尽量简短",
  "idempotencyKey": "stable-preference-operation-id",
  "expectedVersion": 0
}
```

- `memoryType` 仅 `scheduling_habit/assistant_preference/preferred_name`，对应 `secretary.personalization` 的 `schedulingHabits/assistantSettings/preferredName`。`preferredName` 是秘书对用户的称呼，限一行 24 字；与本机界面显示名称独立，不是用户真实姓名。
- `content` 为用户原话中的完整稳定偏好，1–320 字；`sourceText` 保留用户完整表达及其限制，最多 1000 字，不杜撰来源。用户拒绝或仅本次不调用；敏感资料和一次性任务不入库。
- `expectedVersion` 来自最近工具结果的 `personalization.version` 或该记忆内容的 `version`，未取得时才调用 `get_context` 查询，不是空间任务修订号。只追加目标栏，不清空其他栏；相同内容去重。
- 成功需 `code: OK/data.verified: true`，返回 `version/deduplicated/personalization/memory`；不声称用户做过对话确认。再通过 `get_memory` 或 `get_context` 回读。
- 相同请求重试沿用幂等编号及全部参数；内容变化后不能复用编号。`PERSONALIZATION_CONFLICT` 重新读取，`MEMORY_REVIEW_REQUIRED` 转普通预览确认，`PERSONALIZATION_TOO_LONG` 不自动压缩或覆盖原资料。

## 结果与异常

统一返回 `code/message/data/auditId`。有记忆读取权限时，程序在每个业务工具的 `data.personalization` 中附带最新账号偏好与服务端 `policy`；已完成授权检查后发生业务错误时，在结果顶层附带 `personalization`，原错误 `data` 保持不变。无需为了加载偏好额外调用 `get_context`；没有偏好读取权限时不返回该字段。这是 MCP 结果上下文，不等于外部 Agent 的每次模型请求都会自动注入。

预览的 `written:false` 不等于完成；失败或超时不冒报。重试保持原参数，冲突先回读，不覆盖新版本。Token 只用于 MCP 连接授权，不出现在正文、文件或日志。
