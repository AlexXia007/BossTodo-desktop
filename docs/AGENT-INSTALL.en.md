# Connect the BossTodo AI Secretary

[简体中文](AGENT-INSTALL.md) · **English** · [Back to README](../README.en.md)

## Start here

1. Install [BossTodo 3.0.2 for Windows x64](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.2/BossTodo.Setup.3.0.2.exe) and sign in or register. You can also start with a local list.
2. Open **Account Center → AI Secretary** and choose **Connect a new AI assistant**. A new installation opens this flow in the workspace.
3. Select **Copy for AI**. Use **Custom permissions** first if you want to limit access.
4. Paste the instructions into Codex, Claude Code, WorkBuddy or another compatible assistant. Wait for its connection report.

The instructions include installation guidance, a Skill download, service addresses and a one-time pairing credential. The credential expires after ten minutes and can be exchanged once. The assistant receives its own persistent credential in the exchange response and stores it in protected configuration. Desktop and web interfaces do not display that persistent credential.

Your assistant installs the complete `bosstodo` Skill, registers remote MCP, reloads and calls read-only `get_context`. BossTodo shows **Your AI secretary is ready** only after the actual tool read succeeds. Try:

> I have a meeting in an hour. Remind me to prepare beforehand.

## Manage connections

The desktop **Account Center → AI Secretary** and the [web center](https://ai.zhongcaowa.cn/bosstodo/account/agents) provide the same controls:

- Names are generated from the assistant and device, and can be changed later.
- Each assistant has independent permissions that can be changed at any time.
- Re-pairing rotates that assistant's previous credential when the new pairing completes.
- Disconnecting one assistant leaves other assistants and all BossTodo items intact.

## Manual installation

If your client cannot configure itself, download [BossTodo-Skills-3.0.2.zip](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.2/BossTodo-Skills-3.0.2.zip). Verify the SHA-256 supplied in your pairing instructions, then install the complete `skills/bosstodo` folder.

If you previously installed the two retired Skills (`ai-secretary-codex-core`, `bosstodo-mcp`), delete their folders and keep only `skills/bosstodo`. The retired versions are no longer maintained and should not be distributed alongside the current Skill.

Run this from the repository or extracted archive:

```powershell
pwsh -NoProfile -File scripts/install-skills.ps1
```

The script installs into the current user's `.agents/skills`. Use `-Scope Project -ProjectRoot <path>` for a project. A differing existing file stops installation without overwriting your changes. Keep the references and validation scripts as well as `SKILL.md`.

### Codex

Add this to `~/.codex/config.toml`:

```toml
[mcp_servers.bosstodo]
url = "https://ai.zhongcaowa.cn/bosstodo/mcp"
bearer_token_env_var = "BOSSTODO_MCP_TOKEN"
```

Provide the persistent credential through a supported secret mechanism or protected environment. If only environment variables are supported, load `BOSSTODO_MCP_TOKEN` from a startup file readable only by the current user. After reloading, `codex mcp list` is a useful configuration check; actual `tools/list` and `get_context` results are required.

### Claude Code and WorkBuddy

Use the client's remote MCP configuration with Streamable HTTP, the address from the pairing instructions and the persistent credential returned by the exchange. Configuration files and secret references vary by client version. Follow the current client documentation instead of copying another client's syntax.

## Troubleshooting

- **Pairing expired or was used**: Start a new pairing and send the new instructions to your assistant.
- **Skill is installed but tools are missing**: Check that remote MCP is enabled, reload the client and confirm BossTodo appears in `tools/list`.
- **Connected but writes fail**: Open **Manage** and review the assistant's permissions. Keep read access for a read-only assistant and grant write access only as needed.
- **Copy fails**: Use the manual copy area. The clipboard may still contain an older value; do not reuse an old pairing code.
- **New computer or assistant**: Create a separate connection and disconnect the old one when appropriate.

Connection checks do not create test items. Configuration text, HTTP 200 or a running service is not a substitute for a real business read.

## Development

Production builds default to `https://ai.zhongcaowa.cn/bosstodo`. Development builds use `http://127.0.0.1:14318/bosstodo`, with MCP at `/mcp`. Local PostgreSQL uses port `15432`, which is not a sign-in endpoint.

The current desktop and cloud service use sync protocol **3**. Check the live [service discovery document](https://ai.zhongcaowa.cn/bosstodo/.well-known/bosstodo) for deployed capabilities.

## Attribution

BossTodo is an independent derivative of MoliTodo. Original MIT licensing and copyright are retained. Development is independent and does not track or merge later upstream releases. Skills contain no passwords or access credentials.
