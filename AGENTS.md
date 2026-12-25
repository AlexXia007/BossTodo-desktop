# BossTodo 公开桌面仓库

- 本项目基于 gusibi/MoliTodo，必须保留原版权、MIT 许可和上游归属；BossTodo 是独立衍生项目。
- 本仓库只包含桌面客户端和公开合同。不得加入私有云、凭据、真实任务库、生产运维资料、用户截图或运行日志。
- 两份项目 Skill 位于 skills/；完整引用资料和校验脚本必须一起分发。MCP 按 docs/AGENT-INSTALL.md 单独配置，连接后先只读 get_context 验证。
- `bosstodo` 为独立开发分支；`main` 仅保留历史来源快照。BossTodo 独立开发，不检查、不跟踪、不自动同步 MoliTodo 的后续更新；保留许可证和来源说明。
- Node/npm 版本与脚本以 package.json 为准。修改按范围运行专项测试和 renderer 构建；UI 行为变动需用隔离用户目录进行真实 Electron 验证。
- README 对外主文案用英文、中文逐段对照，新增截图的替代文字也提供双语。每次版本发布或用户要求记录的重要产品迭代都要在 CHANGELOG.md 新增中英文对照条目；已发布版本与未发布源码变化分开列示，不把源码提交误写成安装包或公网发布。
- 临时验证、构建报告放 tmp/ 或 output/；不提交 node_modules、数据库和安装产物。
