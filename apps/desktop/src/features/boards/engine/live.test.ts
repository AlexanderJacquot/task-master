import { beforeEach, describe, expect, it } from "vitest";
import type { BoardElement } from "../../../lib/types";
import { BUILT_IN, templateElements } from "../templates";
import { placeEnds } from "./connector";
import { storeStroke } from "./ink";
import { Trail } from "./laser";
import {
  type Doing,
  type Frame,
  MAX_BATCH,
  MAX_DRAFT,
  MAX_NAMED,
  MAX_SENT,
  MAX_TOLD,
  Others,
  Outbox,
  readElement,
  readFrame,
  SETTLE_MS,
} from "./live";
import { lineBetween, makeElement } from "./make";
import { COLORS } from "./palette";
import { encodePoints } from "./points";
import { Scene } from "./scene";

let rank = 0;
function el(over: Partial<BoardElement> = {}): BoardElement {
  return makeElement("b", "sticky", { x: 0, y: 0, w: 100, h: 50 }, `a${rank++ % 10}`, over);
}

beforeEach(() => {
  rank = 0;
});

const still: Doing = {
  cursor: null,
  view: { x: 0, y: 0, w: 1000, h: 800 },
  selected: [],
  changing: [],
  ink: null,
  editing: null,
  draft: null,
  laser: new Trail(),
};

/** What a drag that left `els` where they are writes. */
const placed = (els: readonly BoardElement[]) =>
  els.map(({ id, x, y, w, h, rotation }) => ({ id, patch: { x, y, w, h, rotation } }));

/** Bob's board and Ada's, with the same elements; `tell` is the way between them. */
function two(elements: BoardElement[]) {
  const [mine, theirs] = [new Scene(), new Scene()];
  mine.load(elements);
  theirs.load(elements);
  const outbox = new Outbox(mine);
  const others = new Others(theirs, "b");
  others.setRoster(
    [
      { peer: "pa", user: "ada" },
      { peer: "pb", user: "bob" },
    ],
    "pa",
  );
  let now = 1000;
  const tell = (doing: Partial<Doing>): Frame[] => {
    now += 72;
    const frames = outbox.collect({ ...still, ...doing }, now);
    others.receive("pb", JSON.parse(JSON.stringify(frames)), now);
    return frames;
  };
  /** Long enough for everything to get where it goes. */
  const arrive = () => {
    for (let i = 0; i < 60; i++) {
      now += 16;
      if (!others.step(now)) break;
    }
  };
  const bob = () => {
    const peer = others.peers.get("pb");
    if (!peer) throw new Error("Bob is not here");
    return peer;
  };
  const wait = (ms: number) => {
    now += ms;
    return others.step(now);
  };
  return { mine, theirs, outbox, others, tell, arrive, bob, wait };
}

