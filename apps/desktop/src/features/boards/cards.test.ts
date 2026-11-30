import { describe, expect, it } from "vitest";
import { isoDate } from "../../lib/dates";
import type { Status } from "../../lib/types";
import type { TaskStoreState } from "../../store/store";
import { note, project, task } from "../../test/fixtures";
import { Cards, plainText } from "./cards";
import { makeElement } from "./engine/make";

const card = (kind: "task" | "note", ref_id: string) =>
  makeElement("b", kind, { x: 0, y: 0, w: 260, h: 96 }, "a0", { ref_id });

function state(over: Partial<TaskStoreState>): TaskStoreState {
  return {
    tasks: {},
    notes: {},
    projects: {},
    members: {},
    statuses: [],
    ...over,
  } as TaskStoreState;
}

describe("what cards show", () => {
  const todo = { id: "s1", name: "Todo", color: "#00ff00", category: "todo" } as Status;
  const done = { ...todo, id: "s2", name: "Done", category: "done" } as Status;
  const p = project({ name: "Garden" });
  const t = task({ title: "Water", project_id: p.id, status_id: todo.id, due_date: "2020-01-01" });
  const s = state({
    tasks: { [t.id]: t },
    projects: { [p.id]: p },
    statuses: [todo, done],
  });

  it("follows the task, and is the same card while the task is", () => {
    const cards = new Cards();
    const e = card("task", t.id);
    const first = cards.get(e, s);
    expect(first).toMatchObject({ title: "Water", color: "#00ff00", late: true, done: false });
    expect(first?.meta).toContain("Garden · Todo");
    expect(cards.get(e, s)).toBe(first);
    expect(cards.changed([e], s)).toBe(false);
    const after = state({ ...s, tasks: { [t.id]: { ...t, status_id: done.id } } });
    expect(cards.changed([e], after)).toBe(true);
    expect(cards.get(e, after)).toMatchObject({ done: true, late: false });
    expect(cards.changed([e], after)).toBe(false);
  });

  it("is not late on its day", () => {
    const today = state({ ...s, tasks: { [t.id]: { ...t, due_date: isoDate() } } });
    expect(new Cards().get(card("task", t.id), today)?.late).toBe(false);
  });

  it("says when its task is gone, and again when it is back", () => {
    const cards = new Cards();
    const e = card("task", t.id);
    cards.get(e, s);
    const gone = state({ ...s, tasks: {} });
    expect(cards.get(e, gone)).toMatchObject({ title: "Deleted task", missing: true });
    expect(cards.get(e, s)).toMatchObject({ title: "Water", missing: false });
  });

  it("tells what it may not see from what is gone, once", () => {
    const cards = new Cards();
    const [hidden, gone, n] = [card("task", "t-x"), card("task", "t-y"), card("note", "n-x")];
    const open = { id: "b", status: "ready" as const, head: 1, unknown: ["t-x", "n-x"] };
    const there = state({ board: open });
    expect(cards.get(hidden, there)).toMatchObject({ title: "Private task", missing: true });
    expect(cards.get(n, there)).toMatchObject({ title: "Private note", missing: true });
    expect(cards.get(gone, there)).toMatchObject({ title: "Deleted task", missing: true });
    expect(cards.changed([hidden, gone, n], there)).toBe(false);
    // It arrives with a later pull.
    const seen = state({ board: open, tasks: { "t-x": { ...t, id: "t-x" } } });
    expect(cards.changed([hidden, gone, n], seen)).toBe(true);
    expect(cards.get(hidden, seen)).toMatchObject({ title: "Water", missing: false });
  });

  it("shows the start of a note without its marks", () => {
    const n = note({ title: "", body: "# Seeds\n\n- [ ] **buy** [beans](task:1)\n---\nlater" });
    const shown = new Cards().get(card("note", n.id), state({ notes: { [n.id]: n } }));
    expect(shown).toMatchObject({ title: "Untitled", text: "Seeds\nbuy beans\nlater" });
    expect(plainText("x".repeat(5000)).length).toBeLessThanOrEqual(400);
  });

  it("is nothing for other elements", () => {
    expect(
      new Cards().get(makeElement("b", "sticky", { x: 0, y: 0, w: 1, h: 1 }, "a0"), s),
    ).toBeNull();
  });
});
