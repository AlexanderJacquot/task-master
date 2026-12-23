// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api, FilesApi, LiveApi } from "../../lib/api";
import type { BoardComment, Changes, Command, LiveUpdate, Snapshot } from "../../lib/types";
import { createAppRouter } from "../../router";
import { StoreProvider } from "../../store/context";
import { createTaskStore, type TaskStore } from "../../store/store";
import { board, boardFolder, fakeParse, note, project, snapshot, task } from "../../test/fixtures";
import { dispatchFileDrop } from "../shell/useFileDrop";
import { makeElement } from "./engine/make";
import { newBoard } from "./NewBoardHost";

let store: TaskStore;

const exported = { path: null as string | null, asked: "", saved: [] as string[][] };
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: async (options: { defaultPath: string }) => {
    exported.asked = options.defaultPath;
    return exported.path;
  },
  open: async () => null,
}));
vi.mock("../../bindings", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../bindings")>();
  const saveImage = async (...args: string[]) => {
    exported.saved.push(args);
    return { status: "ok", data: null };
  };
  return { ...original, commands: { ...original.commands, saveImage } };
});

async function renderApp(path: string, initial: Partial<Snapshot> = {}, extra: Partial<Api> = {}) {
  const executed: Command[][] = [];
  const api: Api = {
    snapshot: async () => snapshot(initial),
    execute: async (commands) => {
      executed.push(commands);
      return { batch_id: `b${executed.length}`, op_seq: 1 } as Changes;
    },
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text) => fakeParse(text),
    onChanged: async () => () => {},
    ...extra,
  };
  store = createTaskStore(api);
  await store.getState().hydrate();
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <StoreProvider store={store} api={api}>
      <RouterProvider router={router} />
    </StoreProvider>,
  );
  return { router, executed };
}

/** Picks what a new board starts from. */
async function pick(name: string) {
  const dialog = await screen.findByRole("dialog", { name: /^New (team )?board$/ });
  fireEvent.click(within(dialog).getByRole("button", { name }));
  return dialog;
}

const sidebar = () => screen.getByRole("navigation", { name: "Sidebar" });

