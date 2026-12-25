# BossTodo · Your Personal Secretary

## Tell it once. Your secretary keeps track.

**Our ambition is to make a great personal AI to-do app, so busy people can work with the calm of having a professional secretary.**

**我们的目标，是做好个人 AI Todo，让每个忙碌的人都能拥有职业秘书的从容。**

Client meetings, team handoffs, a quote someone promised, a proposal waiting for review: the tiring part is keeping every next step in your head while handling the work in front of you.

见客户、开会议、交代同事、等一份报价、审一版方案……真正让人累的，是做着眼前的事，心里还挂着一长串后续。

“When did they say it would be ready?” “Should I follow up now?” “What do I need before my next meeting?”

“他答应什么时候给我？”“这件事是不是该问一下了？”“下个会开始前，我还得准备什么？”

**Give that thread to BossTodo.** Tell an AI Agent you authorized what needs to happen. Your secretary helps organize people, timing and next steps. BossTodo stores the tasks, sends reminders and keeps follow-up on the same record.

**把这些牵挂，交给 BossTodo。** 通过你已授权的 AI Agent 说出安排，秘书理清负责人、时间和下一步；BossTodo 记住事项、按时提醒，把每次跟进和进展接在一起。

![BossTodo task workspace with a meeting, delegated work and a customer proposal / BossTodo 任务工作台：会议、委派事项和客户提案](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/01-workspace-meeting.png)

> **MIT licensed** · Current development source · [Install the secretary Skills and connect MCP](docs/AGENT-INSTALL.md) · [Product story and screenshot guide](docs/PRODUCT-STORY.md) · [Changelog / 更新日志](CHANGELOG.md)
>
> **MIT 开源** · 当前开发源码 · [安装秘书 Skills 与连接 MCP](docs/AGENT-INSTALL.md) · [完整演示与配图说明](docs/PRODUCT-STORY.md) · [中英双语更新日志](CHANGELOG.md)
>
> Product screenshots were recaptured from the current source on **2026-12-25**, using fictional records and a simulated timeline. The AI-dialogue images show previously recorded model-planning examples. The current installer candidate is `3.0.0-rc.1`; the public cloud still needs a protocol 3 upgrade.
>
> 产品截图已于 **2026-12-25** 用当前源码重新截取，采用虚构数据与模拟时间。AI 对话图片沿用此前记录的模型规划示例。当前安装包候选版本为 `3.0.0-rc.1`；公网云服务仍需升级到协议 3。

The Windows installer bundles two secretary Skills. To install them separately for an Agent, use the standalone Skills archive or follow the [Skill inventory](docs/SKILL-INVENTORY.md) and [setup guide](docs/AGENT-INSTALL.md).

Windows 安装包包含两份秘书 Skill。需要给 Agent 单独安装时，可使用独立 Skills 压缩包，或参考 [Skill 清单](docs/SKILL-INVENTORY.md)和[安装指南](docs/AGENT-INSTALL.md)。

## See today's work at a glance

## 打开以后，先看清今天的事

**Inbox, Today, Tomorrow, Recent 7 Days and All** stay visible. Status navigation starts collapsed and can be opened when needed. Add Yesterday, the day after tomorrow or a custom date range to the sidebar. Start with the work; narrow it down when you need to.

**收集箱、今天、明天、最近 7 天、全部**五个时间入口常驻。任务状态默认收起，需要时再展开；昨天、后天和自定天数也能加入导航。日常先看事情，需要时再细分筛选。

![Current BossTodo navigation with optional status, responsibility and date filters / 当前 BossTodo 导航：可选状态、责任和时间筛选](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/11-sidebar-options.png)

## A meeting in an hour? Leave time to prepare.

## 一小时后有会，秘书先替你留出准备时间

You say:

你只说：

> I have a customer proposal meeting in one hour.
>
> 一个小时以后我要开客户方案会。

For this fictional demonstration, the account preference is **10 minutes to prepare and 3 minutes to get ready to join**. At a simulated 14:00, the example meeting is at 15:00:

在这个虚构演示中，账号偏好是**会前 10 分钟准备、3 分钟入场**。模拟时间为 14:00 时，会议安排在 15:00：

| Time | Secretary's prompt |
|---|---|
| 14:50 | Review the proposal and meeting preparation. |
| 14:57 | The meeting starts in three minutes; get ready to join. |
| 15:00 | Customer proposal meeting. |

| 时间 | 秘书提醒 |
|---|---|
| 14:50 | 检查客户方案和参会准备。 |
| 14:57 | 会议还有三分钟开始，准备入场。 |
| 15:00 | 参加客户方案会。 |

![Previously recorded AI planning example for a meeting one hour from now / 先前记录的 AI 会议规划示例：一小时后开会](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-story-2026-12-21/meeting-ai-dialog.png)

