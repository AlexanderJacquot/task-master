import { describe, expect, it } from "vitest";
import { project, STATUS, statuses, task } from "../test/fixtures";
import {
  adjacentStatus,
  type BoardLookups,
  buildBoard,
  type Lane,
  laneFields,
  ranksForDrop,
  type Swimlane,
} from "./board";
import type { Epic, SortBy, Status, Task, ViewFilter, ViewScope } from "./types";
import { EMPTY_FILTER, type ViewContext } from "./views";

const TODAY = "2026-11-04";

function ctx(projects = {}, list: Status[] = statuses): ViewContext {
  return { today: TODAY, statuses: Object.fromEntries(list.map((s) => [s.id, s])), projects };
}

interface Opts {
  swimlane: Swimlane;
  showSubtasks: boolean;
  showCancelled: boolean;
  showClosedLanes?: boolean;
  sort?: SortBy;
}
const plain: Opts = { swimlane: "none", showSubtasks: false, showCancelled: false };

function build(
  tasks: Task[],
  scope: ViewScope,
  c: ViewContext,
  list: Status[],
  lookups: BoardLookups,
  o: Opts,
  filter: ViewFilter = EMPTY_FILTER,
) {
  return buildBoard(
    tasks,
    {
      scope,
      filter,
      swimlane: o.swimlane,
      show_subtasks: o.showSubtasks,
      show_cancelled: o.showCancelled,
      show_agent_tasks: false,
      show_closed_lanes: o.showClosedLanes ?? false,
      sort: o.sort ?? "manual",
    },
    c,
    list,
    lookups,
  );
}
const none = { projects: {}, epics: {} };
const titles = (cards: Array<{ task: { title: string } }> | undefined) =>
  (cards ?? []).map((c) => c.task.title);

