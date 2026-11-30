// The points of a stroke, and of a connector's free ends, as `crates/core/src/boards/points.rs`
// stores them: normalized to the element's box in 1/4096 steps, with an optional 8-bit pressure,
// delta-encoded as zig-zag varints and base64. Both pass `test-vectors/board-points.json`.

/** Steps along each side of the element's box. */
export const STEPS = 4096;

const PLAIN = 1;
const PRESSURE = 2;

/** A point in steps of the box. */
export interface StoredPoint {
  x: number;
  y: number;
  /** 0 to 255. */
  pressure?: number;
}

/** Encodes points; pressure is kept when the first point has it. */
export function encodePoints(points: readonly StoredPoint[]): string {
  const pressure = points[0]?.pressure !== undefined;
  const bytes = [pressure ? PRESSURE : PLAIN];
  let x = 0;
  let y = 0;
  for (const p of points) {
    varint(bytes, p.x - x);
    varint(bytes, p.y - y);
    if (pressure) bytes.push(p.pressure ?? 255);
    x = p.x;
    y = p.y;
  }
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The points, or null when they are not valid: at least one, all inside the box. */
export function decodePoints(text: string): StoredPoint[] | null {
  // `atob` takes what the core refuses: missing padding and white space.
  if (!text || text.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  const binary = atob(text);
  const format = binary.charCodeAt(0);
  if (format !== PLAIN && format !== PRESSURE) return null;
  const out: StoredPoint[] = [];
  let at = 1;
  let x = 0;
  let y = 0;
  /** A varint of at most 3 bytes: deltas stay within the box. */
  const take = (): number | null => {
    let n = 0;
    for (let shift = 0; shift <= 14; shift += 7) {
      if (at >= binary.length) return null;
      const byte = binary.charCodeAt(at++);
      n |= (byte & 0x7f) << shift;
      if (!(byte & 0x80)) return (n >> 1) ^ -(n & 1);
    }
    return null;
  };
  while (at < binary.length) {
    const dx = take();
    const dy = dx === null ? null : take();
    if (dx === null || dy === null) return null;
    x += dx;
    y += dy;
    if (x < 0 || x > STEPS || y < 0 || y > STEPS) return null;
    if (format === PLAIN) {
      out.push({ x, y });
      continue;
    }
    if (at >= binary.length) return null;
    out.push({ x, y, pressure: binary.charCodeAt(at++) });
  }
  return out.length ? out : null;
}

function varint(out: number[], value: number): void {
  let n = ((value << 1) ^ (value >> 31)) >>> 0;
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  out.push(n);
}
