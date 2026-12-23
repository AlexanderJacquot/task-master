import { Link } from "@tanstack/react-router";
import { Presentation } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AddIcon as Plus } from "../../components/TaskIcons";
import { cx, SectionLabel } from "../../components/ui";
import { boardsOf, boardTitle } from "../../lib/boards";
import type { BoardCard, BoardOwner } from "../../lib/types";
import { useApi, useStoreState } from "../../store/context";
import { useReadOnly } from "../../store/readOnly";
import { newBoard } from "./NewBoardHost";

/** The boards with a card of a task or note, read again as boards change. */
function useBoardsShowing(id: string | undefined): BoardCard[] {
  const api = useApi();
  const boards = useStoreState((s) => s.boards);
  const [cards, setCards] = useState<BoardCard[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when a board changes
  useEffect(() => {
    if (!id || !api.boardsShowing) return;
    let live = true;
    api.boardsShowing(id).then(
      (found) => live && setCards(found),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, id, boards]);
  return cards;
}

/** Creates a board that belongs to something, and opens it. */
export function useNewOwnedBoard(owner: BoardOwner, title: string) {
  return () => newBoard({ owner, title });
}

/**
 * The boards of a project (its epics' and tasks' too), an epic or a task, and those that show
 * the task, with "New board". `always`: also when there are none. A note has no boards of its
 * own: only those that show it.
 */
export function BoardsSection({
  owner,
  shows,
  title = "",
  always = false,
  className,
}: {
  owner?: BoardOwner;
  /** The task or note to look for on boards. */
  shows?: string;
  /** Of a new board. */
  title?: string;
  always?: boolean;
  className?: string | undefined;
}) {
  const boards = useStoreState((s) => s.boards);
  const epics = useStoreState((s) => s.epics);
  const tasks = useStoreState((s) => s.tasks);
  const cards = useBoardsShowing(shows);
  const rows = useMemo(() => {
    const own = owner ? boardsOf(Object.values(boards), owner, epics, tasks) : [];
    const ids = new Set(own.map((b) => b.id));
    return [
      ...own.map((board) => ({ board, element: undefined as string | undefined })),
      ...cards.flatMap(({ board_id, element_id }) => {
        const board = boards[board_id];
        return board && !ids.has(board_id) ? [{ board, element: element_id }] : [];
      }),
    ];
  }, [boards, epics, tasks, owner, cards]);
  // A board of the team's is the team's: a viewer starts none (ADR 048).
  const readOnly = useReadOnly(owner && Object.values(owner)[0]);
  if (!rows.length && (!always || readOnly)) return null;
  return (
    <section aria-label="Boards" className={className}>
      <div className="mb-1 flex items-center gap-2">
        <SectionLabel>Boards</SectionLabel>
        {rows.length > 0 && <span className="text-[12px] text-ink-3">{rows.length}</span>}
        <span className="flex-1" />
        {owner && !readOnly && (
          <button
            type="button"
            onClick={() => newBoard({ owner, title })}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[13px] text-ink-2 hover:bg-hover hover:text-ink"
          >
            <Plus size={13} /> New board
          </button>
        )}
      </div>
      <ul className="flex flex-wrap gap-x-2">
        {rows.map(({ board, element }) => (
          <li key={board.id} className="min-w-0">
            <Link
              to="/board/$boardId"
              params={{ boardId: board.id }}
              search={element ? { element } : {}}
              className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-[14px] hover:bg-hover"
            >
              <Presentation size={14} className="shrink-0 text-ink-3" />
              <span className={cx("truncate", !board.title.trim() && "text-ink-3 italic")}>
                {boardTitle(board)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
