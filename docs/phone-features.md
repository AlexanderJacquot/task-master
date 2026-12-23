# Phone features: one ledger for the iPhone and Android apps

Both phone apps (ADR 040, ADR 053) should do the same things. This is the list of what a
person can do on a phone, and where each app stands. **Any change to a phone app updates
this file in the same change**: a new row when a feature appears, its status when it lands
on the other phone. A release note that mentions a phone feature names the phones it is on.

Status: ✅ there · 🟡 partly (the note says what is missing) · ❌ not yet · — not on this
phone by design (the note says why, and what stands in for it).

The logic lives in `crates/mobile` (the `Core` both apps call); a row is only about the
screens and the system around them. Things neither phone does (agent sessions, Lineage,
Metrics, backups, the calendar sync runner, textured themes) are in ADR 040.

## App shell

| Feature | iPhone | Android | Notes |
|---|---|---|---|
| Tab bar ("dock") the person picks: Today, Inbox, Plan, Browse, Notes, All tasks, pinned projects; Browse always there | ✅ | ✅ | iPhone: 4 + the Search tab. Android: up to 5, search in the top bar. |
| Settings: edit the dock (add, remove, reorder, pin projects, reset) | ✅ | ✅ | |
| Inbox badge on its tab | ✅ | ✅ | |
| Add a task from every tab (capture bar / + button) | ✅ | ✅ | |
| Undo, and Redo from the same menu | ✅ | ✅ | |
| Pull to refresh (sync now, calendar) on Today, Browse, lists, Plan | ✅ | ✅ | |
| Links: `taskmaster://task/<id>`, `inbox`, `today`, `day` (the plan; `day?date=YYYY-MM-DD` that day's), `list/<key>?title=` (a widget's list) | ✅ | ✅ | Android also has `capture`, which only opens the sheet (its New task shortcut). |
| Sync state shown in the top bar, opening sync | ✅ | ✅ | |
| Haptic tick when a task is completed or captured | ✅ | ✅ | |

## Today and Inbox

| Feature | iPhone | Android | Notes |
|---|---|---|---|
| Now / Next block or event card, opens Plan | ✅ | ✅ | |
| Overdue section, then today's open tasks, then done ones | ✅ | ✅ | |
| Inbox: when each task was captured | ✅ | ✅ | |
| Inbox: file a task in a project (swipe and menu) | ✅ | ✅ | |

## Task rows (every list)

| Feature | iPhone | Android | Notes |
|---|---|---|---|
| Check tinted by priority; one details line (project › epic, due, estimate, tags, subtasks, assignee, flag) | ✅ | ✅ | |
| A diamond before a milestone's title, hollow once reached | ✅ | ✅ | |
| Swipe to complete / reopen | ✅ | ✅ | |
| Swipe for Today / Not today | ✅ | ✅ | |
| Menu: complete, today, move to a project (Inbox), delete | ✅ | ✅ | |

## Browse, lists and boards

| Feature | iPhone | Android | Notes |
|---|---|---|---|
| Inbox, Today, All tasks, projects (tree), team, epics, tags, saved views | ✅ | ✅ | |
| Notes in Browse: all notes, folders, new note | ✅ | ✅ | Android: in Browse, and as a dock screen. |
| New project: name, colour, parent | ✅ | ✅ | |
| List or board for any scope | ✅ | ✅ | |
| A project's list grouped by epic, with progress | ✅ | ✅ | |
| Lists leave out completed tasks; show or hide them, kept on the phone | ✅ | ✅ | One setting for every list (projects, epics, tags, saved views, All tasks). iPhone: the eye button in the top bar. Android: "Show N completed" above the list. A saved view of completed tasks always shows them; boards keep their Done column. |
| Board: status chips with counts, one column at a time | ✅ | ✅ | |
| Board: opens on the first column with cards | ✅ | ✅ | |
| Board: over the work-in-progress limit warning | ✅ | ✅ | |
| Board: move a card to another status | ✅ | ✅ | |
| A project's own board steps, on its board and in the status picker | ✅ | ✅ | Set up on the desktop (Settings → Workflow) |
| Board: drag to reorder within a column | ✅ | ✅ | |
| Board: check a card done | ✅ | ✅ | |

## Plan

| Feature | iPhone | Android | Notes |
|---|---|---|---|
| Week strip to pick a day, swipe for other weeks | ✅ | ✅ | |
| All-day events row | ✅ | ✅ | |
| Timeline of the day: blocks and events by hour, the "now" line | ✅ | ✅ | |
| "N to plan": today's tasks without a block, plan one | ✅ | ✅ | |
| Block: set outcome, take off the plan, open the task | ✅ | ✅ | |
| Block: move by dragging; 15 min longer / shorter | ✅ | ✅ | |
| Calendar events, opening their link; availability notes | ✅ | ✅ | |

## Search

| Feature | iPhone | Android | Notes |
|---|---|---|---|
| Search titles and descriptions as you type | ✅ | ✅ | |
| Sort (best, status, due, priority, newest), hide completed, kept on the phone | ✅ | ✅ | |

## Capture

| Feature | iPhone | Android | Notes |
|---|---|---|---|
| Quick syntax with a live preview (`#tag @Project !priority ^date`) | ✅ | ✅ | |
| For Today | ✅ | ✅ | |
| Pick the project and epic (and make a new project) | ✅ | ✅ | |
| Starts in the project, epic or Today on screen | ✅ | 🟡 | `capture_place` in the core. iPhone: from a task or note page too (its project), where its capture bar stays. Android: from lists only; its task and note pages have no + button (never had one, not asked for yet). |
| Attach a photo | ✅ | ✅ | |
| "More fields": add, then open the task | ✅ | ✅ | |

