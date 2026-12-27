# BossTodo · A to-do list for the AI era

[简体中文](README.md) · **English**

**Give your everyday AI assistant a memory for follow-ups.**

> “Wang owes me the proposal by 5 tomorrow. Remind me at 4 to check in. I’ll review it when it arrives.”

Tell **Codex, Claude Code, WorkBuddy** or another compatible AI assistant. Through MCP, your assistant records the owner, deadline and reminder in BossTodo. At 4, a desktop alert prompts you to check in. If Wang needs another half hour, choose **Contacted, waiting for reply** and set a reminder for 4:30. The conversation notes and the next reminder stay on the same task.

[Download Windows x64](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.2/BossTodo.Setup.3.0.2.exe) · [Download the AI Secretary Skill](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.2/BossTodo-Skills-3.0.2.zip) · [Setup guide](docs/AGENT-INSTALL.en.md) · [Changelog](CHANGELOG.en.md)

![The BossTodo workspace with meetings, delegated work and a proposal](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/01-workspace-meeting.png)

## Start with the assistant you already use

1. **Sign in to BossTodo.** Local lists work without an account. For AI access, sign in or register under Settings → Account Center → Cloud Sync.
2. **Copy for your usual AI.** Open **Account Center → AI Secretary** or the [web center](https://ai.zhongcaowa.cn/bosstodo/account/agents), choose **Copy for AI**, and paste the instructions into your assistant. A new installation guides you through this step.
3. **Wait for the connection, then try a request.** Your assistant installs the single [BossTodo AI Secretary Skill](skills/bosstodo/SKILL.md), completes one-time pairing, and handles and verifies items through MCP. Rename assistants, adjust permissions, re-pair or disconnect them independently without managing credentials yourself. Try: “I have a meeting in an hour. Remind me ten minutes before to get ready.”

Your client must support remote MCP over Streamable HTTP with Bearer authentication. Pairing credentials are single-use and expire after ten minutes. Each assistant stores its persistent authorization in protected configuration. Automatic installation depends on client version and local permissions; use the [manual guide](docs/AGENT-INSTALL.en.md) when needed. **You can switch assistants and keep your task history in the same BossTodo account.**

## See today's work at a glance

**Inbox, Today, Tomorrow, Recent 7 Days and All** stay visible. Status navigation starts collapsed and can be opened when needed. Add Yesterday, the day after tomorrow or a custom date range to the sidebar. Start with the work; narrow it down when you need to.

![Current BossTodo navigation with optional status, responsibility and date filters](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/11-sidebar-options.png)

## A meeting in an hour? Leave time to prepare.

You say:

> I have a customer proposal meeting in one hour.

For this fictional demonstration, the account preference is **10 minutes to prepare and 3 minutes to get ready to join**. At a simulated 14:00, the example meeting is at 15:00:

| Time | Secretary's prompt |
|---|---|
| 14:50 | Review the proposal and meeting preparation. |
| 14:57 | The meeting starts in three minutes; get ready to join. |
| 15:00 | Customer proposal meeting. |

![Previously recorded AI planning example for a meeting one hour from now](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-story-2026-12-21/meeting-ai-dialog.png)

![Current task detail showing the meeting and its two reminders](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/02-meeting-reminders.png)

When the reminder arrives, the meeting name, material and next action are right there.

![Current pre-meeting preparation reminder](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/06-meeting-alert.png)

*The 10/3-minute timing comes from this demo account's stated preference, not a universal default. You can set your own lead time.*

## Delegate the work. Keep the follow-up.

> Wang is preparing the customer proposal. I need it by 5 p.m. tomorrow. Remind me to check progress before it is due.

One record ties together who is doing the work, when it is due and when you should check in. In this example, the secretary suggests a reminder an hour before the deadline, leaving time to react to a delay.

![Current follow-up reminder to check on a delegated customer proposal](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/07-follow-up.png)

Asked already, but still waiting? Choose **“Contacted, waiting for reply”**, pick when to check again, and add a note if useful.

![Current follow-up form for setting the next reply check](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/08-waiting-reply.png)

**Checked in at 4:00, due to check again at 4:30.** The original task shows both the note and the next reminder.

![The original task with a contact note and the next reply check](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/09-follow-up-history.png)

When a deliverable arrives, review it. If it needs changes, keep the feedback and next deadline on the same task.

## Plan the week as connected steps

> Finish the customer proposal this week: I gather requirements, Wang prepares the quote, and Li prepares the deck. I review both before presenting to the customer.

The quote and deck can happen in parallel; review waits for both, and the presentation waits for review. **See the tasks, owners, reminders and dependencies together.**

![Current project plan with task owners, reminders and dependencies](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/03-project-plan.png)

Switch from a task list to a calendar to see meetings, deliverables and your own work together.

![Current BossTodo calendar with meetings, deliverables and project work](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/04-calendar.png)

## Let the follow-up run in the background

Focus time, elapsed-time tracking, mini mode and immersive mode help you bring your attention back to the work in front of you.

![Current BossTodo focus timer](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/05-focus.png)

## Set how your secretary works with you

Choose how early meetings should be flagged and how you prefer replies to start. You can say, **“Remember this: remind me 10 minutes and 2 minutes before meetings.”** Add “just this time, do not remember” when you do not want a one-off instruction saved as a preference.

**Show “Me” in the interface and “Xia” in the conversation.** The local interface label and the name the secretary uses are separate settings.

![Current settings with independent interface label and secretary name](https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-ui-2026-12-25/10-personalization.png)

The current source passes preferences through BossTodo MCP results. Using them requires a compatible service, a connected Agent and memory-read authorization; the desktop app does not run its own language model.

## Built for people who move work forward

- **Independent professionals** keeping track of clients, documents, meetings and promises.
- **Business people** coordinating preparation, delivery, follow-up and review.
- **Small-team leads** delegating work while keeping sight of decisions and key milestones.

**Keep your attention for judgment, communication and meaningful work. Let your secretary keep track of what comes next.**

## What's included

This repository contains the desktop client, one unified AI Secretary Skill, the public sync contract and a self-hostable cloud service (`cloud/`). Your authorized assistant supplies the AI. BossTodo doesn't read your chats or email automatically or contact colleagues on your behalf. Shared team lists and a full screenshot-to-task workflow are still in development.

The desktop screenshots show the Chinese interface with fictional data and a simulated clock, captured on December 25, 2026. The dialogue image illustrates a recorded model response. See the [full gallery (Chinese)](docs/PRODUCT-STORY.md) and [Skill inventory (Chinese)](docs/SKILL-INVENTORY.md).

## Cloud service

`cloud/` is the open-source service that pairs with the desktop app: accounts and sign-in, PostgreSQL sync, the Agent MCP endpoint, cloud reminders and the admin console. It runs the same code as the public service at [ai.zhongcaowa.cn/bosstodo](https://ai.zhongcaowa.cn/bosstodo), and you can deploy it yourself.

```sh
cd cloud
npm ci
npm --prefix admin-ui ci
npm run build:admin
docker compose -f docker-compose.local.yml up -d --build
```

See [cloud/README.md](cloud/README.md) for local endpoints, environment variables and deployment. The repository contains no production credentials.

## Development

Use Node.js 22.12 or newer and npm. Native modules may require Python and a C/C++ toolchain.

```sh
git clone https://github.com/AlexXia007/BossTodo-desktop.git
cd BossTodo-desktop
npm ci
npm run build:renderer
npm test
npm run dev
```

On Windows, `pwsh -NoProfile -File scripts/start-local.ps1` runs the app with an isolated data directory.

## Open source and credits

BossTodo is developed independently from a historical snapshot of [gusibi/MoliTodo](https://github.com/gusibi/MoliTodo). It retains the original copyright and [MIT License](LICENSE) and doesn't check for or sync upstream updates. See [NOTICE](NOTICE), [third-party notices](THIRD_PARTY_NOTICES.md) and [source attribution](docs/UPSTREAM.md).
