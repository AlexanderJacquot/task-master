import { type Camera, toScreen } from "./camera";
import { anchorsOf } from "./connector";
import { type BoardController, ERASER, HANDLE_SIZE, isShape } from "./controller";
import { HIGHLIGHT } from "./draw";
import { corners, type Point } from "./geometry";
import { drawnInk } from "./ink";
import { FADE_MS, type Trail } from "./laser";
import { color } from "./palette";
import { drawMoving, type ViewState, worldPainter } from "./view";

type Context = CanvasRenderingContext2D;

/** Draws the interaction layer: what a gesture moves, the selection, handles and guides. */
export function drawOverlay(
  g: Context,
  board: BoardController,
  state: ViewState,
  dpr: number,
  accent: string,
): void {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, g.canvas.width, g.canvas.height);
  const moving = board.moving();
  if (moving.length) drawMoving(g, moving, state, dpr, (e) => board.route(e));
  const ink = board.drawing();
  if (ink) {
    const { path, filled } = drawnInk(ink.points, ink.width);
    const paint = color(ink.color, ink.highlight ? "highlight" : "stroke", state.theme);
    const painter = worldPainter(g, board.camera, dpr);
    const box = { x: 0, y: 0, w: 0, h: 0, rotation: 0 };
    painter.within(box, ink.highlight ? HIGHLIGHT : 1, () =>
      painter.path(path, filled ? { fill: paint } : { stroke: paint, width: ink.width }),
    );
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.setLineDash([]);
  g.lineJoin = "miter";
  g.strokeStyle = accent;
  g.lineWidth = 1.5;

  for (const e of board.selected()) {
    if (e.kind === "connector") linePath(g, board.route(e).line, board.camera);
    else outlinePath(g, corners(e), board.camera);
  }
  const frame = board.frame();
  if (frame && board.selection.size > 1) outlinePath(g, corners(frame), board.camera);
  for (const { handle, at } of board.handles()) {
    g.beginPath();
    if (handle === "rotate") g.arc(at.x, at.y, HANDLE_SIZE / 2, 0, 2 * Math.PI);
    else g.rect(at.x - HANDLE_SIZE / 2, at.y - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE);
    g.fillStyle = "#ffffff";
    g.fill();
    g.stroke();
  }
  for (const { at } of board.dots()) dot(g, at, DOT);

  const target = board.target;
  if (target) {
    outlinePath(g, corners(target), board.camera);
    for (const { at } of anchorsOf(target)) dot(g, toScreen(at, board.camera), DOT);
  }
  if (board.eraserAt) {
    g.beginPath();
    g.arc(board.eraserAt.x, board.eraserAt.y, ERASER, 0, 2 * Math.PI);
    g.stroke();
  }

  const line = board.drawnLine();
  if (line) {
    const [from, to] = line.map((p) => toScreen(p, board.camera)) as [Point, Point];
    g.beginPath();
    g.moveTo(from.x, from.y);
    g.lineTo(to.x, to.y);
    g.stroke();
  }
  const area = line ? null : board.area();
  if (area) {
    const at = toScreen(area, board.camera);
    const { zoom } = board.camera;
    g.beginPath();
    g.rect(at.x, at.y, area.w * zoom, area.h * zoom);
    g.globalAlpha = 0.1;
    g.fillStyle = accent;
    if (!isShape(board.tool)) g.fill();
    g.globalAlpha = 1;
    g.stroke();
  }

  drawTrail(g, board.laser, board.camera, LASER, performance.now());

  g.lineWidth = 1;
  for (const guide of board.guides) {
    const [a, b] =
      guide.axis === "x"
        ? [
            { x: guide.at, y: guide.from },
            { x: guide.at, y: guide.to },
          ]
        : [
            { x: guide.from, y: guide.at },
            { x: guide.to, y: guide.at },
          ];
    const from = toScreen(a as Point, board.camera);
    const to = toScreen(b as Point, board.camera);
    g.beginPath();
    g.moveTo(from.x, from.y);
    g.lineTo(to.x, to.y);
    g.stroke();
  }
}

const LASER = "#ef4444";
/** The radius of an anchor dot, in screen px. */
const DOT = 4;

/** A laser's line, fading from its end. */
export function drawTrail(
  g: Context,
  trail: Trail,
  camera: Camera,
  color: string,
  now: number,
): void {
  g.save();
  g.lineCap = "round";
  g.strokeStyle = color;
  g.setLineDash([]);
  let before: Point | null = null;
  for (const p of trail.points) {
    const at = toScreen(p, camera);
    const left = Math.max(0, 1 - (now - p.at) / FADE_MS);
    // A start alone is a dot.
    const from = p.start || !before ? { x: at.x - 0.01, y: at.y } : before;
    g.globalAlpha = left;
    g.lineWidth = 2 + 3 * left;
    g.beginPath();
    g.moveTo(from.x, from.y);
    g.lineTo(at.x, at.y);
    g.stroke();
    before = at;
  }
  g.restore();
}

function dot(g: Context, at: Point, radius: number): void {
  g.beginPath();
  g.arc(at.x, at.y, radius, 0, 2 * Math.PI);
  g.fillStyle = "#ffffff";
  g.fill();
  g.stroke();
}

export function linePath(g: Context, points: readonly Point[], camera: Camera): void {
  g.beginPath();
  points.forEach((p, i) => {
    const at = toScreen(p, camera);
    if (i) g.lineTo(at.x, at.y);
    else g.moveTo(at.x, at.y);
  });
  g.stroke();
}

export function outlinePath(g: Context, points: readonly Point[], camera: Camera): void {
  g.beginPath();
  points.forEach((p, i) => {
    const at = toScreen(p, camera);
    if (i) g.lineTo(at.x, at.y);
    else g.moveTo(at.x, at.y);
  });
  g.closePath();
  g.stroke();
}
