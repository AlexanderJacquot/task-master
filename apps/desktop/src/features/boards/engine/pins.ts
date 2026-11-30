// Where comment threads are on the board, and their pins.

import type { BoardComment, BoardElement } from "../../../lib/types";
import { type Camera, toScreen } from "./camera";
import { centerOf, type Point, rotate, toLocal } from "./geometry";

/** A place on an element, as `create_board_comment` takes it. */
export interface PinPlace {
  element_id: string | null;
  x: number | null;
  y: number | null;
}

/** A pin to draw. */
export interface Pin {
  id: string;
  /** In world units: the tip. */
  at: Point;
}

export interface PinFace {
  label: string;
  color: string;
  resolved: boolean;
  open: boolean;
}

/** Screen px. */
export const PIN = 26;

/** The place of a point on an element (or on the board itself). */
export function placeAt(at: Point, e: BoardElement | null): PinPlace {
  if (!e) return { element_id: null, x: at.x, y: at.y };
  // A connector's threads are half way along it, wherever it goes.
  if (e.kind === "connector") return { element_id: e.id, x: null, y: null };
  const p = toLocal(e, at);
  const part = (v: number, side: number) =>
    side > 0 ? Math.round(Math.min(1, Math.max(0, v / side)) * 1000) / 1000 : 0;
  return { element_id: e.id, x: part(p.x, e.w), y: part(p.y, e.h) };
}

/** Where a thread is (as `boards/connector.rs` in the core), or null when its element is gone. */
export function pointOf(
  { element_id, x, y }: Pick<BoardComment, "element_id" | "x" | "y">,
  find: (id: string) => BoardElement | undefined,
  middle: (connector: BoardElement) => Point,
): Point | null {
  if (!element_id) return x === null || y === null ? null : { x, y };
  const e = find(element_id);
  if (!e) return null;
  if (e.kind === "connector") return middle(e);
  const at = { x: e.x + (x ?? 1) * e.w, y: e.y + (y ?? 0) * e.h };
  return rotate(at, centerOf(e), e.rotation);
}

/** The middle of a pin on the screen: up and to the right of its tip. */
function middleOf(pin: Pin, camera: Camera): Point {
  const tip = toScreen(pin.at, camera);
  return { x: tip.x + PIN / 2, y: tip.y - PIN / 2 };
}

/** The topmost pin at a screen point. */
export function pinUnder(p: Point, pins: readonly Pin[], camera: Camera): Pin | null {
  for (let i = pins.length - 1; i >= 0; i--) {
    const pin = pins[i] as Pin;
    const c = middleOf(pin, camera);
    if (Math.hypot(p.x - c.x, p.y - c.y) <= PIN / 2 + 1) return pin;
  }
  return null;
}

export function drawPins(
  g: CanvasRenderingContext2D,
  pins: readonly Pin[],
  face: (id: string) => PinFace,
  camera: Camera,
  size: { w: number; h: number },
  dpr: number,
): void {
  g.save();
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.setLineDash([]);
  g.font = '600 11px "Inter Variable", sans-serif';
  g.textAlign = "center";
  g.textBaseline = "middle";
  for (const pin of pins) {
    const c = middleOf(pin, camera);
    if (c.x < -PIN || c.y < -PIN || c.x > size.w + PIN || c.y > size.h + PIN) continue;
    const { label, color, resolved, open } = face(pin.id);
    const r = PIN / 2;
    g.globalAlpha = resolved && !open ? 0.6 : 1;
    g.beginPath();
    // A circle whose lower left is a corner, at the tip.
    g.arc(c.x, c.y, r, Math.PI, 2.5 * Math.PI);
    g.lineTo(c.x - r, c.y + r);
    g.closePath();
    g.fillStyle = color;
    g.fill();
    g.strokeStyle = "#ffffff";
    g.lineWidth = open ? 3 : 2;
    g.stroke();
    if (resolved) {
      // A tick, drawn: the font's is too thin to see.
      g.beginPath();
      g.moveTo(c.x - 5, c.y);
      g.lineTo(c.x - 1.5, c.y + 4);
      g.lineTo(c.x + 5, c.y - 4);
      g.lineWidth = 2;
      g.stroke();
    } else {
      g.fillStyle = "#ffffff";
      g.fillText(label, c.x, c.y + 0.5);
    }
  }
  g.restore();
}
