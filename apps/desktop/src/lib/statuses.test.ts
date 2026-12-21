import { describe, expect, it } from "vitest";
import {
  globalStatuses,
  projectHasCustomSteps,
  remapStatusForProject,
  statusesForProject,
  statusesForView,
} from "./statuses";
import type { Status } from "./types";

const makeStatus = (id: string, category: Status["category"], project_id?: string): Status => ({
  id,
  ...(project_id ? { project_id } : {}),
  name: id,
  category,
  color: null,
  rank: id,
  wip_limit: null,
  created_at: 0,
  updated_at: 0,
  deleted_at: null,
});

const all: Status[] = [
  makeStatus("g-todo", "todo"),
  makeStatus("g-doing", "in_progress"),
  makeStatus("g-done", "done"),
  makeStatus("a-todo", "todo", "proj-a"),
  makeStatus("a-qa", "in_progress", "proj-a"),
  makeStatus("a-done", "done", "proj-a"),
];

describe("project-based board steps helpers", () => {
  it("separates global statuses from project-custom ones", () => {
    expect(globalStatuses(all).map((s) => s.id)).toEqual(["g-todo", "g-doing", "g-done"]);
    expect(projectHasCustomSteps(all, "proj-a")).toBe(true);
    expect(projectHasCustomSteps(all, "proj-b")).toBe(false);
    expect(projectHasCustomSteps(all, null)).toBe(false);
  });

  it("returns custom steps when defined, else global defaults", () => {
    expect(statusesForProject(all, "proj-a").map((s) => s.id)).toEqual([
      "a-todo",
      "a-qa",
      "a-done",
    ]);
    expect(statusesForProject(all, "proj-b").map((s) => s.id)).toEqual([
      "g-todo",
      "g-doing",
      "g-done",
    ]);
    expect(statusesForProject(all, null).map((s) => s.id)).toEqual(["g-todo", "g-doing", "g-done"]);
  });

  it("keeps cross-project view statuses complete for tasks actually shown", () => {
    expect(
      statusesForView(all, undefined, [{ status_id: "g-todo" } as never]).map((s) => s.id),
    ).toEqual(["g-todo", "g-doing", "g-done"]);
    expect(
      statusesForView(all, undefined, [{ status_id: "a-qa" } as never]).map((s) => s.id),
    ).toEqual(["g-todo", "g-doing", "g-done", "a-qa"]);
    expect(statusesForView(all, "proj-a", []).map((s) => s.id)).toEqual([
      "a-todo",
      "a-qa",
      "a-done",
    ]);
  });

  it("remaps status when moving a task between workflows", () => {
    expect(remapStatusForProject(all, { status_id: "g-doing" }, "proj-a")).toBe("a-qa");
    expect(remapStatusForProject(all, { status_id: "a-done" }, null)).toBe("g-done");
    expect(remapStatusForProject(all, { status_id: "a-todo" }, "proj-a")).toBeNull();
    expect(remapStatusForProject(all, { status_id: "g-todo" }, "proj-b")).toBeNull();
  });
});