describe("cursors and selections", () => {
  it("a cursor appears where it is, then moves there smoothly, and leaves at once", () => {
    const t = two([]);
    t.tell({ cursor: { x: 10, y: 20 } });
    expect(t.bob().cursor).toEqual({ x: 10, y: 20 });
    t.tell({ cursor: { x: 110, y: 20 } });
    t.wait(16);
    const between = t.bob().cursor?.x ?? 0;
    expect(between).toBeGreaterThan(10);
    expect(between).toBeLessThan(110);
    t.arrive();
    expect(t.bob().cursor).toEqual({ x: 110, y: 20 });
    t.tell({ cursor: null });
    expect(t.bob().cursor).toBeNull();
  });

  it("only what changed is told, and everything again when asked", () => {
    const t = two([]);
    expect(t.tell({}).length).toBeGreaterThan(0);
    expect(t.tell({})).toEqual([]);
    expect(t.tell({ cursor: { x: 1, y: 1 } }).map((f) => f.t)).toEqual(["cursor"]);
    t.outbox.again();
    const all = t.tell({ cursor: { x: 1, y: 1 } }).map((f) => f.t);
    expect(all).toEqual(["cursor", "view", "select", "editing", "ghost"]);
  });

  it("the view is told five times a second, the last one for certain", () => {
    const t = two([]);
    const sent: Frame[] = [];
    for (let x = 0; x <= 30; x++) sent.push(...t.tell({ view: { x, y: 0, w: 1000, h: 800 } }));
    const views = sent.filter((f) => f.t === "view").length;
    expect(views).toBeLessThanOrEqual(12);
    for (let i = 0; i < 4; i++) t.tell({ view: { x: 30, y: 0, w: 1000, h: 800 } });
    expect(t.bob().view).toEqual({ x: 30, y: 0, w: 1000, h: 800 });
    expect(t.outbox.pending).toBe(false);
  });

  it("a large selection is a box", () => {
    const all = Array.from({ length: 200 }, (_, i) => el({ x: i * 10 }));
    const t = two(all);
    t.tell({ selected: all.slice(0, 3), editing: all[0]?.id ?? null });
    expect(t.bob().selected).toHaveLength(3);
    expect(t.bob().editing).toBe(all[0]?.id);
    t.tell({ selected: all });
    expect(t.bob().selected).toEqual([]);
    expect(t.bob().selectedBox).toEqual({ x: 0, y: 0, w: 2090, h: 50 });
  });

  it("someone who leaves takes everything unfinished along", () => {
    const e = el();
    const t = two([e]);
    t.tell({ cursor: { x: 1, y: 1 }, changing: [{ ...e, x: 50 }] });
    t.arrive();
    expect(t.others.hidden.has(e.id)).toBe(true);
    expect(t.others.setRoster([{ peer: "pa", user: "ada" }], "pa")).toBe(false);
    t.wait(16);
    expect(t.others.peers.size).toBe(0);
    expect(t.others.hidden.size).toBe(0);
    expect(t.others.setRoster([{ peer: "pc", user: "bob" }], "pa")).toBe(true);
  });
});

describe("drags", () => {
  it("an element follows the drag, with its connectors, and stays until its change comes", () => {
    const [a, b] = [el(), el({ x: 400 })];
    const line = makeElement("b", "connector", { x: 0, y: 0, w: 1, h: 1 }, "b0", {
      from_id: a.id,
      from_anchor: "center",
      to_id: b.id,
      to_anchor: "center",
    });
    const t = two([a, b, line]);
    t.tell({ changing: [{ ...a, x: 100 }] });
    t.wait(16);
    expect(t.others.moved.get(a.id)?.x).toBeGreaterThan(0);
    expect(t.others.moved.get(a.id)?.x).toBeLessThan(100);
    t.arrive();
    expect(t.others.moved.get(a.id)?.x).toBe(100);
    expect(t.others.followers).toEqual([line]);
    expect([...t.others.hidden].sort()).toEqual([a.id, line.id].sort());
    const { hidden } = t.others;
    t.tell({ changing: [{ ...a, x: 200 }] });
    t.arrive();
    expect(t.others.hidden, "the scene is not drawn again for a move").toBe(hidden);

    const done = { ...a, x: 220 };
    t.outbox.updated([done], placed([done]));
    t.mine.apply([done]);
    t.tell({});
    t.arrive();
    expect(t.others.moved.get(a.id)?.x, "where it was let go").toBe(220);
    expect(t.others.waiting).toBe(true);
    t.theirs.apply([done]);
    t.wait(16);
    expect(t.others.moved.size).toBe(0);
    expect(t.others.waiting).toBe(false);
  });

  it("a cancelled drag goes back, and a change that never comes is given up", () => {
    const e = el();
    const t = two([e]);
    t.tell({ changing: [{ ...e, x: 100 }] });
    t.arrive();
    t.tell({});
    t.wait(16);
    expect(t.others.moved.size).toBe(0);
    t.outbox.updated([{ ...e, x: 100 }], placed([{ ...e, x: 100 }]));
    t.tell({});
    t.wait(SETTLE_MS - 1000);
    expect(t.others.moved.size).toBe(1);
    t.wait(2000);
    expect(t.others.moved.size).toBe(0);
  });

  it("a change that came before its drag's end leaves nothing behind", () => {
    const e = el();
    const t = two([e]);
    t.tell({ changing: [{ ...e, x: 100 }] });
    const done = { ...e, x: 100 };
    t.theirs.apply([done]);
    t.outbox.updated([done], placed([done]));
    t.tell({});
    t.wait(16);
    expect(t.others.moved.size).toBe(0);
  });

  it("a drag of many is a box, and lets go", () => {
    const all = Array.from({ length: MAX_NAMED + 1 }, (_, i) => el({ x: i * 10 }));
    const t = two(all);
    const moved = all.map((e) => ({ ...e, y: 500 }));
    t.tell({ changing: moved });
    t.arrive();
    expect(t.others.moved.size).toBe(0);
    expect(t.bob().dragged).toEqual({ x: 0, y: 500, w: 500, h: 50 });
    t.outbox.updated(moved, placed(moved));
    t.tell({});
    expect(t.bob().dragged).toBeNull();
  });

  it("turns the short way around", () => {
    const e = el({ rotation: 3 });
    const t = two([e]);
    t.tell({ changing: [{ ...e, rotation: -3 }] });
    t.wait(16);
    t.wait(16);
    expect(Math.abs(t.others.moved.get(e.id)?.rotation ?? 0)).toBeGreaterThan(3);
    t.arrive();
    expect(t.others.moved.get(e.id)?.rotation).toBe(-3);
  });

  it("the end of a connector is not told: its box does not say where it is", () => {
    const line = makeElement("b", "connector", { x: 0, y: 0, w: 100, h: 50 }, "b0", {});
    const t = two([line]);
    t.tell({ changing: [{ ...line, w: 300 }] });
    t.wait(16);
    expect(t.others.moved.size).toBe(0);
    t.tell({ changing: [{ ...line, x: 300 }] });
    t.wait(16);
    expect(t.others.moved.size).toBe(1);
  });
});

