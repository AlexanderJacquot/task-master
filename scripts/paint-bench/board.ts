// The board engine's benchmark page (docs/rendering-performance.md, "Boards"): 5,000
// elements (2,000 strokes, 2,000 stickies, 1,000 others), drawn every frame for 5 s. Bundled and
// run by board.sh. Query: mode, z (zoom), dpr, theme, bg.

import { BoardController } from "../../apps/desktop/src/features/boards/engine/controller";
import {
  drawnInk,
  type InkPoint,
  storeStroke,
} from "../../apps/desktop/src/features/boards/engine/ink";
import { Others } from "../../apps/desktop/src/features/boards/engine/live";
import { drawOthers } from "../../apps/desktop/src/features/boards/engine/liveOverlay";
import { drawOverlay } from "../../apps/desktop/src/features/boards/engine/overlay";
import { Scene } from "../../apps/desktop/src/features/boards/engine/scene";
import {
  BoardView,
  drawMoving,
  type ViewState,
  worldPainter,
} from "../../apps/desktop/src/features/boards/engine/view";
import type { BoardElement, ElementShape } from "../../apps/desktop/src/lib/types";

const query = new URLSearchParams(location.search);
const mode = query.get("mode") ?? "pan";
const zoom = Number(query.get("z") ?? 1);
const dpr = Number(query.get("dpr") ?? devicePixelRatio);
const theme = (query.get("theme") ?? "light") as ViewState["theme"];
const background = (query.get("bg") ?? "dots") as ViewState["background"];

const SHAPES: ElementShape[] = ["rect", "round", "ellipse", "diamond", "triangle"];
const FILLS = ["yellow", "green", "blue", "pink", "purple"];

function make(i: number): BoardElement {
  const base: BoardElement = {
    id: String(i).padStart(5, "0"),
    board_id: "b",
    kind: "text",
    rank: "a0",
    frame_id: null,
    x: (i % 100) * 250,
    y: Math.floor(i / 100) * 130,
    w: 200,
    h: 110,
    rotation: 0,
    shape: null,
    stroke_color: null,
    fill_color: null,
    stroke_width: null,
    font_size: null,
    text_align: null,
    style: null,
    text: `Some free text ${i} that wraps over lines`,
    points: null,
    ref_id: null,
    from_id: null,
    from_anchor: null,
    to_id: null,
    to_anchor: null,
    locked: false,
    author_id: null,
    created_at: 1,
    updated_at: 1,
    deleted_at: null,
  };
  const k = i % 5;
  if (k === 0 || k === 2) {
    const drawn: InkPoint[] = Array.from({ length: 160 }, (_, j) => ({
      x: base.x + 20 + j,
      y: base.y + 55 + 45 * Math.sin(j / (6 + (i % 7))) * Math.cos(j / 31),
      // Half of them from a pen.
      ...(i % 2 && { pressure: 0.3 + 0.5 * Math.abs(Math.sin(j / 40)) }),
    }));
    const [stroke] = storeStroke(drawn, 0.5, 4);
    return {
      ...base,
      ...stroke?.box,
      kind: "stroke",
      points: stroke?.points ?? null,
      stroke_color: k ? "blue" : "ink",
      stroke_width: 4,
      text: null,
    };
  }
  if (k === 1 || k === 3) {
    return {
      ...base,
      kind: "sticky",
      fill_color: FILLS[k] ?? null,
      text: `An idea on sticky number ${i}, a line or two long`,
      rotation: i % 11 ? 0 : 0.1,
    };
  }
  if (i % 20 === 9 && i > 100) {
    // Between two stickies.
    const [from_id, to_id] = [i - 1, i - 103].map((n) => String(n).padStart(5, "0"));
    return {
      ...base,
      kind: "connector",
      from_id: from_id ?? null,
      from_anchor: "center",
      to_id: to_id ?? null,
      to_anchor: "left",
      style: '{"path":"curve"}',
      text: null,
    };
  }
  if (i % 10 === 4) {
    return {
      ...base,
      kind: "shape",
      shape: SHAPES[Math.floor(i / 5) % 5] ?? "rect",
      fill_color: i % 2 ? "white" : null,
      text: `Step ${i}`,
    };
  }
  if (i % 50 === 19) {
    return { ...base, kind: "frame", rank: "Zz", w: 1200, h: 500, text: `Frame ${i}` };
  }
  return base;
}

