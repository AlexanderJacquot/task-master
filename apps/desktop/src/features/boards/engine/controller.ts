import { type BoardElementPatch, patchElement, roundCoordinate } from "../../../lib/boards";
import { rankBetween } from "../../../lib/rank";
import type { BoardComment, BoardElement, ElementShape } from "../../../lib/types";
import {
  type Camera,
  clampZoom,
  fitCamera,
  panBy,
  type Size,
  toScreen,
  toWorld,
  visibleRect,
  zoomAt,
} from "./camera";
import { anchorsOf, type End, endOn, endPatch, placeEnds, type Route, routeOf } from "./connector";
import { PADDING, textLayout } from "./draw";
import {
  bounds,
  centerOf,
  inflate,
  type Point,
  type Rect,
  rotate,
  toGrid,
  union,
} from "./geometry";
import {
  type Alignment,
  align,
  copies,
  distribute,
  type Guide,
  HANDLES,
  type Handle,
  handlePlace,
  lineEnds,
  merge,
  move,
  type Patch,
  reframe,
  resizeBox,
  resizeMany,
  resizeOne,
  restack,
  type Stacking,
  snapTo,
  turn,
  withFrameContents,
  withHeight,
} from "./gestures";
import { follow, type InkPoint, storeStroke } from "./ink";
import { Trail } from "./laser";
import { bottomRank, DEFAULT_BOX, lineBetween, makeElement, topRank } from "./make";
import { type Pin, type PinPlace, pinUnder, placeAt, pointOf } from "./pins";
import type { Scene } from "./scene";
import { styleOf, styleWith } from "./style";
import type { Measure } from "./text";

export type Tool =
  | "select"
  | "hand"
  | "pen"
  | "highlighter"
  | "eraser"
  | "sticky"
  | "text"
  | "frame"
  | "connector"
  | "laser"
  | "comment"
  | ElementShape;

/** What a pen draws with. */
export interface Pen {
  color: string;
  width: number;
}
export type PenTool = "pen" | "highlighter";

const SHAPES = new Set<Tool>(["rect", "round", "ellipse", "diamond", "triangle", "line"]);
export const isShape = (tool: Tool): tool is ElementShape => SHAPES.has(tool);

/** A pointer event as the engine sees it: in screen px from the canvas's top left. */
export interface Pointer extends Point {
  button: number;
  shift: boolean;
  alt: boolean;
  /** Ctrl, or ⌘ on macOS. */
  mod: boolean;
  /** Of a pen that reports it, 0 to 1. */
  pressure?: number;
}

export interface KeyPress {
  key: string;
  shift: boolean;
  alt: boolean;
  mod: boolean;
}

/** Where the controller writes. Each call is one undo step. */
export interface Writer {
  add(elements: BoardElement[]): void;
  update(patches: Patch[]): void;
  remove(ids: string[]): void;
}

/** Screen distances. */
const CLICK_SLOP = 4;
const HIT = 5;
const SNAP = 6;
export const HANDLE_SIZE = 9;
const ROTATE_GAP = 24;
/** How large an image is on the screen, both ways, before it offers its anchor dots: on a
 * smaller one they would crowd the resize handles and leave nowhere to drag it by. */
const DOT_ROOM = 48;
export const ERASER = 8;
/** A pen's eraser end, as pointer events number it. */
const ERASER_BUTTON = 5;

type Gesture =
  | { kind: "pan"; from: Point; camera: Camera }
  | { kind: "press"; from: Point; id: string | null; additive: boolean; was: boolean; alt: boolean }
  | { kind: "marquee"; from: Point; to: Point; base: Set<string> }
  | { kind: "move"; from: Point; elements: BoardElement[]; box: Rect; near: Rect[]; copy: boolean }
  | { kind: "resize"; handle: Handle; elements: BoardElement[]; box: Rect }
  | { kind: "rotate"; from: number; elements: BoardElement[]; around: Point; box: Rect }
  | { kind: "ink"; tool: PenTool; points: InkPoint[]; to: InkPoint }
  | { kind: "erase"; at: Point; ids: Set<string> }
  | { kind: "laser" }
  | { kind: "comment" }
  | { kind: "connect"; from: End; to: End; element: BoardElement; start: Point }
  | { kind: "end"; which: "from" | "to"; elements: BoardElement[] }
  | { kind: "create"; from: Point; to: Point; tool: Tool; square: boolean };

export interface Editing {
  id: string;
  /** Just created: removed if nothing is typed. */
  fresh: boolean;
}

/** The tools that change nothing on the board: a team viewer's (ADR 048). */
export const VIEW_TOOLS: ReadonlySet<Tool> = new Set(["select", "hand", "laser", "comment"]);

/**
 * The board's interaction: tools, selection and gestures, over a scene. It holds no DOM: the
 * page feeds it pointer and key events and draws what it describes after each `onChange`.
 */
export class BoardController {
  camera: Camera = { x: 0, y: 0, zoom: 1 };
  size: Size = { w: 1, h: 1 };
  tool: Tool = "select";
  selection: ReadonlySet<string> = new Set();
  editing: Editing | null = null;
  guides: Guide[] = [];
  /** Positions snap to the grid where no guide takes them (Ctrl turns both off). */
  snapGrid = false;
  /** Looked at, pointed at and commented on, never changed (a team viewer, ADR 048). */
  readOnly = false;
  /** The frame last gone to: ←/→ go on from it. */
  shownFrame: string | null = null;
  /** The elements a gesture is changing, as they would be on release. */
  preview: ReadonlyMap<string, BoardElement> = new Map();
  /** Their ids, stable during the gesture: drawn apart from the scene. */
  hidden: ReadonlySet<string> = new Set();
  /** Opens a card's task or note. */
  onOpen: ((card: BoardElement) => void) | null = null;
  /** The threads whose pins are shown, bottom first. */
  threads: readonly BoardComment[] = [];
  /** Opens a thread, or starts one. */
  onThread: ((id: string) => void) | null = null;
  onComment: ((place: PinPlace) => void) | null = null;
  /** What the pens draw with. */
  pens: Record<PenTool, Pen> = {
    pen: { color: "ink", width: 3 },
    highlighter: { color: "yellow", width: 20 },
  };
  /** There may be others to point things out to. */
  canPoint = false;
  /** What the laser drew a moment ago. */
  readonly laser = new Trail();
  /** The element a connector's end would be attached to. */
  target: BoardElement | null = null;
  /** Where the eraser is, on the screen. */
  eraserAt: Point | null = null;
  /** Connectors that follow what a gesture moves. */
  private followers: BoardElement[] = [];
  private gesture: Gesture | null = null;
  private space = false;

