import { X } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { type RefObject, useEffect, useReducer, useState } from "react";
import { cx, FOCUS, MENU, MENU_ITEM, MENU_LABEL } from "../../components/ui";
import type { LiveApi } from "../../lib/api";
import { initials, memberName } from "../../lib/team";
import { useTaskStore } from "../../store/context";
import type { BoardController } from "./engine/controller";
import type { Peer } from "./engine/live";
import type { LiveBoard, LiveHooks } from "./live";
import { memberShade } from "./shades";

/** The open board's canvas, as the live layer needs it. */
export interface LiveCanvas {
  board: BoardController;
  hooks: RefObject<LiveHooks | null>;
  redraw(): void;
}

/** Avatars shown; the others are a number. */
const SHOWN = 5;

/**
 * Who else is on a team board, in its header. Joins the board's live layer (ADR 043) while it
 * is open and hands the canvas its hooks. What the layer does is loaded only here, so never
 * on a personal board; this list is not part of it, as `components/ui` imported by a chunk
 * that a lazy page loads splits the startup chunk (+2 KB gzip).
 */
export function People({
  boardId,
  canvas: { board, hooks, redraw },
  api,
}: {
  boardId: string;
  canvas: LiveCanvas;
  api: LiveApi;
}) {
  const store = useTaskStore();
  const [live, setLive] = useState<LiveBoard | null>(null);
  const [, people] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    let open = true;
    let close = () => {};
    const start = async () => {
      const { LiveBoard } = await import("./live");
      if (!open) return;
      const face = (user: string) => {
        const { members } = store.getState();
        return {
          name: memberName(members, user) ?? "Someone",
          color: memberShade(members, user),
        };
      };
      const made = new LiveBoard(board, boardId, api, face, redraw, people);
      hooks.current = made;
      board.canPoint = true;
      setLive(made);
      const stop = () => {
        made.stop();
        if (hooks.current === made) hooks.current = null;
        board.canPoint = false;
        // The laser's button is gone.
        if (board.tool === "laser") board.setTool("select");
        setLive(null);
        redraw();
      };
      close = stop;
      const unlisten = await api.onUpdate((update) => {
        if (update.board_id === boardId) made.receive(update.event);
      });
      if (!open) {
        unlisten();
        return;
      }
      close = () => {
        unlisten();
        void api.leave(boardId).catch(() => undefined);
        stop();
      };
      await api.join(boardId);
    };
    // Without it the board works as on a computer that is offline.
    start().catch(() => undefined);
    return () => {
      open = false;
      close();
    };
  }, [store, board, boardId, api, hooks, redraw]);

  if (!live) return null;
  // One avatar per person: the device they came with last.
  const byUser = new Map<string, Peer>();
  for (const peer of live.others.peers.values()) byUser.set(peer.user, peer);
  const here = [...byUser.values()];
  if (!here.length) return null;
  const { members, team } = store.getState();
  const name = (p: Peer) =>
    p.user === team?.info?.me?.id ? "You, elsewhere" : (memberName(members, p.user) ?? "Someone");
  const followed = live.following && live.others.peers.get(live.following);
  return (
    <ul aria-label="On this board" className="flex items-center -space-x-1.5">
      {followed && (
        <li className="mr-3">
          <button
            type="button"
            onClick={() => live.follow(null)}
            className={cx(
              "flex h-6 items-center gap-1 rounded-full px-2 text-[12px] text-white",
              FOCUS,
            )}
            style={{ background: live.face(followed.user).color }}
          >
            Following {name(followed)} <X size={13} aria-label="Stop" />
          </button>
        </li>
      )}
      {here.slice(0, SHOWN).map((peer) => (
        <li key={peer.user}>
          <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                title={name(peer)}
                aria-label={`${name(peer)} is on this board`}
                className={cx(
                  "grid size-7 place-items-center rounded-full border-2 border-canvas text-[11px] font-semibold text-white",
                  FOCUS,
                )}
                style={{ background: live.face(peer.user).color }}
              >
                {initials(memberName(members, peer.user) ?? "?")}
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="end" sideOffset={4} className={cx(MENU, "min-w-40")}>
                <div className={MENU_LABEL}>{name(peer)}</div>
                <DropdownMenu.Item className={MENU_ITEM} onSelect={() => live.goTo(peer.id)}>
                  Show their view
                </DropdownMenu.Item>
                <DropdownMenu.Item className={MENU_ITEM} onSelect={() => live.follow(peer.id)}>
                  Follow
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </li>
      ))}
      {here.length > SHOWN && (
        <li className="pl-3 text-[12px] text-ink-3 tabular-nums">+{here.length - SHOWN}</li>
      )}
    </ul>
  );
}
