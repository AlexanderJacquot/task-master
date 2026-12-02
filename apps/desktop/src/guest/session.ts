// A shared board in a browser (ADR 046): the board's elements in a scene, kept in step with
// the server. The guest's own writes show at once and go out in order, as few requests as
// they fit in; what the server answers (theirs and anyone else's changes) is applied over.

import type { Card } from "../features/boards/engine/card";
import type { Writer } from "../features/boards/engine/controller";
import type { Scene } from "../features/boards/engine/scene";
import { elementChanges, newElement, patchElement } from "../lib/boards";
import type { BoardElement } from "../lib/types";
import type { GuestApi, GuestBoard, GuestCard, GuestCommand } from "./api";

/** Most writes in one request, as the server takes them. */
export const MAX_COMMANDS = 50;

/** What changed for the page. */
export interface Changed {
  /** The elements on the board. */
  elements: boolean;
  /** The task and note cards' faces. */
  cards: boolean;
}

function cardOf(c: GuestCard): Card {
  return {
    title: c.title,
    text: c.text,
    meta: c.meta,
    late: c.late,
    badge: "",
    color: c.color,
    done: c.done,
    missing: c.missing,
  };
}

/** A card whose row the server did not describe (it came after the last read). */
const UNKNOWN: Record<"task" | "note", Card> = {
  task: { ...cardOf(blank()), title: "Task" },
  note: { ...cardOf(blank()), title: "Note" },
};

function blank(): GuestCard {
  return {
    ref_id: "",
    title: "",
    text: "",
    meta: "",
    late: false,
    color: null,
    done: false,
    missing: true,
  };
}

const same = (a: GuestCard, b: GuestCard) =>
  a.title === b.title &&
  a.text === b.text &&
  a.meta === b.meta &&
  a.late === b.late &&
  a.color === b.color &&
  a.done === b.done &&
  a.missing === b.missing;

export class GuestSession {
  /** The newest op `seq` read from the server. */
  head = 0;
  title = "";
  background: GuestBoard["background"] = "dots";
  mode: GuestBoard["mode"] = "view";
  private readonly faces = new Map<string, { from: GuestCard; card: Card }>();
  private queue: GuestCommand[] = [];
  private sending = false;
  private pulling = false;
  /** A head announced while a read was under way: read again after it. */
  private wanted = 0;

  constructor(
    private readonly api: GuestApi,
    readonly scene: Scene,
    private readonly onChange: (changed: Changed) => void,
    private readonly onError: (message: string) => void,
  ) {}

  /** The face of a card element; the same object while its row shows the same. */
  card(e: BoardElement): Card | null {
    if ((e.kind !== "task" && e.kind !== "note") || !e.ref_id) return null;
    return this.faces.get(e.ref_id)?.card ?? UNKNOWN[e.kind];
  }

  /** The whole board, replacing what was shown. */
  async load(): Promise<void> {
    const board = await this.api.board();
    this.title = board.title;
    this.background = board.background;
    this.mode = board.mode;
    this.head = board.head;
    this.scene.load(board.elements.filter((e) => e.deleted_at === null));
    this.setCards(board.cards);
    this.onChange({ elements: true, cards: true });
  }

  /** Applies what changed: the server's answer to a write, or a read after a new head. */
  apply(board: GuestBoard): void {
    this.title = board.title;
    this.background = board.background;
    this.head = Math.max(this.head, board.head);
    const gone = board.elements.filter((e) => e.deleted_at !== null).map((e) => e.id);
    const live = board.elements.filter((e) => e.deleted_at === null);
    // While writes are waiting, what the guest has shown stays: the server's answer to
    // them will say what became of it.
    const mine = new Set(this.queue.flatMap(idsOf));
    const shown = live.filter((e) => !mine.has(e.id));
    if (gone.length) this.scene.remove(gone.filter((id) => !mine.has(id)));
    if (shown.length) this.scene.apply(shown);
    const cards = this.setCards(board.cards);
    this.onChange({ elements: gone.length > 0 || shown.length > 0, cards });
  }

  /** The server announced `head`: reads what changed since the last one read. */
  async follow(head: number): Promise<void> {
    if (head <= this.head) return;
    this.wanted = Math.max(this.wanted, head);
    if (this.pulling) return;
    this.pulling = true;
    try {
      while (this.wanted > this.head) {
        const target = this.wanted;
        this.apply(await this.api.board(this.head));
        // An announced head with nothing for this board moves nothing: done with it.
        if (this.head < target) this.head = target;
      }
    } catch (err) {
      this.onError(messageOf(err));
    } finally {
      this.pulling = false;
    }
  }

  /** The controller's writes: shown in the scene at once, then sent. */
  writer(): Writer {
    return {
      add: (elements) => {
        this.scene.apply(elements);
        this.send({
          op: "add",
          elements: elements.map(newElement),
        });
      },
      update: (patches) => {
        const now = Date.now();
        const next: BoardElement[] = [];
        const updates: Array<{ id: string; changes: ReturnType<typeof elementChanges> }> = [];
        for (const { id, patch } of patches) {
          const before = this.scene.get(id);
          if (!before) continue;
          const changes = elementChanges(before, patch);
          if (!changes.length) continue;
          updates.push({ id, changes });
          next.push(patchElement(before, patch, now));
        }
        if (!next.length) return;
        this.scene.apply(next);
        this.send({ op: "update", updates });
      },
      remove: (ids) => {
        this.scene.remove(ids);
        this.send({ op: "delete", ids });
      },
    };
  }

  /** Whether writes are still on their way. */
  get saving(): boolean {
    return this.sending || this.queue.length > 0;
  }

  private send(command: GuestCommand): void {
    if (this.mode !== "edit") return;
    this.queue.push(command);
    void this.flush();
  }

  private async flush(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.queue.length) {
        const batch = this.queue.slice(0, MAX_COMMANDS);
        try {
          const answer = await this.api.write(batch);
          this.queue = this.queue.slice(batch.length);
          this.apply(answer);
        } catch (err) {
          // Refused or lost: show the board as the server has it.
          this.queue = [];
          this.onError(messageOf(err));
          await this.load().catch(() => {});
        }
      }
    } finally {
      this.sending = false;
      this.onChange({ elements: false, cards: false });
    }
  }

  /** Keeps one face per row: a card whose row did not change keeps its cached layout. */
  private setCards(cards: GuestCard[]): boolean {
    let changed = false;
    const seen = new Set<string>();
    for (const c of cards) {
      seen.add(c.ref_id);
      const kept = this.faces.get(c.ref_id);
      if (kept && same(kept.from, c)) continue;
      this.faces.set(c.ref_id, { from: c, card: cardOf(c) });
      changed = true;
    }
    for (const id of this.faces.keys()) {
      if (!seen.has(id)) {
        this.faces.delete(id);
        changed = true;
      }
    }
    return changed;
  }
}

function idsOf(c: GuestCommand): string[] {
  switch (c.op) {
    case "add":
      return c.elements.flatMap((e) => (e.id ? [e.id] : []));
    case "update":
      return c.updates.map((u) => u.id);
    case "delete":
      return c.ids;
  }
}

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