  constructor(
    readonly scene: Scene,
    private readonly boardId: string,
    private readonly writer: Writer,
    private readonly measure: Measure,
    private readonly onChange: () => void,
  ) {}

  // -------------------------------------------------------------------------------------
  // What to draw

  selected(): BoardElement[] {
    const out: BoardElement[] = [];
    for (const id of this.selection) {
      const e = this.preview.get(id) ?? this.scene.get(id);
      if (e) out.push(e);
    }
    return out;
  }

  /** Where a connector goes, with what a gesture has changed so far. */
  route(e: BoardElement): Route {
    if (!this.preview.size && this.scene.get(e.id) === e) return this.scene.routeOf(e);
    return routeOf(e, (id) => this.preview.get(id) ?? this.scene.get(id));
  }

  /** The box around an element as it is shown. */
  private boxOf(e: BoardElement): Rect {
    return e.kind === "connector" ? this.route(e).box : bounds(e);
  }

  /** What is drawn apart from the scene while it changes. */
  moving(): BoardElement[] {
    const g = this.gesture;
    if (g?.kind === "connect") return [g.element];
    return [...this.preview.values(), ...this.followers];
  }

  /** The stroke being drawn. */
  drawing(): (Pen & { points: InkPoint[]; highlight: boolean }) | null {
    const g = this.gesture;
    if (g?.kind !== "ink") return null;
    const points = [...g.points, g.to];
    return { ...this.pens[g.tool], points, highlight: g.tool === "highlighter" };
  }

  /** The stroke being drawn as far as it is settled: the same growing list all along. */
  inkSoFar(): (Pen & { points: readonly InkPoint[]; highlight: boolean }) | null {
    const g = this.gesture;
    if (g?.kind !== "ink") return null;
    return { ...this.pens[g.tool], points: g.points, highlight: g.tool === "highlighter" };
  }

  /** The elements a drag, a resize or a turn is changing. */
  changing(): BoardElement[] {
    const g = this.gesture;
    const shown = (g?.kind === "move" && !g.copy) || g?.kind === "resize" || g?.kind === "rotate";
    return shown ? [...this.preview.values()] : [];
  }

  /** Where a thread is, with what a gesture has changed so far. */
  threadAt(place: PinPlace, moved?: (id: string) => BoardElement | undefined): Point | null {
    return pointOf(
      place,
      (id) => this.preview.get(id) ?? moved?.(id) ?? this.scene.get(id),
      (connector) => this.route(connector).middle,
    );
  }

  pins(moved?: (id: string) => BoardElement | undefined): Pin[] {
    return this.threads.flatMap((c) => {
      const at = this.threadAt(c, moved);
      return at ? [{ id: c.id, at }] : [];
    });
  }

  /** The pin under the pointer, for the tools that take one. */
  private pinAt(p: Point): Pin | null {
    if (!this.threads.length || (this.tool !== "select" && this.tool !== "comment")) return null;
    return pinUnder(p, this.pins(), this.camera);
  }

  /** Brings a thread to the middle of the view. */
  showThread(place: PinPlace): void {
    const at = this.threadAt(place);
    if (!at) return;
    const { zoom } = this.camera;
    this.setCamera({ x: at.x - this.size.w / 2 / zoom, y: at.y - this.size.h / 2 / zoom, zoom });
  }

  /** The marquee, or the box being drawn, in world units. */
  area(): Rect | null {
    const g = this.gesture;
    if (g?.kind === "marquee") return boxOf(g.from, g.to, false);
    if (g?.kind === "create") return boxOf(g.from, g.to, g.square);
    return null;
  }

  /** The line being drawn, from end to end. */
  drawnLine(): [Point, Point] | null {
    const g = this.gesture;
    if (g?.kind !== "create" || g.tool !== "line") return null;
    return [g.from, g.square ? straightened(g.from, g.to) : g.to];
  }

  /** The selection's box and the angle it is drawn at: an element's own, else upright. */
  frame(): (Rect & { rotation: number }) | null {
    const list = this.selected();
    const [only] = list;
    if (list.length === 1 && only && only.kind !== "connector") {
      return { x: only.x, y: only.y, w: only.w, h: only.h, rotation: only.rotation };
    }
    const box = union(list.map((e) => this.boxOf(e)));
    return box && { ...box, rotation: 0 };
  }

  /** The handles, in screen px. None while editing or when everything selected is locked. */
  handles(): Array<{ handle: Handle | "rotate"; at: Point }> {
    if (this.readOnly) return [];
    const f = this.frame();
    if (!f || this.editing || !this.selected().some((e) => !e.locked)) return [];
    const c = centerOf(f);
    const lone = this.lone();
    if (lone && (isLine(lone) || lone.kind === "connector")) {
      // Its two ends, each dragged on its own.
      const route = lone.kind === "connector" ? this.route(lone) : null;
      const [from, to] = route ? [route.from, route.to] : lineEnds(lone);
      return [
        { handle: "w", at: toScreen(from, this.camera) },
        { handle: "e", at: toScreen(to, this.camera) },
      ];
    }
    // A text is as high as its lines.
    const places = lone?.kind === "text" ? SIDES : lone?.kind === "image" ? CORNERS : HANDLES;
    const out: Array<{ handle: Handle | "rotate"; at: Point }> = places.map((handle) => {
      const place = handlePlace(handle);
      const at = rotate({ x: f.x + f.w * place.x, y: f.y + f.h * place.y }, c, f.rotation);
      return { handle, at: toScreen(at, this.camera) };
    });
    const top = { x: c.x, y: f.y - ROTATE_GAP / this.camera.zoom };
    out.push({ handle: "rotate", at: toScreen(rotate(top, c, f.rotation), this.camera) });
    return out;
  }

  /**
   * The side dots of an image that is selected alone, in screen px: an arrow is dragged out of
   * one without taking the connector tool. Gone while a gesture changes something.
   */
  dots(): Array<{ end: End; at: Point }> {
    if (this.readOnly) return [];
    const e = this.lone();
    if (this.tool !== "select" || this.editing || e?.kind !== "image") return [];
    if (this.gesture && this.gesture.kind !== "press") return [];
    if (Math.min(e.w, e.h) * this.camera.zoom < DOT_ROOM) return [];
    return anchorsOf(e).map((end) => ({ end, at: toScreen(end.at, this.camera) }));
  }

  /** The selected element, when it is the only one. */
  private lone(): BoardElement | null {
    const list = this.selected();
    return list.length === 1 ? (list[0] ?? null) : null;
  }

