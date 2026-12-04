// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import type { Epic } from "../../lib/types";
import { createAppRouter } from "../../router";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, project, snapshot } from "../../test/fixtures";

const epic = (id: string, project_id: string | null): Epic => ({
  id,
  project_id,
  name: id,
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

const personal = snapshot({
  projects: [
    project({ id: "garden", name: "Garden" }),
    project({ id: "shed", name: "Old shed", archived_at: 1 }),
    project({ id: "attic", name: "Attic", archived_at: 1 }),
  ],
  epics: [epic("beds", "shed")],
});
const team = snapshot({
  projects: [project({ id: "platform", name: "Platform" })],
  epics: [epic("api", null)],
});

/** The names the epic page's Home project picker offers. */
async function offered(epicId: string) {
  const api = {
    snapshot: async () => personal,
    teamSnapshot: async () => team,
    teamNotices: async () => [],
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text: string) => fakeParse(text),
    onChanged: async () => () => {},
  } as unknown as Api;
  const store = createTaskStore(api);
  await store.getState().hydrate();
  const router = createAppRouter(createMemoryHistory({ initialEntries: [`/epic/${epicId}`] }));
  render(
    <StoreProvider store={store} api={api}>
      <RouterProvider router={router} />
    </StoreProvider>,
  );
  fireEvent.keyDown(await screen.findByRole("combobox", { name: "Home project" }), {
    key: "Enter",
  });
  return (await screen.findAllByRole("option")).map((o) => o.textContent);
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("the epic page's Home project picker", () => {
  it("offers a personal epic personal projects only, its archived home included", async () => {
    expect((await offered("beds")).sort()).toEqual(["Garden", "No home project", "Old shed"]);
  });

  it("offers a team epic team projects only", async () => {
    expect((await offered("api")).sort()).toEqual(["No home project", "Platform"]);
  });
});
