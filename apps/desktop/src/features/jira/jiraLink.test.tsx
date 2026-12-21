// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import type { Command, Task } from "../../lib/types";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeJira, jiraProject } from "../../test/fakeJira";
import { fakeParse, snapshot, task } from "../../test/fixtures";
import { pickOption } from "../../test/select";
import { JiraLink } from "./JiraLink";

async function renderWith(subject: Task, jira: ReturnType<typeof fakeJira>, opened: string[] = []) {
  const executed: Command[][] = [];
  const api: Api = {
    snapshot: async () => snapshot({ tasks: [subject] }),
    execute: async (commands) => {
      executed.push(commands);
      return {
        batch_id: "b",
        tasks: [],
        projects: [],
        epics: [],
        tags: [],
        views: [],
        statuses: [],
        attachments: [],
        time_blocks: [],
      } as never;
    },
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text) => fakeParse(text),
    onChanged: async () => () => {},
    jira: jira.api,
    files: {
      storeFile: async () => {
        throw new Error("not used");
      },
      storeData: async () => {
        throw new Error("not used");
      },
      open: async () => {},
      saveCopy: async () => false,
      openUrl: async (url) => {
        opened.push(url);
      },
      pickFiles: async () => [],
      url: (id) => id,
    },
  };
  const store = createTaskStore(api);
  await store.getState().hydrate();
  render(
    <StoreProvider store={store} api={api}>
      <JiraLink task={subject} />
    </StoreProvider>,
  );
  return { executed };
}

const connected = {
  connected: true,
  site: "https://acme.atlassian.net",
  email: "ada@acme.com",
  projects: [
    jiraProject({ id: "200", key: "OPS", name: "Operations" }),
    jiraProject({ synced: true }),
  ],
};

afterEach(cleanup);

describe("Jira on a task", () => {
  it("shows nothing without a connected site", async () => {
    await renderWith(task(), fakeJira());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("button", { name: /Jira/ })).toBeNull();
  });

  it("sends a task to a Jira project with an issue type", async () => {
    const subject = task({ id: "t-send" });
    const jira = fakeJira(connected);
    await renderWith(subject, jira);
    fireEvent.click(await screen.findByRole("button", { name: "Send to Jira" }));
    // Synced projects come first.
    const project = await screen.findByRole("combobox", { name: "Jira project" });
    expect(project.textContent).toContain("DATA · Data platform");
    await pickOption(project, "OPS · Operations");
    await waitFor(() => expect(jira.calls).toContain("types OPS"));
    await pickOption("Issue type", "Bug");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(jira.calls).toContain("send t-send OPS 10002"));
  });

  it("chooses the first project even when a later status call is slow", async () => {
    // The picker once loaded the status a second time and opened empty if clicked first.
    const jira = fakeJira(connected);
    const status = jira.api.status;
    let calls = 0;
    jira.api.status = async () => {
      calls += 1;
      if (calls > 1) await new Promise((r) => setTimeout(r, 30));
      return status();
    };
    await renderWith(task({ id: "t-slow" }), jira);
    fireEvent.click(await screen.findByRole("button", { name: "Send to Jira" }));
    const project = await screen.findByRole("combobox", { name: "Jira project" });
    expect(project.textContent).toContain("DATA · Data platform");
    await waitFor(() => expect(jira.calls).toContain("types DATA"));
  });

  it("filters a long project list and lists at most 100", async () => {
    const many = Array.from({ length: 150 }, (_, i) =>
      jiraProject({ id: String(1000 + i), key: `P${i}`, name: `Project ${i}` }),
    );
    const jira = fakeJira({ ...connected, projects: [...connected.projects, ...many] });
    await renderWith(task({ id: "t-many" }), jira);
    fireEvent.click(await screen.findByRole("button", { name: "Send to Jira" }));
    const project = await screen.findByRole("combobox", { name: "Jira project" });
    fireEvent.click(project);
    expect((await screen.findAllByRole("option")).length).toBe(100);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.change(screen.getByRole("textbox", { name: "Filter Jira projects" }), {
      target: { value: "project 149" },
    });
    await pickOption(project, "P149 · Project 149");
    await waitFor(() => expect(jira.calls).toContain("types P149"));
  });

  it("opens a linked issue in Jira and unlinks it", async () => {
    const subject = task({ id: "t-linked", jira_key: "DATA-7" });
    const opened: string[] = [];
    const { executed } = await renderWith(subject, fakeJira(connected), opened);
    const chip = await screen.findByRole("button", { name: /DATA-7/ });
    fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open in Jira" }));
    await waitFor(() => expect(opened).toEqual(["https://acme.atlassian.net/browse/DATA-7"]));

    fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Unlink from Jira" }));
    await waitFor(() =>
      expect(executed).toEqual([
        [{ type: "update_task", id: "t-linked", changes: [{ jira_key: null }] }],
      ]),
    );
  });

  it("is not offered on agent tasks", async () => {
    await renderWith(task({ owner: "agent" }), fakeJira(connected));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("button", { name: "Send to Jira" })).toBeNull();
  });
});
