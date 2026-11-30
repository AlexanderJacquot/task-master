import { describe, expect, it, vi } from "vitest";
import { makeElement } from "../features/boards/engine/make";
import { Scene } from "../features/boards/engine/scene";
import { storeWriter, syncScene } from "../features/boards/source";
import { threadsOf } from "../features/boards/threads";
import { applyTaskDrop } from "../features/shell/taskDrop";
import type { Api } from "../lib/api";
import { boardsOf } from "../lib/boards";
import type {
  Attachment,
  BoardComment,
  BoardContent,
  BoardElement,
  BoardOwner,
  Changed,
  Changes,
  Command,
  Epic,
  Snapshot,
} from "../lib/types";
import {
  board,
  boardFolder,
  project as projectFixture,
  snapshot,
  task as taskFixture,
} from "../test/fixtures";
import {
  addBoardComment,
  addElements,
  boardAttachment,
  createBoard,
  createBoardFolder,
  createTask,
  deleteBoardComment,
  deleteBoardFolder,
  deleteElements,
  duplicateBoard,
  editBoardComment,
  makeTasks,
  moveBoard,
  ownImages,
  resolveThread,
  taskDefaults,
  updateBoardFolder,
  updateElements,
} from "./actions";
import { createTaskStore } from "./store";

const B = board({ title: "Plans" });

function sticky(over: Partial<BoardElement> = {}): BoardElement {
  return makeElement(B.id, "sticky", { x: 0, y: 0, w: 100, h: 50 }, "a0", over);
}

/** A core whose answers the test decides. */
function setup(initial: Partial<Snapshot> = { boards: [B] }, elements: BoardElement[] = []) {
  const executed: Command[][] = [];
  const answers: Array<(c: Command[]) => Partial<Changes> | Promise<Partial<Changes>>> = [];
  let content: BoardContent = { elements, comments: [], head: 7 };
  let changed: (event: Changed) => void = () => {};
  const reads: number[] = [];
  let team: Snapshot | null = null;
  const counts = { snapshots: 0, boards: 0 };
  const shared: unknown[][] = [];
  const api: Api = {
    snapshot: async () => {
      counts.snapshots++;
      return snapshot(team ? { ...initial, boards: [] } : initial);
    },
    teamSnapshot: async () => team,
    shareBoard: async (...args) => {
      shared.push(args);
      team = snapshot({ boards: [B] });
      return { batch_id: "shared", op_seq: 1, boards: [{ ...B, deleted_at: 1 }] } as Changes;
    },
    execute: async (commands) => {
      executed.push(commands);
      const answer = await answers.shift()?.(commands);
      return { batch_id: `b${executed.length}`, op_seq: executed.length, ...answer } as Changes;
    },
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: () => Promise.reject(new Error("unused")),
    onChanged: async (handler) => {
      changed = handler;
      return () => {};
    },
    boardElements: async () => {
      counts.boards++;
      return content;
    },
    boardChanges: async (_id, after) => {
      reads.push(after);
      return content;
    },
  };
  const store = createTaskStore(api);
  return {
    store,
    executed,
    answers,
    reads,
    counts,
    shared,
    setContent: (next: BoardContent) => {
      content = next;
    },
    foreign: (...kinds: Changed["entities"][number]["kind"][]) =>
      changed({
        batch_id: "elsewhere",
        op_seq: 99,
        entities: kinds.map((kind, i) => ({ kind, id: `e${i}` })),
      }),
    async open() {
      await store.getState().hydrate();
      await store.getState().connect();
      await store.getState().openBoard(B.id);
    },
  };
}

describe("the open board", () => {
  it("holds its elements from opening to closing", async () => {
    const e = sticky();
    const t = setup({ boards: [B] }, [e]);
    await t.open();
    expect(t.store.getState().board).toEqual({ id: B.id, status: "ready", head: 7 });
    expect(t.store.getState().board_elements).toEqual({ [e.id]: e });
    t.store.getState().closeBoard("another");
    expect(t.store.getState().board).not.toBeNull();
    t.store.getState().closeBoard(B.id);
    expect(t.store.getState().board_elements).toEqual({});
  });

  it("says when it cannot be read", async () => {
    const t = setup();
    await t.store.getState().hydrate();
    t.setContent(null as unknown as BoardContent);
    await t.store.getState().openBoard(B.id);
    expect(t.store.getState().board?.status).toBe("failed");
  });

  it("leaves out elements of boards that are not open", async () => {
    const t = setup();
    await t.open();
    const there = { ...sticky(), board_id: "other" };
    t.store.getState().record({ batch_id: "x", board_elements: [there] } as unknown as Changes);
    expect(t.store.getState().board_elements).toEqual({});
  });

  it("catches up from its head after a write made elsewhere", async () => {
    const [kept, gone] = [sticky(), sticky()];
    const t = setup({ boards: [B] }, [kept, gone]);
    await t.open();
    t.setContent({
      elements: [
        { ...kept, x: 50 },
        { ...gone, deleted_at: 9 },
      ],
      comments: [],
      head: 12,
    });
    t.foreign();
    await expect.poll(() => t.store.getState().board?.head).toBe(12);
    expect(t.reads).toEqual([7]);
    expect(t.store.getState().board_elements).toEqual({ [kept.id]: { ...kept, x: 50 } });
  });
});

