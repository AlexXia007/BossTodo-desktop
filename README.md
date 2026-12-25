# BossTodo · 你的超级秘书

## 你交代一句，秘书惦记到底。

**我们想做最好用的个人 AI Todo，让每个忙碌的人，都拥有职业秘书的从容。**

见客户、开会议、交代同事、等一份报价、审一版方案……真正让人累的，是做着眼前的事，心里还挂着一长串后续。

“他答应什么时候给我？”“这件事是不是该问一下了？”“下个会开始前，我还得准备什么？”

**把这些牵挂，交给 BossTodo。** 通过你已授权的 AI Agent 说出安排，秘书理清负责人、时间和下一步；BossTodo 记住事项、按时提醒，把每次跟进和进展接在一起。

![BossTodo真实演示工作台：会议、委派事项和客户提案集中查看](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/01-workspace-meeting.png)

> **MIT 开源** · 当前开发源码 · [安装秘书 Skills 与连接 MCP](docs/AGENT-INSTALL.md) · [完整演示与配图说明](docs/PRODUCT-STORY.md)
>
> 产品截图已于 **2026-12-25** 用当前源码重新运行截取。以下均为虚构数据，使用模拟日期；AI 对话图沿用此前实际模型规划记录。现有 `3.0.0-dev.2` 安装包是历史版本，新源码功能尚未重新打包。

Windows 安装包包含两份秘书 Skill。给 Agent 单独部署可下载 Skills 压缩包，或按 [Skill 清单](docs/SKILL-INVENTORY.md)和[安装指南](docs/AGENT-INSTALL.md)操作。

## 打开以后，先看清今天的事

**收集箱、今天、明天、最近 7 天、全部**，五个时间入口常驻。任务状态默认收起，需要时再展开；昨天、后天和自定天数也能加入导航。日常先看事情，细分时再筛选。

![当前版本的自定义导航：可选任务状态、责任视图和时间快捷入口](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/11-sidebar-options.png)

## 一小时后有会，秘书先替你留出准备时间

你只说：

> 一个小时以后我要开客户方案会。

秘书记得你的会议习惯——提前 **10 分钟准备，3 分钟入场**。演示时间是 14:00，它给出的安排是：

| 时间 | 秘书替你惦记的事 |
| --- | --- |
| 14:50 | 检查客户方案和参会准备，给自己留一点余量。 |
| 14:57 | 会议即将开始，准备入场。 |
| 15:00 | 参加客户方案会。 |

![实际AI规划回复：把一小时后开会换算为15点会议、14点50分准备和14点57分入场](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-story-2026-12-21/meeting-ai-dialog.png)

提醒出现时，会议名称、材料和当前该做什么都在眼前。

![真实会前提醒：客户方案、准备目标与操作按钮](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/06-meeting-alert.png)

*10/3 分钟是本次演示账号预先确认的个人习惯。你也可以指定会前 30、15 分钟等节奏，AI 按你的习惯安排。*

## 交代给同事的事，替你记着什么时候该问一句

> 小王负责客户方案，明天下午五点前给我，交之前提醒我确认一下进度。

谁来做、什么时候交、你什么时候跟进，放在同一件事里。这个例子中，AI 建议交付前一小时提醒你确认进度，给可能的调整留出时间。

![真实跟进提醒：确认小王的交付进度，留出处理延误的余量](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/07-follow-up.png)

问过了，对方还没给结果？点 **“已联系，等回复”**，选下次什么时候看回复；有需要，再补一句进展。

![实际等待回复界面：记录跟进情况，安排下一次提醒](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/08-waiting-reply.png)

**“我问过了”之后，还有人替你记得“什么时候再看”。** 本次演示选择 30 分钟后，回读确认原事项保留了联系记录，并排上下一次等待回复提醒。

收到交付后，接着验收；需要修改，就把意见和下一次交付安排留在原任务里。事情走到哪一步，回头看得清。

## 计划模式，把“这一周怎么推进”摊开看

> 这周完成客户提案：我先收需求，小王做报价，小李做演示稿；两份材料齐了我审定，审定后再向客户汇报。

复杂的事，难在衔接。报价和演示稿可以并行，审定要等两份材料，客户汇报又要等审定。

**任务节点、负责人、提醒和先后关系，放到一张时间线上。** 你看得见整件事，也找得到现在该推进的那一步。

