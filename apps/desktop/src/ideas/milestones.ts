// Milestones, tried out without a schema change: a task tagged #milestone is one, on its due
// date. Everything asks `milestoneTag`, so a real field would replace this one place.
import { useMemo } from "react";
import type { Tag, Task } from "../lib/types";
import { useStoreState } from "../store/context";
import { useIdea } from "./flags";

export const MILESTONE_TAG = "milestone";

export function milestoneTag(tags: Record<string, Tag>): string | null {
  return Object.values(tags).find((t) => t.name.toLowerCase() === MILESTONE_TAG)?.id ?? null;
}

const never = () => false;

/** Says whether a task is a milestone; never while the idea is off. */
export function useIsMilestone(): (task: Pick<Task, "tag_ids">) => boolean {
  const on = useIdea("milestones");
  const id = useStoreState((s) => (on ? milestoneTag(s.tags) : null));
  return useMemo(
    () => (id ? (task: Pick<Task, "tag_ids">) => task.tag_ids.includes(id) : never),
    [id],
  );
}