describe("buildBoard", () => {
  it("has a column per status in workflow order, cancelled only on request", () => {
    const board = build([], { kind: "all" }, ctx(), statuses, none, plain);
    expect(board.columns.map((c) => c.status.name)).toEqual([
      "Backlog",
      "To do",
      "In progress",
      "Waiting",
      "Done",
    ]);
    const all = build([], { kind: "all" }, ctx(), statuses, none, {
      ...plain,
      showCancelled: true,
    });
    expect(all.columns.at(-1)?.status.name).toBe("Cancelled");
    expect(board.lanes).toHaveLength(1);
  });

  it("orders cards by manual rank, not by priority or due date", () => {
    const tasks = [
      task({ title: "B", rank: "a2", priority: "urgent" }),
      task({ title: "A", rank: "a1", due_date: "2020-01-01" }),
      task({ title: "C", rank: "a3" }),
    ];
    const board = build(tasks, { kind: "all" }, ctx(), statuses, none, plain);
    expect(titles(board.lanes[0]?.cells[STATUS.todo])).toEqual(["A", "B", "C"]);
  });

  it("orders cards by the view's sort when it is not manual", () => {
    const tasks = [
      task({ title: "beta", rank: "a1", created_at: 2, due_date: "2026-11-10" }),
      task({ title: "Alpha", rank: "a2", created_at: 3 }),
      task({ title: "item 10", rank: "a3", created_at: 1, due_date: "2026-11-20" }),
      task({ title: "item 9", rank: "a4", created_at: 4 }),
    ];
    const cards = (sort: SortBy) =>
      titles(
        build(tasks, { kind: "all" }, ctx(), statuses, none, { ...plain, sort }).lanes[0]?.cells[
          STATUS.todo
        ],
      );
    expect(cards("manual")).toEqual(["beta", "Alpha", "item 10", "item 9"]);
    expect(cards("default")).toEqual(["beta", "Alpha", "item 10", "item 9"]);
    expect(cards("title")).toEqual(["Alpha", "beta", "item 9", "item 10"]);
    expect(cards("created_asc")).toEqual(["item 10", "beta", "Alpha", "item 9"]);
    expect(cards("due_desc")).toEqual(["item 10", "beta", "Alpha", "item 9"]);
  });

  it("applies the view filter and hides subtasks of shown parents unless toggled", () => {
    const parent = task({ title: "Parent" });
    const child = task({ title: "Child", parent_id: parent.id, status_id: STATUS.done });
    const p = project();
    const elsewhere = task({ title: "In a project", project_id: p.id });
    const tasks = [parent, child, elsewhere];
    const inbox = build(tasks, { kind: "inbox" }, ctx({ [p.id]: p }), statuses, none, plain);
    expect(titles(inbox.lanes[0]?.cells[STATUS.todo])).toEqual(["Parent"]);
    // Done subtask: not in the inbox (closed), but still counted in progress.
    expect(inbox.lanes[0]?.cells[STATUS.todo]?.[0]).toMatchObject({ childCount: 1, childDone: 1 });

    const all = build(tasks, { kind: "all" }, ctx({ [p.id]: p }), statuses, none, {
      ...plain,
      showSubtasks: true,
    });
    expect(titles(all.lanes[0]?.cells[STATUS.done])).toEqual(["Child"]);
  });

  it("keeps tasks closed today in the Inbox board, but not older ones", () => {
    const today = new Date(2026, 10, 4, 15).getTime();
    const lastWeek = new Date(2026, 9, 28, 15).getTime();
    const tasks = [
      task({ title: "Open" }),
      task({ title: "Done today", status_id: STATUS.done, completed_at: today }),
      task({ title: "Done before", status_id: STATUS.done, completed_at: lastWeek }),
    ];
    const board = build(tasks, { kind: "inbox" }, ctx(), statuses, none, plain);
    expect(titles(board.lanes[0]?.cells[STATUS.todo])).toEqual(["Open"]);
    expect(titles(board.lanes[0]?.cells[STATUS.done])).toEqual(["Done today"]);
  });

  it("splits columns into swimlanes that carry the change a drop makes", () => {
    const work = project({ name: "Work", rank: "a1" });
    const home = project({ name: "Home", rank: "a2" });
    const tasks = [
      task({ title: "Loose" }),
      task({ title: "Fix roof", project_id: home.id }),
      task({ title: "Report", project_id: work.id, priority: "high" }),
    ];
    const lookups = { projects: { [work.id]: work, [home.id]: home }, epics: {} };
    const byProject = build(tasks, { kind: "all" }, ctx(lookups.projects), statuses, lookups, {
      ...plain,
      swimlane: "project",
    });
    expect(byProject.lanes.map((l) => l.label)).toEqual(["Work", "Home", "No project"]);
    expect(byProject.lanes[2]?.changes).toEqual([{ project_id: null }]);

    const byPriority = build(tasks, { kind: "all" }, ctx(), statuses, none, {
      ...plain,
      swimlane: "priority",
    });
    expect(byPriority.lanes.map((l) => l.key)).toEqual(["priority:high", "priority:normal"]);
    expect(byPriority.lanes[0]?.changes).toEqual([{ priority: "high" }]);
  });

  it("splits by assignee: you first, then people by name, former members, unassigned last", () => {
    const member = (id: string, name: string, color: string | null = null) => ({
      id,
      name,
      color,
      picture: null,
      role: "member" as const,
      created_at: 1,
      updated_at: 1,
      deleted_at: null,
    });
    const members = {
      m1: member("m1", "Zoé"),
      m2: member("m2", "Alex", "#336699"),
      m3: member("m3", "Bea"),
    };
    const tasks = [
      task({ title: "Nobody's" }),
      task({ title: "Bea's", assignee_id: "m3" }),
      task({ title: "Alex's", assignee_id: "m2" }),
      task({ title: "Gone's", assignee_id: "m9" }),
      task({ title: "Mine", assignee_id: "m1" }),
    ];
    const board = build(
      tasks,
      { kind: "all" },
      ctx(),
      statuses,
      { projects: {}, epics: {}, members, me: "m1" },
      { ...plain, swimlane: "assignee" },
    );
    expect(board.lanes.map((l) => l.label)).toEqual([
      "Zoé",
      "Alex",
      "Bea",
      "Former member",
      "Unassigned",
    ]);
    expect(board.lanes.map((l) => l.key)).toEqual([
      "assignee:m1",
      "assignee:m2",
      "assignee:m3",
      "assignee:m9",
      "assignee:none",
    ]);
    expect(board.lanes[1]?.changes).toEqual([{ assignee_id: "m2" }]);
    expect(board.lanes[1]?.color).toBe("#336699");
    expect(board.lanes[4]?.changes).toEqual([{ assignee_id: null }]);
    expect(board.lanes[4]?.color).toBeNull();
  });

  it("groups by epic with the epic-less lane last", () => {
    const epic: Epic = {
      id: "e1",
      project_id: null,
      name: "Launch",
      description: null,
      target_date: null,
      state: "active",
      color: null,
      icon: null,
      rank: "a0",
      created_at: 1,
      updated_at: 1,
      deleted_at: null,
    };
    const tasks = [task({ title: "Plain" }), task({ title: "Ship", epic_id: epic.id })];
    const board = build(
      tasks,
      { kind: "all" },
      ctx(),
      statuses,
      { projects: {}, epics: { e1: epic } },
      {
        ...plain,
        swimlane: "epic",
      },
    );
    expect(board.lanes.map((l) => l.label)).toEqual(["Launch", "No epic"]);
  });

  it("hides lanes with no open card unless asked, and leaves them out of the counts", () => {
    const epic = (id: string, name: string, rank: string): Epic => ({
      id,
      project_id: null,
      name,
      description: null,
      target_date: null,
      state: "active",
      color: null,
      icon: null,
      rank,
      created_at: 1,
      updated_at: 1,
      deleted_at: null,
    });
    const lookups = {
      projects: {},
      epics: { e1: epic("e1", "Shipped", "a0"), e2: epic("e2", "Next", "a1") },
    };
    const tasks = [
      task({ title: "Released", epic_id: "e1", status_id: STATUS.done }),
      task({ title: "Dropped", epic_id: "e1", status_id: STATUS.cancelled }),
      task({ title: "Build", epic_id: "e2" }),
      task({ title: "Spec", epic_id: "e2", status_id: STATUS.done }),
      task({ title: "Old chore", status_id: STATUS.done }),
    ];
    const byEpic = { ...plain, swimlane: "epic" as const, showCancelled: true };
    const board = build(tasks, { kind: "all" }, ctx(), statuses, lookups, byEpic);
    expect(board.lanes.map((l) => l.label)).toEqual(["Next"]);
    const done = board.columns.find((c) => c.status.id === STATUS.done);
    expect(done?.count).toBe(1);

    const all = build(tasks, { kind: "all" }, ctx(), statuses, lookups, {
      ...byEpic,
      showClosedLanes: true,
    });
    expect(all.lanes.map((l) => l.label)).toEqual(["Shipped", "Next", "No epic"]);
    expect(all.columns.find((c) => c.status.id === STATUS.done)?.count).toBe(3);

    // Only closed columns shown: nothing would be left, so every lane stays.
    const doneOnly = build(tasks, { kind: "all" }, ctx(), statuses, lookups, byEpic, {
      ...EMPTY_FILTER,
      status_ids: [STATUS.done],
    });
    expect(doneOnly.lanes.map((l) => l.label)).toEqual(["Shipped", "Next", "No epic"]);

    // Without swimlanes the single lane stays even when every card is closed.
    const flat = build([tasks[0] as Task], { kind: "all" }, ctx(), statuses, lookups, plain);
    expect(titles(flat.lanes[0]?.cells[STATUS.done])).toEqual(["Released"]);
  });

  it("applies the filter and limits columns to filtered statuses", () => {
    const tasks = [
      task({ title: "Urgent", priority: "urgent", status_id: STATUS.inProgress }),
      task({ title: "Calm", priority: "low", status_id: STATUS.inProgress }),
      task({ title: "Elsewhere", priority: "urgent" }),
    ];
    const board = build(tasks, { kind: "all" }, ctx(), statuses, none, plain, {
      ...EMPTY_FILTER,
      status_ids: [STATUS.inProgress],
      priorities: ["urgent"],
    });
    expect(board.columns.map((c) => c.status.id)).toEqual([STATUS.inProgress]);
    expect(titles(board.lanes[0]?.cells[STATUS.inProgress])).toEqual(["Urgent"]);
  });

  it("flags a column over its WIP limit", () => {
    const limited = statuses.map((s) => (s.id === STATUS.inProgress ? { ...s, wip_limit: 1 } : s));
    const tasks = [
      task({ status_id: STATUS.inProgress }),
      task({ status_id: STATUS.inProgress }),
      task({ status_id: STATUS.todo }),
    ];
    const board = build(tasks, { kind: "all" }, ctx({}, limited), limited, none, plain);
    const col = (id: string) => board.columns.find((c) => c.status.id === id);
    expect(col(STATUS.inProgress)).toMatchObject({ count: 2, overLimit: true });
    expect(col(STATUS.todo)).toMatchObject({ count: 1, overLimit: false });
  });
});

