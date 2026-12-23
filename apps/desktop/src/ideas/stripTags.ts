// Which tags the one-click strip shows (pure; TagStrip.tsx draws it).
import type { Tag, Task } from "../lib/types";
import { FILTER_NONE } from "../lib/views";

export interface StripTags {
  shown: Tag[];
  /** Tags of the view left to the "more" list. */
  hidden: number;
}

/**
 * The most used tags of `tasks` first, at most `cap` of them. A picked tag past the cap (or
 * no longer on any task) is added at the end, so a filter that is on can always be seen
 * and taken off, and picking a tag never reorders the others. `tasks` are the view's before
 * its tag filter.
 */
export function stripTags(
  tasks: Iterable<Task>,
  tags: Record<string, Tag>,
  selected: string[],
  { cap = 6, without }: { cap?: number; without?: string | undefined } = {},
): StripTags {
  const counts = new Map<string, number>();
  for (const task of tasks)
    for (const id of task.tag_ids)
      if (tags[id] && id !== without) counts.set(id, (counts.get(id) ?? 0) + 1);
  const ordered = [...counts.entries()]
    .sort(([a, m], [b, n]) => n - m || (tags[a]?.name ?? "").localeCompare(tags[b]?.name ?? ""))
    .map(([id]) => id);
  const top = ordered.slice(0, cap);
  const late = selected.filter((id) => id !== FILTER_NONE && tags[id] && !top.includes(id));
  const shown = [...top, ...late].flatMap((id) => tags[id] ?? []);
  return { shown, hidden: ordered.filter((id) => !top.includes(id) && !late.includes(id)).length };
}

/** Whether the strip has anything to show; without it the filter bar keeps its Tags pill. */
export function stripHasTags(...args: Parameters<typeof stripTags>): boolean {
  return args[2].includes(FILTER_NONE) || stripTags(...args).shown.length > 0;
}

/** A click shows only that tag, or everything again; with `add` it joins or leaves the others. */
export function clickTag(selected: string[], id: string, add: boolean): string[] {
  if (add) return selected.includes(id) ? selected.filter((t) => t !== id) : [...selected, id];
  return selected.length === 1 && selected[0] === id ? [] : [id];
}
