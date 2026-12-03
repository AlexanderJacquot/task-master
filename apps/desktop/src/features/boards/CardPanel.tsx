import { FileText, Plus, X } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useMemo, useRef, useState } from "react";
import {
  cx,
  Dot,
  FOCUS,
  IconButton,
  INPUT,
  MENU_ITEM,
  NO_TEXT_PREDICTION,
} from "../../components/ui";
import { noteTitle } from "../../lib/notes";
import { isTeamTask } from "../../lib/team";
import { isInProject } from "../../lib/views";
import { useStoreState } from "../../store/context";
import { rankCandidates } from "../task-detail/hierarchy";

const NOTES = 12;
/** A press that moves this far is a drag. */
const SLOP = 5;

export interface CardPick {
  kind: "task" | "note";
  id: string;
}

/** Searches tasks and notes to put on the board: click one, or drag it to its place. */
export function CardPanel({
  team,
  projectId,
  onAdd,
  onNewTask,
  onClose,
}: {
  /** A team board shows only the team's tasks and notes (ADR 033). */
  team: boolean;
  /** The project the board is attached to: only its tasks are offered. */
  projectId: string | null;
  /** `at` is where it was dropped, in window px. */
  onAdd(pick: CardPick, at?: [number, number]): void;
  onNewTask(title: string): void;
  onClose(): void;
}) {
  const tasks = useStoreState((s) => s.tasks);
  const notes = useStoreState((s) => s.notes);
  const projects = useStoreState((s) => s.projects);
  const statuses = useStoreState((s) => s.statuses);
  const teamIds = useStoreState((s) => s.teamIds);
  const [query, setQuery] = useState("");
  // A project that is gone limits nothing: the board no longer shows it as its own.
  const project = projectId ? projects[projectId] : undefined;
  const found = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return {
      tasks: rankCandidates(
        Object.values(tasks).filter(
          (t) =>
            (!team || isTeamTask(t, teamIds)) && (!project || isInProject(t, project.id, projects)),
        ),
        query,
        statuses,
      ),
      notes: Object.values(notes)
        .filter((n) => n.deleted_at === null && (!team || teamIds[n.id] === true))
        .filter((n) => words.every((w) => noteTitle(n).toLowerCase().includes(w)))
        .sort((a, b) => b.updated_at - a.updated_at)
        .slice(0, NOTES),
    };
  }, [tasks, notes, projects, project, statuses, teamIds, team, query]);

  const [ghost, setGhost] = useState<{ label: string; x: number; y: number } | null>(null);
  const press = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  const rowProps = (pick: CardPick, label: string) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      press.current = { x: e.clientX, y: e.clientY, dragging: false };
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: ReactPointerEvent<HTMLButtonElement>) => {
      const p = press.current;
      if (!p) return;
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLOP) p.dragging = true;
      if (p.dragging) setGhost({ label, x: e.clientX, y: e.clientY });
    },
    onPointerUp: (e: ReactPointerEvent<HTMLButtonElement>) => {
      const p = press.current;
      setGhost(null);
      if (!p?.dragging) return;
      // Over the canvas, and not back on the panel or a bar.
      const over = document.elementFromPoint(e.clientX, e.clientY);
      if (over instanceof HTMLCanvasElement) onAdd(pick, [e.clientX, e.clientY]);
    },
    onPointerCancel: () => {
      press.current = null;
      setGhost(null);
    },
    // Also what the keyboard does; a drag ends with a click too.
    onClick: () => {
      const dragged = press.current?.dragging;
      press.current = null;
      if (!dragged) onAdd(pick);
    },
  });
  const row = cx(
    MENU_ITEM,
    "w-full cursor-grab touch-none text-left hover:bg-accent/10 focus-visible:bg-accent/10",
    FOCUS,
  );
  const title = query.trim();
  return (
    <section
      aria-label="Add a task or note"
      className="absolute top-3 bottom-3 left-16 z-10 flex w-72 flex-col rounded-xl border border-line-strong bg-overlay p-2 shadow-lg shadow-black/10"
    >
      <div className="mb-2 flex items-center gap-1">
        <input
          // biome-ignore lint/a11y/noAutofocus: the panel opens to type a search
          autoFocus
          {...NO_TEXT_PREDICTION}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            } else if (e.key === "Enter") {
              const first = found.tasks[0] ?? found.notes[0];
              if (first) onAdd({ kind: found.tasks[0] ? "task" : "note", id: first.id });
              else if (title) onNewTask(title);
            }
          }}
          placeholder={
            project ? `Search ${project.name} tasks and notes…` : "Search tasks and notes…"
          }
          aria-label="Search tasks and notes"
          className={cx(INPUT, "min-w-0 flex-1 text-[13px]")}
        />
        <IconButton label="Close" onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <ul className="space-y-0.5">
          {found.tasks.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                className={row}
                {...rowProps({ kind: "task", id: t.id }, t.title)}
              >
                <Dot color={statuses.find((s) => s.id === t.status_id)?.color ?? null} />
                <span className="min-w-0 flex-1 truncate">{t.title}</span>
                <span className="max-w-[40%] shrink-0 truncate text-xs text-ink-3">
                  {t.project_id ? projects[t.project_id]?.name : ""}
                </span>
              </button>
            </li>
          ))}
          {found.notes.map((n) => (
            <li key={n.id}>
              <button
                type="button"
                className={row}
                {...rowProps({ kind: "note", id: n.id }, noteTitle(n))}
              >
                <FileText size={14} />
                <span className="min-w-0 flex-1 truncate">{noteTitle(n)}</span>
                <span className="shrink-0 text-xs text-ink-3">Note</span>
              </button>
            </li>
          ))}
        </ul>
        {!found.tasks.length && !found.notes.length && (
          <p className="px-2 py-3 text-center text-xs text-ink-3">Nothing found.</p>
        )}
      </div>
      {title && (
        <button
          type="button"
          onClick={() => onNewTask(title)}
          className={cx(
            MENU_ITEM,
            "mt-1 w-full cursor-pointer text-left hover:bg-accent/10",
            FOCUS,
          )}
        >
          <Plus size={14} />
          <span className="min-w-0 truncate">New task “{title}”</span>
        </button>
      )}
      {ghost && (
        <div
          className="pointer-events-none fixed z-50 max-w-60 truncate rounded-lg border border-line-strong bg-overlay px-2.5 py-1.5 text-[13px] shadow-lg"
          style={{ left: ghost.x + 10, top: ghost.y + 8 }}
        >
          {ghost.label}
        </div>
      )}
    </section>
  );
}
