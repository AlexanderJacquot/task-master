// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import type { Changes, Command } from "../../lib/types";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, snapshot } from "../../test/fixtures";
import { CaptureBox } from "./CaptureBox";

const ok = {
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
} as unknown as Changes;

async function renderBox(execute: (c: Command[]) => Promise<Changes>) {
  const api = {
    snapshot: async () => snapshot({}),
    execute,
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text: string) => fakeParse(text, {}),
    onChanged: async () => () => {},
  } as unknown as Api;
  const store = createTaskStore(api);
  await store.getState().hydrate();
  render(
    <StoreProvider store={store} api={api}>
      <CaptureBox variant="inline" />
    </StoreProvider>,
  );
  return store;
}
afterEach(() => cleanup());

describe("capture box", () => {
  it("Enter pressed twice creates one task", async () => {
    const executed: Command[][] = [];
    await renderBox(async (c) => {
      executed.push(c);
      return ok;
    });
    const input = screen.getByLabelText("New task");
    fireEvent.change(input, { target: { value: "Call the plumber" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(""));
    await new Promise((r) => setTimeout(r, 10));
    const creates = executed.flat().filter((c) => c.type === "create_task").length;
    expect(creates).toBe(1);
  });

  it("keeps what was typed after Enter while the write is on its way", async () => {
    let release: (c: Changes) => void = () => {};
    await renderBox(
      () =>
        new Promise<Changes>((r) => {
          release = r;
        }),
    );
    const input = screen.getByLabelText("New task") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "First" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 10));
    fireEvent.change(input, { target: { value: "Second li" } }); // typing the next line
    release(ok);
    await new Promise((r) => setTimeout(r, 10));
    expect(input.value).toBe("Second li");
  });

  it("keeps the line when the core refuses the task", async () => {
    await renderBox(() => Promise.reject(new Error("refused")));
    const input = screen.getByLabelText("New task") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Important thing" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 20));
    expect(input.value).toBe("Important thing");
  });
});
