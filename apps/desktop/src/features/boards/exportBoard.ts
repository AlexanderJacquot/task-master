// Images of a board (ADR 043, W8): what the engine draws, with its pictures and fonts.

import type { BoardElement } from "../../lib/types";
import { type ExportContext, exportCanvas, exportSvg, pngScale, type Shot } from "./engine/export";
import type { Picture } from "./engine/painter";
import type { Scene } from "./engine/scene";

/** What the page knows about the open board. */
export interface ExportSource {
  scene: Scene;
  context: Omit<ExportContext, "picture">;
  /** A picture's address and type; null when it is not on this device. */
  file(id: string): { url: string; mime: string } | null;
}

/** The longest side of a picture in an export. */
const LARGEST = 4096;

/** An image, and how many of its pictures could not be read (a grey box is in their place). */
export interface Exported<T> {
  image: T;
  missing: number;
}

/** The pictures of some elements, each read whole. Those that cannot be read are left out. */
export async function loadPictures(
  elements: readonly BoardElement[],
  file: ExportSource["file"],
): Promise<{ pictures: Map<string, Picture & { mime: string }>; missing: number }> {
  const ids = new Set(elements.flatMap((e) => (e.kind === "image" && e.ref_id) || []));
  const out = new Map<string, Picture & { mime: string }>();
  await Promise.all(
    [...ids].map(async (id) => {
      const at = file(id);
      const picture = at && (await loadPicture(at.url).catch(() => null));
      if (picture) out.set(id, { ...picture, mime: at.mime });
    }),
  );
  return { pictures: out, missing: ids.size - out.size };
}

async function loadPicture(url: string): Promise<Picture> {
  const image = new Image();
  // Else a canvas it is drawn on cannot be read back: the app's protocol allows it (lib.rs).
  image.crossOrigin = "anonymous";
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Could not read a picture."));
    image.src = url;
  });
  // An SVG may have no size of its own.
  const w = image.naturalWidth || 300;
  const h = image.naturalHeight || 150;
  const k = Math.min(1, LARGEST / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * k));
  canvas.height = Math.max(1, Math.round(h * k));
  const g = canvas.getContext("2d");
  if (!g) throw new Error("Could not draw a picture.");
  g.imageSmoothingQuality = "high";
  g.drawImage(image, 0, 0, canvas.width, canvas.height);
  // One that may not be read back would fail the whole export.
  g.getImageData(0, 0, 1, 1);
  return { source: canvas, width: canvas.width, height: canvas.height };
}

/** A photo stays a JPEG: as a PNG it would be many times larger. */
function dataUrl(picture: Picture & { mime: string }): string {
  const canvas = picture.source as HTMLCanvasElement;
  return picture.mime === "image/jpeg"
    ? canvas.toDataURL("image/jpeg", 0.92)
    : canvas.toDataURL("image/png");
}

export async function boardPng(
  source: ExportSource,
  shot: Shot,
  options: { page: boolean; scale: number },
): Promise<Exported<Blob>> {
  const { pictures, missing } = await loadPictures(shot.elements, source.file);
  await document.fonts?.ready;
  const canvas = document.createElement("canvas");
  const context = { ...source.context, picture: (id: string) => pictures.get(id) ?? null };
  const scale = pngScale(shot.area, options.scale);
  exportCanvas(canvas, shot, source.scene, context, { page: options.page, scale });
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob ? resolve({ image: blob, missing }) : reject(new Error("Could not make the PNG.")),
      "image/png",
    ),
  );
}

export async function boardSvg(
  source: ExportSource,
  shot: Shot,
  options: { page: boolean; fonts: boolean },
): Promise<Exported<string>> {
  const { pictures, missing } = await loadPictures(shot.elements, source.file);
  const context = { ...source.context, picture: (id: string) => pictures.get(id) ?? null };
  const hrefs = new Map<Picture, string>();
  const href = (picture: Picture) => {
    const known = hrefs.get(picture);
    if (known) return known;
    const made = dataUrl(picture as Picture & { mime: string });
    hrefs.set(picture, made);
    return made;
  };
  const make = (fonts = "") =>
    exportSvg(shot, source.scene, context, { page: options.page, fonts, href });
  const bare = make();
  if (!options.fonts) return { image: bare, missing };
  const { fontCss } = await import("./exportFonts");
  // The letters it holds: what its text elements say.
  const said = [...bare.matchAll(/<text [^>]*>([^<]*)</g)].map((m) => m[1]).join("");
  return { image: said ? make(await fontCss(said)) : bare, missing };
}
