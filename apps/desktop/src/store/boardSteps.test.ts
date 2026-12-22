// A project's own columns (board steps) in the store: optimistic edits land where the core
// puts them, and a team project's columns are there after a reload.

import { describe, expect, it } from "vitest";
import type { Api } from "../lib/api";
import type { Changes, Command, Snapshot, Status } from "../lib/types";
import { fakeParse, project, STATUS, snapshot, statuses, task } from "../test/fixtures";
import { createTask, resetProjectWorkflow, setParent, updateTask } from "./actions";
import { createTaskStore } from "./store";

const step = (id: string, name: string, category: Status["category"], rank: string): Status => ({
  id,
  project_id: "alpha",
  name,
  category,
  color: null,
  rank,
  wip_limit: null,
  created_at: 1,
  updated_at: 1,
  deleted_at: null,
});
const steps = [
  step("ideas", "Ideas", "todo", "a0"),
  step("building", "Building", "in_progress", "a1"),
  step("shipped", "Shipped", "done", "a2"),
];

async function setup(personal: Snapshot, team: Snapshot | null = null) {
  const executed: Command[][] = [];
  const api: Api = {
    snapshot: async () => personal,
    teamSnapshot: async () => team,
    execute: async (commands) => {
      executed.push(commands);
      return { batch_id: null, op_seq: null } as unknown as Changes;
    },
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text) => fakeParse(text),
    onChanged: async () => () => {},
  };
  const store = createTaskStore(api);
  await store.getState().hydrate();
  return { store, executed };
}

describe("board steps in the store", () => {
  it("keeps a team project's own columns after a reload", async () => {
    const { store } = await setup(
      snapshot({}),
      snapshot({
        projects: [project({ id: "alpha" })],
        statuses: [...statuses, ...steps],
        tasks: [task({ id: "t", project_id: "alpha", status_id: "building" })],
      }),
    );
    const ids = store.getState().statuses.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining(["ideas", "building", "shipped"]));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("puts a task in the matching column of the project it goes to", async () => {
    const { store } = await setup(
      snapshot({
        projects: [project({ id: "alpha" })],
        statuses: [...statuses, ...steps],
        tasks: [
          task({ id: "t", status_id: STATUS.done, completed_at: 5 }),
          task({ id: "parent", project_id: "alpha", status_id: "ideas" }),
          task({ id: "sub", status_id: STATUS.inProgress }),
        ],
      }),
    );
    await updateTask(store, "t", [{ project_id: "alpha" }]);
    expect(store.getState().tasks.t).toMatchObject({ status_id: "shipped", completed_at: 5 });
    await setParent(store, "sub", "parent");
    expect(store.getState().tasks.sub?.status_id).toBe("building");
    const id = await createTask(store, { title: "New", project_id: "alpha" });
    expect(store.getState().tasks[id as string]?.status_id).toBe("ideas");
  });

  it("keeps the day a task was done when the project goes back to the global columns", async () => {
    const { store } = await setup(
      snapshot({
        projects: [project({ id: "alpha" })],
        statuses: [...statuses, ...steps],
        tasks: [task({ id: "t", project_id: "alpha", status_id: "shipped", completed_at: 5 })],
      }),
    );
    await resetProjectWorkflow(store, "alpha");
    expect(store.getState().tasks.t).toMatchObject({ status_id: STATUS.done, completed_at: 5 });
    expect(store.getState().statuses.some((s) => s.project_id)).toBe(false);
  });
});
