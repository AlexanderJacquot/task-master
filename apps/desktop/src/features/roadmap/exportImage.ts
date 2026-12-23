// Export the Roadmap as an image (ADR 034). The core draws the SVG from the rows the page
// shows (`roadmap_svg`), and the sync server draws the same one (ADR 035); PNG is rasterized
// here on a canvas, copied with the clipboard API or written where the user saves it.

import { commands } from "../../bindings";
import { copyPng, type ImageFormat, imageFileName, saveImage, unwrap } from "../../lib/imageFile";
import type { ImageRow, ImageTheme, RenderedImage, RoadmapImage } from "../../lib/types";
import type { Link, Row } from "./timeline";

/**
 * The image's rows: only what is on the timeline. An epic or task without a bar, and a
 * group with no bar under it, stay out (pass rows built from the scheduled items, so group
 * counts and spans are theirs).
 */
export function imageRows(rows: Row[]): ImageRow[] {
  const out: ImageRow[] = [];
  for (const row of rows) {
    if (row.kind === "group") {
      if (!row.span) continue;
      out.push({
        kind: "group",
        label: row.label,
        color: row.color,
        count: row.count,
        start: row.span.start,
        end: row.span.end,
      });
    } else {
      const { item } = row;
      const { bar } = item;
      if (!bar) continue;
      out.push({
        kind: "item",
        id: item.id,
        title: item.title,
        depth: row.depth,
        start: bar.start,
        end: bar.end,
        done: item.done,
        ...(item.milestone && { milestone: true }),
        progress: item.progress,
        color: item.color,
      });
    }
  }
  return out;
}

/** The arrows between rows that are in the image. */
export function imageLinks(links: Link[], rows: ImageRow[]) {
  const shown = new Set(rows.flatMap((row) => (row.kind === "item" ? [row.id] : [])));
  return links
    .filter((link) => shown.has(link.from) && shown.has(link.to))
    .map(({ from, to }) => ({ from, to }));
}

/** The app's theme now (the classes `applyTheme` sets on <html>). */
export function currentImageTheme(root: HTMLElement = document.documentElement): ImageTheme {
  const dark = root.classList.contains("dark");
  if (root.classList.contains("clean")) return dark ? "clean_dark" : "clean";
  return dark ? "dark" : "light";
}

/** Pixels per SVG pixel in the PNG: sharp (2x) unless that would make a canvas too big. */
export function pngScale(width: number, height: number): number {
  const side = 16_384;
  const area = 64_000_000;
  return Math.min(2, side / width, side / height, Math.sqrt(area / (width * height)));
}

/** The roadmap as SVG, drawn by the core. */
export function renderSvg(image: RoadmapImage): Promise<RenderedImage> {
  return unwrap(commands.roadmapSvg(image));
}

/** Rasterizes the SVG on a canvas. Fonts fall back to the system's sans-serif. */
export async function svgToPng(rendered: RenderedImage): Promise<Blob> {
  const scale = pngScale(rendered.width, rendered.height);
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Could not draw the image."));
    // A data URL (not a blob URL) keeps WebKit from tainting the canvas.
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(rendered.svg)}`;
  });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(rendered.width * scale);
  canvas.height = Math.round(rendered.height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not draw the image.");
  context.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not make the PNG."))),
      "image/png",
    ),
  );
}

/**
 * Copies the roadmap as a PNG. Call it straight from the click: WebKit only lets the page
 * write to the clipboard during the click, so the image goes in as a promise of itself.
 */
export async function copyImage(image: RoadmapImage): Promise<void> {
  await copyPng(() => renderSvg(image).then(svgToPng));
}

/** Asks where to save, then writes the PNG or SVG there. The path, or null if cancelled. */
export async function saveImageAs(
  image: RoadmapImage,
  format: ImageFormat,
  today: string,
): Promise<string | null> {
  return saveImage("Save the roadmap image", imageFileName(image.title, today, format, "roadmap"), {
    format,
    make: async () => {
      const rendered = await renderSvg(image);
      return format === "svg" ? rendered.svg : svgToPng(rendered);
    },
  });
}
