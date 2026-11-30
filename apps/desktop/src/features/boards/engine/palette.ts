/** How the board is painted. An exported image uses the light one. */
export type BoardTheme = "light" | "dark" | "parchment";

/** Colours every theme has; an element's colour is one of these keys, or `#rrggbb`. */
export const COLORS = [
  "ink",
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "white",
] as const;
export type ColorKey = (typeof COLORS)[number];

interface Shade {
  stroke: string;
  fill: string;
}

const LIGHT: Record<ColorKey, Shade> = {
  ink: { stroke: "#1f2937", fill: "#e5e7eb" },
  gray: { stroke: "#64748b", fill: "#e2e8f0" },
  red: { stroke: "#b91c1c", fill: "#fecaca" },
  orange: { stroke: "#c2410c", fill: "#fed7aa" },
  yellow: { stroke: "#a16207", fill: "#fde68a" },
  green: { stroke: "#15803d", fill: "#bbf7d0" },
  blue: { stroke: "#1d4ed8", fill: "#bfdbfe" },
  purple: { stroke: "#7e22ce", fill: "#e9d5ff" },
  pink: { stroke: "#be185d", fill: "#fbcfe8" },
  white: { stroke: "#94a3b8", fill: "#ffffff" },
};

const DARK: Record<ColorKey, Shade> = {
  ink: { stroke: "#e5e7eb", fill: "#374151" },
  gray: { stroke: "#94a3b8", fill: "#334155" },
  red: { stroke: "#f87171", fill: "#7f1d1d" },
  orange: { stroke: "#fb923c", fill: "#7c2d12" },
  yellow: { stroke: "#facc15", fill: "#713f12" },
  green: { stroke: "#4ade80", fill: "#14532d" },
  blue: { stroke: "#60a5fa", fill: "#1e3a8a" },
  purple: { stroke: "#c084fc", fill: "#581c87" },
  pink: { stroke: "#f472b6", fill: "#831843" },
  white: { stroke: "#cbd5e1", fill: "#1f2937" },
};

const PARCHMENT: Record<ColorKey, Shade> = {
  ...LIGHT,
  ink: { stroke: "#3a2a14", fill: "#e6d9bb" },
  gray: { stroke: "#7a6a4f", fill: "#e6dcc6" },
  white: { stroke: "#a8946c", fill: "#fbf6ea" },
};

const SHADES: Record<BoardTheme, Record<ColorKey, Shade>> = {
  light: LIGHT,
  dark: DARK,
  parchment: PARCHMENT,
};

/** The grid behind the board, the page under it, text, and the box a level of detail uses. */
export const SURFACE: Record<
  BoardTheme,
  {
    page: string;
    grid: string;
    text: string;
    faint: string;
    blur: string;
    frame: string;
    card: string;
  }
> = {
  light: {
    page: "#fafafa",
    grid: "#d5dbe3",
    text: "#1f2937",
    faint: "#64748b",
    blur: "rgba(31,41,55,0.2)",
    frame: "#94a3b8",
    card: "#ffffff",
  },
  dark: {
    page: "#17191d",
    grid: "#2f343c",
    text: "#f3f4f6",
    faint: "#9aa4b2",
    blur: "rgba(243,244,246,0.25)",
    frame: "#64748b",
    card: "#24272d",
  },
  parchment: {
    page: "#f3ead6",
    grid: "#d8c8a4",
    text: "#3a2a14",
    faint: "#7a6a4f",
    blur: "rgba(58,42,20,0.2)",
    frame: "#a8946c",
    card: "#fbf6ea",
  },
};

/** A colour as CSS, or null when the element has none. An unknown key is shown as ink. */
export function color(
  key: string | null,
  role: "stroke" | "fill" | "highlight",
  theme: BoardTheme,
): string | null {
  if (!key || key === "none") return null;
  if (key.startsWith("#")) return key;
  // Bright in every theme: drawn half clear over what it marks.
  if (role === "highlight") return (DARK[key as ColorKey] ?? DARK.yellow).stroke;
  const shades = SHADES[theme];
  return (shades[key as ColorKey] ?? shades.ink)[role];
}
