// Sample data for the ideas demo (`ideas.html`): dated epics, milestones, a filled
// calendar and more tags than fit on a line, on top of the README's demo data.
import type { Milestone } from "../ideas/milestones";
import type { CalendarApi } from "../lib/api";
import { addDays, atMinute } from "../lib/calendar";
import { isoDate } from "../lib/dates";
import type { CalendarEvent, CalendarStatus, Epic, Snapshot, Tag, Task } from "../lib/types";
import { STATUS, task, timeBlock } from "../test/fixtures";
import { epics as baseEpics, tags as baseTags, tasks as baseTasks, demoSnapshot } from "./demo";

const today = isoDate();
const day = (n: number) => addDays(today, n);
const now = Date.now();
const stamp = { created_at: now - 20 * 86_400_000, updated_at: now - 86_400_000, deleted_at: null };

/** The working day `n` working days from today, so the sample week looks like one. */
function workday(n: number): string {
  let iso = today;
  for (let left = n; left > 0; ) {
    iso = addDays(iso, 1);
    const weekday = new Date(`${iso}T12:00:00`).getDay();
    if (weekday !== 0 && weekday !== 6) left--;
  }
  return iso;
}

const tag = (id: string, name: string, color: string): Tag => ({ id, name, color, ...stamp });
const extraTags = [
  tag("g-legal", "legal", "#64748b"),
  tag("g-perf", "performance", "#ef4444"),
  tag("g-a11y", "accessibility", "#22c55e"),
  tag("g-photo", "photos", "#ec4899"),
  tag("g-print", "print", "#a855f7"),
];

const epic = (
  id: string,
  project_id: string,
  name: string,
  color: string,
  icon: string,
  rank: string,
  target: number | null,
): Epic => ({
  id,
  project_id,
  name,
  color,
  icon,
  description: null,
  target_date: target === null ? null : day(target),
  state: "active",
  rank,
  ...stamp,
});
const targets: Record<string, number> = { "e-design": 2, "e-shop": 19, "e-launch": 34 };
const epics: Epic[] = [
  ...baseEpics.map((e) => ({ ...e, target_date: day(targets[e.id] ?? 30) })),
  epic("e-legal", "p-site", "Terms and privacy", "#64748b", "bookmark", "a3", 8),
  epic("e-text", "p-book", "Text", "#14b8a6", "tag", "a4", 16),
  epic("e-print", "p-book", "Print run", "#a855f7", "square", "a5", 41),
  epic("e-proof", "p-book", "Proofs", "#ec4899", "circle", "a6", 23),
];

const t = (over: Partial<Task>) => task({ ...stamp, ...over });
const site = (epic_id: string, over: Partial<Task>) =>
  t({ project_id: "p-site", epic_id, ...over });
const book = (epic_id: string, over: Partial<Task>) =>
  t({ project_id: "p-book", epic_id, ...over });

const more: Task[] = [
  site("e-design", {
    title: "Contrast audit",
    status_id: STATUS.todo,
    due_date: day(1),
    estimate_min: 45,
    tag_ids: ["g-a11y", "g-design"],
    today_on: today,
  }),
  site("e-design", {
    title: "Dark palette",
    status_id: STATUS.done,
    completed_at: now - 3 * 86_400_000,
    tag_ids: ["g-design"],
    due_date: day(-6),
  }),
  site("e-design", {
    title: "Spacing scale",
    status_id: STATUS.done,
    completed_at: now - 6 * 86_400_000,
    tag_ids: ["g-design"],
    due_date: day(-9),
  }),
  site("e-design", {
    title: "Components frozen",
    status_id: STATUS.todo,
    due_date: day(2),
  }),
  site("e-shop", {
    title: "Address form",
    status_id: STATUS.done,
    completed_at: now - 2 * 86_400_000,
    tag_ids: ["g-front"],
    due_date: day(-2),
  }),
  site("e-shop", {
    title: "Load test the checkout",
    status_id: STATUS.backlog,
    due_date: day(15),
    estimate_min: 240,
    tag_ids: ["g-perf"],
  }),
  site("e-shop", {
    title: "First test order",
    status_id: STATUS.backlog,
    due_date: day(12),
  }),
  site("e-launch", {
    title: "Invite the beta group",
    status_id: STATUS.todo,
    due_date: day(20),
    estimate_min: 60,
    tag_ids: ["g-copy"],
  }),
  site("e-launch", {
    title: "Compress the hero images",
    status_id: STATUS.todo,
    tag_ids: ["g-perf", "g-front"],
    estimate_min: 90,
    today_on: workday(1),
  }),
  site("e-launch", {
    title: "Public launch",
    status_id: STATUS.backlog,
    due_date: day(34),
  }),
  site("e-legal", {
    title: "Cookie notice",
    status_id: STATUS.todo,
    tag_ids: ["g-legal"],
    due_date: day(8),
    estimate_min: 60,
  }),
  site("e-legal", {
    title: "Have the terms read",
    status_id: STATUS.waiting,
    tag_ids: ["g-legal"],
    due_date: day(7),
  }),
  book("e-text", {
    title: "Draft chapter 4: lichens",
    status_id: STATUS.todo,
    tag_ids: ["g-copy"],
    due_date: day(9),
    estimate_min: 480,
    today_on: workday(2),
  }),
  book("e-text", {
    title: "Glossary",
    status_id: STATUS.todo,
    tag_ids: ["g-copy"],
    due_date: day(14),
    estimate_min: 180,
    today_on: workday(2),
  }),
  book("e-text", {
    title: "Manuscript done",
    status_id: STATUS.backlog,
    due_date: day(16),
  }),
  book("e-proof", {
    title: "Check the color proofs",
    status_id: STATUS.backlog,
    tag_ids: ["g-photo", "g-print"],
    due_date: day(23),
    estimate_min: 120,
  }),
  book("e-print", {
    title: "Choose the paper",
    status_id: STATUS.backlog,
    tag_ids: ["g-print"],
    due_date: day(29),
  }),
  book("e-print", {
    title: "To the printer",
    status_id: STATUS.backlog,
    due_date: day(41),
  }),
];