describe("strokes", () => {
  const pen = { color: "red", width: 3, highlight: false };

  it("grow as they are drawn and stay until the element comes", () => {
    const t = two([]);
    const points = [{ x: 0, y: 0 }];
    t.tell({ ink: { ...pen, points } });
    points.push({ x: 5, y: 5 }, { x: 9, y: 9 });
    t.tell({ ink: { ...pen, points } });
    const [stroke] = t.others.strokes.values();
    expect(stroke?.points).toEqual([
      { x: 0, y: 0 },
      { x: 5, y: 5 },
      { x: 9, y: 9 },
    ]);
    expect(stroke).toMatchObject(pen);
    const made = makeElement("b", "stroke", { x: 0, y: 0, w: 9, h: 9 }, "a0");
    t.outbox.added([made]);
    t.tell({});
    t.wait(500);
    expect(t.others.strokes.size).toBe(1);
    t.theirs.apply([made]);
    t.wait(16);
    expect(t.others.strokes.size).toBe(0);
  });

  it("keep the pen's pressure", () => {
    const t = two([]);
    t.tell({ ink: { ...pen, points: [{ x: 0, y: 0, pressure: 0.42 }] } });
    expect([...t.others.strokes.values()][0]?.points).toEqual([{ x: 0, y: 0, pressure: 0.42 }]);
  });

  it("a cancelled one goes, the next one starts anew", () => {
    const t = two([]);
    t.tell({ ink: { ...pen, points: [{ x: 0, y: 0 }] } });
    t.tell({ ink: { ...pen, points: [{ x: 50, y: 50 }] } });
    expect([...t.others.strokes.values()].map((s) => s.points)).toEqual([[{ x: 50, y: 50 }]]);
    t.tell({});
    expect(t.others.strokes.size).toBe(0);
  });

  it("a long one goes in several batches", () => {
    const t = two([]);
    const points = Array.from({ length: MAX_SENT * 2 + 5 }, (_, x) => ({ x, y: 0 }));
    const ink = { ...pen, points };
    t.tell({ ink });
    expect(t.outbox.pending).toBe(true);
    t.tell({ ink });
    t.tell({ ink });
    expect(t.outbox.pending).toBe(false);
    expect([...t.others.strokes.values()][0]?.points).toHaveLength(points.length);
  });

  it("one that stopped without a word is dropped", () => {
    const t = two([]);
    t.tell({ ink: { ...pen, points: [{ x: 0, y: 0 }] } });
    t.wait(20_000);
    expect(t.others.strokes.size).toBe(0);
  });
});

