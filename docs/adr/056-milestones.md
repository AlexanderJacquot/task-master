# ADR 056: Milestones on the roadmap

Status: proposed (2026-12-23). Not built: a demo with the same behavior, on sample data and in
memory, is on the branch `feat/arcfolio-ideas` (`docs/arcfolio-ideas.md`). Extends ADR 031 and
ADR 034.

## Context

The roadmap (ADR 031) shows how long epics and tasks last. It has nowhere to put a day that
matters by itself: a public launch, the date the files go to the printer, the end of a quarter.
Today that is a task whose title says so, drawn as one more bar.

The demo tried two kinds, and both are wanted (2026-12-23):

- a **plain** milestone: a name on a date, with no work of its own;
- a **ticket**: a task that is a milestone. When the task moves, so does the milestone.

They look the same, a diamond, but a plain one is not a task. It must not appear in the Inbox,
in Today, in counts or in an epic's progress.

## Decision

### Storage: a flag for tickets, a table for plain ones

**A ticket is a yes/no on the task**: `tasks.milestone INTEGER NOT NULL DEFAULT 0`, set with
`NewTask.milestone` and `TaskChange::Milestone(bool)`, like the calendar flags of ADR 044. Its
title, date (`due_date`) and state are the task's, so there is nothing to keep in step. Merging,
undo, deleting and the space it lives in are the task's too.

**A plain milestone is a row** of a new table:

```sql
CREATE TABLE milestones (
  id TEXT PRIMARY KEY,                  -- UUIDv7
  title TEXT NOT NULL,
  date TEXT NOT NULL,                   -- YYYY-MM-DD
  reached_at INTEGER,                   -- Unix ms, UTC; NULL until reached
  project_id TEXT REFERENCES projects(id),
  epic_id TEXT REFERENCES epics(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  CHECK ((project_id IS NOT NULL) + (epic_id IS NOT NULL) <= 1)
);
```

Commands: `CreateMilestone`, `UpdateMilestone` (title, date, reached, place) and
`DeleteMilestone`. It has no description, tags or rank: it sorts by date, then id. One that needs
more than a name is a ticket.

**It has one place at most**: an epic, a project, or none, which means across all projects. In an
epic, its project is the epic's, read and not stored, so moving the epic to another project
leaves nothing stale. Both columns are always written together, as a board's owner is (ADR 043),
so two devices' edits merge to one of the places and never to both.

### Rules

- **A ticket without a due date** keeps its flag and is not drawn. The core does not refuse it:
  one device may clear the date while another sets the flag. The form asks for a date.
- **Cancelled tickets and agents' tasks** are not drawn. The roadmap already leaves out agents'
  tasks; the demo still draws a cancelled ticket as reached.
- **Deleting an epic** moves its plain milestones to the epic's home project, or to no place if
  it has none (such an epic is "across projects", ADR 054).
- **Deleting a project** is refused while it has plain milestones, as it is for tasks and epics,
  and the message counts them.
- **After a merge**, a live milestone in a deleted epic is repaired as above. One in a deleted
  project goes to no place, as a task does.
- **Spaces (ADR 033).** A plain milestone lives where its epic or project does; with no place, it
  is personal. It cannot move between spaces, so the picker offers only the places of its own.
  A team's viewers (ADR 048) read milestones and cannot change them.
- **Sharing a project** takes its milestones and its epics' along under the same ids, with
  `reached_at`, and tickets keep their flag. The personal copies are deleted before their epics
  and project: otherwise deleting the epic would move them, and deleting the project be refused.

### On the roadmap

- **One line under the scale**, "Milestones and events": plain ones and tickets on their date,
  and the calendar's all-day events. It is not there when it would be empty.
- **In the rows.** On the roadmap of epics, an epic's milestones are also drawn on its row. On an
  epic's timeline, a ticket's row has a diamond in place of its bar, and the line leaves it out.
- **Reached ones stay, hollow**, whatever the completion filter. A ticket drawn as a row follows
  that filter, like any row.
- **The project filter** applies to milestones. A plain one with no place shows under every
  filter.
