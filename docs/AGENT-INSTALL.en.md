# Give your AI assistant access to BossTodo

[简体中文](AGENT-INSTALL.md) · **English** · [Back to the README](../README.en.md)

[Windows x64 installer](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.0-rc.1/BossTodo.Setup.3.0.0-rc.1.exe) · [Both Skills in one ZIP](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.0-rc.1/BossTodo-Skills-3.0.0-rc.1.zip) · [Authorization portal](https://ai.zhongcaowa.cn/bosstodo/account/agents)

## 1. Sign in and authorize an assistant

In the Windows app, open Settings → Account Center → Cloud Sync. Sign in or register using `https://ai.zhongcaowa.cn/bosstodo`. Signing in to the web portal alone doesn't sign you in to the desktop client.

Open Agent Connections or the [web portal](https://ai.zhongcaowa.cn/bosstodo/account/agents) with the same account. Name the assistant, review permissions and authorize it. Use a separate connection for each assistant so you can revoke one without affecting the others.

Save the token in the client's secure settings or supply it through a protected `BOSSTODO_MCP_TOKEN` environment variable. **In desktop version `3.0.0-rc.1`, “Copy for Agent” includes the token.** Paste that configuration only into a secure MCP settings field. For a chat, use the instructions below.

## 2. Ask your assistant to finish setup

For Codex, Claude Code, WorkBuddy or another client that supports remote MCP and Bearer authentication, paste this into a new conversation. Replace the endpoint if you use a different service.

```text
Please connect BossTodo. Check for ai-secretary-codex-core and bosstodo-mcp. Prefer the two complete Skills bundled with the desktop client. Preserve any local customizations.
If needed, download https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.0-rc.1/BossTodo-Skills-3.0.0-rc.1.zip and verify SHA-256 6bd5591ca21abc85187e9b0a1ac337e0983348ec6f9238cd3fb6048d18b9a24c before extracting and installing both Skills for this client.
Register bosstodo using Streamable HTTP at https://ai.zhongcaowa.cn/bosstodo/mcp. Read the Bearer token from secure settings or BOSSTODO_MCP_TOKEN. If missing, direct me to secure settings. Never ask for or display the token in chat.
Reload. Check that both Skills are available and verify the account, workspace and permissions with tools/list and read-only get_context. Report any unfinished steps. Do not create a test task.
```

## 3. Manual setup

The secretary Skill plans work and follows up. The MCP Skill reads and updates your tasks. On Windows, run `pwsh -NoProfile -File scripts/install-skills.ps1` in the extracted ZIP or the installed app's `resources` folder. This installs both into `~/.agents/skills`, skips identical files and stops on conflicts. It doesn't configure MCP.

For [Codex](https://developers.openai.com/codex/mcp/), add this to `~/.codex/config.toml`:

```toml
[mcp_servers.bosstodo]
url = "https://ai.zhongcaowa.cn/bosstodo/mcp"
bearer_token_env_var = "BOSSTODO_MCP_TOKEN"
```

For [Claude Code](https://code.claude.com/docs/en/mcp) and other clients, use the client's own remote HTTP server settings. Install both complete Skill directories in its supported location. The ability to install Skills and change MCP settings varies by client and version.

## 4. Verify

Reload the client or start a new session. Confirm both Skills are available, check `tools/list` and run `get_context` to verify the intended account and permissions. Check desktop sync separately. Then try: “I have a meeting in an hour. Remind me ten minutes before it starts.”

The public service moved to sync protocol 3 on December 26, 2026. Check the [live discovery document](https://ai.zhongcaowa.cn/bosstodo/.well-known/bosstodo) for the current version. The `rc.1` desktop client requires protocol 3. For local development use `http://127.0.0.1:14318/bosstodo`; port 15432 belongs to PostgreSQL.
