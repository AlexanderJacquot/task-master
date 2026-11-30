import type { Rect } from "./geometry";
import type { Paint, Painter, Path, Picture } from "./painter";
import { baseline, type TextLayout } from "./text";

/** A number as short as it can be at a thousandth of a px. */
function n(v: number): string {
  return String(Math.round(v * 1000) / 1000 + 0);
}

/** Text as it may stand in XML: without the characters XML has no way to write. */
export function escapeXml(text: string): string {
  return (
    text
      .replace(/\p{Surrogate}/gu, "\ufffd")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: those XML refuses
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
  );
}

/** A colour and how much it covers: not every SVG reader knows `rgba()`. */
function split(css: string): { color: string; alpha: number } {
  const parts = /^rgba\((\d+), ?(\d+), ?(\d+), ?([\d.]+)\)$/.exec(css);
  if (!parts) return { color: css, alpha: 1 };
  const hex = [1, 2, 3].map((i) => Number(parts[i]).toString(16).padStart(2, "0"));
  return { color: `#${hex.join("")}`, alpha: Number(parts[4]) };
}

function pathData(path: Path): string {
  return path.map(([op, ...at]) => op + at.map(n).join(" ")).join("");
}

/** Builds an SVG of what is drawn. */
export class SvgPainter implements Painter {
  private readonly out: string[] = [];
  private opacity = 1;

  /** `href`: the content of a picture, as a data URL. */
  constructor(private readonly href: (picture: Picture) => string | null) {}

  within(
    box: { x: number; y: number; w: number; h: number; rotation: number },
    opacity: number,
    body: () => void,
  ): void {
    const turned = box.rotation
      ? ` rotate(${n((box.rotation * 180) / Math.PI)} ${n(box.w / 2)} ${n(box.h / 2)})`
      : "";
    this.out.push(`<g transform="translate(${n(box.x)} ${n(box.y)})${turned}">`);
    // On what is drawn, as on the canvas: a group's would blend a fill with its border.
    this.opacity = opacity;
    body();
    this.opacity = 1;
    this.out.push("</g>");
  }

  rect(x: number, y: number, w: number, h: number, paint: Paint): void {
    const at = `x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}"`;
    this.out.push(`<rect ${at}${this.paint(paint)}/>`);
  }

  path(path: Path, paint: Paint): void {
    this.out.push(`<path d="${pathData(path)}"${this.paint(paint)}/>`);
  }

  image(picture: Picture, w: number, h: number): void {
    const href = this.href(picture);
    if (!href) return;
    const k = Math.min(w / picture.width, h / picture.height);
    const width = picture.width * k;
    const height = picture.height * k;
    const at = `x="${n((w - width) / 2)}" y="${n((h - height) / 2)}"`;
    const size = `width="${n(width)}" height="${n(height)}" preserveAspectRatio="none"`;
    const opacity = this.opacity < 1 ? ` opacity="${n(this.opacity)}"` : "";
    this.out.push(`<image ${at} ${size}${opacity} href="${escapeXml(href)}"/>`);
  }

  text(
    layout: TextLayout,
    x: number,
    y: number,
    width: number,
    align: "left" | "center" | "right",
    color: string,
  ): void {
    const at = align === "left" ? x : align === "center" ? x + width / 2 : x + width;
    const anchor = { left: "", center: ' text-anchor="middle"', right: ' text-anchor="end"' };
    const weight = layout.font.startsWith("600") ? ' font-weight="600"' : "";
    const style = `font-size="${n(layout.size)}"${weight}${anchor[align]}${this.fill(color)}`;
    const base = y + baseline(layout);
    layout.lines.forEach((line, i) => {
      if (!line) return;
      const place = `x="${n(at)}" y="${n(base + i * layout.lineHeight)}"`;
      this.out.push(`<text ${place} ${style}>${escapeXml(line)}</text>`);
    });
  }

  private fill(css: string): string {
    const { color, alpha } = split(css);
    const covers = alpha * this.opacity;
    return ` fill="${escapeXml(color)}"${covers < 1 ? ` fill-opacity="${n(covers)}"` : ""}`;
  }

  private paint({ fill, stroke, width, dash }: Paint): string {
    let out = fill ? this.fill(fill) : ' fill="none"';
    if (stroke && width) {
      const { color, alpha } = split(stroke);
      const covers = alpha * this.opacity;
      out += ` stroke="${escapeXml(color)}" stroke-width="${n(width)}"`;
      out += ' stroke-linejoin="round" stroke-linecap="round"';
      if (covers < 1) out += ` stroke-opacity="${n(covers)}"`;
      if (dash?.length) out += ` stroke-dasharray="${dash.map(n).join(" ")}"`;
    }
    return out;
  }

  /** The whole document, showing `area`; `page` is the colour behind, `fonts` its CSS. */
  document(area: Rect, page: string | null, fonts = ""): string {
    const view = [area.x, area.y, area.w, area.h].map(n).join(" ");
    const box = `x="${n(area.x)}" y="${n(area.y)}" width="${n(area.w)}" height="${n(area.h)}"`;
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${n(area.w)}" height="${n(area.h)}" viewBox="${view}" font-family="'Inter Variable', Inter, sans-serif" xml:space="preserve">`,
      ...(fonts ? [`<style>${fonts}</style>`] : []),
      ...(page ? [`<rect ${box} fill="${page}"/>`] : []),
      ...this.out,
      "</svg>",
      "",
    ].join("\n");
  }
}
