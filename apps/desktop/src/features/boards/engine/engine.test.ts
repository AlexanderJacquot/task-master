import { describe, expect, it } from "vitest";
import type { BoardElement } from "../../../lib/types";
import {
  fitCamera,
  MAX_ZOOM,
  MIN_ZOOM,
  snap,
  toScreen,
  toWorld,
  visibleRect,
  zoomAt,
} from "./camera";
import type { Card } from "./card";
import { routeOf } from "./connector";
import { drawElement, textLayout } from "./draw";
import { anchorPoint, bounds, hits, toLocal, union } from "./geometry";
import type { Paint, Painter } from "./painter";
import { COLORS, color } from "./palette";
import { Scene } from "./scene";
import { SpatialIndex } from "./spatial";
import { layout, shrinkToFit, wrap } from "./text";
import { BoardView, type ViewState } from "./view";

let next = 0;
function element(over: Partial<BoardElement> = {}): BoardElement {
  return {
    id: `e${next++}`,
    board_id: "b",
    kind: "sticky",
    rank: "a0",
    frame_id: null,
    x: 0,
    y: 0,
    w: 100,
    h: 50,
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
    created_at: 1,
    updated_at: 1,
    deleted_at: null,
    ...over,
  };
}

/** Ten px per character at size 10, in proportion at others. */
const measure = (text: string, font: string) =>
  text.length * Number.parseFloat(font.match(/([\d.]+)px/)?.[1] ?? "10");

describe("camera", () => {
  it("keeps the point under the cursor while zooming, within limits", () => {
    const camera = { x: -320, y: 140, zoom: 0.8 };
    const cursor = { x: 230, y: 410 };
    const before = toWorld(cursor, camera);
    for (const zoom of [0, 0.5, 1.5, 10]) {
      const after = zoomAt(camera, cursor, zoom);
      expect(toScreen(before, after).x).toBeCloseTo(cursor.x);
      expect(toScreen(before, after).y).toBeCloseTo(cursor.y);
      expect(after.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
      expect(after.zoom).toBeLessThanOrEqual(MAX_ZOOM);
    }
  });

  it("fits content in the view and never zooms in past 100 %", () => {
    const size = { w: 1000, h: 800 };
    const content = { x: -4000, y: 500, w: 5000, h: 2000 };
    const view = visibleRect(fitCamera(content, size), size);
    expect(union([view, content])).toEqual(view);
    expect(fitCamera({ x: 0, y: 0, w: 10, h: 10 }, size).zoom).toBe(1);
    expect(fitCamera(null, size).zoom).toBe(1);
  });

  it("snaps the origin to a device pixel", () => {
    const c = snap({ x: 10.123, y: -7.77, zoom: 0.5 }, 2);
    expect(Number.isInteger(c.x * c.zoom * 2)).toBe(true);
    expect(Math.abs(c.x - 10.123)).toBeLessThanOrEqual(0.5);
  });
});

describe("geometry", () => {
  it("bounds a rotated element", () => {
    const b = bounds(element({ rotation: Math.PI / 2 }));
    expect(b.x).toBeCloseTo(25);
    expect(b.y).toBeCloseTo(-25);
    expect(b.w).toBeCloseTo(50);
    expect(b.h).toBeCloseTo(100);
  });

  it("finds a point in a rotated element's own box", () => {
    const e = element({ rotation: Math.PI / 2 });
    // Its top left corner is now at the top right.
    const p = toLocal(e, { x: 75, y: -25 });
    expect(p.x).toBeCloseTo(0);
    expect(p.y).toBeCloseTo(0);
  });

  it("places anchors as the core does", () => {
    // Same case as the core's `deleting_an_element_frees_the_connectors_on_it`.
    const e = element({ w: 200, h: 100, rotation: Math.PI / 2 });
    const p = anchorPoint(e, "right");
    expect(p.x).toBeCloseTo(100);
    expect(p.y).toBeCloseTo(150);
  });

  it("hits shapes by their outline and frames by their border", () => {
    const shape = (s: BoardElement["shape"]) => element({ kind: "shape", shape: s, h: 100 });
    const corner = { x: 4, y: 4 };
    const middle = { x: 50, y: 50 };
    expect(hits(shape("rect"), corner, 0)).toBe(true);
    for (const s of ["ellipse", "diamond", "triangle"] as const) {
      expect(hits(shape(s), corner, 0)).toBe(false);
      expect(hits(shape(s), middle, 0)).toBe(true);
    }
    expect(hits(shape("line"), { x: 90, y: 91 }, 2)).toBe(true);
    expect(hits(shape("line"), { x: 90, y: 20 }, 2)).toBe(false);
    const frame = element({ kind: "frame", h: 100 });
    expect(hits(frame, middle, 4)).toBe(false);
    expect(hits(frame, { x: 1, y: 50 }, 4)).toBe(true);
  });
});

describe("spatial index", () => {
  it("finds what a plain scan finds, through moves and removals", () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return (seed / 2147483648) * n;
    };
    const index = new SpatialIndex();
    const rects = new Map<string, { x: number; y: number; w: number; h: number }>();
    for (let i = 0; i < 2000; i++) {
      const id = `i${Math.floor(random(400))}`;
      if (random(5) < 1) {
        index.delete(id);
        rects.delete(id);
        continue;
      }
      const large = random(50) < 1;
      const rect = {
        x: random(20000) - 10000,
        y: random(20000) - 10000,
        w: random(large ? 30000 : 900),
        h: random(large ? 30000 : 900),
      };
      index.set(id, rect);
      rects.set(id, rect);
    }
    for (let i = 0; i < 50; i++) {
      const size = i % 5 ? 2000 : 60000;
      const area = { x: random(20000) - 10000, y: random(20000) - 10000, w: size, h: size };
      const expected = [...rects]
        .filter(
          ([, r]) =>
            r.x < area.x + area.w &&
            area.x < r.x + r.w &&
            r.y < area.y + area.h &&
            area.y < r.y + r.h,
        )
        .map(([id]) => id);
      expect([...index.query(area)].sort()).toEqual(expected.sort());
    }
  });
});