describe("a teammate's edits", () => {
  it("are caught up without reading everything again", async () => {
    const e = sticky();
    const t = setup({ boards: [B] }, [e]);
    await t.open();
    const before = t.store.getState().boards;
    t.setContent({ elements: [{ ...e, x: 50 }], comments: [], head: 12 });
    t.foreign("board_element", "board_element", "board_comment");
    await expect.poll(() => t.store.getState().board?.head).toBe(12);
    expect(t.store.getState().board_elements[e.id]?.x).toBe(50);
    expect(t.counts.snapshots).toBe(1);
    // What lists the boards that show something looks again.
    expect(t.store.getState().boards).not.toBe(before);
    // Anything else in the batch asks for all of it.
    t.foreign("board_element", "task");
    await expect.poll(() => t.counts.snapshots).toBe(2);
    expect(t.counts.boards).toBe(1);
  });

  it("read nothing while no board is open", async () => {
    const t = setup();
    await t.open();
    t.store.getState().closeBoard(B.id);
    t.foreign("board_element");
    await new Promise((done) => setTimeout(done, 20));
    expect(t.reads).toEqual([]);
    expect(t.counts.snapshots).toBe(1);
  });

  it("do not take back an edit still on its way", async () => {
    const e = sticky();
    const t = setup({ boards: [B] }, [e]);
    await t.open();
    let answer = () => {};
    t.answers.push(
      () =>
        new Promise((done) => {
          answer = () => done({});
        }),
    );
    const first = updateElements(t.store, B.id, [{ id: e.id, patch: { x: 9 } }]);
    t.setContent({ elements: [{ ...e, x: 50 }], comments: [], head: 12 });
    t.foreign("board_element");
    expect(t.store.getState().board_elements[e.id]?.x).toBe(9);
    await expect.poll(() => t.executed.length).toBe(1);
    answer();
    await first;
    await expect.poll(() => t.store.getState().board?.head).toBe(12);
  });
});

describe("sharing the open board", () => {
  it("shows the team's copy in its place", async () => {
    const e = sticky();
    const t = setup({ boards: [B] }, [e]);
    await t.open();
    const there = { ...e, kind: "sticky" as const, text: "Plant" };
    t.setContent({ elements: [there], comments: [], head: 3 });
    const seen: boolean[] = [];
    t.store.subscribe((s) => seen.push(s.boards[B.id] !== undefined));
    await t.store.getState().shareBoard(B.id, ["p1"]);
    expect(t.shared).toEqual([[B.id, ["p1"]]]);
    const s = t.store.getState();
    expect(s.teamIds[B.id]).toBe(true);
    // The team's log counts apart: read whole, not from the old head.
    expect(s.board).toEqual({ id: B.id, status: "ready", head: 3, team: true });
    expect(s.board_elements).toEqual({ [e.id]: there });
    expect(t.reads).toEqual([]);
    expect(seen).not.toContain(false);
  });
});

describe("duplicating", () => {
  it("copies a board with what is on it, beside it, in one step", async () => {
    const after = board({ title: "Later", rank: "a9" });
    const frame = sticky({ kind: "frame", rank: "Zz", text: "Week 1" });
    const held = sticky({ frame_id: frame.id, text: "in", locked: true });
    const t = setup({ boards: [B, after] }, [held, frame]);
    await t.store.getState().hydrate();
    const id = await duplicateBoard(t.store, B.id);
    expect(t.executed).toHaveLength(1);
    const [create, add] = t.executed[0] ?? [];
    expect(create).toMatchObject({ type: "create_board", board: { id, title: "Plans (copy)" } });
    const copy = t.store.getState().boards[id as string];
    expect(copy && copy.rank > B.rank && copy.rank < after.rank).toBe(true);
    if (add?.type !== "add_board_elements") throw new Error("no elements");
    const [h, f] = add.elements;
    expect(add.board_id).toBe(id);
    expect(h).toMatchObject({ text: "in", locked: true, frame_id: f?.id });
    expect([held.id, frame.id]).not.toContain(h?.id);
    // The copy is not open: none of its elements is in the store.
    expect(t.store.getState().board_elements).toEqual({});
  });

  it("makes nothing of a board it cannot read", async () => {
    const t = setup();
    await t.store.getState().hydrate();
    t.setContent(null as unknown as BoardContent);
    expect(await duplicateBoard(t.store, B.id)).toBeNull();
    expect(t.executed).toEqual([]);
  });
});

