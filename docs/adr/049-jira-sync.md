# ADR 049: Jira Cloud sync

Date: 2026-12-09 · Status: proposed (built on `feat/jira-sync`; not yet tried against a real
Jira site). Follows ADR 014 (calendar sync) and ADR 037 (secrets in the keychain).

## Context

The user works in clients' Jira projects and wants those issues as tasks here, edits made here
to go back to Jira, and some of their own tasks to become Jira issues. Their split into
projects and epics here is not Jira's: one Jira project may feed several of their projects,
or several Jira projects may feed one.

Decided with the user before any code:

- **Jira Cloud** (`*.atlassian.net`) only, with a personal **API token** (Basic auth with the
  account's email). Not Server or Data Center.
- **Which issues come in**, per Jira project: those assigned to the user, or all of them.
- **Tasks go to Jira only through an explicit "Send to Jira"** on a task (project and issue
  type picked there). No rule sends tasks on its own.
- **Conflicts: field by field, Jira wins a tie.** A field changed on one side since the last
  sync goes across; a field changed on both takes Jira's value.
- A **sync interval** setting.

## Decisions

**The link is on the task, not on its container.** `tasks.jira_key` (migration 27,
`0027_jira.sql`) is ordinary task data: set through `TaskChange::JiraKey` / `NewTask.jira_key`,
undoable, synced between devices, exported. Where a task sits here (project, epic, parent)
has nothing to do with its issue's Jira project, and moving it never moves the issue. Each
ticked Jira project names where its *new* issues land (a project, an epic, or the Inbox);
after that the user files them anywhere. Because the key is synced, a second device never
creates the same issue twice, and connecting again links tasks back by key instead of
importing duplicates. A key changing in Jira (issue moved to another project) updates the
task's key.

**Sync state outside `ops`**, like the calendar's (ADR 014): `jira_projects` (the site's
projects and the user's choice for each), `jira_statuses` (Jira statuses seen and the user's
mapping), `jira_links` (task → issue id and key, and the `base`: what both sides held after
the last sync, as JSON) and `jira_state` (the last pull). Written by the engine directly, no
undo, left out of exports, kept per device. Edits coming from Jira change tasks through
`execute`, as one undoable batch per sync (step by step if the batch fails).

