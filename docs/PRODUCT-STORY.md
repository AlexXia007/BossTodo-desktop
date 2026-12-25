# 产品故事与官网文案架构

## 定位

**BossTodo｜你的职业秘书。你交代一句，秘书惦记到底。**

产品追求：做最好用的个人 AI Todo，让忙于专业工作、商务往来和小团队管理的人，得到职业秘书式的安排体验。这是产品目标和品牌态度，不是未经比较测试的市场排名结论。

价值承诺：理解交办、整理任务树、按人的行动节奏设置提醒、把跟进与回执记录在同一事项上。AI 由已授权的外部 Agent 提供，BossTodo 保存事项并运行桌面功能。

## 页面叙事

1. 品牌承诺和超级秘书定位。
2. 说明用户真实负担：会议准备、委派跟进、等回复、交付验收都要自己记。
3. 真实模型对话：一句“一个小时以后有会”，应用虚构演示账号的 10/3 分钟偏好，建议 14:50 准备、14:57 入场，并明确仍待确认。
4. 同一会议的真实桌面任务详情和提醒弹窗，让模型建议与产品显示对应。
5. 委派场景：虚构同事负责人、交付时间和进度检查；提醒触发后记录“已跟进”，设置下一次查看回复时间。
6. 复杂计划模式：项目节点、负责人、提醒和前置关系。
7. 日历与番茄专注作为辅助工作场景。
8. 交代 Agent、桌面端与兼容服务的真实分工；列清本版边界。
9. 开发与 MIT 来源致谢。

## 截图矩阵

产品图于 2026-12-25 从当前开发源码重新截取，使用相同的虚构场景和固定演示日期；AI 对话图保留原有真实模型规划记录，本次没有重新调用模型。当前产品图发布在 `boss-todo-ui-2026-12-25`，历史对话图保留在 `boss-todo-story-2026-12-21`。

| 图 | 资产 | 页面目的 | 证据 |
| --- | --- | --- | --- |
| 1 | meeting-ai-dialog.png | 展示自然语言到模型提醒计划 | 实际模型响应，带虚构账号偏好和待确认状态 |
| 2 | 02-meeting-reminders.png | 展示 15:00 会议与两条提醒 | 隔离实例数据库回读 14:50、14:57 |
| 3 | 06-meeting-alert.png | 展示提醒出现时的准备目标 | 隔离演示时钟推进到 14:50，实际提醒窗口 |
| 4 | delegation-ai-dialog.png | 展示委派计划和边界 | 实际模型响应，未声称已经联系同事 |
| 5 | 07-follow-up.png | 展示交付前跟进 | 隔离实例中 16:00 的实际跟进提醒 |
| 6 | 08-waiting-reply.png | 展示“问过了，何时再看回复” | 通过实际按钮选择 30 分钟后 |
| 7 | 09-follow-up-history.png | 展示进展闭环 | 回读原任务，包含 asked_waiting 事件及已排的 waiting_reply |
| 8 | project-ai-dialog.png | 展示 AI 规划依赖 | 实际模型响应，保留已过节点且不补发提醒 |
| 9 | 03-project-plan.png | 展示计划模式 | 五个子节点、两名委派负责人、依赖和提醒标记 |
| 10 | 04-calendar.png | 展示日历 | 同一隔离演示实例 |
| 11 | 01-workspace-meeting.png | 展示日常工作台 | 任务、责任、状态和项目全景 |
| 12 | 05-focus.png | 展示番茄专注 | 同一隔离演示实例 |
| 13 | 10-personalization.png | 区分界面名称与秘书称呼 | 真实设置页，使用虚构称呼，保存后回读 |
| 14 | 11-sidebar-options.png | 展示精简侧栏与可选入口 | 默认状态隐藏，五个时间入口及自定义开关 |

## 可信边界

- 对话图片是将真实模型返回排版成图，不是 Electron 内置聊天界面。
- 客户端本身不调用大模型。对话场景通过当前 Agent/模型服务生成草案，核对后由隔离演示程序写入本地演示资料库。
- 截图使用虚构同事、虚构客户和隔离本地数据库；时间由测试注入的虚拟时钟控制。发布日期不是截图里的模拟日期。
- 会议 10/3 分钟来自该演示账号给定的习惯；当前秘书 Skill 通用默认另有约定。用户自定习惯优先，不把演示偏好写成产品默认。
- 默认例子不表示产品监控或自动联系他人。回复与回执由老板或另行授权的工具记录。
- 团队空间、成员权限、共享清单和完整截图/聊天交办流程是开发中能力，页面不把它们写成已交付。

## 验收口径

每个主张至少对应模型原始结构化输出、隔离数据库回读或真实 Electron 截图之一。首页只放能读清的核心图；实际文件和校验范围列于 docs/VALIDATION.md。文案、时刻和责任人与演示记录一致。运行 `node scripts/capture-product-screenshots.cjs` 可在隔离资料库重新截取产品图，输出到 `output/readme-current/`；该命令不会生成新模型回复。

本次是“真实模型规划 + 已核对方案的隔离桌面演示”，不是生产账号上通过远程 MCP 完成的全链路对话验收。模型在受保护的现有连接中读取项目秘书规划规则，返回结构化草案；演示程序把联系人引用映射为样例 ID，经客户端现有 IPC 写入独立资料库后回读。没有对真实用户资料执行任务。

已知演示背景使用固定日期 2026-12-14 14:00。会议场景中“提前10/3分钟”是已提供的个人习惯，不是模型在无背景情况下自行发现的最佳时点。界面图中的“需求已收齐”与“已联系小王”是模拟老板操作，不是模型认定外部人员已经交付。

## 完整场景图集

### 会议：一句话到两条不同用途的提醒

![真实模型的会议规划回复，图中披露演示账号偏好与虚构时间](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-story-2026-12-21/meeting-ai-dialog.png)

![客户端实际保存的会议时间和会前10分钟、3分钟提醒](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/02-meeting-reminders.png)

![演示时钟推进至14:50后出现的真实会前准备提醒](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/06-meeting-alert.png)

### 委派：交付前跟进，问过之后继续等回复

![真实模型委派规划：小王交付、老板验收，明确仍待确认](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-story-2026-12-21/delegation-ai-dialog.png)

![真实跟进提醒](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/07-follow-up.png)

![已跟进后选择下一次看回复的时间](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/08-waiting-reply.png)

![回到原事项查看联系记录与16:30后续提醒](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/09-follow-up-history.png)

本次 16:00 跟进后选择 30 分钟，客户端回读的下一次等待回复提醒为 16:30；原事项 ID 保持一致。回复后是否为最终结果、是否需要重新判断，由老板记录和已授权 Agent 继续办理。

### 计划：需求、材料、审定与客户汇报的依赖

![实际AI规划输入与回复：一周客户提案的负责人、时点、提醒和前置关系](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-story-2026-12-21/project-ai-dialog.png)

![真实计划视图中的负责人、前置事项和提醒标记](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/03-project-plan.png)

### 日常总览与专注

![真实任务工作台](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/01-workspace-meeting.png)

![真实日历视图](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/04-calendar.png)

![真实番茄专注界面](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/05-focus.png)

### 当前导航与个性化

![当前自定义导航，保留五个时间入口，状态和更多入口按需展开](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/11-sidebar-options.png)

![界面显示名称与秘书称呼独立设置](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/10-personalization.png)