describe("tasks from a board", () => {
  it("are made of stickies in one step, first line as title, in reading order", async () => {
    const project = projectFixture();
    const b = { ...B, project_id: project.id };
    const low = sticky({ text: "Second\nwith more\n\nto say", y: 300 });
    const high = sticky({ text: "  First  one " });
    const empty = sticky({ text: "  " });
    const t = setup({ boards: [b], projects: [project] }, [low, high, empty]);
    await t.open();
    const fields = taskDefaults(t.store, b.id);
    expect(fields.project_id).toBe(project.id);
    const done = makeTasks(t.store, b.id, [low.id, high.id, empty.id], fields);
    const s = t.store.getState();
    expect(s.board_elements[high.id]).toMatchObject({ kind: "task", text: null });
    expect(s.board_elements[empty.id]?.kind).toBe("sticky");
    await done;
    expect(t.executed).toHaveLength(1);
    const commands = t.executed[0] ?? [];
    expect(commands.map((c) => c.type)).toEqual([
      "create_task",
      "create_task",
      "update_board_elements",
    ]);
    const made = commands.flatMap((c) => (c.type === "create_task" ? [c.task] : []));
    expect(made.map((x) => [x.title, x.description, x.project_id])).toEqual([
      ["First one", undefined, project.id],
      ["Second", "with more\n\nto say", project.id],
    ]);
    expect((made[0]?.rank ?? "") < (made[1]?.rank ?? "")).toBe(true);
    const update = commands[2];
    if (update?.type !== "update_board_elements") throw new Error("no cards");
    expect(update.updates[0]).toEqual({
      id: high.id,
      changes: [{ kind: "task" }, { ref_id: made[0]?.id }],
    });
  });

  it("come with their card when made from the panel", async () => {
    const t = setup();
    await t.open();
    const card = sticky({ kind: "task", ref_id: "" });
    const id = await createTask(t.store, { title: "New" }, { card });
    expect(t.executed[0]?.map((c) => c.type)).toEqual(["create_task", "add_board_elements"]);
    expect(t.store.getState().board_elements[card.id]?.ref_id).toBe(id);
  });

  it("dropped on a board that is not open go beside what is on it", async () => {
    const task = taskFixture();
    const t = setup({ boards: [B], tasks: [task] }, [sticky({ x: 100, y: 40 })]);
    await t.store.getState().hydrate();
    await applyTaskDrop(t.store, [task.id], { kind: "board", id: B.id });
    const [add] = t.executed[0] ?? [];
    if (add?.type !== "add_board_elements") throw new Error("not added");
    expect(add.elements[0]).toMatchObject({ kind: "task", ref_id: task.id, x: 248, y: 40 });
    expect(t.store.getState().board_elements).toEqual({});
  });

  it("stay off a team board unless they are the team's", async () => {
    const task = taskFixture();
    const t = setup({ boards: [B], tasks: [task] });
    await t.store.getState().hydrate();
    t.store.setState({ teamIds: { [B.id]: true } });
    await applyTaskDrop(t.store, [task.id], { kind: "board", id: B.id });
    expect(t.executed).toEqual([]);
    expect(t.store.getState().lastError).toContain("team");
  });

  it("leave out cards of deleted tasks when copied", async () => {
    const task = taskFixture();
    const t = setup({ boards: [B], tasks: [task] });
    await t.open();
    const list = [sticky({ kind: "task", ref_id: task.id }), sticky({ kind: "task", ref_id: "x" })];
    expect(ownImages(t.store, B.id, list).elements).toEqual([list[0]]);
  });

  it("and boards of a project's epics and tasks are the project's", () => {
    const project = projectFixture();
    const epic = { id: "e1", project_id: project.id } as Epic;
    const task = taskFixture({ epic_id: epic.id, project_id: project.id });
    const boards = [
      board({ project_id: project.id }),
      board({ epic_id: epic.id }),
      board({ task_id: task.id }),
      board(),
    ];
    const of = (owner: BoardOwner) =>
      boardsOf(boards, owner, { [epic.id]: epic }, { [task.id]: task }).length;
    expect([of({ project: project.id }), of({ epic: epic.id }), of({ task: task.id })]).toEqual([
      3, 2, 1,
    ]);
  });

  it("make a board of a team's project a team board", async () => {
    const project = projectFixture();
    const t = setup({ boards: [], projects: [project] });
    await t.store.getState().hydrate();
    t.store.setState({ teamIds: { [project.id]: true } });
    const id = await createBoard(t.store, { owner: { project: project.id }, title: "Plan" });
    expect(t.executed[0]?.[0]).toMatchObject({ board: { owner: { project: project.id } } });
    expect(t.store.getState().teamIds[id as string]).toBe(true);
  });
});

