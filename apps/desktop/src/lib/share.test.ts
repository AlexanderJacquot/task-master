import { describe, expect, it } from "vitest";
import { makeElement } from "../features/boards/engine/make";
import { board, note, project, task } from "../test/fixtures";
import {
  boardsAlong,
  cardsLeft,
  losesOwner,
  movedWith,
  projectsOf,
  type ShareState,
} from "./share";

const byId = <T extends { id: string }>(list: T[]) =>
  Object.fromEntries(list.map((x) => [x.id, x])) as Record<string, T>;

const card = (kind: "task" | "note", ref_id: string) =>
  makeElement("b", kind, { x: 0, y: 0, w: 1, h: 1 }, "a0", { ref_id });

const area = project({ id: "area" });
const site = project({ id: "site", parent_id: "area" });
const house = project({ id: "house" });
const ours = project({ id: "ours" });
const tasks = [
  task({ id: "copy", project_id: "site" }),
  task({ id: "sub", parent_id: "copy" }),
  task({ id: "subsub", parent_id: "sub" }),
  task({ id: "launch", epic_id: "epic" }),
  task({ id: "paint", project_id: "house" }),
  task({ id: "inbox" }),
  task({ id: "team", project_id: "ours" }),
];
const notes = [note({ id: "brief", task_id: "subsub" }), note({ id: "diary" })];
const boards = [
  board({ id: "b-site", project_id: "site" }),
  board({ id: "b-sub", task_id: "sub" }),
  board({ id: "b-house", project_id: "house" }),
  board({ id: "b-free" }),
  board({ id: "b-ours", project_id: "ours" }),
];
const s: ShareState = {
  projects: byId([area, site, house, ours]),
  epics: { epic: { id: "epic", project_id: "site" } },
  tasks: byId(tasks),
  notes: byId(notes),
  boards: byId(boards),
  teamIds: { ours: true, team: true },
};

describe("what sharing takes along", () => {
  it("moves an area with its projects, epics, tasks at any depth and their notes", () => {
    const moved = movedWith(s, ["area"]);
    expect([...moved].sort()).toEqual(
      ["area", "brief", "copy", "epic", "launch", "site", "sub", "subsub"].sort(),
    );
    expect(boardsAlong(s, moved).map((b) => b.id)).toEqual(["b-site", "b-sub"]);
  });

  it("lists the cards of what stays behind, once each", () => {
    const on = [
      card("task", "copy"),
      card("task", "paint"),
      card("task", "paint"),
      card("task", "team"),
      card("task", "deleted"),
      card("note", "diary"),
      card("note", "brief"),
    ];
    const left = (roots: string[]) => cardsLeft(s, on, movedWith(s, roots)).map((r) => r.id);
    expect(left([])).toEqual(["copy", "paint", "diary", "brief"]);
    expect(left(["area"])).toEqual(["paint", "diary"]);
    expect(left(["area", "house"])).toEqual(["diary"]);
  });

  it("offers the projects of a board's cards and of its owner, by their area", () => {
    const on = [card("task", "paint"), card("task", "inbox"), card("note", "brief")];
    expect(projectsOf(s, boards[1] as (typeof boards)[0], on)).toEqual(["area", "house"]);
    expect(projectsOf(s, boards[3] as (typeof boards)[0], [card("task", "team")])).toEqual([]);
  });

  it("says when a board leaves its owner", () => {
    const [owned, , , free, team] = boards as Array<(typeof boards)[0]>;
    if (!owned || !free || !team) throw new Error("no boards");
    expect(losesOwner(s, owned, movedWith(s, []))).toBe(true);
    expect(losesOwner(s, owned, movedWith(s, ["area"]))).toBe(false);
    expect(losesOwner(s, free, new Set())).toBe(false);
    expect(losesOwner(s, team, new Set())).toBe(false);
  });
});
