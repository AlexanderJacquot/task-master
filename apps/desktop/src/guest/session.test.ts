import { describe, expect, it } from "vitest";
import { Scene } from "../features/boards/engine/scene";
import type { BoardElement } from "../lib/types";
import { type GuestApi, type GuestBoard, type GuestCommand, readEvents } from "./api";
import { GuestSession } from "./session";

function element(id: string, over: Partial<BoardElement> = {}): BoardElement {
  return {
    id,
    board_id: "b",
    kind: "sticky",
    rank: "a0",
    frame_id: null,
    x: 0,
    y: 0,
    w: 200,
    h: 200,
    rotation: 0,
    shape: null,
    stroke_color: null,
    fill_color: "yellow",
    stroke_width: null,
    font_size: null,
    text_align: null,
    style: null,
    text: null,
    points: null,
    ref_id: null,
    from_id: null,
    from_anchor: null,
    to_id: null,
    to_anchor: null,
    locked: false,
    author_id: null,
    created_at: 1,
    updated_at: 1,
    deleted_at: null,
    ...over,
  };
}

function board(over: Partial<GuestBoard> = {}): GuestBoard {
  return {
    board_id: "b",
    title: "Plan",
    background: "dots",
    mode: "edit",
    elements: [],
    cards: [],
    head: 1,
    ...over,
  };
}

/** A server in memory: answers reads with `state`, records writes. */
function fakeApi(initial: GuestBoard) {
  const writes: GuestCommand[][] = [];
  let refuse = false;
  const api: GuestApi & { state: GuestBoard; writes: GuestCommand[][]; refuse(): void } = {
    state: initial,
    writes,
    refuse() {
      refuse = true;
    },
    async board() {
      return api.state;
    },
    async write(commands) {
      writes.push(commands);
      if (refuse) throw new Error("this link only shows the board");
      return { ...api.state, elements: [], head: api.state.head + 1 };
    },
  };
  return api;
}

const settle = () => new Promise((done) => setTimeout(done, 0));

describe("GuestSession", () => {
  it("loads the board and follows changes after its head", async () => {
    const api = fakeApi(board({ elements: [element("a", { text: "one" })], head: 5 }));
    const scene = new Scene();
    const session = new GuestSession(
      api,
      scene,
      () => {},
      () => {},
    );
    await session.load();
    expect(scene.get("a")?.text).toBe("one");
    expect(session.head).toBe(5);

    api.state = board({
      elements: [element("a", { deleted_at: 9 }), element("b", { text: "two" })],
      head: 7,
    });
    await session.follow(7);
    expect(scene.get("a")).toBeUndefined();
    expect(scene.get("b")?.text).toBe("two");
    expect(session.head).toBe(7);
    // An old head reads nothing.
    api.state = board({ elements: [element("c")], head: 7 });
    await session.follow(6);
    expect(scene.get("c")).toBeUndefined();
  });

  it("shows a guest's writes at once and sends them in order", async () => {
    const api = fakeApi(board());
    const scene = new Scene();
    const session = new GuestSession(
      api,
      scene,
      () => {},
      () => {},
    );
    await session.load();
    const writer = session.writer();
    writer.add([element("n", { text: "hi" })]);
    writer.update([{ id: "n", patch: { x: 40 } }]);
    writer.remove(["n"]);
    expect(scene.get("n")).toBeUndefined();
    await settle();
    await settle();
    const ops = api.writes.flat().map((c) => c.op);
    expect(ops).toEqual(["add", "update", "delete"]);
    const update = api.writes.flat()[1];
    expect(update).toEqual({ op: "update", updates: [{ id: "n", changes: [{ x: 40 }] }] });
  });

  it("keeps a waiting write's element as the guest left it", async () => {
    const api = fakeApi(board());
    const scene = new Scene();
    const session = new GuestSession(
      api,
      scene,
      () => {},
      () => {},
    );
    await session.load();
    session.writer().add([element("n", { x: 50 })]);
    // An older copy of it arrives while the write is still on its way.
    session.apply(board({ elements: [element("n", { x: 0 })], head: 2 }));
    expect(scene.get("n")?.x).toBe(50);
  });

  it("sends nothing from a view link", async () => {
    const api = fakeApi(board({ mode: "view" }));
    const session = new GuestSession(
      api,
      new Scene(),
      () => {},
      () => {},
    );
    await session.load();
    session.writer().add([element("n")]);
    await settle();
    expect(api.writes).toEqual([]);
  });

  it("shows the server's board again when a write is refused", async () => {
    const api = fakeApi(board({ elements: [element("a")] }));
    const scene = new Scene();
    const errors: string[] = [];
    const session = new GuestSession(
      api,
      scene,
      () => {},
      (m) => errors.push(m),
    );
    await session.load();
    api.refuse();
    session.writer().remove(["a"]);
    expect(scene.get("a")).toBeUndefined();
    await settle();
    await settle();
    await settle();
    expect(errors).toEqual(["this link only shows the board"]);
    expect(scene.get("a")).toBeDefined();
  });

  it("draws a card from the face the server sent, the same object while unchanged", async () => {
    const face = {
      ref_id: "t",
      title: "Book the venue",
      text: "",
      meta: "To do",
      late: false,
      color: "#3b82f6",
      done: false,
      missing: false,
    };
    const card = element("c", { kind: "task", ref_id: "t" });
    const api = fakeApi(board({ elements: [card], cards: [face] }));
    const session = new GuestSession(
      api,
      new Scene(),
      () => {},
      () => {},
    );
    await session.load();
    const first = session.card(card);
    expect(first?.title).toBe("Book the venue");
    session.apply(board({ cards: [{ ...face }], head: 2 }));
    expect(session.card(card)).toBe(first);
    session.apply(board({ cards: [{ ...face, title: "Book it" }], head: 3 }));
    expect(session.card(card)?.title).toBe("Book it");
    expect(session.card(element("s"))).toBeNull();
  });
});

describe("readEvents", () => {
  it("reads head events split across chunks", async () => {
    const chunks = ["event: head\nda", "ta: 4\n\n: keep-alive\n\nevent: head\r\ndata: 9\r\n\r\n"];
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
        c.close();
      },
    });
    const heads: number[] = [];
    await readEvents(body, (h) => heads.push(h));
    expect(heads).toEqual([4, 9]);
  });
});
