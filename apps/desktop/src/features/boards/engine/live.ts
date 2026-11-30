// The live layer of a team board (ADR 043): what the others on the board are doing right
// now, and what they are told of what happens here. Nothing of it is stored, and any of it
// may be lost on the way: everything that lasts arrives as an ordinary change.

import type { BoardElement } from "../../../lib/types";
import { bounds, type Point, type Rect, union } from "./geometry";
import type { InkPoint } from "./ink";
import { Trail } from "./laser";
import type { Scene } from "./scene";

type Numbers = [number, number, number, number];
/** An element as a gesture has it: id, x, y, w, h, rotation. */
type GhostTuple = [string, number, number, number, number, number];

/** What devices tell each other. Each says how something is now, so a lost one heals. */
export type Frame =
  | { t: "cursor"; at: [number, number] | null }
  | { t: "view"; box: Numbers }
  /** Too many to name: the box around them. */
  | { t: "select"; ids: string[]; box: Numbers | null }
  | { t: "ghost"; els: GhostTuple[]; box: Numbers | null }
  /** Points of a stroke being drawn, from the `from`th on. */
  | {
      t: "ink";
      id: number;
      from: number;
      pts: number[][];
      color: string;
      width: number;
      highlight: boolean;
    }
  /** A stroke that came to nothing. */
  | { t: "unink"; id: number }
  | { t: "editing"; id: string | null }
  /** Written: the change itself is on its way. */
  | { t: "settle"; ids: string[]; ink: number | null }
  /** Points of a laser; a third number starts a new line. */
  | { t: "laser"; pts: number[][] };

/** More elements than this are shown as one box: a batch stays under 8 KB. */
export const MAX_NAMED = 40;
/** Characters in one batch: the server takes 8 KB. */
export const MAX_BATCH = 7500;
/** Points of a stroke or a laser in one batch. */
export const MAX_SENT = 160;
/** Something written is shown as it was left until its change arrives, at most this long. */
export const SETTLE_MS = 8000;
/** A stroke that stopped growing without a word is dropped after this long. */
const STALE_MS = 15_000;
/** How fast what is shown follows what is heard: most of the way within two frames. */
const FOLLOW_MS = 60;
/** The points of a live stroke kept at most. */
const MAX_LIVE_POINTS = 8000;

// ---------------------------------------------------------------------------------------
// Reading frames. They come from other people's computers: nothing is taken as given.

const num = (v: unknown): v is number => typeof v === "number" && Math.abs(v) < 1e9;
const nums = (v: unknown, length: number): v is number[] =>
  Array.isArray(v) && v.length >= length && v.length <= length + 1 && v.every(num);
const id = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;
const list = (v: unknown, most: number): unknown[] => (Array.isArray(v) ? v.slice(0, most) : []);

function box(v: unknown): Numbers | null {
  return Array.isArray(v) && v.length === 4 && v.every(num) ? (v as Numbers) : null;
}

export function readFrame(value: unknown): Frame | null {
  if (typeof value !== "object" || value === null) return null;
  const f = value as Record<string, unknown>;
  switch (f.t) {
    case "cursor":
      return { t: "cursor", at: nums(f.at, 2) ? [f.at[0] as number, f.at[1] as number] : null };
    case "view": {
      const view = box(f.box);
      return view && view[2] > 0 && view[3] > 0 ? { t: "view", box: view } : null;
    }
    case "select":
      return { t: "select", ids: list(f.ids, MAX_NAMED).filter(id), box: box(f.box) };
    case "ghost": {
      const els = list(f.els, MAX_NAMED).filter(
        (e): e is GhostTuple =>
          Array.isArray(e) && e.length === 6 && id(e[0]) && e.slice(1).every(num),
      );
      return { t: "ghost", els, box: box(f.box) };
    }
    case "ink":
      if (!num(f.id) || !num(f.from) || !num(f.width) || typeof f.color !== "string") return null;
      return {
        t: "ink",
        id: f.id,
        from: f.from,
        pts: list(f.pts, MAX_SENT).filter((p): p is number[] => nums(p, 2)),
        color: f.color.slice(0, 16),
        width: Math.min(200, Math.max(0.1, f.width)),
        highlight: f.highlight === true,
      };
    case "unink":
      return num(f.id) ? { t: "unink", id: f.id } : null;
    case "editing":
      return { t: "editing", id: id(f.id) ? f.id : null };
    case "settle":
      return { t: "settle", ids: list(f.ids, 1000).filter(id), ink: num(f.ink) ? f.ink : null };
    case "laser":
      return { t: "laser", pts: list(f.pts, MAX_SENT).filter((p): p is number[] => nums(p, 2)) };
    default:
      return null;
  }
}

