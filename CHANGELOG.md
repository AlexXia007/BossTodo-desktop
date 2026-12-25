# Changelog / 更新日志

Product-facing entries are written in English and Chinese. A published release means a GitHub release; source commits and preview image releases are not installer or cloud releases.

面向用户的更新以英文和中文对照编写。本文中的“已发布”指 GitHub 正式 Release；源码提交和预览图片发布不代表安装包或云服务已发布。

## Unreleased / 未发布

These changes are present on the `bosstodo` source branch. No new installer or compatible public cloud deployment is included.

以下改动已进入 `bosstodo` 源码分支；本节不包含新安装包或兼容版公网云服务。

### Changed / 改进

- Add automatic update checks, download progress, update prompts and recovery handling in the current desktop source.

  当前桌面源码增加自动检查更新、显示下载进度和更新提示，并补充失败恢复处理。

- Redesign data-management settings with usage statistics and a safer clear-data review.

  改造数据管理设置，增加使用情况，并明确清除数据前的检查内容。

- Deliver current secretary preferences with authorized BossTodo MCP tool results; separate the local interface label from the account-synced name the secretary uses.

  将当前秘书偏好随已授权的 BossTodo MCP 工具结果传递，并将本机界面显示名称与账号同步的秘书称呼分开设置。

- Simplify the default task navigation. Keep Inbox, Today, Tomorrow, Recent 7 Days and All visible; allow status, responsibility and extra date views to be configured.

  精简默认任务导航，固定显示收集箱、今天、明天、最近 7 天和全部；任务状态、责任视图和额外时间入口可自行配置。

- Improve reminder follow-up so the user can record an update and schedule the next reply check on the original task.

  改进秘书提醒处理，可在原任务中记录跟进，并安排下一次查看回复的时间。

- Refresh the README product screenshots from the current isolated Electron source with fictional data and a simulated timeline.

  使用当前 Electron 源码、隔离数据和模拟时间重新拍摄 README 产品图，演示数据均为虚构。

### Compatibility and validation / 兼容性与验证

- Current source requires sync protocol 3. It has not been packaged into a new installer or deployed to the public cloud.

  当前源码要求同步协议 3；尚未打成新安装包，也尚未部署到公网云服务。

- `boss-todo-ui-2026-12-25` is a screenshot asset release only; it contains no installer.

  `boss-todo-ui-2026-12-25` 仅发布产品图片，不包含安装包。

## [3.0.0-dev.2] - 2026-12-22 / 已发布

Published on GitHub on 2026-12-22 as a Windows x64 prerelease. This entry describes that release, not later source-branch work.

2026-12-22 在 GitHub 发布为 Windows x64 预发布版本。本节只记录该版本，不包含其后的源码分支改动。

### Added / 新增

- Set the default sign-in service URL to `https://ai.zhongcaowa.cn/bosstodo`, while keeping the development default and custom server option.

  将默认登录服务地址设为 `https://ai.zhongcaowa.cn/bosstodo`，同时保留开发环境默认地址和自定义服务选项。

- Bundle the complete `ai-secretary-codex-core` and `bosstodo-mcp` Skills, their references, evaluations and checks in the Windows installer; add the Skill installer and MCP setup guide.

  在 Windows 安装包中附带完整的 `ai-secretary-codex-core` 和 `bosstodo-mcp` Skills、引用资料、评测与校验文件，并增加 Skill 安装脚本和 MCP 配置指南。

- Publish a standalone `BossTodo-Skills-3.0.0-dev.2.zip` archive.

  单独发布 `BossTodo-Skills-3.0.0-dev.2.zip` Skills 压缩包。

### Validation and limitation / 验证与限制

- Validated Skill metadata and references, 38 secretary scenarios, isolated installation and conflict preservation, desktop smoke tests, renderer build, NSIS packaging, all 28 packaged Skill file hashes and the actual packaged sign-in page.

  已验证 Skill 元数据和引用、38 条秘书场景、隔离安装与冲突保留、桌面专项检查、界面构建、NSIS 打包、包内 28 个 Skill 文件的哈希，以及实际打包程序的登录页面。

- At release time, the public discovery endpoint advertised sync protocol 1 while the client required protocol 2. Public registration, sign-in, synchronization and MCP business access were not verified; protocol checks remained enabled.

  发布时公网发现接口声明同步协议 1，而客户端要求协议 2。该公网服务上的注册、登录、同步和 MCP 业务访问未完成验证；客户端保留协议兼容检查。
