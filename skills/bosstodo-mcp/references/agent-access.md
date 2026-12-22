# 授权与账号隔离

老板只在 BossTodo/Keycloak 的正常登录页输入账号密码。登录后优先在 BossTodo 的“账号与同步 → 管理 Agent Key”中为每个 Agent 生成独立、可撤销的 Agent Token/API Key，也可使用浏览器授权页作为备用入口；Agent 不收集密码，不保存访问令牌到文件、任务、日志或 Skill。Key 只在创建或重新生成成功后显示一次，重新生成同一 Agent 会让旧 Token 失效。

- MCP 地址来自部署服务的 `/.well-known/bosstodo`，使用 Streamable HTTP。安装本技能后，Agent 先读取 `BOSSTODO_MCP_URL`与 `BOSSTODO_MCP_TOKEN`；缺少时只询问 MCP 地址和 Token，不询问账号密码。
- Agent 使用 `Authorization: Bearer <BOSSTODO_MCP_TOKEN>` 连接；撤销或重新授权立即阻止旧 Token 继续调用。
- 设置页“复制给 Agent”生成的是 MCP 接入配置包。粘贴到普通聊天框只会提供连接参数，不会自动把服务注册到当前 Agent 的工具注册表；注册表中没有 BossTodo 工具时必须明确报告“尚未挂载”。
- 收到接入配置后，不得在回复或日志中回显 Token；先完成当前客户端的 MCP 注册和重载，再只读调用 `get_context` 验证。未发现工具或验证失败时停止写入，不得用本机 API、CLI、Dida365 或数据库替代。
- 账号、默认空间从登录身份解析；不得用改 `spaceId` 访问其他空间。
- 账号设置中的授权和撤销只能由老板操作。简单明确新事项先查重、内部预览，按 `confirmationMode: "direct_instruction"` 和完整真实原话提交，不二次确认。其他草稿在当前对话明确回复“好/确认/安排吧”，或选择明确执行当前安排的编号“1”后，以 `confirmationMode: "conversation"` 提交；网页只作老板主动要求的备用确认路径。局部身份或时间选择不等于整份计划确认，孤立数字不猜。
- 确认绑定内容哈希、版本、账号、空间和 Agent，有效期有限；变化必须重新核对。
- 工具参数支持 `confirmationId`、`idempotencyKey`、`expectedVersion`；SDK 也支持对应请求头，其中幂等头名为 `Idempotency-Key`。两处同时传入必须一致。
- 本阶段不提供 CLI 或本机 MCP Bridge。缺少 MCP 地址或 Token 时停止写入，不通过 shell 获取用户令牌。
