// Images the app draws (the Roadmap, boards): onto the clipboard, or into a file where the user
// saves it.

import { save } from "@tauri-apps/plugin-dialog";
import { commands } from "../bindings";
import { ApiError } from "./api";
import type { CommandError } from "./types";

export type ImageFormat = "png" | "svg";

/** "ui-roadmap-2026-11-21.png" from the title and the day. */
export function imageFileName(
  title: string,
  today: string,
  format: ImageFormat,
  untitled: string,
): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || untitled}-${today}.${format}`;
}

/** The path with the format's extension (a GTK save dialog does not add it). */
export function withExtension(path: string, format: ImageFormat): string {
  return path.toLowerCase().endsWith(`.${format}`) ? path : `${path}.${format}`;
}

type Result<T> = { status: "ok"; data: T } | { status: "error"; error: CommandError | string };

export async function unwrap<T>(call: Promise<Result<T>>): Promise<T> {
  const result = await call;
  if (!result) throw new ApiError("internal", "Images are drawn by the desktop app.");
  if (result.status === "ok") return result.data;
  const { error } = result;
  if (typeof error === "string") throw new ApiError("internal", error);
  throw new ApiError(error.kind, error.message);
}

function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the PNG."));
    reader.readAsDataURL(blob);
  });
}

/**
 * Copies a PNG. Call it straight from the click: WebKit only lets the page write to the
 * clipboard during the click, so the image goes in as a promise of itself.
 */
export async function copyPng(make: () => Promise<Blob>): Promise<void> {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write)
    throw new Error("The clipboard does not take images here. Save the image instead.");
  await navigator.clipboard.write([new ClipboardItem({ "image/png": make() })]);
}

/** Asks where to save, then writes the image there. The path, or null if cancelled. */
export async function saveImage(
  title: string,
  defaultPath: string,
  { format, make }: { format: ImageFormat; make(): Promise<string | Blob> },
): Promise<string | null> {
  const chosen = await save({
    title,
    defaultPath,
    filters: [{ name: format === "png" ? "PNG image" : "SVG image", extensions: [format] }],
  });
  if (!chosen) return null;
  const path = withExtension(chosen, format);
  const image = await make();
  const data = typeof image === "string" ? image : await base64Of(image);
  await unwrap(commands.saveImage(path, data));
  return path;
}
