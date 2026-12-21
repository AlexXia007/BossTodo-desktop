# BossTodo

BossTodo 是面向个人和小团队场景的任务管理桌面客户端，基于 [gusibi/MoliTodo](https://github.com/gusibi/MoliTodo) 衍生开发，沿用 MIT 许可证。感谢原作者 gusibi 和 MoliTodo 的贡献者。

核心方向是 Agent 秘书：通过已授权的外部 Agent 理解交办，BossTodo 负责保存、展示任务、负责人、时间、提醒与进展，减少重复录入。客户端本身不内置大模型。

当前公开版本：`3.0.0-dev.1`，仍处于开发阶段。已包含任务和子任务、负责人、日历、重复规则、提醒、番茄专注以及云端同步客户端。团队空间、成员权限和多人共享清单仍是后续能力。

## 公开范围

本仓库包含 Electron/Vue 桌面客户端、SQLite 持久化、公开同步合同、基础测试和构建配置。账号登录、多设备同步、远程 MCP 和云端提醒需要另外部署兼容服务并提供授权；私有云实现、真实账号、数据库和生产运维配置不在本仓库。

代码中的账号边界仍然有效；公开源码不代表提供公共云账号或免登录服务。开发阶段不承诺兼容旧数据库，使用独立测试目录，不覆盖真实资料。

## 本地开发

环境：Node.js 22.12 或以上、npm；Electron 原生依赖构建可能需要 Python 和对应平台 C/C++ 工具链。

```powershell
git clone https://github.com/AlexXia007/BossTodo-desktop.git
cd BossTodo-desktop
npm ci
npm run build:renderer
npm test
npm run dev
```

Windows 隔离开发启动：

```powershell
pwsh -NoProfile -File scripts/start-local.ps1
```

此启动脚本使用 `.runtime/bosstodo-dev`，默认桌面诊断端口 `12549`、Vite 端口 `5185`，默认兼容云端地址 `http://127.0.0.1:14318`。没有兼容服务时账号登录和云端功能不可用。

```powershell
npm run build:win
# macOS 请在相应平台构建
npm run build:mac
```

公开构建不预设私有部署的更新地址；发行者应为自己的兼容服务配置更新分发。现有安装包与本仓库导出的构建配置存在此项差异，不声称二者逐字节可复现。

## 目录

| 路径 | 职责 |
| --- | --- |
| `src/main/` | Electron 窗口、IPC、账号与更新客户端 |
| `src/domain/` | 任务、日程和重复规则 |
| `src/infrastructure/` | SQLite、同步与提醒调度 |
| `src/renderer/` | Vue 界面 |
| `src/shared/sync-contract/` | 公开同步协议与校验 |
| `scripts/` | 本地启动、构建、基础检查和上游跟踪 |
| `resources/` | 应用图标 |

## 上游与许可

这是 MoliTodo 的独立衍生版本，不代表原作者维护或背书。GitHub fork 关系保留原项目历史，`main` 保留初始上游快照，`bosstodo` 是本项目开发分支。详见 [上游跟踪说明](docs/UPSTREAM.md)。

```powershell
npm run upstream:check
```

MIT 允许修改、分发及商用；复制或分发实质代码时必须保留原版权及许可声明。见 [LICENSE](LICENSE)、[NOTICE](NOTICE) 和 [第三方素材说明](THIRD_PARTY_NOTICES.md)。
