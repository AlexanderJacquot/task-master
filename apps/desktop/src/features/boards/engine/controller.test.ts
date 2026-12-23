import { beforeEach, describe, expect, it } from "vitest";
import { patchElement } from "../../../lib/boards";
import type { BoardComment, BoardElement } from "../../../lib/types";
import { placeEnds } from "./connector";
import { BoardController, canBecomeTask, type Pointer } from "./controller";
import { bounds } from "./geometry";
import {
  align,
  copies,
  distribute,
  lineEnds,
  type Patch,
  resizeOne,
  type restack,
  snapTo,
  turn,
} from "./gestures";
import { inkOf } from "./ink";
import { makeElement } from "./make";
import { Scene } from "./scene";
import { styleOf } from "./style";

let rank = 0;
function el(over: Partial<BoardElement> = {}): BoardElement {
  const at = { x: 0, y: 0, w: 100, h: 50 };
  return makeElement("b", "sticky", at, `a${rank++ % 10}`, over);
}

/** A board that writes to its scene, and records each write as one step. */
function board(elements: BoardElement[]) {
  const scene = new Scene();
  scene.load(elements);
  const log: Array<{ add?: BoardElement[]; update?: Patch[]; remove?: string[] }> = [];
  const c = new BoardController(
    scene,
    "b",
    {
      add: (list) => {
        log.push({ add: list });
        scene.apply(list);
      },
      update: (patches) => {
        log.push({ update: patches });
        scene.apply(
          patches.map(({ id, patch }) => patchElement(scene.get(id) as BoardElement, patch, 2)),
        );
      },
      remove: (ids) => {
        log.push({ remove: ids });
        scene.remove(ids);
      },
    },
    (text, font) => text.length * Number.parseFloat(font.match(/([\d.]+)px/)?.[1] ?? "10") * 0.5,
    () => {},
  );
  c.size = { w: 1000, h: 800 };
  const at = (x: number, y: number, over: Partial<Pointer> = {}): Pointer => ({
    x,
    y,
    button: 0,
    shift: false,
    alt: false,
    mod: false,
    ...over,
  });
  const drag = (from: [number, number], to: [number, number], over: Partial<Pointer> = {}) => {
    c.pointerDown(at(...from, over));
    c.pointerMove(at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, over));
    c.pointerMove(at(...to, over));
    c.pointerUp(at(...to, over));
  };
  const click = (x: number, y: number, over: Partial<Pointer> = {}) => {
    c.pointerDown(at(x, y, over));
    c.pointerUp(at(x, y, over));
  };
  const key = (k: string, over: { shift?: boolean; mod?: boolean; alt?: boolean } = {}) =>
    c.keyDown({ key: k, shift: false, mod: false, alt: false, ...over });
  const get = (id: string) => scene.get(id) as BoardElement;
  return { c, scene, log, at, drag, click, key, get };
}

beforeEach(() => {
  rank = 0;
});

describe("selecting", () => {
  it("clicks, shift-clicks and clears", () => {
    const [a, b] = [el(), el({ x: 300 })];
    const t = board([a, b]);
    t.click(10, 10);
    expect([...t.c.selection]).toEqual([a.id]);
    t.click(310, 10, { shift: true });
    expect(t.c.selection.size).toBe(2);
    t.click(10, 10, { shift: true });
    expect([...t.c.selection]).toEqual([b.id]);
    t.click(700, 700);
    expect(t.c.selection.size).toBe(0);
    expect(t.log).toEqual([]);
  });

  it("selects what a marquee holds, added to the selection with Shift", () => {
    const [a, b, c] = [el(), el({ x: 300 }), el({ x: 600 })];
    const t = board([a, b, c]);
    t.drag([-10, -10], [420, 100]);
    expect(new Set(t.c.selection)).toEqual(new Set([a.id, b.id]));
    t.drag([590, -10], [720, 100], { shift: true });
    expect(t.c.selection.size).toBe(3);
  });

  it("Escape cancels a drag, then leaves the tool, then the selection, then is the app's", () => {
    const a = el();
    const t = board([a]);
    t.c.pointerDown(t.at(10, 10));
    t.c.pointerMove(t.at(200, 10));
    expect(t.c.preview.size).toBe(1);
    expect(t.key("Escape")).toBe(true);
    expect(t.c.preview.size).toBe(0);
    t.c.pointerUp(t.at(200, 10));
    expect(t.log).toEqual([]);
    t.c.setTool("sticky");
    t.key("Escape");
    expect(t.c.tool).toBe("select");
    expect(t.key("Escape")).toBe(true);
    expect(t.c.selection.size).toBe(0);
    expect(t.key("Escape")).toBe(false);
  });
});

