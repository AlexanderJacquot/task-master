# ADR 056: Milestones on the roadmap

Status: accepted (2026-12-23), built on the branch `feat/milestones`. It began as a demo on the
branch `feat/arcfolio-ideas` (`docs/arcfolio-ideas.md`). Extends ADR 031 and ADR 034.

## Context

The roadmap (ADR 031) shows how long epics and tasks last. It has nowhere to put a day that
matters by itself: a public launch, the date the files go to the printer, the end of a quarter.
Today that is a task whose title says so, drawn as one more bar.

## Decision

**A milestone is a task with a yes/no** (the user's choice, 2026-12-23):
`tasks.milestone INTEGER NOT NULL DEFAULT 0`, set with `NewTask.milestone` and
`TaskChange::Milestone(bool)`, like the calendar flags of ADR 044. Its date is the task's due
date, and it is reached when the task is done. There is no second entity and no new command.
Merging, undo, deleting and the space it lives in are the task's.

So a milestone is a task everywhere: in lists, in search, in Today on its day, in its epic's
progress, and in the Inbox when it has no project.

### Rules

- **Without a due date** the task keeps the flag and is not on the roadmap. The core does not
  refuse it: one device may clear the date while another sets the flag. The task's details say
  what is missing.
- **It lasts a day**, its due date. Its estimate and an earlier start are ignored while it is one.
- **Cancelled milestones** are not on the line, nor on an epic's row. On their own epic's timeline
  they follow the completion filter, like any row. **Agents' tasks** are not on the roadmap at all.
- **Sharing a project** (ADR 033) keeps the flag on its tasks.

### On the roadmap

- **One line under the scale**, "Milestones and events": a diamond per milestone, and the
  calendar's all-day events. It is not there when it would be empty.
- **In the rows.** On the roadmap of epics, an epic's milestones are also drawn on its row. On an
  epic's timeline, a milestone's row has a diamond in place of its bar, and the line leaves it
  out.
- **Reached ones stay, hollow**, whatever the completion filter. One drawn as a row follows that
  filter, like any row.
- **The project filter** applies to them as to any task, and **the range** grows to hold them. On
  an epic's timeline, the line shows the other milestones of the epic's home project, or all of
  them when it has none.
- **Add milestone**, in the header: a name, a date, and a project or epic (the one on screen to
  begin with). It creates the task with its flag, in one undoable step.
- **Diamonds slide** (the user's request, 2026-12-23): on the line, on an epic's row and on an
  epic's timeline alike. Dragging one, or ←/→ (a week with Shift), changes the task's due date.
  Escape puts it back. Moving one on an epic's row leaves the epic's own dates alone.
- **A click on a diamond** opens the task, and so does Enter.

### On the task

- A yes/no in its details, and "Make it a milestone" in its row's menu on an epic's timeline:
  this is how an existing task becomes one, or stops being one.
- A small diamond before its title in lists and on cards.

Events are not created in the app. They stay the read-only copy of the connected calendar
(ADR 014).

### The exported image

`RoadmapImage` gains `milestones` (`serde(default)`: title, date, reached, and the row it is on,
if any), and the renderer draws the line and the diamonds. The core's port of the page's model
(ADR 035) gains the rules above, with cases in `test-vectors/roadmap.json` for both sides.

**Calendar events are left out of the image.** The server cannot draw them: they are a cache on
each device, outside `ops`. And an image is made to be shown to others, which a private
calendar's titles are not.

### Outside the desktop

- **MCP.** `create_task` and `update_task` take `milestone`; `get_task` and `list_tasks` show it.
- **Phones.** They have no roadmap. Both show the diamond in lists and the yes/no in the task's
  details, with a row in `docs/phone-features.md`.
- **Connected calendar.** Nothing new: a milestone's due date is sent like any other.

## Consequences

- **A schema change, so everything updates together.** The server refuses a push from another
  schema version. Servers, desktops and both phone apps need the release, or stop sending their
  changes until they have it. An export file opens only in an app of the same version.
- **The migration is `0031_milestones.sql`, schema 31.** `feat/team-management` has a 0031 of its
  own (`0031_member_role.sql`): whichever lands second takes the next number, and until then a
  database opened by one branch must not be opened by the other. Landing both in one release costs
  users one update instead of two.
- **The IPC surface does not grow**; `bindings.ts` is regenerated.
- **`SharePlan` must copy the flag** (`spaces.rs` builds each `NewTask` field by field): this
  needs a test.
- A date that is not work, like "End of quarter", is still a task to tick off, and counts as one.
- `docs/plan.md` §3 gains the field.

## Not in this ADR

The other ideas of the demo (Overview panel, Phases tab, dates on the epic swimlanes, and the
roadmap's today band, outside labels and due flags); a filter for milestones; a capture syntax.

## Rejected

- **Plain milestones that are not tasks**, in a table of their own beside the flag (this ADR's
  first version). They stay out of lists and counts, but cost a second entity: commands, places,
  delete and merge rules, sharing, MCP tools, and nothing to show on the phones.
- **One table of milestones pointing at tasks.** Two devices marking the same task offline make
  two milestones of it.
- **A `#milestone` tag** (the demo's first version). No schema change, but a hidden rule:
  renaming the tag breaks it.
- **Making events in the app.** It would need write access to the user's own calendars, which
  ADR 014 chose not to ask Google for, to store what a milestone already says.
