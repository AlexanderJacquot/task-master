import { describe, expect, it } from "vitest";
import type { Api } from "../lib/api";
import type { Changed, Snapshot } from "../lib/types";
import { fakeParse, snapshot, task } from "../test/fixtures";
import { createTaskStore } from "./store";

/** A core whose reads fail while `fail` says so. Plain functions, as CLAUDE.md asks. */
function core(personal: Snapshot, team: Snapshot | null = null) {
  const state = { failPersonal: false, failTeam: false };
  let listener: ((e: Changed) => void) | null = null;
  const api = {
    snapshot: async () => {
      if (state.failPersonal) throw new Error("database is locked");
      return personal;
    },
    teamSnapshot: async () => {
      if (state.failTeam) throw new Error("team space unreadable");
      return team;
    },
    execute: async () => {
      throw new Error("unused");
    },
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
    state,
    emit: (batch: string) => listener?.({ batch_id: batch, op_seq: 2, entities: [] }),
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("load errors", () => {
  it("a failed first load shows the load error", async () => {
    const c = core(snapshot({ tasks: [task()] }));
    c.state.failPersonal = true;
    const store = createTaskStore(c.api);
    await store.getState().hydrate();
    expect(store.getState().loadError).toBe("database is locked");
    expect(store.getState().ready).toBe(false);
  });

  it("a failed background re-read keeps the app and reports it as a toast", async () => {
    const c = core(snapshot({ tasks: [task()] }));
    const store = createTaskStore(c.api);
    await store.getState().hydrate();
    await store.getState().connect();
    c.state.failPersonal = true;
    c.emit("cli"); // a CLI or MCP write: everything is read again
    await tick();
    const s = store.getState();
    expect(s.loadError).toBeNull();
    expect(s.lastError).toBe("database is locked");
    expect(Object.keys(s.tasks)).toHaveLength(1);
  });

  it("an unreadable team space on the first load still opens the personal one", async () => {
    const c = core(snapshot({ tasks: [task()] }), snapshot({ tasks: [task()] }));
    c.state.failTeam = true;
    const store = createTaskStore(c.api);
    await store.getState().hydrate();
    const s = store.getState();
    expect(s.ready).toBe(true);
    expect(s.loadError).toBeNull();
    expect(s.lastError).toContain("team space unreadable");
    expect(Object.keys(s.tasks)).toHaveLength(1);
  });

  it("an unreadable team space later keeps its rows shown", async () => {
    const c = core(snapshot({ tasks: [task()] }), snapshot({ tasks: [task()] }));
    const store = createTaskStore(c.api);
    await store.getState().hydrate();
    expect(Object.keys(store.getState().tasks)).toHaveLength(2);
    c.state.failTeam = true;
    await store.getState().hydrate();
    const s = store.getState();
    expect(s.loadError).toBeNull();
    expect(s.lastError).toBe("team space unreadable");
    expect(Object.keys(s.tasks)).toHaveLength(2);
    expect(Object.keys(s.teamIds)).toHaveLength(1);
  });
});