  cursor(p: Point): string {
    if (this.gesture?.kind === "pan") return "grabbing";
    if (this.gesture?.kind === "connect") return "crosshair";
    if (this.space || this.tool === "hand") return "grab";
    if (this.tool === "eraser") return "none";
    if (this.pinAt(p)) return "pointer";
    if (this.tool !== "select") return this.tool === "text" ? "text" : "crosshair";
    const handle = this.handleAt(p);
    if (handle === "rotate") return "grab";
    if (handle) return RESIZE_CURSOR[handle];
    if (this.dotAt(p)) return "crosshair";
    return this.scene.hit(toWorld(p, this.camera), HIT / this.camera.zoom)
      ? this.readOnly
        ? "pointer"
        : "move"
      : "default";
  }

  get busy(): boolean {
    return this.gesture !== null;
  }

  // -------------------------------------------------------------------------------------
  // View

  setSize(size: Size): void {
    this.size = size;
    this.onChange();
  }

  setCamera(camera: Camera): void {
    this.camera = camera;
    this.onChange();
  }

  zoomTo(zoom: number, at: Point = { x: this.size.w / 2, y: this.size.h / 2 }): void {
    this.setCamera(zoomAt(this.camera, at, zoom));
  }

  fitAll(): void {
    this.setCamera(fitCamera(this.scene.extent(), this.size));
  }

  fitSelection(): void {
    const box = union(this.selected().map((e) => this.boxOf(e)));
    if (box) this.setCamera(fitCamera(box, this.size));
  }

  /** Brings an element to the middle of the view and selects it. */
  reveal(id: string): void {
    const e = this.scene.get(id);
    if (!e) return;
    this.selection = new Set([id]);
    const c = centerOf(this.boxOf(e));
    const { zoom } = this.camera;
    this.setCamera({ x: c.x - this.size.w / 2 / zoom, y: c.y - this.size.h / 2 / zoom, zoom });
  }

  /** Fills the view with a frame. */
  goToFrame(id: string): void {
    const e = this.scene.get(id);
    if (e?.kind !== "frame") return;
    this.shownFrame = id;
    this.selection = new Set();
    this.setCamera(fitCamera(bounds(e), this.size, 48, 2));
  }

  /** To the next or the previous frame; from none, to the first or the last. */
  stepFrame(by: 1 | -1): boolean {
    const frames = this.scene.frames();
    if (!frames.length) return false;
    const at = frames.findIndex((e) => e.id === this.shownFrame);
    const next = at < 0 ? (by > 0 ? 0 : frames.length - 1) : at + by;
    const frame = frames[Math.max(0, Math.min(frames.length - 1, next))];
    if (frame) this.goToFrame(frame.id);
    return true;
  }

  wheel(p: Point, dx: number, dy: number, zooming: boolean): void {
    if (zooming) this.zoomTo(clampZoom(this.camera.zoom * Math.exp(-dy * 0.0025)), p);
    else this.setCamera(panBy(this.camera, dx, dy));
  }

  // -------------------------------------------------------------------------------------
  // Tools and selection

  setTool(tool: Tool): void {
    if (this.readOnly && !VIEW_TOOLS.has(tool)) return;
    this.cancel();
    this.tool = tool;
    this.target = null;
    this.eraserAt = null;
    // What a pen draws is not a selection to change.
    if (tool === "pen" || tool === "highlighter" || tool === "eraser" || tool === "laser") {
      this.selection = new Set();
    }
    this.onChange();
  }

  select(ids: Iterable<string>): void {
    this.selection = new Set(ids);
    this.onChange();
  }

  /** Drops what is gone from the selection (deleted here or elsewhere). */
  prune(): void {
    const left = [...this.selection].filter((id) => this.scene.get(id));
    if (left.length !== this.selection.size) this.selection = new Set(left);
    if (this.editing && !this.scene.get(this.editing.id)) this.editing = null;
    // A drag of something deleted meanwhile goes on with the rest.
    const g = this.gesture;
    if (g && "elements" in g) {
      const elements = g.elements.filter((e) =>
        g.kind === "move" && g.copy ? true : this.scene.get(e.id),
      );
      if (elements.length !== g.elements.length) {
        g.elements = elements;
        this.preview = new Map([...this.preview].filter(([id]) => this.scene.get(id)));
        if (!elements.length) this.cancel();
      }
    }
  }

  edit(id: string, fresh = false): void {
    const e = this.scene.get(id);
    if (!e || e.locked || this.readOnly || !hasText(e)) return;
    this.selection = new Set([id]);
    this.editing = { id, fresh };
    this.onChange();
  }

  /** Writes the text typed so far; `done` also ends the edit. */
  writeText(text: string, done: boolean): void {
    const editing = this.editing;
    if (!editing) return;
    const e = this.scene.get(editing.id);
    if (done) this.editing = null;
    if (!e) {
      this.onChange();
      return;
    }
    if (done && e.kind === "text" && !text.trim()) {
      this.writer.remove([e.id]);
      this.onChange();
      return;
    }
    const patch: BoardElementPatch = {};
    const value = text === "" ? null : text;
    if (value !== e.text) patch.text = value;
    if (e.kind === "text") {
      Object.assign(patch, this.fitText({ ...e, text }));
    }
    if (Object.keys(patch).length) this.writer.update([{ id: e.id, patch }]);
    this.onChange();
  }

  /** The box the text editor covers, inside the element. */
  static editorInset(e: BoardElement): number {
    return e.kind === "sticky" || e.kind === "shape" ? PADDING : 0;
  }

  // -------------------------------------------------------------------------------------
  // Pointer