const elements = Array.from({ length: 5000 }, (_, i) => make(i));
const W = innerWidth;
const H = innerHeight;

function layer(): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.cssText = `position:absolute;left:0;top:0;width:${W}px;height:${H}px`;
  document.body.append(canvas);
  return canvas.getContext("2d") as CanvasRenderingContext2D;
}

document.body.style.cssText = "margin:0;overflow:hidden";
const measurer = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
const widths = new Map<string, number>();
/** As the page measures: remembered per font and text. */
function measure(text: string, font: string): number {
  const key = `${font}\n${text}`;
  let width = widths.get(key);
  if (width === undefined) {
    measurer.font = font;
    width = measurer.measureText(text).width;
    widths.set(key, width);
  }
  return width;
}

const layers = [layer(), layer(), layer()] as const;
const scene = new Scene();
const view = new BoardView(layers[0], layers[1], scene);
view.resize({ w: W, h: H }, dpr);

function state(camera: ViewState["camera"], hidden?: ReadonlySet<string>): ViewState {
  return { camera, background, theme, measure, ...(hidden && { hidden }) };
}

function cameraAt(t: number, z = zoom): ViewState["camera"] {
  return {
    x: 12500 - W / 2 / z + (600 / z) * Math.sin(t * 0.9),
    y: 3250 - H / 2 / z + (300 / z) * Math.cos(t * 1.1),
    zoom: z,
  };
}

const hidden = new Set<string>();
const others = new Others(scene);
const nothing = { add: () => {}, update: () => {}, remove: () => {} };
const board = new BoardController(scene, "b", nothing, measure, () => {});
board.size = { w: W, h: H };
let heard = -1;
let moving: BoardElement[] = [];

