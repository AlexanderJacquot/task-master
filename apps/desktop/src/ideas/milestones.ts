// Milestones, tried out without the core: a milestone is a task with a yes/no, on its due
// date. The marked tasks are kept in memory, so only the demo page has any. ADR 056 proposes
// the real thing, `tasks.milestone`, which would replace this file.
import { useCallback, useSyncExternalStore } from "react";
import type { Epic, Task } from "../lib/types";
import { useIdea } from "./flags";

let marked: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

export function setMilestones(ids: Iterable<string>) {
  marked = new Set(ids);
  for (const listener of listeners) listener();
}
export function milestoneIds(): ReadonlySet<string> {
  return marked;
}
export function setMilestone(taskId: string, on: boolean) {
  const next = new Set(marked);
  if (on) next.add(taskId);
  else next.delete(taskId);
  setMilestones(next);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Says whether a task is a milestone; never while the idea is off. */
export function useIsMilestone(): (task: Pick<Task, "id">) => boolean {
  const on = useIdea("milestones");
  const ids = useSyncExternalStore(subscribe, milestoneIds, milestoneIds);
  return useCallback((task) => on && ids.has(task.id), [on, ids]);
}

/** The project and epic a place in the form stands for: "", "project:<id>" or "epic:<id>". */
export function placeOf(
  value: string,
  epics: Record<string, Pick<Epic, "project_id">>,
): { project_id: string | null; epic_id: string | null } {
  if (value.startsWith("epic:")) {
    const epic_id = value.slice(5);
    return { epic_id, project_id: epics[epic_id]?.project_id ?? null };
  }
  return { epic_id: null, project_id: value.startsWith("project:") ? value.slice(8) : null };
}
