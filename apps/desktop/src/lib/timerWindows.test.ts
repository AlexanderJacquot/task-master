// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { dropTimer, getTimers, putTimer, reloadTimers, TIMER_KEY } from "./timer";

/** What the main window writes, seen from the quick-capture window. */
function writtenElsewhere(timers: unknown[]) {
  localStorage.setItem(TIMER_KEY, JSON.stringify(timers));
}

describe("timers shared with another window", () => {
  beforeEach(() => {
    localStorage.clear();
    reloadTimers();
  });

  it("does not bring back timers another window stopped", () => {
    writtenElsewhere([
      { task_id: "a", started_at: 1 },
      { task_id: "b", started_at: 2 },
    ]);
    // The hidden capture window read them once, then the main window stopped both.
    expect(getTimers()).toHaveLength(2);
    writtenElsewhere([]);
    putTimer({ task_id: "c", started_at: 3 });
    expect(getTimers()).toEqual([{ task_id: "c", started_at: 3 }]);
    expect(JSON.parse(localStorage.getItem(TIMER_KEY) ?? "")).toEqual([
      { task_id: "c", started_at: 3 },
    ]);
  });

  it("keeps a timer another window started when stopping one", () => {
    putTimer({ task_id: "a", started_at: 1 });
    writtenElsewhere([
      { task_id: "a", started_at: 1 },
      { task_id: "b", started_at: 2 },
    ]);
    dropTimer("a");
    expect(getTimers()).toEqual([{ task_id: "b", started_at: 2 }]);
  });

  it("drops its copy on another window's change, with nothing subscribed", () => {
    expect(getTimers()).toEqual([]);
    writtenElsewhere([{ task_id: "a", started_at: 1 }]);
    window.dispatchEvent(new StorageEvent("storage", { key: TIMER_KEY }));
    expect(getTimers()).toEqual([{ task_id: "a", started_at: 1 }]);
  });
});
