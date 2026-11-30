// The images of the open board, decoded and kept at the sizes they are drawn at.

import type { Picture } from "./engine/painter";

/** The longest side kept: more than a screen shows of one image at once. */
const LARGEST = 2048;
const SMALLEST = 128;
/** Decoded pixels kept in memory, at 4 bytes each. */
const MAX_BYTES = 256 * 1024 * 1024;
/**
 * A file that could not be loaded is tried again after: soon at first, as a teammate's image
 * is on the board before its file is here, and then only when it is drawn again.
 */
const RETRY_MS = [500, 1000, 2000, 4000, 8000];
const LAST_RETRY_MS = 15_000;

interface Loaded {
  /** Each half the size of the one before. */
  levels: Picture[];
  bytes: number;
}

type Entry =
  | { state: "loading" }
  | { state: "failed"; until: number }
  | ({ state: "ready" } & Loaded);

export class Pictures {
  /** Least recently drawn first. */
  private readonly entries = new Map<string, Entry>();
  private readonly failures = new Map<string, number>();
  private bytes = 0;
  private live = true;

  constructor(
    private readonly url: (id: string) => string | null,
    private readonly onLoad: () => void,
  ) {}

  /** An image at least `width` device px wide, if there is one that large. */
  get(id: string, width: number): Picture | null {
    const entry = this.entries.get(id);
    if (!entry || (entry.state === "failed" && Date.now() >= entry.until)) {
      this.load(id);
      return null;
    }
    if (entry.state !== "ready") return null;
    this.entries.delete(id);
    this.entries.set(id, entry);
    const { levels } = entry;
    for (let i = levels.length - 1; i >= 0; i--) {
      const level = levels[i];
      if (level && (level.width >= width || i === 0)) return level;
    }
    return null;
  }

  dispose(): void {
    this.live = false;
    this.entries.clear();
  }

  private load(id: string): void {
    const url = this.url(id);
    if (!url) return;
    this.entries.set(id, { state: "loading" });
    const image = new Image();
    image.onload = () => {
      if (!this.live) return;
      const loaded = levelsOf(image);
      this.entries.set(id, { state: "ready", ...loaded });
      this.failures.delete(id);
      this.bytes += loaded.bytes;
      this.evict(id);
      this.onLoad();
    };
    image.onerror = () => {
      if (!this.live) return;
      const failed = this.failures.get(id) ?? 0;
      this.failures.set(id, failed + 1);
      const soon = RETRY_MS[failed];
      this.entries.set(id, { state: "failed", until: Date.now() + (soon ?? LAST_RETRY_MS) });
      // Drawn again, it is loaded again.
      if (soon !== undefined) setTimeout(() => this.live && this.onLoad(), soon);
    };
    image.src = url;
  }

  private evict(except: string): void {
    for (const [id, entry] of this.entries) {
      if (this.bytes <= MAX_BYTES) return;
      if (entry.state !== "ready" || id === except) continue;
      this.entries.delete(id);
      this.bytes -= entry.bytes;
    }
  }
}

function levelsOf(image: HTMLImageElement): Loaded {
  // An SVG may have no size of its own.
  const natural = { w: image.naturalWidth || 300, h: image.naturalHeight || 150 };
  const levels: Picture[] = [];
  let bytes = 0;
  let source: CanvasImageSource = image;
  let scale = Math.min(1, LARGEST / Math.max(natural.w, natural.h));
  for (;;) {
    const width = Math.max(1, Math.round(natural.w * scale));
    const height = Math.max(1, Math.round(natural.h * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext("2d");
    if (!g) return { levels: [{ source: image, width: natural.w, height: natural.h }], bytes };
    g.imageSmoothingQuality = "high";
    g.drawImage(source, 0, 0, width, height);
    levels.push({ source: canvas, width, height });
    bytes += width * height * 4;
    // Each from the one before: halving keeps it smooth.
    source = canvas;
    if (Math.max(width, height) <= SMALLEST * 2) return { levels, bytes };
    scale /= 2;
  }
}
