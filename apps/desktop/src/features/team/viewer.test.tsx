// @vitest-environment jsdom
// What a viewer of the team sees (ADR 048): everything, with nothing to change but comments.
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import type { Changes, Command, MemberRole, SyncStatus } from "../../lib/types";
import { createAppRouter } from "../../router";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, note, project, snapshot, task } from "../../test/fixtures";

let executed: Command[] = [];

const person = (id: string, name: string, role: MemberRole) => ({
  id,
  name,
  role,
  color: null,
  picture: null,
  created_at: 0,
  updated_at: 0,
  deleted_at: null,
});

/** The app at a page, for someone with this role in the team "Platform". */
async function renderAs(role: MemberRole, path: string) {
  const mine = [task({ id: "p1", title: "Renew passport" })];
  const team = snapshot({
    projects: [project({ id: "tp", name: "Website" })],
    tasks: [
      task({ id: "t1", title: "Ship the API", project_id: "tp", description: "In two steps" }),
      task({ id: "t2", title: "Write the docs", project_id: "tp", parent_id: "t1" }),
    ],
    notes: [note({ id: "n1", title: "Q3 plan", body: "Grow" })],
    members: [person("me", "Cy", role), person("a", "Ada", "admin")],
  });
  const api = {
    snapshot: async () => snapshot({ tasks: mine }),
    teamSnapshot: async () => team,
    teamNotices: async () => [],
    execute: async (commands: Command[]) => {
      executed.push(...commands);
      return { batch_id: null, op_seq: null } as unknown as Changes;
    },
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text: string) => fakeParse(text),
    onChanged: async () => () => {},
    sync: {
      // The role the server said last: older than the member's row, which wins.
      status: async () =>
        ({
          team: { name: "Platform", me: { id: "me", name: "Cy", role: "member" } },
        }) as unknown as SyncStatus,
      onChanged: async () => () => {},
      shareLinks: async () => ({ links: [], errors: [] }),
    },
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

/** Whether a control answers: also off inside a fieldset that is. */
const off = (el: HTMLElement) => el.matches(":disabled");

afterEach(() => {
  cleanup();
  executed = [];
  localStorage.clear();
});

describe("a viewer", () => {
  it("reads a team task and comments on it, and changes nothing else", async () => {
    await renderAs("viewer", "/task/t1");
    expect(await screen.findByText(/You are a viewer in this team/)).toBeTruthy();
    expect(off(screen.getByLabelText("Title"))).toBe(true);
    for (const name of ["Status", "Project", "Assignee", "Due date"]) {
      expect(off(screen.getByLabelText(name)), name).toBe(true);
    }
    expect(off(screen.getByRole("checkbox", { name: "Mark done" }))).toBe(true);
    expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit description" })).toBeNull();
    fireEvent.click(screen.getByText("In two steps"));
    expect(document.querySelector(".cm-editor")).toBeNull();
    const subtasks = screen.getByRole("region", { name: "Subtasks" });
    expect(within(subtasks).getByText("Write the docs")).toBeTruthy();
    expect(within(subtasks).queryByPlaceholderText("Add subtask…")).toBeNull();
    // Their own plan for the day is theirs.
    expect(off(screen.getByRole("button", { name: "Add to Today" }))).toBe(false);

    fireEvent.change(screen.getByLabelText("New comment"), { target: { value: "Nice" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(executed.map((c) => c.type)).toEqual(["create_comment"]));
  });

  it("keeps their own tasks as they were", async () => {
    await renderAs("viewer", "/task/p1");
    expect(off(await screen.findByLabelText("Title"))).toBe(false);
    expect(screen.queryByText(/You are a viewer/)).toBeNull();
  });

  it("opens a team project with nothing to add or rename", async () => {
    await renderAs("viewer", "/project/tp");
    expect(await screen.findByText(/open a task to read it/)).toBeTruthy();
    expect(within(screen.getByRole("main")).queryByRole("button", { name: "New epic" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New epic in Website" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Rename Website" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add task to Website" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New platform" })).toBeNull();
    // Said beside the team's name.
    const section = await screen.findByRole("button", { name: /^Platform/ });
    expect(section.textContent).toContain("Viewer");
  });

  it("adds tasks of their own from a team project's page", async () => {
    await renderAs("viewer", "/project/tp");
    await screen.findByText(/open a task to read it/);
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).not.toContain("Website");
  });

  it("reads a team note", async () => {
    await renderAs("viewer", "/note/n1");
    expect(off(await screen.findByLabelText("Title"))).toBe(true);
    fireEvent.click(screen.getByText("Grow"));
    expect(document.querySelector(".cm-editor")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Delete note/ })).toBeNull();
  });
});

describe("a member", () => {
  it("edits the same task", async () => {
    await renderAs("member", "/task/t1");
    expect(off(await screen.findByLabelText("Title"))).toBe(false);
    expect(screen.getByRole("button", { name: "Edit description" })).toBeTruthy();
    expect(screen.queryByText(/You are a viewer/)).toBeNull();
  });

  it("adds epics and tasks to a team project", async () => {
    await renderAs("member", "/project/tp");
    const main = within(await screen.findByRole("main"));
    expect(await main.findByRole("button", { name: "New epic" })).toBeTruthy();
    expect(screen.queryByText(/open a task to read it/)).toBeNull();
    const section = await screen.findByRole("button", { name: /^Platform/ });
    expect(section.textContent).not.toContain("Viewer");
  });
});
