# BossTodo AI 秘书 Skill

[简体中文](SKILL-INVENTORY.md) · [English](#english)

本版本只提供一个 `bosstodo` Skill，共 28 个文件。它合并了原先分开维护的秘书判断与 MCP 操作规则，用户只需安装一次。

| 目录 | 职责 |
| --- | --- |
| [SKILL.md](../skills/bosstodo/SKILL.md) | 秘书定位、一次性配对、授权、会议提醒、交办与跟进 |
| [references/](../skills/bosstodo/references) | 场景、数据模型、MCP 工具合同、客户端操作与回复规范 |
| [evals/](../skills/bosstodo/evals/evals.json) | 41 条秘书场景评测 |
| [scripts/](../skills/bosstodo/scripts) | 文件完整性、导航、敏感信息和 frontmatter 检查；`check_task_titles.py` 在提交前校验事项标题 |

Windows 安装包附带完整目录和安装脚本。独立压缩包使用相同布局，不包含 Python 字节码或本机缓存。不要只分发入口文件。Skill 中的案例只使用占位的人名、公司和项目名；`check_secretary_skill.py` 发现真实名称时会报 `sensitive_term`，修正后才能发布。

## English

This release contains one unified `bosstodo` Skill with 28 files. It combines the former secretary and MCP instructions behind one installation entry point. References cover scenarios, data contracts, client setup and response guidance; the package also includes 41 scenario evaluations and validation scripts for file integrity, navigation, sensitive terms and frontmatter; `check_task_titles.py` validates task titles before submission. Keep the complete folder when redistributing it. Examples only use placeholder names, companies and projects; `check_secretary_skill.py` reports `sensitive_term` when a real name slips in, and the Skill must not be published until it is fixed.
