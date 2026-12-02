import type { BoardElement } from "../../../lib/types";
import { attachable, distanceToRoute, drawnRouteBox, type Route, routeOf } from "./connector";
import { LABEL_WIDTH } from "./draw";
import {
  bounds,
  contains,
  FRAME_TITLE,
  hits,
  hitsTitle,
  inflate,
  type Point,
  type Rect,
  toLocal,
  union,
} from "./geometry";
import { widestOf } from "./ink";
import { SpatialIndex } from "./spatial";

/** Z-order: rank, then id. Ranks are ASCII, so this is the core's order too. */
export function compareZ(a: BoardElement, b: BoardElement): number {
  if (a.rank !== b.rank) return a.rank < b.rank ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Room around an element's box for its border and its frame title. */
function drawnBounds(e: BoardElement): Rect {
  if (e.kind === "stroke") return inflate(bounds(e), widestOf(e) / 2 + 1);
  const around = inflate(bounds(e), (e.stroke_width ?? 2) / 2 + 1);
  if (e.kind === "frame") {
    return { ...around, y: around.y - FRAME_TITLE, h: around.h + FRAME_TITLE };
  }
  return around;
}

/**
 * The elements of the open board: by id, in z-order, and by place. Elements are immutable;
 * a change replaces the object, so anything derived from one can be cached on it.
 */
export class Scene {
  private readonly elements = new Map<string, BoardElement>();
  private readonly index = new SpatialIndex();
  private order: Map<string, number> | null = null;
  /** Where each connector goes, and the connectors on each element. */
  private readonly routes = new Map<string, Route>();
  private readonly attached = new Map<string, Set<string>>();
  /** Grows with every change: what is drawn from an older version is out of date. */
  version = 0;

  load(elements: Iterable<BoardElement>): void {
    this.elements.clear();
    this.index.clear();
    this.routes.clear();
    this.attached.clear();
    this.order = null;
    this.version++;
    for (const e of elements) this.put(e);
  }

  /** Takes in changed elements; those with `deleted_at` leave. */
  apply(changed: Iterable<BoardElement>): void {
    for (const e of changed) this.put(e);
    this.version++;
  }

  remove(ids: Iterable<string>): void {
    for (const id of ids) this.drop(id);
    this.version++;
  }

  private put(e: BoardElement): void {
    if (e.deleted_at !== null) {
      this.drop(e.id);
      return;
    }
    const before = this.elements.get(e.id);
    if (before === e) return;
    this.elements.set(e.id, e);
    if (e.kind === "connector") {
      this.attach(before, false);
      this.attach(e, true);
      this.reroute(e);
    } else {
      this.index.set(e.id, drawnBounds(e));
      this.rerouteOn(e.id);
    }
    if (before?.rank !== e.rank) this.order = null;
  }

  private attach(connector: BoardElement | undefined, on: boolean): void {
    for (const id of [connector?.from_id, connector?.to_id]) {
      if (!id || !connector) continue;
      const set = this.attached.get(id);
      if (!on) set?.delete(connector.id);
      else if (set) set.add(connector.id);
      else this.attached.set(id, new Set([connector.id]));
    }
  }

  private reroute(e: BoardElement): void {
    const route = routeOf(e, (id) => this.elements.get(id), this.routes.get(e.id));
    this.routes.set(e.id, route);
    const box = drawnRouteBox(route, e.stroke_width ?? 2);
    const label = { x: route.middle.x, y: route.middle.y, w: 0, h: 0 };
    this.index.set(e.id, (e.text && union([box, inflate(label, LABEL_WIDTH / 2 + 4)])) || box);
  }

  private rerouteOn(id: string): void {
    for (const connector of this.attached.get(id) ?? []) {
      const e = this.elements.get(connector);
      if (e) this.reroute(e);
    }
  }

  private drop(id: string): void {
    const e = this.elements.get(id);
    if (!e) return;
    this.elements.delete(id);
    this.index.delete(id);
    if (e.kind === "connector") {
      this.attach(e, false);
      this.routes.delete(id);
    } else this.rerouteOn(id);
    this.order = null;
  }

  get(id: string): BoardElement | undefined {
    return this.elements.get(id);
  }

  /** Where a connector goes. */
  routeOf(e: BoardElement): Route {
    return this.routes.get(e.id) ?? routeOf(e, (id) => this.elements.get(id));
  }

  /** The box around an element as it is on the board. */
  boundsOf(e: BoardElement): Rect {
    return e.kind === "connector" ? this.routeOf(e).box : bounds(e);
  }

  /** The connectors on any of some elements. */
  connectorsOn(ids: Iterable<string>): BoardElement[] {
    const out = new Set<BoardElement>();
    for (const id of ids) {
      for (const connector of this.attached.get(id) ?? []) {
        const e = this.elements.get(connector);
        if (e) out.add(e);
      }
    }
    return [...out];
  }

  /** The task and note cards. */
  cards(): BoardElement[] {
    return [...this.elements.values()].filter((e) => e.kind === "task" || e.kind === "note");
  }

  get size(): number {
    return this.elements.size;
  }

  all(): BoardElement[] {
    return [...this.elements.values()].sort(compareZ);
  }

  /** What is drawn in `area`, bottom first. */
  inArea(area: Rect): BoardElement[] {
    if (!this.order) {
      this.order = new Map(this.all().map((e, i) => [e.id, i]));
    }
    const order = this.order;
    const found: BoardElement[] = [];
    for (const id of this.index.query(area)) {
      const e = this.elements.get(id);
      if (e) found.push(e);
    }
    return found.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  }

  /** The topmost element at a world point. */
  hit(p: Point, tolerance: number): BoardElement | null {
    const near = { x: p.x - tolerance, y: p.y - tolerance, w: 2 * tolerance, h: 2 * tolerance };
    const found = this.inArea(near);
    for (let i = found.length - 1; i >= 0; i--) {
      const e = found[i];
      if (e && this.hits(e, p, tolerance)) return e;
    }
    return null;
  }

  private hits(e: BoardElement, p: Point, tolerance: number): boolean {
    if (e.kind !== "connector") return hits(e, p, tolerance) || hitsTitle(e, p);
    return distanceToRoute(this.routeOf(e), p) <= tolerance + (e.stroke_width ?? 2) / 2;
  }

  /** The topmost element a connector can be attached to. A frame: by its border. */
  attachAt(p: Point, tolerance: number): BoardElement | null {
    const near = { x: p.x - tolerance, y: p.y - tolerance, w: 2 * tolerance, h: 2 * tolerance };
    const found = this.inArea(near).filter((e) => attachable(e) && hits(e, p, tolerance));
    return found[found.length - 1] ?? null;
  }

  /** The strokes a point touches. */
  strokesAt(p: Point, tolerance: number): BoardElement[] {
    const near = { x: p.x - tolerance, y: p.y - tolerance, w: 2 * tolerance, h: 2 * tolerance };
    return this.inArea(near).filter((e) => e.kind === "stroke" && hits(e, p, tolerance));
  }

  /** What a marquee selects: elements whose whole box is inside it. */
  inside(marquee: Rect): BoardElement[] {
    return this.inArea(marquee).filter((e) => contains(marquee, this.boundsOf(e)));
  }

  /** The topmost frame around a point, leaving some out. */
  frameAt(p: Point, except: ReadonlySet<string>): BoardElement | null {
    let top: BoardElement | null = null;
    for (const e of this.inArea({ x: p.x, y: p.y, w: 0.001, h: 0.001 })) {
      if (e.kind !== "frame" || except.has(e.id)) continue;
      const q = toLocal(e, p);
      if (q.x >= 0 && q.y >= 0 && q.x <= e.w && q.y <= e.h) top = e;
    }
    return top;
  }

  /** What sits in a frame. */
  inFrame(frameId: string): BoardElement[] {
    return [...this.elements.values()].filter((e) => e.frame_id === frameId);
  }

  /** The frames as one reads them: rows from the top, each from the left. */
  frames(): BoardElement[] {
    const rest = [...this.elements.values()]
      .filter((e) => e.kind === "frame")
      .sort((a, b) => a.y - b.y || a.x - b.x || compareZ(a, b));
    const out: BoardElement[] = [];
    for (let first = rest[0]; first; first = rest[0]) {
      // A row: the frames that start above the middle of its first one.
      const middle = first.y + first.h / 2;
      const end = rest.findIndex((e) => e.y >= middle && e !== first);
      const row = rest.splice(0, end < 0 ? rest.length : end);
      out.push(...row.sort((a, b) => a.x - b.x || compareZ(a, b)));
    }
    return out;
  }

  rankRange(): { first: string | null; last: string | null } {
    let first: string | null = null;
    let last: string | null = null;
    for (const { rank } of this.elements.values()) {
      if (first === null || rank < first) first = rank;
      if (last === null || rank > last) last = rank;
    }
    return { first, last };
  }

  /** The box around everything, or null for an empty board. */
  extent(): Rect | null {
    return union([...this.elements.values()].map((e) => this.boundsOf(e)));
  }
}
