// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { countsInProject, loadLayout, PROJECT_COUNTS, useSidebarLayout } from "./sidebarLayout";
import type { StatusCategory } from "./types";

const KEY = "task-master.sidebar-layout";
const CATEGORIES: StatusCategory[] = ["backlog", "todo", "in_progress", "done", "cancelled"];

afterEach(() => {
  useSidebarLayout.getState().reset();
  localStorage.clear();
});

describe("the number next to a project", () => {
  it("counts the tasks its choice names", () => {
    const counted = Object.fromEntries(
      PROJECT_COUNTS.map((mode) => [mode, CATEGORIES.filter((c) => countsInProject(mode, c))]),
    );
    expect(counted).toEqual({
      all: ["backlog", "todo", "in_progress", "done"],
      open: ["backlog", "todo", "in_progress"],
      todo: ["todo"],
      none: [],
    });
  });

  it("is the open tasks for a layout saved before the choice, or with an unknown one", () => {
    expect(loadLayout().projectCount).toBe("open");
    localStorage.setItem(KEY, JSON.stringify({ timers: "top" }));
    expect(loadLayout()).toMatchObject({ timers: "top", projectCount: "open" });
    localStorage.setItem(KEY, JSON.stringify({ projectCount: "some" }));
    expect(loadLayout().projectCount).toBe("open");
  });

  it("is remembered, and back to open tasks with the default sidebar", () => {
    useSidebarLayout.getState().setProjectCount("todo");
    expect(loadLayout().projectCount).toBe("todo");
    useSidebarLayout.getState().reset();
    expect(useSidebarLayout.getState().layout.projectCount).toBe("open");
    expect(loadLayout().projectCount).toBe("open");
  });
});
