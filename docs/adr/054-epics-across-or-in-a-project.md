# ADR 054: Epics across projects or in one: a page to manage them

Status: accepted (2026-12-21)

## Context

An epic has an optional home project (plan §3, ADR 005). Which one it has decides a lot:
the epic pickers offer an epic with a home only to that project's tasks (and its area's),
the sidebar folds it under that project, and a drop on a project in the sidebar moves it
there. But nothing in the app said so. In the sidebar, epics without a home sat in an
unlabelled list above the project folders, done and dropped epics stayed in the folders
next to the active ones ("name · done"), and the section was closed by default. A project
page had a New epic button but never listed the project's epics. There was no single place
to see every epic, its progress and target date, and to file it.

## Decision

The app names the two kinds of epic and gives them one page. No schema change: this uses
the epic's existing `project_id`, `state` and `target_date`.

- **The words.** An epic without a home project is an epic *across projects*: any task can
  join it. An epic with one is kept *in* that project. The Home project pickers say
  "Across projects" for the empty choice (was "No home project"), and the epic page and the
  Epics page say what a home project does (`HOME_HINT` in `lib/epics.ts`).
- **The Epics page** (`/epics`, Cmd+K → Epics, the sidebar's "All epics"). Active epics,
  across projects first, then one group per home project in sidebar order. Each row shows
  the epic's progress (done / non-cancelled tasks), where its tasks are ("Tasks in Web (3),
  Inbox (1)"; for an epic with a home, only the tasks outside it: "Also in …"), its target
  date (red when late), and edits target, home project and state in place. Done and dropped
  epics fold away below ("Done & dropped (n)"), grouped the same way. New epic asks for a
  name and where it lives. The list is virtualized (it can pass 100 rows).
- **The project page** lists, under its header, the active epics it is home to and the
  epics across projects that have tasks in it, with their progress (`ProjectEpics`).
- **The sidebar's Epics section** starts with "All epics", labels the epics without a home
  "Across projects", and folds done and dropped epics into "Done & dropped (n)" (state
  remembered per machine), so the folders hold active epics only.
- **The epic page** uses the same Home project picker and says where the epic's tasks are.

The picker of home projects stays within the epic's space (ADR 033): `homeChoices` in
`HomeProjectSelect.tsx`, shared by the epic page and the Epics page. A new epic from the
Epics page is personal, so it offers personal projects.

## Consequences

- One place to file and review epics; a project shows its epics where its tasks are.
- The sidebar no longer grows with every finished epic.
- Not done: epics of a team space are listed but a new one from the Epics page is always
  personal (create it from the team project's folder or page instead); no bulk actions;
  the roadmap (ADR 031) stays the place to plan epics against dates.
