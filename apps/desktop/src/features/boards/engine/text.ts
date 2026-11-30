/** The width of a text in a CSS font, in its px. */
export type Measure = (text: string, font: string) => number;

export const LINE_HEIGHT = 1.3;
/** Text smaller than this on screen is drawn as bars. */
export const MIN_TEXT_PX = 5;

export function fontOf(size: number, bold = false): string {
  return `${bold ? "600 " : ""}${size}px "Inter Variable", sans-serif`;
}

/**
 * Breaks a text into lines at most `width` wide, at spaces where it can; a word wider than
 * that is cut. Line breaks in the text are kept.
 */
export function wrap(text: string, font: string, width: number, measure: Measure): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/(?<= )/)) {
      // A trailing space does not make a line too wide.
      if (measure((line + word).trimEnd(), font) <= width) {
        line += word;
        continue;
      }
      if (line) lines.push(line.trimEnd());
      line = word;
      while (measure(line.trimEnd(), font) > width) {
        const cut = fitting(line, font, width, measure);
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/** How many characters of `text` fit in `width` (at least one, and never half a pair). */
function fitting(text: string, font: string, width: number, measure: Measure): number {
  let low = 1;
  let high = text.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(text.slice(0, mid), font) <= width) low = mid;
    else high = mid - 1;
  }
  const last = text.charCodeAt(low - 1);
  const pair = last >= 0xd800 && last <= 0xdbff;
  if (!pair) return low;
  return low > 1 ? low - 1 : 2;
}

export interface TextLayout {
  size: number;
  font: string;
  lines: string[];
  lineHeight: number;
  height: number;
}

/** The first line's baseline from the top: the one that centres Inter's capitals in the line. */
export function baseline(text: TextLayout): number {
  return text.lineHeight / 2 + text.size * 0.36;
}

export function layout(
  text: string,
  size: number,
  width: number,
  measure: Measure,
  bold = false,
): TextLayout {
  const font = fontOf(size, bold);
  const lines = wrap(text, font, Math.max(1, width), measure);
  const lineHeight = size * LINE_HEIGHT;
  return { size, font, lines, lineHeight, height: lines.length * lineHeight };
}

/** The largest of these sizes, up to `size`, at which the text fits the box (a sticky's). */
const SIZES = [96, 72, 60, 48, 40, 32, 28, 24, 20, 18, 16, 14, 12, 10, 8, 6];

export function shrinkToFit(
  text: string,
  size: number,
  width: number,
  height: number,
  measure: Measure,
  bold = false,
): TextLayout {
  let last = layout(text, size, width, measure, bold);
  for (const smaller of SIZES) {
    if (last.height <= height) return last;
    if (smaller < size) last = layout(text, smaller, width, measure, bold);
  }
  return last;
}
