// Milestones, tried out without the core: kept in memory, so only the demo page has any. One is
// either plain (a name on a date, no work of its own) or a ticket (it points at a task, whose
// title, due date and status it shows). A `milestones` table would replace this file.
import { useMemo, useSyncExternalStore } from "react";
import type { Epic, Task } from "../lib/types";
import { uuidv7 } from "../lib/uuid";
import { useIdea } from "./flags";

interface Plain {
  id: string;
  task_id: null;
  title: string;
  date: string;
  done: boolean;
  /** Where it belongs; null for every project. An epic's milestone has the epic's project. */
  project_id: string | null;
  epic_id: string | null;
}
interface Ticket {
  id: string;
  task_id: string;
}
export type PlainMilestone = Plain;
export type Milestone = Plain | Ticket;

let all: readonly Milestone[] = [];
const listeners = new Set<() => void>();

export function setMilestones(next: readonly Milestone[]) {
  all = next;
  for (const listener of listeners) listener();
}
export function allMilestones(): readonly Milestone[] {
  return all;
}

export function addPlain(input: Omit<Plain, "id" | "task_id" | "done">): void {
  setMilestones([...all, { ...input, id: uuidv7(), task_id: null, done: false }]);
}
/** Marks a task as a milestone; once is enough. */
export function addTicket(taskId: string): void {
  if (all.some((m) => m.task_id === taskId)) return;
  setMilestones([...all, { id: uuidv7(), task_id: taskId }]);
}
export function updatePlain(id: string, changes: Partial<Omit<Plain, "id" | "task_id">>): void {
  setMilestones(all.map((m) => (m.id === id && m.task_id === null ? { ...m, ...changes } : m)));
}
/** Takes the milestone away; a ticket's task stays as it is. */
export function removeMilestone(id: string): void {
  setMilestones(all.filter((m) => m.id !== id));
}
export function removeTicket(taskId: string): void {
  setMilestones(all.filter((m) => m.task_id !== taskId));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const NONE: readonly Milestone[] = [];

/** The milestones; none while the idea is off. */
export function useMilestones(): readonly Milestone[] {
  const on = useIdea("milestones");
  const list = useSyncExternalStore(subscribe, allMilestones, allMilestones);
  return on ? list : NONE;
}

/** Says whether a task is a milestone. */
export function useIsMilestone(): (task: Pick<Task, "id">) => boolean {
  const list = useMilestones();
  return useMemo(() => {
    const ids = new Set(list.map((m) => m.task_id));
    return (task) => ids.has(task.id);
  }, [list]);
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
