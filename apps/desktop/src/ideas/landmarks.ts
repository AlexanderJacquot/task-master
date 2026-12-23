// Landmarks on the roadmap (pure): milestones and all-day events by date, and where the
// labels go so that none is cut.
import { dayNumber, isoOf } from "../features/roadmap/timeline";
import type { CalendarEvent, Task } from "../lib/types";

export interface Landmark {
  key: string;
  kind: "milestone" | "event";
  title: string;
  /** First and last day, both included. */
  start: string;
  end: string;
  /** A milestone's task. */
  taskId?: string;
  epicId?: string | null;
  done?: boolean;
}

/**
 * Milestones with a date and all-day events (holidays, trips, a release day). Timed events
 * stay out: a roadmap with every meeting on it says nothing.
 */
export function landmarksOf(
  tasks: Iterable<Task>,
  events: Iterable<CalendarEvent>,
  isMilestone: (task: Task) => boolean,
  closed: ReadonlySet<string>,
): Landmark[] {
  const out: Landmark[] = [];
  for (const task of tasks) {
    if (!task.due_date || !isMilestone(task)) continue;
    out.push({
      key: `task:${task.id}`,
      kind: "milestone",
      title: task.title,
      start: task.due_date,
      end: task.due_date,
      taskId: task.id,
      epicId: task.epic_id,
      done: closed.has(task.id),
    });
  }
  for (const event of events) {
    if (!event.start_date || !event.end_date) continue;
    // An all-day event's end date is the day after its last.
    const last = Math.max(dayNumber(event.start_date), dayNumber(event.end_date) - 1);
    out.push({
      key: `event:${event.calendar_id}:${event.id}`,
      kind: "event",
      title: event.title,
      start: event.start_date,
      end: isoOf(last),
    });
  }
  return out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

/**
 * Which labels fit on one line. Every mark is drawn (`mark` px from its left edge).
 * Milestones (`first`) choose before events, each from left to right: a milestone's label
 * covers no other milestone (it may run over an event's box), an event's covers nothing.
 */
export function labelsThatFit(
  labels: Array<{ key: string; left: number; mark: number; width: number; first?: boolean }>,
  gap = 8,
): Set<string> {
  const taken = labels.map((l) => ({
    key: l.key,
    from: l.left,
    to: l.left + l.mark,
    box: !l.first,
  }));
  const kept = new Set<string>();
  for (const label of [...labels].sort(
    (a, b) => Number(b.first ?? false) - Number(a.first ?? false) || a.left - b.left,
  )) {
    const from = label.left;
    const to = label.left + label.width + gap;
    const covers = (t: (typeof taken)[number]) =>
      t.key !== label.key && !(label.first && t.box) && from < t.to && to > t.from;
    if (taken.some(covers)) continue;
    taken.push({ key: label.key, from, to, box: false });
    kept.add(label.key);
  }
  return kept;
}

/**
 * Where a bar's label goes: inside when it fits, else beside the bar. Right of it, or left
 * when an arrow leaves from its right end and none comes in on the left.
 */
export function labelSide(
  textWidth: number,
  barWidth: number,
  arrows: { out: boolean; in: boolean },
): "in" | "left" | "right" {
  if (textWidth + 18 <= barWidth) return "in";
  return arrows.out && !arrows.in ? "left" : "right";
}

let context: CanvasRenderingContext2D | null | undefined;
const widths = new Map<string, number>();
/** The width of a 12 px label; about right without a canvas (tests). */
export function textWidth(text: string): number {
  const known = widths.get(text);
  if (known !== undefined) return known;
  if (context === undefined) {
    try {
      context = document.createElement("canvas").getContext("2d");
      if (context) context.font = `12px ${getComputedStyle(document.body).fontFamily}`;
    } catch {
      context = null;
    }
  }
  const width = context ? context.measureText(text).width : text.length * 6.4;
  if (widths.size > 5000) widths.clear();
  widths.set(text, width);
  return width;
}
