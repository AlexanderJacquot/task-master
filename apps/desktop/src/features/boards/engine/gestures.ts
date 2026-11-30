// What a gesture does to elements, as pure functions: the controller previews the result
// while the pointer moves and writes it once on release.

import type { BoardElementPatch } from "../../../lib/boards";
import { rankBetween } from "../../../lib/rank";
import type { BoardElement } from "../../../lib/types";
import { uuidv7 } from "../../../lib/uuid";
import { placeEnds, storedEnds } from "./connector";
import { bounds, centerOf, type Point, type Rect, rotate, toLocal, union } from "./geometry";
import { compareZ, type Scene } from "./scene";

export interface Patch {
  id: string;
  patch: BoardElementPatch;
}

/** Corner and side handles: which sides of the box each one moves. */
export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export const HANDLES: readonly Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** Where a handle is in a box, as fractions of its sides. */
export function handlePlace(handle: Handle): Point {
  return {
    x: handle.includes("w") ? 0 : handle.includes("e") ? 1 : 0.5,
    y: handle.includes("n") ? 0 : handle.includes("s") ? 1 : 0.5,
  };
}

const MIN_SIZE = 8;

/**
 * The elements a drag moves: the selection without what is locked, and what sits in the
 * frames of the selection.
 */
export function withFrameContents(scene: Scene, ids: Iterable<string>): BoardElement[] {
  const out = new Map<string, BoardElement>();
  for (const id of ids) {
    const e = scene.get(id);
    if (!e || e.locked) continue;
    out.set(e.id, e);
    if (e.kind === "frame") {
      for (const inside of scene.inFrame(e.id)) if (!inside.locked) out.set(inside.id, inside);
    }
  }
  return [...out.values()].sort(compareZ);
}

export function move(elements: BoardElement[], dx: number, dy: number): Patch[] {
  return elements.map((e) => ({ id: e.id, patch: { x: e.x + dx, y: e.y + dy } }));
}

/**
 * The frame each moved element ends up in: the topmost one around its centre. Elements that
 * move along with their frame keep it.
 */
export function reframe(scene: Scene, moved: BoardElement[]): Patch[] {
  const ids = new Set(moved.map((e) => e.id));
  const out: Patch[] = [];
  for (const e of moved) {
    if (e.kind === "frame" || (e.frame_id && ids.has(e.frame_id))) continue;
    const frame = scene.frameAt(centerOf(bounds(e)), ids);
    const frame_id = frame?.id ?? null;
    if (frame_id !== e.frame_id) out.push({ id: e.id, patch: { frame_id } });
  }
  return out;
}

/** Joins patches of the same element. */
export function merge(...lists: Patch[][]): Patch[] {
  const out = new Map<string, BoardElementPatch>();
  for (const { id, patch } of lists.flat()) out.set(id, { ...out.get(id), ...patch });
  return [...out].map(([id, patch]) => ({ id, patch }));
}

/** Resizes one element by a handle; the opposite side or corner stays where it is. */
export function resizeOne(
  e: BoardElement,
  handle: Handle,
  to: Point,
  keepRatio: boolean,
): BoardElementPatch {
  const at = toLocal(e, to);
  const place = handlePlace(handle);
  let w = place.x === 0 ? e.w - at.x : place.x === 1 ? at.x : e.w;
  let h = place.y === 0 ? e.h - at.y : place.y === 1 ? at.y : e.h;
  w = Math.max(MIN_SIZE, w);
  h = Math.max(MIN_SIZE, h);
  if (keepRatio && e.w > 0 && e.h > 0) {
    const ratio =
      place.x === 0.5 ? h / e.h : place.y === 0.5 ? w / e.w : Math.max(w / e.w, h / e.h);
    w = Math.max(MIN_SIZE, e.w * ratio);
    h = Math.max(MIN_SIZE, e.h * ratio);
  }
  // The fixed point, before and after, in world space; the new box is moved onto it.
  const fixed = { x: 1 - place.x, y: 1 - place.y };
  const before = rotate(
    { x: e.x + e.w * fixed.x, y: e.y + e.h * fixed.y },
    centerOf(e),
    e.rotation,
  );
  const box = { x: e.x, y: e.y, w, h };
  const after = rotate(
    { x: box.x + w * fixed.x, y: box.y + h * fixed.y },
    centerOf(box),
    e.rotation,
  );
  return { x: e.x + before.x - after.x, y: e.y + before.y - after.y, w, h };
}

/** The box a handle of a selection's box makes when dragged to a point. */
export function resizeBox(box: Rect, handle: Handle, to: Point, keepRatio: boolean): Rect {
  const plain = { ...box, rotation: 0 } as BoardElement;
  const { x = 0, y = 0, w = 0, h = 0 } = resizeOne(plain, handle, to, keepRatio);
  return { x, y, w, h };
}

