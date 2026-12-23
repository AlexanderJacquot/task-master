import { describe, expect, it } from "vitest";
import type { CalendarEvent } from "../../lib/types";
import { FILTER_NONE } from "../../lib/views";
import { task } from "../../test/fixtures";
import { eventMarks, labelsThatFit, milestonesOf } from "./landmarks";
import { barOf, taskItem } from "./timeline";

const none = new Set<string>();
const all = { projects: [], epicId: null, closed: none, cancelled: none };
const mark = (id: string, due_date: string | null, over = {}) =>
  task({ id, title: id, due_date, milestone: true, ...over });

describe("milestones", () => {
  it("are on their due date, in order; not undated, cancelled or ordinary tasks", () => {
    const tasks = [
      mark("ship", "2026-11-09"),
      mark("beta", "2026-11-05", { epic_id: "e" }),
      mark("undated", null),
      mark("dropped", "2026-11-06"),
      task({ id: "ordinary", due_date: "2026-11-07" }),
    ];
    const marks = milestonesOf(tasks, {
      ...all,
      // Cancelled tasks are closed too.
      closed: new Set(["beta", "dropped"]),
      cancelled: new Set(["dropped"]),
    });
    expect(marks.map((m) => [m.start, m.task])).toEqual([
      ["2026-11-05", { id: "beta", epicId: "e", done: true }],
      ["2026-11-09", { id: "ship", epicId: null, done: false }],
    ]);
  });
  it("follow the projects picked, and leave out the epic whose timeline it is", () => {
    const tasks = [
      mark("a", "2026-11-05", { project_id: "p", epic_id: "e" }),
      mark("b", "2026-11-06", { project_id: "p" }),
      mark("c", "2026-11-07", { project_id: "q" }),
      mark("d", "2026-11-08"),
    ];
    const ids = (over: Partial<typeof all> | { epicId: string }) =>
      milestonesOf(tasks, { ...all, ...over }).map((m) => m.task?.id);
    expect(ids({})).toEqual(["a", "b", "c", "d"]);
    expect(milestonesOf(tasks, { ...all, projects: ["p"] }).map((m) => m.title)).toEqual([
      "a",
      "b",
    ]);
    expect(milestonesOf(tasks, { ...all, projects: [FILTER_NONE] }).map((m) => m.title)).toEqual([
      "d",
    ]);
    expect(ids({ epicId: "e" })).toEqual(["b", "c", "d"]);
  });
  it("last a day, whatever the estimate or an old start", () => {
    const t = mark("m", "2026-11-25", { estimate_min: 2400 });
    expect(barOf(t, { m: "2026-11-02" })).toEqual({ start: "2026-11-25", end: "2026-11-25" });
    expect(taskItem(t, null, false)).toMatchObject({ milestone: true, length: 1 });
  });
});

describe("events", () => {
  it("are the all-day ones, to their last day", () => {
    const event = (over: Partial<CalendarEvent>) =>
      ({ calendar_id: "c", id: "x", title: "x", ...over }) as CalendarEvent;
    const marks = eventMarks([
      event({ id: "trip", start_date: "2026-11-05", end_date: "2026-11-08" }),
      event({ id: "call", start_at: 1, end_at: 2 }),
    ]);
    expect(marks.map((m) => [m.key, m.start, m.end, m.task])).toEqual([
      ["event:c:trip", "2026-11-05", "2026-11-07", null],
    ]);
  });
});

describe("names on the line", () => {
  const label = (key: string, left: number, width: number, first: boolean) => ({
    key,
    left,
    mark: 12,
    width,
    first,
  });
  it("give way to other marks, events before milestones", () => {
    expect(
      labelsThatFit([
        label("a", 0, 80, false),
        label("b", 50, 40, true),
        label("c", 200, 40, false),
      ]),
    ).toEqual(new Set(["b", "c"]));
    // A milestone's name may run over an event's box, not over another milestone.
    expect(labelsThatFit([label("m", 0, 80, true), label("event", 50, 200, false)])).toEqual(
      new Set(["m"]),
    );
    expect(labelsThatFit([label("m", 0, 80, true), label("n", 50, 40, true)])).toEqual(
      new Set(["n"]),
    );
  });
});