  pointerDown(p: Pointer): void {
    if (this.gesture) return;
    if (p.button === 1 || this.space || (p.button === 0 && this.tool === "hand")) {
      this.gesture = { kind: "pan", from: { x: p.x, y: p.y }, camera: this.camera };
      this.onChange();
      return;
    }
    const at = toWorld(p, this.camera);
    if (
      (p.button === ERASER_BUTTON && !this.readOnly) ||
      (p.button === 0 && this.tool === "eraser")
    ) {
      this.gesture = { kind: "erase", at, ids: new Set() };
      this.eraseAlong(at);
      this.eraserAt = { x: p.x, y: p.y };
      this.onChange();
      return;
    }
    if (p.button !== 0) return;
    if (this.tool === "pen" || this.tool === "highlighter") {
      const to = inkPoint(at, p);
      this.gesture = { kind: "ink", tool: this.tool, points: [to], to };
      this.onChange();
      return;
    }
    const pin = this.pinAt(p);
    if (pin) {
      this.onThread?.(pin.id);
      return;
    }
    if (this.tool === "comment") {
      this.gesture = { kind: "comment" };
      this.onChange();
      return;
    }
    if (this.tool === "laser") {
      this.laser.add(at, true, performance.now());
      this.gesture = { kind: "laser" };
      this.onChange();
      return;
    }
    if (this.tool === "connector") {
      this.startConnect(this.endAt(at, p.mod, null), p);
      return;
    }
    if (this.tool !== "select") {
      const from = this.onGrid(at, p.mod);
      this.gesture = { kind: "create", from, to: from, tool: this.tool, square: p.shift };
      this.onChange();
      return;
    }
    const handle = this.handleAt(p);
    const frame = this.frame();
    const lone = this.lone();
    if (handle && lone?.kind === "connector") {
      this.gesture = { kind: "end", which: handle === "w" ? "from" : "to", elements: [lone] };
      this.onChange();
      return;
    }
    if (handle && frame) {
      const elements = this.free(
        withFrameContentsIf(handle === "rotate", this.scene, this.selection),
      );
      const box = { x: frame.x, y: frame.y, w: frame.w, h: frame.h };
      if (handle === "rotate") {
        const around = centerOf(frame);
        const from = Math.atan2(at.y - around.y, at.x - around.x);
        this.gesture = { kind: "rotate", from, elements, around, box };
      } else this.gesture = { kind: "resize", handle, elements, box };
      this.onChange();
      return;
    }
    const dot = this.dotAt(p);
    if (dot) {
      this.startConnect(dot, p);
      return;
    }
    const hit = this.scene.hit(at, HIT / this.camera.zoom);
    // Inside the selection's box a drag moves it, also where nothing is hit (a frame).
    const inSelection = !hit && frame && this.selection.size > 0 && inside(frame, at);
    const id = hit?.id ?? (inSelection ? ([...this.selection][0] ?? null) : null);
    const was = id !== null && this.selection.has(id);
    if (id && !was) {
      this.selection = p.shift ? new Set([...this.selection, id]) : new Set([id]);
    }
    if (!id && !p.shift) this.selection = new Set();
    this.gesture = id
      ? { kind: "press", from: at, id: hit ? id : null, additive: p.shift, was, alt: p.alt }
      : { kind: "marquee", from: at, to: at, base: new Set(this.selection) };
    this.onChange();
  }

  /** `all`: every position since the last event, for a pen that reports more of them. */
  pointerMove(p: Pointer, all: readonly Pointer[] = []): void {
    const g = this.gesture;
    if (!g) return;
    const at = toWorld(p, this.camera);
    switch (g.kind) {
      case "pan":
        this.camera = panBy(g.camera, g.from.x - p.x, g.from.y - p.y);
        break;
      case "press":
        if (this.readOnly || distance(at, g.from) * this.camera.zoom < CLICK_SLOP) return;
        this.startMove(g.from, g.alt);
        if (this.gesture?.kind === "move") {
          this.pointerMove(p);
          return;
        }
        return;
      case "marquee": {
        g.to = at;
        const found = this.scene.inside(boxOf(g.from, g.to, false));
        this.selection = new Set([...g.base, ...found.map((e) => e.id)]);
        break;
      }
      case "ink":
        for (const each of all.length ? all : [p]) {
          g.to = inkPoint(toWorld(each, this.camera), each);
          const next = follow(g.points, g.to);
          const last = g.points[g.points.length - 1] as InkPoint;
          // Less than a screen px on is the same place.
          if (distance(next, last) * this.camera.zoom >= 1) g.points.push(next);
        }
        break;
      case "erase":
        this.eraseAlong(at);
        this.eraserAt = { x: p.x, y: p.y };
        break;
      case "laser":
        for (const each of all.length ? all : [p]) {
          this.laser.add(toWorld(each, this.camera), false, performance.now());
        }
        break;
      case "connect":
        this.connectTo(this.endAt(at, p.mod, g.from.id));
        break;
      case "end": {
        const [e] = g.elements;
        if (!e) break;
        const other = g.which === "from" ? e.to_id : e.from_id;
        const end = this.endAt(at, p.mod, other);
        const route = this.scene.routeOf(e);
        const ends = g.which === "from" ? [end.at, route.to] : [route.from, end.at];
        const patch = { ...endPatch(g.which, end), ...placeEnds(...(ends as [Point, Point])) };
        this.show(g.elements, [{ id: e.id, patch }]);
        break;
      }
      case "create":
        g.to = this.onGrid(at, p.mod);
        g.square = p.shift;
        break;
      case "move": {
        let dx = at.x - g.from.x;
        let dy = at.y - g.from.y;
        if (p.shift) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        this.guides = [];
        if (!p.mod) {
          const moved = { ...g.box, x: g.box.x + dx, y: g.box.y + dy };
          const snapped = snapTo(moved, g.near, SNAP / this.camera.zoom);
          if (!p.shift || dx !== 0) dx += snapped.dx;
          if (!p.shift || dy !== 0) dy += snapped.dy;
          this.guides = p.shift ? [] : snapped.guides;
          if (this.snapGrid) {
            const on = (axis: "x" | "y") => this.guides.some((guide) => guide.axis === axis);
            if (!on("x") && (!p.shift || dx !== 0)) dx = toGrid(g.box.x + dx) - g.box.x;
            if (!on("y") && (!p.shift || dy !== 0)) dy = toGrid(g.box.y + dy) - g.box.y;
          }
        }
        this.show(g.elements, move(g.elements, dx, dy));
        break;
      }
      case "resize": {
        const [only] = g.elements;
        const to = this.onGrid(at, p.mod);
        if (g.elements.length === 1 && only) {
          // An image keeps its ratio; Shift is for the others.
          const keep = p.shift || only.kind === "image";
          const patch = isLine(only)
            ? moveEnd(only, g.handle, to, p.shift)
            : resizeOne(only, g.handle, only.rotation ? at : to, keep);
          this.show(g.elements, [{ id: only.id, patch }]);
        } else {
          const box = resizeBox(g.box, g.handle, to, p.shift);
          this.show(g.elements, resizeMany(g.elements, g.box, box));
        }
        this.fitPreview();
        break;
      }
      case "rotate": {
        let angle = Math.atan2(at.y - g.around.y, at.x - g.around.x) - g.from;
        if (p.shift) angle = Math.round(angle / (Math.PI / 12)) * (Math.PI / 12);
        this.show(g.elements, turn(g.elements, g.around, angle));
      }
    }
    this.onChange();
  }

