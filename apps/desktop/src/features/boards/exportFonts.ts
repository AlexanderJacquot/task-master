// The bundled Inter, to put inside an exported SVG. Each file is a chunk of its own: loaded
// when an export has letters of it.

import inter from "@fontsource-variable/inter/opsz.css?raw";

type File = () => Promise<{ default: string }>;

const FILES: Record<string, File> = {
  "cyrillic-ext": () =>
    import("@fontsource-variable/inter/files/inter-cyrillic-ext-opsz-normal.woff2?inline"),
  cyrillic: () =>
    import("@fontsource-variable/inter/files/inter-cyrillic-opsz-normal.woff2?inline"),
  "greek-ext": () =>
    import("@fontsource-variable/inter/files/inter-greek-ext-opsz-normal.woff2?inline"),
  greek: () => import("@fontsource-variable/inter/files/inter-greek-opsz-normal.woff2?inline"),
  vietnamese: () =>
    import("@fontsource-variable/inter/files/inter-vietnamese-opsz-normal.woff2?inline"),
  "latin-ext": () =>
    import("@fontsource-variable/inter/files/inter-latin-ext-opsz-normal.woff2?inline"),
  latin: () => import("@fontsource-variable/inter/files/inter-latin-opsz-normal.woff2?inline"),
};

interface Part {
  name: string;
  /** As in the CSS. */
  range: string;
  /** First and last code points. */
  spans: Array<[number, number]>;
}

/** The parts of the font the app's CSS names. */
export function partsOf(css: string): Part[] {
  const face = /inter-([a-z-]+?)-opsz-normal\.woff2[^}]*?unicode-range:\s*([^;]+);/g;
  return [...css.matchAll(face)].map(([, name = "", range = ""]) => ({
    name,
    range: range.trim(),
    spans: range.split(",").map((span): [number, number] => {
      const [first = "", last = first] = span.trim().replace(/^U\+/i, "").split("-");
      return [Number.parseInt(first, 16), Number.parseInt(last, 16)];
    }),
  }));
}

/** The parts with letters of `text`. */
export function partsFor(text: string, parts: Part[]): Part[] {
  const points = [...new Set([...text].map((c) => c.codePointAt(0) ?? 0))];
  return parts.filter(({ spans }) =>
    points.some((p) => spans.some(([first, last]) => p >= first && p <= last)),
  );
}

/** `@font-face` rules for the letters of `text`. */
export async function fontCss(text: string): Promise<string> {
  const rules = await Promise.all(
    partsFor(text, partsOf(inter)).map(async ({ name, range }) => {
      const url = (await FILES[name]?.())?.default;
      return url
        ? `@font-face{font-family:"Inter Variable";font-weight:100 900;src:url(${url}) format("woff2");unicode-range:${range}}`
        : "";
    }),
  );
  return rules.join("");
}
