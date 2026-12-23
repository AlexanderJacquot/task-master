// Roadmap ideas (pure): where a bar's label goes, and which bars get a flag.

/** Bars ending this many days from now, or sooner, get a flag. */
export const FLAG_DAYS = 3;

/**
 * Where a bar's label goes: inside when it fits, else beside the bar. Right of it, or left
 * when an arrow leaves from its right end and none comes in on the left.
 */
export function labelSide(
  textWidth: number,
  barWidth: number,
  arrows: { out: boolean; in: boolean },
): "in" | "left" | "right" {
  if (textWidth + 18 <= barWidth) return "in";
  return arrows.out && !arrows.in ? "left" : "right";
}
