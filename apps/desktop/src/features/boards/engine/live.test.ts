import { beforeEach, describe, expect, it } from "vitest";
import type { BoardElement } from "../../../lib/types";
import { Trail } from "./laser";
import {
  type Doing,
  type Frame,
  MAX_BATCH,
  MAX_NAMED,
  MAX_SENT,
  Others,
  Outbox,
  readFrame,
  SETTLE_MS,
} from "./live";
import { makeElement } from "./make";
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
  laser: new Trail(),
};

/** Bob's board and Ada's, with the same elements; `tell` is the way between them. */
function two(elements: BoardElement[]) {
  const [mine, theirs] = [new Scene(), new Scene()];
  mine.load(elements);
  theirs.load(elements);
  const outbox = new Outbox(mine);
  const others = new Others(theirs);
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
    t.outbox.updated([done], [a.id]);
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
    t.outbox.updated([{ ...e, x: 100 }], [e.id]);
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
    t.outbox.updated([done], [e.id]);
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
    t.outbox.updated(
      moved,
      moved.map((e) => e.id),
    );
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
    t.outbox.added([made.id]);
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
      t.outbox.updated(last, ids);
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