describe("the laser", () => {
  it("is told once and fades", () => {
    const t = two([]);
    const laser = new Trail();
    laser.add({ x: 0, y: 0 }, true, 0);
    laser.add({ x: 5, y: 0 }, false, 0);
    t.tell({ laser });
    laser.add({ x: 9, y: 0 }, false, 0);
    expect(t.tell({ laser })).toHaveLength(1);
    expect(t.tell({ laser })).toEqual([]);
    expect(t.bob().laser.points.map((p) => [p.x, p.start])).toEqual([
      [0, true],
      [5, false],
      [9, false],
    ]);
    expect(t.wait(500)).toBe(true);
    expect(t.wait(2000)).toBe(false);
    expect(t.bob().laser.points).toEqual([]);
  });
});

describe("batches", () => {
  it("fit what the server takes, in order, and the rest follows", () => {
    const all = Array.from({ length: MAX_NAMED }, (_, i) =>
      el({ x: -123456.7 - i, y: 123456.7, rotation: 1.2345 }),
    );
    const t = two(all);
    const ids = all.map((e) => e.id);
    const size = (frames: Frame[]) => JSON.stringify(frames).length;
    expect(size(t.tell({ selected: all, changing: all }))).toBeLessThan(MAX_BATCH);
    // Three drags while the network was slow.
    let last = all;
    for (const y of [1000, 2000, 3000]) {
      last = all.map((e) => ({ ...e, y }));
      t.outbox.updated(last, placed(last));
    }
    let batches = 0;
    do {
      expect(size(t.tell({ selected: all }))).toBeLessThan(MAX_BATCH + 2);
      batches++;
    } while (t.outbox.pending);
    expect(batches).toBeGreaterThan(1);
    t.arrive();
    expect(t.others.moved.get(ids[0] as string)?.y).toBe(3000);
    expect(t.others.waiting).toBe(true);
  });
});

describe("frames from others", () => {
  it("are read only if they make sense", () => {
    const bad: unknown[] = [
      null,
      1,
      "cursor",
      [],
      {},
      { t: "unheard" },
      { t: "view", box: [0, 0, 0, 0] },
      { t: "view", box: [0, 0, "1", 1] },
      { t: "ink", id: 1, from: 0, pts: [], color: 5, width: 1 },
      { t: "ink", id: 1, from: 0, pts: [], color: "red", width: null },
      { t: "unink" },
    ];
    for (const frame of bad) expect(readFrame(frame), JSON.stringify(frame)).toBeNull();
    expect(readFrame({ t: "cursor", at: [Number.NaN, 1] })).toEqual({ t: "cursor", at: null });
    expect(readFrame({ t: "cursor", at: [1e300, 1] })).toEqual({ t: "cursor", at: null });
    expect(
      readFrame({ t: "ghost", els: [["a", 1, 2, 3], ["b", 1, 2, 3, 4, 5], 7], box: "x" }),
    ).toEqual({ t: "ghost", els: [["b", 1, 2, 3, 4, 5]], box: null });
    const many = { t: "select", ids: Array.from({ length: 500 }, (_, i) => `${i}`), box: null };
    expect((readFrame(many) as { ids: string[] }).ids).toHaveLength(MAX_NAMED);
  });

  it("from someone not on the board, or of what is not there, change nothing", () => {
    const t = two([el()]);
    t.others.receive("px", [{ t: "cursor", at: [1, 1] }], 0);
    t.others.receive("pb", [{ t: "ghost", els: [["gone", 1, 1, 1, 1, 0]] }], 0);
    t.others.receive("pb", [{ t: "settle", ids: ["gone"], ink: 9 }], 0);
    t.wait(16);
    expect(t.others.moved.size).toBe(0);
    expect(t.others.peers.size).toBe(1);
  });
});

