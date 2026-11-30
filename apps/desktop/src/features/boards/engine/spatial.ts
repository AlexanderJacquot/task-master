import { intersects, type Rect } from "./geometry";

const CELL = 512;
/** An item over more cells than this is kept aside and tested on every query. */
const MAX_CELLS = 256;

interface Entry {
  rect: Rect;
  /** Null when the item is kept aside. */
  cells: string[] | null;
}

/** Finds items by place: a uniform grid over world space. */
export class SpatialIndex {
  private readonly cells = new Map<string, Set<string>>();
  private readonly entries = new Map<string, Entry>();
  private readonly large = new Set<string>();

  set(id: string, rect: Rect): void {
    this.delete(id);
    const x0 = Math.floor(rect.x / CELL);
    const y0 = Math.floor(rect.y / CELL);
    const x1 = Math.floor((rect.x + rect.w) / CELL);
    const y1 = Math.floor((rect.y + rect.h) / CELL);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_CELLS) {
      this.large.add(id);
      this.entries.set(id, { rect, cells: null });
      return;
    }
    const cells: string[] = [];
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const key = `${x},${y}`;
        const cell = this.cells.get(key);
        if (cell) cell.add(id);
        else this.cells.set(key, new Set([id]));
        cells.push(key);
      }
    }
    this.entries.set(id, { rect, cells });
  }

  delete(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    this.large.delete(id);
    for (const key of entry.cells ?? []) {
      const cell = this.cells.get(key);
      cell?.delete(id);
      if (cell?.size === 0) this.cells.delete(key);
    }
  }

  clear(): void {
    this.cells.clear();
    this.entries.clear();
    this.large.clear();
  }

  /** Ids of the items whose box meets `area`, in no particular order. */
  query(area: Rect): Set<string> {
    const out = new Set<string>();
    const take = (id: string) => {
      const entry = this.entries.get(id);
      if (entry && intersects(entry.rect, area)) out.add(id);
    };
    for (const id of this.large) take(id);
    const x0 = Math.floor(area.x / CELL);
    const y0 = Math.floor(area.y / CELL);
    const x1 = Math.floor((area.x + area.w) / CELL);
    const y1 = Math.floor((area.y + area.h) / CELL);
    // Zoomed far out the view covers more cells than there are items: test those instead.
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > this.cells.size) {
      for (const id of this.entries.keys()) take(id);
      return out;
    }
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        for (const id of this.cells.get(`${x},${y}`) ?? []) if (!out.has(id)) take(id);
      }
    }
    return out;
  }
}
