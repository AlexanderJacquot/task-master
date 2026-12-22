import { describe, expect, it } from "vitest";
import {
  globalStatuses,
  projectHasCustomSteps,
  statusesForProject,
  statusesForView,
  statusInWorkflow,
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

  it("finds the matching column of another workflow", () => {
    expect(statusInWorkflow(all, "proj-a", "g-doing")).toBe("a-qa");
    expect(statusInWorkflow(all, null, "a-done")).toBe("g-done");
    expect(statusInWorkflow(all, "proj-a", "a-todo")).toBe("a-todo");
    expect(statusInWorkflow(all, "proj-b", "g-todo")).toBe("g-todo");
    // The same name wins over the first of the category.
    const named = [...all, { ...makeStatus("a-zz", "in_progress", "proj-a"), name: "G-Doing " }];
    expect(statusInWorkflow(named, "proj-a", "g-doing")).toBe("a-zz");
    // No column for cancelled tasks: it stays cancelled instead of reopening.
    const cancelled = [...all, makeStatus("g-cancelled", "cancelled")];
    expect(statusInWorkflow(cancelled, "proj-a", "g-cancelled")).toBe("g-cancelled");
  });
});
