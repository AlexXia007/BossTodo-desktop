# 上游来源与跟踪

- 原项目：[gusibi/MoliTodo](https://github.com/gusibi/MoliTodo)。
- 许可：[MIT](https://github.com/gusibi/MoliTodo/blob/main/LICENSE)，原作者版权为 `Copyright (c) 2025 gusibi`。
- 本公开 fork 初始化时的上游快照：`1e81be71a1789df5f72f8ed2e83a9309a0d23471`，标签 `v1.6.0`。
- BossTodo 导入版本：`3.0.0-dev.1`，来自此前交接的桌面源码。交接包没有可核对的原始上游提交链，因此上述快照是本次 fork 的跟踪基线，不声称它就是交接源码最早的精确分叉点。

## 分支

`bosstodo` 保存经过公开范围筛选的 BossTodo 客户端；GitHub fork 保留 MoliTodo 的历史关系。`main` 保持初始上游快照，后续更新先比较、审阅，再决定如何移植。

本机配置 `upstream` 指向原作者仓库，`origin` 指向此 fork。其他开发者可执行：

```powershell
git remote add upstream https://github.com/gusibi/MoliTodo.git
git fetch upstream
git log --oneline bosstodo..upstream/main
npm run upstream:check
```

`upstream:check` 查询 GitHub 当前上游提交并与 `docs/upstream.json` 的已审阅基线比较，只输出状态；不合并、不推送、不提交、不自动创建 Issue。GitHub API 失败或限流时明确失败，不把失败当作“没有更新”。

BossTodo 已改动数据模型、品牌、账号边界和提醒流程。上游更新须逐项核实相关实现与测试；不要使用自动全量覆盖。
