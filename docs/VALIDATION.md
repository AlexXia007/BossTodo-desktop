# Public source validation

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
