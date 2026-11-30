import { Dialog } from "radix-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../components/ui";
import { boardTitle } from "../../lib/boards";
import { noteTitle } from "../../lib/notes";
import { boardsAlong, cardsLeft, losesOwner, movedWith, projectsOf } from "../../lib/share";
import type { BoardElement } from "../../lib/types";
import { useStoreState, useTaskStore } from "../../store/context";

/** Cards named one by one at most. */
const NAMED = 5;

export interface ShareDialogProps {
  kind: "project" | "board";
  id: string;
  onClose(): void;
}

/**
 * Before a board, or a project with boards, moves to the team: what the team will see, and
 * which cards become stickies. A project without boards is shared at once.
 */
export default function ShareDialog({ kind, id, onClose }: ShareDialogProps) {
  const store = useTaskStore();
  const state = useStoreState((s) => s);
  const { boards, projects, epics, tasks, team } = state;
  const board = kind === "board" ? boards[id] : undefined;
  const [picked, setPicked] = useState<string[]>([]);
  /** What is on each board that moves; null when it cannot be read. */
  const [content, setContent] = useState<Record<string, BoardElement[] | null>>({});
  const asked = useRef(new Set<string>());

  const roots = useMemo(() => (kind === "project" ? [id] : picked), [kind, id, picked]);
  const moved = useMemo(() => movedWith(state, roots), [state, roots]);
  const along = boardsAlong(state, moved).filter((b) => b.id !== id);
  const going = board ? [board, ...along] : along;
  const atOnce = kind === "project" && going.length === 0;

  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it opens
  useEffect(() => {
    if (!atOnce) return;
    void store.getState().shareProject(id);
    onClose();
  }, []);

  useEffect(() => {
    for (const b of going) {
      if (asked.current.has(b.id)) continue;
      asked.current.add(b.id);
      void store
        .getState()
        .readBoard(b.id)
        .then((elements) => setContent((all) => ({ ...all, [b.id]: elements })));
    }
  }, [going, store]);

  if (atOnce || going.length === 0) return null;
  const read = going.every((b) => content[b.id] !== undefined);
  const failed = going.some((b) => content[b.id] === null);
  const left = cardsLeft(
    state,
    going.flatMap((b) => content[b.id] ?? []),
    moved,
  );
  const choices = board ? projectsOf(state, board, content[id] ?? []) : [];
  const name = board ? boardTitle(board) : (projects[id]?.name ?? "project");
  const owner =
    projects[board?.project_id ?? ""]?.name ??
    epics[board?.epic_id ?? ""]?.name ??
    tasks[board?.task_id ?? ""]?.title;
  const titles = left
    .slice(0, NAMED)
    .map((row) => ("status_id" in row ? row.title : noteTitle(row)));
  const more = left.length - titles.length;

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100vh-4rem)] w-[26rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 space-y-3 overflow-y-auto rounded-2xl border border-line-strong bg-overlay p-5 text-[13.5px] text-ink-2 shadow-xl"
        >
          <Dialog.Title className="font-display text-[18px] text-ink">
            Share “{name}” to {team?.info?.name ?? "the team"}
          </Dialog.Title>
          <p>
            {board
              ? "The board and everything on it move to the team's boards: every member can see and change them."
              : `The project moves to the team with ${
                  going.length === 1 ? "a board" : `${going.length} boards`
                } and everything on ${going.length === 1 ? "it" : "them"}: ${going
                  .slice(0, NAMED)
                  .map(boardTitle)
                  .join(", ")}${going.length > NAMED ? "…" : ""}.`}
          </p>
          {choices.length > 0 && (
            <fieldset className="space-y-1">
              <legend className="mb-1 text-[13px] text-ink-3">Also share</legend>
              {choices.map((projectId) => (
                <label key={projectId} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={picked.includes(projectId)}
                    onChange={(e) =>
                      setPicked((all) =>
                        e.target.checked
                          ? [...all, projectId]
                          : all.filter((other) => other !== projectId),
                      )
                    }
                  />
                  <span className="min-w-0 truncate">
                    {projects[projectId]?.name}, with all its tasks
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {board && along.length > 0 && (
            <p>
              {along.length === 1 ? "One more board moves" : `${along.length} more boards move`}{" "}
              along: {along.slice(0, NAMED).map(boardTitle).join(", ")}
              {along.length > NAMED && "…"}.
            </p>
          )}
          {left.length > 0 && (
            <p>
              {left.length === 1
                ? "A card of something of yours becomes a sticky the team can read: "
                : `${left.length} cards of things of yours become stickies the team can read: `}
              <span className="text-ink">{titles.join(", ")}</span>
              {more > 0 && ` and ${more} more`}.
            </p>
          )}
          {board && losesOwner(state, board, moved) && (
            <p>It no longer belongs to “{owner}”, which stays yours.</p>
          )}
          {failed && <p className="text-danger">A board could not be read.</p>}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!read || failed}
              onClick={() => {
                const s = store.getState();
                void (board ? s.shareBoard(id, picked) : s.shareProject(id));
                onClose();
              }}
            >
              Share to team
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