![真实计划视图：客户提案的负责人、提醒标记、交付节点和前置依赖](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/03-project-plan.png)

从一天切到一周，会议、交付和自己的工作也能放进日历一起看。

![BossTodo日历：会议、交付和项目日程一起查看](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/04-calendar.png)

## 后续有人惦记，眼前更能专注

把当前这一件事做好。番茄专注、正计时、迷你模式和沉浸模式，陪你把注意力放回工作本身。

![BossTodo番茄专注：当前专注计时界面](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/05-focus.png)

## 让秘书按你的习惯办事

会议提前多久提醒，回复先说时间还是先说结论，都可以在“秘书个性化”里填写。也可以明确交代“请记住：以后会议提前 10 分钟和 2 分钟提醒”；一次性的要求，说“仅本次，不要记住”。

**界面上显示“我”，秘书对话中称呼“夏总”。** 显示名称和秘书称呼分开设置，各自保存。当前源码已接通账号偏好和 MCP 传递；使用时需要部署匹配服务、连接 Agent，并授权读取记忆。

![当前秘书个性化：界面显示名称与秘书称呼分开设置](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/10-personalization.png)

## 给需要亲自把事情推进的人

- **独立专业人士**：客户、材料、会面和承诺都要自己管，希望少些遗漏，少些反复翻找。
- **商务人士**：会前准备、交付前跟进、回复后推进，让每一次约定都有后续。
- **小团队负责人**：交代出去的工作记得跟，轮到自己判断的事看得清，关键节点提前有余量。

**把精力留给判断、沟通和创造价值。把“别忘了”，交给秘书。**

## 现在怎样使用

完整秘书体验由 **已授权的外部 AI Agent + BossTodo 客户端 + 兼容云端/MCP 服务** 配合完成。Agent 理解交代，BossTodo 保存事项、执行提醒和记录进展。客户端本身不内置大模型，也不会自动读取微信、邮件或替你催人；回复与新承诺由你或另行授权的工具回传。

当前公开仓库提供桌面端、两份秘书 Skills、MCP 工具合同和安装说明。任务、子任务、联系人、日历、重复规则、提醒、进展、验收返工和专注功能已有实现；账号同步与远程 MCP 需要兼容服务。团队空间、共享清单和完整截图交办流程仍在开发范围内。

登录框默认预填公网 BossTodo 地址。**当前开发源码要求同步协议 3**，需要匹配服务；历史 `3.0.0-dev.2` 安装包使用协议 2。源码更新不代表公网服务或安装包已同步升级，连接前请核对[服务兼容状态](docs/AGENT-INSTALL.md#current-public-service-status)。

**装好秘书的两部分：** [ai-secretary-codex-core](skills/ai-secretary-codex-core/SKILL.md) 负责理解与安排，[bosstodo-mcp](skills/bosstodo-mcp/SKILL.md) 负责连接与操作。两份 Skill 的全部引用文件随源码、Windows 安装包与[独立 Skills 压缩包](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.0-dev.2/BossTodo-Skills-3.0.0-dev.2.zip)提供。按[安装与 MCP 配置指南](docs/AGENT-INSTALL.md)安装后，在 Agent 中配置连接并验证。

[查看三组历史实际 AI 规划、十一张当前产品截图和演示方法 →](docs/PRODUCT-STORY.md)

## 本地开发

需要 Node.js 22.12+、npm；Electron 原生依赖可能需要 Python 和平台 C/C++ 工具链。

    git clone https://github.com/AlexXia007/BossTodo-desktop.git
    cd BossTodo-desktop
    npm ci
    npm run build:renderer
    npm test
    npm run dev

Windows 隔离启动：运行 pwsh -NoProfile -File scripts/start-local.ps1，使用独立开发资料目录。验证范围见 [开发验证记录](docs/VALIDATION.md)。

## 开源与致谢

BossTodo 基于 [gusibi/MoliTodo](https://github.com/gusibi/MoliTodo) 的历史代码，感谢原作者和贡献者提供的基础。此后按 BossTodo 自己的产品方向独立开发，不检查或同步原项目的更新。GitHub fork 标记仅保留来源关系。

采用 [MIT 许可证](LICENSE)，保留原版权和许可声明。另见 [NOTICE](NOTICE)、[第三方素材说明](THIRD_PARTY_NOTICES.md) 和 [来源说明](docs/UPSTREAM.md)。