describe("scene", () => {
  it("keeps z-order by rank, then id, and hits the topmost", () => {
    const low = element({ rank: "a0" });
    const high = element({ rank: "a2" });
    const middle = element({ rank: "a1" });
    const scene = new Scene();
    scene.load([high, low, middle]);
    const ids = (list: BoardElement[]) => list.map((e) => e.id);
    expect(ids(scene.inArea({ x: 0, y: 0, w: 10, h: 10 }))).toEqual([low.id, middle.id, high.id]);
    expect(scene.hit({ x: 5, y: 5 }, 0)?.id).toBe(high.id);
    scene.apply([{ ...low, rank: "a3" }]);
    expect(scene.hit({ x: 5, y: 5 }, 0)?.id).toBe(low.id);
  });

  it("follows moves, deletes and what is written back", () => {
    const e = element();
    const scene = new Scene();
    scene.load([e]);
    const before = scene.version;
    scene.apply([{ ...e, x: 5000 }]);
    expect(scene.version).toBeGreaterThan(before);
    expect(scene.hit({ x: 5, y: 5 }, 0)).toBeNull();
    expect(scene.hit({ x: 5005, y: 5 }, 0)?.id).toBe(e.id);
    scene.apply([{ ...e, deleted_at: 9 }]);
    expect(scene.size).toBe(0);
    expect(scene.extent()).toBeNull();
  });

  it("selects only what is wholly inside a marquee", () => {
    const scene = new Scene();
    const inside = element();
    scene.load([inside, element({ x: 90 })]);
    const marquee = { x: -5, y: -5, w: 120, h: 80 };
    expect(scene.inside(marquee).map((e) => e.id)).toEqual([inside.id]);
  });
});

describe("text", () => {
  it("wraps at spaces, keeps line breaks and cuts long words", () => {
    expect(wrap("one two three", "10px x", 80, measure)).toEqual(["one two", "three"]);
    expect(wrap("a\n\nb", "10px x", 80, measure)).toEqual(["a", "", "b"]);
    expect(wrap("abcdefghij", "10px x", 40, measure)).toEqual(["abcd", "efgh", "ij"]);
    expect(wrap("", "10px x", 40, measure)).toEqual([""]);
  });

  it("never cuts inside a surrogate pair, nor loops on a tiny width", () => {
    const lines = wrap("👍👍👍", "10px x", 10, measure);
    expect(lines.join("")).toBe("👍👍👍");
    expect(lines.every((l) => l.length % 2 === 0)).toBe(true);
  });

  it("shrinks a sticky's text until it fits", () => {
    const text = "a few words that need room";
    const fits = shrinkToFit(text, 24, 176, 60, measure);
    expect(fits.size).toBeLessThan(24);
    expect(fits.height).toBeLessThanOrEqual(60);
    expect(shrinkToFit("hi", 24, 176, 60, measure).size).toBe(24);
    expect(layout("hi", 24, 176, measure).lines).toEqual(["hi"]);
  });
});

const CARD: Card = {
  title: "Ship it",
  text: "",
  meta: "Garden · Todo",
  late: false,
  badge: "AB",
  color: "#00ff00",
  done: false,
  missing: false,
};