describe("ranked", () => {
  it("is the drag order under the manual sort only", () => {
    const t = [task({ priority: "low" }), task({ priority: "urgent" })];
    const by = (sort: SortBy) =>
      build(t, { kind: "all" }, ctx(), statuses, none, { ...plain, sort }).ranked;
    expect(by("manual")).toBe(true);
    expect(by("default")).toBe(true);
    expect(by("priority")).toBe(false);
  });
});

describe("ranksForDrop", () => {
  it("returns one key between the new neighbours", () => {
    const ranks = { a: "a0", b: "a1", m: "a5" };
    const out = ranksForDrop(["a", "m", "b"], "m", ranks);
    expect(Object.keys(out)).toEqual(["m"]);
    expect(out.m && out.m > "a0" && out.m < "a1").toBe(true);
  });

  it("handles the ends and an empty cell", () => {
    expect(ranksForDrop(["m"], "m", { m: "zz" })).toEqual({ m: "a0" });
    const top = ranksForDrop(["m", "a"], "m", { a: "a0", m: "a9" }).m as string;
    expect(top < "a0").toBe(true);
    const end = ranksForDrop(["a", "m"], "m", { a: "a0", m: "Zz" }).m as string;
    expect(end > "a0").toBe(true);
  });

  it("renumbers the cell when the neighbours share a rank", () => {
    const ranks = { a: "a1", b: "a1", c: "a2", m: "a0" };
    const order = ["a", "m", "b", "c"];
    const out = ranksForDrop(order, "m", ranks);
    const merged: Record<string, string> = { ...ranks, ...out };
    const sorted = [...order].sort((x, y) =>
      (merged[x] as string) < (merged[y] as string) ? -1 : 1,
    );
    expect(sorted).toEqual(order);
  });

  it("gives several cards dropped together keys in order between the neighbours", () => {
    const ranks = { a: "a0", b: "a1", x: "a5", y: "a6" };
    const out = ranksForDrop(["a", "x", "y", "b"], ["x", "y"], ranks);
    expect(Object.keys(out).sort()).toEqual(["x", "y"]);
    expect("a0" < (out.x as string) && (out.x as string) < (out.y as string)).toBe(true);
    expect((out.y as string) < "a1").toBe(true);
  });

  it("renumbers around several cards when the neighbours share a rank", () => {
    const ranks = { a: "a1", b: "a1", x: "a0", y: "a9" };
    const order = ["a", "x", "y", "b"];
    const out = ranksForDrop(order, ["x", "y"], ranks);
    const merged: Record<string, string> = { ...ranks, ...out };
    const sorted = [...order].sort((p, q) =>
      (merged[p] as string) < (merged[q] as string) ? -1 : 1,
    );
    expect(sorted).toEqual(order);
  });

  it("keeps the ranks above a tie, so cards a filter hides keep their place", () => {
    // `h` is hidden by a filter: the cards shown are renumbered only between a1 and a2.
    const ranks = { a: "a0", b: "a1", c: "a1", d: "a2", m: "a9", h: "a05" };
    const order = ["a", "b", "m", "c", "d"];
    const out = ranksForDrop(order, "m", ranks);
    expect(Object.keys(out).sort()).toEqual(["c", "m"]);
    for (const key of Object.values(out)) expect(key > "a1" && key < "a2").toBe(true);
    expect((out.m as string) < (out.c as string)).toBe(true);
  });

  it("refuses cards that are not next to each other", () => {
    const ranks = { a: "a0", x: "a1", y: "a2" };
    expect(() => ranksForDrop(["x", "a", "y"], ["x", "y"], ranks)).toThrow();
  });
});