describe("moving", () => {
  it("writes one step for the whole selection, on release", () => {
    const [a, b] = [el(), el({ x: 300 })];
    const t = board([a, b]);
    t.key("a", { mod: true });
    t.drag([10, 10], [110, 260], { mod: true });
    expect(t.log).toHaveLength(1);
    expect([t.get(a.id).x, t.get(a.id).y, t.get(b.id).x]).toEqual([100, 250, 400]);
  });

  it("moves by world units at any zoom", () => {
    const a = el();
    const t = board([a]);
    t.c.setCamera({ x: 0, y: 0, zoom: 0.5 });
    t.drag([10, 10], [60, 10], { mod: true });
    expect(t.get(a.id).x).toBe(100);
  });

  it("keeps the hidden set the same object while dragging", () => {
    const t = board([el()]);
    t.c.pointerDown(t.at(10, 10));
    t.c.pointerMove(t.at(60, 10));
    const { hidden } = t.c;
    t.c.pointerMove(t.at(90, 10));
    expect(t.c.hidden).toBe(hidden);
  });

  it("takes along what a frame holds, and frames what is dropped in one", () => {
    const frame = el({ kind: "frame", x: 200, y: 200, w: 300, h: 300, rank: "Zz" });
    const held = el({ x: 220, y: 220, frame_id: frame.id });
    const loose = el({ x: 600, y: 220 });
    const t = board([frame, held, loose]);
    // By its border.
    t.drag([200, 400], [250, 400], { mod: true });
    expect(t.get(held.id)).toMatchObject({ x: 270, frame_id: frame.id });
    t.drag([610, 230], [310, 330], { mod: true });
    expect(t.get(loose.id).frame_id).toBe(frame.id);
    expect(t.log).toHaveLength(2);
    t.drag([310, 330], [810, 630], { mod: true });
    expect(t.get(loose.id).frame_id).toBeNull();
  });

  it("leaves locked elements where they are", () => {
    const a = el({ locked: true });
    const t = board([a]);
    t.drag([10, 10], [200, 10]);
    expect(t.log).toEqual([]);
    expect(t.c.handles()).toEqual([]);
    expect(t.key("Delete")).toBe(false);
  });

  it("Alt-drag leaves the original and moves a copy", () => {
    const a = el({ text: "x" });
    const t = board([a]);
    t.drag([10, 10], [310, 10], { alt: true, mod: true });
    expect(t.log).toHaveLength(1);
    const made = t.log[0]?.add?.[0];
    expect(made).toMatchObject({ x: 300, text: "x" });
    expect(made?.id).not.toBe(a.id);
    expect(t.get(a.id).x).toBe(0);
    expect([...t.c.selection]).toEqual([made?.id]);
  });

  it("goes on with the rest when one of the dragged is deleted elsewhere", () => {
    const [a, b] = [el(), el({ x: 300 })];
    const t = board([a, b]);
    t.key("a", { mod: true });
    t.c.pointerDown(t.at(10, 10));
    t.c.pointerMove(t.at(60, 10, { mod: true }));
    t.scene.remove([b.id]);
    t.c.prune();
    t.c.pointerMove(t.at(110, 10, { mod: true }));
    t.c.pointerUp(t.at(110, 10));
    expect(t.log).toHaveLength(1);
    expect(t.log[0]?.update?.map((p) => p.id)).toEqual([a.id]);
  });

  it("nudges with the arrows, ten times as far with Shift", () => {
    const a = el();
    const t = board([a]);
    t.click(10, 10);
    t.key("ArrowRight");
    t.key("ArrowDown", { shift: true });
    expect(t.get(a.id)).toMatchObject({ x: 1, y: 10 });
  });
});

describe("resizing and turning", () => {
  it("keeps the opposite corner in place, rotated or not", () => {
    for (const rotation of [0, 0.7, Math.PI / 2]) {
      const e = el({ rotation });
      const corner = bounds({ ...e, x: e.x, y: e.y, w: 0.0001, h: 0.0001, rotation: 0 });
      expect(corner).toBeDefined();
      const patch = resizeOne(e, "se", { x: 300, y: 300 }, false);
      const after = { ...e, ...patch } as BoardElement;
      const nw = (r: BoardElement) => {
        const c = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
        const [s, k] = [Math.sin(r.rotation), Math.cos(r.rotation)];
        return {
          x: c.x - (r.w / 2) * k + (r.h / 2) * s,
          y: c.y - (r.w / 2) * s - (r.h / 2) * k,
        };
      };
      expect(nw(after).x).toBeCloseTo(nw(e).x);
      expect(nw(after).y).toBeCloseTo(nw(e).y);
    }
  });

  it("keeps the ratio with Shift and never collapses", () => {
    const e = el();
    expect(resizeOne(e, "se", { x: 200, y: 60 }, true)).toMatchObject({ w: 200, h: 100 });
    expect(resizeOne(e, "e", { x: -50, y: 0 }, false).w).toBeGreaterThan(0);
  });

  it("resizes by a handle in one step", () => {
    const a = el();
    const t = board([a]);
    t.click(10, 10);
    t.drag([100, 50], [160, 90]);
    expect(t.log).toHaveLength(1);
    expect(t.get(a.id)).toMatchObject({ x: 0, y: 0, w: 160, h: 90 });
  });

  it("turns elements around their common centre, frames staying upright", () => {
    const [a, f] = [el(), el({ kind: "frame", x: 100 })];
    const patches = turn([a, f], { x: 100, y: 25 }, Math.PI);
    expect(patches[0]?.patch.x).toBeCloseTo(100);
    expect(Math.abs(patches[0]?.patch.rotation ?? 0)).toBeCloseTo(Math.PI);
    expect(patches[1]?.patch.rotation).toBeUndefined();
  });

  it("lines up with the nearest edge within reach", () => {
    const box = { x: 103, y: 500, w: 50, h: 50 };
    const snapped = snapTo(box, [{ x: 100, y: 0, w: 80, h: 80 }], 6);
    expect([snapped.dx, snapped.dy]).toEqual([-3, 0]);
    expect(snapped.guides).toHaveLength(1);
    expect(snapTo(box, [{ x: 130, y: 0, w: 80, h: 80 }], 1).guides).toEqual([]);
  });
});

