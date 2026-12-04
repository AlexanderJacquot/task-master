// The live layer of a team board (ADR 043): what the others on the board are doing right
// now, and what they are told of what happens here. Nothing of it is stored, and any of it
// may be lost on the way: everything that lasts arrives as an ordinary change.

import { type BoardElementPatch, patchElement } from "../../../lib/boards";
import type { BoardElement } from "../../../lib/types";
import { bounds, type Point, type Rect, union } from "./geometry";
import type { InkPoint } from "./ink";
import { Trail } from "./laser";
import { decodePoints } from "./points";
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
  /** With the text typed so far, when it is not too long. */
  | { t: "editing"; id: string | null; text?: string }
  /** Written: the change itself is on its way. */
  | { t: "settle"; ids: string[]; ink: number | null }
  /** Points of a laser; a third number starts a new line. */
  | { t: "laser"; pts: number[][] }
  /** Elements just added, as they were written. */
  | { t: "put"; els: BoardElement[] }
  /** Fields just written, by element. */
  | { t: "patch"; els: Array<[string, BoardElementPatch]> }
  /** Elements just deleted. */
  | { t: "drop"; ids: string[] };

/** An element's change, as a gesture writes it. */
export interface ElementPatch {
  id: string;
  patch: BoardElementPatch;
}

/** More elements than this are shown as one box: a batch stays under 8 KB. */
export const MAX_NAMED = 40;
/** Bytes of one batch (UTF-8): the server takes 8 KB, with the device's name around them. */
export const MAX_BATCH = 7500;
/** Elements of one write told as they are; more arrive with their change only. */
export const MAX_TOLD = 100;
/** Bytes of a text told while it is typed; a longer one arrives when it is saved. */
export const MAX_DRAFT = 4000;
/** Bytes of the frames that tell one write: a batch has room for other news beside. */
const MAX_PART = 3000;
/** Kinds told when added. A card or a picture needs its row or its file, which arrive with
 * the change; a new frame would cover what it is drawn around until then. */
const TOLD_KINDS: ReadonlySet<string> = new Set(["stroke", "shape", "sticky", "text", "connector"]);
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
    case "editing": {
      const editing = id(f.id) ? f.id : null;
      const typed = editing && typeof f.text === "string" && f.text.length <= MAX_DRAFT;
      return typed
        ? { t: "editing", id: editing, text: f.text as string }
        : { t: "editing", id: editing };
    }
    case "settle":
      return { t: "settle", ids: list(f.ids, 1000).filter(id), ink: num(f.ink) ? f.ink : null };
    case "laser":
      return { t: "laser", pts: list(f.pts, MAX_SENT).filter((p): p is number[] => nums(p, 2)) };
    case "put":
      return {
        t: "put",
        els: list(f.els, MAX_TOLD)
          .map(readElement)
          .filter((e): e is BoardElement => e !== null && TOLD_KINDS.has(e.kind)),
      };
    case "patch":
      return {
        t: "patch",
        els: list(f.els, MAX_TOLD).flatMap((p) => {
          if (!Array.isArray(p) || p.length !== 2 || !id(p[0])) return [];
          const patch = readPatch(p[1]);
          return patch ? [[p[0], patch] as [string, BoardElementPatch]] : [];
        }),
      };
    case "drop":
      return { t: "drop", ids: list(f.ids, 1000).filter(id) };
    default:
      return null;
  }
}

// Elements from others are drawn: what the canvas could not draw is not taken.

