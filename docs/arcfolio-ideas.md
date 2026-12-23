# UI ideas from Arcfolio Planner

2026-12-23, task `01a2961a-d322`. An exploration, not a decision. No Arcfolio screenshots were
attached to the task: this works from its descriptions.

## Try them

On the branch `feat/arcfolio-ideas` (1430, so that it can run beside the app's own dev server):

```bash
pnpm -C apps/desktop dev --port 1430
```

Then http://localhost:1430/ideas.html: the real UI on sample data, with a switch per idea.
Edits work and are lost on reload. `?ideas=phases,roadmap` (or `none`) and `?theme=dark` choose
how it opens. The code is in `apps/desktop/src/ideas/`, off everywhere else.

## Verdicts

| Idea | Verdict | Left to do for real |
|---|---|---|
| Tag strip | Dropped (tried, not useful) | |
| Roadmap: today band, labels beside short bars, due flags | Adopt | Small in the app; the exported image (core) needs the same |
| Roadmap: line of milestones and all-day events | Adopt, with milestones | The same, and events are not in the core's image input |
| Dates and progress on epic swimlanes | Adopt | Small |
| Phases tab (epics as columns) | Try it first | Medium: filters, keyboard moves, virtualized columns |
| Overview panel | Adapt, after `Today = calendar` | Medium: its numbers rest on that rule |
| Milestones: a yes/no on a task, added from the roadmap | Adopt | Medium: ADR 056 |
| A4 PDF export, date locks | Drop | |

### Roadmap

- The today line was already there; the band makes the day itself visible when zoomed in.
- A label that does not fit goes beside its bar, on the side without an arrow.
- Flags only on unfinished work that is late or ends within three days.
- Events: all-day ones only (holidays, trips, a freeze). Every meeting would bury the rest.
- Names on that line give way when they would run into the next milestone; an event's also when
  its box is too short beside another mark. Pointing at a mark shows its name and its days down
  the chart. So some names hide at the week scale, and most at the month scale: worth judging on
  a real, busier project.
- Dropped: a PDF export (the SVG export prints), and date locks (a bar moves only when dragged,
  and undo brings it back).

### Overview panel

What Today does not say: how full the day is, which tasks fit in which real gap (a click
schedules them), the week ahead, and what comes next. It repeats nothing from the list.

- A task on the calendar, today or later, counts as its block on that day; only the others add
  their estimate, on the day they are planned for or due. A parent leaves it to its subtasks.
- Free time is what is left from now on, in the calendar's working hours, around events, blocks
  and lunch. After hours it says there is none left.
- Tasks without an estimate are counted apart, not guessed. A gap offered to one is an hour.
- It needs room: in a window under 1180 px, or with a task open beside it, the list lost its
  titles. It hides then, which means it is gone while you work through tasks from Today.

### Phases

A phase is an epic with a target date. Epics already have the dates (the roadmap's), the
progress and the tasks, so a second notion would only compete with them. Two forms:

- **On the board's epic swimlanes**: dates and a ring beside the name. Cheap, and useful as is.
- **A Phases tab**: epics as columns in time order, open tasks under their status, dragging
  moves a task to another epic. Good for planning; it overlaps with the epic swimlanes, so it
  should earn its tab.

### Milestones

A milestone is a task with a yes/no, drawn as a diamond on its due date and reached when the task
is done. **Add milestone** on the roadmap creates one: a name, a date, and the project or epic on
screen unless changed. An existing task becomes one in its details, or from its row's menu on an
epic's timeline. A click on a diamond opens the task.

The demo keeps the marks in memory (`src/ideas/milestones.ts`): a reload brings the samples back.
[ADR 056](adr/056-milestones.md) proposes the real thing: one column on tasks.

### Events

Not created in the app: they are the all-day events of the connected calendar (Google, Outlook
or CalDAV; which calendars show is in Settings), a read-only copy (ADR 014) that covers 14 days
back to 180 days ahead. So a holiday or a trip is added in that calendar and appears after the
next sync, and none shows without a connected calendar. Something that belongs to the plan
rather than to the calendar is a milestone.

## Questions

1. Phases: only on the swimlanes, or the tab too?
