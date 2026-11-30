import type { Point } from "./geometry";

/** A laser's point is gone after this long. */
export const FADE_MS = 1000;

interface TrailPoint extends Point {
  at: number;
  /** The first of a line: not joined to the one before. */
  start: boolean;
}

/** What a laser pointer draws: a line that fades. Never stored. */
export class Trail {
  readonly points: TrailPoint[] = [];
  /** How many there have been. */
  added = 0;

  add(p: Point, start: boolean, now: number): void {
    this.added++;
    this.points.push({ x: p.x, y: p.y, at: now, start });
  }

  /** Forgets what has faded; whether something is left to see. */
  fade(now: number): boolean {
    const first = this.points.findIndex((p) => now - p.at < FADE_MS);
    this.points.splice(0, first < 0 ? this.points.length : first);
    return this.points.length > 0;
  }
}
