import { describe, expect, it } from "vitest";
import type { BoardComment } from "../../lib/types";
import { threadsOf } from "./threads";

const comment = (id: string, at: number, over: Partial<BoardComment> = {}) =>
  ({ id, created_at: at, parent_id: null, resolved_at: null, body: id, ...over }) as BoardComment;

describe("threads", () => {
  it("open ones come first, the latest first, with their replies in order", () => {
    const list = [
      comment("old", 1),
      comment("done", 9, { resolved_at: 10 }),
      comment("new", 5),
      comment("r2", 8, { parent_id: "old" }),
      comment("r1", 2, { parent_id: "old" }),
      comment("stray", 3, { parent_id: "deleted" }),
    ];
    const threads = threadsOf(Object.fromEntries(list.map((c) => [c.id, c])));
    expect(threads.map((t) => [t.root.id, t.replies.map((r) => r.id), t.at])).toEqual([
      ["old", ["r1", "r2"], 8],
      ["new", [], 5],
      ["done", [], 9],
    ]);
  });
});
