// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import type { Epic, Snapshot } from "../../lib/types";
import { createAppRouter } from "../../router";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, project, STATUS, snapshot, task } from "../../test/fixtures";

const epic = (id: string, project_id: string | null, state: Epic["state"] = "active"): Epic => ({
  id,
  project_id,
  name: id,
  description: null,
  target_date: null,
  state,
  color: null,
  icon: null,
  rank: id,
  created_at: 1,
  updated_at: 1,
  deleted_at: null,
});

const data = snapshot({
  projects: [project({ id: "garden", name: "Garden" }), project({ id: "house", name: "House" })],
  epics: [
    epic("Spring planting", "garden"),
    epic("Move out", null),
    epic("Old fence", "garden", "done"),
  ],
  tasks: [
    task({ epic_id: "Move out", project_id: "house" }),
    task({ epic_id: "Move out", project_id: "garden", status_id: STATUS.done }),
    task({ epic_id: "Spring planting", project_id: "garden" }),
  ],
});

async function open(path: string, snap: Snapshot = data) {
  const api = {
    snapshot: async () => snap,
    teamNotices: async () => [],
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text: string) => fakeParse(text),
    onChanged: async () => () => {},
  } as unknown as Api;
  const store = createTaskStore(api);
  await store.getState().hydrate();
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <StoreProvider store={store} api={api}>
      <RouterProvider router={router} />
    </StoreProvider>,
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("the Epics page", () => {
  it("lists epics across projects first, then by home project, finished ones folded", async () => {
    await open("/epics");
    const main = (await screen.findByRole("heading", { name: /Epics/, level: 1 })).closest(
      "div.overflow-y-auto",
    ) as HTMLElement;
    const headings = within(main)
      .getAllByRole("heading", { level: 2 })
      .map((h) => h.textContent);
    expect(headings).toEqual(["Across projects1", "Garden1"]);
    expect(within(main).getByText("Tasks in House (1), Garden (1)")).toBeTruthy();
    expect(within(main).queryByText("Old fence")).toBeNull();

    fireEvent.click(within(main).getByRole("button", { name: "Done & dropped (1)" }));
    expect(await within(main).findByText("Old fence")).toBeTruthy();
  });
});

describe("a project page's epics", () => {
  it("shows the epics it is home to and the ones across projects with tasks in it", async () => {
    await open("/project/house");
    const section = await screen.findByRole("region", { name: "Epics" });
    expect(within(section).getByText("Move out")).toBeTruthy();
    expect(within(section).queryByText("Spring planting")).toBeNull();

    cleanup();
    await open("/project/garden");
    const garden = await screen.findByRole("region", { name: "Epics" });
    expect(within(garden).getByText("Spring planting")).toBeTruthy();
    expect(within(garden).getByText("Move out")).toBeTruthy();
    expect(within(garden).queryByText("Old fence")).toBeNull();
  });
});
