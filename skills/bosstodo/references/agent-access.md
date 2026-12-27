# 连接、授权与客户端操作

## 一次性配对

用户在 BossTodo 选择「连接新的 AI 助手」并复制指令后，Agent 才开始配对。配对码有效期为 10 分钟，只能兑换一次；它不是长期密钥。兑换响应中的 `token` 用于后续 MCP 请求，保存到当前客户端支持的受保护配置。不要向用户索要账号密码，也不要把任何凭证写入 Skill、任务、仓库、普通日志或回复。

配对接口使用 POST JSON：

```json
{
  "pairingCode": "指令中的一次性配对码",
  "clientName": "Codex",
  "deviceName": "办公电脑"
}
```

`clientName` 和 `deviceName` 只用于生成用户可识别的连接名称。成功后重新加载客户端，确认 `bosstodo` Skill 已发现，再读取实际 `tools/list` 并调用只读 `get_context`。只有账号、默认空间、权限和当前时间回读成功，才能报告「已连接」。不创建测试事项。

## 持续授权

- MCP 使用 Streamable HTTP 和 `Authorization: Bearer <持续凭证>`。
- 账号和默认空间由授权解析，Agent 不指定其他账号或空间。
- 用户可在 BossTodo 账号中心修改名称、调整权限、重新配对或断开单个助手。重新配对会让该助手旧凭证失效，其他助手不受影响。
- 用户主动撤销或凭证到期后，旧凭证不能继续使用。不要用本机 HTTP、CLI、数据库或其他待办系统代替。

## Codex

在当前用户的 `~/.codex/config.toml` 登记：

```toml
[mcp_servers.bosstodo]
url = "配对指令中的 MCP 地址"
bearer_token_env_var = "BOSSTODO_MCP_TOKEN"
```

持续凭证通过 Codex 支持的密钥机制或受保护环境提供。只使用环境变量时，可将 `BOSSTODO_MCP_TOKEN` 放在仅当前用户可读的启动配置中，并在启动 Codex 时加载；不要把值直接写进共享配置或聊天。随后重新加载 Codex 并运行 `codex mcp list` 辅助核对，但仍须以实际工具回读为准。

## Claude Code

使用当前客户端支持的远程 MCP 配置入口登记同名服务，传输选择 Streamable HTTP，授权放在客户端的密钥字段或受保护环境。配置文件名、命令和密钥引用以当前安装版本为准，不套用 Codex 的语法。无法确认配置方式时停止并给出手动安装入口。

## WorkBuddy 与其他兼容助手

使用该客户端的远程 MCP 和 Skill 安装入口。支持自动配置时由 Agent 完成相同步骤；不支持时提供：

1. 下载并校验指令中的 Skill 包，安装完整的 `skills/bosstodo`。
2. 在 MCP 设置中新增 Streamable HTTP 服务，填写指令地址和兑换得到的持续凭证。
3. 重新加载后检查 Skill、工具列表和 `get_context`。

## 办理事项时的授权

- 简单、本人执行、时间明确的一次性新事项，先查重和内部预览，再用 `confirmationMode: "direct_instruction"` 和完整真实原话提交，不重复确认。
- 其他安排展示当前版本，老板回复「好 / 确认 / 安排吧」或明确执行当前安排的编号后再提交。局部身份或时间选择不等于整份计划确认。
- 写入必须带真实 `confirmationId`、`expectedVersion` 和稳定幂等键。写后回读任务、负责人、时间、提醒和状态；只有 `data.verified: true` 且回读一致才报告完成。
- 修改和返工保留原任务 ID；验收退回使用 `review_task accepted:false`；提醒处理使用 `resolve_reminder`。
- 账号网页只作为老板主动要求时的备用确认入口，Agent 不能自行扩大授权或代替老板确认。

完整业务合同见 `references/api.md`，确认规则见 `references/confirmation-and-mutation.md`。