/** Resizes several elements together, as their common box goes from one to another. */
export function resizeMany(elements: BoardElement[], from: Rect, to: Rect): Patch[] {
  const kx = from.w > 0 ? to.w / from.w : 1;
  const ky = from.h > 0 ? to.h / from.h : 1;
  return elements.map((e) => {
    // A line of ink or a connector may have no height; it keeps none.
    const w = e.w && Math.max(1, e.w * kx);
    const h = e.h && Math.max(1, e.h * ky);
    // By its centre, so a turned element stays in place in the whole.
    const c = centerOf(e);
    const x = to.x + (c.x - from.x) * kx - w / 2;
    const y = to.y + (c.y - from.y) * ky - h / 2;
    return { id: e.id, patch: { x, y, w, h } };
  });
}

/** Turns elements around a point. */
export function turn(elements: BoardElement[], around: Point, angle: number): Patch[] {
  return elements.map((e) => {
    if (e.kind === "connector") {
      const [from, to] = storedEnds(e).map((p) => rotate(p, around, angle)) as [Point, Point];
      return { id: e.id, patch: placeEnds(from, to) };
    }
    const c = rotate(centerOf(e), around, angle);
    const patch: BoardElementPatch = { x: c.x - e.w / 2, y: c.y - e.h / 2 };
    // Frames stay upright; what they hold is placed by unrotated boxes.
    if (e.kind !== "frame") patch.rotation = normalize(e.rotation + angle);
    return { id: e.id, patch };
  });
}

function normalize(angle: number): number {
  const full = 2 * Math.PI;
  return ((((angle + Math.PI) % full) + full) % full) - Math.PI;
}

export interface Guide {
  /** A vertical line at x, or a horizontal one at y. */
  axis: "x" | "y";
  at: number;
  from: number;
  to: number;
}

/**
 * How far to nudge a moving box so an edge or its centre lines up with another box's, within
 * `tolerance`; and the lines to show. Each axis takes its nearest match.
 */
export function snapTo(
  box: Rect,
  others: Iterable<Rect>,
  tolerance: number,
): { dx: number; dy: number; guides: Guide[] } {
  const lines = (r: Rect, axis: "x" | "y") =>
    axis === "x" ? [r.x, r.x + r.w / 2, r.x + r.w] : [r.y, r.y + r.h / 2, r.y + r.h];
  const best = {
    x: { d: tolerance, rect: null as Rect | null, at: 0 },
    y: { d: tolerance, rect: null as Rect | null, at: 0 },
  };
  const delta = { x: 0, y: 0 };
  for (const other of others) {
    for (const axis of ["x", "y"] as const) {
      for (const mine of lines(box, axis)) {
        for (const theirs of lines(other, axis)) {
          const d = Math.abs(theirs - mine);
          if (d < best[axis].d) {
            best[axis] = { d, rect: other, at: theirs };
            delta[axis] = theirs - mine;
          }
        }
      }
    }
  }
  const moved = { ...box, x: box.x + delta.x, y: box.y + delta.y };
  const guides: Guide[] = [];
  if (best.x.rect) {
    const r = best.x.rect;
    guides.push({
      axis: "x",
      at: best.x.at,
      from: Math.min(moved.y, r.y),
      to: Math.max(moved.y + moved.h, r.y + r.h),
    });
  }
  if (best.y.rect) {
    const r = best.y.rect;
    guides.push({
      axis: "y",
      at: best.y.at,
      from: Math.min(moved.x, r.x),
      to: Math.max(moved.x + moved.w, r.x + r.w),
    });
  }
  return { dx: delta.x, dy: delta.y, guides };
}

export type Stacking = "front" | "forward" | "backward" | "back";

/** New ranks that move the selection in the z-order, keeping its own order. */
export function restack(scene: Scene, ids: ReadonlySet<string>, to: Stacking): Patch[] {
  const all = scene.all();
  const chosen = all.filter((e) => ids.has(e.id));
  const rest = all.filter((e) => !ids.has(e.id));
  if (!chosen.length || !rest.length) return [];
  // How many of the rest will be below the selection.
  let below: number;
  if (to === "front") below = rest.length;
  else if (to === "back") below = 0;
  else {
    const edge = to === "forward" ? chosen[chosen.length - 1] : chosen[0];
    const under = rest.filter((e) => edge && compareZ(e, edge) < 0).length;
    below = to === "forward" ? Math.min(rest.length, under + 1) : Math.max(0, under - 1);
  }
  const order = [...rest.slice(0, below), ...chosen, ...rest.slice(below)];
  if (order.every((e, i) => e === all[i])) return [];
  let last = rest[below - 1]?.rank ?? null;
  const next = rest[below]?.rank ?? null;
  // Elements of one rank (a tie from a merge) leave no room between them: go past the tie.
  const ceiling = next !== null && last !== null && next <= last ? null : next;
  return chosen.map((e) => {
    last = rankBetween(last, ceiling);
    return { id: e.id, patch: { rank: last } };
  });
}

