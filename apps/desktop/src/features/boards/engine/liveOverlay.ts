import { type Camera, toScreen } from "./camera";
import { routeOf } from "./connector";
import type { BoardController } from "./controller";
import { HIGHLIGHT } from "./draw";
import { corners, type Point, type Rect } from "./geometry";
import { drawnInk } from "./ink";
import type { Others, Peer } from "./live";
import { drawTrail, linePath, outlinePath } from "./overlay";
import { color } from "./palette";
import { compareZ } from "./scene";
import { drawMoving, type ViewState, worldPainter } from "./view";

type Context = CanvasRenderingContext2D;

/** How someone is shown: their name and colour. */
export interface Face {
  name: string;
  color: string;
}

const FONT = '500 12px "Inter Variable", sans-serif';
const LABEL_HEIGHT = 18;

/** Draws what the others on the board are doing, over the interaction layer. */
export function drawOthers(
  g: Context,
  others: Others,
  board: BoardController,
  state: ViewState,
  dpr: number,
  face: (peer: Peer) => Face,
  now: number,
): void {
  // What others send is checked when read; should something still fail, it costs this
  // frame of the overlay, not the board.
  g.save();
  try {
    drawAll(g, others, board, state, dpr, face, now);
  } catch (err) {
    console.warn("live overlay", err);
  } finally {
    g.restore();
  }
}

function drawAll(
  g: Context,
  others: Others,
  board: BoardController,
  state: ViewState,
  dpr: number,
  face: (peer: Peer) => Face,
  now: number,
): void {
  const { camera, scene } = board;
  const find = (id: string) => board.preview.get(id) ?? others.moved.get(id) ?? scene.get(id);
  // Among themselves in the board's order; added ones are over the rest until they arrive.
  const moving = [...others.moved.values(), ...others.followers]
    .filter((e) => !board.hidden.has(e.id))
    .sort(compareZ);
  if (moving.length) drawMoving(g, moving, state, dpr, (e) => routeOf(e, find));
  for (const s of others.strokes.values()) {
    const { path, filled } = drawnInk(s.points, s.width);
    const paint = color(s.color, s.highlight ? "highlight" : "stroke", state.theme);
    const box = { x: 0, y: 0, w: 0, h: 0, rotation: 0 };
    const painter = worldPainter(g, camera, dpr);
    painter.within(box, s.highlight ? HIGHLIGHT : 1, () =>
      painter.path(path, filled ? { fill: paint } : { stroke: paint, width: s.width }),
    );
  }
  g.save();
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.setLineDash([]);
  g.lineJoin = "round";
  for (const peer of others.peers.values()) {
    const { name, color: shade } = face(peer);
    g.strokeStyle = shade;
    g.lineWidth = 1.5;
    for (const id of peer.selected) {
      const e = id === peer.editing ? undefined : find(id);
      if (!e) continue;
      if (e.kind === "connector") linePath(g, routeOf(e, find).line, camera);
      else outlinePath(g, corners(e), camera);
    }
    if (peer.selectedBox) outlineBox(g, peer.selectedBox, camera);
    if (peer.dragged) {
      g.setLineDash([6, 4]);
      outlineBox(g, peer.dragged, camera);
      g.setLineDash([]);
    }
    const edited = peer.editing ? find(peer.editing) : undefined;
    if (edited) {
      g.lineWidth = 2.5;
      const box = edited.kind === "connector" ? routeOf(edited, find).line : corners(edited);
      if (edited.kind === "connector") linePath(g, box, camera);
      else outlinePath(g, box, camera);
      const at = toScreen({ x: least(box, "x"), y: least(box, "y") }, camera);
      label(g, `${name} is editing`, { x: at.x, y: at.y - LABEL_HEIGHT - 4 }, shade);
    }
    drawTrail(g, peer.laser, camera, shade, now);
  }
  // Above everything: where they are.
  for (const peer of others.peers.values()) {
    if (!peer.cursor) continue;
    const at = toScreen(peer.cursor, camera);
    const { w, h } = board.size;
    if (at.x < -20 || at.y < -20 || at.x > w + 20 || at.y > h + 20) continue;
    const { name, color: shade } = face(peer);
    pointer(g, at, shade);
    label(g, name, { x: at.x + 12, y: at.y + 16 }, shade);
  }
  g.restore();
}

const least = (points: readonly Point[], axis: "x" | "y") =>
  Math.min(...points.map((p) => p[axis]));

function outlineBox(g: Context, box: Rect, camera: Camera): void {
  outlinePath(g, corners({ ...box, rotation: 0 }), camera);
}

function pointer(g: Context, at: Point, shade: string): void {
  g.beginPath();
  g.moveTo(at.x, at.y);
  g.lineTo(at.x + 4.5, at.y + 15);
  g.lineTo(at.x + 7.5, at.y + 8.5);
  g.lineTo(at.x + 14, at.y + 6);
  g.closePath();
  g.fillStyle = shade;
  g.fill();
  g.strokeStyle = "#ffffff";
  g.lineWidth = 1.5;
  g.stroke();
}

function label(g: Context, text: string, at: Point, shade: string): void {
  g.font = FONT;
  g.textAlign = "left";
  g.textBaseline = "middle";
  const short = text.length > 40 ? `${text.slice(0, 39)}…` : text;
  const width = g.measureText(short).width + 12;
  g.fillStyle = shade;
  g.beginPath();
  g.roundRect(at.x, at.y, width, LABEL_HEIGHT, 5);
  g.fill();
  g.fillStyle = "#ffffff";
  g.fillText(short, at.x + 6, at.y + LABEL_HEIGHT / 2 + 0.5);
}
