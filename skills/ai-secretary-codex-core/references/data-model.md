# BossTodo V2 数据模型

## 单一事实源

BossTodo 的任务、联系人、提醒和进展是唯一事实源。To-do 展示完整事项，老板工作台从同一批任务派生老板下一步动作；两者不各自保存一份任务。

Codex 的理解、草稿和对话上下文不等于已落库。只有老板确认并且接口回读一致，才算安排成立。

## 已落地表

- `lists`：清单和顺序。
- `contacts`：姓名、称呼、关系、组织、岗位、职责与联系方式。
- `tasks`：标题、详情、详情清单、状态、父子关系、清单、时间、结果、负责人、验收状态和 Codex 待重排标记。
- `task_dependencies`：前置事项关系，防止循环依赖。
- `task_participants`：协作人和沟通对象。
- `task_reminders`：完整提醒包、触发状态、回执和交互草稿。
- `task_events`：进展、完成、验收、退回和提醒处理记录。
- `task_plan_confirmations`：确认凭证和安排指纹，用于幂等写入。

当前没有独立的动作节点、跟进节点、秘书历史或记忆表 API。不要在 Skill 或任务 payload 中假装这些表存在。

## 任务关系

- `parentTaskId`：子任务归属；主事项的最终结果保留在根任务。
- `dependencyIds` / `dependsOn`：前置事项；未完成前锁定后续事项。
- `detailMode: text|checklist`：详情的展示方式；清单项不是子任务。
- `ownerType: boss|contact`：责任关系；未指定时默认老板本人，联系人负责人必须有真实 `ownerContactId`。老板负责时 `ownerContactId` 为空，不保存无负责人类型。子任务默认同样归老板，移动层级不改变原责任人。
- `participantIds`：知情人、协作人或沟通对象，不等于负责人。

## 责任与验收

有执行子任务时，主事项通常由老板持有，表达老板最终要确认的业务结果。员工完成子任务不代表主事项完成；需要老板判断时，主事项进入 `pending_review`。退回修改在原任务树中形成返工，不创建重复主事项。

## 提醒包

每条提醒至少包含：

- `remindAt`：绝对提醒时刻。
- `kind`：`do`、`follow_up`、`waiting_reply`、`review`、`risk` 或 `meeting`。
- `message`：触发时秘书对老板说的话。
- `reason`：为什么此时提醒。
- `nextAction`：这次要拿到的结果。
- `suggestedFollowups`：稍后、已问或继续等待时的建议时间。

`dueAt` 是事项执行、交付或验收时间；`remindAt` 是叫老板行动的时间。活动日期未知时不能用 00:00 代替。

## 长期信息

当前只有 `contacts` 是可回读的长期资料入口。公司情况、个人偏好和工作习惯没有独立 V2 API 时，只能留在 Codex 当前上下文，不能声称已经更新全局记忆。

## 工作台派生

工作台按任务、提醒和状态计算：

- `mine`：老板需要亲自处理。
- `followup`：已委派，且存在已到期或临近 24 小时的 `follow_up` / `waiting_reply` 提醒，当前需要老板询问进度或拿结果。
- `review`：等待老板验收。
- `delegated`：已委派进行中，暂时不需要老板出手。
- `risk`：逾期、阻塞或待 Codex 重新安排，可与其他队列重叠。

处理工作台动作必须回写原任务或原提醒，并保留事件记录。
