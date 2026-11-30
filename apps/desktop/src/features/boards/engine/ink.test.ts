import { describe, expect, it } from "vitest";
import vectors from "../../../../../../crates/core/test-vectors/board-points.json";
import type { BoardElement } from "../../../lib/types";
import {
  arrowHead,
  distanceToRoute,
  endOn,
  placeEnds,
  type Route,
  routeOf,
  storedEnds,
} from "./connector";
import type { Point } from "./geometry";
import {
  distanceToSegment,
  drawnInk,
  follow,
  type InkPoint,
  inkOf,
  MAX_POINTS,
  outlinePath,
  simplify,
  storeStroke,
} from "./ink";
import { makeElement } from "./make";
import type { Path } from "./painter";
import { decodePoints, encodePoints, STEPS } from "./points";
import { Scene } from "./scene";

describe("the points codec", () => {
  it("passes the vectors shared with the core", () => {
    for (const { points, encoded } of vectors.cases) {
      const list = points.map(([x = 0, y = 0, pressure]) => ({
        x,
        y,
        ...(pressure !== undefined && { pressure }),
      }));
      expect(encodePoints(list)).toBe(encoded);
      expect(decodePoints(encoded)).toEqual(list);
    }
    for (const bad of vectors.invalid) expect(decodePoints(bad), bad).toBeNull();
  });

  it("refuses what atob alone would take", () => {
    expect(decodePoints("AQ AA")).toBeNull();
    expect(decodePoints("AQAA\n")).toBeNull();
  });

  it("keeps a long stroke, corner to corner", () => {
    const points = Array.from({ length: 4000 }, (_, i) => ({
      x: i % 2 ? STEPS : 0,
      y: (i * 37) % (STEPS + 1),
      pressure: i % 256,
    }));
    expect(decodePoints(encodePoints(points))).toEqual(points);
  });
});

/** A stroke as an element, from what was drawn. */
function strokeOf(points: InkPoint[], width = 4): BoardElement {
  const [stored] = storeStroke(points, 0.5, width);
  if (!stored) throw new Error("nothing stored");
  return makeElement("b", "stroke", stored.box, "a0", {
    points: stored.points,
    stroke_width: width,
  });
}

const wave = (n: number): InkPoint[] =>
  Array.from({ length: n }, (_, i) => ({ x: 100 + i, y: 50 + 40 * Math.sin(i / 15) }));

/** The largest distance of a path's end points from the origin of a check. */
function ends(path: Path): Point[] {
  return path.flatMap((op) => (op[0] === "Z" ? [] : [{ x: op.at(-2), y: op.at(-1) } as Point]));
}

