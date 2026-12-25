# 安装秘书 Skill 与连接 MCP

完整体验需要三部分：BossTodo 桌面客户端、两份秘书 Skill、已授权的 MCP 服务。Skill 告诉 Agent 怎样理解和跟进；MCP 让它在你的账号内办理事项。安装 Skill 不会自动注册 MCP 或授予账号权限。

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

在连接了兼容服务的 BossTodo 中打开「更多设置 → 账号中心 → Agent 连接」，创建一个可撤销的专属连接，使用「复制给 Agent」提供的真实 MCP URL。每个 Agent 建议使用独立连接。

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

最近访问公网发现接口仍返回同步协议 **1**，因此登录会被协议校验阻止。这个版本的安装页默认地址已验证；但公网服务注册、登录和同步尚未通过。每次连线上之前都要按实时发现接口判断，不能把地址可访问当作同步可用。

保留协议校验，不退回旧协议或绕过校验。部署当前源码需要匹配协议 3 的服务，并完成账号登录、同步与 MCP 业务回读。Skill 安装检查通过不代表公网 MCP 业务工具验证已通过。秘书称呼与每次工具结果携带最新偏好也需要相应的服务端实现。

具体 MCP 业务合同见 [工具说明](../skills/bosstodo-mcp/references/api.md)。