describe("writes", () => {
  /** What a batch weighs on the way: what the server counts. */
  const weight = (frames: Frame[]) => new TextEncoder().encode(JSON.stringify(frames)).length;

  it("an added element is there at once, until it arrives", () => {
    const t = two([]);
    const sticky = el({ text: "Idea", fill_color: "yellow" });
    t.outbox.added([sticky]);
    t.tell({});
    t.wait(16);
    expect(t.others.moved.get(sticky.id)).toEqual(sticky);
    expect(t.others.hidden.has(sticky.id)).toBe(true);
    expect(t.others.waiting).toBe(true);
    t.theirs.apply([sticky]);
    t.wait(16);
    expect(t.others.moved.size).toBe(0);
    expect(t.others.waiting).toBe(false);
  });

  it("one that never arrives is given up", () => {
    const t = two([]);
    t.outbox.added([el()]);
    t.tell({});
    t.wait(SETTLE_MS - 1000);
    expect(t.others.moved.size).toBe(1);
    t.wait(2000);
    expect(t.others.moved.size).toBe(0);
  });

  it("cards, pictures and frames wait for their change; a stroke drawn live is settled", () => {
    const t = two([]);
    const box = { x: 0, y: 0, w: 100, h: 100 };
    t.outbox.added([
      makeElement("b", "task", box, "a0", { ref_id: "t1" }),
      makeElement("b", "image", box, "a1", { ref_id: "f1" }),
      makeElement("b", "frame", box, "a2"),
    ]);
    expect(t.tell({}).map((f) => f.t)).not.toContain("put");

    const pen = { color: "red", width: 3, highlight: false };
    t.tell({ ink: { ...pen, points: [{ x: 0, y: 0 }] } });
    const stroke = makeElement("b", "stroke", { x: 0, y: 0, w: 9, h: 9 }, "a3", {
      points: encodePoints([
        { x: 0, y: 0 },
        { x: 9, y: 9 },
      ]),
    });
    t.outbox.added([stroke]);
    const frames = t.tell({}).map((f) => f.t);
    expect(frames).toContain("settle");
    expect(frames).not.toContain("put");
  });

  it("an element already here is not added again", () => {
    const sticky = el();
    const t = two([sticky]);
    t.outbox.added([{ ...sticky, text: "late" }]);
    t.tell({});
    t.wait(16);
    expect(t.others.moved.size).toBe(0);
  });

  it("a change of colour or text is there at once, until the scene's element changes", () => {
    const sticky = el({ text: "a" });
    const t = two([sticky]);
    t.outbox.updated([], [{ id: sticky.id, patch: { fill_color: "pink" } }]);
    t.tell({});
    t.wait(16);
    expect(t.others.moved.get(sticky.id)).toMatchObject({ fill_color: "pink", text: "a" });
    t.outbox.updated([], [{ id: sticky.id, patch: { text: "b" } }]);
    t.tell({});
    t.wait(16);
    expect(t.others.moved.get(sticky.id), "both").toMatchObject({ fill_color: "pink", text: "b" });
    // Someone else's change came first: it is the newer news.
    t.theirs.apply([{ ...sticky, fill_color: "green" }]);
    t.wait(16);
    expect(t.others.moved.size).toBe(0);
  });

  it("a change that came first leaves nothing behind", () => {
    const sticky = el();
    const t = two([sticky]);
    t.theirs.apply([{ ...sticky, fill_color: "pink" }]);
    t.outbox.updated([], [{ id: sticky.id, patch: { fill_color: "pink" } }]);
    t.tell({});
    t.wait(16);
    expect(t.others.moved.size).toBe(0);
  });

  it("an added element moved before it arrives is shown where it went", () => {
    const t = two([]);
    const sticky = el();
    t.mine.apply([sticky]);
    t.outbox.added([sticky]);
    t.tell({});
    t.tell({ changing: [{ ...sticky, x: 300 }] });
    t.arrive();
    expect(t.others.moved.get(sticky.id)?.x).toBe(300);
    const done = { ...sticky, x: 320 };
    t.outbox.updated([done], placed([done]));
    t.tell({});
    t.arrive();
    expect(t.others.moved.get(sticky.id)?.x).toBe(320);
    t.theirs.apply([done]);
    t.wait(16);
    expect(t.others.moved.size).toBe(0);
  });

  it("a deleted element goes at once, with what follows it, until the change", () => {
    const [a, b] = [el(), el({ x: 400 })];
    const line = makeElement("b", "connector", { x: 0, y: 0, w: 1, h: 1 }, "b0", {
      from_id: a.id,
      from_anchor: "center",
      to_id: b.id,
      to_anchor: "center",
    });
    const t = two([a, b, line]);
    t.outbox.removed([a.id, "never-here"]);
    t.tell({});
    t.wait(16);
    expect(t.others.hidden.has(a.id)).toBe(true);
    expect(t.others.moved.size).toBe(0);
    expect(t.others.waiting).toBe(true);
    t.theirs.remove([a.id]);
    t.wait(16);
    expect(t.others.hidden.size).toBe(0);
    expect(t.others.waiting).toBe(false);
  });

  it("an element added and deleted before it arrives is not shown", () => {
    const t = two([]);
    const sticky = el();
    t.outbox.added([sticky]);
    t.outbox.removed([sticky.id]);
    t.tell({});
    t.wait(16);
    expect(t.others.moved.size).toBe(0);
    expect(t.others.hidden.has(sticky.id)).toBe(true);
  });

  it("text shows as it is typed, and the saved text when the editor closes", () => {
    const sticky = el({ text: "" });
    const t = two([sticky]);
    t.tell({ editing: sticky.id, draft: { id: sticky.id, text: "Hel" } });
    t.wait(16);
    expect(t.bob().editing).toBe(sticky.id);
    expect(t.others.moved.get(sticky.id)?.text).toBe("Hel");
    t.tell({ editing: sticky.id, draft: { id: sticky.id, text: "Hello" } });
    t.wait(16);
    expect(t.others.moved.get(sticky.id)?.text).toBe("Hello");
    t.outbox.updated([], [{ id: sticky.id, patch: { text: "Hello" } }]);
    t.tell({});
    t.wait(16);
    expect(t.bob().draft).toBeNull();
    expect(t.others.moved.get(sticky.id)?.text, "saved, on its way").toBe("Hello");
    // Of another element: not told.
    t.tell({ editing: sticky.id, draft: { id: "other", text: "x" } });
    expect(t.bob().draft).toBeNull();
  });

  it("a text too long to tell as it is typed waits until it is saved", () => {
    const sticky = el({ text: "" });
    const t = two([sticky]);
    const long = "é".repeat(MAX_DRAFT / 2 + 1);
    const frames = t.tell({ editing: sticky.id, draft: { id: sticky.id, text: long } });
    expect(frames).toContainEqual({ t: "editing", id: sticky.id });
    t.wait(16);
    expect(t.bob().editing).toBe(sticky.id);
    expect(t.others.moved.size).toBe(0);
  });

  it("batches stay under the server's limit in bytes, and what never fits is left out", () => {
    const t = two([]);
    const many = Array.from({ length: MAX_TOLD - 1 }, () => el({ text: "ééé 🎉".repeat(60) }));
    const huge = el({ text: "🎉".repeat(2000) });
    t.outbox.added([...many, huge]);
    let batches = 0;
    do {
      expect(weight(t.tell({}))).toBeLessThanOrEqual(MAX_BATCH + 2);
      batches++;
    } while (t.outbox.pending);
    expect(batches).toBeGreaterThan(2);
    t.wait(16);
    expect(t.others.moved.size).toBe(MAX_TOLD - 1);
    expect(t.others.moved.has(huge.id)).toBe(false);
    // More than that in one write is left to the change.
    const t2 = two([]);
    t2.outbox.added(Array.from({ length: MAX_TOLD + 1 }, () => el()));
    expect(t2.tell({}).map((f) => f.t)).not.toContain("put");
  });
});