/** Draws one frame, `t` seconds in; returns how many elements the scene layer drew. */
function frame(t: number): number {
  switch (mode) {
    case "redraw":
      view.invalidate();
      return view.render(state(cameraAt(t)));
    case "zoom": {
      const z = 0.1 * 10 ** (0.5 + 0.5 * Math.sin(t * 1.5));
      return view.render(state({ x: 12500 - W / 2 / z, y: 3250 - H / 2 / z, zoom: z }));
    }
    case "drag": {
      const camera = cameraAt(0);
      if (!moving.length) {
        const area = { x: camera.x, y: camera.y, w: W / zoom, h: H / zoom };
        moving = scene.inArea(area).slice(0, 50);
        for (const e of moving) hidden.add(e.id);
      }
      const drawn = view.render(state(camera, hidden));
      const g = layers[2];
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, g.canvas.width, g.canvas.height);
      const dx = 100 * Math.sin(t * 3);
      const dy = 80 * Math.cos(t * 2);
      const at = moving.map((e) => ({ ...e, x: e.x + dx, y: e.y + dy }));
      drawMoving(g, at, state(camera), dpr, (e) => scene.routeOf(e));
      return drawn;
    }
    case "ink": {
      // A stroke of 1,000 points, over a board that stays still.
      const drawn = view.render(state(cameraAt(0)));
      const g = layers[2];
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, g.canvas.width, g.canvas.height);
      const at = cameraAt(0);
      const points: InkPoint[] = Array.from({ length: 1000 }, (_, j) => ({
        x: at.x + (100 + j * 1.2) / zoom,
        y: at.y + (400 + 200 * Math.sin(j / 40 + t)) / zoom,
        pressure: 0.5 + 0.4 * Math.sin(j / 30),
      }));
      const painter = worldPainter(g, at, dpr);
      painter.within({ x: 0, y: 0, w: 0, h: 0, rotation: 0 }, 1, () =>
        painter.path(drawnInk(points, 4).path, { fill: "#1f2937" }),
      );
      return drawn;
    }
    case "live": {
      // Five others: each with a cursor and a selection; one drags 40, one draws, one points.
      const at = cameraAt(0);
      board.camera = at;
      if (!moving.length) {
        const area = { x: at.x, y: at.y, w: W / zoom, h: H / zoom };
        moving = scene.inArea(area).slice(0, 40);
        others.setRoster(
          Array.from({ length: 5 }, (_, i) => ({ peer: `p${i}`, user: `u${i}` })),
          null,
        );
      }
      const now = performance.now();
      // What arrives at 15 a second.
      const tick = Math.floor(t * 15);
      if (tick !== heard) {
        heard = tick;
        for (let i = 0; i < 5; i++) {
          const x = at.x + ((0.5 + 0.4 * Math.sin(t * 2 + i)) * W) / zoom;
          const y = at.y + ((0.5 + 0.4 * Math.cos(t * 3 + i)) * H) / zoom;
          const frames: unknown[] = [
            { t: "cursor", at: [x, y] },
            { t: "select", ids: moving.slice(i * 5, i * 5 + 5).map((e) => e.id), box: null },
          ];
          if (i === 0) {
            const dx = 100 * Math.sin(t * 3);
            const els = moving.map((e) => [e.id, e.x + dx, e.y, e.w, e.h, e.rotation]);
            frames.push({ t: "ghost", els, box: null });
          }
          if (i === 1) {
            const pts = Array.from({ length: 8 }, (_, j) => [x + j, y + j]);
            frames.push({
              t: "ink",
              id: 1,
              from: 0,
              pts,
              color: "red",
              width: 4,
              highlight: false,
            });
          }
          if (i === 2) frames.push({ t: "laser", pts: [[x, y]] });
          others.receive(`p${i}`, frames, now);
        }
      }
      others.step(now);
      const drawn = view.render(state(at, others.hidden));
      const g = layers[2];
      drawOverlay(g, board, state(at), dpr, "#2563eb");
      const face = (p: { id: string }) => ({ name: `Member ${p.id}`, color: "#7c3aed" });
      drawOthers(g, others, board, state(at), dpr, face, now);
      return drawn;
    }
    default:
      return view.render(state(cameraAt(t)));
  }
}

/** The first frame apart: opening a board is one of the budgets. */
function open(): number {
  const start = performance.now();
  scene.load(elements);
  frame(0);
  // Drawing is deferred: reading a pixel waits for it.
  layers[1].getImageData(0, 0, 1, 1);
  return Math.round(performance.now() - start);
}

const frames: number[] = [];
let began = 0;
let last = 0;
let script = 0;
let drawn = 0;
let first = 0;

function step(now: number): void {
  if (!began) {
    began = last = now;
    document.title = "start";
  }
  frames.push(now - last);
  last = now;
  const before = performance.now();
  drawn = frame((now - began) / 1000);
  script += performance.now() - before;
  if (now - began < 5000) {
    requestAnimationFrame(step);
    return;
  }
  frames.shift();
  frames.sort((a, b) => a - b);
  const sum = frames.reduce((a, b) => a + b, 0);
  document.title = JSON.stringify({
    run: `${mode} ${zoom}`,
    first_ms: first,
    avg_ms: Number((sum / frames.length).toFixed(1)),
    p95_ms: Math.round(frames[Math.floor(frames.length * 0.95)] ?? 0),
    max_ms: Math.round(frames[frames.length - 1] ?? 0),
    js_ms: Number((script / frames.length).toFixed(1)),
    drawn,
    size: `${W}x${H}@${dpr}`,
  });
}

setTimeout(() => {
  first = open();
  requestAnimationFrame(step);
}, 1200);
