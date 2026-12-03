// Where a connector goes: from an element's anchor, or a free point, to another.

import type { BoardElementPatch } from "../../../lib/boards";
import type { Anchor, BoardElement } from "../../../lib/types";
import { anchorPoint, bounds, centerOf, inflate, type Point, type Rect, rotate } from "./geometry";
import { distanceToSegment } from "./ink";
import type { Path, PathOp } from "./painter";
import { decodePoints, encodePoints, STEPS } from "./points";
import { styleOf } from "./style";

export type Find = (id: string) => BoardElement | undefined;

/** A connector as it is drawn, in world units. */
export interface Route {
  from: Point;
  to: Point;
  path: Path;
  /** The path as straight pieces. */
  line: Point[];
  /** Half way along: where its label is. */
  middle: Point;
  /** Around the line. */
  box: Rect;
}

/** An end while it is drawn or dragged: on an element, or at a point. */
export interface End {
  at: Point;
  id: string | null;
  anchor: Anchor | null;
}

const SIDES = ["top", "right", "bottom", "left"] as const;
type Side = (typeof SIDES)[number];
const OUT: Record<Side, Point> = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};
/** How far an elbow goes straight on before its first turn. */
const STUB = 20;
const CURVE = 24;

/** Whether a connector can be attached to an element. */
export function attachable(e: BoardElement): boolean {
  return (
    e.kind !== "connector" && e.kind !== "stroke" && !(e.kind === "shape" && e.shape === "line")
  );
}

/** A connector's two free points, as its box and points store them. */
export function storedEnds(e: BoardElement): [Point, Point] {
  const points = e.points ? decodePoints(e.points) : null;
  const at = (p: { x: number; y: number }) => ({
    x: e.x + (p.x / STEPS) * e.w,
    y: e.y + (p.y / STEPS) * e.h,
  });
  return [at(points?.[0] ?? { x: 0, y: 0 }), at(points?.[1] ?? { x: STEPS, y: STEPS })];
}

/** The box and points of a connector from one point to another. */
export function placeEnds(
  from: Point,
  to: Point,
): Required<Pick<BoardElementPatch, "x" | "y" | "w" | "h" | "points">> {
  const step = (a: number, b: number) => (a > b ? STEPS : 0);
  return {
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    w: Math.abs(from.x - to.x),
    h: Math.abs(from.y - to.y),
    points: encodePoints([
      { x: step(from.x, to.x), y: step(from.y, to.y) },
      { x: step(to.x, from.x), y: step(to.y, from.y) },
    ]),
  };
}

/** What an end writes. */
export function endPatch(which: "from" | "to", end: End): BoardElementPatch {
  return which === "from"
    ? { from_id: end.id, from_anchor: end.anchor }
    : { to_id: end.id, to_anchor: end.anchor };
}

interface Resolved {
  at: Point;
  /** Away from the element, or null for a free end. */
  out: Point | null;
}

/** The side of an element that faces a point. */
function facing(e: BoardElement, p: Point): Side {
  const c = centerOf(e);
  const q = rotate(p, c, -e.rotation);
  const dx = (q.x - c.x) / Math.max(1, e.w);
  const dy = (q.y - c.y) / Math.max(1, e.h);
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? "right" : "left";
  return dy > 0 ? "bottom" : "top";
}

/** Where the line from an element's centre to a point leaves its outline. */
function edgeToward(e: BoardElement, p: Point): Point {
  const c = centerOf(e);
  const q = rotate(p, c, -e.rotation);
  const dx = q.x - c.x;
  const dy = q.y - c.y;
  const a = Math.abs(dx) / Math.max(1e-6, e.w / 2);
  const b = Math.abs(dy) / Math.max(1e-6, e.h / 2);
  const round = e.kind === "shape" ? e.shape : null;
  const reach =
    round === "ellipse" ? Math.hypot(a, b) : round === "diamond" ? a + b : Math.max(a, b);
  // The point is inside: the centre, as there is no edge on the way.
  if (reach <= 1) return c;
  return rotate({ x: c.x + dx / reach, y: c.y + dy / reach }, c, e.rotation);
}

