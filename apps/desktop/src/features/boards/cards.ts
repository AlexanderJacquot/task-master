// What the cards of a board show, from the store: a task's card changes with the task.

import { formatDueLong, isoDate } from "../../lib/dates";
import { noteTitle } from "../../lib/notes";
import { initials, memberName } from "../../lib/team";
import type { BoardElement } from "../../lib/types";
import type { TaskStoreState } from "../../store/store";
import type { Card } from "./engine/card";

/** The lines of a note a card may show. */
const NOTE_CHARS = 400;

interface Kept {
  /** The rows it was made from: the same ones make the same card. */
  from: unknown[];
  card: Card;
}

const MISSING: Card = {
  title: "",
  text: "",
  meta: "",
  late: false,
  badge: "",
  color: null,
  done: false,
  missing: true,
};
const GONE = {
  task: { ...MISSING, title: "Deleted task" },
  note: { ...MISSING, title: "Deleted note" },
};
/** No space on this device has its row: someone's own, or of a team left since. */
const PRIVATE = {
  task: { ...MISSING, title: "Private task" },
  note: { ...MISSING, title: "Private note" },
};

function missing(kind: "task" | "note", id: string, s: TaskStoreState): Card {
  return (s.board?.unknown?.includes(id) ? PRIVATE : GONE)[kind];
}

/** A note's text without markdown marks. */
export function plainText(body: string): string {
  return body
    .slice(0, NOTE_CHARS * 2)
    .split("\n")
    .map((line) =>
      line
        .trim()
        .replace(/^#+\s*|^[-*+]\s+(\[[ xX]\]\s+)?|^>\s*/g, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/[*_`~]/g, ""),
    )
    .filter((line) => line && !/^[-=]{3,}$/.test(line))
    .join("\n")
    .slice(0, NOTE_CHARS);
}

export class Cards {
  private readonly kept = new Map<string, Kept>();
  /** What each task and note last showed. */
  private readonly shown = new Map<string, Card>();

  /** A card's content; null for an element that is none. */
  get(e: BoardElement, s: TaskStoreState): Card | null {
    const card = this.make(e, s);
    if (card && e.ref_id) this.shown.set(e.ref_id, card);
    return card;
  }

  private make(e: BoardElement, s: TaskStoreState): Card | null {
    if ((e.kind !== "task" && e.kind !== "note") || !e.ref_id) return null;
    if (e.kind === "note") {
      const note = s.notes[e.ref_id];
      if (!note || note.deleted_at !== null) return missing("note", e.ref_id, s);
      return this.keep(e.ref_id, [note], () => ({
        ...MISSING,
        title: noteTitle(note),
        text: plainText(note.body),
        meta: "Note",
        missing: false,
      }));
    }
    const task = s.tasks[e.ref_id];
    if (!task || task.deleted_at !== null) return missing("task", e.ref_id, s);
    const status =
      s.statuses.find((x) => x.id === task.status_id) ??
      s.team?.statuses?.find((x) => x.id === task.status_id);
    const project = task.project_id ? s.projects[task.project_id] : undefined;
    const assignee = task.assignee_id ? s.members[task.assignee_id] : undefined;
    const today = isoDate();
    return this.keep(e.ref_id, [task, status, project, assignee, today], () => {
      const done = status?.category === "done" || status?.category === "cancelled";
      const due = task.due_date ? formatDueLong(task.due_date, today) : "";
      const urgent = task.priority === "urgent" ? "Urgent" : task.priority === "high" ? "High" : "";
      const name = memberName(s.members, task.assignee_id);
      return {
        title: task.title,
        text: "",
        meta: [project?.name, status?.name, due, urgent].filter(Boolean).join(" · "),
        late: task.due_date !== null && task.due_date < today && !done,
        badge: name ? initials(name) : "",
        color: status?.color ?? "#94a3b8",
        done,
        missing: false,
      };
    });
  }

  private keep(id: string, from: unknown[], make: () => Card): Card {
    const found = this.kept.get(id);
    if (found?.from.every((x, i) => x === from[i])) return found.card;
    const card = make();
    this.kept.set(id, { from, card });
    return card;
  }

  /** Whether any of these cards shows something else than it last did. */
  changed(cards: BoardElement[], s: TaskStoreState): boolean {
    let any = false;
    for (const e of cards) {
      const before = e.ref_id ? this.shown.get(e.ref_id) : undefined;
      if (this.get(e, s) !== before) any = true;
    }
    return any;
  }
}
