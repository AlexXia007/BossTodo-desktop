# BossTodo 公开桌面仓库

- 本项目基于 gusibi/MoliTodo，必须保留原版权、MIT 许可和上游归属；BossTodo 是独立衍生项目。
- 本仓库包含桌面客户端、公开合同和开源云服务 `cloud/`。不得加入凭据、真实任务库、用户数据、运行日志或不可公开的生产资料。
- 唯一的项目 Skill 位于 skills/bosstodo；完整引用资料和校验脚本必须一起分发。用户通过一次性配对连接 AI 秘书，持续凭证只由 Agent 在兑换响应中获得；连接后必须以实际 tools/list 和只读 get_context 验证，具体见 docs/AGENT-INSTALL.md。
- `bosstodo` 为独立开发分支；`main` 仅保留历史来源快照。BossTodo 独立开发，不检查、不跟踪、不自动同步 MoliTodo 的后续更新；保留许可证和来源说明。
- Node/npm 版本与脚本以 package.json 为准。修改按范围运行专项测试和 renderer 构建；UI 行为变动需用隔离用户目录进行真实 Electron 验证。
- README.md、docs/AGENT-INSTALL.md 和 CHANGELOG.md 默认中文，各有独立的 `.en.md` 英文版，顶部双向切换。每次更新同步维护两种语言，截图相同、替代文字各写本页语言，不在正文逐段混排。GitHub About 用中英各一句。每次版本发布和重要迭代要更新两份日志；已发布版本与未发布源码变化分开列示，下载链接只指向已发布资产。运行 `node scripts/verify-bilingual-docs.cjs` 核验。
- 版本规则：每次推送准备发布的桌面源码前，必须先递增 `package.json` 与 `package-lock.json` 的同一 SemVer 版本，并让安装包、Skills 压缩包、校验凭据和更新日志读取该版本。开发快照使用 `-alpha.N`，候选版本使用 `-rc.N`，稳定发布使用无后缀的 `X.Y.Z`；版本必须严格大于上一次 GitHub Release，禁止重复版本或手写旧版本文件名。版本递增后先运行 `node scripts/verify-release-version.cjs --baseline=<previous>`，再构建和发布。
- 默认云服务规则：正式构建默认使用 `https://ai.zhongcaowa.cn/bosstodo`；开发构建默认使用 `http://127.0.0.1:14318/bosstodo`。`15432` 是本地 PostgreSQL 端口，只能写在开发提示中，不能作为登录地址。开发端口和部署路径通过 `BOSSTODO_CLOUD_PORT`、`BOSSTODO_CLOUD_PATH` 或 `BOSSTODO_CLOUD_ORIGIN` 配置。
- 云服务位于 `cloud/`，与线上服务使用同一套代码。修改前先读 `cloud/AGENTS.md` 和 `cloud/README.md`；桌面安装包不得打包云服务代码，云服务不得包含生产凭据。
- 临时验证、构建报告放 tmp/ 或 output/；不提交 node_modules、数据库和安装产物。
