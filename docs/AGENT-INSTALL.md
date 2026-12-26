# 安装秘书 Skill 与连接 MCP

**简体中文** · [English](AGENT-INSTALL.en.md) · [返回首页](../README.md)

[Windows x64 安装包](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.0-rc.1/BossTodo.Setup.3.0.0-rc.1.exe) · [两份 Skill 压缩包](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.0-rc.1/BossTodo-Skills-3.0.0-rc.1.zip) · [网页授权中心](https://ai.zhongcaowa.cn/bosstodo/account/agents)

完整体验需要三部分：BossTodo 桌面客户端、两份秘书 Skill、已授权的 MCP 服务。Skill 告诉 Agent 怎样理解和跟进；MCP 让它在你的账号内办理事项。安装 Skill 不会自动注册 MCP 或授予账号权限。

## 让 Agent 帮忙接入

在桌面端登录你的账号，创建专属连接，将 Token 放入助手的安全设置。使用 Codex、Claude Code、WorkBuddy 等支持远程 MCP 和 Bearer 授权的客户端时，可复制以下指令到对话。助手能执行本机安装时会继续办理，否则应指出缺少哪一步。

```text
请帮我接入 BossTodo。先检查本机已有的 ai-secretary-codex-core 和 bosstodo-mcp，优先使用 BossTodo 自带的两份完整 Skill，保留已有的自定义文件。
如果缺少安装包，从 https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.0-rc.1/BossTodo-Skills-3.0.0-rc.1.zip 下载，核对 SHA-256：6bd5591ca21abc85187e9b0a1ac337e0983348ec6f9238cd3fb6048d18b9a24c，匹配后解压并按当前客户端要求安装。
配置远程 MCP：名称 bosstodo，Streamable HTTP，https://ai.zhongcaowa.cn/bosstodo/mcp，Bearer 从安全设置或 BOSSTODO_MCP_TOKEN 读取。缺密钥时引导我在安全设置填写，别在聊天里索取或显示它。
重新加载，确认两份 Skill 已发现，调用 tools/list 和只读 get_context 核对账号、空间和权限。分别报告安装和连接结果，不创建测试事项。
```

使用自建服务时请替换上面的 MCP 地址。桌面端和网页端应登录同一个账号；单独登录授权网页不会让桌面端登录。

## 1. 安装客户端

下载本仓库 Release 中对应版本的 Windows x64 安装包。当前源码的正式构建登录页预填：

~~~text
https://ai.zhongcaowa.cn/bosstodo
~~~

正式安装包默认填入线上 BossTodo 产品入口。你仍然可以编辑地址，连接自己的兼容服务。开发模式默认填入 `http://127.0.0.1:14318/bosstodo`；`15432` 仅供本机 PostgreSQL 数据库使用，不是登录端口。可通过 `BOSSTODO_CLOUD_ORIGIN`、`BOSSTODO_CLOUD_PORT` 和 `BOSSTODO_CLOUD_PATH` 配置开发地址。

## 2. 安装两份 Skill

| Skill | 用途 |
| --- | --- |
| ai-secretary-codex-core | 理解交办、安排时间和负责人、分阶段提醒、跟进回复及验收返工 |
| bosstodo-mcp | MCP 连接、授权、工具合同、查询查重、提交与写后回读 |

### 从源码或独立 Skills 压缩包安装

解压对应版本的 `BossTodo-Skills-<version>.zip`，或进入已下载的源码仓库。使用 PowerShell 7 运行：

~~~powershell
pwsh -NoProfile -File scripts/install-skills.ps1
~~~

默认复制到当前用户的 .agents/skills/，包含完整 references、evals 和 scripts。脚本不会修改你的 MCP 配置。

只装到某一个项目：

~~~powershell
pwsh -NoProfile -File scripts/install-skills.ps1 -Scope Project -ProjectRoot "D:\your-project"
~~~

### 从已安装的 Windows 客户端安装

默认安装路径下运行：

~~~powershell
pwsh -NoProfile -File "$env:LOCALAPPDATA/Programs/boss-todo/resources/scripts/install-skills.ps1"
~~~

自定义安装路径的用户在实际安装目录的 resources 下找同一脚本。

脚本会跳过相同文件。若已有同名 Skill 文件内容不同，会在复制前报出冲突并保留原文件，请先核对版本。安装后开启新的 Agent 会话，确认它能发现两份 Skill；不要只复制 SKILL.md，否则引用资料不完整。

macOS/Linux 或其他 Agent 可将两个完整目录放到该 Agent 文档要求的 Skill 路径；避免覆盖已有自定义内容。Codex 的技能发现路径参考 [官方 Skills 说明](https://developers.openai.com/codex/skills)。

## 3. 创建自己账号的 MCP 连接

打开「更多设置 → 账号中心 → Agent 连接」或[网页授权中心](https://ai.zhongcaowa.cn/bosstodo/account/agents)，为每个助手创建一个可撤销的专属连接。核对读写权限后再授权。使用 `3.0.0-rc.1` 时，桌面端的「复制给 Agent」包含真实密钥，只可粘贴到安全的 MCP 配置入口；发给聊天的指令请用本页上方的无密钥版本。

Token 只应交给你信任的 Agent 的密钥设置或受保护环境。不要把真实 Token 写到仓库、Skill、README、任务详情或普通聊天。撤销该连接后，旧 Token 不再拥有授权。

## 4. 在 Codex 登记 MCP

编辑自己机器的 ~/.codex/config.toml，添加：

~~~toml
[mcp_servers.bosstodo]
url = "https://ai.zhongcaowa.cn/bosstodo/mcp"
bearer_token_env_var = "BOSSTODO_MCP_TOKEN"
~~~

将 BOSSTODO_MCP_TOKEN 通过本机密钥管理或受保护环境提供给 Codex 启动进程。以上配置只引用变量名，不包含 Token 值。其他部署使用账号中心给出的 MCP URL。

重启或重新加载 Codex。可运行 codex mcp list 查看登记情况，然后让 Agent 只读调用 get_context，核对当前账号、空间、时间和权限。正式格式以 [Codex 官方 MCP 文档](https://developers.openai.com/codex/mcp) 为准。

其他支持 MCP 的 Agent：新增 Streamable HTTP server，填写实际 URL，在该 Agent 支持的密钥字段中配置 Bearer 授权。各客户端的变量引用语法不同，不要把示例变量名当作真实 Token 发给服务。

## 5. 验收与开始使用

先确认两份 Skill 已被发现，再确认 BossTodo MCP 工具已挂载，最后成功回读 get_context。只看到配置文本、连接名称或 HTTP 200 都不能代替这一步。

连接通过后可交代「一小时后开会」，或「小王明天交方案，提前提醒我看进度」。Agent 按 Skill 先查询，生成必要的预览，在相应授权范围内提交，再回读真正保存的时间、负责人和提醒。

用户明确的自定义提醒优先。Skill 当前通用会议规则为会前 30、5 分钟；README 的 10、3 分钟是演示账号已确认的偏好。

## 当前云服务兼容状态

预发布版 `3.0.0-rc.1` 及当前开发源码使用同步协议 **3**；历史安装包 `3.0.0-dev.2` 使用协议 **2**。线上登录默认地址已核对为 `https://ai.zhongcaowa.cn/bosstodo`。

2026 年 12 月 26 日，公网服务已从同步协议 **1** 升至协议 **3**。实际版本以[云端发现信息](https://ai.zhongcaowa.cn/bosstodo/.well-known/bosstodo)为准。请分别核对桌面端同步状态和 Agent 的 `get_context` 结果。

具体 MCP 业务合同见 [工具说明](../skills/bosstodo-mcp/references/api.md)。
