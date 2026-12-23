// The line under the Roadmap's scale (ADR 056), as pure functions: milestones, the
// calendar's all-day events, and which of their names fit.

import type { CalendarEvent, Task } from "../../lib/types";
import { FILTER_NONE } from "../../lib/views";
import { dayNumber, isoOf } from "./timeline";

export type Landmark = {
  key: string;
  title: string;
  /** First and last day, both included; the same one for a milestone. */
  start: string;
  end: string;
  /** The task of a milestone; null for a calendar event. */
  task: { id: string; epicId: string | null; done: boolean } | null;
};

const byDate = (a: Landmark, b: Landmark) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0);

/**
 * The milestones on the line, by date: those of the projects picked (all without any), not
 * cancelled ones, nor `epicId`'s own, which have a row each on its timeline. Reached ones
 * stay whatever the completion filter.
 */
export function milestonesOf(
  /** `roadmapTasks` of the store. */
  tasks: Task[],
  options: {
    projects: string[];
    epicId: string | null;
    closed: ReadonlySet<string>;
    cancelled: ReadonlySet<string>;
  },
): Landmark[] {
  const { projects, epicId, closed, cancelled } = options;
  return tasks
    .flatMap((task): Landmark[] => {
      if (!task.milestone || !task.due_date || cancelled.has(task.id)) return [];
      if (projects.length && !projects.includes(task.project_id ?? FILTER_NONE)) return [];
      if (epicId && task.epic_id === epicId) return [];
      return [
        {
          key: `task:${task.id}`,
          title: task.title,
          start: task.due_date,
          end: task.due_date,
          task: { id: task.id, epicId: task.epic_id, done: closed.has(task.id) },
        },
      ];
    })
    .sort(byDate);
}

/**
 * All-day events (holidays, trips). Timed ones stay out: a roadmap with every meeting on it
 * says nothing.
 */
export function eventMarks(events: CalendarEvent[]): Landmark[] {
  return events
    .flatMap((event): Landmark[] => {
      if (!event.start_date || !event.end_date) return [];
      // An all-day event's end date is the day after its last.
      const last = Math.max(dayNumber(event.start_date), dayNumber(event.end_date) - 1);
      return [
        {
          key: `event:${event.calendar_id}:${event.id}`,
          title: event.title,
          start: event.start_date,
          end: isoOf(last),
          task: null,
        },
      ];
    })
    .sort(byDate);
}

/**
 * Which names fit on one line. Every mark is drawn (`mark` px from its left edge).
 * Milestones (`first`) choose before events, each from left to right: a milestone's name
 * covers no other milestone (it may run over an event's box), an event's covers nothing.
 */
export function labelsThatFit(
  labels: Array<{ key: string; left: number; mark: number; width: number; first: boolean }>,
  gap = 8,
): Set<string> {
  const taken = labels.map((l) => ({
    key: l.key,
    from: l.left,
    to: l.left + l.mark,
    box: !l.first,
  }));
  const kept = new Set<string>();
  const order = [...labels].sort((a, b) => Number(b.first) - Number(a.first) || a.left - b.left);
  for (const label of order) {
    const from = label.left;
    const to = label.left + label.width + gap;
    const clash = taken.some(
      (t) => t.key !== label.key && !(label.first && t.box) && from < t.to && to > t.from,
    );
    if (clash) continue;
    taken.push({ key: label.key, from, to, box: false });
    kept.add(label.key);
  }
  return kept;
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