describe("ink", () => {
  it("draws a stroke in one step, and stays with the pen", () => {
    const t = board([]);
    t.key("p");
    t.c.pens.pen = { color: "red", width: 6 };
    t.drag([100, 100], [300, 200]);
    expect(t.log).toHaveLength(1);
    expect(t.log[0]?.add?.[0]).toMatchObject({
      kind: "stroke",
      x: 100,
      y: 100,
      w: 200,
      h: 100,
      stroke_color: "red",
      stroke_width: 6,
      style: null,
    });
    expect(t.c.tool).toBe("pen");
    expect(t.c.selection.size).toBe(0);
    t.key("m");
    t.drag([0, 0], [50, 0]);
    expect(styleOf(t.log[1]?.add?.[0] as BoardElement)).toEqual({ highlight: true });
  });

  it("takes every position a pen reports, with its pressure", () => {
    const t = board([]);
    t.c.setTool("pen");
    t.c.pointerDown(t.at(0, 0, { pressure: 0.2 }));
    const all = [20, 40, 60].map((x) => t.at(x, x === 40 ? 30 : 0, { pressure: x / 60 }));
    t.c.pointerMove(t.at(60, 0, { pressure: 1 }), all);
    expect(t.c.drawing()?.points).toHaveLength(5);
    t.c.pointerUp(t.at(60, 0));
    const made = t.log[0]?.add?.[0] as BoardElement;
    expect(inkOf(made).filled).toBe(true);
    expect(made.h).toBeGreaterThan(5);
  });

  it("Escape leaves nothing of a stroke being drawn", () => {
    const t = board([]);
    t.c.setTool("pen");
    t.c.pointerDown(t.at(0, 0));
    t.c.pointerMove(t.at(50, 50));
    t.key("Escape");
    t.c.pointerUp(t.at(50, 50));
    expect(t.log).toEqual([]);
    expect(t.c.drawing()).toBeNull();
  });

  it("is erased by whole strokes, in one step, whatever the speed", () => {
    const t = board([]);
    t.c.setTool("pen");
    for (const x of [100, 200, 300]) t.drag([x, 0], [x, 100]);
    const locked = t.log[2]?.add?.[0] as BoardElement;
    t.scene.apply([{ ...locked, locked: true }]);
    const other = el({ x: 400 });
    t.scene.apply([other]);
    t.key("e");
    t.drag([50, 50], [500, 20]);
    expect(t.log).toHaveLength(4);
    expect(t.log[3]?.remove).toHaveLength(2);
    expect(t.scene.size).toBe(2);
    expect(t.c.hidden.size).toBe(0);
  });

  it("is erased with a pen's other end, whatever the tool", () => {
    const t = board([]);
    t.c.setTool("pen");
    t.drag([100, 0], [100, 100]);
    t.drag([50, 50], [150, 50], { button: 5 });
    expect(t.log[1]?.remove).toHaveLength(1);
    expect(t.c.eraserAt).toBeNull();
  });
});

describe("connecting", () => {
  it("attaches to what it is drawn from and to", () => {
    const [a, b] = [el({ h: 100 }), el({ x: 400, h: 100 })];
    const t = board([a, b]);
    t.key("c");
    // From the middle of one to the left side's anchor of the other.
    t.drag([50, 50], [402, 48]);
    const made = t.log[0]?.add?.[0] as BoardElement;
    expect(made).toMatchObject({
      kind: "connector",
      rotation: 0,
      from_id: a.id,
      from_anchor: "center",
      to_id: b.id,
      to_anchor: "left",
    });
    expect(t.c.tool).toBe("select");
    expect([...t.c.selection]).toEqual([made.id]);
    expect(t.c.handles()).toHaveLength(2);
  });

  it("may end anywhere, and not on the element it starts from", () => {
    const a = el({ h: 100 });
    const t = board([a]);
    t.c.setTool("connector");
    t.drag([50, 50], [300, 300]);
    expect(t.log[0]?.add?.[0]).toMatchObject({ from_id: a.id, to_id: null });
    t.c.setTool("connector");
    t.drag([10, 10], [60, 60]);
    expect(t.log[1]?.add?.[0]).toMatchObject({ from_id: a.id, to_id: null });
    t.c.setTool("connector");
    t.click(50, 50);
    expect(t.log).toHaveLength(2);
  });

  it("follows what it is attached to during a drag, and only that is written", () => {
    const [a, b] = [el({ h: 100 }), el({ x: 400, h: 100 })];
    const t = board([a, b]);
    t.c.setTool("connector");
    t.drag([50, 50], [450, 50]);
    const made = t.log[0]?.add?.[0] as BoardElement;
    t.c.pointerDown(t.at(410, 10));
    t.c.pointerMove(t.at(410, 310, { mod: true }));
    expect(t.c.hidden.has(made.id)).toBe(true);
    expect(t.c.moving().map((e) => e.id)).toContain(made.id);
    expect(t.c.route(made).to.y).toBeGreaterThan(250);
    t.c.pointerUp(t.at(410, 310));
    expect(t.log[1]?.update?.map((p) => p.id)).toEqual([b.id]);
    expect(t.scene.routeOf(made).to.y).toBeGreaterThan(250);
    expect(t.c.moving()).toEqual([]);
  });

  it("has its ends dragged off and on", () => {
    const [a, b] = [el({ h: 100 }), el({ x: 400, h: 100 })];
    const t = board([a, b]);
    t.c.setTool("connector");
    t.drag([50, 50], [450, 50]);
    const id = t.log[0]?.add?.[0]?.id as string;
    t.drag([400, 50], [300, 300]);
    expect(t.get(id)).toMatchObject({ from_id: a.id, to_id: null, to_anchor: null });
    const { to } = t.scene.routeOf(t.get(id));
    expect([to.x, to.y]).toEqual([300, 300]);
    t.drag([300, 300], [450, 60]);
    expect(t.get(id)).toMatchObject({ to_id: b.id, to_anchor: "center" });
    expect(t.log).toHaveLength(3);
  });

  it("moves by its free end only, and not at all when both are attached", () => {
    const [a, b] = [el({ h: 100 }), el({ x: 400, h: 100 })];
    const t = board([a, b]);
    t.c.setTool("connector");
    t.drag([50, 50], [450, 50]);
    t.drag([250, 50], [250, 200], { mod: true });
    expect(t.log).toHaveLength(1);
    t.c.setTool("connector");
    t.drag([50, 50], [50, 400]);
    const id = t.log[1]?.add?.[0]?.id as string;
    t.drag([50, 250], [150, 250], { mod: true });
    const { from, to } = t.scene.routeOf(t.get(id));
    expect([to.x, to.y]).toEqual([150, 400]);
    expect(from.y).toBeCloseTo(100);
    expect(t.get(id).from_id).toBe(a.id);
  });

  it("turns with the rest by its ends, never by an angle", () => {
    const made = makeElement("b", "connector", { x: 0, y: 0, w: 0, h: 0 }, "a1");
    const e = { ...made, ...placeEnds({ x: 0, y: 0 }, { x: 100, y: 0 }) };
    const [patch] = turn([e], { x: 50, y: 0 }, Math.PI / 2);
    expect(patch?.patch.rotation).toBeUndefined();
    const after = { ...e, ...patch?.patch };
    expect([after.x, after.y, after.w, after.h].map(Math.round)).toEqual([50, -50, 0, 100]);
  });

  it("copied without what it is attached to keeps its place", () => {
    const [a, b] = [el({ h: 100 }), el({ x: 400, h: 100 })];
    const t = board([a, b]);
    t.c.setTool("connector");
    t.drag([50, 50], [450, 50]);
    t.scene.apply([{ ...b, y: 500 }]);
    const copied = t.c.copied();
    const [alone] = copies(copied, "other", new Scene(), 0, 0);
    expect(alone).toMatchObject({ from_id: null, to_id: null });
    const other = new Scene();
    other.load([alone as BoardElement]);
    expect(other.routeOf(alone as BoardElement).to.y).toBeGreaterThan(450);
  });

  it("takes a label", () => {
    const t = board([el({ h: 100 }), el({ x: 400, h: 100 })]);
    t.c.setTool("connector");
    t.drag([50, 50], [450, 50]);
    const id = t.log[0]?.add?.[0]?.id as string;
    t.c.doubleClick(t.at(250, 50));
    expect(t.c.editing?.id).toBe(id);
    t.c.writeText("yes", true);
    expect(t.get(id).text).toBe("yes");
  });
});