  pointerUp(p: Pointer): void {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    this.guides = [];
    switch (g.kind) {
      case "press":
        if (g.additive && g.was && g.id) {
          const left = new Set(this.selection);
          left.delete(g.id);
          this.selection = left;
        } else if (!g.additive) {
          // A click on one of several, or inside an empty part of the selection's box.
          this.selection = g.id ? new Set([g.id]) : new Set();
        }
        break;
      case "ink":
        this.finishInk(g);
        break;
      case "erase":
        if (g.ids.size) {
          this.writer.remove([...g.ids]);
          this.prune();
        }
        if (this.tool !== "eraser") this.eraserAt = null;
        break;
      case "comment":
        this.finishComment(toWorld(p, this.camera));
        break;
      case "connect":
        this.finishConnect(g, p);
        break;
      case "end":
        this.target = null;
        this.finishChange(g.elements, false);
        break;
      case "create":
        this.finishCreate(g, this.onGrid(toWorld(p, this.camera), p.mod));
        break;
      case "move":
        if (g.copy) this.finishCopy();
        else this.finishChange(g.elements, true);
        break;
      case "resize":
      case "rotate":
        this.finishChange(g.elements, false);
        break;
      default:
    }
    this.clearPreview();
    this.onChange();
  }

  /** Puts everything back as before the gesture. */
  cancel(): void {
    const g = this.gesture;
    this.gesture = null;
    if (g?.kind === "marquee") this.selection = g.base;
    if (g?.kind === "move" && g.copy) this.selection = new Set();
    this.target = null;
    if (g?.kind === "erase" && this.tool !== "eraser") this.eraserAt = null;
    this.guides = [];
    this.clearPreview();
    this.onChange();
  }

  doubleClick(p: Pointer): void {
    if (this.tool !== "select") return;
    const at = toWorld(p, this.camera);
    const hit = this.scene.hit(at, HIT / this.camera.zoom);
    if (hit && isCard(hit)) this.onOpen?.(hit);
    else if (hit) this.edit(hit.id);
    if (hit || this.readOnly) return;
    const box = { ...DEFAULT_BOX.text, x: at.x, y: at.y - DEFAULT_BOX.text.h / 2 };
    this.create(makeElement(this.boardId, "text", box, topRank(this.scene)), true);
  }

  // -------------------------------------------------------------------------------------
  // Keyboard. Returns whether the key was used.

  keyDown(k: KeyPress): boolean {
    if (k.key === " " && !k.mod) {
      this.space = true;
      this.onChange();
      return true;
    }
    if (k.key === "Escape") {
      if (this.gesture) this.cancel();
      else if (this.tool !== "select") this.setTool("select");
      else if (this.selection.size) this.select([]);
      else return false;
      return true;
    }
    if (this.gesture) return false;
    if (k.mod && !k.alt) {
      switch (k.key.toLowerCase()) {
        case "a":
          this.select(
            this.scene
              .all()
              .filter((e) => !e.locked)
              .map((e) => e.id),
          );
          return true;
        case "b":
          return this.toggleBold();
        case "d":
          return this.duplicate();
        case "]":
          return this.stack(k.shift ? "front" : "forward");
        case "[":
          return this.stack(k.shift ? "back" : "backward");
        case "=":
        case "+":
          this.zoomTo(this.camera.zoom * 1.25);
          return true;
        case "-":
          this.zoomTo(this.camera.zoom / 1.25);
          return true;
        default:
          return false;
      }
    }
    if (k.mod || k.alt) return false;
    if (k.shift && (k.key === "!" || k.key === "1")) {
      this.fitAll();
      return true;
    }
    if (k.shift && (k.key === "@" || k.key === "2" || k.key === '"')) {
      this.fitSelection();
      return true;
    }
    if (k.key === "Delete" || k.key === "Backspace") return this.remove();
    if (k.key === "Enter" || k.key === "F2") {
      const [id] = this.selection;
      if (this.selection.size !== 1 || !id) return false;
      const e = this.scene.get(id);
      if (e && isCard(e) && this.onOpen) {
        this.onOpen(e);
        return true;
      }
      this.edit(id);
      return this.editing !== null;
    }
    const arrow = ARROWS[k.key];
    if (arrow) {
      if (!this.selection.size && arrow.x) return this.stepFrame(arrow.x > 0 ? 1 : -1);
      const step = k.shift ? 10 : 1;
      return this.nudge(arrow.x * step, arrow.y * step);
    }
    if (k.shift) return false;
    const tool = TOOL_KEYS[k.key.toLowerCase()];
    if (!tool || (tool === "laser" && !this.canPoint)) return false;
    this.setTool(tool);
    return true;
  }

  /** The pointer moves with no button down. */
  hover(p: Point): void {
    if (this.tool === "eraser") {
      this.eraserAt = { x: p.x, y: p.y };
      this.onChange();
    } else if (this.tool === "connector") {
      const before = this.target;
      this.endAt(toWorld(p, this.camera), false, null);
      if (this.target !== before) this.onChange();
    }
  }

  /** The pointer left the board. */
  leave(): void {
    if (this.gesture || (!this.eraserAt && !this.target)) return;
    this.eraserAt = null;
    this.target = null;
    this.onChange();
  }

  keyUp(key: string): void {
    if (key !== " " || !this.space) return;
    this.space = false;
    this.onChange();
  }

  // -------------------------------------------------------------------------------------
  // Commands on the selection

  remove(): boolean {
    if (this.readOnly) return false;
    const ids = this.selected()
      .filter((e) => !e.locked)
      .map((e) => e.id);
    if (!ids.length) return false;
    this.writer.remove(ids);
    this.prune();
    this.onChange();
    return true;
  }

  duplicate(): boolean {
    const list = this.copied();
    if (!list.length) return false;
    return this.paste(list, 24, 24);
  }

  /** Adds copies of elements (of this board or another) and selects them. */
  paste(elements: BoardElement[], dx: number, dy: number): boolean {
    if (!elements.length || this.readOnly) return false;
    const made = copies(elements, this.boardId, this.scene, dx, dy);
    this.writer.add(made);
    this.selection = new Set(made.map((e) => e.id));
    this.onChange();
    return true;
  }

  /** Pastes in the middle of the view. */
  pasteHere(elements: BoardElement[]): boolean {
    const ids = new Map(elements.map((e) => [e.id, e]));
    const box = union(
      elements.map((e) =>
        e.kind === "connector" ? routeOf(e, (id) => ids.get(id)).box : bounds(e),
      ),
    );
    if (!box) return false;
    const view = centerOf(visibleRect(this.camera, this.size));
    const c = centerOf(box);
    return this.paste(elements, view.x - c.x, view.y - c.y);
  }

  pasteText(text: string): boolean {
    const clean = text.trim().slice(0, 10_000);
    if (!clean || this.readOnly) return false;
    const c = centerOf(visibleRect(this.camera, this.size));
    const e = makeElement(
      this.boardId,
      "text",
      { ...DEFAULT_BOX.text, x: c.x - DEFAULT_BOX.text.w / 2, y: c.y },
      topRank(this.scene),
      { text: clean },
    );
    e.h = roundCoordinate(textLayout(e, this.measure).height);
    this.create(e, false);
    return true;
  }

