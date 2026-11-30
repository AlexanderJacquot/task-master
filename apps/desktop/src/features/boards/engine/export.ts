// What an exported image shows: the board, a frame or some elements, drawn by the code that
// draws the screen.

import type { BoardElement } from "../../../lib/types";
import { drawnRouteBox } from "./connector";
import { type DrawContext, drawElement, LABEL_WIDTH, textLayout } from "./draw";
import { bounds, inflate, type Rect, union } from "./geometry";
import { widestOf } from "./ink";
import { CanvasPainter, type Painter } from "./painter";
import { type BoardTheme, SURFACE } from "./palette";
import type { Scene } from "./scene";
import { SvgPainter } from "./svg";
import type { Measure } from "./text";

export type ExportScope =
  | { kind: "board" }
  | { kind: "frame"; id: string }
  | { kind: "selection"; ids: ReadonlySet<string> };

/** What is drawn (bottom first) and the part of the board the image shows. */
export interface Shot {
  area: Rect;
  elements: BoardElement[];
}

/** Room around what is exported. A frame has none: it is the image. */
const MARGIN = 24;
/** No level of detail: text and strokes are whole at any size. */
const FULL = 100;
/** An image is drawn in the light colours, whatever the app's. */
export const EXPORT_THEME: BoardTheme = "light";

/** The box an element's drawing takes, its border, title and label included. */
function drawnBox(e: BoardElement, scene: Scene, measure: Measure): Rect {
  const width = e.stroke_width ?? 2;
  if (e.kind === "connector") {
    const route = scene.routeOf(e);
    const box = drawnRouteBox(route, width);
    if (!e.text) return box;
    const text = textLayout(e, measure);
    const widest = Math.min(LABEL_WIDTH, longest(text.lines, text.font, measure));
    const { x, y } = route.middle;
    const w = widest + 8;
    const label = { x: x - w / 2, y: y - text.height / 2, w, h: text.height };
    return union([box, label]) ?? box;
  }
  if (e.kind === "stroke") return inflate(bounds(e), widestOf(e) / 2);
  const bordered = e.kind === "shape" || e.kind === "frame";
  const box = bordered ? inflate(bounds(e), width / 2) : bounds(e);
  // A frame's name is above it.
  return e.kind === "frame" && e.text?.trim() ? { ...box, y: box.y - 28, h: box.h + 28 } : box;
}

function longest(lines: string[], font: string, measure: Measure): number {
  return Math.max(0, ...lines.map((line) => measure(line, font)));
}

/** Null when there is nothing to show. */
export function shotOf(scene: Scene, scope: ExportScope, measure: Measure): Shot | null {
  if (scope.kind === "frame") {
    const frame = scene.get(scope.id);
    if (!frame) return null;
    const area = whole(bounds(frame));
    return { area, elements: scene.inArea(area) };
  }
  let elements = scene.all();
  if (scope.kind === "selection") {
    const { ids } = scope;
    elements = elements.filter((e) => ids.has(e.id) || (e.frame_id && ids.has(e.frame_id)));
  }
  const box = union(elements.map((e) => drawnBox(e, scene, measure)));
  return box && { area: whole(inflate(box, MARGIN)), elements };
}

/** A box on whole px, at least one wide and high. */
function whole(r: Rect): Rect {
  const x = Math.floor(r.x);
  const y = Math.floor(r.y);
  return {
    x,
    y,
    w: Math.max(1, Math.ceil(r.x + r.w) - x),
    h: Math.max(1, Math.ceil(r.y + r.h) - y),
  };
}

/** How cards and images look, which the page knows. */
export type ExportContext = Pick<DrawContext, "measure" | "card" | "picture">;

function draw(p: Painter, shot: Shot, scene: Scene, context: ExportContext): void {
  const c: DrawContext = {
    ...context,
    theme: EXPORT_THEME,
    zoom: FULL,
    route: (e) => scene.routeOf(e),
  };
  for (const e of shot.elements) drawElement(p, e, c);
}

export function exportSvg(
  shot: Shot,
  scene: Scene,
  context: ExportContext,
  options: { page: boolean; fonts?: string; href: ConstructorParameters<typeof SvgPainter>[0] },
): string {
  const painter = new SvgPainter(options.href);
  draw(painter, shot, scene, context);
  return painter.document(
    shot.area,
    options.page ? SURFACE[EXPORT_THEME].page : null,
    options.fonts,
  );
}

/** Canvases larger than this fail, or take too much memory. */
const MAX_SIDE = 16_384;
const MAX_PIXELS = 64_000_000;

/** The largest scale, up to `asked`, at which a canvas can hold the image. */
export function pngScale({ w, h }: { w: number; h: number }, asked: number): number {
  return Math.min(asked, MAX_SIDE / w, MAX_SIDE / h, Math.sqrt(MAX_PIXELS / (w * h)));
}

/** Draws on a canvas, which takes the image's size. */
export function exportCanvas(
  canvas: HTMLCanvasElement,
  shot: Shot,
  scene: Scene,
  context: ExportContext,
  options: { page: boolean; scale: number },
): void {
  const { area } = shot;
  canvas.width = Math.max(1, Math.floor(area.w * options.scale));
  canvas.height = Math.max(1, Math.floor(area.h * options.scale));
  const g = canvas.getContext("2d");
  if (!g) throw new Error("Could not draw the image.");
  if (options.page) {
    g.fillStyle = SURFACE[EXPORT_THEME].page;
    g.fillRect(0, 0, canvas.width, canvas.height);
  }
  const { scale } = options;
  g.imageSmoothingQuality = "high";
  draw(new CanvasPainter(g, scale, area.x * scale, area.y * scale), shot, scene, context);
}