const KINDS: ReadonlySet<string> = new Set([
  "stroke",
  "shape",
  "sticky",
  "text",
  "frame",
  "image",
  "connector",
  "task",
  "note",
]);
const SHAPES: ReadonlySet<string> = new Set([
  "rect",
  "round",
  "ellipse",
  "diamond",
  "triangle",
  "line",
]);
const ANCHORS: ReadonlySet<string> = new Set(["top", "right", "bottom", "left", "center"]);
const ALIGNS: ReadonlySet<string> = new Set(["left", "center", "right"]);
const PATCHED: ReadonlySet<string> = new Set([
  "rank",
  "frame_id",
  "x",
  "y",
  "w",
  "h",
  "rotation",
  "stroke_color",
  "fill_color",
  "stroke_width",
  "font_size",
  "text_align",
  "style",
  "text",
  "points",
  "from_id",
  "from_anchor",
  "to_id",
  "to_anchor",
  "locked",
]);
// As the core takes them (`boards/commands.rs`): what it stores is drawn as it is.
/** A palette key or `#rrggbb`. */
const COLOR = /^(#[0-9a-fA-F]{6}|[a-z0-9_-]{1,32})$/;
/** Of a border and of text. */
const MAX_SIZE = 10_000;
const MAX_STYLE_BYTES = 4096;

const maybe = <T>(v: unknown, ok: (v: unknown) => v is T): v is T | null => v === null || ok(v);
const oneOf =
  (set: ReadonlySet<string>) =>
  (v: unknown): v is string =>
    typeof v === "string" && set.has(v);
const shortText =
  (most: number) =>
  (v: unknown): v is string =>
    typeof v === "string" && (v.length <= most || [...v].length <= most);
/** Unix ms. */
const time = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const within =
  (least: number, most: number) =>
  (v: unknown): v is number =>
    num(v) && v >= least && v <= most;

/** The fields of an element that are not about where it is, checked one by one. */
function fieldsMakeSense(f: Record<string, unknown>): boolean {
  return (
    id(f.id) &&
    oneOf(KINDS)(f.kind) &&
    typeof f.rank === "string" &&
    f.rank.length > 0 &&
    f.rank.length <= 256 &&
    maybe(f.frame_id, id) &&
    num(f.x) &&
    num(f.y) &&
    within(0, 1e7)(f.w) &&
    within(0, 1e7)(f.h) &&
    num(f.rotation) &&
    maybe(f.shape, oneOf(SHAPES)) &&
    maybe(f.stroke_color, (v): v is string => typeof v === "string" && COLOR.test(v)) &&
    maybe(f.fill_color, (v): v is string => typeof v === "string" && COLOR.test(v)) &&
    maybe(f.stroke_width, within(0, MAX_SIZE)) &&
    maybe(f.font_size, within(0, MAX_SIZE)) &&
    maybe(f.text_align, oneOf(ALIGNS)) &&
    maybe(f.text, shortText(10_000)) &&
    maybe(f.points, (v): v is string => typeof v === "string" && decodePoints(v) !== null) &&
    maybe(f.ref_id, id) &&
    maybe(f.from_id, id) &&
    maybe(f.from_anchor, oneOf(ANCHORS)) &&
    maybe(f.to_id, id) &&
    maybe(f.to_anchor, oneOf(ANCHORS)) &&
    typeof f.locked === "boolean" &&
    maybe(f.author_id, id) &&
    time(f.created_at) &&
    time(f.updated_at)
  );
}

/** An element as another device wrote it, or null. */
export function readElement(value: unknown): BoardElement | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const f = value as Record<string, unknown>;
  const style = readStyle(f.style);
  if (style === undefined || !fieldsMakeSense(f)) return null;
  return {
    id: f.id,
    board_id: typeof f.board_id === "string" ? f.board_id : "",
    kind: f.kind,
    rank: f.rank,
    frame_id: f.frame_id,
    x: f.x,
    y: f.y,
    w: f.w,
    h: f.h,
    rotation: f.rotation,
    shape: f.shape,
    stroke_color: f.stroke_color,
    fill_color: f.fill_color,
    stroke_width: f.stroke_width,
    font_size: f.font_size,
    text_align: f.text_align,
    style,
    text: f.text,
    points: f.points,
    ref_id: f.ref_id,
    from_id: f.from_id,
    from_anchor: f.from_anchor,
    to_id: f.to_id,
    to_anchor: f.to_anchor,
    locked: f.locked,
    author_id: f.author_id,
    created_at: f.created_at,
    updated_at: f.updated_at,
    deleted_at: null,
  } as BoardElement;
}

/** Fields of a patch, those a gesture writes; checked whole once it is on its element. */
function readPatch(value: unknown): BoardElementPatch | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) if (PATCHED.has(key)) out[key] = v;
  return Object.keys(out).length ? (out as BoardElementPatch) : null;
}

/** A `style` with the extras the canvas knows, each of its type; undefined when unreadable. */
function readStyle(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || value.length > MAX_STYLE_BYTES) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const s = parsed as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of ["bold", "dash", "highlight"]) if (s[key] === true) out[key] = true;
  if (within(0, 1)(s.opacity)) out.opacity = s.opacity;
  if (oneOf(new Set(["straight", "elbow", "curve"]))(s.path)) out.path = s.path;
  for (const key of ["start", "end"]) {
    if (s[key] === "arrow" || s[key] === "none") out[key] = s[key];
  }
  return Object.keys(out).length ? JSON.stringify(out) : null;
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
  /** The text of the element it edits, as typed so far. */
  draft: { id: string; text: string } | null;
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

