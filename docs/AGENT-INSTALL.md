# 连接 BossTodo AI 秘书

[简体中文](AGENT-INSTALL.md) · [English](AGENT-INSTALL.en.md) · [返回首页](../README.md)

## 开始使用

1. 安装 [BossTodo 3.0.2 for Windows x64](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.2/BossTodo.Setup.3.0.2.exe)，登录或注册账号。也可以先使用本地清单。
2. 打开「账号中心 → AI 秘书」，选择「连接新的 AI 助手」。首次安装时，工作区会直接显示这个入口。
3. 点击「一键复制给 AI」。需要限制权限时，先在「自定义权限」中取消不需要的项目。
4. 把复制的内容粘贴给 Codex、Claude Code、WorkBuddy 或其他兼容助手，等待它报告连接结果。

配对指令包含安装说明、Skill 下载地址、服务地址和一次性配对凭证。配对凭证有效期为 10 分钟，只能使用一次。助手兑换后获得自己的持续访问凭证，并保存到受保护配置；桌面和网页不展示持续密钥。

助手会安装完整的 `bosstodo` Skill、配置远程 MCP、重新加载并调用只读 `get_context`。只有实际工具回读成功，桌面端才显示「你的 AI 秘书已就位」。此时可以试着说：

> 一个小时以后我要开会，提前提醒我准备。

## 管理连接

「账号中心 → AI 秘书」和[网页中心](https://ai.zhongcaowa.cn/bosstodo/account/agents)提供相同的连接管理：

- 名称由助手和设备信息自动生成，事后可以修改。
- 每个助手有独立权限，可以随时调整。
- 重新配对会在新配对完成时轮换该助手的旧凭证。
- 断开一个助手不会影响其他助手，也不会删除 BossTodo 事项。

## 手动安装

客户端不支持自动配置时，可下载 [BossTodo-Skills-3.0.2.zip](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.2/BossTodo-Skills-3.0.2.zip)，核对配对指令中的 SHA-256，再安装完整的 `skills/bosstodo` 目录。

如果之前安装过旧的两份 Skill（`ai-secretary-codex-core`、`bosstodo-mcp`），请删除它们的目录，只保留 `skills/bosstodo`。旧版不再维护，也不要与新版同时分发。

在仓库或解压目录执行：

```powershell
pwsh -NoProfile -File scripts/install-skills.ps1
```

脚本安装到当前用户的 `.agents/skills`。也可以指定 `-Scope Project -ProjectRoot <项目路径>`。已有同名文件内容不同时会停止并保留原文件，不覆盖自定义内容。不要只复制 `SKILL.md`，参考资料和校验脚本也需要保留。

### Codex

在 `~/.codex/config.toml` 中登记：

```toml
[mcp_servers.bosstodo]
url = "https://ai.zhongcaowa.cn/bosstodo/mcp"
bearer_token_env_var = "BOSSTODO_MCP_TOKEN"
```

持续凭证通过 Codex 支持的密钥机制或受保护环境提供。只支持环境变量时，使用仅当前用户可读的启动配置加载 `BOSSTODO_MCP_TOKEN`。重新加载后可运行 `codex mcp list` 辅助检查，再以实际 `tools/list` 和 `get_context` 为准。

### Claude Code 与 WorkBuddy

使用当前客户端的远程 MCP 配置入口，传输选择 Streamable HTTP，填写配对指令中的地址和兑换获得的持续凭证。不同版本的配置文件和密钥引用方式可能不同，以客户端当前文档为准；不要直接套用其他客户端的语法。

## 常见问题

- **配对过期或已经使用**：在账号中心重新发起一次配对，再把新指令发给助手。
- **助手已安装但没有工具**：检查远程 MCP 是否启用，重新加载客户端，并确认 `tools/list` 中出现 BossTodo 工具。
- **连接成功但无法写入**：在助手的「管理」中检查访问权限。只读助手应保留读取权限，按需开放修改权限。
- **复制失败**：使用界面提供的手动复制区域。剪贴板可能仍保留上次内容，不要重复粘贴旧配对码。
- **更换电脑或助手**：为新设备建立独立连接，再按需断开旧连接。

连接验证不创建测试事项。只有配置文本、HTTP 200 或服务启动都不能代替真实业务回读。

## 开发环境

正式构建默认使用 `https://ai.zhongcaowa.cn/bosstodo`。开发构建默认使用 `http://127.0.0.1:14318/bosstodo`，MCP 位于 `/mcp`。PostgreSQL 数据库使用 `15432` 端口，它不是登录地址。

当前桌面与云服务使用同步协议 **3**。线上实际能力以[服务发现信息](https://ai.zhongcaowa.cn/bosstodo/.well-known/bosstodo)为准。

## 来源与许可

BossTodo 是基于 MoliTodo 的独立衍生项目，保留原 MIT 许可和版权归属。项目独立开发，不跟踪或自动合并上游后续版本。Skill 不包含账号密码或访问凭证。
