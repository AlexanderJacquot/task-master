// What sharing to the team takes along (ADR 033, ADR 043), as the core's `SharePlan`: shown
// before it is done. Pure functions of the store.

import type { Board, BoardElement, Note, Task } from "./types";

type ById<T> = Record<string, T>;

/** The part of the store this reads. */
export interface ShareState {
  projects: ById<{ id: string; parent_id: string | null }>;
  epics: ById<{ id: string; project_id: string | null }>;
  tasks: ById<Task>;
  notes: ById<Note>;
  boards: ById<Board>;
  teamIds: Record<string, true>;
}

/** Ids of everything that moves with these projects, boards left out. */
export function movedWith(s: ShareState, projectIds: readonly string[]): Set<string> {
  const moved = new Set(projectIds);
  const mine = <T extends { id: string }>(rows: ById<T>) =>
    Object.values(rows).filter((r) => !s.teamIds[r.id]);
  for (const p of mine(s.projects)) {
    if (p.parent_id && projectIds.includes(p.parent_id)) moved.add(p.id);
  }
  for (const e of mine(s.epics)) if (e.project_id && moved.has(e.project_id)) moved.add(e.id);
  const tasks = mine(s.tasks);
  for (const t of tasks) {
    if ((t.project_id && moved.has(t.project_id)) || (t.epic_id && moved.has(t.epic_id))) {
      moved.add(t.id);
    }
  }
  // Subtasks, at any depth.
  for (let before = -1; before !== moved.size; ) {
    before = moved.size;
    for (const t of tasks) if (t.parent_id && moved.has(t.parent_id)) moved.add(t.id);
  }
  for (const n of mine(s.notes)) if (n.task_id && moved.has(n.task_id)) moved.add(n.id);
  return moved;
}

const ownerOf = (b: Board) => b.project_id ?? b.epic_id ?? b.task_id;

/** The personal boards owned by something that moves. */
export function boardsAlong(s: ShareState, moved: ReadonlySet<string>): Board[] {
  return Object.values(s.boards).filter((b) => {
    const owner = ownerOf(b);
    return !s.teamIds[b.id] && owner !== null && moved.has(owner);
  });
}

/** Whether a board's owner stays personal, so the shared board has none. */
export function losesOwner(s: ShareState, board: Board, moved: ReadonlySet<string>): boolean {
  const owner = ownerOf(board);
  return owner !== null && !moved.has(owner) && !s.teamIds[owner];
}

/** The personal tasks and notes shown as cards that stay behind: they become stickies. */
export function cardsLeft(
  s: ShareState,
  elements: readonly BoardElement[],
  moved: ReadonlySet<string>,
): Array<Task | Note> {
  const left = new Map<string, Task | Note>();
  for (const e of elements) {
    const id = e.ref_id;
    if (!id || moved.has(id) || s.teamIds[id]) continue;
    const row = e.kind === "task" ? s.tasks[id] : e.kind === "note" ? s.notes[id] : undefined;
    if (row) left.set(id, row);
  }
  return [...left.values()];
}

/** The project shared to share a task: its own, or the area that one sits in. */
function rootProject(s: ShareState, taskId: string): string | null {
  let task = s.tasks[taskId];
  for (let depth = 0; task && depth < 20; depth++) {
    const id = task.project_id ?? (task.epic_id ? s.epics[task.epic_id]?.project_id : null);
    if (id) return rootOf(s, id);
    task = task.parent_id ? s.tasks[task.parent_id] : undefined;
  }
  return null;
}

function rootOf(s: ShareState, projectId: string): string | null {
  const project = s.projects[projectId];
  if (!project || s.teamIds[projectId]) return null;
  const area = project.parent_id ? s.projects[project.parent_id] : undefined;
  return area && !s.teamIds[area.id] ? area.id : project.id;
}

/** The personal projects that could go along with a board: of its cards, and its owner's. */
export function projectsOf(
  s: ShareState,
  board: Board,
  elements: readonly BoardElement[],
): string[] {
  const found = new Set<string>();
  const add = (id: string | null | undefined) => id && found.add(id);
  if (board.project_id) add(rootOf(s, board.project_id));
  const epicProject = board.epic_id ? s.epics[board.epic_id]?.project_id : null;
  if (epicProject) add(rootOf(s, epicProject));
  if (board.task_id) add(rootProject(s, board.task_id));
  for (const card of cardsLeft(s, elements, new Set())) {
    // A note goes with the task it is attached to.
    const task = "status_id" in card ? card.id : card.task_id;
    if (task) add(rootProject(s, task));
  }
  return [...found];
}