describe("images", () => {
  const file = (over: Partial<Attachment> = {}) => ({
    ...boardAttachment(B.id, { hash: "h".repeat(64), name: "a.png", mime: "image/png", size: 5 }),
    ...over,
  });
  const image = (ref_id: string) => sticky({ kind: "image", ref_id });

  it("come with their file in one step", async () => {
    const t = setup();
    await t.open();
    const a = file();
    await addElements(t.store, B.id, [image(a.id)], [a]);
    expect(t.executed).toHaveLength(1);
    expect(t.executed[0]?.map((c) => c.type)).toEqual(["create_attachment", "add_board_elements"]);
    expect(t.executed[0]?.[0]).toMatchObject({ attachment: { id: a.id, board_id: B.id } });
    expect(t.store.getState().attachments[a.id]).toBeDefined();
  });

  it("from another board get a file of their own, once for each", async () => {
    const there = file({ board_id: "other" });
    const here = file();
    const t = setup({ boards: [B], attachments: [there, here] });
    await t.open();
    const list = [image(there.id), image(there.id), image(here.id), image("gone"), sticky()];
    const own = ownImages(t.store, B.id, list);
    expect(own.attachments).toHaveLength(1);
    expect(own.attachments[0]).toMatchObject({ board_id: B.id, hash: there.hash });
    const copy = own.attachments[0]?.id;
    expect(own.elements.map((e) => e.ref_id)).toEqual([copy, copy, here.id, null]);
  });

  it("are copied with their board", async () => {
    const a = file();
    const t = setup({ boards: [B], attachments: [a] }, [image(a.id)]);
    await t.store.getState().hydrate();
    const id = await duplicateBoard(t.store, B.id);
    const [, attach, add] = t.executed[0] ?? [];
    if (attach?.type !== "create_attachment" || add?.type !== "add_board_elements") {
      throw new Error("not copied");
    }
    expect(attach.attachment).toMatchObject({ board_id: id, hash: a.hash });
    expect(add.elements[0]?.ref_id).toBe(attach.attachment.id);
  });
});

describe("connectors", () => {
  it("write an end as one change, and only when it changes", async () => {
    const [a, b] = [sticky(), sticky()];
    const c = sticky({ kind: "connector", from_id: a.id, from_anchor: "top" });
    const t = setup({ boards: [B] }, [a, b, c]);
    await t.open();
    await updateElements(t.store, B.id, [
      {
        id: c.id,
        patch: { from_id: a.id, from_anchor: "top", to_id: b.id, to_anchor: "left", x: 3 },
      },
    ]);
    const [update] = t.executed[0] ?? [];
    if (update?.type !== "update_board_elements") throw new Error("not written");
    expect(update.updates[0]?.changes).toEqual([{ to: { id: b.id, anchor: "left" } }, { x: 3 }]);
    expect(t.store.getState().board_elements[c.id]).toMatchObject({ to_id: b.id, x: 3 });
    await updateElements(t.store, B.id, [
      { id: c.id, patch: { from_id: null, from_anchor: null } },
    ]);
    const [off] = t.executed[1] ?? [];
    if (off?.type !== "update_board_elements") throw new Error("not written");
    expect(off.updates[0]?.changes).toEqual([{ from: null }]);
  });
});

