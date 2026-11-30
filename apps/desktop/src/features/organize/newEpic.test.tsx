// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import { useSidebarLayout } from "../../lib/sidebarLayout";
import { setTimers } from "../../lib/timer";
import type { Changes, Command } from "../../lib/types";
import { createAppRouter } from "../../router";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, project, snapshot, task } from "../../test/fixtures";

const homelab = project({ name: "Homelab" });
const work = task({ title: "Fix the rack" });

async function renderApp(path: string) {
  const executed: Command[][] = [];
  const api = {
    snapshot: async () => snapshot({ projects: [homelab], tasks: [work] }),
    execute: async (commands: Command[]) => {
      executed.push(commands);
      return {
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
      } as Changes;
    },
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text: string) => fakeParse(text),
    onChanged: async () => () => {},
  } as Api;
  const store = createTaskStore(api);
  await store.getState().hydrate();
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <StoreProvider store={store} api={api}>
      <RouterProvider router={router} />
    </StoreProvider>,
  );
  await screen.findByRole("navigation", { name: "Sidebar" });
  return { executed, router };
}

afterEach(() => {
  cleanup();
  setTimers([]);
  localStorage.clear();
  useSidebarLayout.getState().reset();
});

describe("a new epic from a project", () => {
  it("is created in the project and opened, from the project's page", async () => {
    const { executed, router } = await renderApp(`/project/${homelab.id}`);
    const trigger = await screen.findByTitle("Create an epic in Homelab");
    fireEvent.click(trigger);
    const name = screen.getByRole("textbox", { name: "Epic name" });
    fireEvent.change(name, { target: { value: "Cabling" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]?.[0]).toMatchObject({
      type: "create_epic",
      epic: { name: "Cabling", project_id: homelab.id },
    });
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/epic\//));
  });

  it("is created from the sidebar's project menu", async () => {
    const { executed, router } = await renderApp("/inbox");
    const nav = screen.getByRole("navigation", { name: "Sidebar" });
    fireEvent.contextMenu(within(nav).getByRole("link", { name: /Homelab/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "New epic" }));
    const name = await screen.findByPlaceholderText("New epic in Homelab");
    // The closing menu leaves the field its focus.
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value: "Backups" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]?.[0]).toMatchObject({
      type: "create_epic",
      epic: { name: "Backups", project_id: homelab.id },
    });
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/epic\//));
  });
});

describe("the timers' place in the sidebar", () => {
  it("is the bottom, or under New task when chosen in Settings", async () => {
    setTimers([{ task_id: work.id, started_at: Date.now() }]);
    await renderApp("/settings#sidebar");
    const nav = screen.getByRole("navigation", { name: "Sidebar" });
    const timers = () => within(nav).getByRole("region", { name: "Timers" });
    const settings = within(nav).getByRole("link", { name: /Settings/ });
    const inbox = within(nav).getByRole("link", { name: /Inbox/ });
    const precedes = (a: Node, b: Node) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(precedes(inbox, timers())).toBe(true);
    expect(precedes(timers(), settings)).toBe(true);
    fireEvent.click(
      await screen.findByRole("checkbox", { name: /Show running timers at the top/ }),
    );
    expect(precedes(timers(), inbox)).toBe(true);
    expect(precedes(within(nav).getByRole("button", { name: /New task/ }), timers())).toBe(true);
    expect(localStorage.getItem("task-master.sidebar-layout")).toContain('"timers":"top"');
  });
});
