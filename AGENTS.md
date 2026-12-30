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

## 发版清单（每次推送或发版都按此执行）

能用脚本完成的步骤不手工重复；脚本放 tmp/release-publish，复制上一版改号即可。

1. 登记范围：改动前先用 `D:\MyAgent\scripts\git\Invoke-TaskGit.ps1 -Phase start` 登记（分支 `bosstodo`、Scope、CheckPlan）；若改动已经在工作区，登记会被拒绝，这时改为密钥扫描后直接提交。
2. 递增版本：运行 `bump-<版本>.cjs`，同步 `package.json`、`package-lock.json`、`cloud/.env.example`、`cloud/docker-compose.server.yml`、`scripts/verify-cloud-import.cjs` 里的 Skill 下载地址，以及 README 中英文的下载链接；把 CHANGELOG 中英文的“未发布”改为版本号和日期，并写 `release-notes-<版本>.md`。Skill 包用固定顺序和时间戳打包，同一内容的 SHA-256 不变；门禁构建后若提示 `BOSSTODO_SKILLS_SHA256` 不一致，把门禁输出的哈希写入 `cloud/.env.example` 和 `cloud/docker-compose.server.yml` 再跑一次门禁，必须通过后才能发布。
3. 校验：`node scripts/verify-release-version.cjs --baseline=<上一版>`、`node scripts/verify-cloud-import.cjs`、`node scripts/verify-bilingual-docs.cjs`、`npm test`。
4. 构建门禁：`pwsh -NoProfile -File tmp/release-publish/verify-public-release-301.ps1`，产出安装包、Skill 包和 package-verification.json。
5. 产物：复制到 `output/releases/<版本>/`，并在 `github-assets/` 里把安装包改名为 `BossTodo.Setup.<版本>.exe`。
6. 提交推送：提交到 `bosstodo` 分支并推送；GitHub 连接被重置时用 DoH 查询 github.com 的地址并更新仓库本地 `http.curloptResolve` 后重试。
7. GitHub Release：`gh release create boss-todo-<版本> --repo AlexXia007/BossTodo-desktop --target <完整提交 sha> --notes-file tmp/release-publish/release-notes-<版本>.md --latest <github-assets 下全部文件>`。
8. 云端发布：复制 `publish_<上一版>.py` 为 `publish_<版本>.py`（改 VERSION、ROOT、release id 前缀），通过 `D:\MyAgent\scripts\Invoke-WithEnv.ps1` 加 `ACCOUNT_LOCALSSH21824414457P22ROOT_*` 环境变量运行；再运行 `update-skills-<版本>.py` 更新服务器 compose 的 Skill 地址，并用 `update-skills-hash-<版本>.py <哈希>` 同步服务器 compose 和 `.env.server` 里的 `BOSSTODO_SKILLS_SHA256`，重建容器后验证 `https://ai.zhongcaowa.cn/bosstodo/.well-known/bosstodo` 的下载地址和哈希都与本版 Skill 包一致。
9. 本机安装：静默安装到 `D:\soft\BossTodo`，用 CDP 验证后关闭，再以正常方式启动。
10. Skill：`skills/bosstodo` 的内容只在 MCP 合同或秘书流程变化时修改。用户可能在 Xia 上通过 SkillHub 修改并同步到本机 `~/.agents/skills/bosstodo`，所以每次发版前先运行 `pwsh -NoProfile -File tmp/release-publish/skill-source.ps1 -Mode Check` 查看两份差异：SkillHub 版本更新就用 `-Mode Adopt` 合入仓库（脚本会运行 Skill 自检，出现 `sensitive_term`、frontmatter 多余字段或文件缺失都会失败）；安装后用 `-Mode WriteBack` 写回，再跑一次 `Check`，必须报告两份一致。公开 Skill 的案例只能用占位的人名、公司和项目名，`check_secretary_skill.py` 里的敏感词只保存摘要，frontmatter 只允许 `name`、`version`、`description`。每版都要重新打包并更新云端下载地址和哈希（见第 2、8 步）；本机安装后运行 `pwsh -NoProfile -File tmp/release-publish/verify-installed-skill.ps1`，确认安装目录里的 Skill 通过自检并与本版 Skill 包一致。
11. 文档与报告：README 中英文、CHANGELOG 中英文、更新说明保持同一版本；界面改版的截图和 HTML 报告放 `output/reports/`。