![Current task detail showing the meeting and its two reminders / 当前会议事项及两条提醒详情](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/02-meeting-reminders.png)

When the reminder arrives, the meeting name, material and next action are right there.

提醒出现时，会议名称、材料和当前该做什么都在眼前。

![Current pre-meeting preparation reminder / 当前会前准备提醒](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/06-meeting-alert.png)

*The 10/3-minute timing comes from this demo account's stated preference, not a universal default. You can set your own lead time.*

*10/3 分钟来自本次演示账号的个人习惯，不是产品统一默认值。你可以设置自己的提醒节奏。*

## Delegate the work. Keep the follow-up.

## 交代给同事的事，也记得什么时候跟进

> Wang is preparing the customer proposal. I need it by 5 p.m. tomorrow. Remind me to check progress before it is due.
>
> 小王负责客户方案，明天下午五点前给我，交之前提醒我确认一下进度。

One record ties together who is doing the work, when it is due and when you should check in. In this example, the secretary suggests a reminder an hour before the deadline, leaving time to react to a delay.

同一件事里记录负责人、交付时间和你的跟进时间。这个例子中，秘书建议在截止前一小时提醒，给可能的延误留出处理余量。

![Current follow-up reminder to check on a delegated customer proposal / 当前客户方案委派跟进提醒](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/07-follow-up.png)

Asked already, but still waiting? Choose **“Contacted, waiting for reply”**, pick when to check again, and add a note if useful.

问过了，对方还没给结果？点 **“已联系，等回复”**，选择下次查看时间；有需要，再补一句进展。

![Current follow-up form for setting the next reply check / 当前设置下次查看回复时间的跟进表单](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/08-waiting-reply.png)

**After “I followed up,” there is still a next time to check.** This demo selected 30 minutes; readback confirmed that the reply check belongs to the original task.

**说了“我问过了”之后，也能记下“什么时候再看”。** 本次演示选择 30 分钟后；回读确认下一次查看回复仍挂在原事项上。

When a deliverable arrives, review it. If it needs changes, keep the feedback and next deadline on the same task.

收到交付后，接着验收；需要修改，就把意见和下次交付时间留在原任务里。

## Plan the week as connected steps

## 把这一周的工作按步骤排开

> Finish the customer proposal this week: I gather requirements, Wang prepares the quote, and Li prepares the deck. I review both before presenting to the customer.
>
> 这周完成客户提案：我先收需求，小王做报价，小李做演示稿；两份材料齐了我审定，审定后再向客户汇报。

The quote and deck can happen in parallel; review waits for both, and the presentation waits for review. **See the tasks, owners, reminders and dependencies together.**

报价和演示稿可以并行，审定要等两份材料，汇报又要等审定。**任务、负责人、提醒和先后关系放在一起看。**

![Current project plan with task owners, reminders and dependencies / 当前客户项目计划：负责人、提醒和依赖关系](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/03-project-plan.png)

Switch from a task list to a calendar to see meetings, deliverables and your own work together.

从任务列表切到日历，把会议、交付和自己的工作放在一起查看。

![Current BossTodo calendar with meetings, deliverables and project work / 当前 BossTodo 日历：会议、交付与项目事项](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/04-calendar.png)

## Let the follow-up run in the background

## 有人惦记后续，眼前更能专注

Focus time, elapsed-time tracking, mini mode and immersive mode help you bring your attention back to the work in front of you.

番茄专注、正计时、迷你模式和沉浸模式，陪你把注意力放回眼前的工作。

![Current BossTodo focus timer / 当前 BossTodo 专注计时器](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/05-focus.png)

## Set how your secretary works with you

## 设置秘书如何配合你

Choose how early meetings should be flagged and how you prefer replies to start. You can say, **“Remember this: remind me 10 minutes and 2 minutes before meetings.”** Add “just this time, do not remember” when you do not want a one-off instruction saved as a preference.

会议希望提前多久提醒、回复想先听时间还是结论，都可以设置。也可以说：**“请记住：以后会议提前 10 分钟和 2 分钟提醒。”** 如果只是本次有效，就说“仅本次，不要记住”。

**Show “Me” in the interface and “Xia” in the conversation.** The local interface label and the name the secretary uses are separate settings.

**界面上显示“我”，秘书对话里称呼你“夏总”。** 界面显示名称与秘书称呼分开设置。

![Current settings with independent interface label and secretary name / 当前秘书设置：界面显示名称和秘书称呼分开配置](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/10-personalization.png)

The current source passes preferences through BossTodo MCP results. Using them requires a compatible service, a connected Agent and memory-read authorization; the desktop app does not run its own language model.

当前源码会通过 BossTodo MCP 工具结果传递个性化配置。实际使用还需要兼容服务、已连接的 Agent 和记忆读取权限；桌面应用本身不内置大模型。

