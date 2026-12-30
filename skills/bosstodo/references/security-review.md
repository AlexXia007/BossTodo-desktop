# 安全与真实性检查

## 检查重点

- Skill、任务、日志和截图中不能出现 API Key、Token、Cookie 或私钥。
- 确认前不得调用写入接口。
- 没有真实外发工具时，不得声称已联系、已通知或已发送。
- BossTodo V2 不调用大模型，不读取或执行未知秘书接口。
- 模型评测必须显式使用环境变量提供密钥和模型，并记录模型名、响应耗时、超时和失败原因。
- 公开或分享 Skill 前必须脱敏：案例、评测和回复模板中的真实人名、公司名、项目名替换为张三/李四/甲公司等占位；自检出现 `sensitive_term` 时不得发布。

## 当前评测入口

- 本地结构检查：`python -X utf8 scripts/check_secretary_skill.py --check --json`
- 运行时检查通过已挂载的 MCP 调用 `get_context`，核对账号、空间和权限。
- 外部黑盒评测：`scripts/secretary-complex-model-runner.js`

外部黑盒评测没有密钥或模型时必须明确失败，不能从项目文档猜测或读取凭证。