describe("writing elements", () => {
  it("shows a gesture at once and sends only what changed", async () => {
    const e = sticky({ text: "a" });
    const t = setup({ boards: [B] }, [e]);
    await t.open();
    const done = updateElements(t.store, B.id, [
      { id: e.id, patch: { x: 10.12345, y: 0, text: "a" } },
      { id: "gone", patch: { x: 1 } },
    ]);
    expect(t.store.getState().board_elements[e.id]?.x).toBe(10.123);
    await done;
    expect(t.executed).toEqual([
      [
        {
          type: "update_board_elements",
          board_id: B.id,
          updates: [{ id: e.id, changes: [{ x: 10.123 }] }],
        },
      ],
    ]);
    await updateElements(t.store, B.id, [{ id: e.id, patch: { x: 10.123 } }]);
    expect(t.executed).toHaveLength(1);
  });

  it("does not jump back to an older answer while a later edit is on its way", async () => {
    const e = sticky();
    const t = setup({ boards: [B] }, [e]);
    await t.open();
    t.answers.push(() => ({ board_elements: [{ ...e, x: 1 }] }));
    let release = () => {};
    t.answers.push(async () => {
      await new Promise<void>((r) => {
        release = r;
      });
      return { board_elements: [{ ...e, x: 2, updated_at: 5 }] };
    });
    const first = updateElements(t.store, B.id, [{ id: e.id, patch: { x: 1 } }]);
    const second = updateElements(t.store, B.id, [{ id: e.id, patch: { x: 2 } }]);
    await first;
    expect(t.store.getState().board_elements[e.id]?.x).toBe(2);
    await expect.poll(() => t.executed.length).toBe(2);
    release();
    await second;
    expect(t.store.getState().board_elements[e.id]).toMatchObject({ x: 2, updated_at: 5 });
  });

  it("puts elements back when the core refuses", async () => {
    const e = sticky();
    const t = setup({ boards: [B] }, [e]);
    await t.open();
    const refuse = () => Promise.reject(new Error("no"));
    t.answers.push(refuse, refuse, refuse);
    const made = sticky();
    expect(await addElements(t.store, B.id, [made])).toBeNull();
    await updateElements(t.store, B.id, [{ id: e.id, patch: { x: 9 } }]);
    await deleteElements(t.store, B.id, [e.id]);
    expect(t.store.getState().board_elements).toEqual({ [e.id]: e });
    expect(t.store.getState().lastError).toBe("no");
  });

  it("does not bring back an element of a board closed meanwhile", async () => {
    const e = sticky();
    const t = setup({ boards: [B] }, [e]);
    await t.open();
    t.answers.push(() => Promise.reject(new Error("no")));
    const done = deleteElements(t.store, B.id, [e.id]);
    t.store.getState().closeBoard(B.id);
    await done;
    expect(t.store.getState().board_elements).toEqual({});
  });

  it("takes elements out of a frame it deletes", async () => {
    const frame = { ...sticky(), kind: "frame" as const };
    const inside = sticky({ frame_id: frame.id });
    const t = setup({ boards: [B] }, [frame, inside]);
    await t.open();
    await deleteElements(t.store, B.id, [frame.id]);
    expect(t.store.getState().board_elements).toEqual({
      [inside.id]: { ...inside, frame_id: null },
    });
  });

  it("keeps the scene and the store together, refusals included", async () => {
    const e = sticky();
    const t = setup({ boards: [B] }, [e]);
    await t.open();
    const scene = new Scene();
    let shown = t.store.getState().board_elements;
    scene.load(Object.values(shown));
    t.store.subscribe((s) => {
      syncScene(scene, shown, s.board_elements);
      shown = s.board_elements;
    });
    const writer = storeWriter(t.store, B.id, scene);
    t.answers.push(() => Promise.reject(new Error("no")));
    const made = sticky();
    writer.add([made]);
    expect(scene.get(made.id)).toBe(made);
    await expect.poll(() => t.store.getState().pending).toBe(0);
    expect(scene.get(made.id)).toBeUndefined();
    writer.update([{ id: e.id, patch: { x: 5 } }]);
    expect(scene.get(e.id)?.x).toBe(5);
    await expect.poll(() => t.store.getState().pending).toBe(0);
    expect(scene.get(e.id)).toBe(t.store.getState().board_elements[e.id]);
  });
});

