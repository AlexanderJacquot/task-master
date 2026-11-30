# ADR 043: Choosing what goes to the connected calendar

Date: 2026-11-30 · Status: accepted. Follows ADR 014, ADR 030 and ADR 037.

## Context

The sync pushes every time block, day plan and due date of the user's own tasks. In Outlook
(ADR 030) that can be the main calendar, so each of them shows there. The user asked to
choose which tasks appear in Outlook, and picked a choice per item over a switch per kind
(blocks, plans, due dates) or per project.

## Decision

Each item carries a flag, off by default, so everything is sent unless the user says
otherwise (migration 25, `0025_calendar_skip`):

- `time_blocks.skip_calendar`, set with `TimeBlockChange::SkipCalendar`;
- `tasks.plan_skip_calendar` and `tasks.due_skip_calendar`, set with
  `TaskChange::PlanSkipCalendar` / `DueSkipCalendar`. The two are independent.

They are ordinary fields: undoable, synced between devices and exported. The choice is for
whichever calendar is connected (Outlook, Google or CalDAV).

In the calendar engine a kept-out item is one that should not be in the calendar, like a
cancelled block: `wanted_keys` leaves it out, and `local_item` returns `None`, so the next
sync deletes the event it already had and its link. The item itself stays in the app. Sent
again, it gets a new event.

The Calendar view's right-click menu offers "Keep out of Outlook" / "Send to Outlook" (the
connected calendar's name), and kept-out items show a small mark. Nothing is offered without
a connected calendar, or for team tasks, which are never sent. A task planned for the day it
is due has one chip, whose menu offers both choices. A block replanned from a kept-out one
(its outcome's "Plan more") is kept out too.

Meetings are not covered: they have their own show-as and privacy (ADR 038).

## Consequences

- A task's flag belongs to its plan or due date, not to a date: moving either keeps the
  choice, and so does clearing it and setting it again. The mark shows it.
- The MCP server neither shows nor sets the flags.
- Schema 25: the sync server must be updated with the desktops. Boards (`w1-board-core` and
  the branches on it) used ADR 043 and migration 25 before this landed; they renumber to
  ADR 044 and migration 26.