**The merge.** `base` keeps each side in its own form (the task's fields, and the issue's
fields with the description as markdown converted from ADF). A field differs from its base
on a side → that side changed it. So a lossy conversion (ADF ↔ markdown, Blocker vs Highest)
never sends edits back and forth. Fields: title ↔ summary, description, status, priority,
due date both ways; Jira labels come in as tags (added and removed with the labels), local
tags are never sent (personal tags stay out of a client's Jira). A task linked again by its
key has no remote base, so Jira wins every field once.

Planning and applying Jira's changes happen under one store lock, and the new base is the
task as it stood then, not as it is once the network calls are done: an edit made while a
sync runs is still to send by the next one.

**What Jira refuses.** Fields are sent together; when Jira refuses them, each on its own, so
a field not on the issue's edit screen does not hold back the others. A field Jira refuses
by name (its `errors` entry: the field cannot be set on this issue) is reported once and
taken as sent, not tried at every sync; changing it again tries again. A refusal naming no
field (no permission to edit, a closed issue's workflow step) keeps the edit pending: it is
reported and sent again at each sync until Jira takes it. A
description whose ADF holds what markdown cannot carry back (media, mentions, emoji, cards,
dates, status lozenges, panels, tables, expands, underline or colours: anything
`adf::is_lossless` does not know) is never sent: an edit here would erase it. The report says
so once; the issue keeps its description until it is edited in Jira.

**Failures stay per issue.** Only a refused token, or a network failure on a whole search,
stops a sync. An issue whose transitions or transition fail is reported and its status tried
again next time; an update that fails for another reason is tried again next time. When
`id in (…)` is refused (Jira refuses the whole query if one issue is gone), each issue is
read on its own. An issue gone from Jira (deleted, or hidden from the user: Jira answers 404
either way) unlinks its task (an undoable change, in the task's activity) and keeps its
tombstone link, so its task is never deleted and it is not imported again.

**Statuses** go through Jira's workflow: Jira statuses are mapped to ours by the user's
choice, else the same name, else the first status of the same category (to do: To do, then
Backlog; in progress; done). Moving a task here picks the transition to the Jira status
mapped to it, else one of the same name, else one of the same category. With no such
transition the issue stays where it is, the report says so, and the next sync tries again.

**What comes in.** Per ticked project, `project = KEY [AND assignee = currentUser()]`; the
first import leaves finished issues out (`statusCategory != Done`), later ones ask for
`updated >= -Nm` (relative minutes, so the user's Jira time zone does not matter; two
minutes of overlap, harmless because the merge is idempotent). Changing a project's scope
starts it over (`pulled_at` cleared): widening to all issues brings in those assigned to
others that have not changed lately. Every linked issue is also
read (`id in (…)`, 50 at a time), wherever it is now: issues sent from here, reassigned
ones. Epics (hierarchy level 1) are never imported; a subtask whose parent is linked lands
under that task. Search uses `POST /rest/api/3/search/jql` with `nextPageToken`.

**Deleting and unlinking.** Deleting a task here, or "Unlink from Jira", never touches the
issue. Its link stays as a tombstone, so the issue is not imported again; undoing the delete
brings the sync back. Disconnecting removes the token and the mirror tables; tasks keep their
keys.

**Send to Jira** (`jira_send_task`): only the user's own personal tasks (not team or agent
tasks). Creates the issue (summary, description as ADF, priority, due date; without priority
and due date when the project's screen refuses them), sets the task's key and its link at
once (so nothing failing afterwards can leave an issue the task does not know, nor let a
second send create another), then moves the issue to the task's status, best-effort: when
that fails, or the new issue could not be read back, the base records the status as unknown
and the next sync sends the task's. It then syncs like any linked issue, also when its Jira
project is not ticked. The project picker filters the site's projects and lists at most 100.

**Where the code lives.** The engine and `JiraProvider` trait in `crates/core/src/jira.rs`,
tested against an in-memory Jira (`crates/core/tests/jira_sync.rs`). The REST client and the
ADF ↔ markdown conversion in `crates/client/src/jira/`. The thread, commands and event in
`apps/desktop/src-tauri/src/jira_sync.rs`. `StoreAccess` locks the store only between network
calls. Only the personal space syncs.

**Secrets and settings.** `config.json` keeps the site, the email and the interval; the API
token is in the OS keychain (`keyring`, entry `jira:<email>@<host>`), with no plain-text
fallback. Settings → Jira: connect, the interval (on demand, 5, 15, 30, 60 minutes, 4 hours),
Sync now, the projects (ticked ones with their scope and destination; the rest in a filtered,
virtualized list), the status mapping, the last report's warnings, and a "What syncs" table
(each task field, its Jira field, which way it goes, and what never syncs).

**When it runs.** A `jira-sync` thread: 15 s after start, at the chosen interval (a fixed
deadline: kicks that end in no sync do not push it back), 30 s after
tasks change here (edits in a row make one sync; not when syncing only on demand, and only
when a linked task differs from its base, `jira_has_local_changes`: edits to other tasks and
a sync's own changes do not call for another), and on "Sync now" or a settings change.

**IPC.** `jira_status`, `jira_connect`, `jira_disconnect`, `jira_refresh_projects`,
`jira_set_project`, `jira_set_status`, `jira_set_interval`, `jira_sync_now`,
`jira_issue_types`, `jira_send_task`, and the event `JiraSynced`. In the UI, the optional
`Api.jira`.

**Dependencies.** None new: `ureq`, `url`, `base64`, `serde_json` and `keyring` were already
used.

## Consequences

- **Schema 27**: the sync server must be updated with the desktops. ADR 048 (proposed, not
  built) also planned migration 27 for `members.role`; whichever lands second takes 28.
- Sync runs on each device where Jira is connected. Connect it on one device: two devices
  would both follow the same issues (no duplicates, thanks to the key, but twice the
  requests).
- Jira's rich text loses what markdown cannot hold (panels become quotes, mentions `@Name`,
  media dropped) in the task's copy. Only the side that changed is written, so an untouched
  description is never rewritten, and a description holding such content is never sent back.
- The REST shapes (search with `nextPageToken`, `createmeta/{key}/issuetypes`, project
  statuses, transitions) follow Atlassian's v3 documentation as known when this was written;
  they were not checked against a live site or the OpenAPI spec before the first real run.

## Rejected

- **Mapping task-master projects to Jira projects**: it would force the user's split to
  follow Jira's, which is what they asked to avoid.
- **Rules that send tasks automatically** (per project, epic or tag): the user chose the
  explicit action.
- **App wins** (the calendar's rule): fine for a private calendar, wrong for a shared Jira.
- **Server / Data Center** (PAT, REST v2, wiki markup): not needed now; the provider trait
  leaves room for it.
- **Syncing labels from tags**: would leak personal tags into clients' Jira.
- **OAuth 2.0 (3LO)**: needs an Atlassian app registration; the user asked for a personal
  token.

## Later

- Jira epics as epics here; Jira comments as comments; assignee for team tasks.
- Run on the sync server (as the calendar can, ADR 015) instead of one device.
- A small cloud mark on linked tasks in lists and boards.