  /**
   * Elements for images of some sizes, side by side around a point (the middle of the view),
   * at most as large as the view. The page fills in their files and writes them.
   */
  imageElements(sizes: Array<{ w: number; h: number }>, at?: Point): BoardElement[] {
    const view = visibleRect(this.camera, this.size);
    const boxes = sizes.map(({ w, h }) => {
      const k = Math.min(1, (view.w * 0.6) / w, (view.h * 0.6) / h);
      return { w: w * k, h: h * k };
    });
    const gap = 24;
    const total = boxes.reduce((sum, b) => sum + b.w + gap, -gap);
    const middle = at ? toWorld(at, this.camera) : centerOf(view);
    let x = middle.x - total / 2;
    let { last } = this.scene.rankRange();
    return boxes.map(({ w, h }) => {
      last = rankBetween(last, null);
      const box = { x, y: middle.y - h / 2, w, h };
      x += w + gap;
      const e = makeElement(this.boardId, "image", box, last);
      e.frame_id = this.scene.frameAt(centerOf(box), new Set())?.id ?? null;
      return e;
    });
  }

  /** A card for a task or a note, in the middle of the view or around a point of it. */
  cardElement(kind: "task" | "note", refId: string, at?: Point): BoardElement {
    const size = DEFAULT_BOX[kind];
    const middle = at ? toWorld(at, this.camera) : centerOf(visibleRect(this.camera, this.size));
    const box = { x: middle.x - size.w / 2, y: middle.y - size.h / 2, ...size };
    // One after the other in the same place would hide each other.
    const taken = () =>
      this.scene.inArea(box).some((e) => isCard(e) && e.x === box.x && e.y === box.y);
    while (!at && taken()) {
      box.x += 24;
      box.y += 24;
    }
    const e = makeElement(this.boardId, kind, box, topRank(this.scene), { ref_id: refId });
    e.frame_id = this.scene.frameAt(centerOf(box), new Set())?.id ?? null;
    return e;
  }

  /** What a copy takes: the selection with what its frames hold. */
  copied(): BoardElement[] {
    return withCopiedContents(this.scene, this.selection).map((e) => this.placed(e));
  }

  stack(to: Stacking): boolean {
    return this.write(restack(this.scene, this.selection, to));
  }

  alignSelection(how: Alignment): boolean {
    return this.writeMoved(align(this.movable(), how));
  }

  distributeSelection(axis: "x" | "y"): boolean {
    return this.writeMoved(distribute(this.movable(), axis));
  }

  /** What aligning moves: not what is locked, nor what moves with its frame. */
  movable(): BoardElement[] {
    return this.selected().filter(
      (e) => !e.locked && e.kind !== "connector" && !(e.frame_id && this.selection.has(e.frame_id)),
    );
  }

  /** Sets a property on every selected element it fits. */
  style(patchOf: (e: BoardElement) => BoardElementPatch | null): boolean {
    const patches: Patch[] = [];
    for (const e of this.selected()) {
      const patch = patchOf(e);
      if (!patch) continue;
      const fits = e.kind === "text" ? this.fitText(patchElement(e, patch, e.updated_at)) : null;
      patches.push({ id: e.id, patch: { ...patch, ...fits } });
    }
    return this.write(patches);
  }

  /** Bold text, or plain if all of it is bold. */
  toggleBold(): boolean {
    const bolds = (e: BoardElement) => !e.locked && hasText(e) && e.kind !== "frame";
    const all = this.selected().filter(bolds);
    const bold = !all.every((e) => styleOf(e).bold);
    return this.style((e) => (bolds(e) ? { style: styleWith(e, { bold }) } : null));
  }

  nudge(dx: number, dy: number): boolean {
    const list = this.free(withFrameContents(this.scene, this.selection));
    return this.writeMoves(list, move(list, dx, dy));
  }

  /** A sticky beside the one being edited, ready to type in (Tab). */
  nextSticky(id: string): void {
    const e = this.scene.get(id);
    if (e?.kind !== "sticky") return;
    const box = { x: e.x + e.w + 24, y: e.y, w: e.w, h: e.h };
    const { fill_color, font_size, frame_id } = e;
    this.create(
      makeElement(this.boardId, "sticky", box, topRank(this.scene), {
        fill_color,
        font_size,
        frame_id,
      }),
      true,
    );
  }

  // -------------------------------------------------------------------------------------
  // Inside

  private write(patches: Patch[]): boolean {
    if (!patches.length || this.readOnly) return false;
    this.writer.update(patches);
    this.onChange();
    return true;
  }

  /** Moves that take along what frames hold. */
  private writeMoved(patches: Patch[]): boolean {
    const all = new Map(patches.map((p) => [p.id, p]));
    for (const { id, patch } of patches) {
      const e = this.scene.get(id);
      if (e?.kind !== "frame") continue;
      const dx = (patch.x ?? e.x) - e.x;
      const dy = (patch.y ?? e.y) - e.y;
      for (const p of move(withFrameContents(this.scene, [id]), dx, dy)) {
        if (!all.has(p.id)) all.set(p.id, p);
      }
    }
    const list = [...all.keys()].flatMap((id) => this.scene.get(id) ?? []);
    return this.writeMoves(list, [...all.values()]);
  }

  /** Writes moves that change something, with the frames the elements end up in. */
  private writeMoves(elements: BoardElement[], patches: Patch[]): boolean {
    const by = new Map(patches.map((p) => [p.id, p.patch]));
    const now = Date.now();
    const moved = elements.flatMap((e) => {
      const after = patchElement(e, by.get(e.id) ?? {}, now);
      return after.x !== e.x || after.y !== e.y ? [after] : [];
    });
    const ids = new Set(moved.map((e) => e.id));
    return this.write(
      merge(
        patches.filter((p) => ids.has(p.id)),
        reframe(this.scene, moved),
      ),
    );
  }

  /** A connector as its ends are now: what it stores of an attached end may be old. */
  private placed(e: BoardElement): BoardElement {
    if (e.kind !== "connector") return e;
    const { from, to } = this.scene.routeOf(e);
    return patchElement(e, placeEnds(from, to), e.updated_at);
  }

  /** Without the connectors that go where their elements go. */
  private free(elements: BoardElement[]): BoardElement[] {
    return elements
      .filter((e) => !(e.kind === "connector" && e.from_id && e.to_id))
      .map((e) => this.placed(e));
  }

