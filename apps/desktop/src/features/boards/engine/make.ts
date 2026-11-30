import { rankBetween } from "../../../lib/rank";
import type { BoardElement, ElementKind } from "../../../lib/types";
import { uuidv7 } from "../../../lib/uuid";
import type { Point, Rect } from "./geometry";
import type { Scene } from "./scene";

/** What a click creates, in world units. */
export const DEFAULT_BOX: Record<
  "sticky" | "text" | "shape" | "frame" | "task" | "note",
  { w: number; h: number }
> = {
  sticky: { w: 200, h: 200 },
  text: { w: 240, h: 26 },
  shape: { w: 160, h: 100 },
  frame: { w: 800, h: 600 },
  task: { w: 260, h: 96 },
  note: { w: 260, h: 150 },
};

/** The rank above everything on the board. */
export function topRank(scene: Scene): string {
  return rankBetween(scene.rankRange().last, null);
}

/** The rank below everything: frames go there, so they never cover what they hold. */
export function bottomRank(scene: Scene): string {
  return rankBetween(null, scene.rankRange().first);
}

/** A line's box and turn: flat, from one end to the other. */
export function lineBetween(from: Point, to: Point): Rect & { rotation: number } {
  const w = Math.hypot(to.x - from.x, to.y - from.y);
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const rotation = Math.atan2(to.y - from.y, to.x - from.x);
  return { x: mid.x - w / 2, y: mid.y, w, h: 0, rotation };
}

export function makeElement(
  boardId: string,
  kind: ElementKind,
  box: Rect,
  rank: string,
  over: Partial<BoardElement> = {},
): BoardElement {
  const now = Date.now();
  return {
    id: uuidv7(now),
    board_id: boardId,
    kind,
    rank,
    frame_id: null,
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    rotation: 0,
    shape: null,
    stroke_color: null,
    fill_color: null,
    stroke_width: null,
    font_size: null,
    text_align: null,
    style: null,
    text: null,
    points: null,
    ref_id: null,
    from_id: null,
    from_anchor: null,
    to_id: null,
    to_anchor: null,
    locked: false,
    author_id: null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    ...over,
  };
}
