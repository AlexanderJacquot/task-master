import { describe, expect, it } from "vitest";
import { atMinute } from "../lib/calendar";
import { DEFAULT_HOURS } from "../lib/planner";
import type { CalendarEvent, Epic, Task } from "../lib/types";
import type { ViewContext } from "../lib/views";
import { STATUS, statuses, task, timeBlock } from "../test/fixtures";
import { IDEAS, parseIdeas } from "./flags";
import { eventMarks, labelSide, labelsThatFit, milestoneMarks } from "./landmarks";
import {
  addPlain,
  addTicket,
  allMilestones,
  placeOf,
  removeMilestone,
  removeTicket,
  setMilestones,
  updatePlain,
} from "./milestones";
import { countdown, covered, dayLoad, fitTasks, loadState, needTime, upcoming } from "./overview";
import { phaseSections, phasesOf } from "./phases";

const stamp = { created_at: 1, updated_at: 1, deleted_at: null };
const byId = <T extends { id: string }>(list: T[]) =>
  Object.fromEntries(list.map((x) => [x.id, x])) as Record<string, T>;
// A Wednesday; the 7th and 8th are the weekend.
const today = "2026-11-04";
const ctx: ViewContext = { today, statuses: byId(statuses), projects: {} };
const at = (iso: string, hour: number) => atMinute(iso, hour * 60);
const epic = (id: string, over: Partial<Epic> = {}): Epic => ({
  id,
  project_id: "p",
  name: id,
  color: null,
  icon: null,
  description: null,
  target_date: null,
  state: "active",
  rank: id,
  ...stamp,
  ...over,
});

describe("ideas switches", () => {
  it("reads a list of names, all or none", () => {
    expect(parseIdeas("phases,roadmap")).toEqual(["roadmap", "phases"]);
    expect(parseIdeas("")).toEqual([...IDEAS]);
    expect(parseIdeas("none")).toEqual([]);
  });
});