  /** The end a connector would have at a point; `except` is the element at its other end. */
  private endAt(at: Point, free: boolean, except: string | null): End {
    const { zoom } = this.camera;
    const on = free ? null : this.scene.attachAt(at, HIT / zoom);
    this.target = on && on.id !== except ? on : null;
    if (this.target) return endOn(this.target, at, zoom);
    return { at: this.onGrid(at, free), id: null, anchor: null };
  }

  /** Starts drawing a connector from an end, at the pointer. */
  private startConnect(from: End, p: Point): void {
    const element = makeElement(
      this.boardId,
      "connector",
      { ...from.at, w: 0, h: 0 },
      topRank(this.scene),
    );
    this.gesture = { kind: "connect", from, to: from, element, start: { x: p.x, y: p.y } };
    this.connectTo(from);
    this.onChange();
  }

  private connectTo(to: End): void {
    const g = this.gesture;
    if (g?.kind !== "connect") return;
    g.to = to;
    g.element = patchElement(
      g.element,
      { ...endPatch("from", g.from), ...endPatch("to", to), ...placeEnds(g.from.at, to.at) },
      g.element.updated_at,
    );
  }

  private finishConnect(g: Extract<Gesture, { kind: "connect" }>, p: Point): void {
    this.target = null;
    if (distance(p, g.start) < CLICK_SLOP * 2) return;
    this.tool = "select";
    this.create(g.element, false);
  }

  /** A thread goes on what is under it: an element, else the frame around it. */
  private finishComment(at: Point): void {
    this.tool = "select";
    const hit = this.scene.hit(at, HIT / this.camera.zoom) ?? this.scene.frameAt(at, new Set());
    this.onComment?.(placeAt(at, hit));
  }

  private finishInk(g: Extract<Gesture, { kind: "ink" }>): void {
    const { color, width } = this.pens[g.tool];
    // Where the pen was lifted, which the smoothed line has not reached.
    const points = [...g.points, g.to];
    const tolerance = Math.min(0.5, 0.5 / this.camera.zoom);
    let { last } = this.scene.rankRange();
    const made = storeStroke(points, tolerance, width).map((stroke) => {
      last = rankBetween(last, null);
      const e = makeElement(this.boardId, "stroke", stroke.box, last, {
        points: stroke.points,
        stroke_color: color,
        stroke_width: width,
        style: g.tool === "highlighter" ? JSON.stringify({ highlight: true }) : null,
      });
      e.frame_id = this.scene.frameAt(centerOf(stroke.box), new Set())?.id ?? null;
      return e;
    });
    this.writer.add(made);
  }

  /** Erases the strokes between where the eraser was and a point. */
  private eraseAlong(to: Point): void {
    const g = this.gesture;
    if (g?.kind !== "erase") return;
    const reach = ERASER / this.camera.zoom;
    const steps = Math.max(1, Math.ceil(distance(g.at, to) / reach));
    const before = g.ids.size;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const at = { x: g.at.x + (to.x - g.at.x) * t, y: g.at.y + (to.y - g.at.y) * t };
      for (const e of this.scene.strokesAt(at, reach)) if (!e.locked) g.ids.add(e.id);
    }
    g.at = to;
    if (g.ids.size !== before) this.hidden = new Set(g.ids);
  }

  /** A text as high as its lines: what that changes. */
  private fitText(e: BoardElement): BoardElementPatch {
    const h = roundCoordinate(textLayout(e, this.measure).height);
    return h === e.h ? {} : withHeight(e, h);
  }

  /** Texts being resized, as high as their lines. */
  private fitPreview(): void {
    for (const [id, e] of this.preview) {
      if (e.kind !== "text") continue;
      (this.preview as Map<string, BoardElement>).set(
        id,
        patchElement(e, this.fitText(e), e.updated_at),
      );
    }
  }

  /** A point on the grid, if positions snap to it. */
  private onGrid(p: Point, free: boolean): Point {
    return this.snapGrid && !free ? { x: toGrid(p.x), y: toGrid(p.y) } : p;
  }

  private create(e: BoardElement, edit: boolean): void {
    if (this.readOnly) return;
    this.writer.add([e]);
    this.selection = new Set([e.id]);
    if (edit && this.scene.get(e.id)) this.editing = { id: e.id, fresh: true };
    this.onChange();
  }

  private handleAt(p: Point): Handle | "rotate" | null {
    const reach = HANDLE_SIZE;
    for (const { handle, at } of this.handles()) {
      if (Math.abs(p.x - at.x) <= reach && Math.abs(p.y - at.y) <= reach) return handle;
    }
    return null;
  }

  /** The anchor dot under a screen point. */
  private dotAt(p: Point): End | null {
    const reach = HANDLE_SIZE;
    const found = this.dots().find(
      ({ at }) => Math.abs(p.x - at.x) <= reach && Math.abs(p.y - at.y) <= reach,
    );
    return found?.end ?? null;
  }

  private startMove(from: Point, copy: boolean): void {
    const chosen = copy ? this.copied() : this.free(withFrameContents(this.scene, this.selection));
    const box = union(chosen.map((e) => this.boxOf(e)));
    if (!box) {
      this.gesture = null;
      return;
    }
    const elements = copy ? copies(chosen, this.boardId, this.scene, 0, 0) : chosen;
    if (copy) this.selection = new Set(elements.map((e) => e.id));
    const moving = new Set(chosen.map((e) => e.id));
    // Boxes to line up with: what is in view, a bounded number of them.
    const near: Rect[] = [];
    for (const e of this.scene.inArea(visibleRect(this.camera, this.size))) {
      if (e.kind === "connector" || e.kind === "stroke" || near.length >= 400) continue;
      if (copy || !moving.has(e.id)) near.push(bounds(e));
    }
    this.gesture = { kind: "move", from, elements, box, near, copy };
  }

  private show(elements: BoardElement[], patches: Patch[]): void {
    const byId = new Map(patches.map((p) => [p.id, p.patch]));
    const now = Date.now();
    this.preview = new Map(
      elements.map((e) => {
        const patch = byId.get(e.id);
        return [e.id, patch ? patchElement(e, patch, now) : e];
      }),
    );
    // Kept as it is during a gesture, so the scene layer is not drawn again.
    this.followers = this.scene
      .connectorsOn(this.preview.keys())
      .filter((e) => !this.preview.has(e.id));
    const ids = [...this.preview.keys(), ...this.followers.map((e) => e.id)];
    if (this.hidden.size !== ids.length || !ids.every((id) => this.hidden.has(id))) {
      this.hidden = new Set(ids);
    }
  }

  private clearPreview(): void {
    if (this.preview.size) this.preview = new Map();
    this.followers = [];
    if (this.hidden.size) this.hidden = new Set();
  }

  private finishChange(elements: BoardElement[], moved: boolean): void {
    if (!this.preview.size) return;
    const after = [...this.preview.values()];
    const befores = new Map(elements.map((e) => [e.id, e]));
    const changed: Patch[] = [];
    for (const e of after) {
      const before = befores.get(e.id);
      const { x, y, w, h, rotation, points, from_id, from_anchor, to_id, to_anchor } = e;
      const patch: BoardElementPatch =
        e.kind === "connector"
          ? { x, y, w, h, points, from_id, from_anchor, to_id, to_anchor }
          : { x, y, w, h, rotation };
      const keys = Object.keys(patch) as Array<keyof BoardElementPatch>;
      if (before && keys.some((k) => before[k] !== e[k])) changed.push({ id: e.id, patch });
    }
    if (!changed.length) return;
    const frames = moved ? reframe(this.scene, after) : [];
    this.writer.update(merge(changed, frames));
  }

  private finishCopy(): void {
    const made = [...this.preview.values()];
    if (!made.length) return;
    const frames = new Map(reframe(this.scene, made).map((p) => [p.id, p.patch.frame_id ?? null]));
    this.writer.add(
      made.map((e) => {
        const frame_id = frames.get(e.id);
        return frame_id === undefined ? e : { ...e, frame_id };
      }),
    );
  }

  private finishCreate(g: Extract<Gesture, { kind: "create" }>, to: Point): void {
    const drawn = boxOf(g.from, to, g.square);
    const click = Math.max(drawn.w, drawn.h) * this.camera.zoom < CLICK_SLOP * 2;
    const kind = isShape(g.tool) ? "shape" : g.tool;
    if (kind !== "sticky" && kind !== "text" && kind !== "frame" && kind !== "shape") return;
    const size = DEFAULT_BOX[kind];
    let box = drawn;
    if (click) {
      const corner = kind === "text" || kind === "frame";
      box = corner
        ? { x: g.from.x, y: g.from.y - (kind === "text" ? size.h / 2 : 0), ...size }
        : { x: g.from.x - size.w / 2, y: g.from.y - size.h / 2, ...size };
    } else if (kind === "text") box = { ...drawn, h: size.h };
    const over: Partial<BoardElement> = {};
    if (isShape(g.tool)) over.shape = g.tool;
    if (kind === "sticky") over.fill_color = "yellow";
    if (g.tool === "line" && !click) {
      // A line goes from corner to corner; drawn the other way, it is turned.
      const line = lineBetween(g.from, g.square ? straightened(g.from, to) : to);
      box = line;
      over.rotation = line.rotation;
    } else if (g.tool === "line") box = { ...box, h: 0 };
    const rank = kind === "frame" ? bottomRank(this.scene) : topRank(this.scene);
    const e = makeElement(this.boardId, kind, box, rank, over);
    if (kind !== "frame") {
      e.frame_id = this.scene.frameAt(centerOf(bounds(e)), new Set())?.id ?? null;
    }
    this.tool = "select";
    this.create(e, kind !== "shape");
  }
}

