// What a viewer of the team may not change (ADR 048). The server and the core refuse it
// anyway; the screens ask here so they do not offer it.

import type { ReactNode } from "react";
import { isTeamTask, isViewer } from "../lib/team";
import type { Task } from "../lib/types";
import { useStoreState } from "./context";

/** Whether this person only reads the team space and comments. */
export function useViewer(): boolean {
  return useStoreState(isViewer);
}

/** Whether this person may not change a row: it is the team's, and they are a viewer. */
export function useReadOnly(id: string | null | undefined): boolean {
  return useStoreState((s) => !!id && s.teamIds[id] === true && isViewer(s));
}

/** The same for a task, also one inside a team project or task. */
export function useReadOnlyTask(task: Task | undefined): boolean {
  return useStoreState((s) => !!task && isTeamTask(task, s.teamIds) && isViewer(s));
}

/** Controls shown as they are and turned off while `when` holds. */
export function ReadOnly({ when, children }: { when: boolean; children: ReactNode }) {
  if (!when) return children;
  return (
    <fieldset disabled data-read-only="" className="contents">
      {children}
    </fieldset>
  );
}
