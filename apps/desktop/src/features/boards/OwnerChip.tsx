import { Popover } from "radix-ui";
import { useMemo, useState } from "react";
import { cx, FOCUS, INPUT, MENU, MENU_ITEM, NO_TEXT_PREDICTION } from "../../components/ui";
import type { Board, BoardOwner } from "../../lib/types";
import { useStoreState, useTaskStore } from "../../store/context";
import {
  type LinkTarget,
  rankLinkTargets,
  TargetRow,
  targetLabel,
} from "../task-detail/LinkPicker";

/** What a board belongs to, with the kind of page it has. */
export function ownerOf(board: Board): { kind: "project" | "epic" | "task"; id: string } | null {
  if (board.project_id) return { kind: "project", id: board.project_id };
  if (board.epic_id) return { kind: "epic", id: board.epic_id };
  return board.task_id ? { kind: "task", id: board.task_id } : null;
}

/** The project, epic or task a board belongs to: opens it, changes it or frees the board. */
export function OwnerChip({
  board,
  readOnly = false,
  onOpen,
  onChange,
}: {
  board: Board;
  /** Opened, not changed (a team viewer, ADR 048). */
  readOnly?: boolean;
  onOpen(owner: { kind: "project" | "epic" | "task"; id: string }): void;
  onChange(owner: BoardOwner | null): void;
}) {
  const owner = ownerOf(board);
  const name = useStoreState((s) => {
    if (!owner) return null;
    if (owner.kind === "task") return s.tasks[owner.id]?.title ?? null;
    return (owner.kind === "project" ? s.projects : s.epics)[owner.id]?.name ?? null;
  });
  const [open, setOpen] = useState(false);
  return (
    <span className="flex max-w-64 min-w-0 shrink items-center text-[12.5px] text-ink-3">
      {owner && name && (
        <button
          type="button"
          title={`Open ${name}`}
          onClick={() => onOpen(owner)}
          className={cx("min-w-0 truncate rounded px-1 hover:text-ink hover:underline", FOCUS)}
        >
          {name}
        </button>
      )}
      {!readOnly && (
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger
            className={cx("shrink-0 rounded-md px-1.5 py-0.5 hover:bg-hover hover:text-ink", FOCUS)}
          >
            {name ? "Change" : "Attach to…"}
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="end"
              sideOffset={6}
              collisionPadding={12}
              aria-label="Attach the board"
              className={cx(MENU, "w-80 p-2")}
            >
              <OwnerSearch
                board={board}
                onPick={(next) => {
                  setOpen(false);
                  onChange(next);
                }}
                freed={owner !== null}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    </span>
  );
}

function OwnerSearch({
  board,
  onPick,
  freed,
}: {
  board: Board;
  onPick(owner: BoardOwner | null): void;
  /** Offers to belong to nothing. */
  freed: boolean;
}) {
  const store = useTaskStore();
  const statuses = useStoreState((s) => s.statuses);
  const [query, setQuery] = useState("");
  // Read once per opening: the list does not shift while picking.
  const [source] = useState(() => {
    const s = store.getState();
    // A team board belongs to the team's rows only (ADR 033).
    const mine = (id: string) => !s.teamIds[board.id] || s.teamIds[id] === true;
    return {
      tasks: Object.values(s.tasks).filter((t) => mine(t.id)),
      projects: Object.values(s.projects).filter((p) => mine(p.id)),
      epics: Object.values(s.epics).filter((e) => mine(e.id)),
      meetings: [],
    };
  });
  const matches = useMemo(() => {
    // Projects and epics first: they are what most boards belong to.
    const all = rankLinkTargets(query, { ...source, statuses });
    return [...all.filter((t) => t.kind !== "task"), ...all.filter((t) => t.kind === "task")];
  }, [query, source, statuses]);
  const statusById = useMemo(() => new Map(statuses.map((s) => [s.id, s])), [statuses]);
  const pick = (t: LinkTarget | undefined) => {
    if (t?.kind === "project") onPick({ project: t.item.id });
    else if (t?.kind === "epic") onPick({ epic: t.item.id });
    else if (t?.kind === "task") onPick({ task: t.item.id });
  };
  return (
    <>
      <input
        // biome-ignore lint/a11y/noAutofocus: the popover exists to type a search
        autoFocus
        {...NO_TEXT_PREDICTION}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && pick(matches[0])}
        placeholder="Search projects, epics, tasks…"
        aria-label="Search projects, epics and tasks"
        className={cx(INPUT, "mb-2 text-[13px]")}
      />
      <ul className="max-h-72 space-y-0.5 overflow-y-auto">
        {freed && !query && (
          <li>
            <button
              type="button"
              onClick={() => onPick(null)}
              className={cx(MENU_ITEM, "w-full cursor-pointer hover:bg-accent/10")}
            >
              Nothing
            </button>
          </li>
        )}
        {matches.map((t) => (
          <li key={`${t.kind}:${t.item.id}`}>
            <button
              type="button"
              aria-label={targetLabel(t)}
              onClick={() => pick(t)}
              className={cx(MENU_ITEM, "w-full cursor-pointer hover:bg-accent/10")}
            >
              <TargetRow target={t} statuses={statusById} />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