## Task page

| Feature | iPhone | Android | Notes |
|---|---|---|---|
| Title, status, priority, due (quick picks), estimate, project, epic, assignee, tags (new ones too), today | ✅ | ✅ | |
| Milestone, on or off | ✅ | ✅ | The roadmap itself is on the desktop. |
| Description in markdown, edited as text | ✅ | ✅ | |
| Parent link ("Subtask of …") | ✅ | ✅ | |
| Subtasks: add, check, make one a task of its own | ✅ | ✅ | |
| Waits on | ✅ | ✅ | Read only on both. |
| Planned blocks and "Plan time" | ✅ | ✅ | |
| Notes of the task, new note for it | ✅ | ✅ | |
| Files: open, add a file or photo, remove | ✅ | ✅ | |
| History | ✅ | ✅ | |
| Delete, with a confirmation | ✅ | ✅ | |

## Notes

| Feature | iPhone | Android | Notes |
|---|---|---|---|
| All notes by folder, search them | ✅ | ✅ | |
| Folders: new, rename, delete | ✅ | ✅ | |
| Move a note to a folder; delete from the list | ✅ | ✅ | |
| Read as markdown | ✅ | ✅ | |
| Tick checklists while reading | ✅ | ✅ | |
| `task:` / `project:` links with live titles; embedded files | ✅ | ✅ | |
| Attach the note to a task, or detach | ✅ | ✅ | |
| Share a note as text | ✅ | ✅ | |
| Edit: autosave, formatting bar (heading, bold, list, checklist, link, photo), `[[` to link a task | ✅ | ✅ | |
| A new note left empty is thrown away | ✅ | ✅ | |

## Sync and settings

| Feature | iPhone | Android | Notes |
|---|---|---|---|
| Settings → Sync, for one's own tasks: address, token or sign-in (OIDC), merge or replace | ✅ | ✅ | Also behind the sync button, with a row that opens Team. |
| Settings → Team: join with an invite link, or connect by address and a token or sign-in | ✅ | ✅ | |
| One's own server and a team's at the same time, each with its own state and errors | ✅ | ✅ | ADR 055. The sync button shows the one that needs looking at most (`sync_health`). |
| Sync: "Use your team's server" for one's own tasks; "Open the team here" the other way round | ✅ | ✅ | No token is typed twice. |
| Team: one's name and role, disconnect this phone, leave the team | ✅ | ✅ | Leaving warns when one's own tasks sync there too. |
| Team: unsent edits kept when the team's copy goes, and where | ✅ | ✅ | In the app's folder; no screen opens the copy. |
| Team: people, roles, invites, one's picture | ❌ | ❌ | Desktop only (ADR 048), by choice for now. |
| A team viewer's edits | ✅ | ✅ | Refused by the core with the reason; the screens still offer them |
| Status of each connection: state, waiting to upload, last sync, clock warning, sync now, disconnect | ✅ | ✅ | |
| "Update the app / server" banner | ✅ | ✅ | |
| About: app and core versions | ❌ | ✅ | |
| Updates inside the app | — | ✅ | iPhone: the App Store / TestFlight does it. |

## System

| Feature | iPhone | Android | Notes |
|---|---|---|---|
| Reminders: due at 9:00, planned blocks at their start; tap opens the task | ✅ | ✅ | |
| Sync in the background while the app is closed | ✅ | ✅ | iPhone: BGAppRefresh. Android: a JobScheduler job about every 15 minutes with a network; it also redoes reminders and widgets. |
| Widget "Today": today's open tasks, complete one from it | ✅ | ✅ | |
| Widget "Tasks": the open tasks of a list picked for it (Inbox, Today, All, a project, a tag, a saved view), complete one from it | ✅ | ✅ | The list keys are the same on both (`inbox`, `project:<id>`, `tag:<id>`, `view:<id>`, …). iPhone: the widget's settings; Android: a picker when it is placed, and its settings. |
| Widget "Calendar": the day from now on, three days or the month, with all that is on the calendar (events, meetings, time blocks, planned tasks, due tasks), redrawn as things start and end | ✅ | ✅ | `Core.agenda`. Reads the phone's copy of the calendar; never the network. Saved values `day`, `three_days`, `month` on both; Day when none was picked. iPhone: the widget's settings; Android: a picker when it is placed, and its settings. The month shows titles when there is room (iPhone: the large size), else dots. A tap opens the task, or that day's plan. The iPhone also has it on the lock screen (always the day). |
| Widgets previewed before they are placed | ✅ | ✅ | iPhone: the gallery draws them with the person's own data. Android: the picker draws sample data. |
| Settings → Widgets: what each placed Calendar or Tasks widget shows, and change it | ❌ | ✅ | Android: the launcher's own way (hold the widget, then its pencil) is easy to miss, and often absent before Android 12. iPhone: not needed, every widget has Edit Widget, and an app cannot open or change a placed widget's settings. |
| Shortcuts: add a task, show today, complete a task | ✅ | 🟡 | iPhone: App Intents and Siri. Android: launcher shortcuts New task (to the Inbox) and Today; a launcher shortcut cannot take a task, so completing one is the widgets' check. |
| Share to Task Master: text, a link, images (up to 5): an editable title, the link and text as the description | ✅ | ✅ | The text is not read as capture syntax. |
| Tasks in the phone's search | ✅ | — | iPhone: Spotlight. Android has no system index for apps. |