describe("cards", () => {
  it("open instead of being edited, with a double click or Enter", () => {
    const e = el({ kind: "task", ref_id: "t1" });
    const t = board([e]);
    const opened: string[] = [];
    t.c.onOpen = (card) => opened.push(card.ref_id ?? "");
    t.c.doubleClick(t.at(50, 25));
    t.c.select([e.id]);
    expect(t.key("Enter")).toBe(true);
    expect(opened).toEqual(["t1", "t1"]);
    expect(t.c.editing).toBeNull();
    expect(t.scene.size).toBe(1);
  });

  it("are placed in the view, not on each other, or where they were dropped", () => {
    const frame = el({ kind: "frame", x: 100, y: 100, w: 300, h: 300, rank: "Zz" });
    const t = board([frame]);
    const first = t.c.cardElement("task", "t1");
    t.scene.apply([first]);
    const second = t.c.cardElement("task", "t2");
    expect([second.x - first.x, second.y - first.y]).toEqual([24, 24]);
    const dropped = t.c.cardElement("note", "n1", { x: 250, y: 250 });
    expect(dropped).toMatchObject({ kind: "note", ref_id: "n1", frame_id: frame.id });
    expect([dropped.x + dropped.w / 2, dropped.y + dropped.h / 2]).toEqual([250, 250]);
  });

  it("take connectors", () => {
    const [a, b] = [el({ kind: "task", ref_id: "t1" }), el({ x: 400 })];
    const t = board([a, b]);
    t.c.setTool("connector");
    t.drag([50, 25], [450, 25]);
    expect(t.log[0]?.add?.[0]).toMatchObject({ from_id: a.id, to_id: b.id });
  });

  it("can be made of what has something written on it", () => {
    expect(canBecomeTask(el({ text: "x" }))).toBe(true);
    expect(canBecomeTask(el({ text: "  " }))).toBe(false);
    expect(canBecomeTask(el({ text: "x", locked: true }))).toBe(false);
    expect(canBecomeTask(el({ text: "x", kind: "frame" }))).toBe(false);
  });
});

describe("images", () => {
  it("are placed side by side, no larger than the view, and keep their ratio", () => {
    const t = board([]);
    const made = t.c.imageElements([
      { w: 4000, h: 1000 },
      { w: 100, h: 100 },
    ]);
    expect(made.map((e) => [e.w, e.h])).toEqual([
      [600, 150],
      [100, 100],
    ]);
    expect((made[0]?.x ?? 0) + 600 + 24).toBe(made[1]?.x);
    expect((made[0]?.rank ?? "") < (made[1]?.rank ?? "")).toBe(true);
    t.scene.apply(made);
    t.c.select([made[0]?.id as string]);
    expect(t.c.handles().map((h) => h.handle)).toEqual(["nw", "ne", "se", "sw", "rotate"]);
  });
});