const TOOL_KEYS: Record<string, Tool> = {
  v: "select",
  h: "hand",
  p: "pen",
  m: "highlighter",
  e: "eraser",
  c: "connector",
  s: "sticky",
  t: "text",
  f: "frame",
  r: "rect",
  o: "ellipse",
  d: "diamond",
  l: "line",
  x: "laser",
  k: "comment",
};

const ARROWS: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

const RESIZE_CURSOR: Record<Handle, string> = {
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
};

/** The handles of a text: its width. */
const SIDES: readonly Handle[] = ["e", "w"];
/** Those of an image: its size. */
const CORNERS: readonly Handle[] = ["nw", "ne", "se", "sw"];

export function isLine(e: BoardElement): boolean {
  return e.kind === "shape" && e.shape === "line";
}

/** `to`, turned around `from` to the nearest multiple of 15 degrees. */
function straightened(from: Point, to: Point): Point {
  const step = Math.PI / 12;
  const angle = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / step) * step;
  const length = distance(from, to);
  return { x: from.x + length * Math.cos(angle), y: from.y + length * Math.sin(angle) };
}

/** A line with one end moved. */
function moveEnd(e: BoardElement, handle: Handle, at: Point, straight: boolean): BoardElementPatch {
  const [from, to] = lineEnds(e);
  const fixed = handle === "w" ? to : from;
  const end = straight ? straightened(fixed, at) : at;
  return handle === "w" ? lineBetween(end, fixed) : lineBetween(fixed, end);
}

export function isCard(e: BoardElement): boolean {
  return e.kind === "task" || e.kind === "note";
}

/** Whether an element can become a task: it has something to say. */
export function canBecomeTask(e: BoardElement): boolean {
  const writes = e.kind === "sticky" || e.kind === "text" || e.kind === "shape";
  return writes && !e.locked && !!e.text?.trim();
}

export function hasText(e: BoardElement): boolean {
  return (
    e.kind === "sticky" ||
    e.kind === "text" ||
    e.kind === "frame" ||
    e.kind === "connector" ||
    (e.kind === "shape" && e.shape !== "line")
  );
}

function inkPoint(at: Point, { pressure }: Pointer): InkPoint {
  return pressure === undefined ? at : { ...at, pressure };
}

function boxOf(a: Point, b: Point, square: boolean): Rect {
  let w = Math.abs(b.x - a.x);
  let h = Math.abs(b.y - a.y);
  if (square) w = h = Math.max(w, h);
  return { x: b.x < a.x ? a.x - w : a.x, y: b.y < a.y ? a.y - h : a.y, w, h };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function inside(f: Rect & { rotation: number }, p: Point): boolean {
  const q = rotate(p, centerOf(f), -f.rotation);
  const r = inflate(f, 0);
  return q.x >= r.x && q.y >= r.y && q.x <= r.x + r.w && q.y <= r.y + r.h;
}

/** Turning a frame takes along what it holds; resizing one does not. */
function withFrameContentsIf(
  contents: boolean,
  scene: Scene,
  ids: ReadonlySet<string>,
): BoardElement[] {
  if (contents) return withFrameContents(scene, ids);
  const out: BoardElement[] = [];
  for (const id of ids) {
    const e = scene.get(id);
    if (e && !e.locked) out.push(e);
  }
  return out;
}

/** The selection with what its frames hold, locked elements included. */
function withCopiedContents(scene: Scene, ids: ReadonlySet<string>): BoardElement[] {
  const out = new Map<string, BoardElement>();
  for (const id of ids) {
    const e = scene.get(id);
    if (!e) continue;
    out.set(e.id, e);
    if (e.kind === "frame") for (const inside of scene.inFrame(e.id)) out.set(inside.id, inside);
  }
  return [...out.values()];
}
