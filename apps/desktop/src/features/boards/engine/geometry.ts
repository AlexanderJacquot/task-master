import type { BoardElement } from "../../../lib/types";
import { distanceToInk, distanceToSegment, widestOf } from "./ink";

export interface Point {
  x: number;
  y: number;
}

/** An axis-aligned box in world units. */
export interface Rect extends Point {
  w: number;
  h: number;
}

/** The grid's step, and what positions snap to when that is on, in world units. */
export const GRID = 24;

/** The nearest grid line. */
export function toGrid(v: number): number {
  return Math.round(v / GRID) * GRID;
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function contains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.w <= outer.x + outer.w &&
    inner.y + inner.h <= outer.y + outer.h
  );
}

export function inflate(r: Rect, by: number): Rect {
  return { x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by };
}

/** The smallest box around all of `rects`, or null for none. */
export function union(rects: Iterable<Rect>): Rect | null {
  let out: Rect | null = null;
  for (const r of rects) {
    if (!out) {
      out = { x: r.x, y: r.y, w: r.w, h: r.h };
      continue;
    }
    const right = Math.max(out.x + out.w, r.x + r.w);
    const bottom = Math.max(out.y + out.h, r.y + r.h);
    out.x = Math.min(out.x, r.x);
    out.y = Math.min(out.y, r.y);
    out.w = right - out.x;
    out.h = bottom - out.y;
  }
  return out;
}

export function centerOf(r: Rect): Point {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/** `p` turned by `angle` radians around `center`. */
export function rotate(p: Point, center: Point, angle: number): Point {
  if (!angle) return p;
  const sin = Math.sin(angle);
  const cos = Math.cos(angle);
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  return { x: center.x + dx * cos - dy * sin, y: center.y + dx * sin + dy * cos };
}

/** The four corners of an element's (possibly rotated) box, clockwise from the top left. */
export function corners(e: Rect & { rotation: number }): [Point, Point, Point, Point] {
  const c = centerOf(e);
  return [
    rotate({ x: e.x, y: e.y }, c, e.rotation),
    rotate({ x: e.x + e.w, y: e.y }, c, e.rotation),
    rotate({ x: e.x + e.w, y: e.y + e.h }, c, e.rotation),
    rotate({ x: e.x, y: e.y + e.h }, c, e.rotation),
  ];
}

/** The axis-aligned box around an element, its rotation included. */
export function bounds(e: Rect & { rotation: number }): Rect {
  if (!e.rotation) return { x: e.x, y: e.y, w: e.w, h: e.h };
  const points = corners(e);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** A world point in an element's own box: (0, 0) is its top left before rotation. */
export function toLocal(e: Rect & { rotation: number }, p: Point): Point {
  const q = rotate(p, centerOf(e), -e.rotation);
  return { x: q.x - e.x, y: q.y - e.y };
}

/**
 * Whether a world point hits an element, within `tolerance` world units. A frame is hit on
 * its border and not inside, so what it holds stays clickable and a drag inside selects.
 */
export function hits(e: BoardElement, p: Point, tolerance: number): boolean {
  const q = toLocal(e, p);
  if (e.kind === "stroke") {
    const reach = tolerance + widestOf(e) / 2;
    const r = inflate({ x: 0, y: 0, w: e.w, h: e.h }, reach);
    if (q.x < r.x || q.y < r.y || q.x > r.x + r.w || q.y > r.y + r.h) return false;
    return distanceToInk(e, q) <= reach;
  }
  const inside =
    q.x >= -tolerance && q.y >= -tolerance && q.x <= e.w + tolerance && q.y <= e.h + tolerance;
  if (!inside) return false;
  if (e.kind === "frame") {
    return q.x <= tolerance || q.y <= tolerance || q.x >= e.w - tolerance || q.y >= e.h - tolerance;
  }
  if (e.kind !== "shape") return true;
  const a = e.w / 2 + tolerance;
  const b = e.h / 2 + tolerance;
  const dx = Math.abs(q.x - e.w / 2);
  const dy = Math.abs(q.y - e.h / 2);
  switch (e.shape) {
    case "ellipse":
      return (dx / a) ** 2 + (dy / b) ** 2 <= 1;
    case "diamond":
      return dx / a + dy / b <= 1;
    case "triangle":
      // The apex is the middle of the top side.
      return dx <= ((q.y + tolerance) / (e.h + 2 * tolerance)) * a;
    case "line":
      return (
        distanceToSegment(q, { x: 0, y: 0 }, { x: e.w, y: e.h }) <=
        tolerance + (e.stroke_width ?? 2) / 2
      );
    default:
      return true;
  }
}

/** Room above a frame for its name, in world units. */
export const FRAME_TITLE = 28;
/** Where an unnamed frame can be clicked to name it. */
const UNNAMED_WIDTH = 120;

/** Whether a world point is on a frame's name, or where it would be. About as wide as it. */
export function hitsTitle(e: BoardElement, p: Point): boolean {
  if (e.kind !== "frame") return false;
  const q = toLocal(e, p);
  const letters = e.text?.trim().length ?? 0;
  const width = Math.min(e.w, Math.max(UNNAMED_WIDTH, letters * (e.font_size ?? 16) * 0.6));
  return q.x >= 0 && q.x <= width && q.y >= -FRAME_TITLE && q.y <= 0;
}

/** Where an anchor of an element's box is (as `boards/connector.rs` in the core). */
export function anchorPoint(
  e: Rect & { rotation: number },
  anchor: "top" | "right" | "bottom" | "left" | "center",
): Point {
  const c = centerOf(e);
  const at = {
    top: { x: c.x, y: e.y },
    right: { x: e.x + e.w, y: c.y },
    bottom: { x: c.x, y: e.y + e.h },
    left: { x: e.x, y: c.y },
    center: c,
  }[anchor];
  return rotate(at, c, e.rotation);
}
