# BossTodo Agent Skills

This directory contains the two project Skills required for the Agent secretary workflow:

- ai-secretary-codex-core: understand a natural-language instruction, model people and timing, prepare a task plan, and follow up only within the user's authorization.
- bosstodo-mcp: connect to BossTodo using authenticated remote MCP, follow the actual tool contract, and verify reads and writes.

The desktop application does not run these Skills or contain an AI model. Install the Skills into the Agent runtime, then configure MCP as a separate step. Copied configuration text alone does not register MCP tools. From the repository root, install into the current user's Skill folder with the script installer; the Windows app also bundles it under resources/scripts.

The root MIT license applies to the published project files. Retain the original MoliTodo attribution when redistributing the derivative source.

Run: pwsh -NoProfile -File scripts/install-skills.ps1 from the repository root.

See [安装指南](../docs/AGENT-INSTALL.md) for Codex setup, MCP configuration, and the current cloud compatibility status.
