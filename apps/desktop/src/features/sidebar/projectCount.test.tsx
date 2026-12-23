// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import { useSidebarLayout } from "../../lib/sidebarLayout";
import type { Tag } from "../../lib/types";
import { createAppRouter } from "../../router";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, project, STATUS, snapshot, statuses, task } from "../../test/fixtures";

const tag: Tag = {
  id: "g1",
  name: "bug",
  color: null,
  created_at: 1,
  updated_at: 1,
  deleted_at: null,
};
const status = (id: string) => {
  const found = statuses.find((s) => s.id === id);
  if (!found) throw new Error(`no status ${id}`);
  return found;
};

async function renderAt(path: string) {
  const inSite = (over: Parameters<typeof task>[0]) => task({ project_id: "p1", ...over });
  const api = {
    snapshot: async () =>
      snapshot({
        // A project's own To do column counts as To do: the category decides, not the column.
        statuses: [...statuses, { ...status(STATUS.todo), id: "own", project_id: "p1" }],
        projects: [
          project({ id: "p1", name: "Website" }),
          project({ id: "p2", name: "Shop", parent_id: "p1" }),
        ],
        tags: [tag],
        tasks: [
          inSite({ status_id: STATUS.backlog }),
          inSite({ status_id: STATUS.todo, tag_ids: [tag.id] }),
          inSite({ status_id: "own" }),
          inSite({ status_id: STATUS.inProgress }),
          inSite({ status_id: STATUS.done, tag_ids: [tag.id] }),
          inSite({ status_id: STATUS.cancelled }),
          inSite({ status_id: STATUS.todo, owner: "agent" }),
          task({ project_id: "p2", status_id: STATUS.done }),
          task({ title: "Loose" }),
        ],
      }),
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text: string) => fakeParse(text),
    onChanged: async () => () => {},
  } as unknown as Api;
  localStorage.setItem("task-master.sidebar-sections", JSON.stringify({ tags: true }));
  const store = createTaskStore(api);
  await store.getState().hydrate();
  render(
    <StoreProvider store={store} api={api}>
      <RouterProvider router={createAppRouter(createMemoryHistory({ initialEntries: [path] }))} />
    </StoreProvider>,
  );
  const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
  /** What a row reads, without its name: its number, or nothing. */
  const number = (href: string, name: string) => {
    const link = sidebar.querySelector(`a[href="${href}"]`);
    const row = href.startsWith("/project/") ? link?.parentElement : link;
    return row?.textContent?.replace(name, "");
  };
  return {
    website: () => number("/project/p1", "Website"),
    shop: () => number("/project/p2", "Shop"),
    inbox: () => number("/inbox", "Inbox"),
    tag: () => number("/tag/g1", "bug"),
  };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  useSidebarLayout.getState().reset();
});

it("shows the chosen number next to projects, and leaves the other rows alone", async () => {
  const rows = await renderAt("/today");
  const choose = (c: "all" | "open" | "todo" | "none") =>
    act(() => useSidebarLayout.getState().setProjectCount(c));
  expect(rows.website()).toBe("4");
  expect(rows.shop()).toBe("");
  choose("all"); // Website also counts Shop's.
  expect(rows.website()).toBe("6");
  expect(rows.shop()).toBe("1");
  choose("todo");
  expect(rows.website()).toBe("2");
  choose("none");
  expect(rows.website()).toBe("");
  expect(rows.inbox()).toBe("1");
  expect(rows.tag()).toBe("1");
});

it("is chosen in Settings → Sidebar", async () => {
  const rows = await renderAt("/settings#sidebar");
  const group = await screen.findByRole("radiogroup", { name: "Project numbers" });
  expect((within(group).getByLabelText("Open tasks") as HTMLInputElement).checked).toBe(true);
  fireEvent.click(within(group).getByLabelText("To do only"));
  expect(rows.website()).toBe("2");
});
