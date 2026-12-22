# 两份项目 Skill

本版本完整附带两份项目 Skill，共 28 个原有文件。它们来自本项目维护的秘书与 MCP 能力，不是重新编写的简略提示词。

部分来源记录保留早期设计文档名称和日期；这些属于历史说明。执行时以当前 Skill 入口、随包 references 和实际 MCP tools/list 返回的合同为准。

| 目录 | 包含内容 |
| --- | --- |
| [ai-secretary-codex-core](../skills/ai-secretary-codex-core/SKILL.md) | SKILL.md、21 份参考资料、38 条评测场景、2 个校验/测试脚本，共 25 个文件 |
| [bosstodo-mcp](../skills/bosstodo-mcp/SKILL.md) | SKILL.md、MCP 工具合同与授权说明，共 3 个文件 |

两个目录需要一起安装。references/、evals/ 和 scripts/ 都应保留；Python 字节码和本机缓存不随包发布。文件夹名称是 Agent 识别名称，不要随意改名。

Windows 安装包将两个目录放在 resources/skills/，安装脚本位于 resources/scripts/install-skills.ps1。独立 Skills ZIP 使用相同布局，并附 MIT 许可及安装文档。

具体方法见 [安装 Skill 与 MCP](AGENT-INSTALL.md)。Skill 不包含账号密码或 Token，也不会代替用户授权 MCP。