const rect = ([x, y, w, h]: Numbers): Rect => ({ x, y, w, h });

// ---------------------------------------------------------------------------------------
// The others

/** A device on the board. */
export interface Peer {
  id: string;
  user: string;
  /** Where its pointer is shown, on the way to where it is. */
  cursor: Point | null;
  target: Point | null;
  /** The part of the board it looks at. */
  view: Rect | null;
  selected: readonly string[];
  selectedBox: Rect | null;
  editing: string | null;
  /** Around a drag of too many elements to show each. */
  dragged: Rect | null;
  laser: Trail;
}

interface Place extends Rect {
  rotation: number;
}

interface Ghost {
  peer: string;
  shown: Place;
  target: Place;
  /** When it was written, with the element as it was here then. */
  settled: { at: number; base: BoardElement | undefined } | null;
}

export interface LiveStroke {
  peer: string;
  points: InkPoint[];
  color: string;
  width: number;
  highlight: boolean;
  heard: number;
  /** When it was written, and the elements it became. */
  settled: { at: number; ids: readonly string[] } | null;
}

/** What the others on the board are doing. */
export class Others {
  readonly peers = new Map<string, Peer>();
  readonly strokes = new Map<string, LiveStroke>();
  /** Elements others are moving, as they are shown now. */
  moved: ReadonlyMap<string, BoardElement> = new Map();
  /** Those and the connectors on them: drawn apart from the scene. The same set while the
   * same elements are in it. */
  hidden: ReadonlySet<string> = new Set();
  followers: readonly BoardElement[] = [];
  private readonly ghosts = new Map<string, Ghost>();
  private last = 0;
  private version = -1;

  constructor(private readonly scene: Scene) {}

  /** Who is on the board. Returns whether someone came. */
  setRoster(roster: ReadonlyArray<{ peer: string; user: string }>, me: string | null): boolean {
    const here = new Set(roster.map((p) => p.peer));
    for (const peer of this.peers.keys()) if (!here.has(peer) || peer === me) this.drop(peer);
    let came = false;
    for (const { peer, user } of roster) {
      if (peer === me || this.peers.has(peer)) continue;
      came = true;
      this.peers.set(peer, {
        id: peer,
        user,
        cursor: null,
        target: null,
        view: null,
        selected: [],
        selectedBox: null,
        editing: null,
        dragged: null,
        laser: new Trail(),
      });
    }
    return came;
  }

  /** What someone who left had not finished is gone; what they wrote is on its way. */
  private drop(peer: string): void {
    this.peers.delete(peer);
    for (const [key, g] of this.ghosts) {
      if (g.peer === peer && !g.settled) this.ghosts.delete(key);
    }
    for (const [key, s] of this.strokes) {
      if (s.peer === peer && !s.settled) this.strokes.delete(key);
    }
  }

  receive(from: string, frames: readonly unknown[], now: number): void {
    const peer = this.peers.get(from);
    if (!peer) return;
    for (const value of frames) {
      const f = readFrame(value);
      if (f) this.take(peer, f, now);
    }
  }

  private take(peer: Peer, f: Frame, now: number): void {
    switch (f.t) {
      case "cursor":
        peer.target = f.at && { x: f.at[0], y: f.at[1] };
        // It appears where it is, and leaves at once.
        if (!peer.target || !peer.cursor) peer.cursor = peer.target && { ...peer.target };
        break;
      case "view":
        peer.view = rect(f.box);
        break;
      case "select":
        peer.selected = f.ids;
        peer.selectedBox = f.box && rect(f.box);
        break;
      case "editing":
        peer.editing = f.id;
        break;
      case "ghost":
        this.takeGhosts(peer, f);
        break;
      case "ink":
        this.takeInk(peer, f, now);
        break;
      case "unink":
        this.strokes.delete(`${peer.id}/${f.id}`);
        break;
      case "settle":
        this.settle(peer, f, now);
        break;
      case "laser":
        for (const [x, y, start] of f.pts) {
          peer.laser.add({ x: x as number, y: y as number }, start !== undefined, now);
        }
    }
  }

