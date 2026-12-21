// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import type { Changes, Command, Task } from "../../lib/types";
import { createAppRouter } from "../../router";
import { StoreProvider } from "../../store/context";
import { createTaskStore, type TaskStore } from "../../store/store";
import { fakeParse, snapshot, task } from "../../test/fixtures";

const changes = (tasks: Task[]) =>
  ({
    batch_id: "b",
    op_seq: 1,
    tasks,
    projects: [],
    epics: [],
    tags: [],
    views: [],
    attachments: [],
    time_blocks: [],
    agent_sessions: [],
    agent_notes: [],
    meetings: [],
    transcript_segments: [],
    terminal_sessions: [],
    notes: [],
    note_folders: [],
    statuses: [],
  }) as unknown as Changes;

afterEach(() => cleanup());

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Opens the task panel on `t`; the core confirms every write with what the store shows. */
async function openTask(t: Task) {
  const executed: Command[][] = [];
  let store: TaskStore | null = null;
  const api = {
    snapshot: async () => snapshot({ tasks: [t] }),
    execute: async (commands: Command[]) => {
      executed.push(commands);
      return changes([store?.getState().tasks[t.id] as Task]);
    },
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (x: string) => fakeParse(x),
    onChanged: async () => () => {},
  } as unknown as Api;
  store = createTaskStore(api);
  await store.getState().hydrate();
  const router = createAppRouter(createMemoryHistory({ initialEntries: [`/inbox?task=${t.id}`] }));
  render(
    <StoreProvider store={store} api={api}>
      <RouterProvider router={router} />
    </StoreProvider>,
  );
  return { store, executed };
}

/** An agent (MCP) sets the priority: the core's row arrives with a new updated_at. */
function editElsewhere(store: TaskStore, t: Task, change: Partial<Task>) {
  act(() => store.getState().record(changes([{ ...t, ...change, updated_at: t.updated_at + 1 }])));
}

describe("task panel fields", () => {
  it("keep what is being typed in the title when the task changes elsewhere", async () => {
    const t = task({ title: "Renew passport" });
    const { store, executed } = await openTask(t);
    const field = (await screen.findByLabelText("Title")) as HTMLTextAreaElement;
    field.focus();
    fireEvent.change(field, { target: { value: "Renew passport and visa" } });
    editElsewhere(store, t, { priority: "high" });
    const now = screen.getByLabelText("Title") as HTMLTextAreaElement;
    expect(now).toBe(field);
    expect(now.value).toBe("Renew passport and visa");
    expect(document.activeElement).toBe(now);
    fireEvent.blur(now);
    await tick();
    expect(executed.flat()).toMatchObject([
      { type: "update_task", changes: [{ title: "Renew passport and visa" }] },
    ]);
  });

  it("keep what is being typed in the estimate when the task changes elsewhere", async () => {
    const t = task({ estimate_min: 30 });
    const { store } = await openTask(t);
    const field = (await screen.findByLabelText("Estimate in minutes")) as HTMLInputElement;
    field.focus();
    fireEvent.change(field, { target: { value: "45" } });
    editElsewhere(store, t, { priority: "high" });
    expect(screen.getByLabelText("Estimate in minutes")).toBe(field);
    expect(field.value).toBe("45");
  });

  it("show a title changed elsewhere, and do not write the old one back on leaving", async () => {
    const t = task({ title: "Old" });
    const { store, executed } = await openTask(t);
    const field = (await screen.findByLabelText("Title")) as HTMLTextAreaElement;
    field.focus();
    editElsewhere(store, t, { title: "Renamed by an agent" });
    fireEvent.blur(field);
    await tick();
    expect(field.value).toBe("Renamed by an agent");
    expect(executed).toEqual([]);
  });
});