- **The range** grows to hold them, as it does for bars.
- **Add milestone**, in the header: *Milestone* (name, date, place) or *Ticket* (a task there is,
  or a new one). It starts in the project or epic on screen.
- **A click on a diamond** edits a plain one (name, date, reached, delete), or offers a ticket's
  task and taking the mark off, which keeps the task. A task row's menu on an epic's timeline has
  "Make it a milestone".
- **Elsewhere**, a ticket has a small diamond before its title in lists and on cards, and the
  flag in its details.

Events are not created in the app. They stay the read-only copy of the connected calendar
(ADR 014). A date that belongs to the plan is a plain milestone.

### The exported image

`RoadmapImage` gains `milestones` (`serde(default)`: title, date, reached, and the row it is on,
if any), and the renderer draws the line and the diamonds. The core's port of the page's model
(ADR 035) gains the rules above, with cases in `test-vectors/roadmap.json` for both sides.

**Calendar events are left out of the image.** The server cannot draw them: they are a cache on
each device, outside `ops`. And an image is made to be shown to others, which a private
calendar's titles are not.

### Outside the desktop

- **MCP.** `create_task` and `update_task` take `milestone`. New tools list, create, update and
  delete plain ones.
- **Phones.** They have no roadmap, so plain milestones do not show there. Both show the diamond
  on a ticket and its flag in the task's details, with a row in `docs/phone-features.md`.
- **Connected calendar.** A ticket's due date is already sent (ADR 014, ADR 044). Plain ones are
  not sent.

## Consequences

- **A schema change, so everything updates together.** The server refuses a push from another
  schema version. Servers, desktops and both phone apps need the release, or stop sending their
  changes until they have it. An export file opens only in an app of the same version.
- **The migration takes the next free number.** 0031 is taken on `feat/team-management`. Landing
  in the same release as that one costs users one update instead of two.
- **The IPC surface does not grow.** Edits go through `execute` and reads through the snapshot;
  `bindings.ts` is regenerated.
- **Places the compiler does not point to**, each needing a test: `dump::TABLES`,
  `Store::holds` (which space owns a row), `spaces::merge` and `mark_team`, the repairs in
  `sync.rs`, `delete_epic` and `delete_project`, and `SharePlan`.
- `docs/plan.md` §3 gains the entity.

## Building it

Each step can be reviewed alone; the first three ship in one release.

1. **Core**: migration, commands, merge repairs, spaces, sharing, export, with tests.
2. **Desktop**: the line, the diamonds, Add milestone, the flag in the task's details; the demo's
   in-memory store goes.
3. **Phones**: the rebuilt core, the diamond and the flag.
4. **Image**: the core's model and renderer, shared vectors, the server's endpoint.
5. **MCP** tools.

Until step 4 ships, an exported image lacks the milestones the page shows.

## Not in this ADR

The other ideas of the demo (Overview panel, Phases tab, dates on the epic swimlanes, and the
roadmap's today band, outside labels and due flags); milestones in the Calendar view; a capture
syntax; dependencies on a plain milestone (a ticket has them, as a task); a team-wide milestone
outside any project; a milestone that lasts several days.

## Rejected

- **One table for both, with a `task_id` for tickets** (what `docs/arcfolio-ideas.md` first
  proposed). Two devices marking the same task offline make two milestones of it, and a unique
  index would fail the merge instead. Taking the task's id as the row's id (as `task_marks` does)
  avoids that, but deleting, undoing and sharing a task would still have to carry a second row
  along, to store one yes/no.
- **Plain ones as tasks of another kind.** One table and no new commands, but every list, count,
  progress ring, search, calendar push and phone screen would have to leave them out, and each
  one forgotten shows a task that is not one.
- **A `#milestone` tag** (the demo's first version). No schema change, but a hidden rule:
  renaming the tag breaks it, and a plain milestone is not possible.
- **Only tickets.** Simplest, but "End of quarter" is then a task to tick off, in the Inbox when
  it has no project.
- **Making events in the app.** It would need write access to the user's own calendars, which
  ADR 014 chose not to ask Google for, to store what a plain milestone already says.