  private takeGhosts(peer: Peer, f: Extract<Frame, { t: "ghost" }>): void {
    peer.dragged = f.box && rect(f.box);
    const named = new Set(f.els.map(([key]) => key));
    for (const [key, g] of this.ghosts) {
      if (g.peer === peer.id && !g.settled && !named.has(key)) this.ghosts.delete(key);
    }
    for (const [key, x, y, w, h, rotation] of f.els) {
      const e = this.scene.get(key);
      if (!e) continue;
      const target = { x, y, w: Math.max(0, w), h: Math.max(0, h), rotation };
      const shown = this.ghosts.get(key)?.shown ?? placeOf(e);
      this.ghosts.set(key, { peer: peer.id, shown, target, settled: null });
    }
  }

  private takeInk(peer: Peer, f: Extract<Frame, { t: "ink" }>, now: number): void {
    const key = `${peer.id}/${f.id}`;
    let stroke = this.strokes.get(key);
    if (stroke?.settled) return;
    if (!stroke) {
      const { color, width, highlight } = f;
      stroke = { peer: peer.id, points: [], color, width, highlight, heard: now, settled: null };
      this.strokes.set(key, stroke);
    }
    stroke.heard = now;
    for (const [x, y, pressure] of f.pts.slice(0, MAX_LIVE_POINTS - stroke.points.length)) {
      stroke.points.push({
        x: x as number,
        y: y as number,
        ...(pressure !== undefined && { pressure: Math.min(1, Math.max(0, pressure)) }),
      });
    }
  }

  private settle(peer: Peer, f: Extract<Frame, { t: "settle" }>, now: number): void {
    for (const key of f.ids) {
      const g = this.ghosts.get(key);
      if (g?.peer !== peer.id) continue;
      const base = this.scene.get(key);
      // The change came first.
      if (!base || same(placeOf(base), g.target)) this.ghosts.delete(key);
      else g.settled = { at: now, base };
    }
    const stroke = f.ink === null ? undefined : this.strokes.get(`${peer.id}/${f.ink}`);
    if (stroke) stroke.settled = { at: now, ids: f.ids };
  }

  /** Moves on to `now`. Returns whether something is still on its way. */
  step(now: number): boolean {
    // After a pause, one ordinary frame.
    const passed = Math.min(50, Math.max(0, now - this.last));
    this.last = now;
    const part = 1 - Math.exp(-passed / FOLLOW_MS);
    let moving = false;
    for (const peer of this.peers.values()) {
      if (peer.laser.fade(now)) moving = true;
      if (!peer.cursor || !peer.target) continue;
      peer.cursor = {
        x: towards(peer.cursor.x, peer.target.x, part),
        y: towards(peer.cursor.y, peer.target.y, part),
      };
      if (peer.cursor.x !== peer.target.x || peer.cursor.y !== peer.target.y) moving = true;
    }
    for (const [key, s] of this.strokes) {
      const arrived = s.settled?.ids.some((e) => this.scene.get(e));
      const late = s.settled ? now - s.settled.at > SETTLE_MS : now - s.heard > STALE_MS;
      if (arrived || late) this.strokes.delete(key);
    }
    const moved = new Map<string, BoardElement>();
    for (const [key, g] of this.ghosts) {
      const e = this.scene.get(key);
      const { settled } = g;
      if (!e || (settled && (e !== settled.base || now - settled.at > SETTLE_MS))) {
        this.ghosts.delete(key);
        continue;
      }
      g.shown = between(g.shown, g.target, part);
      if (same(g.shown, g.target)) g.shown = g.target;
      else moving = true;
      moved.set(key, { ...e, ...g.shown });
    }
    const { version } = this.scene;
    const changed = version !== this.version || !sameKeys(moved, this.moved);
    this.moved = moved;
    if (changed) {
      this.version = version;
      this.followers = this.scene.connectorsOn(moved.keys()).filter((e) => !moved.has(e.id));
      const hidden = new Set([...moved.keys(), ...this.followers.map((e) => e.id)]);
      if (hidden.size !== this.hidden.size || [...hidden].some((e) => !this.hidden.has(e))) {
        this.hidden = hidden;
      }
    }
    return moving;
  }

