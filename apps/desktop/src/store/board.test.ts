import { describe, expect, it } from "vitest";
import type { Api } from "../lib/api";
import { buildBoard } from "../lib/board";
import { rankBetween } from "../lib/rank";
import type { Changes, Command, Task } from "../lib/types";
import { EMPTY_FILTER, type ViewContext } from "../lib/views";
import { fakeParse, STATUS, snapshot, statuses, task } from "../test/fixtures";
import { moveCard, moveCards } from "./actions";
import { createTaskStore, type TaskStore } from "./store";

/** A core that confirms every write with the entities the store showed optimistically. */
function confirmingApi(getStore: () => TaskStore, tasks: Task[]) {
  const executed: Command[][] = [];
  const api: Api = {
    snapshot: async () => snapshot({ tasks }),
    execute: async (commands) => {
      executed.push(commands);
      const live = getStore().getState().tasks;
      const ids = commands.flatMap((c) => ("id" in c ? [c.id] : []));
      return {
        batch_id: `b${executed.length}`,
        op_seq: executed.length,
        tasks: ids.flatMap((id) => (live[id] ? [live[id]] : [])),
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
      } as Changes;
    },
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text) => fakeParse(text),
    onChanged: async () => () => {},
  };
  return { api, executed };
}

const COLUMNS = [STATUS.backlog, STATUS.todo, STATUS.inProgress, STATUS.done];
const ctx: ViewContext = {
  today: "2026-11-04",
  statuses: Object.fromEntries(statuses.map((s) => [s.id, s])),
  projects: {},
};

function boardColumns(store: TaskStore): string[][] {
  const board = buildBoard(
    Object.values(store.getState().tasks),
    {
      scope: { kind: "all" },
      filter: EMPTY_FILTER,
      swimlane: "none",
      show_subtasks: true,
      sort: "manual",
      show_cancelled: false,
      show_agent_tasks: false,
      show_closed_lanes: false,
    },
    ctx,
    statuses,
    { projects: {}, epics: {} },
  );
  return COLUMNS.map((id) => (board.lanes[0]?.cells[id] ?? []).map((c) => c.task.id));
}

describe("moveCard", () => {
  it("sends one move_task with a rank between the new neighbours", async () => {
    const a = task({ rank: "a0" });
    const b = task({ rank: "a1" });
    const m = task({ rank: "a0", status_id: STATUS.backlog });
    let store: TaskStore = createTaskStore({} as Api);
    const fake = confirmingApi(() => store, [a, b, m]);
    store = createTaskStore(fake.api);
    await store.getState().hydrate();

    await moveCard(store, { id: m.id, statusId: STATUS.todo, order: [a.id, m.id, b.id] });
    expect(fake.executed).toHaveLength(1);
    const [command] = fake.executed[0] ?? [];
    expect(command).toMatchObject({ type: "move_task", id: m.id, status_id: STATUS.todo });
    expect(boardColumns(store)[1]).toEqual([a.id, m.id, b.id]);
  });

  it("folds a lane change into the same update and skips no-op lane changes", async () => {
    const t = task({ priority: "normal" });
    let store: TaskStore = createTaskStore({} as Api);
    const fake = confirmingApi(() => store, [t]);
    store = createTaskStore(fake.api);
    await store.getState().hydrate();

    await moveCard(store, {
      id: t.id,
      statusId: STATUS.inProgress,
      order: [t.id],
      laneChanges: [{ priority: "urgent" }],
    });
    expect(fake.executed[0]).toEqual([
      {
        type: "update_task",
        id: t.id,
        changes: [{ status_id: STATUS.inProgress }, { rank: "a0" }, { priority: "urgent" }],
      },
    ]);
    expect(store.getState().tasks[t.id]?.priority).toBe("urgent");

    await moveCard(store, {
      id: t.id,
      statusId: STATUS.todo,
      order: [t.id],
      laneChanges: [{ priority: "urgent" }],
    });
    expect(fake.executed[1]?.[0]).toMatchObject({ type: "move_task" });
  });

  it("assigns a team card dropped in a person's lane, but not a personal one", async () => {
    const mine = task({ title: "Personal" });
    const ours = task({ title: "Team" });
    let store: TaskStore = createTaskStore({} as Api);
    const fake = confirmingApi(() => store, [mine, ours]);
    store = createTaskStore(fake.api);
    await store.getState().hydrate();
    store.setState({ teamIds: { [ours.id]: true } });

    await moveCard(store, {
      id: ours.id,
      statusId: STATUS.todo,
      order: [ours.id],
      laneChanges: [{ assignee_id: "m1" }],
    });
    expect(fake.executed[0]).toEqual([
      {
        type: "update_task",
        id: ours.id,
        changes: [{ status_id: STATUS.todo }, { rank: "a0" }, { assignee_id: "m1" }],
      },
    ]);
    expect(store.getState().tasks[ours.id]?.assignee_id).toBe("m1");

    // A personal task has no assignee (the core would refuse one): it only moves.
    await moveCard(store, {
      id: mine.id,
      statusId: STATUS.inProgress,
      order: [mine.id],
      laneChanges: [{ assignee_id: "m1" }],
    });
    expect(fake.executed[1]?.[0]).toMatchObject({ type: "move_task", id: mine.id });
  });

  /** Plan M3 "done when": 50 drags in a row never reorder wrongly. */
  it("keeps the board in the dropped order over 50 random drags", async () => {
    // Duplicate ranks on purpose: drops between them must still land where shown.
    let key: string | null = null;
    const tasks = Array.from({ length: 14 }, (_, i) => {
      key = rankBetween(key, null);
      return task({ status_id: COLUMNS[i % COLUMNS.length], rank: i % 3 === 0 ? "a5" : key });
    });
    let store: TaskStore = createTaskStore({} as Api);
    const fake = confirmingApi(() => store, tasks);
    store = createTaskStore(fake.api);
    await store.getState().hydrate();

    let seed = 0x2545f491;
    const next = (n: number) => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) % n;
    };
    const model = boardColumns(store);
    for (let drag = 0; drag < 50; drag += 1) {
      const id = tasks[next(tasks.length)]?.id as string;
      const to = next(COLUMNS.length);
      for (const col of model) {
        const i = col.indexOf(id);
        if (i >= 0) col.splice(i, 1);
      }
      const target = model[to] as string[];
      target.splice(next(target.length + 1), 0, id);

      await moveCard(store, { id, statusId: COLUMNS[to] as string, order: [...target] });
      expect(boardColumns(store), `after drag ${drag}`).toEqual(model);
    }
    expect(fake.executed).toHaveLength(50);
  });
});

