// Which epics belong with which project: the epic pickers offer an epic only to the tasks
// of its home project (and that project's area), and the sidebar folds epics by project.
import type { Epic, Project, Status, Task } from "./types";

/**
 * Whether `epic` is offered for a task (or meeting) in `projectId`. An epic without a home
 * project goes anywhere, and anything goes outside a project (the Inbox). An epic of
 * project P goes to P's tasks, to the projects inside P when P is an area, and to the area
 * holding P.
 */
export function epicFitsProject(
  epic: Pick<Epic, "project_id">,
  projectId: string | null | undefined,
  projects: Record<string, Pick<Project, "parent_id">>,
): boolean {
  const home = epic.project_id;
  if (!home || !projectId || home === projectId) return true;
  return projects[projectId]?.parent_id === home || projects[home]?.parent_id === projectId;
}

/** `epics` offered for `projectId` (see `epicFitsProject`); `keep` stays whatever its home. */
export function epicsForProject<E extends Pick<Epic, "id" | "project_id">>(
  epics: E[],
  projectId: string | null | undefined,
  projects: Record<string, Pick<Project, "parent_id">>,
  keep?: string | null,
): E[] {
  return epics.filter((e) => e.id === keep || epicFitsProject(e, projectId, projects));
}

/**
 * Whether `projectId` can become the home of `epicId` (a drop in the sidebar): a project
 * that is not archived, is not its home already, and is in the epic's space: a personal
 * epic and a team project live in different databases (ADR 033).
 */
export function canBeHome(
  epicId: string,
  projectId: string,
  state: {
    epics: Record<string, Pick<Epic, "project_id">>;
    projects: Record<string, Pick<Project, "archived_at">>;
    teamIds: Record<string, true>;
  },
): boolean {
  const epic = state.epics[epicId];
  const project = state.projects[projectId];
  if (!epic || !project || project.archived_at !== null) return false;
  if (epic.project_id === projectId) return false;
  return Boolean(state.teamIds[epicId]) === Boolean(state.teamIds[projectId]);
}

export interface EpicFolder<E> {
  project: Project;
  epics: E[];
}

/**
 * `epics` (already in display order) split into the ones without a live home project and
 * one folder per home project, in `order` (the sidebar's project ids) and then archived
 * projects by name.
 */
export function epicFolders<E extends Pick<Epic, "project_id">>(
  epics: E[],
  projects: Record<string, Project>,
  order: string[],
): { loose: E[]; folders: EpicFolder<E>[] } {
  const loose: E[] = [];
  const byProject = new Map<string, E[]>();
  for (const epic of epics) {
    const home = epic.project_id ? projects[epic.project_id] : undefined;
    if (!home) {
      loose.push(epic);
      continue;
    }
    const list = byProject.get(home.id);
    if (list) list.push(epic);
    else byProject.set(home.id, [epic]);
  }
  const position = new Map(order.map((id, i) => [id, i]));
  const folders = [...byProject.keys()]
    .map((id) => ({ project: projects[id] as Project, epics: byProject.get(id) ?? [] }))
    .sort((a, b) => {
      const pa = position.get(a.project.id) ?? Number.POSITIVE_INFINITY;
      const pb = position.get(b.project.id) ?? Number.POSITIVE_INFINITY;
      return pa !== pb ? pa - pb : a.project.name.localeCompare(b.project.name);
    });
  return { loose, folders };
}

/** What an epic's tasks add up to: progress, and the projects they sit in. */
export interface EpicStats {
  /** Tasks done, out of `total` (cancelled ones left out). */
  done: number;
  total: number;
  /** Where its tasks are (cancelled ones left out): a project id, or null for the Inbox; most first. */
  places: Array<{ projectId: string | null; count: number }>;
}

export const NO_TASKS: EpicStats = { done: 0, total: 0, places: [] };