/** Dates and estimates the README's tasks do without. */
const patches: Record<string, Partial<Task>> = {
  "Draft chapter 3: mushrooms": { epic_id: "e-text", due_date: day(5) },
  "Outline the chapters": { epic_id: "e-text", due_date: day(-8) },
  "Sort the autumn photos": { tag_ids: ["g-photo"], estimate_min: 45 },
  "Draw the icon set": { due_date: day(2), estimate_min: 240 },
  "Define color and type tokens": { due_date: day(-5) },
  "Build button, input and card components": { due_date: day(1) },
  "Stripe payment step": { due_date: day(11), estimate_min: 960 },
  "Order confirmation emails": { due_date: day(13), estimate_min: 120 },
  "Assemble the landing page": { due_date: day(24), estimate_min: 480 },
  "Launch day checklist": { due_date: day(33) },
};
const tasks = [...baseTasks.map((x) => ({ ...x, ...patches[x.title] })), ...more];
const idOf = (title: string) => tasks.find((x) => x.title === title)?.id ?? "";

/** Tickets marked as milestones, and two plain ones: in a project, and across all of them. */
export const demoMilestones: Milestone[] = [
  ...[
    "Components frozen",
    "First test order",
    "Public launch",
    "Manuscript done",
    "To the printer",
  ].map((title, i) => ({ id: `mt-${i}`, task_id: idOf(title) })),
  {
    id: "mp-1",
    task_id: null,
    title: "Beta opens",
    date: day(24),
    done: false,
    project_id: "p-site",
    epic_id: "e-launch",
  },
  {
    id: "mp-2",
    task_id: null,
    title: "End of quarter",
    date: day(48),
    done: false,
    project_id: null,
    epic_id: null,
  },
];

const at = (iso: string, hour: number) => atMinute(iso, Math.round(hour * 60));
const block = (title: string, iso: string, from: number, to: number) =>
  timeBlock({ task_id: idOf(title), start_at: at(iso, from), end_at: at(iso, to) });
const blocks = [
  block("Build button, input and card components", today, 11, 13),
  block("Compress the hero images", workday(1), 9, 10.5),
  block("Draft chapter 4: lichens", workday(2), 9, 13),
  block("Draft chapter 4: lichens", workday(2), 14, 18),
  block("Load test the checkout", workday(3), 10, 14),
  block("Cookie notice", workday(4), 15, 16),
];

const event = (
  id: string,
  title: string,
  when: { start_at: number; end_at: number } | { start_date: string; end_date: string },
): CalendarEvent => ({
  calendar_id: "demo",
  id,
  title,
  start_at: null,
  end_at: null,
  start_date: null,
  end_date: null,
  location: null,
  link: null,
  color: "#8a8984",
  show_as: "busy",
  private: false,
  ...when,
});
const meeting = (id: string, title: string, iso: string, from: number, to: number) =>
  event(id, title, { start_at: at(iso, from), end_at: at(iso, to) });
const allDay = (id: string, title: string, from: number, last: number) =>
  event(id, title, { start_date: day(from), end_date: day(last + 1) });
const events = [
  meeting("m1", "Standup", today, 9.5, 10),
  meeting("m2", "Call with the printer", today, 14, 15),
  meeting("m3", "Standup", workday(1), 9.5, 10),
  meeting("m4", "Design review", workday(1), 14, 15.5),
  meeting("m5", "Planning", workday(3), 14, 16),
  allDay("a1", "Office closed", 9, 10),
  allDay("a2", "Print fair", 26, 28),
  allDay("a3", "Code freeze", 30, 33),
];

const status: CalendarStatus = {
  configured: true,
  runner: "this_device",
  can_set_runner: false,
  client_id: "",
  connected: true,
  syncing: false,
  last_sync_at: now,
  last_error: null,
  last_report: null,
  sources: [],
  outlook_available: false,
  outlook: null,
  caldav: null,
};
const same = async () => status;
export const demoCalendar: CalendarApi = {
  status: same,
  connect: same,
  disconnect: same,
  setShown: same,
  syncNow: same,
  events: async ({ from, to, from_date, to_date }) =>
    events.filter((e) =>
      e.start_at != null && e.end_at != null
        ? e.start_at < to && e.end_at > from
        : (e.start_date ?? "") < to_date && (e.end_date ?? "") > from_date,
    ),
  onSynced: async () => () => {},
};

export function ideasSnapshot(): Snapshot {
  return {
    ...demoSnapshot(),
    tasks,
    epics,
    tags: [...baseTags, ...extraTags],
    time_blocks: blocks,
  };
}