describe("moveCards", () => {
  async function setup(tasks: Task[]) {
    let store: TaskStore = createTaskStore({} as Api);
    const fake = confirmingApi(() => store, tasks);
    store = createTaskStore(fake.api);
    await store.getState().hydrate();
    return { store, executed: fake.executed };
  }

  it("moves several cards from different columns together, in one batch", async () => {
    const a = task({ rank: "a0", status_id: STATUS.todo });
    const b = task({ rank: "a1", status_id: STATUS.todo });
    const x = task({ rank: "a0", status_id: STATUS.backlog });
    const y = task({ rank: "a5", status_id: STATUS.inProgress });
    const { store, executed } = await setup([a, b, x, y]);

    await moveCards(store, {
      ids: [x.id, y.id],
      statusId: STATUS.todo,
      order: [a.id, x.id, y.id, b.id],
    });
    expect(executed).toHaveLength(1);
    expect(executed[0]?.map((c) => c.type)).toEqual(["move_task", "move_task"]);
    expect(boardColumns(store)).toEqual([[], [a.id, x.id, y.id, b.id], [], []]);
  });

  it("applies the lane's changes to each card that needs them", async () => {
    const x = task({ priority: "urgent" });
    const y = task({ priority: "low" });
    const { store, executed } = await setup([x, y]);

    await moveCards(store, {
      ids: [x.id, y.id],
      statusId: STATUS.inProgress,
      order: [x.id, y.id],
      laneChanges: [{ priority: "urgent" }],
    });
    expect(executed[0]?.map((c) => c.type)).toEqual(["move_task", "update_task"]);
    expect(store.getState().tasks[y.id]?.priority).toBe("urgent");
    expect(boardColumns(store)[2]).toEqual([x.id, y.id]);
  });

  it("lands between neighbours that share a rank", async () => {
    const a = task({ rank: "a1", status_id: STATUS.todo });
    const b = task({ rank: "a1", status_id: STATUS.todo });
    const x = task({ rank: "a0", status_id: STATUS.backlog });
    const y = task({ rank: "a1", status_id: STATUS.backlog });
    const { store } = await setup([a, b, x, y]);
    const [first, second] = boardColumns(store)[1] as [string, string];

    await moveCards(store, {
      ids: [x.id, y.id],
      statusId: STATUS.todo,
      order: [first, x.id, y.id, second],
    });
    expect(boardColumns(store)[1]).toEqual([first, x.id, y.id, second]);
  });

  it("under another sort, keeps every rank and only changes the column", async () => {
    const a = task({ rank: "a0", status_id: STATUS.todo });
    const b = task({ rank: "a1", status_id: STATUS.todo });
    const m = task({ rank: "a5", status_id: STATUS.backlog });
    const { store, executed } = await setup([a, b, m]);

    await moveCards(store, {
      ids: [m.id],
      statusId: STATUS.todo,
      order: [b.id, m.id, a.id],
      keepRanks: true,
    });
    expect(executed[0]).toEqual([
      { type: "move_task", id: m.id, status_id: STATUS.todo, rank: "a5" },
    ]);
  });
});