describe("overview", () => {
  const input = (tasks: Task[], over: Partial<Parameters<typeof dayLoad>[1]> = {}) => ({
    waiting: needTime(tasks, over.blocks ?? [], ctx),
    blocks: [],
    events: [],
    hours: DEFAULT_HOURS,
    ctx,
    ...over,
  });

  it("counts overlapping time once", () => {
    const spans = [
      { id: "1", start_at: at(today, 9), end_at: at(today, 11) },
      { id: "2", start_at: at(today, 10), end_at: at(today, 12) },
    ];
    expect(covered(spans, at(today, 0), at(today, 24))).toBe(180);
    expect(covered(spans, at(today, 10), at(today, 11))).toBe(60);
  });
  it("counts a task on the calendar as its block, not its estimate too", () => {
    const placed = task({ today_on: today, estimate_min: 240 });
    const waiting = task({ today_on: today, estimate_min: 30 });
    const load = dayLoad(
      today,
      input([placed, waiting, task({ today_on: today })], {
        blocks: [timeBlock({ task_id: placed.id, start_at: at(today, 9), end_at: at(today, 10) })],
      }),
    );
    expect(load).toMatchObject({ booked: 60, unplaced: 30, unknown: 1, capacity: 480 });
  });
  it("counts a task scheduled on another day only there", () => {
    const friday = task({ due_date: "2026-11-06", estimate_min: 240 });
    const late = task({ due_date: "2026-11-01", estimate_min: 60 });
    const blocks = [
      timeBlock({
        task_id: friday.id,
        start_at: at("2026-11-05", 9),
        end_at: at("2026-11-05", 13),
      }),
      timeBlock({ task_id: late.id, start_at: at("2026-11-05", 14), end_at: at("2026-11-05", 15) }),
    ];
    const week = input([friday, late], { blocks });
    expect(dayLoad(today, week)).toMatchObject({ booked: 0, unplaced: 0 });
    expect(dayLoad("2026-11-05", week)).toMatchObject({ booked: 300, unplaced: 0 });
    expect(dayLoad("2026-11-06", week)).toMatchObject({ booked: 0, unplaced: 0 });
  });
  it("still asks for time after a block that is past, and counts subtasks, not their parent", () => {
    const again = task({ due_date: today, estimate_min: 60 });
    const parent = task({ due_date: today, estimate_min: 120 });
    const child = task({ due_date: today, estimate_min: 30, parent_id: parent.id });
    const blocks = [
      timeBlock({ task_id: again.id, start_at: at("2026-11-03", 9), end_at: at("2026-11-03", 10) }),
    ];
    expect(needTime([again, parent, child], blocks, ctx)).toEqual([again, child]);
  });
  it("puts late tasks on today, and leaves done and agents' tasks out", () => {
    const load = dayLoad(
      today,
      input([
        task({ due_date: "2026-11-01", estimate_min: 20 }),
        task({ today_on: today, estimate_min: 40, status_id: STATUS.done }),
        task({ today_on: today, estimate_min: 40, owner: "agent" }),
      ]),
    );
    expect(load.unplaced).toBe(20);
  });
  it("keeps the weekend as days off, and flags a day over its hours", () => {
    expect(loadState(dayLoad("2026-11-07", input([])))).toBe("off");
    const full = input([task({ due_date: "2026-11-05", estimate_min: 500 })]);
    expect(loadState(dayLoad("2026-11-05", full))).toBe("over");
    expect(loadState(dayLoad(today, full))).toBe("light");
  });
  it("offers real gaps, each once, and names what does not fit", () => {
    const [a, b, c] = [120, 60, 300].map((estimate_min) => task({ estimate_min })) as [
      Task,
      Task,
      Task,
    ];
    const { fits, left, free } = fitTasks([a, b, c], {
      days: [today],
      hours: DEFAULT_HOURS,
      now: at(today, 10),
      blocks: [],
      events: [{ id: "e", start_at: at(today, 11), end_at: at(today, 13) }],
    });
    expect(fits.map((f) => [f.task.id, f.start])).toEqual([
      [a.id, at(today, 13)],
      [b.id, at(today, 10)],
    ]);
    expect(left).toEqual([c]);
    expect(free).toBe(300);
  });
  it("lists what comes next without what Today shows", () => {
    const list = upcoming(
      [
        task({ title: "due today", due_date: today }),
        task({ title: "planned today", due_date: "2026-11-05", today_on: today }),
        task({ title: "soon", due_date: "2026-11-06" }),
        task({ title: "far", due_date: "2026-11-20" }),
        task({ title: "mile", due_date: "2026-11-20", tag_ids: ["m"] }),
      ],
      [epic("Epic", { target_date: "2026-11-06" }), epic("Old", { target_date: "2026-11-01" })],
      ctx,
      (t) => t.tag_ids.includes("m"),
    );
    expect(list.map((x) => x.title)).toEqual(["Epic", "soon", "mile"]);
    expect([1, 5, 21].map(countdown)).toEqual(["Tomorrow", "in 5 days", "in 3 weeks"]);
  });
});

describe("milestones", () => {
  it("adds, marks once, edits and removes", () => {
    setMilestones([]);
    addTicket("t");
    addTicket("t");
    addPlain({ title: "Beta", date: "2026-11-05", project_id: null, epic_id: null });
    const [ticket, plain] = allMilestones();
    expect(allMilestones()).toHaveLength(2);
    updatePlain(plain?.id ?? "", { date: "2026-11-06" });
    // A ticket has nothing of its own to edit.
    updatePlain(ticket?.id ?? "", { title: "x" });
    expect(allMilestones()).toEqual([ticket, { ...plain, date: "2026-11-06" }]);
    removeTicket("t");
    removeMilestone(plain?.id ?? "");
    expect(allMilestones()).toEqual([]);
  });
  it("gives an epic's milestone the epic's project", () => {
    const epics = { e: { project_id: "p" } };
    expect(placeOf("epic:e", epics)).toEqual({ project_id: "p", epic_id: "e" });
    expect(placeOf("project:q", epics)).toEqual({ project_id: "q", epic_id: null });
    expect(placeOf("", epics)).toEqual({ project_id: null, epic_id: null });
  });
});

