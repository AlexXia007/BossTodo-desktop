# BossTodo · AI 时代的待办清单

**简体中文** · [English](README.en.md)

**让你每天用的 AI，成为记得跟进的私人秘书。**

> “明天下午五点小王交方案。四点提醒我问进度，收到后我来审。”

把这句话交给 **Codex、Claude Code、WorkBuddy** 等兼容的 AI 助手。助手通过 MCP 把负责人、交付时间和提醒记进 BossTodo。明天四点，桌面提醒你找小王。要是他说“再等半小时”，点一下「已联系，等回复」，四点半再提醒，前面的进展都留在同一件事里。

[下载 Windows x64 正式版](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.7/BossTodo.Setup.3.0.7.exe) · [下载 AI 秘书 Skill](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.7/BossTodo-Skills-3.0.7.zip) · [接入指南](docs/AGENT-INSTALL.md) · [更新日志](CHANGELOG.md)

![BossTodo 工作台：今天的会议、委派和客户提案](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/01-workspace-meeting.png)

## 用你习惯的 AI 交办第一件事

1. **登录 BossTodo。** 只用本地清单可以跳过登录。要让 AI 读写你的事项，在「更多设置 → 账号中心 → 云端同步」登录或注册。
2. **复制给常用 AI。** 在「账号中心 → AI 秘书」或[网页中心](https://ai.zhongcaowa.cn/bosstodo/account/agents)点击「一键复制给 AI」，再把内容粘贴给助手。首次安装会直接引导你完成这一步。
3. **等它连接，试一句话。** 助手会安装唯一的 [BossTodo AI 秘书 Skill](skills/bosstodo/SKILL.md)，用一次性配对完成接入，再通过 MCP 办理和回读事项。每个助手可以独立命名、调整权限、重新配对或断开，无需手动管理密钥。连接后说：“一小时后开会，提前十分钟提醒我准备。”

接入条件是客户端支持远程 MCP（Streamable HTTP）和 Bearer 授权。配对凭证只能使用一次，10 分钟内有效；持续授权由助手保存在受保护配置中。能否自动安装取决于客户端版本和本机权限，不支持时可使用[手动安装](docs/AGENT-INSTALL.md)。**你可以换助手，事项和跟进记录仍在同一个 BossTodo 账号里。**

## 打开以后，先看清今天的事

**收集箱、今天、明天、最近 7 天、全部**五个时间入口常驻。任务状态默认收起，需要时再展开；昨天、后天和自定天数也能加入导航。日常先看事情，需要时再细分筛选。

![当前 BossTodo 导航：可选状态、责任和时间筛选](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/11-sidebar-options.png)

## 一小时后有会，秘书先替你留出准备时间

你只说：

> 一个小时以后我要开客户方案会。

在这个虚构演示中，账号偏好是**会前 10 分钟准备、3 分钟入场**。模拟时间为 14:00 时，会议安排在 15:00：

| 时间 | 秘书提醒 |
|---|---|
| 14:50 | 检查客户方案和参会准备。 |
| 14:57 | 会议还有三分钟开始，准备入场。 |
| 15:00 | 参加客户方案会。 |

![先前记录的 AI 会议规划示例：一小时后开会](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-story-2026-12-21/meeting-ai-dialog.png)

![当前会议事项及两条提醒详情](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/02-meeting-reminders.png)

提醒出现时，会议名称、材料和当前该做什么都在眼前。

![当前会前准备提醒](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/06-meeting-alert.png)

*10/3 分钟来自本次演示账号的个人习惯，不是产品统一默认值。你可以设置自己的提醒节奏。*

## 交代给同事的事，也记得什么时候跟进

> 小王负责客户方案，明天下午五点前给我，交之前提醒我确认一下进度。

同一件事里记录负责人、交付时间和你的跟进时间。这个例子中，秘书建议在截止前一小时提醒，给可能的延误留出处理余量。

![当前客户方案委派跟进提醒](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/07-follow-up.png)

问过了，对方还没给结果？点 **“已联系，等回复”**，选择下次查看时间；有需要，再补一句进展。

![当前设置下次查看回复时间的跟进表单](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/08-waiting-reply.png)

**16:00 问过，16:30 再看。** 下一条提醒和刚才的联系记录都在原事项上。

![原事项保留联系记录和下次查看回复的时间](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/09-follow-up-history.png)

收到交付后，接着验收；需要修改，就把意见和下次交付时间留在原任务里。

## 把这一周的工作按步骤排开

> 这周完成客户提案：我先收需求，小王做报价，小李做演示稿；两份材料齐了我审定，审定后再向客户汇报。

报价和演示稿可以并行，审定要等两份材料，汇报又要等审定。**任务、负责人、提醒和先后关系放在一起看。**

![当前客户项目计划：负责人、提醒和依赖关系](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/03-project-plan.png)

从任务列表切到日历，把会议、交付和自己的工作放在一起查看。

![当前 BossTodo 日历：会议、交付与项目事项](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/04-calendar.png)

## 有人惦记后续，眼前更能专注

番茄专注、正计时、迷你模式和沉浸模式，陪你把注意力放回眼前的工作。

![当前 BossTodo 专注计时器](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/05-focus.png)

## 设置秘书如何配合你

会议希望提前多久提醒、回复想先听时间还是结论，都可以设置。也可以说：**“请记住：以后会议提前 10 分钟和 2 分钟提醒。”** 如果只是本次有效，就说“仅本次，不要记住”。

**界面上显示“我”，秘书对话里称呼你“夏总”。** 界面显示名称与秘书称呼分开设置。

![当前秘书设置：界面显示名称和秘书称呼分开配置](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/10-personalization.png)

当前源码会通过 BossTodo MCP 工具结果传递个性化配置。实际使用还需要兼容服务、已连接的 Agent 和记忆读取权限；桌面应用本身不内置大模型。

## 给需要亲自推进事情的人

- **独立专业人士**：管理客户、材料、会面和各种承诺。
- **商务人士**：衔接会议准备、交付、跟进和验收。
- **小团队负责人**：安排团队工作，同时看清自己需要判断的关键节点。

**把精力留给判断、沟通和创造价值。把“别忘了”，交给秘书。**

## 开源范围

本仓库包含桌面端、唯一的 AI 秘书 Skill、公开的同步合同，以及可自行部署的云服务（`cloud/`）。AI 由你授权的助手提供。BossTodo 不会自动读取聊天、邮件或替你联系同事。团队共享清单和完整的截图交办流程仍在开发中。

界面图拍摄于 2026 年 12 月 25 日，使用虚构资料和模拟时间。对话图来自已记录的模型规划示例。参见[完整演示](docs/PRODUCT-STORY.md)和 [Skill 文件清单](docs/SKILL-INVENTORY.md)。

## 云服务

`cloud/` 是与桌面端配套的开源云服务，包含账号与登录、PostgreSQL 同步、Agent MCP、云端提醒和管理后台。它与 [ai.zhongcaowa.cn/bosstodo](https://ai.zhongcaowa.cn/bosstodo) 线上服务使用同一套代码，可以自行部署。

```sh
cd cloud
npm ci
npm --prefix admin-ui ci
npm run build:admin
docker compose -f docker-compose.local.yml up -d --build
```

本地入口、环境变量和部署说明见 [cloud/README.md](cloud/README.md)。仓库不包含任何生产凭据。

## 本地开发

需要 Node.js 22.12 或更高版本及 npm。编译原生模块可能还需要 Python 和 C/C++ 工具链。

```sh
git clone https://github.com/AlexXia007/BossTodo-desktop.git
cd BossTodo-desktop
npm ci
npm run build:renderer
npm test
npm run dev
```

Windows 可用 `pwsh -NoProfile -File scripts/start-local.ps1` 在独立数据目录运行。

## 开源与致谢

BossTodo 基于 [gusibi/MoliTodo](https://github.com/gusibi/MoliTodo) 的历史代码独立开发，保留原版权与 [MIT 许可证](LICENSE)，不检查或同步上游更新。参见 [NOTICE](NOTICE)、[第三方素材说明](THIRD_PARTY_NOTICES.md)和[来源说明](docs/UPSTREAM.md)。
