import type { BoardElement } from "../../../lib/types";

/** The extras kept in an element's `style`. */
export interface ElementStyle {
  bold?: boolean;
  opacity?: number;
  dash?: boolean;
  /** A highlighter's stroke: what is under it shows through. */
  highlight?: boolean;
  /** A connector's way; straight when absent. */
  path?: "straight" | "elbow" | "curve";
  /** Arrowheads of a connector; only at its end when absent. */
  start?: "arrow" | "none";
  end?: "arrow" | "none";
}

const styles = new WeakMap<BoardElement, ElementStyle>();

export function styleOf(e: BoardElement): ElementStyle {
  let style = styles.get(e);
  if (!style) {
    try {
      const parsed: unknown = e.style ? JSON.parse(e.style) : {};
      style = parsed && typeof parsed === "object" ? (parsed as ElementStyle) : {};
    } catch {
      style = {};
    }
    styles.set(e, style);
  }
  return style;
}

/** An element's `style` with some extras changed; null when none is left. */
export function styleWith(e: BoardElement, over: ElementStyle): string | null {
  const next = Object.entries({ ...styleOf(e), ...over }).filter(
    ([, value]) => value !== undefined && value !== false,
  );
  return next.length ? JSON.stringify(Object.fromEntries(next)) : null;
}
