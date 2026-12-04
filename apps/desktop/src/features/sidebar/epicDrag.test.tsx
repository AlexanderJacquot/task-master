// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import { useSidebarLayout } from "../../lib/sidebarLayout";
import type { Changes, Command, Epic } from "../../lib/types";
import { createAppRouter } from "../../router";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, project, snapshot } from "../../test/fixtures";
import { EPIC_DROP_ATTR } from "./epicDrag";

const homelab = project({ name: "Homelab" });
const garden = project({ name: "Garden" });
const epic = (id: string, name: string, project_id: string | null): Epic => ({
  id,
  project_id,
  name,
  description: null,
  target_date: null,
  state: "active",
  color: null,
  icon: null,
  rank: id,
  created_at: 1,
  updated_at: 1,
  deleted_at: null,
});
const cabling = epic("e1", "Cabling", null);
const backups = epic("e2", "Backups", homelab.id);

async function renderApp() {
  const executed: Command[][] = [];
  const api = {
    snapshot: async () => snapshot({ projects: [homelab, garden], epics: [cabling, backups] }),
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
  const router = createAppRouter(createMemoryHistory({ initialEntries: ["/inbox"] }));
  render(
    <StoreProvider store={store} api={api}>
      <RouterProvider router={router} />
    </StoreProvider>,
  );
  const nav = await screen.findByRole("navigation", { name: "Sidebar" });
  fireEvent.click(within(nav).getByRole("button", { name: /^Epics/ }));
  return { executed, store, nav };
}

/** A pointer event as dnd-kit's sensor reads it (jsdom has no PointerEvent). */
function pointer(target: Element | Document, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperty(event, "isPrimary", { value: true });
  fireEvent(target, event);
}

/** Drags `row` and lets go with the pointer over `over` (jsdom has no layout to hit). */
async function drag(
  row: Element,
  over: Element,
  dropped: () => void = () => {},
  hovering: () => void = () => {},
) {
  document.elementsFromPoint = () => [over];
  await act(async () => pointer(row, "pointerdown", 0, 0));
  await act(async () => pointer(document, "pointermove", 0, 20));
  await act(async () => pointer(document, "pointermove", 0, 40));
  hovering();
  await act(async () => pointer(document, "pointerup", 0, 40));
  dropped();
  // dnd-kit swallows clicks for 50 ms after a drag; the next test's must get through.
  await act(() => new Promise((done) => setTimeout(done, 60)));
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "elementsFromPoint");
  localStorage.clear();
  useSidebarLayout.getState().reset();
});

describe("dragging an epic in the sidebar", () => {
  it("onto a project row makes that project its home", async () => {
    const { executed, nav } = await renderApp();
    const row = within(nav).getByRole("link", { name: /Cabling/ });
    await drag(row, within(nav).getByRole("link", { name: "Garden" }));
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]).toEqual([
      { type: "update_epic", id: cabling.id, changes: [{ project_id: garden.id }] },
    ]);
  });

  it("onto a project's folder under Epics moves it into the folder", async () => {
    const { executed, store, nav } = await renderApp();
    const folder = within(nav).getByRole("button", { name: /Homelab/, expanded: true });
    const rowOfHomelab = within(nav).getByRole("link", { name: "Homelab" }).parentElement;
    let lit: boolean[] = [];
    await drag(within(nav).getByRole("link", { name: /Cabling/ }), folder, undefined, () => {
      // Only the target under the pointer lights up, not the project's other one.
      lit = [folder.closest(`[${EPIC_DROP_ATTR}]`), rowOfHomelab].map(
        (e) => e?.className.includes("ring-2") ?? false,
      );
    });
    expect(lit).toEqual([true, false]);
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(store.getState().epics[cabling.id]?.project_id).toBe(homelab.id);
    expect(folder.parentElement?.parentElement?.textContent).toContain("Cabling");
  });

  it("onto its own home changes nothing", async () => {
    const { executed, nav } = await renderApp();
    const own = within(nav).getByRole("link", { name: "Homelab" });
    const row = within(nav).getByRole("link", { name: /Backups/ });
    let followed = true;
    await drag(row, own, () => {
      // The click a browser sends after a drop: the epic's link must not follow it.
      followed = fireEvent.click(row);
    });
    expect(followed).toBe(false);
    expect(own.closest(`[${EPIC_DROP_ATTR}]`)).toBeNull();
    expect(executed).toHaveLength(0);
  });
});