beforeEach(() => {
  // jsdom has no canvas: the page works, it only draws nothing.
  HTMLCanvasElement.prototype.getContext = () => null;
  localStorage.setItem("task-master.sidebar-sections", "{}");
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

async function openSection() {
  const row = await within(await screen.findByRole("navigation", { name: "Sidebar" })).findByRole(
    "button",
    { name: /^Boards/ },
  );
  if (row.getAttribute("aria-expanded") === "false") fireEvent.click(row);
}

describe("boards in the sidebar", () => {
  it("creates a board and opens it", async () => {
    const { router, executed } = await renderApp("/inbox");
    await openSection();
    fireEvent.click(within(sidebar()).getByRole("button", { name: "New board" }));
    await pick("Blank");
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/board\//));
    expect(executed[0]?.[0]?.type).toBe("create_board");
    expect(await screen.findByRole("textbox", { name: "Board title" })).toBeTruthy();
    expect(await screen.findByRole("toolbar", { name: "Board tools" })).toBeTruthy();
  });

  it("shows boards in nested folders, untitled ones too", async () => {
    const outer = boardFolder({ name: "Work" });
    const inner = boardFolder({ name: "Retros", parent_id: outer.id });
    await renderApp("/inbox", {
      boards: [board({ title: "May", folder_id: inner.id }), board({ title: "" })],
      board_folders: [outer, inner],
    });
    await openSection();
    expect(await within(sidebar()).findByRole("link", { name: "May" })).toBeTruthy();
    expect(within(sidebar()).getByRole("link", { name: "Untitled board" })).toBeTruthy();
    fireEvent.click(within(sidebar()).getByRole("button", { name: "Work" }));
    expect(within(sidebar()).queryByRole("link", { name: "May" })).toBeNull();
  });

  it("keeps team boards out of the personal section", async () => {
    const mine = board({ title: "Mine" });
    const ours = board({ title: "Ours" });
    await renderApp(
      "/inbox",
      { boards: [mine] },
      { teamSnapshot: async () => snapshot({ boards: [ours] }) },
    );
    await openSection();
    const row = within(sidebar()).getByRole("button", { name: /^Boards/ });
    expect(row.textContent).toContain("1");
    expect(within(sidebar()).getAllByRole("link", { name: "Ours" })).toHaveLength(1);
  });
});

describe("the board page", () => {
  it("lists what is on the board and renames it", async () => {
    const b = board({ title: "Plans" });
    const e = makeElement(b.id, "sticky", { x: 10, y: 10, w: 100, h: 100 }, "a0", {
      text: "An idea",
    });
    const { executed } = await renderApp(
      `/board/${b.id}`,
      { boards: [b] },
      { boardElements: async () => ({ elements: [e], comments: [], head: 1 }) },
    );
    const list = await screen.findByRole("list", { name: "On Plans" });
    await within(list).findByRole("button", { name: "Sticky note: An idea" });
    const title = screen.getByRole("textbox", { name: "Board title" });
    fireEvent.change(title, { target: { value: "Roadmap" } });
    fireEvent.blur(title);
    await waitFor(() =>
      expect(executed).toEqual([
        [{ type: "update_board", id: b.id, changes: [{ title: "Roadmap" }] }],
      ]),
    );
  });

  it("deletes with the keyboard what is selected, and leaves other keys to the app", async () => {
    const b = board();
    const e = makeElement(b.id, "sticky", { x: 10, y: 10, w: 100, h: 100 }, "a0", { text: "x" });
    const { executed } = await renderApp(
      `/board/${b.id}`,
      { boards: [b] },
      { boardElements: async () => ({ elements: [e], comments: [], head: 1 }) },
    );
    const item = await screen.findByRole("button", { name: "Sticky note: x" });
    fireEvent.keyDown(window, { key: "s" });
    const tool = screen.getByRole("button", { name: "Sticky note" });
    await waitFor(() => expect(tool.getAttribute("aria-pressed")).toBe("true"));
    fireEvent.keyDown(window, { key: "Escape" });
    // Nothing selected: still not left to macOS's web view, which would go back a page.
    expect(fireEvent.keyDown(window, { key: "Backspace" })).toBe(false);
    expect(executed).toEqual([]);
    fireEvent.focus(item);
    fireEvent.keyDown(item, { key: "Delete" });
    await waitFor(() =>
      expect(executed).toEqual([[{ type: "delete_board_elements", board_id: b.id, ids: [e.id] }]]),
    );
  });

  it("lists its frames and goes to one", async () => {
    const b = board();
    const frame = makeElement(b.id, "frame", { x: 2000, y: 0, w: 400, h: 300 }, "Zz", {
      text: "Week 1",
    });
    await renderApp(
      `/board/${b.id}`,
      { boards: [b] },
      { boardElements: async () => ({ elements: [frame], comments: [], head: 1 }) },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Frames 1" }));
    const panel = screen.getByRole("region", { name: "Frames" });
    const row = within(panel).getByRole("button", { name: /Week 1/ });
    fireEvent.click(row);
    await waitFor(() => expect(row.getAttribute("aria-current")).toBe("true"));
  });

  it("renames a frame from the selection's bar", async () => {
    const b = board();
    const frame = makeElement(b.id, "frame", { x: 0, y: 0, w: 400, h: 300 }, "Zz");
    const { executed } = await renderApp(
      `/board/${b.id}`,
      { boards: [b] },
      { boardElements: async () => ({ elements: [frame], comments: [], head: 1 }) },
    );
    await screen.findByRole("button", { name: "Frames 1" });
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    fireEvent.click(await screen.findByRole("button", { name: "Rename frame" }));
    const name = await screen.findByRole("textbox", { name: "Frame name" });
    fireEvent.change(name, { target: { value: "Week 1" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await waitFor(() => expect(JSON.stringify(executed)).toContain('"Week 1"'));
  });

  it("puts dropped images on the board in one step, and refuses other files", async () => {
    const b = board();
    const storeFile = async (path: string) => ({
      hash: "a".repeat(64),
      size: 9,
      name: path,
      mime: path.endsWith(".png") ? "image/png" : "text/plain",
      width: 200,
      height: 100,
    });
    const { executed } = await renderApp(
      `/board/${b.id}`,
      { boards: [b] },
      { files: { storeFile, url: () => "" } as unknown as FilesApi },
    );
    await screen.findByRole("toolbar", { name: "Board tools" });
    const host = document.querySelector("[data-file-drop]") as HTMLElement;
    dispatchFileDrop(host, ["one.png", "two.txt", "three.png"], [500, 400]);
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]?.map((c) => c.type)).toEqual([
      "create_attachment",
      "create_attachment",
      "add_board_elements",
    ]);
    const add = executed[0]?.[2];
    if (add?.type !== "add_board_elements") throw new Error("not added");
    expect(add.elements.map((e) => [e.kind, e.w, e.h])).toEqual([
      ["image", 200, 100],
      ["image", 200, 100],
    ]);
    expect(store.getState().lastError).toContain("two.txt is not an image");
  });

  it("offers the pen's colours while it is the tool, and remembers them", async () => {
    const b = board();
    await renderApp(`/board/${b.id}`, { boards: [b] });
    await screen.findByRole("toolbar", { name: "Board tools" });
    fireEvent.keyDown(window, { key: "p" });
    const pens = await screen.findByRole("toolbar", { name: "Pen" });
    fireEvent.click(within(pens).getByRole("button", { name: "Colour red" }));
    expect(localStorage.getItem("task-master.board-pens")).toContain('"color":"red"');
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("toolbar", { name: "Pen" })).toBeNull());
  });

  it("puts a task on the board from the search, and shows its changes", async () => {
    const b = board();
    const t = task({ title: "Water the garden" });
    const { executed } = await renderApp(`/board/${b.id}`, { boards: [b], tasks: [t] });
    fireEvent.click(await screen.findByRole("button", { name: "Task or note" }));
    const panel = screen.getByRole("region", { name: "Add a task or note" });
    fireEvent.change(within(panel).getByRole("textbox"), { target: { value: "garden" } });
    fireEvent.click(within(panel).getByRole("button", { name: /Water the garden/ }));
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]?.[0]).toMatchObject({
      type: "add_board_elements",
      elements: [{ kind: "task", ref_id: t.id }],
    });
    await screen.findByRole("button", { name: "Task: Water the garden" });
  });

  it("offers only the tasks of the project the board is attached to", async () => {
    const p = project({ name: "Garden" });
    const inside = project({ name: "Beds", parent_id: p.id });
    const other = project({ name: "House" });
    const b = board({ project_id: p.id });
    await renderApp(`/board/${b.id}`, {
      boards: [b],
      projects: [p, inside, other],
      tasks: [
        task({ title: "Water the garden", project_id: p.id }),
        task({ title: "Weed the beds", project_id: inside.id }),
        task({ title: "Paint the house", project_id: other.id }),
        task({ title: "Call the bank" }),
      ],
    });
    fireEvent.click(await screen.findByRole("button", { name: "Task or note" }));
    const panel = screen.getByRole("region", { name: "Add a task or note" });
    const listed = (name: RegExp) => within(panel).queryByRole("button", { name });
    expect(listed(/Water the garden/)).toBeTruthy();
    expect(listed(/Weed the beds/)).toBeTruthy();
    expect(listed(/Paint the house/)).toBeNull();
    expect(listed(/Call the bank/)).toBeNull();
  });

  it("opens a card's task beside the board, which then leaves its keys alone", async () => {
    const b = board();
    const t = task({ title: "Water the garden" });
    const e = makeElement(b.id, "task", { x: 10, y: 10, w: 260, h: 96 }, "a0", { ref_id: t.id });
    const { router, executed } = await renderApp(
      `/board/${b.id}`,
      { boards: [b], tasks: [t] },
      { boardElements: async () => ({ elements: [e], comments: [], head: 1 }) },
    );
    const item = await screen.findByRole("button", { name: "Task: Water the garden" });
    fireEvent.focus(item);
    fireEvent.click(await screen.findByRole("button", { name: "Open task" }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ task: t.id }));
    const close = await screen.findByRole("button", { name: /Close/ });
    fireEvent.keyDown(close, { key: "Delete" });
    expect(executed).toEqual([]);
  });

  it("makes tasks of the selected stickies with the board's project", async () => {
    const p = project({ name: "Garden" });
    const b = board({ project_id: p.id });
    const e = makeElement(b.id, "sticky", { x: 10, y: 10, w: 100, h: 100 }, "a0", { text: "Sow" });
    const { executed } = await renderApp(
      `/board/${b.id}`,
      { boards: [b], projects: [p] },
      { boardElements: async () => ({ elements: [e], comments: [], head: 1 }) },
    );
    fireEvent.focus(await screen.findByRole("button", { name: "Sticky note: Sow" }));
    fireEvent.click(await screen.findByRole("button", { name: "Make task" }));
    const dialog = await screen.findByRole("dialog", { name: "Make a task" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Make task" }));
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]?.[0]).toMatchObject({ task: { title: "Sow", project_id: p.id } });
    await screen.findByRole("button", { name: "Task: Sow" });
  });

  it("belongs to a project, which lists it and makes another", async () => {
    const p = project({ name: "Garden" });
    const b = board({ title: "Beds", project_id: p.id });
    const { router, executed } = await renderApp(`/board/${b.id}`, { boards: [b], projects: [p] });
    fireEvent.click(await screen.findByRole("button", { name: "Garden" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/project/${p.id}`));
    const section = await screen.findByRole("region", { name: "Boards" });
    expect(within(section).getByRole("link", { name: "Beds" })).toBeTruthy();
    fireEvent.click(within(section).getByRole("button", { name: "New board" }));
    await pick("Kanban sketch");
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]?.[0]).toMatchObject({
      type: "create_board_from_template",
      template: { built_in: "kanban" },
      board: { title: "Garden", owner: { project: p.id } },
    });
  });

  it("is listed on the note it shows", async () => {
    const b = board({ title: "Beds" });
    const n = note({ title: "Seeds" });
    await renderApp(
      `/note/${n.id}`,
      { boards: [b], notes: [n] },
      { boardsShowing: async () => [{ board_id: b.id, element_id: "e1" }] },
    );
    const section = await screen.findByRole("region", { name: "Boards" });
    const link = await within(section).findByRole("link", { name: "Beds" });
    expect(link.getAttribute("href")).toContain("element=e1");
  });

  it("remembers the view without being closed", async () => {
    const b = board();
    await renderApp(`/board/${b.id}`, { boards: [b] });
    fireEvent.click(await screen.findByRole("button", { name: "Zoom in" }));
    await waitFor(() =>
      expect(localStorage.getItem(`task-master.board-camera.${b.id}`)).toContain('"zoom":1.25'),
    );
  });

  it("says when the board is not there", async () => {
    await renderApp("/board/nope");
    expect(await screen.findByText(/Board not found/)).toBeTruthy();
  });

  it("closes the board when leaving", async () => {
    const b = board();
    const { router } = await renderApp(`/board/${b.id}`, { boards: [b] });
    await waitFor(() => expect(store.getState().board?.status).toBe("ready"));
    await router.navigate({ to: "/inbox", search: {} });
    await waitFor(() => expect(store.getState().board).toBeNull());
  });
});

describe("sharing to the team", () => {
  const p = project({ name: "Garden" });
  const t = task({ title: "Plant", project_id: p.id });
  const mine = board({ title: "Plans" });
  const card = makeElement(mine.id, "task", { x: 0, y: 0, w: 1, h: 1 }, "a0", { ref_id: t.id });
  const team = async () => snapshot();
  const answer = { batch_id: "s1", op_seq: 1 } as Changes;

  async function choose(row: string) {
    fireEvent.keyDown(await screen.findByRole("button", { name: `${row} actions` }), {
      key: "Enter",
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Share to team" }));
  }

  it("is not offered without a team, nor for the team's boards", async () => {
    await renderApp("/inbox", { boards: [mine] });
    await openSection();
    fireEvent.keyDown(await screen.findByRole("button", { name: "Plans actions" }), {
      key: "Enter",
    });
    await screen.findByRole("menuitem", { name: "Duplicate" });
    expect(screen.queryByRole("menuitem", { name: "Share to team" })).toBeNull();
    cleanup();
    await renderApp("/inbox", {}, { teamSnapshot: async () => snapshot({ boards: [mine] }) });
    fireEvent.keyDown(await screen.findByRole("button", { name: "Plans actions" }), {
      key: "Enter",
    });
    await screen.findByRole("menuitem", { name: "Duplicate" });
    expect(screen.queryByRole("menuitem", { name: "Share to team" })).toBeNull();
  });

  it("says what the team will read, and takes the chosen projects along", async () => {
    const calls: unknown[][] = [];
    await renderApp(
      "/inbox",
      { boards: [mine], projects: [p], tasks: [t] },
      {
        teamSnapshot: team,
        boardElements: async () => ({ elements: [card], comments: [], head: 1 }),
        shareBoard: async (...args) => {
          calls.push(args);
          return answer;
        },
      },
    );
    await openSection();
    await choose("Plans");
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/becomes a sticky the team can read/);
    expect(dialog.textContent).toContain("Plant");
    fireEvent.click(await within(dialog).findByRole("checkbox", { name: /Garden/ }));
    expect(dialog.textContent).not.toContain("becomes a sticky");
    fireEvent.click(within(dialog).getByRole("button", { name: "Share to team" }));
    await waitFor(() => expect(calls).toEqual([[mine.id, [p.id]]]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("asks before a project's boards go along, and not without any", async () => {
    const shared: string[] = [];
    const bare = project({ name: "Bare" });
    const owned = board({ title: "Beds", project_id: p.id });
    const diary = note({ title: "Diary" });
    const noteCard = makeElement(owned.id, "note", { x: 0, y: 0, w: 1, h: 1 }, "a0", {
      ref_id: diary.id,
    });
    await renderApp(
      "/inbox",
      { boards: [owned], projects: [p, bare], tasks: [t], notes: [diary] },
      {
        teamSnapshot: team,
        boardElements: async () => ({ elements: [noteCard], comments: [], head: 1 }),
        shareProject: async (id) => {
          shared.push(id);
          return answer;
        },
      },
    );
    await choose("Garden");
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/Diary/);
    expect(dialog.textContent).toContain("Beds");
    expect(shared).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shared).toEqual([]);

    await choose("Bare");
    await waitFor(() => expect(shared).toEqual([bare.id]));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("who else is on a board", () => {
  const ours = board({ title: "Ours" });
  const bob = {
    id: "bob",
    name: "Bob Stone",
    color: null,
    picture: null,
    role: "member" as const,
    created_at: 1,
    updated_at: 1,
  };
  const team = async () => snapshot({ boards: [ours], members: [{ ...bob, deleted_at: null }] });

  function fakeLive() {
    const calls: string[] = [];
    let handler: ((update: LiveUpdate) => void) | undefined;
    const api: LiveApi = {
      join: async (id) => {
        calls.push(`join ${id}`);
      },
      leave: async (id) => {
        calls.push(`leave ${id}`);
      },
      send: async () => {},
      onUpdate: async (h) => {
        handler = h;
        return () => {
          handler = undefined;
        };
      },
    };
    const roster = (...users: string[]) =>
      act(() =>
        handler?.({
          board_id: ours.id,
          event: {
            type: "roster",
            me: "pm",
            peers: [
              { peer: "pm", user: "me" },
              ...users.map((user) => ({ peer: `p-${user}`, user })),
            ],
          },
        }),
      );
    return { api, calls, roster };
  }

  it("joins a team board, shows who is there, and leaves", async () => {
    const { api, calls, roster } = fakeLive();
    const { router } = await renderApp(`/board/${ours.id}`, {}, { teamSnapshot: team, live: api });
    await waitFor(() => expect(calls).toEqual([`join ${ours.id}`]));
    expect(screen.queryByRole("list", { name: "On this board" })).toBeNull();
    roster("bob");
    const list = await screen.findByRole("list", { name: "On this board" });
    const avatar = within(list).getByRole("button", { name: "Bob Stone is on this board" });
    expect(avatar.textContent).toBe("BS");
    fireEvent.keyDown(avatar, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Follow" }));
    fireEvent.click(await screen.findByRole("button", { name: /Following Bob Stone/ }));
    await waitFor(() => expect(screen.queryByText(/Following/)).toBeNull());
    expect(screen.getByRole("button", { name: "Laser pointer" })).toBeTruthy();
    roster();
    expect(screen.queryByRole("list", { name: "On this board" })).toBeNull();
    await router.navigate({ to: "/inbox" });
    await waitFor(() => expect(calls).toEqual([`join ${ours.id}`, `leave ${ours.id}`]));
  });

  it("is not asked about a personal board", async () => {
    const { api, calls } = fakeLive();
    const mine = board({ title: "Mine" });
    await renderApp(`/board/${mine.id}`, { boards: [mine] }, { teamSnapshot: team, live: api });
    await screen.findByRole("toolbar", { name: "Board tools" });
    expect(calls).toEqual([]);
    expect(screen.queryByRole("button", { name: "Laser pointer" })).toBeNull();
  });
});

describe("comments on a board", () => {
  const ours = board({ title: "Ours" });
  const member = (id: string, name: string) => ({
    id,
    name,
    color: null,
    picture: null,
    role: "member" as const,
    created_at: 1,
    updated_at: 1,
    deleted_at: null,
  });
  const comment = (id: string, body: string, over: Partial<BoardComment> = {}): BoardComment => ({
    id,
    board_id: ours.id,
    element_id: null,
    x: 0,
    y: 0,
    parent_id: null,
    body,
    author_id: "bob",
    resolved_at: null,
    created_at: Date.now(),
    updated_at: 1,
    deleted_at: null,
    ...over,
  });
  const open = (comments: BoardComment[], path = `/board/${ours.id}`, execute?: Api["execute"]) =>
    renderApp(
      path,
      {},
      {
        teamSnapshot: async () =>
          snapshot({ boards: [ours], members: [member("bob", "Bob"), member("me", "Mia")] }),
        sync: {
          status: async () => ({ team: { name: "T", me: { id: "me", name: "Mia" } } }),
        } as unknown as NonNullable<Api["sync"]>,
        boardElements: async () => ({ elements: [], comments, head: 1 }),
        ...(execute && { execute }),
      },
    );

  it("lists open threads, and the resolved ones when asked", async () => {
    await open([
      comment("a", "Is this right?"),
      comment("b", "Yes", { parent_id: "a", author_id: "me" }),
      comment("c", "Old matter", { resolved_at: 5 }),
    ]);
    fireEvent.click(await screen.findByRole("button", { name: /^Comments 1/ }));
    const panel = screen.getByRole("region", { name: "Comments" });
    fireEvent.click(within(panel).getByRole("checkbox", { name: "Resolved" }));
    expect((within(panel).getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
  });

  it("opens the thread a notice names; answers, edits, resolves", async () => {
    const { executed } = await open(
      [
        comment("a", "@Mia, is this right?"),
        comment("b", "Mine", { parent_id: "a", author_id: "me" }),
      ],
      `/board/${ours.id}?thread=a`,
    );
    const card = await screen.findByRole("region", { name: "Thread" });
    expect(within(card).getByText("@Mia").tagName).toBe("SPAN");
    // Only one's own can be edited or deleted.
    expect(within(card).getAllByRole("button", { name: "Edit" })).toHaveLength(1);
    expect(within(card).queryByRole("button", { name: "Delete thread" })).toBeNull();

    const box = within(card).getByRole("textbox", { name: "Reply" });
    fireEvent.change(box, { target: { value: "It is" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await within(card).findByText("It is");
    expect((box as HTMLTextAreaElement).value).toBe("");
    await waitFor(() =>
      expect(executed[0]?.[0]).toMatchObject({
        type: "create_board_comment",
        comment: { parent_id: "a", body: "It is" },
      }),
    );
    fireEvent.click(within(card).getAllByRole("button", { name: "Edit" })[0] as HTMLElement);
    const edit = within(card).getByRole("textbox", { name: "Edit comment" });
    // One writes on at its end; then what is typed is the reply's, not the board's tools.
    expect((edit as HTMLTextAreaElement).selectionStart).toBe("Mine".length);
    fireEvent.change(edit, { target: { value: "Ours" } });
    fireEvent.keyDown(edit, { key: "Enter" });
    await within(card).findByText("Ours");
    expect(document.activeElement).toBe(box);
    fireEvent.click(within(card).getByRole("button", { name: "Resolve" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Thread" })).toBeNull());
    await waitFor(() =>
      expect(executed.at(-1)?.[0]).toEqual({
        type: "update_board_comment",
        id: "a",
        changes: [{ resolved: true }],
      }),
    );
    expect(screen.getByRole("button", { name: /^Comments 0/ })).toBeTruthy();
  });

  it("keeps a reply that was not sent, and gives back one that was refused", async () => {
    let refuse = false;
    await open([comment("a", "Hm")], `/board/${ours.id}?thread=a`, async (commands) => {
      if (refuse) return Promise.reject(new Error("no"));
      return { batch_id: String(commands.length), op_seq: 1 } as Changes;
    });
    const reply = async () =>
      (await screen.findByRole("textbox", { name: "Reply" })) as HTMLTextAreaElement;
    fireEvent.change(await reply(), { target: { value: "Let me think" } });
    fireEvent.keyDown(await reply(), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Thread" })).toBeNull());
    // Its pin: opened by the link, it is in the middle of the view (1000 x 800 here).
    const canvas = document.querySelector("canvas[data-layer=interaction]") as HTMLElement;
    const at = { clientX: 513, clientY: 387, button: 0, pointerId: 1 };
    fireEvent.pointerDown(canvas, at);
    expect((await reply()).value).toBe("Let me think");

    refuse = true;
    fireEvent.keyDown(await reply(), { key: "Enter" });
    await waitFor(() => expect(store.getState().lastError).toBe("no"));
    await waitFor(async () => expect((await reply()).value).toBe("Let me think"));
    // A click elsewhere closes it.
    fireEvent.pointerDown(canvas, { ...at, clientX: 300, clientY: 300 });
    expect(screen.queryByRole("region", { name: "Thread" })).toBeNull();
  });
});

describe("exporting a board", () => {
  const plans = board({ title: "Q4 Plans" });
  const sticky = (id: string, x: number, text: string) =>
    makeElement(plans.id, "sticky", { x, y: 0, w: 100, h: 100 }, "a0", { id, text });
  const open = async (elements: ReturnType<typeof sticky>[], path = `/board/${plans.id}`) => {
    await renderApp(
      path,
      { boards: [plans] },
      { boardElements: async () => ({ elements, comments: [], head: 1 }) },
    );
    fireEvent.keyDown(await screen.findByRole("button", { name: "Board options" }), {
      key: "Enter",
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Export as an image…" }));
    return screen.findByRole("dialog", { name: "Export as an image" });
  };

  it("saves what is selected as SVG", async () => {
    exported.path = "/tmp/plans";
    const frame = { ...sticky("a", 0, ""), kind: "frame" as const };
    const inside = { ...sticky("c", 0, "This one"), frame_id: "a" };
    // Its file is not on this device.
    const image = { ...inside, id: "d", kind: "image" as const, text: null, ref_id: "gone" };
    const list = [frame, inside, image, sticky("b", 500, "Not this")];
    const dialog = await open(list, `/board/${plans.id}?element=a`);
    expect(within(dialog).getByRole("combobox", { name: "What" }).textContent).toBe(
      "Selection (1)",
    );
    // 100 px, its border and 24 around, twice.
    expect(within(dialog).getByRole("status").textContent).toBe("300 × 300 px");
    fireEvent.keyDown(within(dialog).getByRole("combobox", { name: "Format" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "SVG" }));
    expect(within(dialog).queryByRole("button", { name: "Copy" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Embed fonts" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save…" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("status").textContent).toBe(
        "Saved the image to /tmp/plans.svg. One picture could not be read.",
      ),
    );
    expect(exported.asked).toMatch(/^q4-plans-\d{4}-\d\d-\d\d\.svg$/);
    const [path, svg] = exported.saved[0] ?? [];
    expect(path).toBe("/tmp/plans.svg");
    expect(svg).toContain("This one");
    expect(svg).not.toContain("Not this");
  });

  it("has nothing to save of an empty board", async () => {
    const dialog = await open([]);
    expect(within(dialog).getByRole("status").textContent).toContain("nothing on this board");
    expect(
      (within(dialog).getByRole("button", { name: "Save…" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("templates", () => {
  const plan = board({ title: "Plan" });
  const mine = board({ title: "Our retro", is_template: true, background: "grid" });

  it("are in the picker and not in the sidebar, and make a board", async () => {
    const { router, executed } = await renderApp("/inbox", { boards: [plan, mine] });
    await openSection();
    expect(within(sidebar()).getByText("Plan")).toBeTruthy();
    expect(within(sidebar()).queryByText("Our retro")).toBeNull();
    fireEvent.click(within(sidebar()).getByRole("button", { name: "New board" }));
    const dialog = await pick("Our retro");
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/board\//));
    expect(dialog.isConnected).toBe(false);
    expect(executed[0]?.[0]).toMatchObject({
      type: "create_board_from_template",
      template: { board: mine.id },
      board: { title: "Our retro" },
    });
    expect(Object.values(store.getState().boards).filter((b) => !b.is_template)).toHaveLength(2);
  });

  it("are made of a board, opened, and made a board again", async () => {
    const { router, executed } = await renderApp(`/board/${plan.id}`, { boards: [plan] });
    const menu = async (item: string) => {
      fireEvent.keyDown(await screen.findByRole("button", { name: "Board options" }), {
        key: "Enter",
      });
      fireEvent.click(await screen.findByRole("menuitem", { name: item }));
    };
    await menu("Save as template");
    await waitFor(() => expect(router.state.location.pathname).not.toBe(`/board/${plan.id}`));
    expect(executed[0]?.[0]).toMatchObject({
      type: "create_board_from_template",
      template: { board: plan.id },
      board: { title: "Plan", is_template: true },
    });
    const id = router.state.location.pathname.split("/").pop() ?? "";
    fireEvent.click(await screen.findByRole("button", { name: "New board from it" }));
    await waitFor(() => expect(executed[1]?.[0]).toMatchObject({ template: { board: id } }));
    await router.navigate({ to: "/board/$boardId", params: { boardId: id }, search: {} });
    await screen.findByText("Template");
    await menu("Make it a board");
    await waitFor(() => expect(store.getState().boards[id]?.is_template).toBe(false));
    expect(screen.queryByText("Template")).toBeNull();
  });

  it("are edited and deleted from the picker", async () => {
    const { router, executed } = await renderApp("/inbox", { boards: [plan, mine] });
    await openSection();
    fireEvent.click(within(sidebar()).getByRole("button", { name: "New board" }));
    await pick("Delete Our retro");
    await waitFor(() => expect(executed[0]?.[0]).toEqual({ type: "delete_board", id: mine.id }));
    await pick("Blank");
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/board\//));
  });

  it("of the team are offered for its boards", async () => {
    const theirs = board({ title: "Team retro", is_template: true });
    await renderApp(
      "/inbox",
      { boards: [mine] },
      { teamSnapshot: async () => snapshot({ boards: [theirs] }) },
    );
    newBoard({ space: "team" });
    const dialog = await screen.findByRole("dialog", { name: "New team board" });
    expect(within(dialog).getByRole("button", { name: "Team retro" })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Our retro" })).toBeNull();
    await pick("Edit Team retro");
    await screen.findByText("Template");
  });
});