export type Alignment = "left" | "center" | "right" | "top" | "middle" | "bottom";

/** Lines elements up on their common box. */
export function align(elements: BoardElement[], how: Alignment): Patch[] {
  const boxes = elements.map((e) => ({ e, box: bounds(e) }));
  const all = union(boxes.map((b) => b.box));
  if (!all || elements.length < 2) return [];
  return boxes.map(({ e, box }) => {
    let dx = 0;
    let dy = 0;
    if (how === "left") dx = all.x - box.x;
    else if (how === "right") dx = all.x + all.w - box.x - box.w;
    else if (how === "center") dx = all.x + all.w / 2 - box.x - box.w / 2;
    else if (how === "top") dy = all.y - box.y;
    else if (how === "bottom") dy = all.y + all.h - box.y - box.h;
    else dy = all.y + all.h / 2 - box.y - box.h / 2;
    return { id: e.id, patch: { x: e.x + dx, y: e.y + dy } };
  });
}

/** Spaces elements evenly between the two outermost ones. */
export function distribute(elements: BoardElement[], axis: "x" | "y"): Patch[] {
  if (elements.length < 3) return [];
  const size = axis === "x" ? "w" : "h";
  const boxes = elements
    .map((e) => ({ e, box: bounds(e) }))
    .sort((a, b) => a.box[axis] - b.box[axis] || compareZ(a.e, b.e));
  const all = union(boxes.map((b) => b.box)) as Rect;
  const gap = (all[size] - boxes.reduce((sum, { box }) => sum + box[size], 0)) / (boxes.length - 1);
  let at = all[axis];
  return boxes.map(({ e, box }) => {
    const by = at - box[axis];
    at += box[size] + gap;
    return {
      id: e.id,
      patch: { x: e.x + (axis === "x" ? by : 0), y: e.y + (axis === "y" ? by : 0) },
    };
  });
}

/** A box as high as `h`, its own top left corner staying where it is. */
export function withHeight(e: BoardElement, h: number): BoardElementPatch {
  if (!e.rotation) return { h };
  const corner = rotate({ x: e.x, y: e.y }, centerOf(e), e.rotation);
  const half = rotate({ x: e.w / 2, y: h / 2 }, { x: 0, y: 0 }, e.rotation);
  return { x: corner.x + half.x - e.w / 2, y: corner.y + half.y - h / 2, h };
}

/** The two ends of a line, as it is drawn. */
export function lineEnds(e: BoardElement): [Point, Point] {
  const c = centerOf(e);
  return [
    rotate({ x: e.x, y: e.y }, c, e.rotation),
    rotate({ x: e.x + e.w, y: e.y + e.h }, c, e.rotation),
  ];
}

/** Copies with new ids, above everything: references among them follow, others are kept. */
export function copies(
  elements: BoardElement[],
  boardId: string,
  scene: Scene,
  dx: number,
  dy: number,
): BoardElement[] {
  const sorted = [...elements].sort(compareZ);
  const now = Date.now();
  const ids = new Map(sorted.map((e) => [e.id, uuidv7(now)]));
  // On another board the elements pointed at are not there.
  const kept = (id: string | null) => (id ? (ids.get(id) ?? (scene.get(id) ? id : null)) : null);
  let { last } = scene.rankRange();
  let { first } = scene.rankRange();
  const out: BoardElement[] = [];
  // Frames go below, last to first so they keep their own order.
  const frames = sorted.filter((e) => e.kind === "frame");
  const ranks = new Map<string, string>();
  for (const f of frames.reverse()) {
    first = rankBetween(null, first);
    ranks.set(f.id, first);
  }
  for (const e of sorted) {
    let rank = ranks.get(e.id);
    if (!rank) {
      last = rankBetween(last ?? first, null);
      rank = last;
    }
    out.push({
      ...e,
      id: ids.get(e.id) as string,
      board_id: boardId,
      rank,
      x: e.x + dx,
      y: e.y + dy,
      frame_id: kept(e.frame_id),
      from_id: kept(e.from_id),
      to_id: kept(e.to_id),
      locked: false,
      created_at: now,
      updated_at: now,
    });
  }
  return out;
}
