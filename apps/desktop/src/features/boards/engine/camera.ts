import type { Point, Rect } from "./geometry";

/** What the board page looks at: the world point at its top left, and the zoom. */
export interface Camera extends Point {
  zoom: number;
}

export interface Size {
  w: number;
  h: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function toWorld(p: Point, camera: Camera): Point {
  return { x: p.x / camera.zoom + camera.x, y: p.y / camera.zoom + camera.y };
}

export function toScreen(p: Point, camera: Camera): Point {
  return { x: (p.x - camera.x) * camera.zoom, y: (p.y - camera.y) * camera.zoom };
}

/** Moves the view by a screen distance. */
export function panBy(camera: Camera, dx: number, dy: number): Camera {
  return { ...camera, x: camera.x + dx / camera.zoom, y: camera.y + dy / camera.zoom };
}

/** Zooms around a screen point: the world point under it stays there. */
export function zoomAt(camera: Camera, at: Point, zoom: number): Camera {
  const next = clampZoom(zoom);
  const world = toWorld(at, camera);
  return { x: world.x - at.x / next, y: world.y - at.y / next, zoom: next };
}

/** The world the view shows. */
export function visibleRect(camera: Camera, size: Size): Rect {
  return { x: camera.x, y: camera.y, w: size.w / camera.zoom, h: size.h / camera.zoom };
}

/** The camera that shows all of `content` with a margin, at most at `most` (100 %). */
export function fitCamera(content: Rect | null, size: Size, margin = 48, most = 1): Camera {
  if (!content) return { x: -size.w / 2, y: -size.h / 2, zoom: 1 };
  const room = (side: number) => Math.max(1, side - 2 * margin);
  const zoom = clampZoom(
    Math.min(most, room(size.w) / Math.max(1, content.w), room(size.h) / Math.max(1, content.h)),
  );
  return {
    x: content.x + content.w / 2 - size.w / 2 / zoom,
    y: content.y + content.h / 2 - size.h / 2 / zoom,
    zoom,
  };
}

/**
 * The nearest camera whose origin falls on a whole device pixel. Panning then moves the
 * picture by whole pixels, so what is already drawn can be moved instead of drawn again.
 */
export function snap(camera: Camera, dpr: number): Camera {
  const k = camera.zoom * dpr;
  return { x: Math.round(camera.x * k) / k, y: Math.round(camera.y * k) / k, zoom: camera.zoom };
}