describe("landmarks", () => {
  it("shows a ticket on its due date and a plain milestone on its own", () => {
    const ship = task({ id: "ship", title: "Ship", due_date: "2026-11-09", epic_id: "e" });
    const tasks = byId([ship, task({ id: "undated" })]);
    const plain = { task_id: null, done: true, project_id: "p", epic_id: null } as const;
    const marks = milestoneMarks(
      [
        { id: "m1", task_id: "ship" },
        { id: "m2", task_id: "undated" },
        { id: "m3", task_id: "deleted" },
        { id: "m4", title: "Beta", date: "2026-11-05", ...plain },
      ],
      tasks,
      new Set(),
    );
    expect(marks.map((m) => [m.title, m.start, m.taskId, m.done])).toEqual([
      ["Beta", "2026-11-05", undefined, true],
      ["Ship", "2026-11-09", "ship", false],
    ]);
  });
  it("takes all-day events, never timed ones", () => {
    const event = (over: Partial<CalendarEvent>) =>
      ({ calendar_id: "c", id: "x", title: "x", ...over }) as CalendarEvent;
    const marks = eventMarks([
      event({ id: "trip", start_date: "2026-11-05", end_date: "2026-11-08" }),
      event({ id: "call", start_at: 1, end_at: 2 }),
    ]);
    expect(marks.map((m) => [m.key, m.start, m.end])).toEqual([
      ["event:c:trip", "2026-11-05", "2026-11-07"],
    ]);
  });
  it("drops labels that would cover another mark, milestones first", () => {
    const label = (key: string, left: number, width: number, first = false) => ({
      key,
      left,
      mark: 12,
      width,
      first,
    });
    expect(
      labelsThatFit([label("a", 0, 80), label("b", 50, 40, true), label("c", 200, 40)]),
    ).toEqual(new Set(["b", "c"]));
    // A milestone's label may run over an event's box, not over another milestone.
    expect(labelsThatFit([label("m", 0, 80, true), label("event", 50, 200)])).toEqual(
      new Set(["m"]),
    );
    expect(labelsThatFit([label("m", 0, 80, true), label("n", 50, 40, true)])).toEqual(
      new Set(["n"]),
    );
  });
  it("puts a label that does not fit beside its bar, away from its arrow", () => {
    expect(labelSide(40, 100, { out: true, in: false })).toBe("in");
    expect(labelSide(100, 40, { out: false, in: false })).toBe("right");
    expect(labelSide(100, 40, { out: true, in: false })).toBe("left");
    expect(labelSide(100, 40, { out: true, in: true })).toBe("right");
  });
});

describe("phases", () => {
  it("orders dated epics by start and counts what is done, cancelled left out", () => {
    const tasks = [
      task({ epic_id: "late", due_date: "2026-11-20" }),
      task({ epic_id: "early", due_date: "2026-11-05", status_id: STATUS.done }),
      task({ epic_id: "early", status_id: STATUS.cancelled }),
      task({ epic_id: "early" }),
    ];
    const phases = phasesOf(
      [
        epic("none"),
        epic("late", { target_date: "2026-11-25" }),
        epic("early", { target_date: "2026-11-10" }),
      ],
      tasks,
      statuses,
      {},
    );
    expect(phases.map((p) => [p.epic.id, p.done, p.total])).toEqual([
      ["early", 1, 2],
      ["late", 0, 1],
      ["none", 0, 0],
    ]);
    expect(phases[0]?.dates).toEqual({ start: "2026-11-05", end: "2026-11-10" });
  });
  it("puts open tasks under their status in workflow order", () => {
    const tasks = [STATUS.inProgress, STATUS.todo, STATUS.done].map((status_id) =>
      task({ status_id }),
    );
    expect(phaseSections(tasks, statuses).map((s) => s.status.name)).toEqual([
      "To do",
      "In progress",
    ]);
  });
});