describe("boards and folders", () => {
  it("creates a board at the end of its folder", async () => {
    const folder = boardFolder();
    const first = board({ folder_id: folder.id });
    const t = setup({ boards: [first], board_folders: [folder] });
    await t.store.getState().hydrate();
    const id = await createBoard(t.store, { title: "  New \n one ", folder_id: folder.id });
    const made = t.store.getState().boards[id ?? ""];
    expect(made).toMatchObject({ title: "New one", folder_id: folder.id });
    expect((made?.rank ?? "") > first.rank).toBe(true);
    await moveBoard(t.store, first.id, null);
    expect(t.store.getState().boards[first.id]?.folder_id).toBeNull();
  });

  it("marks a board made in the team space as the team's", async () => {
    const t = setup({});
    await t.store.getState().hydrate();
    const id = await createBoard(t.store, { space: "team" });
    expect(t.store.getState().teamIds[id ?? ""]).toBe(true);
  });

  it("nests folders and moves their content up when one is deleted", async () => {
    const outer = boardFolder();
    const inner = boardFolder();
    const b = board({ folder_id: inner.id });
    const t = setup({ boards: [b], board_folders: [outer, inner] });
    await t.store.getState().hydrate();
    await updateBoardFolder(t.store, inner.id, [{ parent_id: outer.id }]);
    const deepest = await createBoardFolder(t.store, "Deep", undefined, inner.id);
    await deleteBoardFolder(t.store, inner.id);
    const s = t.store.getState();
    expect(s.boards[b.id]?.folder_id).toBe(outer.id);
    expect(s.board_folders[deepest ?? ""]?.parent_id).toBe(outer.id);
    expect(s.board_folders[inner.id]).toBeUndefined();
  });
});

describe("comments on the open board", () => {
  const comment = (id: string, over: Partial<BoardComment> = {}): BoardComment => ({
    id,
    board_id: B.id,
    element_id: null,
    x: 1,
    y: 2,
    parent_id: null,
    body: id,
    author_id: null,
    resolved_at: null,
    created_at: 1,
    updated_at: 1,
    deleted_at: null,
    ...over,
  });

  it("are there from opening to closing, and catch up", async () => {
    const t = setup({ boards: [B] }, []);
    t.setContent({ elements: [], comments: [comment("a")], head: 7 });
    await t.open();
    expect(Object.keys(t.store.getState().board_comments)).toEqual(["a"]);
    t.setContent({
      elements: [],
      comments: [comment("a", { deleted_at: 5 }), comment("b")],
      head: 9,
    });
    t.foreign("board_comment");
    await vi.waitFor(() => expect(Object.keys(t.store.getState().board_comments)).toEqual(["b"]));
    t.store.getState().closeBoard(B.id);
    expect(t.store.getState().board_comments).toEqual({});
  });

  it("a thread brought back has its replies, also when it was deleted before the board opened", async () => {
    const t = setup({ boards: [B] }, []);
    t.setContent({ elements: [], comments: [comment("r", { parent_id: "a" })], head: 7 });
    await t.open();
    expect(threadsOf(t.store.getState().board_comments)).toEqual([]);
    t.setContent({ elements: [], comments: [comment("a")], head: 8 });
    t.foreign("board_comment");
    await vi.waitFor(() =>
      expect(threadsOf(t.store.getState().board_comments)[0]?.replies).toHaveLength(1),
    );
  });

  it("are shown at once, and taken back when refused", async () => {
    const t = setup({ boards: [B] }, []);
    await t.open();
    const id = addBoardComment(t.store, B.id, { element_id: null, x: 3, y: 4 }, " Hi ");
    const [shown] = Object.values(t.store.getState().board_comments);
    expect(shown).toMatchObject({ body: "Hi", x: 3, author_id: null });
    expect(await id).toBe(shown?.id);
    expect(t.executed[0]?.[0]).toMatchObject({
      type: "create_board_comment",
      comment: { id: shown?.id, board_id: B.id, x: 3, y: 4, body: "Hi" },
    });
    const reply = await addBoardComment(t.store, B.id, { parent_id: shown?.id ?? "" }, "Ho");
    await resolveThread(t.store, shown?.id ?? "", true);
    expect(t.store.getState().board_comments[shown?.id ?? ""]?.resolved_at).not.toBeNull();
    t.answers.push(() => Promise.reject(new Error("only its author")));
    await editBoardComment(t.store, reply ?? "", "Changed");
    expect(t.store.getState().board_comments[reply ?? ""]?.body).toBe("Ho");
    t.answers.push(() => Promise.reject(new Error("no")));
    await deleteBoardComment(t.store, reply ?? "");
    expect(t.store.getState().board_comments[reply ?? ""]?.body).toBe("Ho");
    expect(await addBoardComment(t.store, B.id, { parent_id: "x" }, "  ")).toBeNull();
    expect(await addBoardComment(t.store, "another", { parent_id: "x" }, "x")).toBeNull();
  });
});
