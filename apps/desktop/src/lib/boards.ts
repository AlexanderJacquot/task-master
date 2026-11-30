// Boards (ADR 043): pure helpers shared by the store's actions, the sidebar and the page.

import type {
  Board,
  BoardElement,
  BoardOwner,
  ElementChange,
  Epic,
  NewBoardElement,
  Task,
} from "./types";
import { uuidv7 } from "./uuid";

/** A board's title as shown. */
export function boardTitle(board: Pick<Board, "title">): string {
  return board.title.trim() || "Untitled board";
}

/** The boards of a project (its epics' and tasks' too), an epic (its tasks') or a task. */
export function boardsOf(
  boards: Board[],
  owner: BoardOwner,
  epics: Record<string, Epic>,
  tasks: Record<string, Task>,
): Board[] {
  return boards
    .filter((b) => {
      if (b.is_template) return false;
      const task = b.task_id ? tasks[b.task_id] : undefined;
      if (owner.task) return b.task_id === owner.task;
      if (owner.epic) return b.epic_id === owner.epic || task?.epic_id === owner.epic;
      const epic = b.epic_id ? epics[b.epic_id] : undefined;
      return [b.project_id, epic?.project_id, task?.project_id].includes(owner.project);
    })
    .sort((a, b) => b.updated_at - a.updated_at);
}

/** The columns of an element a gesture can write. */
export type BoardElementPatch = Partial<
  Pick<
    BoardElement,
    | "rank"
    | "frame_id"
    | "x"
    | "y"
    | "w"
    | "h"
    | "rotation"
    | "stroke_color"
    | "fill_color"
    | "stroke_width"
    | "font_size"
    | "text_align"
    | "style"
    | "text"
    | "points"
    | "from_id"
    | "from_anchor"
    | "to_id"
    | "to_anchor"
    | "locked"
  >
>;

const COORDINATES = new Set(["x", "y", "w", "h"]);

/** A coordinate as the core stores it: three decimals, never -0. */
export function roundCoordinate(v: number): number {
  return Math.round(v * 1000) / 1000 + 0;
}

function stored<K extends keyof BoardElementPatch>(key: K, value: BoardElementPatch[K]) {
  if (typeof value !== "number") return value;
  if (COORDINATES.has(key)) return roundCoordinate(value) as BoardElementPatch[K];
  if (key === "rotation") return (Math.round(value * 1e6) / 1e6 + 0) as BoardElementPatch[K];
  return value;
}

/** The element with `patch` applied, as the core will store it. */
export function patchElement(
  element: BoardElement,
  patch: BoardElementPatch,
  now: number,
): BoardElement {
  const next = { ...element, updated_at: now };
  for (const key of Object.keys(patch) as Array<keyof BoardElementPatch>) {
    Object.assign(next, { [key]: stored(key, patch[key]) });
  }
  return next;
}

const ENDS = new Set<string>(["from_id", "from_anchor", "to_id", "to_anchor"]);

function connectorEnd(id: string | null, anchor: BoardElement["from_anchor"]) {
  return id ? { id, anchor: anchor ?? ("center" as const) } : null;
}

/** The commands' changes for the fields `patch` really changes. */
export function elementChanges(element: BoardElement, patch: BoardElementPatch): ElementChange[] {
  const out: ElementChange[] = [];
  const next = { ...element, ...patch };
  // An end's element and anchor are one change.
  if (next.from_id !== element.from_id || next.from_anchor !== element.from_anchor) {
    out.push({ from: connectorEnd(next.from_id, next.from_anchor) });
  }
  if (next.to_id !== element.to_id || next.to_anchor !== element.to_anchor) {
    out.push({ to: connectorEnd(next.to_id, next.to_anchor) });
  }
  for (const key of Object.keys(patch) as Array<keyof BoardElementPatch>) {
    if (ENDS.has(key)) continue;
    const value = stored(key, patch[key]);
    if (value !== undefined && value !== element[key]) {
      out.push({ [key]: value } as ElementChange);
    }
  }
  return out;
}

/** Elements with new ids, pointing at each other's copies and at nothing left out. */
export function copyElements(elements: BoardElement[]): BoardElement[] {
  const ids = new Map(elements.map((e) => [e.id, uuidv7()]));
  const copy = (id: string | null) => (id && ids.get(id)) || null;
  return elements.map((e) => ({
    ...e,
    id: ids.get(e.id) as string,
    frame_id: copy(e.frame_id),
    from_id: copy(e.from_id),
    to_id: copy(e.to_id),
  }));
}

/** An element as `add_board_elements` takes it: only the fields it has. */
export function newElement(e: BoardElement): NewBoardElement {
  const { id, kind, rank, x, y, w, h } = e;
  const out: NewBoardElement = {
    id,
    kind,
    rank,
    x: roundCoordinate(x),
    y: roundCoordinate(y),
    w: roundCoordinate(w),
    h: roundCoordinate(h),
    rotation: e.rotation,
    locked: e.locked,
  };
  if (e.frame_id) out.frame_id = e.frame_id;
  if (e.shape) out.shape = e.shape;
  if (e.stroke_color) out.stroke_color = e.stroke_color;
  if (e.fill_color) out.fill_color = e.fill_color;
  if (e.stroke_width !== null) out.stroke_width = e.stroke_width;
  if (e.font_size !== null) out.font_size = e.font_size;
  if (e.text_align) out.text_align = e.text_align;
  if (e.style) out.style = e.style;
  if (e.text !== null) out.text = e.text;
  if (e.points) out.points = e.points;
  if (e.ref_id) out.ref_id = e.ref_id;
  const from = connectorEnd(e.from_id, e.from_anchor);
  const to = connectorEnd(e.to_id, e.to_anchor);
  if (from) out.from = from;
  if (to) out.to = to;
  return out;
}