## Built for people who move work forward

## 给需要亲自推进事情的人

- **Independent professionals** keeping track of clients, documents, meetings and promises.
- **Business people** coordinating preparation, delivery, follow-up and review.
- **Small-team leads** delegating work while keeping sight of decisions and key milestones.

- **独立专业人士**：管理客户、材料、会面和各种承诺。
- **商务人士**：衔接会议准备、交付、跟进和验收。
- **小团队负责人**：安排团队工作，同时看清自己需要判断的关键节点。

**Keep your attention for judgment, communication and meaningful work. Let your secretary keep track of what comes next.**

**把精力留给判断、沟通和创造价值。把“别忘了”，交给秘书。**

## What is included today

## 当前版本包含什么

The intended secretary experience combines an **AI Agent you authorize, the BossTodo desktop client and a compatible cloud/MCP service**. The Agent interprets your request; BossTodo stores tasks, runs desktop reminders and records progress. The client does not include an AI model, read chats or email automatically, or contact people on your behalf.

完整秘书体验由**已授权的 AI Agent、BossTodo 桌面客户端和兼容的云端/MCP 服务**配合完成。Agent 理解交代；BossTodo 保存事项、运行桌面提醒并记录进展。客户端不内置 AI 模型，不会自动读取聊天或邮件，也不会替你联系人。

This public repository includes the desktop client, two secretary Skills, the MCP tool contract and setup guides. Team workspaces, shared task lists and full screenshot/chat handoff remain in development.

当前公开仓库提供桌面端、两份秘书 Skill、MCP 工具合同和安装说明。团队空间、共享清单和完整截图/聊天交办闭环仍在开发中。

The current development source uses sync protocol 3 and needs a matching service. The historical `3.0.0-dev.2` installer uses protocol 2. Updating the source does not update the installer or public cloud. See the [service compatibility status](docs/AGENT-INSTALL.md#current-public-service-status).

当前开发源码使用同步协议 3，需要配套服务；历史 `3.0.0-dev.2` 安装包使用协议 2。更新源码不代表安装包或公网服务已更新。请查看[服务兼容状态](docs/AGENT-INSTALL.md#current-public-service-status)。

The [AI secretary Skill](skills/ai-secretary-codex-core/SKILL.md) handles interpretation and planning; [BossTodo MCP](skills/bosstodo-mcp/SKILL.md) handles connections and task operations. Install the full Skills from source or the standalone archive, then configure MCP and verify `get_context`.

[ai-secretary-codex-core](skills/ai-secretary-codex-core/SKILL.md) 负责理解和安排，[bosstodo-mcp](skills/bosstodo-mcp/SKILL.md) 负责连接与事项操作。可从源码或独立压缩包安装完整 Skill，再配置 MCP 并验证 `get_context`。

See the [three recorded AI planning examples and screenshot guide](docs/PRODUCT-STORY.md); review version changes in the [bilingual changelog](CHANGELOG.md).

查看[三组历史 AI 规划示例和截图说明](docs/PRODUCT-STORY.md)；版本迭代记录见[中英双语更新日志](CHANGELOG.md)。

## Development

## 本地开发

Requirements: Node.js 22.12 or newer and npm. Electron native modules may require Python and a platform C/C++ toolchain.

环境要求：Node.js 22.12 或更新版本、npm。Electron 原生模块可能还需要 Python 和平台对应的 C/C++ 工具链。

```sh
git clone https://github.com/AlexXia007/BossTodo-desktop.git
cd BossTodo-desktop
npm ci
npm run build:renderer
npm test
npm run dev
```

Windows isolated development: run `pwsh -NoProfile -File scripts/start-local.ps1`. It uses a separate development data directory.

Windows 隔离开发：运行 `pwsh -NoProfile -File scripts/start-local.ps1`，使用独立开发资料目录。

## Open source and credits

## 开源与致谢

BossTodo builds on historical code from [gusibi/MoliTodo](https://github.com/gusibi/MoliTodo). We preserve its copyright and MIT license notices while developing BossTodo independently; this project does not check for or synchronize upstream updates.

BossTodo 基于 [gusibi/MoliTodo](https://github.com/gusibi/MoliTodo) 的历史代码开发，保留原版权及 MIT 许可声明；之后按自己的产品方向独立开发，不检查或同步上游更新。

Released under the [MIT License](LICENSE). See also [NOTICE](NOTICE), [third-party notices](THIRD_PARTY_NOTICES.md) and [source attribution](docs/UPSTREAM.md).

本项目采用 [MIT 许可证](LICENSE)。另见 [NOTICE](NOTICE)、[第三方素材说明](THIRD_PARTY_NOTICES.md)和[来源说明](docs/UPSTREAM.md)。