function resolve(
  e: BoardElement | undefined,
  anchor: Anchor | null,
  toward: Point,
  straight: boolean,
): Resolved | null {
  if (!e) return null;
  const turned = (side: Side) => rotate(OUT[side], { x: 0, y: 0 }, e.rotation);
  if (anchor && anchor !== "center") return { at: anchorPoint(e, anchor), out: turned(anchor) };
  if (straight) return { at: edgeToward(e, toward), out: null };
  const side = facing(e, toward);
  return { at: anchorPoint(e, side), out: turned(side) };
}

/**
 * The way of a connector. An end on an element that is gone stays where `last` had it, until
 * the core says where that is.
 */
export function routeOf(e: BoardElement, find: Find, last?: Route): Route {
  const kind = styleOf(e).path ?? "straight";
  const [freeFrom, freeTo] = storedEnds(e);
  const a = e.from_id ? find(e.from_id) : undefined;
  const b = e.to_id ? find(e.to_id) : undefined;
  const placed = (
    id: string | null,
    on: BoardElement | undefined,
    anchor: Anchor | null,
    free: Point,
    was: Point | undefined,
  ) => (on ? anchorPoint(on, anchor ?? "center") : (id && was) || free);
  const roughFrom = placed(e.from_id, a, e.from_anchor, freeFrom, last?.from);
  const roughTo = placed(e.to_id, b, e.to_anchor, freeTo, last?.to);
  const straight = kind === "straight";
  const from = resolve(a, e.from_anchor, roughTo, straight) ?? { at: roughFrom, out: null };
  const to = resolve(b, e.to_anchor, roughFrom, straight) ?? { at: roughTo, out: null };
  if (kind === "curve") return curve(from, to);
  return finish(kind === "elbow" ? elbow(from, to) : [from.at, to.at]);
}

/** The route between two points while a connector is drawn. */
export function plainRoute(from: Point, to: Point): Route {
  return finish([from, to]);
}

function finish(line: Point[], path?: Path): Route {
  const points = line.filter((p, i) => {
    const before = line[i - 1];
    return !before || p.x !== before.x || p.y !== before.y;
  });
  if (points.length < 2) points.push({ ...(points[0] as Point) });
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return {
    from: points[0] as Point,
    to: points[points.length - 1] as Point,
    path: path ?? points.map((p, i): PathOp => (i ? ["L", p.x, p.y] : ["M", p.x, p.y])),
    line: points,
    middle: along(points),
    box: { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y },
  };
}

/** Half way along a line. */
function along(points: Point[]): Point {
  const lengths = points.slice(1).map((p, i) => {
    const before = points[i] as Point;
    return Math.hypot(p.x - before.x, p.y - before.y);
  });
  let left = lengths.reduce((a, b) => a + b, 0) / 2;
  for (const [i, length] of lengths.entries()) {
    const a = points[i] as Point;
    const b = points[i + 1] as Point;
    if (length >= left && length > 0) {
      const t = left / length;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    left -= length;
  }
  return points[0] as Point;
}

/** The nearest of the four directions. */
function axis(p: Point): Point {
  if (Math.abs(p.x) >= Math.abs(p.y)) return { x: p.x < 0 ? -1 : 1, y: 0 };
  return { x: 0, y: p.y < 0 ? -1 : 1 };
}

function elbow(from: Resolved, to: Resolved): Point[] {
  const toward = { x: to.at.x - from.at.x, y: to.at.y - from.at.y };
  const d = axis(from.out ?? toward);
  const f = axis(to.out ?? { x: -toward.x, y: -toward.y });
  const reach = (end: Resolved, out: Point) => (end.out ? STUB : 0) * (out.x || out.y ? 1 : 0);
  const s = {
    x: from.at.x + d.x * reach(from, d),
    y: from.at.y + d.y * reach(from, d),
  };
  const t = { x: to.at.x + f.x * reach(to, f), y: to.at.y + f.y * reach(to, f) };
  const mid: Point[] = [];
  if (d.x && f.x) {
    // Out and in along x: cross half way if that is ahead of both, else around.
    const ahead = (t.x - s.x) * d.x >= 0 && (s.x - t.x) * f.x >= 0;
    if (ahead) {
      const x = (s.x + t.x) / 2;
      mid.push({ x, y: s.y }, { x, y: t.y });
    } else {
      const y = (s.y + t.y) / 2;
      mid.push({ x: s.x, y }, { x: t.x, y });
    }
  } else if (d.y && f.y) {
    const ahead = (t.y - s.y) * d.y >= 0 && (s.y - t.y) * f.y >= 0;
    if (ahead) {
      const y = (s.y + t.y) / 2;
      mid.push({ x: s.x, y }, { x: t.x, y });
    } else {
      const x = (s.x + t.x) / 2;
      mid.push({ x, y: s.y }, { x, y: t.y });
    }
  } else if (d.x) {
    const ahead = (t.x - s.x) * d.x >= 0 && (s.y - t.y) * f.y >= 0;
    mid.push(ahead ? { x: t.x, y: s.y } : { x: s.x, y: t.y });
  } else {
    const ahead = (t.y - s.y) * d.y >= 0 && (s.x - t.x) * f.x >= 0;
    mid.push(ahead ? { x: s.x, y: t.y } : { x: t.x, y: s.y });
  }
  return [from.at, s, ...mid, t, to.at];
}

function curve(from: Resolved, to: Resolved): Route {
  const a = from.at;
  const b = to.at;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const pull = Math.min(240, Math.max(Math.min(40, length / 2), length * 0.4));
  const control = (end: Resolved, other: Point): Point => {
    const out = end.out ?? {
      x: (other.x - end.at.x) / (length || 1),
      y: (other.y - end.at.y) / (length || 1),
    };
    return { x: end.at.x + out.x * pull, y: end.at.y + out.y * pull };
  };
  const c = control(from, b);
  const d = control(to, a);
  const line: Point[] = [];
  for (let i = 0; i <= CURVE; i++) {
    const t = i / CURVE;
    const u = 1 - t;
    const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t] as const;
    line.push({
      x: w[0] * a.x + w[1] * c.x + w[2] * d.x + w[3] * b.x,
      y: w[0] * a.y + w[1] * c.y + w[2] * d.y + w[3] * b.y,
    });
  }
  return finish(line, [
    ["M", a.x, a.y],
    ["C", c.x, c.y, d.x, d.y, b.x, b.y],
  ]);
}

