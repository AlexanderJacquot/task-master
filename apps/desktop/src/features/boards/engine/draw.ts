import type { BoardElement } from "../../../lib/types";
import { type Card, drawCard } from "./card";
import { arrowHead, arrowSize, type Route } from "./connector";
import { inkOf } from "./ink";
import type { Painter, Path, Picture } from "./painter";
import { type BoardTheme, color, SURFACE } from "./palette";
import { styleOf } from "./style";
import {
  LINE_HEIGHT,
  layout,
  type Measure,
  MIN_TEXT_PX,
  shrinkToFit,
  type TextLayout,
} from "./text";

/** Inner margin of stickies and labelled shapes. */
export const PADDING = 12;
const DEFAULT_SIZE = { sticky: 24, text: 20, shape: 18, frame: 16, connector: 16 } as const;
/** A connector's label is at most this wide. */
export const LABEL_WIDTH = 240;
/** How much of a highlighter's stroke covers what is under it. */
export const HIGHLIGHT = 0.4;
/** Control point distance that makes a cubic curve a quarter circle. */
const ROUND = 0.5523;

export interface DrawContext {
  theme: BoardTheme;
  /** Device-independent zoom, for the level of detail. */
  zoom: number;
  measure: Measure;
  /** The element whose text is being edited in the DOM: drawn without it. */
  editing?: string | null;
  /** Where a connector goes. */
  route(e: BoardElement): Route;
  /** What a task's or a note's card shows. */
  card?(e: BoardElement): Card | null;
  /** An image to draw at about this many screen px wide, once it is loaded. */
  picture?(id: string, width: number): Picture | null;
}

const outlines = new WeakMap<BoardElement, Path>();

/** A shape's outline in its own box. */
export function outline(e: BoardElement): Path {
  let path = outlines.get(e);
  if (!path) {
    path = makeOutline(e);
    outlines.set(e, path);
  }
  return path;
}

function makeOutline({ shape, w, h }: BoardElement): Path {
  const cx = w / 2;
  const cy = h / 2;
  switch (shape) {
    case "ellipse": {
      const rx = cx * ROUND;
      const ry = cy * ROUND;
      return [
        ["M", cx, 0],
        ["C", cx + rx, 0, w, cy - ry, w, cy],
        ["C", w, cy + ry, cx + rx, h, cx, h],
        ["C", cx - rx, h, 0, cy + ry, 0, cy],
        ["C", 0, cy - ry, cx - rx, 0, cx, 0],
        ["Z"],
      ];
    }
    case "diamond":
      return [["M", cx, 0], ["L", w, cy], ["L", cx, h], ["L", 0, cy], ["Z"]];
    case "triangle":
      return [["M", cx, 0], ["L", w, h], ["L", 0, h], ["Z"]];
    case "line":
      return [
        ["M", 0, 0],
        ["L", w, h],
      ];
    case "round": {
      const r = Math.min(16, cx, cy);
      return [
        ["M", r, 0],
        ["L", w - r, 0],
        ["Q", w, 0, w, r],
        ["L", w, h - r],
        ["Q", w, h, w - r, h],
        ["L", r, h],
        ["Q", 0, h, 0, h - r],
        ["L", 0, r],
        ["Q", 0, 0, r, 0],
        ["Z"],
      ];
    }
    default:
      return [["M", 0, 0], ["L", w, 0], ["L", w, h], ["L", 0, h], ["Z"]];
  }
}

const layouts = new WeakMap<BoardElement, TextLayout>();

function textWidth(e: BoardElement): number {
  if (e.kind === "connector") return LABEL_WIDTH;
  return e.kind === "text" ? e.w : e.w - 2 * PADDING;
}

/** An element's text laid out in its box. Cached: elements are immutable. */
export function textLayout(e: BoardElement, measure: Measure): TextLayout {
  let out = layouts.get(e);
  if (!out) {
    const bold = styleOf(e).bold ?? false;
    const fallback = DEFAULT_SIZE[e.kind as keyof typeof DEFAULT_SIZE] ?? 16;
    const size = e.font_size ?? fallback;
    const text = e.text ?? "";
    out =
      e.kind === "sticky"
        ? shrinkToFit(text, size, e.w - 2 * PADDING, e.h - 2 * PADDING, measure, bold)
        : layout(text, size, textWidth(e), measure, bold);
    layouts.set(e, out);
  }
  return out;
}

/** Forgets nothing but layouts: call when the font has loaded, with the elements drawn. */
export function forgetLayouts(elements: Iterable<BoardElement>): void {
  for (const e of elements) layouts.delete(e);
}