describe("the grid", () => {
  it("takes what no guide does, and nothing with Ctrl", () => {
    const a = el();
    const t = board([a]);
    t.c.snapGrid = true;
    t.drag([10, 10], [45, 78]);
    expect(t.get(a.id)).toMatchObject({ x: 24, y: 72 });
    t.drag([40, 80], [50, 90], { mod: true });
    expect(t.get(a.id)).toMatchObject({ x: 34, y: 82 });
  });

  it("keeps to the axis of a Shift-drag", () => {
    const a = el({ x: 5, y: 5 });
    const t = board([a]);
    t.c.snapGrid = true;
    t.drag([10, 10], [110, 15], { shift: true });
    expect(t.get(a.id)).toMatchObject({ x: 96, y: 5 });
  });

  it("is where shapes are drawn and resized to", () => {
    const t = board([]);
    t.c.snapGrid = true;
    t.c.setTool("rect");
    t.drag([20, 30], [140, 130]);
    const made = t.log[0]?.add?.[0] as BoardElement;
    expect(made).toMatchObject({ x: 24, y: 24, w: 120, h: 96 });
    t.drag([144, 120], [200, 200]);
    expect(t.get(made.id)).toMatchObject({ x: 24, y: 24, w: 168, h: 168 });
  });
});

describe("lines and texts", () => {
  it("moves one end of a line, the other staying", () => {
    const t = board([]);
    t.c.setTool("line");
    t.drag([100, 100], [300, 100]);
    const id = t.log[0]?.add?.[0]?.id as string;
    expect(t.c.handles()).toHaveLength(2);
    t.drag([300, 100], [100, 350]);
    const [from, to] = lineEnds(t.get(id));
    expect([from.x, from.y, to.x, to.y].map(Math.round)).toEqual([100, 100, 100, 350]);
    t.drag([100, 100], [98, 600], { shift: true });
    const [end] = lineEnds(t.get(id));
    expect([end.x, end.y].map(Math.round)).toEqual([100, 600]);
  });

  it("keeps a text as high as its lines, turned or not", () => {
    for (const rotation of [0, 0.5]) {
      const a = el({ kind: "text", text: "some words to wrap here", w: 240, h: 26, rotation });
      const t = board([a]);
      const corner = lineEnds(a)[0];
      t.c.select([a.id]);
      t.c.style(() => ({ font_size: 40 }));
      expect(t.get(a.id).h).toBeGreaterThan(100);
      expect(lineEnds(t.get(a.id))[0].x).toBeCloseTo(corner.x, 1);
      expect(lineEnds(t.get(a.id))[0].y).toBeCloseTo(corner.y, 1);
    }
  });

  it("is made wider by its sides, in one step", () => {
    const a = el({ kind: "text", text: "some words to wrap here", w: 100, h: 78 });
    const t = board([a]);
    t.click(10, 10);
    expect(t.c.handles().map((h) => h.handle)).toEqual(["e", "w", "rotate"]);
    t.drag([100, 39], [400, 60]);
    expect(t.log).toHaveLength(1);
    expect(t.get(a.id)).toMatchObject({ x: 0, y: 0, w: 400, h: 26 });
  });

  it("turns bold on for all, then off", () => {
    const [a, b] = [el({ style: '{"bold":true,"opacity":0.5}' }), el({ x: 300 })];
    const t = board([a, b]);
    t.key("a", { mod: true });
    expect(t.key("b", { mod: true })).toBe(true);
    expect(styleOf(t.get(b.id))).toEqual({ bold: true });
    t.key("b", { mod: true });
    expect(styleOf(t.get(a.id))).toEqual({ opacity: 0.5 });
    expect(t.get(b.id).style).toBeNull();
  });
});

describe("frames", () => {
  it("are read in rows, and gone through with the arrows", () => {
    const f = (text: string, x: number, y: number) =>
      el({ kind: "frame", text, x, y, w: 400, h: 300 });
    const list = [f("4", 10, 900), f("2", 500, -40), f("1", 0, 0), f("3", 1000, 60)];
    const t = board(list);
    expect(t.scene.frames().map((e) => e.text)).toEqual(["1", "2", "3", "4"]);
    t.key("ArrowRight");
    expect(t.c.shownFrame).toBe(list[2]?.id);
    expect(t.c.selection.size).toBe(0);
    t.key("ArrowRight");
    expect(t.c.shownFrame).toBe(list[1]?.id);
    t.key("ArrowLeft");
    t.key("ArrowLeft");
    expect(t.c.shownFrame).toBe(list[2]?.id);
  });
});

