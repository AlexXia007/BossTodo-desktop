# BossTodo 管理后台运维

当前源码使用同步协议 `3`，负责人类型为本人或明确指定的联系人。协议 3 不接收“无负责人”记录；本地源码更新不代表公网服务已升级。

## 本地运行

在私有云工程根目录执行以下命令。

```powershell
npm ci
npm --prefix admin-ui ci
npm run build:admin
pwsh -NoProfile -File scripts/local-dev.ps1 -Action Rebuild
```

| 服务 | 地址 |
| --- | --- |
| 管理后台 | `http://127.0.0.1:14321/admin/` |
| 后台就绪检查 | `http://127.0.0.1:14321/health/ready` |
| Cloud | `http://127.0.0.1:14318` |
| 管理员身份服务 | `http://127.0.0.1:18081/realms/bosstodo-admin` |

本地 Compose 项目为 `bosstodo-clean-dev`。`local-dev.ps1` 支持 Start、Rebuild、Status、Logs 和 Stop。
管理员身份由独立的 `bosstodo-admin` 身份域管理。
账号初始化配置见 `docker/local-keycloak/bosstodo-admin-realm.json`。
已有数据卷中的账号以身份服务当前状态为准。
管理员凭据只用于登录，由受保护的本地配置或部署环境提供。

## 后台能力

后台包括运行概况、用户、设备、Agent 授权、同步、提醒、版本发布和系统安全。
用户操作包括资料维护、临时密码重置、会话撤销、停用和恢复。
查看业务正文需要填写原因并取得限时只读授权，访问写入管理审计。
同步报告、设备版本和 Worker 状态缺失时显示未知。

业务结构由 `src/schema.sql` 定义，管理结构由 `src/admin/schema.sql` 定义。
初始化入口为 `scripts/lib/initialize-schema.js`，由 `scripts/docker-start.js` 调用。
初始化在事务中持有数据库锁，并支持重复启动。
修改数据结构时同时更新当前定义、数据合同和对应验收。

## 验收入口

```powershell
npm run test:admin-auth
npm run test:admin-users
npm run test:admin-privacy
npm run test:admin-sync
npm run test:admin-reminder
npm run test:release-updates
npm run test:release-proxy
npm run test:admin-backup
npm run test:admin-ui
npm run test:admin-live
```

桌面与本地真实云端的联调用 `npm run test:local-desktop-sync`。
测试报告分别记录合同测试、真实 Docker 联调、Electron 业务回读及目标部署环境的验收范围。

## Windows 版本发布

通过受控管理 API 上传 Windows x64 安装包与对应 `.blockmap`，完成校验、填写说明后发布。
校验器核对文件名、版本、NSIS、AMD64 应用和 ASAR 元数据。
同源更新入口为 `/releases/windows-x64/`，文件入口为 `/releases/files/`。
文件支持 HEAD 和 Range，更新下载遵循受限代理规则。

发布文件不可变，发布版本需要递增。
客户端下载完成后由用户选择安装时间。
安装前重新核对发布状态，撤回版本停止后续分发。
隔离验收程序使用独立应用标识和数据目录。

## 备份与目标部署

后台完整备份包含业务库、管理库和身份库，使用认证加密。
恢复验收写入独立数据库，并比较结构与数据摘要。
密钥、TLS 配置及外部附件单独受控保存。
详细范围与命令见 `backup-operations.md`。

生产配置入口为 `docker-compose.server.yml`。Cloud 同时承载同步 API 和 MCP，旧版本的独立 `mcp` 服务属于升级孤儿，发布时使用 `docker compose up -d --remove-orphans` 清理；两个本机端口仍保留，便于原 Nginx 入口平滑切换。
正式发布前核对目标版本、配置、数据结构和备份，通过现有受控发布渠道执行，
然后回读健康状态、真实账号登录、同步、MCP 和后台会话。
当前开发基线如需接入旧生产资料，应使用独立转换工具准备符合当前结构的数据。
历史发布和升级记录位于 `docs/history/`。
