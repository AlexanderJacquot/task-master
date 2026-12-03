/**
 * Dragging an epic in the sidebar onto a project, which becomes its home: a project row (in
 * Projects or the team's section) or a project's folder under Epics. As in `taskDrop.ts`,
 * the targets are plain elements marked with an attribute and hit-tested at the pointer,
 * because the project rows belong to other dnd-kit contexts.
 */
import { useSyncExternalStore } from "react";
import { canBeHome } from "../../lib/epics";
import { updateEpic } from "../../store/actions";
import { useTaskStore } from "../../store/context";
import type { TaskStore } from "../../store/store";
import { hitTest } from "../shell/taskDrop";

export const EPIC_DROP_ATTR = "data-epic-drop";

/** Makes `projectId` the epic's home, when it can be (`canBeHome`); one undoable write. */
export function applyEpicDrop(store: TaskStore, epicId: string, projectId: string) {
  if (!canBeHome(epicId, projectId, store.getState())) return Promise.resolve(null);
  return updateEpic(store, epicId, [{ project_id: projectId }]);
}

/** A project has two targets: its row, and its folder under Epics. */
export type EpicDropPlace = "row" | "folder";

interface DragState {
  /** The dragged epic, or null. */
  dragging: string | null;
  /** The key (`place:projectId`) of the target under the pointer, or null. */
  over: string | null;
}

const IDLE: DragState = { dragging: null, over: null };
let state: DragState = IDLE;
let pointer: { x: number; y: number } | null = null;
const listeners = new Set<() => void>();

function set(next: DragState) {
  if (next.dragging === state.dragging && next.over === state.over) return;
  state = next;
  for (const l of listeners) l();
}

function retest() {
  if (state.dragging && pointer)
    set({ ...state, over: hitTest(pointer.x, pointer.y, EPIC_DROP_ATTR) });
}

function onPointerMove(e: PointerEvent) {
  pointer = { x: e.clientX, y: e.clientY };
  retest();
}

export function startEpicDrag(epicId: string) {
  set({ dragging: epicId, over: null });
  window.addEventListener("pointermove", onPointerMove, { capture: true });
  // The sidebar scrolls under a resting pointer when a drag nears its edge.
  window.addEventListener("scroll", retest, { capture: true });
}

/** Ends the drag; returns the project it was dropped on, if any. */
export function finishEpicDrag(): string | null {
  const { over } = state;
  window.removeEventListener("pointermove", onPointerMove, { capture: true });
  window.removeEventListener("scroll", retest, { capture: true });
  pointer = null;
  set(IDLE);
  return over?.slice(over.indexOf(":") + 1) ?? null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Marks an element as standing for `projectId` while an epic it can take is dragged. Spread
 * `props` on the element; `isOver` is true while the pointer is over it.
 */
export function useEpicDropTarget(place: EpicDropPlace, projectId: string) {
  const store = useTaskStore();
  const { dragging, over } = useSyncExternalStore(subscribe, () => state);
  const active = dragging !== null && canBeHome(dragging, projectId, store.getState());
  const key = `${place}:${projectId}`;
  return {
    isOver: active && over === key,
    props: (active ? { [EPIC_DROP_ATTR]: key } : {}) as Record<string, string>,
  };
}