describe("creating", () => {
  it("clicks a sticky into being, types in it, and goes back to selecting", () => {
    const t = board([]);
    expect(t.key("s")).toBe(true);
    t.click(500, 400);
    const e = t.log[0]?.add?.[0] as BoardElement;
    expect(e).toMatchObject({ kind: "sticky", x: 400, y: 300, w: 200, h: 200 });
    expect(t.c.editing).toEqual({ id: e.id, fresh: true });
    t.c.writeText("idea", true);
    expect(t.get(e.id).text).toBe("idea");
    expect(t.c.tool).toBe("select");
  });

  it("draws shapes, squared with Shift, and lines from end to end", () => {
    const t = board([]);
    t.c.setTool("ellipse");
    t.drag([100, 100], [50, 180], { shift: true });
    expect(t.log[0]?.add?.[0]).toMatchObject({ shape: "ellipse", x: 20, y: 100, w: 80, h: 80 });
    t.c.setTool("line");
    t.drag([100, 100], [100, 300]);
    const line = t.log[1]?.add?.[0];
    expect(line?.w).toBeCloseTo(200);
    expect(line?.rotation).toBeCloseTo(Math.PI / 2);
  });

  it("puts frames under everything and new elements in the frame they land in", () => {
    const a = el();
    const t = board([a]);
    t.c.setTool("frame");
    t.drag([-50, -50], [400, 400]);
    const frame = t.log[0]?.add?.[0] as BoardElement;
    expect(frame.rank < a.rank).toBe(true);
    t.c.setTool("sticky");
    t.click(200, 200);
    expect(t.log[1]?.add?.[0]?.frame_id).toBe(frame.id);
  });

  it("asks for a new frame's name, and keeps the frame without one", () => {
    const t = board([]);
    t.c.setTool("frame");
    t.drag([100, 100], [400, 400]);
    const id = t.log[0]?.add?.[0]?.id as string;
    expect(t.c.editing).toEqual({ id, fresh: true });
    t.c.writeText("", true);
    expect(t.c.editing).toBeNull();
    expect(t.scene.size).toBe(1);
    expect(t.log).toHaveLength(1);
  });

  it("names a frame with a double click above it", () => {
    const frame = el({ kind: "frame", x: 200, y: 200, w: 300, h: 300, rank: "Zz" });
    const t = board([frame]);
    t.click(220, 185);
    expect([...t.c.selection]).toEqual([frame.id]);
    t.c.doubleClick(t.at(220, 185));
    expect(t.c.editing?.id).toBe(frame.id);
    t.c.writeText("Ideas", true);
    expect(t.get(frame.id).text).toBe("Ideas");
    // Beside the name and well above it the board is still empty.
    t.click(480, 185);
    expect(t.c.selection.size).toBe(0);
    t.click(220, 150);
    expect(t.c.selection.size).toBe(0);
    // Connectors keep to the border.
    expect(t.scene.attachAt({ x: 220, y: 185 }, 5)).toBeNull();
  });

  it("removes a text nothing was typed in, and grows one with its lines", () => {
    const t = board([]);
    t.c.doubleClick(t.at(300, 300));
    const e = t.log[0]?.add?.[0] as BoardElement;
    t.c.writeText("one\ntwo\nthree", false);
    expect(t.get(e.id).h).toBe(78);
    expect(t.c.editing?.id).toBe(e.id);
    t.c.writeText("  ", true);
    expect(t.scene.size).toBe(0);
  });

  it("writes nothing when the text has not changed", () => {
    const a = el({ text: "same" });
    const t = board([a]);
    t.c.edit(a.id);
    t.c.writeText("same", true);
    expect(t.log).toEqual([]);
  });

  it("Tab writes the next sticky beside it", () => {
    const a = el({ fill_color: "pink" });
    const t = board([a]);
    t.c.nextSticky(a.id);
    expect(t.log[0]?.add?.[0]).toMatchObject({ x: 124, fill_color: "pink" });
    expect(t.c.editing?.id).toBe(t.log[0]?.add?.[0]?.id);
  });
});

describe("z-order, alignment and copies", () => {
  const order = (scene: Scene) => scene.all().map((e) => e.text);

  it("restacks, keeping the selection's own order", () => {
    const list = ["1", "2", "3", "4"].map((text, i) => el({ text, rank: `a${i}` }));
    const ids = (...texts: string[]) =>
      new Set(list.filter((e) => texts.includes(e.text ?? "")).map((e) => e.id));
    const stacked = (to: Parameters<typeof restack>[2], ...texts: string[]) => {
      const t = board(list);
      t.c.select(ids(...texts));
      t.c.stack(to);
      return order(t.scene).join("");
    };
    expect(stacked("front", "1", "3")).toBe("2413");
    expect(stacked("back", "2", "4")).toBe("2413");
    expect(stacked("forward", "2")).toBe("1324");
    expect(stacked("backward", "3")).toBe("1324");
    expect(stacked("front", "4")).toBe("1234");
  });

  it("restacks past elements that share a rank", () => {
    const [a, b, c] = [el({ rank: "a1" }), el({ rank: "a1" }), el({ rank: "a0" })];
    const t = board([a, b, c]);
    const bottom = t.scene.all()[0] as BoardElement;
    t.c.select([bottom.id]);
    t.c.stack("forward");
    expect(t.scene.all()[0]?.id).not.toBe(bottom.id);
  });

  it("aligns on the common box", () => {
    const list = [el(), el({ x: 300, y: 80 })];
    expect(align(list, "right").map((p) => p.patch.x)).toEqual([300, 300]);
    expect(align(list, "middle").map((p) => p.patch.y)).toEqual([40, 40]);
    expect(align(list.slice(0, 1), "left")).toEqual([]);
  });

  it("aligns frames with what they hold", () => {
    const frame = el({ kind: "frame", x: 200, y: 100, w: 300, h: 300, rank: "Zz" });
    const held = el({ x: 220, y: 120, frame_id: frame.id });
    const other = el({ x: 0, y: 0 });
    const t = board([frame, held, other]);
    t.key("a", { mod: true });
    t.c.alignSelection("left");
    expect(t.log).toHaveLength(1);
    expect([t.get(frame.id).x, t.get(held.id).x, t.get(other.id).x]).toEqual([0, 20, 0]);
    expect(t.get(held.id).frame_id).toBe(frame.id);
  });

  it("spaces evenly between the outermost", () => {
    const list = [el({ x: 0 }), el({ x: 500 }), el({ x: 110 })];
    const patches = distribute(list, "x");
    expect(patches.map((p) => p.patch.x)).toEqual([0, 250, 500]);
    expect(distribute(list.slice(0, 2), "x")).toEqual([]);
  });

  it("a nudge out of a frame leaves it", () => {
    const frame = el({ kind: "frame", x: 0, y: 0, w: 60, h: 300, rank: "Zz" });
    const held = el({ x: 5, y: 10, frame_id: frame.id });
    const t = board([frame, held]);
    t.click(30, 20);
    t.key("ArrowRight", { shift: true });
    expect(t.log).toHaveLength(1);
    expect(t.get(held.id)).toMatchObject({ x: 15, frame_id: null });
  });

  it("copies keep their references among themselves and frames stay below", () => {
    const frame = el({ kind: "frame", rank: "Zz" });
    const held = el({ frame_id: frame.id });
    const scene = new Scene();
    scene.load([frame, held]);
    const [f2, h2] = copies([held, frame], "b", scene, 5, 5) as [BoardElement, BoardElement];
    expect(f2.kind).toBe("frame");
    expect(h2.frame_id).toBe(f2.id);
    expect(f2.rank < frame.rank && h2.rank > held.rank).toBe(true);
    // On another board, what is not copied along is not pointed at.
    const alone = copies([held], "other", new Scene(), 0, 0)[0];
    expect(alone).toMatchObject({ board_id: "other", frame_id: null });
  });

  it("duplicates and deletes the selection with the keyboard", () => {
    const t = board([el()]);
    t.click(10, 10);
    expect(t.key("d", { mod: true })).toBe(true);
    expect(t.scene.size).toBe(2);
    expect(t.key("Delete")).toBe(true);
    expect(t.scene.size).toBe(1);
  });
});

