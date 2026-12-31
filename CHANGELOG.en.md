# Changelog

[简体中文](CHANGELOG.md) · **English** · [Back to the README](README.en.md)

## [3.0.9] - 2027-01-01 · Stable

- Check for updates at startup and daily; download new versions automatically, with a sidebar indicator and installation after a click.
- Narrow the app rail and task navigation while retaining resize and collapse.
- Abandoned or deleted predecessors no longer lock their successors.
- Use circular step numbers and seven colours to distinguish task chains.
- Show assignee, collaborators and list beneath reminder titles, wrapping in narrow windows.
- Keep the Pause button label while returning the task to To do; preserve compatibility with historical paused records.
- Scroll time options to the selected value; choose the preset nearest one hour ahead when no preset matches.

## [3.0.8] - 2026-12-30 · Stable

- The floating entry now fills its square with the brand icon, without an outer white border or frame, retaining the blue background, white speech bubble and orange check.
- The count badge remains overlaid in the top-right corner without shrinking the icon. Single-click opens the reminder list, double-click opens task management, and dragging moves the entry.

## [3.0.7] - 2026-12-30 · Stable

- Task cards carry one context line under the title: a "Waiting for …" chip when a predecessor blocks the item, otherwise the source excerpt. The repeated "N predecessors", "Waiting for completion" and "Unlocks after completion" lines are gone, and blocked titles keep their normal colour.
- Time and status sit right after the title. "To do" is no longer shown; In progress, Paused and Pending review still are. Overdue times are red, other times keep the normal colour.
- The assignee always sits at the far right of the card with a person icon: "Boss" when you own it, the contact's name when it is delegated.
- Predecessors and successors form one cluster in the list, placed where the predecessor sits and ordered predecessor → successor; in descending order the cluster position flips while the inner order stays.

## [3.0.6] - 2026-12-30 · Stable

- The AI secretary Skill moves to 1.1.0 and is scrubbed: real names, companies and projects in its examples are replaced with placeholders, so sharing the Skill no longer exposes private information.
- The Skill self-check now reports `sensitive_term` and blocks publishing when a real name slips in; the script keeps only digests and no longer contains the names themselves.
- New title rules: a task title states "subject + precise action + item", 8 Chinese characters by default, with time kept in the due date and reminders; `check_task_titles.py` validates titles before submission, and the eval set grows to 41.

## [3.0.5] - 2026-12-30 · Stable

- The sidebar "Lists" section collapses from a chevron on the right like "Archive", and the add button sits right after the "Lists" label; groups can be reordered by press-and-hold and dragging up or down (Inbox stays first); new groups automatically get colours in red, orange, yellow, green, cyan, blue, purple order, then further hue sets.
- The top-right sort button now reads "Sort" and opens the Group and Sort options; the view switch reads "Tasks / List / Gantt" in that order.
- The floating entry now shows the square logo with a white ring that hugs its edges. The logo stays square and centred instead of being squeezed into a tall shape, and the count badge floats at the top-right corner without taking space from the logo.
- The reminder centre list now uses the light theme: the heavy dark separators between rows are gone, and hovering a row highlights it with a light tint and a clear title.
- The sort button at the top right of the task list is now "Group & sort": group by time or by list (sections follow the sidebar lists); the "All" view now also splits by date, with unscheduled tasks in a "To schedule" section; sort by time ascending or descending only ("Default order" is gone), and both choices are remembered.
- While a focus session runs, the "Pomodoro" icon on the left rail shows a thin ring for the remaining time with a small dot at its end that ticks once per second; the dot holds when paused, the ring hides when no session is active, and the tooltip includes the remaining time.
- The task detail footer keeps only "Start" and "Complete" as primary actions, shows "Pause" while doing and "Reopen" when done; "Later" and "Reschedule" are secondary (the options close when you click elsewhere), and the "More" menu holds "Complete and add follow-up", "Abandon" and "Delete"; Abandon moves the task straight to Abandoned and Delete straight to the trash without a confirmation, while only "Delete permanently" inside the trash asks first.
- "Complete and add follow-up" completes the current item and creates a follow-up that depends on it, defaults to today, inherits the list and assignee, and lets you change the assignee.
- Predecessors and successors are now a timeline: the current task sits in the middle, predecessors above and successors below, with add buttons at the top and bottom, search or create, and expandable details.
- The board context menu is ordered by how often actions are used: Pin / Start focus / Assign → Add subtask / Add predecessor or successor → Duplicate / Copy link → Abandon / Delete; "Add subtask" merges creating and linking existing tasks.
- The "Assign to" popover filters instantly by organization relationship (Internal / External), company and department, keeps "Me" first, and offers "New contact" when a search finds nothing.
- Delete moves a task to the trash; inside the trash you can restore it or delete it permanently, with the confirmation "Permanently delete?".
- Reminder popup actions are now "Start" and "Complete" as primary buttons, "Remind me later" and "Reschedule" as secondary buttons with direct rescheduling, and everything else in the overflow menu with shorter copy.
- Fixed "Duplicate" failing with "An object could not be cloned", and the reminder popup growing wider on fractional Windows scaling or being snapped larger while dragged.
- New icon for the installer, the app and the floating entry: a white speech bubble with an orange check on a blue tile, signed “boss” in the corner. The floating entry no longer shows the letter B. The tray icon is a white bubble with an orange check that stays legible on dark and light taskbars.
- Tray menu order is now Open task manager, Floating entry, Settings, Quit. Double-clicking the tray icon shows the task manager window; right-click opens the menu immediately, and a single click waits for the double-click window before showing it so a double-click is never interrupted.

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
