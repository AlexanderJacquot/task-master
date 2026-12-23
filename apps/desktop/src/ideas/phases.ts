// Phases are epics seen as dated steps of a project (pure): their dates and progress are the
// roadmap's, so there is nothing new to keep.
import { cancelledTaskIds } from "../features/roadmap/model";
import { type Bar, epicItems } from "../features/roadmap/timeline";
import type { Epic, Status, Task } from "../lib/types";
import { compareRank, compareStrings } from "../lib/views";

export interface Phase {
  epic: Epic;
  /** Its bar on the roadmap; null without a target date. */
  dates: Bar | null;
  done: number;
  total: number;
}

/** Dated phases first, by start; the others after them in the epics' own order. */
export function phasesOf(
  epics: Epic[],
  tasks: Task[],
  statuses: Status[],
  starts: Readonly<Record<string, string>>,
): Phase[] {
  const closed = new Set(
    statuses.filter((s) => s.category === "done" || s.category === "cancelled").map((s) => s.id),
  );
  const done = new Set(tasks.filter((t) => closed.has(t.status_id)).map((t) => t.id));
  const cancelled = cancelledTaskIds(tasks, statuses);
  const own = tasks.filter((t) => t.owner !== "agent");
  const items = new Map(
    epicItems(epics, own, starts, { done, cancelled }, () => "").map((item) => [item.id, item]),
  );
  return epics
    .map((epic) => {
      const mine = own.filter((t) => t.epic_id === epic.id && !cancelled.has(t.id));
      return {
        epic,
        dates: items.get(epic.id)?.bar ?? null,
        done: mine.filter((t) => done.has(t.id)).length,
        total: mine.length,
      };
    })
    .sort((a, b) => {
      if (a.dates && b.dates)
        return (
          compareStrings(a.dates.start, b.dates.start) || compareStrings(a.dates.end, b.dates.end)
        );
      if (a.dates || b.dates) return a.dates ? -1 : 1;
      return compareStrings(a.epic.rank, b.epic.rank);
    });
}

export interface PhaseSection {
  status: Status;
  tasks: Task[];
}

/** A phase's open tasks under their status, in workflow order; empty statuses left out. */
export function phaseSections(tasks: Task[], statuses: Status[]): PhaseSection[] {
  return statuses
    .filter((s) => s.category !== "done" && s.category !== "cancelled")
    .map((status) => ({
      status,
      tasks: tasks.filter((t) => t.status_id === status.id).sort(compareRank),
    }))
    .filter((section) => section.tasks.length > 0);
}