/** Something someone wrote, shown as they wrote it until the change itself arrives. */
interface Held {
  /** The element as it is shown; null when it was deleted. */
  shown: BoardElement | null;
  /** The scene's element when it was heard: when that changes, the change has come (or
   * another one, which wins: it is the newer news). */
  base: BoardElement | undefined;
  at: number;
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
  private readonly held = new Map<string, Held>();
  /** Elements shown as deleted. */
  private gone: ReadonlySet<string> = new Set();
  private last = 0;
  private version = -1;

  constructor(
    private readonly scene: Scene,
    /** The open board: what others say is on it. */
    private readonly boardId = "",
  ) {}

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
        draft: null,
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
        peer.draft = f.id !== null && f.text !== undefined ? { id: f.id, text: f.text } : null;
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
        break;
      case "put":
        for (const e of f.els) {
          // The change came first.
          if (this.scene.get(e.id)) continue;
          this.held.set(e.id, {
            shown: { ...e, board_id: this.boardId },
            base: undefined,
            at: now,
          });
        }
        break;
      case "patch":
        for (const [key, patch] of f.els) this.patch(key, patch, now);
        break;
      case "drop":
        for (const key of f.ids) {
          const base = this.scene.get(key);
          if (!base && !this.held.get(key)?.shown) continue;
          this.held.set(key, { shown: null, base, at: now });
        }
    }
  }

  /** Fields someone wrote, over what is shown of the element. */
  private patch(key: string, patch: BoardElementPatch, now: number): void {
    const base = this.scene.get(key);
    const was = this.held.get(key);
    // What was shown still holds while the scene's element is the same.
    const from = was && was.base === base ? was.shown : base;
    if (!from) return;
    const next = readElement(patchElement(from, patch, from.updated_at));
    if (!next) return;
    // The change came first.
    const fields = Object.keys(patch) as Array<keyof BoardElementPatch>;
    // A style read back has its extras in an order of its own.
    const had = (field: keyof BoardElementPatch) =>
      field === "style" ? readStyle(base?.style) : base?.[field];
    if (from === base && fields.every((field) => next[field] === had(field))) return;
    this.held.set(key, { shown: { ...next, board_id: from.board_id }, base, at: now });
  }

  private takeGhosts(peer: Peer, f: Extract<Frame, { t: "ghost" }>): void {
    peer.dragged = f.box && rect(f.box);
    const named = new Set(f.els.map(([key]) => key));
    for (const [key, g] of this.ghosts) {
      if (g.peer === peer.id && !g.settled && !named.has(key)) this.ghosts.delete(key);
    }
    for (const [key, x, y, w, h, rotation] of f.els) {
      // One added a moment ago is moved before it is here.
      const e = this.scene.get(key) ?? this.held.get(key)?.shown;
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
    const gone = new Set<string>();
    for (const [key, h] of this.held) {
      if (this.scene.get(key) !== h.base || now - h.at > SETTLE_MS) {
        this.held.delete(key);
        continue;
      }
      if (h.shown) moved.set(key, h.shown);
      else gone.add(key);
    }
    for (const { draft } of this.peers.values()) {
      const e = draft && !gone.has(draft.id) && (moved.get(draft.id) ?? this.scene.get(draft.id));
      if (e && draft.text !== e.text) moved.set(e.id, { ...e, text: draft.text });
    }
    for (const [key, g] of this.ghosts) {
      const stored = this.scene.get(key);
      const e = moved.get(key) ?? stored;
      const { settled } = g;
      if (!e || (settled && (stored !== settled.base || now - settled.at > SETTLE_MS))) {
        this.ghosts.delete(key);
        continue;
      }
      g.shown = between(g.shown, g.target, part);
      if (same(g.shown, g.target)) g.shown = g.target;
      else moving = true;
      moved.set(key, { ...e, ...g.shown });
    }
    const { version } = this.scene;
    const changed =
      version !== this.version || !sameKeys(moved, this.moved) || !sameSet(gone, this.gone);
    this.moved = moved;
    if (changed) {
      this.version = version;
      this.gone = gone;
      this.followers = this.scene
        .connectorsOn(moved.keys())
        .filter((e) => !moved.has(e.id) && !gone.has(e.id));
      const hidden = new Set([...moved.keys(), ...gone, ...this.followers.map((e) => e.id)]);
      if (hidden.size !== this.hidden.size || [...hidden].some((e) => !this.hidden.has(e))) {
        this.hidden = hidden;
      }
    }
    return moving;
  }

  /** Whether something shown waits for a change that may never come: look again later. */
  get waiting(): boolean {
    return (
      this.strokes.size > 0 ||
      this.held.size > 0 ||
      [...this.ghosts.values()].some((g) => g.settled)
    );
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

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((key) => b.has(key));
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
  /** The text being typed in the element edited, before it is saved. */
  draft: { id: string; text: string } | null;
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

  /**
   * Fields were written: the others are told them, to show until the change comes. A
   * gesture's elements, as they are in `changed`, are also where its drag ends: the drag
   * stays there while the fields do, so both let go together.
   */
  updated(changed: Iterable<BoardElement>, patches: readonly ElementPatch[]): void {
    const written = new Set(patches.map((p) => p.id));
    const els = this.named([...changed].filter((e) => written.has(e.id)));
    if (els.length && els.length <= MAX_NAMED) {
      this.queue.push(
        { t: "ghost", els: els.map(ghostOf), box: null },
        { t: "settle", ids: els.map((e) => e.id), ink: null },
      );
      this.told.delete("ghost");
    }
    if (patches.length > MAX_TOLD) return;
    this.parts(
      patches.map(({ id, patch }): [string, BoardElementPatch] => [id, patch]),
      (els) => ({ t: "patch", els }),
    );
  }

  /** Elements were added: what the stroke being told of became, if one is, else they. */
  added(elements: readonly BoardElement[]): void {
    const { stroke } = this;
    if (stroke) {
      this.stroke = null;
      const ids = elements.slice(0, MAX_NAMED).map((e) => e.id);
      this.queue.push({ t: "settle", ids, ink: stroke.id });
      return;
    }
    const told = elements.filter((e) => TOLD_KINDS.has(e.kind));
    if (told.length > MAX_TOLD) return;
    this.parts(told, (els) => ({ t: "put", els }));
  }

  /** Elements were deleted. */
  removed(ids: readonly string[]): void {
    this.parts(ids.slice(0, 1000), (ids) => ({ t: "drop", ids }));
  }

  /**
   * Frames that tell `items`, each of a few KB: a batch keeps room for the cursor, and one
   * item too large for any batch is left to its change.
   */
  private parts<T>(items: readonly T[], frame: (items: T[]) => Frame): void {
    let part: T[] = [];
    let size = 0;
    for (const item of items) {
      const more = bytes(JSON.stringify(item)) + 1;
      if (more > MAX_PART) continue;
      if (size + more > MAX_PART) {
        this.queue.push(frame(part));
        part = [];
        size = 0;
      }
      part.push(item);
      size += more;
    }
    if (part.length) this.queue.push(frame(part));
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
    const { editing, draft } = doing;
    const typed = draft && draft.id === editing && bytes(draft.text) <= MAX_DRAFT;
    tell(typed ? { t: "editing", id: editing, text: draft.text } : { t: "editing", id: editing });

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
    const out: Frame[] = [];
    for (const [i, f] of frames.entries()) {
      const size = bytes(JSON.stringify(f)) + 1;
      // It would never get through: what it tells arrives with the change.
      if (size > MAX_BATCH) continue;
      if (size > room) {
        this.queue = frames.slice(i);
        this.pending = true;
        break;
      }
      room -= size;
      out.push(f);
    }
    return out;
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

const encoder = new TextEncoder();
/** What a text weighs in UTF-8: what the server counts. */
function bytes(text: string): number {
  // Most frames are plain ASCII: no copy is made for them.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the range is the point
  return /^[\x00-\x7f]*$/.test(text) ? text.length : encoder.encode(text).length;
}

function ghostOf(e: BoardElement): GhostTuple {
  return [e.id, ...numbers(e), Math.round(e.rotation * 1e4) / 1e4];
}

function boxAround(boxes: Rect[]): Numbers | null {
  const all = union(boxes);
  return all && numbers(all);
}