/** `EpicStats` of every epic that has a task, by epic id. */
export function epicStats(
  tasks: Iterable<Pick<Task, "epic_id" | "project_id" | "status_id">>,
  statuses: Record<string, Pick<Status, "category">>,
): Map<string, EpicStats> {
  const counts = new Map<
    string,
    { done: number; total: number; places: Map<string | null, number> }
  >();
  for (const t of tasks) {
    if (!t.epic_id) continue;
    const category = statuses[t.status_id]?.category ?? "todo";
    if (category === "cancelled") continue;
    let c = counts.get(t.epic_id);
    if (!c) {
      c = { done: 0, total: 0, places: new Map() };
      counts.set(t.epic_id, c);
    }
    c.total += 1;
    if (category === "done") c.done += 1;
    c.places.set(t.project_id, (c.places.get(t.project_id) ?? 0) + 1);
  }
  const stats = new Map<string, EpicStats>();
  for (const [id, c] of counts) {
    const places = [...c.places]
      .map(([projectId, count]) => ({ projectId, count }))
      .sort((a, b) => b.count - a.count);
    stats.set(id, { done: c.done, total: c.total, places });
  }
  return stats;
}

/** An active epic whose target date is behind `today` (ISO dates compare as strings). */
export function isLate(epic: Pick<Epic, "state" | "target_date">, today: string): boolean {
  return epic.state === "active" && epic.target_date !== null && epic.target_date < today;
}

/**
 * "Tasks in Garden (3), Inbox (1)": where an epic's tasks are, for an epic without a home
 * project; for one with a home, only the tasks outside it ("Also in Shed (2)"). Empty when
 * there is nothing to say.
 */
export function placesLabel(
  epic: Pick<Epic, "project_id">,
  places: EpicStats["places"],
  projects: Record<string, Pick<Project, "name">>,
): string {
  const name = (id: string | null) => (id ? (projects[id]?.name ?? "Unknown project") : "Inbox");
  const shown = epic.project_id ? places.filter((p) => p.projectId !== epic.project_id) : places;
  if (!shown.length) return "";
  const list = shown.map((p) => `${name(p.projectId)} (${p.count})`).join(", ");
  return epic.project_id ? `Also in ${list}` : `Tasks in ${list}`;
}

/** The two kinds of epic, as the app names them: across projects, or kept in one project. */
export const ACROSS_PROJECTS = "Across projects";
export const HOME_HINT =
  "With a home project, the epic is offered to that project's tasks and listed under it. Without one, it works across projects.";

/** A row of the Epics page: a group heading, an epic, or the fold of finished epics. */
export type EpicRow<E> =
  | { kind: "group"; key: string; project: Project | null; count: number }
  | { kind: "epic"; key: string; epic: E }
  | { kind: "finished"; key: string; count: number; open: boolean };

/**
 * The Epics page as rows: active epics across projects, then one group per home project
 * (in `order`); then the fold of done and dropped epics, grouped the same way when open.
 */
export function epicRows<E extends Pick<Epic, "id" | "project_id" | "state">>(
  epics: E[],
  projects: Record<string, Project>,
  order: string[],
  showFinished: boolean,
): EpicRow<E>[] {
  const rows: EpicRow<E>[] = [];
  const grouped = (list: E[], prefix: string) => {
    const { loose, folders } = epicFolders(list, projects, order);
    const groups = [...(loose.length ? [{ project: null, epics: loose }] : []), ...folders];
    for (const { project, epics: inGroup } of groups) {
      rows.push({
        kind: "group",
        key: `${prefix}:${project?.id ?? "across"}`,
        project,
        count: inGroup.length,
      });
      for (const epic of inGroup) rows.push({ kind: "epic", key: epic.id, epic });
    }
  };
  const active = epics.filter((e) => e.state === "active");
  const finished = epics.filter((e) => e.state !== "active");
  grouped(active, "active");
  if (finished.length) {
    rows.push({ kind: "finished", key: "finished", count: finished.length, open: showFinished });
    if (showFinished) grouped(finished, "finished");
  }
  return rows;
}
