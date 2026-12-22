// Helpers for global vs. per-project workflow columns (board steps). The core has the same
// rule and applies it to every write (crates/core/src/workflow.rs); this side keeps the
// optimistic edits in step.

import type { Status, StatusCategory, Task } from "./types";

/** Global default statuses (`project_id` unset/null). */
export function globalStatuses(statuses: Status[]): Status[] {
  return statuses.filter((s) => !s.project_id && s.deleted_at === null);
}

/** Whether a project defines its own custom board steps. */
export function projectHasCustomSteps(statuses: Status[], projectId: string | null): boolean {
  if (!projectId) return false;
  return statuses.some((s) => s.project_id === projectId && s.deleted_at === null);
}

/** The workflow columns a project uses: its own custom steps if any, else the global default. */
export function statusesForProject(statuses: Status[], projectId: string | null): Status[] {
  if (projectId) {
    const custom = statuses.filter((s) => s.project_id === projectId && s.deleted_at === null);
    if (custom.length > 0) return custom;
  }
  return globalStatuses(statuses);
}

/**
 * Columns for a board or list view. A project view uses that project's workflow; global
 * or cross-project views use global statuses plus any custom status actually held by a
 * task in the view, so no task is ever hidden.
 */
export function statusesForView(
  statuses: Status[],
  projectId: string | undefined,
  tasks: Iterable<Task>,
): Status[] {
  if (projectId) {
    const base = statusesForProject(statuses, projectId);
    const seen = new Set(base.map((s) => s.id));
    const extras: Status[] = [];
    for (const t of tasks) {
      if (!seen.has(t.status_id)) {
        const st = statuses.find((s) => s.id === t.status_id && s.deleted_at === null);
        if (st) {
          seen.add(st.id);
          extras.push(st);
        }
      }
    }
    return extras.length ? [...base, ...extras] : base;
  }
  const base = globalStatuses(statuses);
  const seen = new Set(base.map((s) => s.id));
  const extras: Status[] = [];
  for (const t of tasks) {
    if (!seen.has(t.status_id)) {
      const st = statuses.find((s) => s.id === t.status_id && s.deleted_at === null);
      if (st) {
        seen.add(st.id);
        extras.push(st);
      }
    }
  }
  return extras.length ? [...base, ...extras] : base;
}

/** First status of `category` in `list`, else first `todo`, else first available. */
export function statusForCategory(list: Status[], category: StatusCategory): Status | undefined {
  return (
    list.find((s) => s.category === category) ?? list.find((s) => s.category === "todo") ?? list[0]
  );
}

/**
 * The column of `projectId`'s workflow that status `id` stands for: itself when it is one of
 * them, else the one of the same name and category, else the first of the category, else the
 * first to-do one. A cancelled task stays as it is where nothing is for cancelled ones.
 */
export function statusInWorkflow(statuses: Status[], projectId: string | null, id: string): string {
  const columns = statusesForProject(statuses, projectId);
  const wanted = statuses.find((s) => s.id === id);
  if (!wanted || columns.some((s) => s.id === id)) return id;
  const name = wanted.name.trim().toLowerCase();
  const same = columns.filter((s) => s.category === wanted.category);
  const found = same.find((s) => s.name.trim().toLowerCase() === name) ?? same[0];
  if (found) return found.id;
  if (wanted.category === "cancelled") return id;
  return statusForCategory(columns, wanted.category)?.id ?? id;
}
