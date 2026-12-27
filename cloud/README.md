# BossTodo 云服务

本目录是 BossTodo 的开源云服务，包含账号、同步、Agent MCP、提醒和管理后台，不进入桌面安装包。它与线上服务使用同一套代码，可以自行部署；仓库不包含生产凭据。

## 当前基线

- Node.js：`>=22`
- 数据库：PostgreSQL
- 身份：Keycloak OIDC
- 当前同步协议：`3`
- 本地 Compose 项目：`bosstodo-clean-dev`

桌面端和云端共享的唯一数据合同位于 `vendor/`，当前版本为 `bosstodo-sync-contract-3.0.1.tgz`。责任类型仅为本人和明确指定的联系人；未指定负责人时默认本人。运行时直接使用当前表结构和当前协议；不执行旧迁移链、旧字段回填或旧配置别名。既有环境升级必须独立核对数据，不代表已升级公网服务。

## 本地启动

```powershell
npm ci
npm --prefix admin-ui ci
npm run build:admin
pwsh -NoProfile -File scripts/local-dev.ps1 -Action Rebuild
```

本地入口：

| 服务 | 地址 |
| --- | --- |
| Cloud API | `http://127.0.0.1:14318` |
| MCP | `http://127.0.0.1:14319` |
| 提醒接收器 | `http://127.0.0.1:14320` |
| 管理后台 | `http://127.0.0.1:14321/admin/` |
| Keycloak | `http://127.0.0.1:18081` |
| PostgreSQL | `127.0.0.1:15432` |

停止本地环境：

```powershell
pwsh -NoProfile -File scripts/local-dev.ps1 -Action Stop
```

## 验证

```powershell
npm run test:data-model
npm run test:postgres
npm run test:agent-domain
npm run test:local-desktop-sync
```

当前 Linux 隔离验收使用 `tmp/dev-clean/run-linux-tests.cjs`，报告写入 `output/dev-clean/linux-tests.json`。测试使用临时数据库和临时 SQLite，不接触生产资料。

## 安全边界

生产凭据只从部署环境注入，不写入源码、日志、文档或安装包。生产发布使用受控管理 API和现有运维授权；不要直写生产数据库或线上构建目录。

AI 秘书使用一次性配对：登录后的账号创建 10 分钟有效、仅能兑换一次的配对码，Agent 通过 `POST /agent-pairings/:pairingId/exchange` 提交 `accountId`、`pairingCode`、`clientName` 和 `deviceName`。兑换在账号事务内校验哈希并返回该助手的持续凭证，界面不保存或显示持续凭证。随后必须通过真实 MCP `tools/list` 和只读 `get_context` 才算连接验证完成。

部署时用 `BOSSTODO_SKILLS_URL` 和 `BOSSTODO_SKILLS_SHA256` 指定当前正式 Skill 包及校验值。桌面端、网页和 Agent 使用同一份服务端生成的接入指令。

部署与运维以 `docs/` 下的当前文档为准。