describe("elements from others", () => {
  const good = () => el({ text: "hi", style: JSON.stringify({ bold: true }) });

  it("are taken when every field makes sense", () => {
    const e = good();
    expect(readElement(JSON.parse(JSON.stringify(e)))).toEqual(e);
    expect(readElement({ ...e, deleted_at: 5 })?.deleted_at, "never deleted").toBeNull();
  });

  it("are taken as the app makes them: templates, colours, strokes, lines and free ends", () => {
    const made: BoardElement[] = BUILT_IN.flatMap(templateElements);
    for (const key of COLORS) made.push(el({ fill_color: key, stroke_color: key }));
    made.push(el({ fill_color: "#A1b2C3", stroke_color: "my_key-2" }));
    const drawn = Array.from({ length: 30 }, (_, i) => ({ x: i * 7, y: Math.sin(i) * 40 }));
    const pressed = drawn.map((p, i) => ({ ...p, pressure: (i % 10) / 10 }));
    for (const [points, style] of [
      [drawn, null],
      [pressed, null],
      [drawn, JSON.stringify({ highlight: true })],
    ] as const) {
      for (const { box, points: stored } of storeStroke([...points], 0.5, 4)) {
        made.push(makeElement("b", "stroke", box, "a0", { points: stored, style }));
      }
    }
    // A line drawn right to left and upwards.
    made.push(
      makeElement("b", "shape", lineBetween({ x: 100, y: 100 }, { x: -50, y: -80 }), "a1", {
        shape: "line",
      }),
    );
    made.push(
      makeElement("b", "connector", { x: 0, y: 0, w: 0, h: 0 }, "a2", {
        ...placeEnds({ x: 300, y: 10 }, { x: -20, y: 200 }),
        style: JSON.stringify({ path: "elbow", start: "arrow" }),
      }),
    );
    made.push(el({ kind: "text", font_size: 48, text_align: "right", text: "🎉".repeat(6000) }));
    const refused = made.filter((e) => !readElement(JSON.parse(JSON.stringify(e))));
    expect(refused).toEqual([]);
    expect(made.length).toBeGreaterThan(100);
  });

  it("a style that came first in another order leaves nothing behind", () => {
    const sticky = el();
    const t = two([sticky]);
    const style = JSON.stringify({ end: "arrow", bold: true });
    t.theirs.apply([{ ...sticky, style }]);
    t.outbox.updated([], [{ id: sticky.id, patch: { style } }]);
    t.tell({});
    t.wait(16);
    expect(t.others.moved.size).toBe(0);
  });

  it("are refused when the canvas could not draw them", () => {
    const e = good();
    const bad: Array<Record<string, unknown>> = [
      { kind: "video" },
      { shape: "star" },
      { from_anchor: "middle" },
      { x: "1" },
      { w: -1 },
      { rotation: Number.NaN },
      { fill_color: "url(evil)" },
      { style: "{not json" },
      { style: "[1]" },
      { points: "not base64!" },
      { points: "AAAA" },
      { text: 7 },
      { text: "x".repeat(10_001) },
      { style: JSON.stringify({ x: "y".repeat(5000) }) },
      { locked: "no" },
      { id: "" },
      { rank: "" },
    ];
    for (const over of bad) expect(readElement({ ...e, ...over }), JSON.stringify(over)).toBeNull();
    expect(readElement(null)).toBeNull();
    expect(readElement([e])).toBeNull();
  });

  it("keep only the style the canvas knows, each of its type", () => {
    const style = JSON.stringify({ bold: true, opacity: 7, path: "zigzag", end: "arrow", x: 1 });
    expect(readElement({ ...good(), style })?.style).toBe(
      JSON.stringify({ bold: true, end: "arrow" }),
    );
  });

  it("are put on the open board, and patches only change what a gesture writes", () => {
    const sticky = el({ text: "a" });
    const t = two([sticky]);
    t.others.receive("pb", [{ t: "put", els: [{ ...el(), board_id: "elsewhere" }] }], 0);
    t.others.receive(
      "pb",
      [{ t: "patch", els: [[sticky.id, { text: "b", author_id: "me", kind: "frame" }]] }],
      0,
    );
    t.wait(16);
    const shown = [...t.others.moved.values()];
    expect(shown.map((e) => e.board_id)).toEqual(["b", "b"]);
    expect(t.others.moved.get(sticky.id)).toEqual({ ...sticky, text: "b" });
    // A patch that would make it undrawable is not taken.
    t.others.receive("pb", [{ t: "patch", els: [[sticky.id, { fill_color: "nope!" }]] }], 0);
    t.wait(16);
    expect(t.others.moved.get(sticky.id)?.fill_color).toBe(sticky.fill_color);
  });
});