describe("adjacentStatus", () => {
  it("steps through the shown columns and stops at the edges", () => {
    const board = build([], { kind: "all" }, ctx(), statuses, none, plain);
    expect(adjacentStatus(board.columns, STATUS.todo, 1)).toBe(STATUS.inProgress);
    expect(adjacentStatus(board.columns, STATUS.backlog, -1)).toBeNull();
    expect(adjacentStatus(board.columns, STATUS.done, 1)).toBeNull();
  });
});

describe("laneFields", () => {
  const lane = (changes: Lane["changes"]): Lane => ({
    key: "k",
    label: "L",
    color: null,
    changes,
    cells: {},
  });

  it("gives a new task the lane's epic, project or priority", () => {
    expect(laneFields(lane([{ epic_id: "e1" }]))).toEqual({ epic_id: "e1" });
    expect(laneFields(lane([{ epic_id: null }]))).toEqual({ epic_id: null });
    expect(laneFields(lane([{ project_id: "p1" }]))).toEqual({ project_id: "p1" });
    expect(laneFields(lane([{ priority: "high" }]))).toEqual({ priority: "high" });
    expect(laneFields(lane([{ assignee_id: "m1" }]))).toEqual({ assignee_id: "m1" });
    expect(laneFields(lane([{ assignee_id: null }]))).toEqual({ assignee_id: null });
  });

  it("gives nothing for the single lane of a board without swimlanes", () => {
    expect(laneFields(lane([]))).toEqual({});
  });
});
