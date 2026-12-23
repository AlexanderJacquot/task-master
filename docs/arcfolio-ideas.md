# UI ideas from Arcfolio Planner

2026-12-23, task `01a2961a-d322`. An exploration, not a decision. No Arcfolio screenshots were
attached to the task: this works from its descriptions.

## Try them

On the branch `feat/arcfolio-ideas` (1430, so that it can run beside the app's own dev server):

```bash
pnpm -C apps/desktop dev --port 1430
```

Then http://localhost:1430/ideas.html: the real UI on sample data, with a switch per idea.
Edits work and are lost on reload. `?ideas=tags,roadmap` (or `none`) and `?theme=dark` choose
how it opens. The code is in `apps/desktop/src/ideas/`, off everywhere else.

## Verdicts

| Idea | Verdict | Left to do for real |
|---|---|---|
| Tag strip | Adopt | Small: remove the switch, component tests |
| Roadmap: today band, labels beside short bars, due flags | Adopt | Small in the app; the exported image (core) needs the same |
| Roadmap: line of milestones and all-day events | Adopt, with milestones | The same, and events are not in the core's image input |
| Dates and progress on epic swimlanes | Adopt | Small |
| Phases tab (epics as columns) | Try it first | Medium: filters, keyboard moves, virtualized columns |
| Overview panel | Adapt, after `Today = calendar` | Medium: its numbers rest on that rule |
| Milestones | Adopt as a real field | Large: see below |
| A4 PDF export, date locks | Drop | |

### Tag strip

`All`, then the six most used tags of the view, then "n more" (the usual checklist). A click
shows only that tag, a second click everything; Ctrl/Cmd+click combines. It edits the view's own
tag filter, so saved views keep it, and it replaces the Tags pill of the filter bar rather than
adding a second control. Plain text, no borders or counts: it stays quiet beside the filters.
Picking a tag never reorders the strip. A narrow window wraps it onto two lines.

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

The prototype reads a `#milestone` tag with a due date, which needs nothing new but is a hidden
rule: renaming the tag breaks it. For real, a field on the task (`kind`: task or milestone),
which means a migration, the sync server updated together with the desktops, the MCP tools, the
capture syntax, the roadmap's image and test vectors, and both phones. An ADR first.

## Questions

1. Milestones: a real field, or live with the tag for a while?
2. Phases: only on the swimlanes, or the tab too?