export function distanceToRoute(route: Route, p: Point): number {
  let best = Number.POSITIVE_INFINITY;
  let a = route.line[0] as Point;
  for (const b of route.line) {
    best = Math.min(best, distanceToSegment(p, a, b));
    a = b;
  }
  return best;
}

/** The side of an arrowhead. */
export function arrowSize(width: number): number {
  return 8 + 3 * width;
}

/** An arrowhead at the end of a line, pointing along it. */
export function arrowHead(line: readonly Point[], atStart: boolean, size: number): Path {
  const tip = (atStart ? line[0] : line[line.length - 1]) as Point;
  // Its direction comes from a little way back, past the last bend of a curve.
  let back = tip;
  for (let i = 1; i < line.length; i++) {
    back = (atStart ? line[i] : line[line.length - 1 - i]) as Point;
    if (Math.hypot(tip.x - back.x, tip.y - back.y) >= size * 0.6) break;
  }
  const length = Math.hypot(tip.x - back.x, tip.y - back.y);
  if (!length) return [];
  const dx = (tip.x - back.x) / length;
  const dy = (tip.y - back.y) / length;
  const half = size * 0.42;
  return [
    ["M", tip.x, tip.y],
    ["L", tip.x - dx * size - dy * half, tip.y - dy * size + dx * half],
    ["L", tip.x - dx * size + dy * half, tip.y - dy * size - dx * half],
    ["Z"],
  ];
}

const REACH = 14;

/** The end that a point makes on an element: the near side's anchor, else the element itself. */
export function endOn(e: BoardElement, p: Point, zoom: number): End {
  const near = SIDES.map((anchor) => ({ anchor, at: anchorPoint(e, anchor) }))
    .map((s) => ({ ...s, d: Math.hypot(s.at.x - p.x, s.at.y - p.y) }))
    .sort((x, y) => x.d - y.d)[0];
  if (near && near.d * zoom <= REACH) return { at: near.at, id: e.id, anchor: near.anchor };
  return { at: centerOf(bounds(e)), id: e.id, anchor: "center" };
}

/** The ends a connector can have on an element's sides: where its anchor dots are. */
export function anchorsOf(e: BoardElement): End[] {
  return SIDES.map((anchor) => ({ at: anchorPoint(e, anchor), id: e.id, anchor }));
}

/** Room around the line for its heads and its width. */
export function drawnRouteBox(route: Route, width: number): Rect {
  return inflate(route.box, arrowSize(width));
}
