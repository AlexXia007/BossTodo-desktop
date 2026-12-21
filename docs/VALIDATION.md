# Public source validation

Source version: `3.0.0-dev.1`. Validation applies to the curated desktop source, not to a production cloud deployment.

- Dependencies installed from `package-lock.json` with `npm ci --ignore-scripts`, followed by `npm run postinstall`; Electron installation and the SQLite native rebuild completed.
- `npm test`: branding, task links, pomodoro transitions, reminder deduplication and schedule/repeat rules passed.
- `npm run build:renderer`: passed.
- `node scripts/public-smoke.cjs`: isolated Electron startup passed, reporting BossTodo `3.0.0-dev.1` with two application windows. This check does not establish cloud login or task workflow acceptance.
- Source provenance is recorded in `UPSTREAM.md`; subsequent development is independent, with no source-project update checks.
- Export review: 69 JavaScript syntax checks passed; no recognized credential patterns or private deployment/account identifiers were found in the selected files. Pattern scanning does not prove the absence of every sensitive value.
- Dependency audit at export: 0 critical, 0 high, 13 moderate advisories. This is a recorded result, not a permanent security guarantee.

Windows startup was checked. macOS packaging, a fresh installer built from this public snapshot, real cloud accounts, multi-device synchronization and remote MCP were not revalidated in this export.
