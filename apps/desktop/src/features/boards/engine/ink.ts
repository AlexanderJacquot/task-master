// Freehand strokes: from pointer positions to a stored element, and back to what is drawn.

import type { BoardElement } from "../../../lib/types";
import type { Point, Rect } from "./geometry";
import type { Path, PathOp } from "./painter";
import { decodePoints, encodePoints, STEPS } from "./points";

/** A pointer position in world units, with the pen's pressure (0 to 1) if it has one. */
export interface InkPoint extends Point {
  pressure?: number;
}

/** Longer strokes become several elements, so no element's points get large. */
export const MAX_POINTS = 4000;
/** How much the line follows the pointer: 1 is exactly, less is smoother. */
const FOLLOW = 0.55;
/** Pressure this close to even is a device that reports none. */
const EVEN = 0.02;

export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** The next point of a stroke being drawn, smoothed towards the pointer. */
export function follow(points: readonly InkPoint[], to: InkPoint): InkPoint {
  const last = points[points.length - 1];
  if (!last) return to;
  const mix = (a: number, b: number) => a + (b - a) * FOLLOW;
  const out: InkPoint = { x: mix(last.x, to.x), y: mix(last.y, to.y) };
  if (to.pressure !== undefined) {
    out.pressure = mix(last.pressure ?? to.pressure, to.pressure);
  }
  return out;
}

/**
 * Leaves out points within `tolerance` of the line through the others (Ramer, Douglas and
 * Peucker, without recursion). A change of width, `width` at full pressure, counts as distance.
 */
export function simplify(points: InkPoint[], tolerance: number, width = 0): InkPoint[] {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const spans: Array<[number, number]> = [[0, points.length - 1]];
  for (let span = spans.pop(); span; span = spans.pop()) {
    const [from, to] = span;
    const a = points[from] as InkPoint;
    const b = points[to] as InkPoint;
    let far = tolerance;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const p = points[i] as InkPoint;
      let d = distanceToSegment(p, a, b);
      if (width && p.pressure !== undefined) {
        const along = (i - from) / (to - from);
        const even = (a.pressure ?? 0) * (1 - along) + (b.pressure ?? 0) * along;
        d = Math.max(d, Math.abs(p.pressure - even) * width);
      }
      if (d > far) {
        far = d;
        at = i;
      }
    }
    if (at < 0) continue;
    keep[at] = 1;
    spans.push([from, at], [at, to]);
  }
  return points.filter((_, i) => keep[i]);
}

/** What an element of a stroke stores: its box and its points in it. */
export interface StoredStroke {
  box: Rect;
  points: string;
}

/** A drawn stroke as it is stored, in as many elements as it needs. */
export function storeStroke(drawn: InkPoint[], tolerance: number, width: number): StoredStroke[] {
  const pressures = drawn.map((p) => p.pressure ?? 0);
  const even = Math.max(...minmax(pressures)) - Math.min(...minmax(pressures)) < EVEN;
  const plain = even || drawn.some((p) => p.pressure === undefined);
  const points = simplify(
    plain ? drawn.map(({ x, y }) => ({ x, y })) : drawn,
    tolerance,
    plain ? 0 : width,
  );
  const out: StoredStroke[] = [];
  for (let at = 0; at === 0 || at < points.length - 1; at += MAX_POINTS - 1) {
    out.push(store(points.slice(at, at + MAX_POINTS)));
  }
  return out;
}

/** Smallest and largest, of a list too long to spread. */
function minmax(values: number[]): [number, number] {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return values.length ? [min, max] : [0, 0];
}

function store(points: InkPoint[]): StoredStroke {
  const [x, right] = minmax(points.map((p) => p.x));
  const [y, bottom] = minmax(points.map((p) => p.y));
  const box = { x, y, w: right - x, h: bottom - y };
  const step = (v: number, side: number) => (side > 0 ? Math.round((v / side) * STEPS) : 0);
  return {
    box,
    points: encodePoints(
      points.map((p) => ({
        x: step(p.x - x, box.w),
        y: step(p.y - y, box.h),
        ...(p.pressure !== undefined && {
          pressure: Math.round(Math.min(1, Math.max(0, p.pressure)) * 255),
        }),
      })),
    ),
  };
}

/** How wide a stroke is at a pressure, as a part of its width: even at the middle one. */
function widthAt(pressure: number): number {
  return 0.25 + 1.5 * pressure;
}

/** The widest a stroke gets. */
export function widestOf(e: BoardElement): number {
  return (e.stroke_width ?? 2) * widthAt(1);
}

/** What a stroke is drawn as: a filled outline, or a line of an even width. */
export interface Ink {
  points: InkPoint[];
  path: Path;
  filled: boolean;
  /** For when it is small on the screen: an even line through fewer points. */
  coarse: Path;
}

interface Kept extends Ink {
  w: number;
  h: number;
  width: number;
}

// By the points: a stroke being moved or turned is a new element each time, with the same ones.
const kept = new Map<string, Kept>();
const MAX_KEPT = 20_000;
const COARSE = 2;

