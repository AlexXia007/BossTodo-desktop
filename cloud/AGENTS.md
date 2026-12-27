# BossTodo 云服务

## 本地开发

- 先读 `README.md`、`docs/云端连接与部署说明.md` 和 `docs/admin-console-operations.md`。
- 后端要求 Node.js 22 或以上。使用 `npm ci` 安装根目录依赖，使用
  `npm --prefix admin-ui ci` 安装后台前端依赖，再运行 `npm run build:admin`。
- 用 `docker compose -f docker-compose.local.yml up -d --build` 启动隔离联调环境。
  启动前检查本机端口是否占用。生产配置入口是 `docker-compose.server.yml`，
  身份容器通过 `docker/keycloak/Dockerfile` 从 Java 源码构建。
- `vendor/` 内的同步合同是锁文件引用的本地依赖。合同有变动时先在桌面项目更新，
  然后使用 `npm run contract:update` 刷新后端依赖。
- 桌面、同步和 Agent 联调所需的桌面源码在独立交接包内。解压后将
  `BOSSTODO_DESKTOP_ROOT` 指向桌面项目根目录。

## 服务器接入

- 云同步、OIDC、MCP 和就绪检查地址见 `docs/云端连接与部署说明.md`。
- 管理后台访问、部署与迁移见 `docs/admin-console-operations.md`，备份和恢复见
  `docs/backup-operations.md`。服务器登录和后台授权请通过现有运维授权渠道取得。
- `.env.example` 和 `admin-ui/.env.example` 是环境变量模板。生产凭据由部署环境单独提供。
  修改线上服务前核对实际部署、版本和备份状态。

## 工程约定

- BossTodo 是事项数据源。Agent 通过远程 MCP 接入，任务变更按现有授权与回读约定处理。
- 变更同步字段时比对桌面数据合同和 `src/schema.sql`，在隔离环境验证当前协议。
  测试脚本见 `package.json`。项目 Skill 在桌面源码包的 `skills/`。
- Git 操作统一遵循 [仓库 Git 任务跟踪约定](../AGENTS.md#git-任务跟踪)，云端与桌面共用真实 Git 根；按本工程改动选择检查，不以文档检查替代业务验收。
