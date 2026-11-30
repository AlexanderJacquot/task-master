import { describe, expect, it } from "vitest";
import type { BoardElement } from "../../../lib/types";
import type { Card } from "./card";
import { type DrawContext, drawElement } from "./draw";
import { type ExportScope, exportSvg, pngScale, shotOf } from "./export";
import { makeElement } from "./make";
import type { Painter, Picture } from "./painter";
import { Scene } from "./scene";
import { escapeXml, SvgPainter } from "./svg";

const measure = (text: string, font: string) =>
  text.length * Number.parseFloat(font.replace("600 ", "")) * 0.5;

const CARD: Card = {
  title: "Ship <it>",
  text: "",
  meta: "Garden · Todo",
  late: true,
  badge: "AB",
  color: "#00ff00",
  done: false,
  missing: false,
};
const PICTURE: Picture = { source: {} as CanvasImageSource, width: 64, height: 32 };

let count = 0;
function el(kind: BoardElement["kind"], over: Partial<BoardElement> = {}): BoardElement {
  count++;
  const box = { x: 0, y: 0, w: 100, h: 50 };
  const e = makeElement("b", kind, box, `a${String(count).padStart(2, "0")}`, {});
  return { ...e, id: `e${count}`, ...over };
}

/** One of everything. */
function fixture(): BoardElement[] {
  count = 0;
  const frame = el("frame", { x: -20, y: -20, w: 400, h: 300, text: "Ideas & plans" });
  const sticky = el("sticky", { text: "One\n\nthree", frame_id: frame.id, fill_color: "blue" });
  const round = el("shape", {
    x: 200,
    shape: "round",
    text: "Round",
    fill_color: "green",
    style: '{"dash":true,"opacity":0.5}',
  });
  return [
    frame,
    sticky,
    round,
    el("shape", { y: 80, shape: "ellipse", rotation: Math.PI / 6, stroke_color: "#ff8800" }),
    el("shape", { x: 120, y: 80, shape: "line" }),
    el("text", { x: 240, y: 80, text: "Bold", text_align: "right", style: '{"bold":true}' }),
    el("stroke", { y: 160, points: "AQAAgECAQA==", style: '{"highlight":true}' }),
    el("task", { x: 120, y: 160, w: 200, h: 96, ref_id: "t" }),
    el("image", { x: 400, y: 0, w: 100, h: 100, ref_id: "here", style: '{"opacity":0.4}' }),
    el("image", { x: 400, y: 120, w: 100, h: 60, ref_id: "gone" }),
    el("connector", { from_id: sticky.id, from_anchor: "center", to_id: round.id, text: "so" }),
  ];
}

const context = {
  measure,
  card: () => CARD,
  picture: (id: string) => (id === "here" ? PICTURE : null),
};
const href = () => "data:image/png;base64,AAAA";

function svgOf(elements: BoardElement[], scope: ExportScope = { kind: "board" }, page = true) {
  const scene = new Scene();
  scene.load(elements);
  const shot = shotOf(scene, scope, measure);
  return shot && exportSvg(shot, scene, context, { page, href });
}

describe("an exported board", () => {
  it("is drawn as the screen draws it", () => {
    expect(svgOf(fixture())).toMatchSnapshot();
  });

  it("has every call the screen makes, at any size", () => {
    const scene = new Scene();
    scene.load(fixture());
    const draw = (p: Painter, zoom: number) => {
      const c: DrawContext = { ...context, theme: "light", zoom, route: (e) => scene.routeOf(e) };
      for (const e of scene.all()) drawElement(p, e, c);
    };
    const onScreen = new SvgPainter(href);
    draw(onScreen, 1);
    const area = { x: 0, y: 0, w: 1, h: 1 };
    const screen = onScreen.document(area, null).split("\n").slice(1, -2);
    const exported = (svgOf(fixture(), { kind: "board" }, false) ?? "").split("\n").slice(1, -2);
    expect(exported).toEqual(screen);
  });

  it("is well formed, whatever its text", () => {
    expect(escapeXml('a<b>&"c"\u0000\u000b\ud800 😀')).toBe("a&lt;b&gt;&amp;&quot;c&quot;� 😀");
    const svg = svgOf([el("sticky", { text: "<script>alert(1)</script>", fill_color: '#"/><x' })]);
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("<x");
  });

  it("shows the whole board, its titles and borders, with room around", () => {
    const scene = new Scene();
    scene.load([el("frame", { x: 100, y: 100, w: 200, h: 100, text: "Name", stroke_width: 4 })]);
    expect(shotOf(scene, { kind: "board" }, measure)?.area).toEqual({
      x: 74,
      y: 46,
      w: 252,
      h: 180,
    });
    expect(shotOf(new Scene(), { kind: "board" }, measure)).toBeNull();
  });

  it("shows a frame as it is, with all that reaches into it", () => {
    const list = fixture();
    const [frame] = list;
    const scene = new Scene();
    const away = el("sticky", { x: 5000 });
    scene.load([...list, away]);
    const shot = shotOf(scene, { kind: "frame", id: frame?.id ?? "" }, measure);
    expect(shot?.area).toEqual({ x: -20, y: -20, w: 400, h: 300 });
    expect(shot?.elements).not.toContain(away);
    expect(shot?.elements.length).toBeGreaterThan(5);
    expect(shotOf(scene, { kind: "frame", id: "none" }, measure)).toBeNull();
  });

  it("shows only what is selected, with what sits in a selected frame", () => {
    const list = fixture();
    const scene = new Scene();
    scene.load(list);
    const ids = (selected: string[]) =>
      shotOf(scene, { kind: "selection", ids: new Set(selected) }, measure)?.elements.map(
        (e) => e.id,
      );
    expect(ids(["e3"])).toEqual(["e3"]);
    expect(ids(["e1"])).toEqual(["e1", "e2"]);
    expect(ids(["none"])).toBeUndefined();
  });

  it("is as large as asked, as far as a canvas goes", () => {
    expect(pngScale({ w: 1000, h: 500 }, 4)).toBe(4);
    expect(pngScale({ w: 10_000, h: 100 }, 4)).toBeCloseTo(1.6384);
    expect(pngScale({ w: 100_000, h: 100_000 }, 1)).toBeCloseTo(0.08);
  });
});
