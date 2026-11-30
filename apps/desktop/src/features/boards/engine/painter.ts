import { baseline, type TextLayout } from "./text";

/** A path as data, so the canvas and an SVG draw the same one. */
export type PathOp =
  | readonly ["M" | "L", number, number]
  | readonly ["Q", number, number, number, number]
  | readonly ["C", number, number, number, number, number, number]
  | readonly ["Z"];
export type Path = readonly PathOp[];

/** An image and its natural size. */
export interface Picture {
  source: CanvasImageSource;
  width: number;
  height: number;
}

export interface Paint {
  fill?: string | null;
  stroke?: string | null;
  width?: number;
  dash?: readonly number[] | undefined;
}

/**
 * What elements are drawn with. The backends are the canvas (here) and, for exports, an SVG
 * builder (`svg.ts`): the same drawing code makes both, so an export matches the screen.
 */
export interface Painter {
  /** Draws inside `body` in the element's own box: turned around its centre. */
  within(
    box: { x: number; y: number; w: number; h: number; rotation: number },
    opacity: number,
    body: () => void,
  ): void;
  rect(x: number, y: number, w: number, h: number, paint: Paint): void;
  path(path: Path, paint: Paint): void;
  /** An image, whole, in the middle of a box. */
  image(picture: Picture, w: number, h: number): void;
  /** Lines of text from the top of a box `width` wide. */
  text(
    layout: TextLayout,
    x: number,
    y: number,
    width: number,
    align: "left" | "center" | "right",
    color: string,
  ): void;
}

type Context = CanvasRenderingContext2D;

const paths = new WeakMap<Path, Path2D>();

function path2d(path: Path): Path2D {
  const cached = paths.get(path);
  if (cached) return cached;
  const out = new Path2D();
  for (const op of path) {
    switch (op[0]) {
      case "M":
        out.moveTo(op[1], op[2]);
        break;
      case "L":
        out.lineTo(op[1], op[2]);
        break;
      case "Q":
        out.quadraticCurveTo(op[1], op[2], op[3], op[4]);
        break;
      case "C":
        out.bezierCurveTo(op[1], op[2], op[3], op[4], op[5], op[6]);
        break;
      case "Z":
        out.closePath();
    }
  }
  paths.set(path, out);
  return out;
}

/** Draws on a canvas whose device pixel (0, 0) is world × `scale` = (`left`, `top`). */
export class CanvasPainter implements Painter {
  constructor(
    private readonly g: Context,
    private readonly scale: number,
    private readonly left: number,
    private readonly top: number,
  ) {}

  within(
    box: { x: number; y: number; w: number; h: number; rotation: number },
    opacity: number,
    body: () => void,
  ): void {
    const { g, scale: k } = this;
    // Set, not multiplied: no save/restore pair per element.
    g.setTransform(k, 0, 0, k, box.x * k - this.left, box.y * k - this.top);
    if (box.rotation) {
      g.translate(box.w / 2, box.h / 2);
      g.rotate(box.rotation);
      g.translate(-box.w / 2, -box.h / 2);
    }
    g.globalAlpha = opacity;
    body();
    g.globalAlpha = 1;
  }

  rect(x: number, y: number, w: number, h: number, paint: Paint): void {
    const { g } = this;
    if (paint.fill) {
      g.fillStyle = paint.fill;
      g.fillRect(x, y, w, h);
    }
    if (paint.stroke && paint.width) {
      this.pen(paint);
      g.strokeRect(x, y, w, h);
    }
  }

  path(path: Path, paint: Paint): void {
    const { g } = this;
    if (paint.fill) {
      g.fillStyle = paint.fill;
      g.fill(path2d(path));
    }
    if (paint.stroke && paint.width) {
      this.pen(paint);
      g.stroke(path2d(path));
    }
  }

  image(picture: Picture, w: number, h: number): void {
    const k = Math.min(w / picture.width, h / picture.height);
    const width = picture.width * k;
    const height = picture.height * k;
    this.g.drawImage(picture.source, (w - width) / 2, (h - height) / 2, width, height);
  }

  private pen(paint: Paint): void {
    const { g } = this;
    g.strokeStyle = paint.stroke ?? "";
    g.lineWidth = paint.width ?? 1;
    g.lineJoin = "round";
    g.lineCap = "round";
    g.setLineDash(paint.dash ? [...paint.dash] : []);
  }

  text(
    layout: TextLayout,
    x: number,
    y: number,
    width: number,
    align: "left" | "center" | "right",
    color: string,
  ): void {
    const { g } = this;
    g.font = layout.font;
    g.fillStyle = color;
    g.textAlign = align;
    g.textBaseline = "alphabetic";
    const at = align === "left" ? x : align === "center" ? x + width / 2 : x + width;
    const base = y + baseline(layout);
    layout.lines.forEach((line, i) => {
      if (line) g.fillText(line, at, base + i * layout.lineHeight);
    });
  }
}