/** A stroke in its own box. Cached. */
export function inkOf(e: BoardElement): Ink {
  const key = e.points ?? "";
  const width = e.stroke_width ?? 2;
  const found = kept.get(key);
  if (found && found.w === e.w && found.h === e.h && found.width === width) return found;
  const points: InkPoint[] = (decodePoints(key) ?? [{ x: 0, y: 0 }]).map((p) => ({
    x: (p.x / STEPS) * e.w,
    y: (p.y / STEPS) * e.h,
    ...(p.pressure !== undefined && { pressure: p.pressure / 255 }),
  }));
  const filled = points[0]?.pressure !== undefined;
  const line = linePath(points);
  const made: Kept = {
    points,
    path: filled ? outlinePath(points, width) : line,
    filled,
    coarse: points.length > 8 ? linePath(simplify(points, COARSE)) : line,
    w: e.w,
    h: e.h,
    width,
  };
  if (kept.size >= MAX_KEPT) kept.clear();
  kept.set(key, made);
  return made;
}

/** What a stroke being drawn looks like, in world units. */
export function drawnInk(points: InkPoint[], width: number): { path: Path; filled: boolean } {
  const filled = points.some((p) => p.pressure !== undefined);
  return { path: filled ? outlinePath(points, width) : linePath(points), filled };
}

/** A smooth line through points: curves between the middles of its segments. */
export function linePath(points: readonly Point[]): Path {
  const [first] = points;
  if (!first) return [];
  const out: PathOp[] = [["M", first.x, first.y]];
  // A dot: a line too short to see, with its round ends.
  if (points.length === 1) return [...out, ["L", first.x + 0.01, first.y]];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i] as Point;
    const next = points[i + 1] as Point;
    out.push(["Q", p.x, p.y, (p.x + next.x) / 2, (p.y + next.y) / 2]);
  }
  const last = points[points.length - 1] as Point;
  out.push(["L", last.x, last.y]);
  return out;
}

const CAP = 8;

function arc(center: Point, from: Point, angle: number, steps: number): Point[] {
  const out: Point[] = [];
  for (let i = 1; i < steps; i++) {
    const a = (angle * i) / steps;
    const dx = from.x - center.x;
    const dy = from.y - center.y;
    out.push({
      x: center.x + dx * Math.cos(a) - dy * Math.sin(a),
      y: center.y + dx * Math.sin(a) + dy * Math.cos(a),
    });
  }
  return out;
}

/** The outline of a line whose width follows the pressure, with round ends and turns. */
export function outlinePath(all: readonly InkPoint[], width: number): Path {
  // Points on top of each other have no direction.
  const points = all.filter((p, i) => {
    const before = all[i - 1];
    return !before || Math.hypot(p.x - before.x, p.y - before.y) > 1e-6;
  });
  const radius = (p: InkPoint) => Math.max(0.1, (width / 2) * widthAt(p.pressure ?? 0.5));
  const [first] = points;
  if (!first) return [];
  if (points.length === 1) {
    const from = { x: first.x + radius(first), y: first.y };
    return closed([from, ...arc(first, from, 2 * Math.PI, CAP * 2)]);
  }
  const left: Point[] = [];
  const right: Point[] = [];
  const direction = (i: number): Point => {
    const a = points[i] as InkPoint;
    const b = points[i + 1] as InkPoint;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    return { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  };
  let before = direction(0);
  points.forEach((p, i) => {
    const after = i < points.length - 1 ? direction(i) : before;
    const r = radius(p);
    const turn = before.x * after.x + before.y * after.y;
    if (turn < 0 && i > 0) {
      // A sharp turn: round it on both sides, so the sides never cross into a notch.
      const l = { x: p.x + before.y * r, y: p.y - before.x * r };
      const m = { x: p.x - before.y * r, y: p.y + before.x * r };
      left.push(l, ...arc(p, l, Math.PI, CAP), m);
      right.push(m, ...arc(p, m, -Math.PI, CAP), l);
    } else {
      let nx = before.y + after.y;
      let ny = -(before.x + after.x);
      const n = Math.hypot(nx, ny) || 1;
      nx /= n;
      ny /= n;
      left.push({ x: p.x + nx * r, y: p.y + ny * r });
      right.push({ x: p.x - nx * r, y: p.y - ny * r });
    }
    before = after;
  });
  const last = points[points.length - 1] as InkPoint;
  const end = left[left.length - 1] as Point;
  const start = right[0] as Point;
  return closed([
    ...left,
    ...arc(last, end, Math.PI, CAP),
    ...right.reverse(),
    ...arc(first, start, Math.PI, CAP),
  ]);
}

/** A smooth closed outline through the middles between points. */
function closed(points: Point[]): Path {
  const middle = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const last = points[points.length - 1] as Point;
  const begin = middle(last, points[0] as Point);
  const out: PathOp[] = [["M", begin.x, begin.y]];
  points.forEach((p, i) => {
    const m = middle(p, points[i + 1] ?? (points[0] as Point));
    out.push(["Q", p.x, p.y, m.x, m.y]);
  });
  out.push(["Z"]);
  return out;
}

/** The distance from a point to a stroke's centre line, both in its own box. */
export function distanceToInk(e: BoardElement, p: Point): number {
  const { points } = inkOf(e);
  let best = Number.POSITIVE_INFINITY;
  let a = points[0] as Point;
  for (const b of points) {
    best = Math.min(best, distanceToSegment(p, a, b));
    a = b;
  }
  return best;
}
