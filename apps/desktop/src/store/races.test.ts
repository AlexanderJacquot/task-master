import { describe, expect, it } from "vitest";
import type { Api } from "../lib/api";
import type { Changed, Changes, Command, Snapshot, Task } from "../lib/types";
import { fakeParse, STATUS, snapshot, task } from "../test/fixtures";
import { deleteTask, toggleDone, updateTask } from "./actions";
import { createTaskStore, type TaskStore } from "./store";

const empty = (p: Partial<Changes> = {}): Changes =>
  ({
    batch_id: "b",
    op_seq: 1,
    tasks: [],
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
    ...p,
  }) as Changes;

function core(t: Task[]) {
  const waiting: Array<{ resolve: (c: Changes) => void; reject: (e: unknown) => void }> = [];
  let snapResolve: ((s: Snapshot) => void) | null = null;
  let deferSnap = false;
  let listener: ((e: Changed) => void) | null = null;
  let snap = snapshot({ tasks: t });
  const api: Api = {
    snapshot: () =>
      deferSnap
        ? new Promise<Snapshot>((r) => {
            snapResolve = r;
          })
        : Promise.resolve(snap),
    execute: (_c: Command[]) =>
      new Promise<Changes>((resolve, reject) => waiting.push({ resolve, reject })),
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (x: string) => fakeParse(x),
    onChanged: async (h: (e: Changed) => void) => {
      listener = h;
      return () => {};
    },
  } as unknown as Api;
  return {
    api,
    waiting,
    setSnap(s: Snapshot) {
      snap = s;
    },
    defer() {
      deferSnap = true;
    },
    releaseSnap(s: Snapshot) {
      snapResolve?.(s);
      deferSnap = false;
    },
    emit(id: string) {
      listener?.({ batch_id: id, op_seq: 1, entities: [] });
    },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

/** The oldest write still waiting for the core's answer. */
function next(c: ReturnType<typeof core>) {
  const write = c.waiting.shift();
  if (!write) throw new Error("no write is waiting");
  return write;
}

function shown(store: TaskStore, id: string): Task | undefined {
  return store.getState().tasks[id];
}

describe("races", () => {
  it("two failed edits of one task go back to what the core holds", async () => {
    const t = task({ title: "Original" });
    const c = core([t]);
    const store = createTaskStore(c.api);
    await store.getState().hydrate();
    const a = updateTask(store, t.id, [{ title: "First" }]);
    const b = updateTask(store, t.id, [{ priority: "high" }]);
    await tick();
    next(c).reject(new Error("nope"));
    await a;
    await tick();
    next(c).reject(new Error("nope"));
    await b;
    const now = shown(store, t.id);
    expect(now?.title).toBe("Original");
    expect(now?.priority).toBe("normal");
  });

  it("a hydrate that started before an edit does not wipe the confirmed edit", async () => {
    const t = task({ title: "Original" });
    const c = core([t]);
    const store = createTaskStore(c.api);
    await store.getState().hydrate();
    await store.getState().connect();
    const stale = snapshot({ tasks: [t] });
    c.defer();
    c.emit("from-cli"); // a write from elsewhere: re-read everything
    await tick();
    const edit = updateTask(store, t.id, [{ title: "Edited" }]);
    await tick();
    next(c).resolve(
      empty({ batch_id: "mine", tasks: [{ ...t, title: "Edited", updated_at: 99 }] }),
    );
    await edit;
    c.emit("mine");
    expect(shown(store, t.id)?.title).toBe("Edited");
    // The core holds the edit from now on: a snapshot read again has it.
    c.setSnap(snapshot({ tasks: [{ ...t, title: "Edited", updated_at: 99 }] }));
    c.releaseSnap(stale); // snapshot read before the edit committed
    await tick();
    await tick();
    expect(shown(store, t.id)?.title).toBe("Edited");
  });

  it("an earlier response does not overwrite a newer optimistic value", async () => {
    const t = task();
    const c = core([t]);
    const store = createTaskStore(c.api);
    await store.getState().hydrate();
    void toggleDone(store, t.id); // -> done
    void toggleDone(store, t.id); // -> todo
    expect(shown(store, t.id)?.status_id).toBe(STATUS.todo);
    await tick();
    next(c).resolve(empty({ tasks: [{ ...t, status_id: STATUS.done }] }));
    await tick();
    expect(shown(store, t.id)?.status_id).toBe(STATUS.todo);
  });

  it("delete while an update is in flight: the task stays deleted", async () => {
    const t = task();
    const c = core([t]);
    const store = createTaskStore(c.api);
    await store.getState().hydrate();
    void updateTask(store, t.id, [{ title: "x" }]);
    void deleteTask(store, t.id);
    expect(store.getState().tasks[t.id]).toBeUndefined();
    await tick();
    next(c).resolve(empty({ tasks: [{ ...t, title: "x" }] }));
    await tick();
    expect(store.getState().tasks[t.id]).toBeUndefined();
  });
});