  /** Whether something shown waits for a change that may never come: look again later. */
  get waiting(): boolean {
    return this.strokes.size > 0 || [...this.ghosts.values()].some((g) => g.settled);
  }
}

function placeOf({ x, y, w, h, rotation }: BoardElement): Place {
  return { x, y, w, h, rotation };
}

/** Closer than one sees. */
const NEAR = 0.05;

function towards(from: number, to: number, part: number): number {
  return Math.abs(to - from) < NEAR ? to : from + (to - from) * part;
}

function same(a: Place, b: Place): boolean {
  return (
    Math.abs(a.x - b.x) < NEAR &&
    Math.abs(a.y - b.y) < NEAR &&
    Math.abs(a.w - b.w) < NEAR &&
    Math.abs(a.h - b.h) < NEAR &&
    Math.abs(a.rotation - b.rotation) < 1e-3
  );
}

function between(from: Place, to: Place, part: number): Place {
  // The short way around.
  const full = 2 * Math.PI;
  const turn = ((((to.rotation - from.rotation + Math.PI) % full) + full) % full) - Math.PI;
  return {
    x: towards(from.x, to.x, part),
    y: towards(from.y, to.y, part),
    w: towards(from.w, to.w, part),
    h: towards(from.h, to.h, part),
    rotation: Math.abs(turn) < 1e-3 ? to.rotation : from.rotation + turn * part,
  };
}

function sameKeys(a: ReadonlyMap<string, unknown>, b: ReadonlyMap<string, unknown>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a.keys()) if (!b.has(key)) return false;
  return true;
}

// ---------------------------------------------------------------------------------------
// What the others are told

/** What this device shows and does. */
export interface Doing {
  /** In world units. */
  cursor: Point | null;
  view: Rect;
  selected: readonly BoardElement[];
  /** What a drag, a resize or a turn is changing. */
  changing: readonly BoardElement[];
  /** The stroke being drawn; `points` is the same growing list during one stroke. */
  ink: { points: readonly InkPoint[]; color: string; width: number; highlight: boolean } | null;
  editing: string | null;
  laser: Trail;
}

/** The view is told this often at most. */
const VIEW_MS = 200;

const round = (v: number) => Math.round(v * 10) / 10;
const numbers = ({ x, y, w, h }: Rect): Numbers => [round(x), round(y), round(w), round(h)];

/** Finds what has changed since the last batch. */
export class Outbox {
  /** Frames that go as they are, in order. */
  private queue: Frame[] = [];
  private told = new Map<Frame["t"], string>();
  private viewAt = Number.NEGATIVE_INFINITY;
  private stroke: { id: number; points: readonly InkPoint[]; sent: number; frame: Frame } | null =
    null;
  private strokes = 0;
  /** How many of the laser's points were told. */
  private lasered = 0;
  /** Something is left for the next batch. */
  pending = false;

  constructor(private readonly scene: Scene) {}

  /** Everything is told again: someone came, or a batch may have been lost. */
  again(): void {
    this.told.clear();
    this.viewAt = Number.NEGATIVE_INFINITY;
  }

  /** Nobody is there to tell. */
  forget(): void {
    this.queue = [];
    this.stroke = null;
    this.pending = false;
    this.again();
  }

  /** A gesture's elements were written, as they are in `changed`. */
  updated(changed: Iterable<BoardElement>, ids: readonly string[]): void {
    const written = new Set(ids);
    const els = this.named([...changed].filter((e) => written.has(e.id)));
    if (!els.length || els.length > MAX_NAMED) return;
    this.queue.push(
      { t: "ghost", els: els.map(ghostOf), box: null },
      { t: "settle", ids: els.map((e) => e.id), ink: null },
    );
    this.told.delete("ghost");
  }

