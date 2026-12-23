// Where a new task goes: the project (and epic, tag or day) of the page it is made on. The
// phones' rule is `capture_place` in crates/mobile/src/capture.rs: keep the two alike (but
// for `outsideTeam`, which the phones do not have: there the core refuses a viewer's task).

import type { NewTaskInput } from "../store/actions";
import type { TaskStoreState } from "../store/store";
import { linkedIds } from "./notes";
import type { Capture, ViewFilter, ViewScope } from "./types";

type Defaults = Omit<NewTaskInput, "title">;

/** The parts of the store the pages' links are looked up in. */
export type PlaceState = Pick<
  TaskStoreState,
  "projects" | "epics" | "tasks" | "notes" | "boards" | "meetings" | "views"
>;

type Containers = Pick<PlaceState, "projects" | "epics">;

/** A project still in use; nothing for none, so the default project can apply. */
function inProject(s: Pick<PlaceState, "projects">, id: string | null | undefined): Defaults {
  const p = id ? s.projects[id] : undefined;
  return p && p.deleted_at === null && p.archived_at === null ? { project_id: p.id } : {};
}

function inEpic(s: Containers, id: string | null | undefined): Defaults {
  const e = id ? s.epics[id] : undefined;
  return e && e.deleted_at === null ? withEpicHome({ epic_id: e.id }, s) : {};
}

/** Adds an epic's home project when the defaults name the epic alone. */
export function withEpicHome<T extends Defaults>(defaults: T, s: Containers): T {
  if (!defaults.epic_id || defaults.project_id !== undefined) return defaults;
  return { ...defaults, ...inProject(s, s.epics[defaults.epic_id]?.project_id) };
}

/** The page's epic, unless the line names a project the epic is not at home in. */
export function epicBesideTyped(
  defaults: Defaults | undefined,
  typed: Capture["project"] | undefined,
  s: Pick<PlaceState, "epics">,
): string | null {
  const id = defaults?.epic_id ?? null;
  const home = id ? s.epics[id]?.project_id : null;
  return typed && home && home !== typed.id ? null : id;
}

/** For a viewer of the team, who adds nothing to it (ADR 048): the task is their own then. */
export function outsideTeam<T extends Defaults>(defaults: T, teamIds: Record<string, true>): T {
  const { project_id, epic_id, tag_ids, ...rest } = defaults;
  const own = (id: string | null | undefined) => id !== undefined && !(id && teamIds[id]);
  const tags = tag_ids?.filter(own);
  return {
    ...rest,
    ...(own(project_id) && { project_id }),
    ...(own(epic_id) && { epic_id }),
    ...(tags?.length && { tag_ids: tags }),
  } as T;
}

/** What a task made in a view gets, so it shows up where it was typed. */
export function defaultsForView(
  view: { scope: ViewScope; filter?: ViewFilter },
  today: string,
  s: Containers,
): Defaults {
  const { scope } = view;
  // Filtered to one project: a task elsewhere would not show.
  const only = view.filter?.project_ids;
  const filtered = only?.length === 1 ? inProject(s, only[0]) : {};
  switch (scope.kind) {
    case "project":
      return { project_id: scope.id };
    case "epic":
      return withEpicHome({ epic_id: scope.id }, s);
    case "tag":
      return { ...filtered, tag_ids: [scope.id] };
    case "today":
      return { ...filtered, today_on: today };
    case "all":
      return filtered;
    default:
      return {};
  }
}

/** The project and epic a board or meeting is linked to, itself or through its task. */
function ofLinks(
  s: PlaceState,
  links: { project_id: string | null; epic_id: string | null; task_id: string | null } | undefined,
): Defaults {
  if (!links) return {};
  const task = links.task_id ? s.tasks[links.task_id] : undefined;
  const epic = inEpic(s, links.epic_id ?? task?.epic_id);
  return { ...epic, ...inProject(s, links.project_id ?? task?.project_id) };
}

/** The project of the task the note is attached to, else the first project or epic it links. */
function ofNote(s: PlaceState, id: string): Defaults {
  const note = s.notes[id];
  if (!note) return {};
  const places = [
    ...(note.task_id ? [inProject(s, s.tasks[note.task_id]?.project_id)] : []),
    ...linkedIds(note.body, "project").map((p) => inProject(s, p)),
    ...linkedIds(note.body, "epic").map((e) => inEpic(s, e)),
  ];
  return places.find((p) => Object.keys(p).length > 0) ?? {};
}

/** What a task created from the New task dialog gets, from the page it was opened on. */
export function defaultsForPath(pathname: string, today: string, s: PlaceState): Defaults {
  const [, kind, id] = pathname.split("/");
  if (kind === "today") return { today_on: today };
  if (!id) return {};
  switch (kind) {
    case "project":
      return { project_id: id };
    case "epic":
      return withEpicHome({ epic_id: id }, s);
    case "tag":
      return { tag_ids: [id] };
    case "task":
      return inProject(s, s.tasks[id]?.project_id);
    case "note":
      return ofNote(s, id);
    case "board":
      return ofLinks(s, s.boards[id]);
    case "meeting":
      return ofLinks(s, s.meetings[id]);
    case "view": {
      const spec = s.views[id]?.spec;
      return spec ? defaultsForView(spec, today, s) : {};
    }
    default:
      return {};
  }
}