describe("board view", () => {
  /** A canvas that counts the page fills, and the small rects of the dots or lines. */
  function canvas() {
    const pages: string[] = [];
    const marks: number[] = [];
    const g = {
      canvas: { width: 0, height: 0 },
      setTransform() {},
      fillRect: () => pages.push("page"),
      beginPath: () => marks.push(0),
      rect: () => marks.push((marks.pop() ?? 0) + 1),
      fill() {},
      save() {},
      restore() {},
      clip() {},
      clearRect() {},
    };
    return { g: g as unknown as CanvasRenderingContext2D, pages, marks };
  }

  it("draws a new background at once, with nothing else changed", () => {
    const background = canvas();
    const view = new BoardView(background.g, canvas().g, new Scene());
    view.resize({ w: 100, h: 100 }, 1);
    const state: ViewState = {
      camera: { x: 0, y: 0, zoom: 1 },
      background: "dots",
      theme: "light",
      measure,
    };
    view.render(state);
    view.render({ ...state, background: "grid" });
    view.render({ ...state, background: "none" });
    view.render({ ...state, background: "dots" });
    view.render({ ...state, background: "dots" });
    // Once for each change, and not again for the same one; "none" has no marks.
    expect(background.pages).toHaveLength(4);
    const [dots, lines, again] = background.marks;
    expect(background.marks).toHaveLength(3);
    expect(lines).toBeLessThan(dots as number);
    expect(again).toBe(dots);
  });
});

describe("drawing", () => {
  function record(e: BoardElement, zoom: number, editing: string | null = null) {
    const calls: string[] = [];
    const painter: Painter = {
      within: (_box, opacity, body) => {
        calls.push(`within ${opacity}`);
        body();
      },
      rect: (_x, _y, _w, _h, paint: Paint) => calls.push(`rect ${paint.fill ?? paint.stroke}`),
      path: (path) => calls.push(`path ${path.length}`),
      image: (picture, w, h) => calls.push(`image ${picture.width} ${w}x${h}`),
      text: (text) => calls.push(`text ${text.lines.join("/")}`),
    };
    const find = () => undefined;
    const route = (c: BoardElement) => routeOf(c, find);
    const picture = (id: string) =>
      id === "here" ? { source: {} as CanvasImageSource, width: 64, height: 64 } : null;
    const card = (): Card => ({ ...CARD, done: e.locked });
    drawElement(painter, e, { theme: "light", zoom, measure, editing, route, picture, card });
    return calls;
  }

  it("draws a sticky with its text, as bars when too small, without it while edited", () => {
    const e = element({ text: "hi", style: '{"opacity":0.5}' });
    expect(record(e, 1)).toEqual(["within 0.5", "rect #fde68a", "text hi"]);
    expect(record(e, 0.1)[2]).toMatch(/^rect rgba/);
    expect(record(e, 1, e.id)).toEqual(["within 0.5", "rect #fde68a"]);
  });

  it("draws an image once it is there, and something in its place before", () => {
    const at = { kind: "image" as const, w: 40, h: 20 };
    expect(record(element({ ...at, ref_id: "here" }), 1)).toContain("image 64 40x20");
    expect(record(element({ ...at, ref_id: "later" }), 1)[1]).toMatch(/^rect/);
  });

  it("draws a card with its title, what is under it and who has it, as bars when small", () => {
    const e = element({ kind: "task", ref_id: "t1", w: 260, h: 96 });
    const calls = record(e, 1);
    for (const text of ["text Ship it", "text Garden · Todo", "text AB"]) {
      expect(calls).toContain(text);
    }
    expect(record(e, 0.1).some((c) => c.startsWith("text"))).toBe(false);
    // Too long for its box: cut, never over the edge.
    const long = element({ kind: "task", ref_id: "t1", w: 60, h: 60 });
    expect(record(long, 1).find((c) => c.startsWith("text S"))).toContain("…");
  });

  it("draws a connector with its head and its label, where they are on the board", () => {
    const e = element({ kind: "connector", text: "yes" });
    expect(record(e, 1)).toEqual(["within 1", "path 2", "path 4", "rect #fafafa", "text yes"]);
    expect(record({ ...e, style: '{"end":"none","start":"none"}' }, 0.1)).toEqual([
      "within 1",
      "path 2",
    ]);
  });

  it("lets what is under a highlighter show", () => {
    const e = element({ kind: "stroke", points: "AQAAgECAQA==", style: '{"highlight":true}' });
    expect(record(e, 1)[0]).toBe("within 0.4");
  });

  it("survives a style that is not JSON", () => {
    expect(record(element({ style: "{" }), 1)[0]).toBe("within 1");
  });

  it("draws shapes by their outline and a frame with its name", () => {
    expect(record(element({ kind: "shape", shape: "diamond" }), 1)).toContain("path 5");
    expect(record(element({ kind: "frame", text: "Ideas\nhere" }), 1)).toContain("text Ideas");
  });

  it("lays text out once per element", () => {
    const e = element({ text: "once" });
    expect(textLayout(e, measure)).toBe(textLayout(e, measure));
    expect(textLayout({ ...e, text: "twice" }, measure).lines).not.toEqual(["once"]);
  });

  it("has every colour in every theme, and takes hex", () => {
    for (const theme of ["light", "dark", "parchment"] as const) {
      for (const key of COLORS) expect(color(key, "fill", theme)).toMatch(/^#/);
    }
    expect(color("#abcdef", "fill", "dark")).toBe("#abcdef");
    expect(color(null, "fill", "light")).toBeNull();
    expect(color("later", "stroke", "light")).toBe(color("ink", "stroke", "light"));
  });
});
