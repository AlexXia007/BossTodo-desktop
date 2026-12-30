# BossTodo 任务与变更契约

实际请求合同见依赖 `references/api.md`；本文件保留业务建模约束，不重复维护 HTTP 示例。

## 读取与授权

MCP `get_context` 读取账号、默认空间和时间，`search_tasks` 查重，人员用 `search_contacts`。所有新建先内部 `preview_task_plan`。

简单本人一次性明确事项按 `direct_instruction` 和完整真实原话提交；其余展示后取得一次当前确认，使用 `conversation`。明确表示执行当前安排的编号“1”也是对话确认；仅选择联系人、日期或孤立数字不扩大范围。已授权修改和测试不得再询问“Run / ok”。

`draft/confirmed/written/cancelled` 分别表示未获授权、有效授权待提交、提交且回读一致、取消。预览不等于写入，不能虚报成功。

## 最小任务树

- 标题只写“对象 + 精确动作 + 事项”，默认不超过 8 个汉字，必要信息齐全时可以更长；时间词和“拿到结果”式废话收尾禁止进标题，背景与原话写入 `detail`，结果写入 `expectedResult`。预览后先运行 `python -X utf8 scripts/check_task_titles.py <plan.json>`。
- 未指定负责人时 `ownerType` 默认 `boss`；只在明确指派真实联系人时使用 `contact`。子任务和主任务分别确定责任，层级移动不改变负责人。
- 一个动作一个结果保持单任务；不要机械过度拆分。多个材料由同一人一次交付，用 `detailMode: checklist` 和 `detailItems`。
- 只有独立责任、时间、状态或依赖才建子任务；`parentKey` 指父任务，`dependsOn` 指真实前置 key。并行任务不虚设依赖。
- 主事项保存老板最终要取得的结果，有执行子任务时通常由老板持有。
- 纯验收不再另建审核子任务，使用 `acceptanceRequired`；中间审核后还有后续工作时才建独立审核节点，并避免主事项末尾重复验收。
- 老板最终查看或验收时间写入主事项 `dueAt`；员工交付时间写员工子任务。单纯交付前跟进只挂提醒，不建立额外子任务。

## 时间与提醒

- 时间模式互斥，point 仅 dueAt，range 仅 startAt/endAt。只有日期不编造午夜或会议时刻。
- 任务时间不等于提醒，必须回读真实提醒记录。
- 普通明确事项默认准时；精确会议默认会前 30 分钟和会前 5 分钟双提醒，用户自定义覆盖。相对提醒用 beforeMinutes，由程序计算；不补发过去时点。
- 每条提醒按当前 Schema 提供 kind、message、reason、nextAction。当前 MCP 只允许 `do/follow_up/waiting_reply/review`，不发送旧示例的 meeting/risk/suggestedFollowups。
- 已经收到交付物才用 review，尚未确认是否收到仍用 follow_up。老板自己检查用 do。
- 联系人必须真实唯一，字段名必须是 `relationType`；每位联系人是 plan.contacts 的一项，不使用旧本机联系人 POST。

## 已有事项与回读

使用 `update_task/complete_task/review_task/resolve_reminder` 等 MCP 工具或同计划 `actions`，保留原任务 ID。验收退回包含具体意见和 rework 时间；单条提醒处理只改目标，不动其他提醒。

新建后回读根任务、子任务、依赖、责任、提醒的数量与时间；改期确认相对提醒重算；失败、超时、版本冲突不冒报成功，不换编号重复创建。
