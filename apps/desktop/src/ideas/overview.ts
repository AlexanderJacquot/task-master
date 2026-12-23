// The numbers of the Overview panel (pure): how full a day is, and what comes next.
import { addDays, atMinute, blockMinutes, holdsTime, parseIso, type Span } from "../lib/calendar";
import { daysFrom } from "../lib/dates";
import { freeMinutes, freeSlots, type PlanHours } from "../lib/planner";
import type { Epic, Task, TimeBlock } from "../lib/types";
import { compareStrings, isAgentTask, isOpen, type ViewContext } from "../lib/views";
import type { Milestone } from "./milestones";

const MS = 60_000;

/** Minutes covered by `spans` between two times; where they overlap counts once. */
export function covered(spans: Iterable<Span>, from: number, to: number): number {
  const sorted = [...spans].sort((a, b) => a.start_at - b.start_at);
  let total = 0;
  let cursor = from;
  for (const span of sorted) {
    const start = Math.max(cursor, span.start_at);
    const end = Math.min(to, span.end_at);
    if (end > start) total += end - start;
    cursor = Math.max(cursor, Math.min(end, to));
  }
  return total / MS;
}

export interface DayLoad {
  iso: string;
  /** Not a working day (a weekend, unless the working hours include them). */
  off: boolean;
  /** Minutes in the working day, the lunch break taken out. */
  capacity: number;
  /** Minutes on the calendar: events and time blocks. */
  booked: number;
  /** Estimates of the day's open tasks that are not on the calendar. */
  unplaced: number;
  /** The day's open tasks with neither a block nor an estimate: not in the numbers. */
  unknown: number;
}

export interface LoadInput {
  /** Those that still need time (`needTime`). */
  waiting: Task[];
  blocks: TimeBlock[];
  /** Timed events and meetings. */
  events: Span[];
  hours: PlanHours;
  ctx: ViewContext;
}

/**
 * The open tasks whose time is still to find, as the calendar's planner sees them: no block
 * today or later (a task due on Friday with a block on Thursday has its time), and no open
 * subtasks (the work is in those).
 */
export function needTime(tasks: Task[], blocks: TimeBlock[], ctx: ViewContext): Task[] {
  const from = atMinute(ctx.today, 0);
  const placed = new Set(
    blocks.filter((b) => holdsTime(b) && b.end_at > from).map((b) => b.task_id),
  );
  const parents = new Set(tasks.filter((t) => isOpen(t, ctx)).map((t) => t.parent_id));
  return tasks.filter(
    (t) => !isAgentTask(t) && isOpen(t, ctx) && !placed.has(t.id) && !parents.has(t.id),
  );
}

/** A task's day: the one it is planned for, else its due date (late ones: today). */
function dayOf(task: Task, today: string): string | null {
  const day =
    task.today_on !== null && task.today_on >= today ? task.today_on : (task.due_date ?? null);
  return day !== null && day < today ? today : day;
}

/**
 * How full a day is. The calendar comes first: a task with a block counts as its block, on
 * the block's day, and only the others add their estimate.
 */
export function dayLoad(iso: string, input: LoadInput): DayLoad {
  const { waiting, blocks, events, hours, ctx } = input;
  const weekday = parseIso(iso).getDay();
  const off = !hours.weekends && (weekday === 0 || weekday === 6);
  const from = atMinute(iso, 0);
  const to = atMinute(addDays(iso, 1), 0);
  const held = blocks.filter((b) => holdsTime(b) && b.start_at < to && b.end_at > from);
  let unplaced = 0;
  let unknown = 0;
  for (const task of waiting) {
    if (dayOf(task, ctx.today) !== iso) continue;
    if (task.estimate_min) unplaced += task.estimate_min;
    else unknown += 1;
  }
  const lunch = hours.lunch ? hours.lunchMin : 0;
  return {
    iso,
    off,
    capacity: off ? 0 : Math.max(0, hours.endMin - hours.startMin - lunch),
    booked: covered([...held, ...events], from, to),
    unplaced,
    unknown,
  };
}

export type LoadState = "off" | "light" | "balanced" | "over";

export function loadState(load: DayLoad): LoadState {
  const total = load.booked + load.unplaced;
  if (load.off) return "off";
  if (total > load.capacity) return "over";
  return total >= load.capacity / 2 ? "balanced" : "light";
}

export interface FreeSlot {
  task: Task;
  start: number;
  end: number;
}

/**
 * The first free time today that holds each task, in the tasks' order, no slot offered
 * twice; `left` are those no gap holds. Only real gaps: around blocks, events and lunch, from now to the end of the day.
 */
export function fitTasks(
  tasks: Task[],
  input: Parameters<typeof freeSlots>[0],
): { fits: FreeSlot[]; left: Task[]; free: number } {
  const slots = freeSlots(input);
  const free = freeMinutes(slots);
  const fits: FreeSlot[] = [];
  const left: Task[] = [];
  for (const task of tasks) {
    const length = blockMinutes(task) * MS;
    const slot = slots.find((s) => s.end - s.start >= length);
    if (!slot) {
      left.push(task);
      continue;
    }
    fits.push({ task, start: slot.start, end: slot.start + length });
    slot.start += length;
  }
  return { fits, left, free };
}

export interface Upcoming {
  kind: "milestone" | "epic" | "task";
  id: string;
  title: string;
  date: string;
  days: number;
}

const KIND_ORDER = { milestone: 0, epic: 1, task: 2 } as const;

/**
 * What comes next, soonest first: milestones and epics' target dates four weeks ahead,
 * tasks only one week (a longer list is the task list again). Nothing that the Today list
 * beside it shows: due today, late, or planned for today.
 */
export function upcoming(
  tasks: Task[],
  epics: Epic[],
  ctx: ViewContext,
  isMilestone: (task: Task) => boolean,
  milestones: Iterable<Milestone> = [],
): Upcoming[] {
  const out: Upcoming[] = [];
  const add = (kind: Upcoming["kind"], id: string, title: string, date: string | null) => {
    if (!date) return;
    const days = daysFrom(ctx.today, date);
    if (days > 0 && days <= (kind === "task" ? 7 : 28)) out.push({ kind, id, title, date, days });
  };
  for (const task of tasks)
    if (!isAgentTask(task) && isOpen(task, ctx) && task.today_on !== ctx.today)
      add(isMilestone(task) ? "milestone" : "task", task.id, task.title, task.due_date);
  for (const m of milestones)
    if (m.task_id === null && !m.done) add("milestone", m.id, m.title, m.date);
  for (const epic of epics)
    if (epic.state === "active") add("epic", epic.id, epic.name, epic.target_date);
  return out.sort(
    (a, b) =>
      a.days - b.days || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || compareStrings(a.id, b.id),
  );
}

/** "Tomorrow", "in 5 days", "in 3 weeks". */
export function countdown(days: number): string {
  if (days < 0) return `${-days} ${days === -1 ? "day" : "days"} late`;
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return days < 14 ? `in ${days} days` : `in ${Math.round(days / 7)} weeks`;
}