describe("strokes", () => {
  it("drop points that change nothing, and keep the line", () => {
    const drawn = wave(400);
    const kept = simplify(drawn, 0.5);
    expect(kept.length).toBeLessThan(80);
    expect([kept[0], kept.at(-1)]).toEqual([drawn[0], drawn.at(-1)]);
    // Every point drawn is near the line kept.
    for (const p of drawn) {
      const near = Math.min(
        ...kept.slice(1).map((b, i) => distanceToSegment(p, kept[i] as InkPoint, b)),
      );
      expect(near).toBeLessThanOrEqual(0.5);
    }
  });

  it("keep a straight line's change of pressure", () => {
    const points = Array.from({ length: 50 }, (_, i) => ({
      x: i,
      y: 0,
      pressure: i < 25 ? 0.2 : 0.9,
    }));
    expect(simplify(points, 0.5).length).toBe(2);
    expect(simplify(points, 0.5, 10).length).toBeGreaterThan(2);
  });

  it("come back from storage where they were drawn", () => {
    const e = strokeOf(wave(300));
    expect(e.x).toBeCloseTo(100);
    const { points, filled } = inkOf(e);
    expect(filled).toBe(false);
    expect(points[0]?.x).toBeCloseTo(0);
    expect(points[0]?.y).toBeCloseTo(50 - e.y, 1);
    expect(points.at(-1)?.x).toBeCloseTo(299, 0);
  });

  it("take few bytes", () => {
    expect((strokeOf(wave(600)).points ?? "").length).toBeLessThan(600);
  });

  it("of a pen are filled, of a mouse or an even pressure are not", () => {
    const pen = (p: (i: number) => number) => wave(60).map((q, i) => ({ ...q, pressure: p(i) }));
    expect(inkOf(strokeOf(pen((i) => i / 60))).filled).toBe(true);
    expect(inkOf(strokeOf(pen(() => 0.5))).filled).toBe(false);
  });

  it("may be a dot or a level line", () => {
    const dot = strokeOf([{ x: 5, y: 5 }]);
    expect([dot.x, dot.y, dot.w, dot.h]).toEqual([5, 5, 0, 0]);
    expect(inkOf(dot).path).toHaveLength(2);
    const level = strokeOf([
      { x: 0, y: 3 },
      { x: 90, y: 3 },
    ]);
    expect(inkOf(level).points.map((p) => [p.x, p.y])).toEqual([
      [0, 0],
      [90, 0],
    ]);
  });

  it("too long for one element become several that join", () => {
    const zigzag = Array.from({ length: MAX_POINTS + 500 }, (_, i) => ({ x: i, y: (i % 2) * 50 }));
    const parts = storeStroke(zigzag, 0.5, 2);
    expect(parts).toHaveLength(2);
    const [a, b] = parts.map((p) => p.box);
    expect((a?.x ?? 0) + (a?.w ?? 0)).toBe(b?.x);
  });

  it("are the same path while they are moved, another when resized", () => {
    const e = strokeOf(wave(100));
    const { path } = inkOf(e);
    expect(inkOf({ ...e, x: 500, rotation: 1 }).path).toBe(path);
    expect(inkOf({ ...e, w: e.w * 2 }).path).not.toBe(path);
  });

  it("have an outline around every point, without a number gone wrong", () => {
    const turns: InkPoint[] = [
      { x: 0, y: 0, pressure: 0.1 },
      { x: 50, y: 0, pressure: 1 },
      { x: 0, y: 1, pressure: 0.6 },
      { x: 0, y: 1, pressure: 0.6 },
      { x: 30, y: 30, pressure: 0 },
    ];
    const path = outlinePath(turns, 10);
    expect(path.at(-1)).toEqual(["Z"]);
    for (const p of ends(path)) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    const ys = ends(path).map((p) => p.y);
    // 10 wide at full pressure is 17.5 around (50, 0).
    expect(Math.min(...ys)).toBeLessThan(-7);
    expect(outlinePath([{ x: 1, y: 1, pressure: 1 }], 4).length).toBeGreaterThan(8);
    expect(outlinePath([], 4)).toEqual([]);
  });

  it("follow the pointer smoothly and end where it was lifted", () => {
    let points: InkPoint[] = [{ x: 0, y: 0 }];
    for (let i = 1; i <= 10; i++) points = [...points, follow(points, { x: 10 * i, y: 0 })];
    expect(points.at(-1)?.x).toBeGreaterThan(85);
    expect(points.at(-1)?.x).toBeLessThan(100);
    expect(drawnInk([...points, { x: 100, y: 0 }], 2).path.at(-1)).toEqual(["L", 100, 0]);
  });

  it("are hit along their line only", () => {
    const e = strokeOf([
      { x: 0, y: 0 },
      { x: 100, y: 100 },
    ]);
    const scene = new Scene();
    scene.load([e]);
    expect(scene.hit({ x: 50, y: 52 }, 2)?.id).toBe(e.id);
    expect(scene.hit({ x: 90, y: 10 }, 2)).toBeNull();
    expect(scene.strokesAt({ x: 20, y: 20 }, 1)).toHaveLength(1);
  });
});

const box = (over: Partial<BoardElement> = {}) =>
  makeElement("b", "sticky", { x: 0, y: 0, w: 100, h: 100 }, "a0", over);

function connect(from: BoardElement | Point, to: BoardElement | Point, style = {}): BoardElement {
  const at = (end: BoardElement | Point) => ({ x: end.x, y: end.y });
  return makeElement("b", "connector", { x: 0, y: 0, w: 0, h: 0 }, "a1", {
    ...placeEnds(at(from), at(to)),
    from_id: "id" in from ? from.id : null,
    from_anchor: "id" in from ? "center" : null,
    to_id: "id" in to ? to.id : null,
    to_anchor: "id" in to ? "center" : null,
    style: JSON.stringify(style),
  });
}

const near = (p: Point, x: number, y: number) => {
  expect(p.x).toBeCloseTo(x);
  expect(p.y).toBeCloseTo(y);
};

