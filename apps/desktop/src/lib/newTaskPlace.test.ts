// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { board, meeting, note, project, task } from "../test/fixtures";
import { saveDefaultProject, withDefaultProject } from "./capturePrefs";
import { defaultsForPath, defaultsForView, outsideTeam, type PlaceState } from "./newTaskPlace";
import type { Epic, View } from "./types";
import { EMPTY_FILTER } from "./views";

const TODAY = "2026-11-05";
const uuid = (n: number) => `0192f0c4-0000-7000-8000-${String(n).padStart(12, "0")}`;
const byId = <T extends { id: string }>(...rows: T[]) =>
  Object.fromEntries(rows.map((r) => [r.id, r]));

const home = project({ id: uuid(1), name: "Home" });
const work = project({ id: uuid(2), name: "Work" });
const old = project({ id: uuid(3), name: "Old", archived_at: 5 });
const epic = (id: string, project_id: string | null) =>
  ({ id, project_id, name: id, state: "active", deleted_at: null }) as Epic;
const spring = epic(uuid(11), home.id);
const loose = epic(uuid(12), null);
const filed = task({ id: "filed", project_id: home.id, epic_id: spring.id });
const unfiled = task({ id: "unfiled" });

function state(over: Partial<PlaceState> = {}): PlaceState {
  return {
    projects: byId(home, work, old),
    epics: byId(spring, loose),
    tasks: byId(filed, unfiled),
    notes: {},
    boards: {},
    meetings: {},
    views: {},
    ...over,
  };
}
const at = (path: string, over: Partial<PlaceState> = {}) =>
  defaultsForPath(path, TODAY, state(over));

describe("where a new task goes", () => {
  it("takes the page's project, epic, tag or today", () => {
    expect(at(`/project/${home.id}`)).toEqual({ project_id: home.id });
    expect(at(`/epic/${spring.id}`)).toEqual({ epic_id: spring.id, project_id: home.id });
    expect(at(`/epic/${loose.id}`)).toEqual({ epic_id: loose.id });
    expect(at("/tag/t1")).toEqual({ tag_ids: ["t1"] });
    expect(at("/today")).toEqual({ today_on: TODAY });
    expect(at("/inbox")).toEqual({});
  });

  it("takes the project of the task on screen", () => {
    expect(at("/task/filed")).toEqual({ project_id: home.id });
    expect(at("/task/unfiled")).toEqual({});
  });

  it("takes what a board or a meeting is linked to, itself or through its task", () => {
    const none = { project_id: null, epic_id: null, task_id: null };
    const cases: Array<[Partial<Record<keyof typeof none, string>>, object]> = [
      [{ project_id: work.id }, { project_id: work.id }],
      [{ epic_id: spring.id }, { epic_id: spring.id, project_id: home.id }],
      [{ task_id: "filed" }, { epic_id: spring.id, project_id: home.id }],
      [{ project_id: old.id }, {}],
      [{}, {}],
    ];
    for (const [links, expected] of cases) {
      const b = board({ ...none, ...links });
      const m = meeting({ ...none, ...links });
      expect(at(`/board/${b.id}`, { boards: byId(b) })).toEqual(expected);
      expect(at(`/meeting/${m.id}`, { meetings: byId(m) })).toEqual(expected);
    }
  });

  it("takes a note's task's project, else the first project or epic it links", () => {
    const place = (over: Parameters<typeof note>[0]) => {
      const n = note(over);
      return at(`/note/${n.id}`, { notes: byId(n) });
    };
    const toWork = `[Work](project:${work.id})`;
    expect(place({ task_id: "filed", body: toWork })).toEqual({ project_id: home.id });
    expect(place({ task_id: "unfiled", body: toWork })).toEqual({ project_id: work.id });
    expect(place({ task_id: null, body: `[Old](project:${old.id}) ${toWork}` })).toEqual({
      project_id: work.id,
    });
    expect(place({ task_id: null, body: `[Spring](epic:${spring.id})` })).toEqual({
      epic_id: spring.id,
      project_id: home.id,
    });
    expect(place({ task_id: null, body: "Nothing" })).toEqual({});
  });

  it("takes a view's scope, or the one project it is filtered to", () => {
    const s = state();
    const filter = { ...EMPTY_FILTER, project_ids: [work.id] };
    expect(defaultsForView({ scope: { kind: "all" }, filter }, TODAY, s)).toEqual({
      project_id: work.id,
    });
    const both = { ...EMPTY_FILTER, project_ids: [work.id, home.id] };
    expect(defaultsForView({ scope: { kind: "all" }, filter: both }, TODAY, s)).toEqual({});
    const view = {
      id: "v1",
      spec: { scope: { kind: "project", id: home.id }, filter: EMPTY_FILTER },
    } as View;
    expect(at("/view/v1", { views: byId(view) })).toEqual({ project_id: home.id });
  });

  describe("with a default project set", () => {
    afterEach(() => localStorage.clear());

    it("leaves it to the pages that name no project", () => {
      saveDefaultProject(work.id);
      const { projects } = state();
      const b = board({ project_id: null, epic_id: null, task_id: null });
      expect(withDefaultProject(at(`/board/${b.id}`, { boards: byId(b) }), projects)).toEqual({
        project_id: work.id,
      });
      expect(withDefaultProject(at("/task/filed"), projects)).toEqual({ project_id: home.id });
    });
  });
});

describe("for a viewer of the team (ADR 048)", () => {
  it("leaves out what is the team's and keeps the rest", () => {
    const team = { [work.id]: true, [loose.id]: true, t1: true } as const;
    expect(outsideTeam({ project_id: work.id, epic_id: loose.id }, team)).toEqual({});
    expect(outsideTeam({ project_id: home.id, epic_id: spring.id }, team)).toEqual({
      project_id: home.id,
      epic_id: spring.id,
    });
    expect(outsideTeam({ today_on: TODAY, tag_ids: ["t1", "t2"] }, team)).toEqual({
      today_on: TODAY,
      tag_ids: ["t2"],
    });
    // "No project", chosen on purpose, stays one.
    expect(outsideTeam({ project_id: null }, team)).toEqual({ project_id: null });
  });
});
