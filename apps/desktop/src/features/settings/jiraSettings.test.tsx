// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import type { JiraStatus } from "../../lib/types";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeJira, jiraProject } from "../../test/fakeJira";
import { fakeParse, project, STATUS, snapshot } from "../../test/fixtures";
import { pickOption } from "../../test/select";
import { JiraSettings } from "./JiraSettings";

const clientX = project({ id: "p-x", name: "Client X" });

async function renderWith(jira: ReturnType<typeof fakeJira>) {
  const api: Api = {
    snapshot: async () => snapshot({ projects: [clientX] }),
    execute: async () => {
      throw new Error("not used");
    },
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text) => fakeParse(text),
    onChanged: async () => () => {},
    jira: jira.api,
  };
  const store = createTaskStore(api);
  await store.getState().hydrate();
  render(
    <StoreProvider store={store} api={api}>
      <JiraSettings />
    </StoreProvider>,
  );
}

const connected: Partial<JiraStatus> = {
  connected: true,
  site: "https://acme.atlassian.net",
  email: "ada@acme.com",
  display_name: "Ada",
  last_sync_at: Date.now() - 60_000,
  last_report: {
    imported: 3,
    pulled: 1,
    pushed: 2,
    relinked: 0,
    warnings: ["DATA-4: no transition in Jira leads to Waiting"],
  },
  projects: [
    jiraProject({ synced: true, target_project_id: "p-x", pulled_at: 1 }),
    jiraProject({ id: "200", key: "OPS", name: "Operations" }),
    jiraProject({ id: "300", key: "WEB", name: "Website" }),
  ],
  statuses: [
    {
      id: "7",
      name: "Code Review",
      category: "indeterminate",
      status_id: null,
      effective_id: STATUS.inProgress,
    },
  ],
};

afterEach(cleanup);

describe("Jira settings", () => {
  it("explains which fields sync and which way, before connecting too", async () => {
    await renderWith(fakeJira());
    const table = await screen.findByRole("table");
    const row = (name: string) =>
      within(table).getByRole("row", { name: new RegExp(`^${name}\\b`) }).textContent;
    expect(row("Title")).toContain("Summary");
    expect(row("Title")).toContain("both ways");
    expect(row("Tags")).toContain("Labels");
    expect(row("Tags")).toContain("from Jira");
    expect(screen.getByText(/Not synced: comments/)).toBeTruthy();
  });

  it("connects with a site, an email and an API token", async () => {
    const jira = fakeJira();
    await renderWith(jira);
    const connect = await screen.findByRole("button", { name: "Connect Jira" });
    expect(connect).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByPlaceholderText("acme.atlassian.net"), {
      target: { value: "acme.atlassian.net" },
    });
    fireEvent.change(screen.getByPlaceholderText("you@company.com"), {
      target: { value: "ada@acme.com" },
    });
    fireEvent.change(screen.getByLabelText("API token"), { target: { value: "tok" } });
    fireEvent.click(connect);
    await waitFor(() =>
      expect(jira.calls).toEqual(["connect acme.atlassian.net ada@acme.com tok"]),
    );
    expect((await screen.findByRole("status")).textContent).toContain(
      "Connected to acme.atlassian.net as Ada (ada@acme.com)",
    );
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
  });

  it("shows the last sync, its warnings, and sets the interval", async () => {
    const jira = fakeJira(connected);
    await renderWith(jira);
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("3 imported, 1 updated from Jira, 2 sent to Jira");
    expect(screen.getByText("1 change could not be made")).toBeTruthy();
    await pickOption("How often to sync", "Every hour");
    await waitFor(() => expect(jira.calls).toContain("interval 60"));
    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect(jira.calls).toContain("sync"));
  });

  it("ticks a project and chooses which issues come in and where", async () => {
    const jira = fakeJira(connected);
    await renderWith(jira);
    const synced = await screen.findByRole("list", { name: "Synced Jira projects" });
    expect(within(synced).getByText("Data platform")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Project for DATA" }).textContent).toContain(
      "Client X",
    );

    // Others are found by key or name.
    fireEvent.change(screen.getByRole("textbox", { name: "Find a Jira project" }), {
      target: { value: "web" },
    });
    const others = screen.getByRole("list", { name: "Other Jira projects" });
    await waitFor(() => expect(within(others).queryByText("Operations")).toBeNull());
    fireEvent.click(within(others).getByRole("checkbox", { name: "Sync WEB" }));
    await waitFor(() =>
      expect(jira.calls).toContain(
        `project 300 ${JSON.stringify({ synced: true, scope: "mine", target_project_id: null, target_epic_id: null })}`,
      ),
    );

    await pickOption("Which issues of DATA", "All issues");
    await waitFor(() =>
      expect(jira.calls.at(-1)).toBe(
        `project 100 ${JSON.stringify({ synced: true, scope: "all", target_project_id: "p-x", target_epic_id: null })}`,
      ),
    );
    await pickOption("Project for DATA", "Inbox");
    await waitFor(() => expect(jira.calls.at(-1)).toContain('"target_project_id":null'));
  });

  it("maps a Jira status to one of ours", async () => {
    const jira = fakeJira(connected);
    await renderWith(jira);
    const select = await screen.findByRole("combobox", { name: "Status for Code Review" });
    expect(select.textContent).toContain("Automatic (In progress)");
    await pickOption(select, "Waiting");
    await waitFor(() => expect(jira.calls).toContain(`status 7 ${STATUS.waiting}`));
  });
});
