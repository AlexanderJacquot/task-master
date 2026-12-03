import type { BoardBackground, BoardElement } from "../../../lib/types";
import { type Camera, type Size, snap } from "./camera";
import { type DrawContext, drawElement } from "./draw";
import { GRID, type Rect } from "./geometry";
import { CanvasPainter } from "./painter";
import { SURFACE } from "./palette";
import type { Scene } from "./scene";

type Context = CanvasRenderingContext2D;

export interface ViewState extends Omit<DrawContext, "zoom" | "route"> {
  camera: Camera;
  background: BoardBackground;
  /** Elements drawn elsewhere (being dragged, on the interaction layer). */
  hidden?: ReadonlySet<string>;
}

/** What the scene layer shows now, in whole device pixels of the world's origin. */
interface Shown {
  left: number;
  top: number;
  scale: number;
  version: number;
  key: string;
  background: BoardBackground;
}

/**
 * Draws the background and the elements, each on its own layer. Panning moves what is
 * already drawn and draws only the edge that comes into view; everything else is drawn
 * again, culled to the view (docs/rendering-performance.md, "Boards").
 */
export class BoardView {
  private dpr = 1;
  private shown: Shown | null = null;
  private hiddenIds: ReadonlySet<string> | undefined;

  constructor(
    private readonly background: Context,
    private readonly elements: Context,
    private readonly scene: Scene,
  ) {}

  resize(size: Size, dpr: number): void {
    this.dpr = dpr;
    for (const g of [this.background, this.elements]) {
      g.canvas.width = Math.round(size.w * dpr);
      g.canvas.height = Math.round(size.h * dpr);
    }
    this.shown = null;
  }

  /** Draws everything again at the next frame (a font or an image has loaded). */
  invalidate(): void {
    this.shown = null;
  }

  /** Draws a frame; returns how many elements it drew. */
  render(state: ViewState): number {
    const camera = snap(state.camera, this.dpr);
    const scale = camera.zoom * this.dpr;
    const left = Math.round(camera.x * scale);
    const top = Math.round(camera.y * scale);
    const now: Shown = {
      left,
      top,
      scale,
      version: this.scene.version,
      key: `${state.theme} ${state.editing ?? ""}`,
      background: state.background,
    };
    const was = this.shown;
    const same =
      was !== null &&
      was.scale === scale &&
      was.version === now.version &&
      was.key === now.key &&
      this.hiddenIds === state.hidden;
    this.shown = now;
    this.hiddenIds = state.hidden;
    if (!same || was.left !== left || was.top !== top || was.background !== now.background) {
      drawGrid(this.background, state, left, top, camera.zoom, this.dpr);
    }
    const { width, height } = this.elements.canvas;
    if (!same) return this.paint(state, now, { x: 0, y: 0, w: width, h: height });
    const dx = was.left - left;
    const dy = was.top - top;
    if (!dx && !dy) return 0;
    if (Math.abs(dx) >= width || Math.abs(dy) >= height) {
      return this.paint(state, now, { x: 0, y: 0, w: width, h: height });
    }
    const g = this.elements;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = "copy";
    g.drawImage(g.canvas, dx, dy);
    g.globalCompositeOperation = "source-over";
    let drawn = 0;
    if (dx) {
      drawn += this.paint(state, now, {
        x: dx > 0 ? 0 : width + dx,
        y: 0,
        w: Math.abs(dx),
        h: height,
      });
    }
    if (dy) {
      drawn += this.paint(state, now, {
        x: 0,
        y: dy > 0 ? 0 : height + dy,
        w: width,
        h: Math.abs(dy),
      });
    }
    return drawn;
  }

  /** Draws the elements in a part of the canvas, given in device pixels. */
  private paint(state: ViewState, at: Shown, part: Rect): number {
    const g = this.elements;
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.beginPath();
    g.rect(part.x, part.y, part.w, part.h);
    g.clip();
    g.clearRect(part.x, part.y, part.w, part.h);
    const area = {
      x: (at.left + part.x) / at.scale,
      y: (at.top + part.y) / at.scale,
      w: part.w / at.scale,
      h: part.h / at.scale,
    };
    const painter = new CanvasPainter(g, at.scale, at.left, at.top);
    const context: DrawContext = {
      ...state,
      zoom: at.scale / this.dpr,
      route: (e) => this.scene.routeOf(e),
    };
    let drawn = 0;
    for (const e of this.scene.inArea(area)) {
      if (state.hidden?.has(e.id)) continue;
      drawElement(painter, e, context);
      drawn++;
    }
    g.restore();
    return drawn;
  }
}

/** Draws in world units on the interaction layer, where the other layers draw. */
export function worldPainter(g: Context, camera: Camera, dpr: number): CanvasPainter {
  const at = snap(camera, dpr);
  const scale = at.zoom * dpr;
  return new CanvasPainter(g, scale, Math.round(at.x * scale), Math.round(at.y * scale));
}

/** Draws elements on the interaction layer (a drag in progress), over a cleared canvas. */
export function drawMoving(
  g: Context,
  elements: Iterable<BoardElement>,
  state: ViewState,
  dpr: number,
  route: DrawContext["route"],
): void {
  const painter = worldPainter(g, state.camera, dpr);
  for (const e of elements) drawElement(painter, e, { ...state, zoom: state.camera.zoom, route });
}

/**
 * The page colour and its dots or lines. One path of small rects: filling the layer with a
 * pattern costs about ten times as much on the CPU path.
 */
function drawGrid(
  g: Context,
  state: ViewState,
  left: number,
  top: number,
  zoom: number,
  dpr: number,
): void {
  const { width, height } = g.canvas;
  const surface = SURFACE[state.theme];
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = surface.page;
  g.fillRect(0, 0, width, height);
  if (state.background === "none") return;
  // Zoomed out, only every second, fourth, ... mark, so they never crowd.
  let step = GRID * zoom * dpr;
  while (step < 14 * dpr) step *= 2;
  const first = (origin: number) => -(((origin % step) + step) % step);
  const thin = Math.max(1, Math.round(dpr));
  const mark = state.background === "dots" ? Math.max(1, Math.round(2 * dpr)) : thin;
  g.beginPath();
  if (state.background === "dots") {
    for (let y = first(top); y < height; y += step) {
      for (let x = first(left); x < width; x += step) {
        g.rect(Math.round(x), Math.round(y), mark, mark);
      }
    }
  } else {
    for (let x = first(left); x < width; x += step) g.rect(Math.round(x), 0, thin, height);
    for (let y = first(top); y < height; y += step) g.rect(0, Math.round(y), width, thin);
  }
  g.fillStyle = surface.grid;
  g.fill();
}