describe("view", () => {
  it("pans with Space, the middle button and the hand, and zooms around the pointer", () => {
    const t = board([el()]);
    t.key(" ");
    t.drag([500, 500], [400, 450]);
    expect(t.c.camera).toMatchObject({ x: 100, y: 50 });
    t.c.keyUp(" ");
    t.drag([500, 500], [400, 450], { button: 1 });
    expect(t.c.camera).toMatchObject({ x: 200, y: 100 });
    expect(t.log).toEqual([]);
    const under = { x: t.c.camera.x + 300, y: t.c.camera.y + 300 };
    t.c.wheel({ x: 300, y: 300 }, 0, -100, true);
    expect(t.c.camera.zoom).toBeGreaterThan(1);
    expect(t.c.camera.x + 300 / t.c.camera.zoom).toBeCloseTo(under.x);
  });

  it("leaves keys it has no use for to the app", () => {
    const t = board([el()]);
    for (const k of ["n", "g", "?", "i", "Delete", "Enter", "ArrowLeft"]) {
      expect(t.key(k)).toBe(false);
    }
    expect(t.key("k", { mod: true })).toBe(false);
    expect(t.key("z", { mod: true })).toBe(false);
  });
});

describe("comments", () => {
  const thread = (over: Partial<BoardComment>) =>
    ({ id: "t", element_id: null, x: null, y: null, parent_id: null, ...over }) as BoardComment;

  it("go on what is clicked: an element, a frame, a connector or the board", () => {
    const a = el({ rotation: Math.PI / 2 });
    const frame = el({ kind: "frame", x: 300, w: 200, h: 200 });
    const line = makeElement("b", "connector", { x: 0, y: 400, w: 100, h: 0 }, "b0", {});
    const t = board([a, frame, line]);
    const asked: unknown[] = [];
    t.c.onComment = (place) => asked.push(place);
    for (const [x, y] of [
      [50, 5],
      [400, 50],
      [50, 400],
      [700, 700],
    ] as const) {
      t.key("k");
      expect(t.c.tool).toBe("comment");
      t.click(x, y);
      expect(t.c.tool).toBe("select");
    }
    expect(asked).toEqual([
      // Turned a quarter, so its left end is at the top: 30 of its 100 down.
      { element_id: a.id, x: 0.3, y: 0.5 },
      { element_id: frame.id, x: 0.5, y: 0.25 },
      { element_id: line.id, x: null, y: null },
      { element_id: null, x: 700, y: 700 },
    ]);
    expect(t.log).toEqual([]);
    // Where they were put is where they are.
    t.c.threads = asked.map((place, i) => thread({ ...(place as object), id: `t${i}` }));
    const at = t.c.pins().map((p) => [Math.round(p.at.x), Math.round(p.at.y)]);
    expect(at).toEqual([
      [50, 5],
      [400, 50],
      [50, 400],
      [700, 700],
    ]);
  });

  it("follow their element, also while it is dragged, and hide with it", () => {
    const e = el();
    const t = board([e]);
    t.c.threads = [thread({ element_id: e.id })];
    expect(t.c.pins()[0]?.at).toEqual({ x: 100, y: 0 });
    t.c.pointerDown(t.at(20, 20));
    t.c.pointerMove(t.at(120, 20, { mod: true }));
    expect(t.c.pins()[0]?.at).toEqual({ x: 200, y: 0 });
    t.c.pointerUp(t.at(120, 20, { mod: true }));
    expect(t.c.pins()[0]?.at).toEqual({ x: 200, y: 0 });
    expect(t.c.pins(() => ({ ...e, x: 900 }))[0]?.at).toEqual({ x: 1000, y: 0 });
    t.scene.remove([e.id]);
    expect(t.c.pins()).toEqual([]);
  });

  it("a pin is opened by a click, and not by a pen", () => {
    const e = el({ x: 100, y: 100 });
    const t = board([e]);
    t.c.threads = [thread({ x: 110, y: 130 })];
    const opened: string[] = [];
    t.c.onThread = (id) => opened.push(id);
    // Its middle is up and to the right of its tip.
    t.click(123, 117);
    expect(opened).toEqual(["t"]);
    expect(t.c.selection.size).toBe(0);
    expect(t.c.cursor({ x: 123, y: 117 })).toBe("pointer");
    t.key("p");
    t.click(123, 117);
    expect(opened).toHaveLength(1);
    t.c.setTool("select");
    t.click(150, 145);
    expect(t.c.selection.has(e.id)).toBe(true);
  });
});

