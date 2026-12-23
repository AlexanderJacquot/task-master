// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import type { Changes, Command, Epic } from "../../lib/types";
import type { NewTaskInput } from "../../store/actions";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, project, snapshot } from "../../test/fixtures";
import { CaptureBox } from "./CaptureBox";

const homelab = project({ name: "Homelab" });
const garden = project({ name: "Garden" });
const epicOf = (id: string, name: string, project_id: string | null): Epic => ({
  id,
  project_id,
  name,
  description: null,
  target_date: null,
  state: "active",
  color: null,
  icon: null,
  rank: `a${id}`,
  created_at: 1,
  updated_at: 1,
  deleted_at: null,
});
const epics = [
  epicOf("1", "Cabling", homelab.id),
  epicOf("2", "Beds", garden.id),
  epicOf("3", "Someday", null),
];
const snap = { projects: [homelab, garden], epics };

async function renderBox(defaults?: Omit<NewTaskInput, "title">) {
  const executed: Command[][] = [];
  const api = {
    snapshot: async () => snapshot(snap),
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
    parseCapture: async (text: string) => fakeParse(text, snap),
    onChanged: async () => () => {},
  } as Api;
  const store = createTaskStore(api);
  await store.getState().hydrate();
  render(
    <StoreProvider store={store} api={api}>
      <CaptureBox variant="window" defaults={defaults} />
    </StoreProvider>,
  );
  return { executed };
}

const pill = (name: RegExp) => screen.getByRole("button", { name });
const choices = () => screen.getAllByRole("option").map((o) => o.textContent);

async function pickFrom(name: RegExp, option: string) {
  fireEvent.click(pill(name));
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

async function save(text: string) {
  const input = screen.getByRole("textbox", { name: "New task" });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
}

afterEach(cleanup);

describe("the project and epic pickers of quick capture", () => {
  it("save what was picked", async () => {
    const { executed } = await renderBox();
    await pickFrom(/^Project: Inbox/, "Homelab");
    fireEvent.click(pill(/^Epic: No epic/));
    // The project's epics and the loose ones.
    expect(choices()).toEqual(["No epic", "Cabling", "Someday"]);
    fireEvent.click(screen.getByRole("option", { name: "Cabling" }));
    await save("Wire it");
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]?.[0]).toMatchObject({
      type: "create_task",
      task: { title: "Wire it", project_id: homelab.id, epic_id: "1" },
    });
    // The next task starts from the defaults again.
    expect(pill(/^Project: Inbox/)).toBeTruthy();
  });

  it("create an epic that is not in the list, in the picked project", async () => {
    const { executed } = await renderBox({ project_id: homelab.id });
    fireEvent.click(pill(/^Epic: No epic/));
    const find = screen.getByRole("combobox", { name: "Find or create epic" });
    fireEvent.change(find, { target: { value: "Backups" } });
    expect(choices()).toEqual(["Create epic “Backups”"]);
    fireEvent.keyDown(find, { key: "Enter" });
    expect(pill(/^Epic: Backups \(new\)/)).toBeTruthy();
    await save("Buy a disk");
    // Picked on purpose: no second Enter.
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]?.map((c) => c.type)).toEqual(["create_epic", "create_task"]);
    expect(executed[0]?.[0]).toMatchObject({
      epic: { name: "Backups", project_id: homelab.id },
    });
  });

  it("offer no creation for a name that exists", async () => {
    await renderBox();
    fireEvent.click(pill(/^Epic/));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "someday" } });
    expect(choices()).toEqual(["Someday"]);
  });

  it("take the project of an epic picked from the Inbox", async () => {
    await renderBox();
    await pickFrom(/^Epic/, "Beds");
    expect(pill(/^Project: Garden/)).toBeTruthy();
  });

  it("drop an epic that belongs to another project", async () => {
    const { executed } = await renderBox({ project_id: homelab.id, epic_id: "1" });
    await pickFrom(/^Project: Homelab/, "Garden");
    expect(pill(/^Epic: No epic/)).toBeTruthy();
    await save("Dig");
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]?.[0]).toMatchObject({ task: { project_id: garden.id, epic_id: null } });
  });

  it("can send a project page's task to the Inbox", async () => {
    const { executed } = await renderBox({ project_id: homelab.id });
    await pickFrom(/^Project: Homelab/, "Inbox");
    await save("Loose thought");
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]?.[0]).toMatchObject({ task: { project_id: null } });
  });

  it("give way to markers in the line", async () => {
    const { executed } = await renderBox();
    await pickFrom(/^Project: Inbox/, "Homelab");
    await save("Dig @Garden");
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]?.[0]).toMatchObject({ task: { project_id: garden.id } });
  });

  it("drop the page's epic when the line names another project", async () => {
    const { executed } = await renderBox({ project_id: homelab.id, epic_id: "1" });
    const input = screen.getByRole("textbox", { name: "New task" });
    fireEvent.change(input, { target: { value: "Dig @Garden" } });
    await screen.findByRole("button", { name: "Project: Garden" });
    expect(pill(/^Epic: No epic/)).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]?.[0]).toMatchObject({ task: { project_id: garden.id, epic_id: null } });
  });

  it("keep the page's epic when the line names its own project", async () => {
    const { executed } = await renderBox({ project_id: homelab.id, epic_id: "1" });
    await save("Wire it @Homelab");
    await waitFor(() => expect(executed).toHaveLength(1));
    expect(executed[0]?.[0]).toMatchObject({ task: { project_id: homelab.id, epic_id: "1" } });
  });

  it("show and lock a project set by a marker", async () => {
    await renderBox();
    fireEvent.change(screen.getByRole("textbox", { name: "New task" }), {
      target: { value: "Dig @Garden" },
    });
    const locked = (await screen.findByRole("button", {
      name: "Project: Garden",
    })) as HTMLButtonElement;
    expect(locked.disabled).toBe(true);
  });

  it("move through the list with the arrow keys", async () => {
    await renderBox();
    fireEvent.click(pill(/^Project: Inbox/));
    const list = screen.getByRole("dialog", { name: "Choose the project" });
    const find = within(list).getByRole("combobox");
    fireEvent.keyDown(find, { key: "ArrowDown" });
    fireEvent.keyDown(find, { key: "ArrowDown" });
    fireEvent.keyDown(find, { key: "Enter" });
    expect(pill(/^Project: Garden/)).toBeTruthy();
    // Back to the line, so Enter saves.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "New task" })),
    );
  });
});