describe("connectors", () => {
  const a = box();
  const b = box({ x: 300, y: 0 });
  const find = (id: string) => [a, b].find((e) => e.id === id);

  it("store their ends whichever way they go", () => {
    for (const [from, to] of [
      [
        { x: 0, y: 0 },
        { x: 10, y: 20 },
      ],
      [
        { x: 10, y: 0 },
        { x: 0, y: 20 },
      ],
      [
        { x: 10, y: 20 },
        { x: 10, y: 0 },
      ],
    ] as Array<[Point, Point]>) {
      const e = makeElement(
        "b",
        "connector",
        { x: 0, y: 0, w: 0, h: 0 },
        "a0",
        placeEnds(from, to),
      );
      expect(storedEnds(e)).toEqual([from, to]);
    }
  });

  it("go from edge to edge of what they are attached to", () => {
    const route = routeOf(connect(a, b), find);
    near(route.from, 100, 50);
    near(route.to, 300, 50);
    near(route.middle, 200, 50);
  });

  it("leave an ellipse at its outline", () => {
    const round = box({ kind: "shape", shape: "ellipse" });
    const far = { x: 550, y: 550 };
    const route = routeOf(connect(round, far), (id) => (id === round.id ? round : undefined));
    near(route.from, 50 + 50 * Math.SQRT1_2, 50 + 50 * Math.SQRT1_2);
  });

  it("keep to an anchor, turned with its element", () => {
    const turned = box({ rotation: Math.PI / 2 });
    const e = { ...connect(turned, { x: 500, y: 50 }), from_anchor: "top" as const };
    near(routeOf(e, (id) => (id === turned.id ? turned : undefined)).from, 100, 50);
  });

  it("turn only at right angles as an elbow, however the ends face", () => {
    const anchors = ["top", "right", "bottom", "left"] as const;
    for (const from of anchors) {
      for (const to of anchors) {
        for (const at of [
          { x: 300, y: 0 },
          { x: -300, y: 40 },
          { x: 20, y: 300 },
          { x: 150, y: -220 },
        ]) {
          const other = { ...b, ...at };
          const e = { ...connect(a, other, { path: "elbow" }), from_anchor: from, to_anchor: to };
          const { line } = routeOf(e, (id) => (id === a.id ? a : other));
          for (const [i, p] of line.slice(1).entries()) {
            const q = line[i] as Point;
            expect(p.x === q.x || p.y === q.y).toBe(true);
          }
        }
      }
    }
  });

  it("leave along the anchor's direction as a curve", () => {
    const e = { ...connect(a, b, { path: "curve" }), from_anchor: "bottom" as const };
    const { path, line } = routeOf(e, find);
    expect(path[1]?.[0]).toBe("C");
    near(line[0] as Point, 50, 100);
    expect((line[1] as Point).y).toBeGreaterThan(100);
  });

  it("follow their element in the scene, and stay put when it is gone", () => {
    const scene = new Scene();
    const e = connect(a, b);
    // Read before what it is attached to.
    scene.load([e, a, b]);
    near(scene.routeOf(e).to, 300, 50);
    scene.apply([{ ...b, y: 1000 }]);
    const moved = scene.routeOf(e);
    expect(moved.to.y).toBeGreaterThan(900);
    expect(scene.inArea({ x: 290, y: 980, w: 60, h: 60 }).map((x) => x.id)).toContain(e.id);
    expect(scene.connectorsOn([b.id])).toEqual([e]);
    scene.remove([b.id]);
    expect(scene.routeOf(e).to.y).toBeGreaterThan(900);
    expect(scene.extent()?.h).toBeGreaterThan(900);
  });

  it("are attached to an anchor when dropped near it, else to the element", () => {
    expect(endOn(a, { x: 98, y: 47 }, 1).anchor).toBe("right");
    expect(endOn(a, { x: 60, y: 60 }, 1).anchor).toBe("center");
    // Near is on the screen.
    expect(endOn(a, { x: 80, y: 50 }, 0.5).anchor).toBe("right");
  });

  it("end in an arrowhead that points along them", () => {
    const line = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ];
    const [tip, left] = arrowHead(line, false, 10);
    expect(tip).toEqual(["M", 100, 0]);
    expect(left?.[1]).toBeCloseTo(90);
    expect(arrowHead(line, true, 10)[0]).toEqual(["M", 0, 0]);
    expect(arrowHead([{ x: 1, y: 1 }], false, 10)).toEqual([]);
  });

  it("of no length are still a point", () => {
    const route: Route = routeOf(connect({ x: 5, y: 5 }, { x: 5, y: 5 }), () => undefined);
    near(route.middle, 5, 5);
    expect(distanceToRoute(route, { x: 5, y: 8 })).toBeCloseTo(3);
  });
});
