# Changelog

[简体中文](CHANGELOG.md) · **English** · [Back to the README](README.en.md)

## [3.0.4] - 2026-12-27 · Stable

- Connecting an assistant now opens a dialog with the full instructions, a copy button and a “Copied to clipboard, ready to paste” confirmation.
- The waiting status moves above the assistant list and only one status message is shown at a time, so errors and success notices no longer stack.

## [3.0.3] - 2026-12-27 · Stable

- Fix **Copy again** during pairing reporting incomplete instructions. Status polling no longer overwrites the one-time pairing instructions.

## [3.0.2] - 2026-12-27 · Stable

- After changing access permissions, the notice now explains that added permissions take effect after re-pairing. Removed permissions still apply immediately.

## [3.0.1] - 2026-12-27 · Stable

- Fix cloud sync rejecting the stable `3.0.0` client as older than `3.0.0-dev.1`. Version comparison now follows SemVer, so a prerelease sorts below the stable release of the same core version.
- Align the minimum client version with the published stable `3.0.0`.
- Add a regression test for sync contract version comparison and include it in the default test run.

## [3.0.0] - 2026-12-27 · Stable

- Redesign first-run setup around **Connect my AI secretary**: welcome, copy, wait for connection and start using.
- Merge the secretary and MCP guidance into one `bosstodo` AI Secretary Skill while retaining meeting, delegation, reminder and verified-write behavior.
- Add single-use pairing credentials that expire after ten minutes. Persistent credentials are returned only to the Agent during exchange.
- Unify desktop and web connection management with automatic names, recent use, independent permissions, re-pairing and independent disconnection.
- Detect connection status automatically and retry transient failures. Manual installation remains available for clients without automatic setup.
- Update Chinese and English guides and align the application, installer, Skill archive and changelog on `3.0.0`.

### Update experience

- Automatic and manual checks now show the installed version and “No updates available” when the update channel is empty. Previously this triggered an incomplete response error. Withdrawn downloads still cannot be installed.

### 3.0.0-rc.2 source changes

- Add a dismissible sign-in prompt on first use and a shortcut to Agent Connections after sign-in.
- Offer a direct Skills download. “Copy for Agent” provides setup and verification instructions. Copy the token separately.
- Split the README, setup guide and changelog by language. Cover Codex, Claude Code and WorkBuddy.

## 2026-12-26 · Cloud

The public service now supports sync protocol 3. The desktop download is still the release candidate below.

## [3.0.0-rc.1] - 2026-12-25 · Prerelease

Windows x64 installer prerelease. The built installer and Skill archive are distributed in the `boss-todo-3.0.0-rc.1` GitHub release.

### Changed

- Show the production BossTodo URL in production sign-in. In development, use `http://127.0.0.1:14318/bosstodo` and explain that PostgreSQL on port 15432 is not a login endpoint.

- Set the desktop and installer to version `3.0.0-rc.1`; the release gate checks `package.json` and both lockfile versions before packaging.

- Add a prerelease version-bump tool and document monotonic versioning in the contributor guide.

### Compatibility

- At release time the public service advertised protocol 1 while this installer required protocol 3. The packaged UI and default URL were verified, but live sync was not tested in that build.

- Release gate passed: package/lock version agreement, prerelease version rules, Skill checks and installation-conflict handling, desktop product tests, renderer build, Windows x64 installer, packaged Skills verification and isolated packaged sign-in UI. The Windows binaries are not code-signed in this build environment.

### Earlier development notes

- Add automatic update checks, download progress, update prompts and recovery handling in the current desktop source.

- Redesign data-management settings with usage statistics and a safer clear-data review.

- Deliver current secretary preferences with authorized BossTodo MCP tool results; separate the local interface label from the account-synced name the secretary uses.

- Simplify the default task navigation. Keep Inbox, Today, Tomorrow, Recent 7 Days and All visible; allow status, responsibility and extra date views to be configured.

- Improve reminder follow-up so the user can record an update and schedule the next reply check on the original task.

- Refresh the README product screenshots from the current isolated Electron source with fictional data and a simulated timeline.

### Compatibility and validation

- `boss-todo-ui-2026-12-25` is a screenshot asset release only; it contains no installer.

## [3.0.0-dev.2] - 2026-12-22 · Prerelease

Published on GitHub on 2026-12-22 as a Windows x64 prerelease. This entry describes that release, not later source-branch work.

### Added

- Set the default sign-in service URL to `https://ai.zhongcaowa.cn/bosstodo`, while keeping the development default and custom server option.

- Bundle the complete `ai-secretary-codex-core` and `bosstodo-mcp` Skills, their references, evaluations and checks in the Windows installer; add the Skill installer and MCP setup guide.

- Publish a standalone `BossTodo-Skills-3.0.0-dev.2.zip` archive.

### Validation and limitation

- Validated Skill metadata and references, 38 secretary scenarios, isolated installation and conflict preservation, desktop smoke tests, renderer build, NSIS packaging, all 28 packaged Skill file hashes and the actual packaged sign-in page.

- At release time, the public discovery endpoint advertised sync protocol 1 while the client required protocol 2. Public registration, sign-in, synchronization and MCP business access were not verified; protocol checks remained enabled.
