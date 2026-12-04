// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import { useSidebarLayout } from "../../lib/sidebarLayout";
import type { Changes, Command, Epic, Tag, View } from "../../lib/types";
import { createAppRouter } from "../../router";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, project, snapshot, task } from "../../test/fixtures";

const stamps = { created_at: 1, updated_at: 1, deleted_at: null };
const home = project({ id: "p1", name: "Website" });
const epic: Epic = {
  id: "e1",
  project_id: null,
  name: "Launch",
  description: null,
  target_date: null,
  state: "active",
  color: null,
  icon: null,
  rank: "a0",
  ...stamps,
};
const tag: Tag = { id: "g1", name: "bug", color: null, ...stamps };
const view: View = {
  id: "v1",
  name: "Urgent",
  spec: { scope: { kind: "all" } } as View["spec"],
  rank: "a0",
  ...stamps,
};

async function renderAt(path: string) {
  const executed: Command[][] = [];
  const empty = async () => null;
  const api = {
    snapshot: async () =>
      snapshot({
        tasks: [task({ id: "t1", title: "Crash on save", tag_ids: [tag.id] })],
        projects: [home],
        epics: [epic],
        tags: [tag],
        views: [view],
      }),
    execute: async (commands: Command[]) => {
      executed.push(commands);
      return {
        batch_id: `b${executed.length}`,
        op_seq: executed.length,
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
      } as Changes;
    },
    undo: empty,
    redo: empty,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text: string) => fakeParse(text),
    onChanged: async () => () => {},
  } as unknown as Api;
  localStorage.setItem(
    "task-master.sidebar-sections",
    JSON.stringify({ tags: true, epics: true, views: true }),
  );
  const store = createTaskStore(api);
  await store.getState().hydrate();
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <StoreProvider store={store} api={api}>
      <RouterProvider router={router} />
    </StoreProvider>,
  );
  const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
  return { executed, store, router, sidebar: within(sidebar), nav: sidebar };
}

async function rightClick(el: Element) {
  fireEvent.contextMenu(el);
  const menu = await screen.findByRole("menu");
  return {
    menu,
    labels: () =>
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent || i.getAttribute("aria-label")),
    choose: (name: string) => fireEvent.click(within(menu).getByRole("menuitem", { name })),
  };
}

async function typeName(placeholder: string, value: string) {
  const input = await screen.findByPlaceholderText(placeholder);
  // The closing menu gives focus back a tick later; the field must still be there.
  await new Promise((r) => setTimeout(r, 20));
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  useSidebarLayout.getState().reset();
});

describe("right-click in the sidebar", () => {
  it("renames an epic in place", async () => {
    const { executed, sidebar } = await renderAt("/inbox");
    (await rightClick(sidebar.getByRole("link", { name: /Launch/ }))).choose("Rename");
    await typeName("Epic name", "Launch week");
    await waitFor(() =>
      expect(executed).toEqual([
        [{ type: "update_epic", id: "e1", changes: [{ name: "Launch week" }] }],
      ]),
    );
  });

  it("changes an epic's state", async () => {
    const { executed, sidebar } = await renderAt("/inbox");
    (await rightClick(sidebar.getByRole("link", { name: /Launch/ }))).choose("Mark done");
    await waitFor(() =>
      expect(executed).toEqual([[{ type: "update_epic", id: "e1", changes: [{ state: "done" }] }]]),
    );
  });

  it("deletes an epic and leaves its page", async () => {
    const { executed, sidebar, router } = await renderAt("/epic/e1");
    (await rightClick(sidebar.getByRole("link", { name: /Launch/ }))).choose("Delete epic");
    await waitFor(() => expect(executed).toEqual([[{ type: "delete_epic", id: "e1" }]]));
    await waitFor(() => expect(router.state.location.pathname).toBe("/inbox"));
  });

  it("renames, then deletes, a saved view", async () => {
    const { executed, sidebar } = await renderAt("/inbox");
    (await rightClick(sidebar.getByRole("link", { name: "Urgent" }))).choose("Rename");
    await typeName("View name", "Hot");
    await waitFor(() => expect(sidebar.getByRole("link", { name: "Hot" })).toBeTruthy());
    (await rightClick(sidebar.getByRole("link", { name: "Hot" }))).choose("Delete view");
    await waitFor(() =>
      expect(executed).toEqual([
        [{ type: "update_view", id: "v1", changes: [{ name: "Hot" }] }],
        [{ type: "delete_view", id: "v1" }],
      ]),
    );
  });

  it("renames a tag, without its leading #", async () => {
    const { executed, sidebar, store } = await renderAt("/inbox");
    (await rightClick(sidebar.getByRole("link", { name: /^bug/ }))).choose("Rename");
    await typeName("Tag name", "#defect");
    await waitFor(() =>
      expect(executed).toEqual([[{ type: "update_tag", id: "g1", changes: [{ name: "defect" }] }]]),
    );
    expect(store.getState().tags.g1?.name).toBe("defect");
  });

  it("adds a task with a tag", async () => {
    const { sidebar } = await renderAt("/inbox");
    (await rightClick(sidebar.getByRole("link", { name: /^bug/ }))).choose("New task");
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("hides a page link", async () => {
    const { sidebar } = await renderAt("/inbox");
    const menu = await rightClick(sidebar.getByRole("link", { name: /^Calendar/ }));
    expect(menu.labels()).toEqual([
      "Open",
      "Move up",
      "Move down",
      "Hide from sidebar",
      "Customize sidebar…",
    ]);
    menu.choose("Hide from sidebar");
    await waitFor(() => expect(sidebar.queryByRole("link", { name: /^Calendar/ })).toBeNull());
  });

  it("offers a new item on a section header", async () => {
    const { sidebar } = await renderAt("/inbox");
    (await rightClick(sidebar.getByRole("button", { name: /^Epics/ }))).choose("New epic");
    await typeName("Epic name", "Docs");
  });

  it("has a menu of its own on empty space, and only the closest one opens", async () => {
    const { nav, sidebar } = await renderAt("/inbox");
    const general = await rightClick(nav);
    expect(general.labels()).toContain("Collapse sidebar");
    fireEvent.keyDown(general.menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    fireEvent.contextMenu(sidebar.getByRole("link", { name: "Urgent" }));
    await screen.findByRole("menu");
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(screen.queryByRole("menuitem", { name: "Collapse sidebar" })).toBeNull();
  });

  it("leaves a name field its own menu", async () => {
    const { sidebar } = await renderAt("/inbox");
    (await rightClick(sidebar.getByRole("link", { name: "Urgent" }))).choose("Rename");
    const input = await screen.findByPlaceholderText("View name");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    // Not prevented: the webview shows cut and paste.
    expect(fireEvent.contextMenu(input)).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("works in the collapsed rail", async () => {
    localStorage.setItem("task-master.sidebar-collapsed", "1");
    const { sidebar, router } = await renderAt("/inbox");
    const menu = await rightClick(sidebar.getByRole("link", { name: /^Website/ }));
    expect(menu.labels()).toEqual(["Open", "New task", "Metrics", "Archive", "Delete"]);
    menu.choose("Open");
    await waitFor(() => expect(router.state.location.pathname).toBe("/project/p1"));
  });
});