  /** Elements were added: what the stroke being told of became, if one is. */
  added(ids: readonly string[]): void {
    const { stroke } = this;
    if (!stroke) return;
    this.stroke = null;
    this.queue.push({ t: "settle", ids: ids.slice(0, MAX_NAMED), ink: stroke.id });
  }

  /** The next batch. */
  collect(doing: Doing, now: number): Frame[] {
    const out = this.queue;
    this.queue = [];
    this.pending = false;
    const tell = (f: Frame) => {
      const json = JSON.stringify(f);
      if (this.told.get(f.t) === json) return;
      this.told.set(f.t, json);
      out.push(f);
    };

    const { cursor, selected } = doing;
    tell({ t: "cursor", at: cursor && [round(cursor.x), round(cursor.y)] });
    const view: Frame = { t: "view", box: numbers(doing.view) };
    if (this.told.get("view") !== JSON.stringify(view)) {
      if (now - this.viewAt >= VIEW_MS) {
        this.viewAt = now;
        tell(view);
      } else this.pending = true;
    }
    const few = selected.length <= MAX_NAMED;
    tell({
      t: "select",
      ids: few ? selected.map((e) => e.id) : [],
      box: few ? null : boxAround(selected.map((e) => this.scene.boundsOf(e))),
    });
    tell({ t: "editing", id: doing.editing });

    const changing = this.named(doing.changing);
    const each = changing.length <= MAX_NAMED;
    tell({
      t: "ghost",
      els: each ? changing.map(ghostOf) : [],
      box: each ? null : boxAround(changing.map(bounds)),
    });
    this.collectInk(doing, out);
    this.collectLaser(doing.laser, out);
    return this.fitting(out);
  }

  /** As many of the frames as one batch takes; the others wait for the next. */
  private fitting(frames: Frame[]): Frame[] {
    let room = MAX_BATCH;
    const end = frames.findIndex((f, i) => {
      room -= JSON.stringify(f).length + 1;
      return room < 0 && i > 0;
    });
    if (end < 0) return frames;
    this.queue = frames.slice(end);
    this.pending = true;
    return frames.slice(0, end);
  }

  /** A connector's ends are not in its box: it is told of only where it just moves. */
  private named(changing: readonly BoardElement[]): BoardElement[] {
    return changing.filter((e) => {
      const was = this.scene.get(e.id);
      return was && (e.kind !== "connector" || (near(was.w, e.w) && near(was.h, e.h)));
    });
  }

  private collectInk({ ink }: Doing, out: Frame[]): void {
    if (this.stroke && this.stroke.points !== ink?.points) {
      out.push({ t: "unink", id: this.stroke.id });
      this.stroke = null;
    }
    if (!ink) return;
    const { points, color, width, highlight } = ink;
    if (!this.stroke) {
      const id = ++this.strokes;
      const frame: Frame = { t: "ink", id, from: 0, pts: [], color, width, highlight };
      this.stroke = { id, points, sent: 0, frame };
    }
    const { sent, frame } = this.stroke;
    const next = points.slice(sent, sent + MAX_SENT);
    if (!next.length) return;
    const pts = next.map(({ x, y, pressure }) =>
      pressure === undefined
        ? [round(x), round(y)]
        : [round(x), round(y), Math.round(pressure * 100) / 100],
    );
    out.push({ ...frame, from: sent, pts } as Frame);
    this.stroke.sent += next.length;
    if (this.stroke.sent < points.length) this.pending = true;
  }

  private collectLaser(laser: Trail, out: Frame[]): void {
    const { points, added } = laser;
    // Those that faded before they could be told are left out.
    const fresh = points.slice(Math.max(0, points.length - (added - this.lasered)));
    const next = fresh.slice(0, MAX_SENT);
    this.lasered = added - (fresh.length - next.length);
    if (!next.length) return;
    this.pending ||= fresh.length > next.length;
    const pts = next.map((p) => (p.start ? [round(p.x), round(p.y), 1] : [round(p.x), round(p.y)]));
    out.push({ t: "laser", pts });
  }
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

function ghostOf(e: BoardElement): GhostTuple {
  return [e.id, ...numbers(e), Math.round(e.rotation * 1e4) / 1e4];
}

function boxAround(boxes: Rect[]): Numbers | null {
  const all = union(boxes);
  return all && numbers(all);
}
