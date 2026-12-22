// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import type { Changes, Command } from "../../lib/types";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, snapshot, task } from "../../test/fixtures";
import { PlanMyDay } from "./TodayPage";

afterEach(() => cleanup());

const tick = () => new Promise((r) => setTimeout(r, 0));

async function renderPlan() {
  const executed: Command[][] = [];
  const api = {
    snapshot: async () => snapshot({ tasks: [task({ title: "Pay rent", priority: "urgent" })] }),
    execute: async (commands: Command[]) => {
      executed.push(commands);
      return null as unknown as Changes;
    },
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text: string) => fakeParse(text),
    onChanged: async () => () => {},
  } as unknown as Api;
  const store = createTaskStore(api);
  await store.getState().hydrate();
  render(
    <StoreProvider store={store} api={api}>
      <PlanMyDay onClose={() => {}} />
      <div role="menu">
        <button type="button">Menu item</button>
      </div>
    </StoreProvider>,
  );
  await screen.findByText("Pay rent");
  return executed;
}

describe("Plan my day", () => {
  it("adds a suggestion with its digit", async () => {
    const executed = await renderPlan();
    fireEvent.keyDown(document.body, { key: "1" });
    await tick();
    expect(executed.flat()).toMatchObject([{ type: "update_task" }]);
  });

  it("leaves digits typed in an open menu to the menu", async () => {
    const executed = await renderPlan();
    fireEvent.keyDown(screen.getByText("Menu item"), { key: "1" });
    await tick();
    expect(executed).toEqual([]);
  });
});
