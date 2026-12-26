# Public source validation

## Current README screenshots: 2026-12-25

`node scripts/capture-product-screenshots.cjs` runs the current Electron source with a new temporary profile, fictional fixtures and a fixed simulated timeline. It verifies the compact sidebar (收集箱、今天、明天、最近 7 天、全部、我负责、我分配), hidden status section, meeting reminder offsets, project dependencies and follow-up readback before completing the report. It captures eleven product images, including the independent interface/secretary name settings and custom navigation.

`node scripts/verify-readme-assets.cjs` checks that README and product-story product image references target this set and match the local capture manifest. Images are distributed as immutable assets in the `boss-todo-ui-2026-12-25` showcase release; no installer is attached. The three dialogue cards still reference the previously recorded model conversations and are not new model evaluations.

`README.md`, `docs/AGENT-INSTALL.md` and `CHANGELOG.md` use Chinese. Each has an English `.en.md` counterpart. `node scripts/verify-bilingual-docs.cjs` verifies the language switches, localized image descriptions, download targets and version history. Keep unreleased source changes separate from installers and deployments. The public service moved to protocol 3 on December 26, 2026; earlier release checks below describe their original test environments.

The current source also includes tested data settings/updater behavior and independent secretary/display names. The existing `3.0.0-dev.2` binary predates these changes; the next package version is determined by `package.json` and the release gate. Capturing these screens does not establish public cloud deployment, model behavior or an updated installer.

## Current development source: owner defaults and navigation

The current source uses sync protocol 3 / @bosstodo/sync-contract 3.0.0. Responsibility accepts only boss or contact; omitted owners default to boss, including children. Existing delegated ownership survives ordinary edits and hierarchy moves. Deleting a contact explicitly returns its assigned tasks to boss with identity events. Multi-person rework with no unique prior deliverer stays with boss and keeps its attention flag. These changes require a matching server and do not upgrade an existing database or production deployment.

Navigation starts without responsibility or time restrictions and shows unfinished tasks by default; completed visibility remains a separate explicit control. The optional status sidebar contains todo, doing and done. Pause/resume remains a task action, outside the navigation. Yesterday, the day after tomorrow and a configurable 1–90 calendar-day window can be added; the window includes today. Hiding a shortcut does not hide an active filter.

The source checks are scripts/bosstodo-task-responsibility-smoke.cjs, scripts/bosstodo-time-filter-smoke.cjs and scripts/bosstodo-sidebar-e2e.cjs, supplemented by the core, sync foundation, detail and pane interaction checks. The dev.2 release below is a historical binary and does not contain these new source changes.

## 3.0.0-dev.2 release checks

This release adds the two complete Agent Skills, the Skill installer and MCP setup guide, and the production default URL https://ai.zhongcaowa.cn/bosstodo. Development still defaults to the loopback service; explicit service configuration has priority.

The reproducible release gate is scripts/verify-public-release.ps1: validate manifest/lock consistency and Skill references, test installation and conflicts in separate temporary directories, run desktop smoke tests, build the Windows NSIS installer, compare packaged Skill contents with the source, and open the packaged login settings in an isolated profile to verify the displayed default and editable service URL. It also builds a standalone Skills ZIP and checks its entry layout.

The gate saves its actual result to tmp/release-dev2/windows/package-verification.json. The default login screenshot is taken from that packaged executable, not a separately fabricated settings screen.

The release gate passed for 3.0.0-dev.2: both Skill metadata validators, the secretary structure check with 38 scenarios, navigation tests, isolated install/reinstall and conflict preservation, desktop smoke tests, renderer build, NSIS packaging, all 28 packaged Skill file hashes, and the real packaged login-page default/editability checks. The standalone Skill ZIP contains both complete folders and excludes Python bytecode.

Public registration, successful login, live account synchronization and live MCP get_context have not been verified in this release: the public discovery endpoint advertises protocol 1 while the client requires protocol 2. The existing protocol validation is retained. Skills can be installed in advance; a working account connection additionally requires compatible server deployment.

The records below describe the original 3.0.0-dev.1 source export and homepage demo, rather than a claim of new live-cloud acceptance.

Source version: `3.0.0-dev.1`. Validation applies to the curated desktop source, not to a production cloud deployment.

- Dependencies installed from `package-lock.json` with `npm ci --ignore-scripts`, followed by `npm run postinstall`; Electron installation and the SQLite native rebuild completed.
- `npm test`: branding, task links, pomodoro transitions, reminder deduplication and schedule/repeat rules passed.
- `npm run build:renderer`: passed.
- `node scripts/public-smoke.cjs`: isolated Electron startup passed, reporting BossTodo `3.0.0-dev.1` with two application windows. This check does not establish cloud login or task workflow acceptance.
- Source provenance is recorded in `UPSTREAM.md`; subsequent development is independent, with no source-project update checks.
- Export review: 69 JavaScript syntax checks passed; no recognized credential patterns or private deployment/account identifiers were found in the selected files. Pattern scanning does not prove the absence of every sensitive value.
- Dependency audit at export: 0 critical, 0 high, 13 moderate advisories. This is a recorded result, not a permanent security guarantee.

## Homepage scenario evidence

- Three planning conversations were sent to `gpt-6.1-sol` using the project secretary planning rules: a meeting in one hour; a delegated customer proposal; a one-week customer proposal plan. All contacts and business details are fictional.
- The meeting user message only requested a meeting in one hour. The test supplied this fictional account preference separately: prepare 10 minutes before and enter 3 minutes before. The model calculated 14:50 and 14:57 for a 15:00 meeting and returned a draft that still required confirmation.
- The delegated plan suggested a one-hour-before progress check and kept the eventual review with the boss. It did not send a message or claim the employee had already promised a separate interim time.
- The complex model plan contained five subtask nodes and verified dependency edges: requirements to quotation/presentation, both to approval, and approval to customer presentation.
- The plans were reviewed and written into an isolated local Electron profile. No production data or account was used. Test screenshots advanced a virtual clock; they do not claim a wall-clock hour was observed.
- The model planning run and desktop write were separate stages: the real model returned a proposal, then a reviewed fixture mapped contact keys and wrote it through the existing desktop IPC. This is not an end-to-end production MCP conversation test.
- The application reminder was triggered in that isolated instance. After selecting “已跟进，等结果” and 30 minutes, readback confirmed an `asked_waiting` event and a scheduled `waiting_reply` reminder on the original task.
- Screenshots were taken from real Electron windows. Dialogue cards were rendered from the actual model response and are labeled as planning examples, not product chat UI.
- The 12 PNG assets are distributed via the public `boss-todo-story-2026-12-21` showcase release. Nine are application captures and three are formatted model transcripts. Source SVGs and the private test runtime are not product screenshots or included application functionality.

Windows startup was checked. macOS packaging, a fresh installer built from this public snapshot, real cloud accounts, multi-device synchronization and remote MCP were not revalidated in this export.
