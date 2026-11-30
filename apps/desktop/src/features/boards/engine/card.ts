// Task and note cards: live views of rows that are kept elsewhere, drawn from what the page
// says about them.

import type { BoardElement } from "../../../lib/types";
import type { Painter, Path } from "./painter";
import { type BoardTheme, SURFACE } from "./palette";
import { layout, type Measure, MIN_TEXT_PX, type TextLayout } from "./text";

/** What a card shows. A changed row gives another object: layouts are cached on it. */
export interface Card {
  title: string;
  /** Under the title: the first lines of a note. */
  text: string;
  /** Small, at the bottom: project and due date. */
  meta: string;
  /** Its due date is past. */
  late: boolean;
  /** In a circle at the bottom right: the assignee's initials. */
  badge: string;
  /** The strip on the left: a task's status; null for a note. */
  color: string | null;
  done: boolean;
  /** Its row was deleted, or is not on this device. */
  missing: boolean;
}

interface Layout {
  w: number;
  h: number;
  title: TextLayout;
  text: TextLayout | null;
  meta: TextLayout | null;
}

const PAD = 14;
const TITLE = 15;
const SMALL = 12;
const RADIUS = 10;
const STRIP = 6;
const BADGE = 11;

const layouts = new WeakMap<Card, Layout>();

/** The first lines of a layout that fit, the last one marked as cut. */
function cut(text: TextLayout, lines: number): TextLayout {
  const most = Math.max(1, lines);
  if (text.lines.length <= most) return text;
  const kept = text.lines.slice(0, most);
  const last = kept[most - 1] ?? "";
  kept[most - 1] = `${last.slice(0, Math.max(0, last.length - 1)).trimEnd()}…`;
  return { ...text, lines: kept, height: kept.length * text.lineHeight };
}

function layoutOf(card: Card, e: BoardElement, measure: Measure): Layout {
  const found = layouts.get(card);
  if (found && found.w === e.w && found.h === e.h) return found;
  const width = Math.max(1, e.w - 2 * PAD);
  const bottom = card.meta || card.badge ? SMALL * 1.3 + 8 : 0;
  const room = Math.max(0, e.h - 2 * PAD - bottom);
  const whole = layout(card.title, TITLE, width, measure, true);
  const title = cut(whole, Math.floor(room / whole.lineHeight));
  let text: TextLayout | null = null;
  if (card.text) {
    const all = layout(card.text, SMALL + 1, width, measure);
    const lines = Math.floor((room - title.height - 6) / all.lineHeight);
    if (lines > 0) text = cut(all, lines);
  }
  const metaWidth = card.badge ? width - 2 * BADGE - 8 : width;
  const meta = card.meta ? cut(layout(card.meta, SMALL, metaWidth, measure), 1) : null;
  const made = { w: e.w, h: e.h, title, text, meta };
  layouts.set(card, made);
  return made;
}

const shapes = new Map<string, { outline: Path; strip: Path }>();

/** A rounded box, and the strip along its left side. */
function shapeOf(w: number, h: number): { outline: Path; strip: Path } {
  const key = `${w},${h}`;
  let made = shapes.get(key);
  if (!made) {
    const r = Math.min(RADIUS, w / 2, h / 2);
    made = {
      outline: [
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
      ],
      strip: [
        ["M", STRIP, 1],
        ["Q", 0, 3, 0, r],
        ["L", 0, h - r],
        ["Q", 0, h - 3, STRIP, h - 1],
        ["Z"],
      ],
    };
    if (shapes.size > 500) shapes.clear();
    shapes.set(key, made);
  }
  return made;
}

function circle(x: number, y: number, r: number): Path {
  const k = r * 0.5523;
  return [
    ["M", x, y - r],
    ["C", x + k, y - r, x + r, y - k, x + r, y],
    ["C", x + r, y + k, x + k, y + r, x, y + r],
    ["C", x - k, y + r, x - r, y + k, x - r, y],
    ["C", x - r, y - k, x - k, y - r, x, y - r],
    ["Z"],
  ];
}

/** Draws a card in its own box. */
export function drawCard(
  p: Painter,
  e: BoardElement,
  card: Card | null,
  theme: BoardTheme,
  zoom: number,
  measure: Measure,
): void {
  const surface = SURFACE[theme];
  const { outline, strip } = shapeOf(e.w, e.h);
  const dash = card?.missing ? [5, 4] : undefined;
  p.path(outline, { fill: surface.card, stroke: surface.frame, width: 1, dash });
  if (!card) return;
  if (card.color) p.path(strip, { fill: card.color });
  if (TITLE * zoom < MIN_TEXT_PX) {
    const width = Math.min(e.w - 2 * PAD, card.title.length * TITLE * 0.5);
    p.rect(PAD, PAD, Math.max(0, width), TITLE, { fill: surface.blur });
    return;
  }
  const { title, text, meta } = layoutOf(card, e, measure);
  const width = e.w - 2 * PAD;
  const ink = card.done || card.missing ? surface.faint : surface.text;
  p.text(title, PAD, PAD, width, "left", ink);
  if (text) p.text(text, PAD, PAD + title.height + 6, width, "left", surface.faint);
  const base = e.h - PAD + 2;
  if (meta) {
    const late = card.late && !card.done ? "#dc2626" : surface.faint;
    p.text(meta, PAD, base - meta.lineHeight, width, "left", late);
  }
  if (card.badge) {
    const x = e.w - PAD - BADGE;
    const y = base - BADGE;
    p.path(circle(x, y, BADGE), { fill: surface.blur });
    const badge = layout(card.badge, 10, 2 * BADGE, measure, true);
    p.text(badge, x - BADGE, y - badge.lineHeight / 2, 2 * BADGE, "center", surface.text);
  }
}