/** Draws one element. */
export function drawElement(p: Painter, e: BoardElement, c: DrawContext): void {
  const style = styleOf(e);
  const surface = SURFACE[c.theme];
  const dash = style.dash ? [8, 6] : undefined;
  if (e.kind === "connector") {
    drawConnector(p, e, c, dash);
    return;
  }
  const opacity = style.opacity ?? (style.highlight ? HIGHLIGHT : 1);
  p.within(e, opacity, () => {
    switch (e.kind) {
      case "stroke": {
        const ink = inkOf(e);
        const role = style.highlight ? "highlight" : "stroke";
        const paint = color(e.stroke_color ?? "ink", role, c.theme);
        const width = e.stroke_width ?? 2;
        if (c.zoom < COARSE_ZOOM) p.path(ink.coarse, { stroke: paint, width });
        else if (ink.filled) p.path(ink.path, { fill: paint });
        else p.path(ink.path, { stroke: paint, width });
        break;
      }
      case "task":
      case "note":
        drawCard(p, e, c.card?.(e) ?? null, c.theme, c.zoom, c.measure);
        break;
      case "image": {
        const picture = e.ref_id ? c.picture?.(e.ref_id, e.w * c.zoom) : null;
        if (picture) p.image(picture, e.w, e.h);
        else p.rect(0, 0, e.w, e.h, { fill: surface.blur });
        break;
      }
      case "sticky":
        p.rect(0, 0, e.w, e.h, { fill: color(e.fill_color ?? "yellow", "fill", c.theme) });
        drawText(p, e, c, PADDING, true, surface.text);
        break;
      case "text":
        drawText(p, e, c, 0, false, color(e.stroke_color, "stroke", c.theme) ?? surface.text);
        break;
      case "shape":
        p.path(outline(e), {
          fill: e.shape === "line" ? null : color(e.fill_color, "fill", c.theme),
          stroke: color(e.stroke_color ?? "ink", "stroke", c.theme),
          width: e.stroke_width ?? 2,
          dash,
        });
        drawText(p, e, c, PADDING, true, surface.text);
        break;
      case "frame": {
        p.rect(0, 0, e.w, e.h, {
          fill: color(e.fill_color, "fill", c.theme),
          stroke: color(e.stroke_color, "stroke", c.theme) ?? surface.frame,
          width: e.stroke_width ?? 2,
          dash,
        });
        const name = e.text?.trim();
        if (name && c.editing !== e.id) {
          const size = e.font_size ?? DEFAULT_SIZE.frame;
          if (size * c.zoom >= MIN_TEXT_PX) {
            const title = layout(name.replace(/\s+/g, " "), size, e.w, c.measure, true);
            p.text(
              { ...title, lines: title.lines.slice(0, 1) },
              0,
              -26,
              e.w,
              "left",
              surface.frame,
            );
          }
        }
        break;
      }
      default:
        p.rect(0, 0, e.w, e.h, { stroke: surface.frame, width: 1, dash: [4, 4] });
    }
  });
}

/** Strokes are drawn with fewer points below this zoom. */
const COARSE_ZOOM = 0.3;
const AT_ORIGIN = { x: 0, y: 0, w: 0, h: 0, rotation: 0 };

function drawConnector(
  p: Painter,
  e: BoardElement,
  c: DrawContext,
  dash: number[] | undefined,
): void {
  const style = styleOf(e);
  const route = c.route(e);
  const ink = color(e.stroke_color ?? "ink", "stroke", c.theme);
  const width = e.stroke_width ?? 2;
  p.within(AT_ORIGIN, style.opacity ?? 1, () => {
    p.path(route.path, { stroke: ink, width, dash });
    const size = arrowSize(width);
    if (style.start === "arrow") p.path(arrowHead(route.line, true, size), { fill: ink });
    if (style.end !== "none") p.path(arrowHead(route.line, false, size), { fill: ink });
    if (!e.text || c.editing === e.id) return;
    const text = textLayout(e, c.measure);
    if (text.size * c.zoom < MIN_TEXT_PX) return;
    const at = { x: route.middle.x - LABEL_WIDTH / 2, y: route.middle.y - text.height / 2 };
    const widest = Math.max(...text.lines.map((line) => c.measure(line, text.font)));
    p.rect(route.middle.x - widest / 2 - 4, at.y, widest + 8, text.height, {
      fill: SURFACE[c.theme].page,
    });
    p.text(text, at.x, at.y, LABEL_WIDTH, "center", SURFACE[c.theme].text);
  });
}

const rough = new WeakMap<BoardElement, TextLayout>();

/** About the lines a text takes, from its length: for the bars drawn in place of it. */
function roughLayout(e: BoardElement, size: number, width: number): TextLayout {
  let out = rough.get(e);
  if (!out) {
    const room = Math.max(1, Math.floor(width / (size * 0.55)));
    const lineHeight = size * LINE_HEIGHT;
    const most = e.kind === "sticky" ? Math.max(1, Math.floor(e.h / lineHeight)) : 100;
    const lines: string[] = [];
    for (const paragraph of (e.text ?? "").split("\n")) {
      for (let at = 0; at === 0 || at < paragraph.length; at += room) {
        if (lines.length < most) lines.push(paragraph.slice(at, at + room));
      }
    }
    out = { size, font: "", lines, lineHeight, height: lines.length * lineHeight };
    rough.set(e, out);
  }
  return out;
}

function drawText(
  p: Painter,
  e: BoardElement,
  c: DrawContext,
  padding: number,
  middle: boolean,
  ink: string,
): void {
  if (!e.text || c.editing === e.id) return;
  const width = e.w - 2 * padding;
  // Too small to read whatever its layout: not even measured (a board opened zoomed out).
  const largest = e.font_size ?? DEFAULT_SIZE[e.kind as keyof typeof DEFAULT_SIZE] ?? 16;
  const tiny = largest * c.zoom < MIN_TEXT_PX;
  const text = tiny ? (layouts.get(e) ?? roughLayout(e, largest, width)) : textLayout(e, c.measure);
  const y = middle ? Math.max(padding, (e.h - text.height) / 2) : 0;
  const align = e.text_align ?? (middle ? "center" : "left");
  if (text.size * c.zoom >= MIN_TEXT_PX) {
    p.text(text, padding, y, width, align, ink);
    return;
  }
  // Too small to read: one bar per line costs a fraction of its glyphs.
  text.lines.forEach((line, i) => {
    if (!line) return;
    const w = Math.min(width, line.length * text.size * 0.5);
    const x = align === "left" ? 0 : align === "center" ? (width - w) / 2 : width - w;
    p.rect(padding + x, y + (i + 0.25) * text.lineHeight, w, text.lineHeight / 2, {
      fill: SURFACE[c.theme].blur,
    });
  });
}