describe("an image's anchor dots", () => {
  const picture = (over: Partial<BoardElement> = {}) =>
    el({ kind: "image", id: "img", x: 100, y: 100, w: 200, h: 120, ...over });
  const connector = (log: ReturnType<typeof board>["log"]) => log.at(-1)?.add?.[0] as BoardElement;

  it("shows one on each side of a lone selected image", () => {
    const { c, click } = board([picture()]);
    expect(c.dots()).toEqual([]);
    click(150, 130);
    expect(c.dots().map((d) => [d.end.anchor, d.at])).toEqual([
      ["top", { x: 200, y: 100 }],
      ["right", { x: 300, y: 160 }],
      ["bottom", { x: 200, y: 220 }],
      ["left", { x: 100, y: 160 }],
    ]);
    expect(c.cursor({ x: 300, y: 160 })).toBe("crosshair");
    expect(c.cursor({ x: 150, y: 130 })).toBe("move");
  });

  it("drags an arrow out of a dot to another element, and selects it", () => {
    const other = el({ id: "st", x: 500, y: 130, w: 100, h: 60 });
    const { c, click, drag, log, get } = board([picture(), other]);
    click(150, 130);
    drag([303, 158], [550, 160]);
    const made = connector(log);
    expect(made).toMatchObject({
      kind: "connector",
      from_id: "img",
      from_anchor: "right",
      to_id: "st",
      to_anchor: "center",
    });
    expect([...c.selection]).toEqual([made.id]);
    expect(c.tool).toBe("select");
    expect(c.dots()).toEqual([]);
    expect(get("img")).toMatchObject({ x: 100, y: 100 });
  });

  it("leaves a free end where it is dropped on nothing", () => {
    const { click, drag, log } = board([picture()]);
    click(150, 130);
    drag([200, 220], [200, 400]);
    expect(connector(log)).toMatchObject({ from_id: "img", from_anchor: "bottom", to_id: null });
  });

  it("writes nothing for a click on a dot", () => {
    const { c, click, log } = board([picture()]);
    click(150, 130);
    click(300, 160);
    expect(log).toEqual([]);
    expect([...c.selection]).toEqual(["img"]);
  });

  it("hides them while the image is moved, which a drag beside them still does", () => {
    const { c, at, click, log } = board([picture()]);
    click(150, 130);
    c.pointerDown(at(150, 130));
    c.pointerMove(at(190, 150));
    expect(c.dots()).toEqual([]);
    c.pointerUp(at(190, 150));
    expect(log.at(-1)?.update?.[0]?.id).toBe("img");
    expect(c.dots()).toHaveLength(4);
  });

  it("turns them with the image, and offers them on a locked one", () => {
    const { c, click, drag, log } = board([picture({ rotation: Math.PI / 2, locked: true })]);
    click(200, 160);
    const right = c.dots().find((d) => d.end.anchor === "right")?.at as { x: number; y: number };
    expect(right.x).toBeCloseTo(200);
    expect(right.y).toBeCloseTo(260);
    drag([right.x, right.y], [200, 500]);
    expect(connector(log)).toMatchObject({ from_id: "img", from_anchor: "right" });
  });

  it("offers none on other elements, several, a small picture or with another tool", () => {
    const sticky = el({ id: "st", x: 500, y: 130, w: 100, h: 60 });
    const { c, click, key } = board([picture(), sticky]);
    click(550, 160);
    expect(c.dots()).toEqual([]);
    click(150, 130, { shift: true });
    expect(c.dots()).toEqual([]);
    click(700, 700);
    click(150, 130);
    c.camera = { x: 0, y: 0, zoom: 0.25 };
    expect(c.dots()).toEqual([]);
    c.camera = { x: 0, y: 0, zoom: 1 };
    key("h");
    expect(c.dots()).toEqual([]);
  });
});

describe("a board one may only look at (ADR 048)", () => {
  it("is selected, panned and commented on, never changed", () => {
    const a = el();
    const { c, log, drag, click, key, at, get } = board([a]);
    c.readOnly = true;
    click(50, 25);
    expect([...c.selection]).toEqual([a.id]);
    expect(c.handles()).toEqual([]);
    drag([50, 25], [300, 300]);
    expect([get(a.id).x, get(a.id).y]).toEqual([0, 0]);
    for (const k of ["Delete", "ArrowUp", "Enter"]) key(k);
    for (const k of ["d", "b", "]"]) key(k, { mod: true });
    c.doubleClick(at(50, 25));
    c.doubleClick(at(600, 600));
    expect(c.editing).toBeNull();
    expect(c.pasteText("hello")).toBe(false);
    expect(c.pasteHere([el()])).toBe(false);
    // The keys and the pen's other end reach no tool that draws.
    for (const k of ["p", "e", "s", "t", "r", "c"]) {
      key(k);
      expect(c.tool).toBe("select");
    }
    drag([10, 10], [90, 40], { button: 5 });
    expect(log).toEqual([]);

    let placed = 0;
    c.onComment = () => {
      placed += 1;
    };
    key("k");
    click(50, 25);
    expect(placed).toBe(1);
    key("h");
    drag([500, 500], [400, 450]);
    expect(c.camera.x).toBe(100);
  });
});
