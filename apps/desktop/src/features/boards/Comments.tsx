import { useVirtualizer } from "@tanstack/react-virtual";
import { Check, MessageCircle, RotateCcw, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { CommentBody } from "../../components/CommentBody";
import { useTextareaMentions } from "../../components/MentionMenu";
import { Button, cx, FOCUS, IconButton } from "../../components/ui";
import { formatAgo } from "../../lib/dates";
import { memberName } from "../../lib/team";
import type { BoardComment } from "../../lib/types";
import {
  addBoardComment,
  type CommentPin,
  deleteBoardComment,
  editBoardComment,
  resolveThread,
} from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";
import { useReadOnly } from "../../store/readOnly";
import type { Thread } from "./threads";

/** What the card beside a pin shows: a thread, or one about to be started. */
export type OpenThread = { id: string } | { pin: CommentPin };

/** The key of one about to be started. */
export const NEW_THREAD = "new";
const CARD_WIDTH = 300;
/** Replies shown at first: the last ones. */
const SHOWN_REPLIES = 50;
const TEXTAREA =
  "w-full resize-none rounded-lg border border-line bg-surface p-2 text-[13px] outline-none focus-visible:border-accent";

/** A text box for a comment: Enter sends, Shift+Enter starts a line. */
function Composer({
  label,
  placeholder,
  start = "",
  send,
  onSend,
  onEscape,
  onDraft,
}: {
  label: string;
  placeholder?: string;
  start?: string;
  send: string;
  /** Resolves to null when it was refused: the text comes back. */
  onSend(body: string): Promise<unknown>;
  onEscape(): void;
  onDraft?(draft: string): void;
}) {
  const [draft, setDraft] = useState(start);
  const box = useRef<HTMLTextAreaElement>(null);
  const write = (text: string) => {
    setDraft(text);
    onDraft?.(text);
  };
  const mentions = useTextareaMentions(box, write);
  // It opens to write on, after what is there.
  useEffect(() => {
    const end = box.current?.value.length ?? 0;
    box.current?.setSelectionRange(end, end);
  }, []);
  const post = () => {
    if (!draft.trim()) return;
    write("");
    void onSend(draft).then((done) => {
      if (done === null) write(draft);
    });
  };
  return (
    <div className="flex flex-col gap-1.5">
      <textarea
        ref={box}
        // biome-ignore lint/a11y/noAutofocus: opened to write
        autoFocus
        aria-label={label}
        {...(placeholder && { placeholder })}
        value={draft}
        rows={Math.min(6, Math.max(2, draft.split("\n").length))}
        onChange={(e) => write(e.target.value)}
        onSelect={mentions.onSelect}
        onBlur={mentions.close}
        onKeyDown={(e) => {
          if (mentions.onKeyDown(e)) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onEscape();
          } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            post();
          }
        }}
        className={TEXTAREA}
      />
      {mentions.menu}
      {draft.trim() && (
        <div>
          <Button onClick={post}>{send}</Button>
        </div>
      )}
    </div>
  );
}

function Comment({
  comment,
  own,
  shade,
  first,
  onDone,
}: {
  comment: BoardComment;
  own: boolean;
  shade: string;
  /** It starts the thread. */
  first: boolean;
  /** It was edited (or not, after all) or deleted. */
  onDone(deleted: boolean): void;
}) {
  const store = useTaskStore();
  const members = useStoreState((s) => s.members);
  const [editing, setEditing] = useState(false);
  const author = comment.author_id ? memberName(members, comment.author_id) : "You";
  const edited = () => {
    setEditing(false);
    onDone(false);
  };
  return (
    <article className="group/comment flex flex-col gap-0.5">
      <div className="flex items-baseline gap-2 text-[12px] text-ink-3">
        <span className="size-2 shrink-0 self-center rounded-full" style={{ background: shade }} />
        <span className="min-w-0 truncate font-medium text-ink-2">{author}</span>
        <span className="shrink-0">{formatAgo(comment.created_at)}</span>
        {own && !editing && (
          <span className="ml-auto flex shrink-0 gap-2 opacity-0 group-focus-within/comment:opacity-100 group-hover/comment:opacity-100">
            <button
              type="button"
              className={cx("hover:text-ink", FOCUS)}
              onClick={() => setEditing(true)}
            >
              Edit
            </button>
            <button
              type="button"
              className={cx("hover:text-ink", FOCUS)}
              onClick={() => {
                void deleteBoardComment(store, comment.id);
                onDone(true);
              }}
            >
              {first ? "Delete thread" : "Delete"}
            </button>
          </span>
        )}
      </div>
      {editing ? (
        <Composer
          label="Edit comment"
          start={comment.body}
          send="Save"
          onSend={(body) => {
            edited();
            return editBoardComment(store, comment.id, body);
          }}
          onEscape={edited}
        />
      ) : (
        <CommentBody body={comment.body} />
      )}
    </article>
  );
}

/** The thread at a pin, beside it: what was said, a reply, Resolve. */
export function ThreadCard({
  boardId,
  thread,
  pin,
  at,
  size,
  shade,
  onStarted,
  onClose,
  drafts,
}: {
  boardId: string;
  /** Null for one about to be started, at `pin`. */
  thread: Thread | null;
  pin: CommentPin | null;
  /** Its pin, on the screen. */
  at: { x: number; y: number };
  size: { w: number; h: number };
  shade(comment: BoardComment): string;
  /** A new thread was started. */
  onStarted(id: string): void;
  onClose(): void;
  /** What is typed and not sent, by thread: a card closed by a click elsewhere keeps it. */
  drafts: Map<string, string>;
}) {
  const store = useTaskStore();
  const me = useStoreState((s) => (s.teamIds[boardId] ? (s.team?.info?.me?.id ?? null) : null));
  const key = thread?.root.id ?? NEW_THREAD;
  const [all, setAll] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  // Else the next keys would be the board's.
  const toReply = () =>
    card.current?.querySelector<HTMLElement>(":scope > div:last-child textarea")?.focus();
  const count = thread?.replies.length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: what was just said is in view
  useEffect(() => end.current?.scrollIntoView?.({ block: "nearest" }), [count]);

  const right = at.x + 40;
  const left = right + CARD_WIDTH + 8 <= size.w ? right : Math.max(8, at.x - CARD_WIDTH - 12);
  const top = Math.max(8, Math.min(at.y - 32, size.h - 220));
  const root = thread?.root;
  const resolved = !!root && root.resolved_at !== null;
  const replies = thread?.replies ?? [];
  const shown = all ? replies : replies.slice(-SHOWN_REPLIES);
  const own = (c: BoardComment) => c.author_id === me;
  // A viewer of the team resolves their own threads only (ADR 048).
  const viewing = useReadOnly(boardId);
  return (
    <section
      ref={card}
      aria-label={root ? "Thread" : "New comment"}
      className="absolute z-20 flex flex-col gap-2 rounded-xl border border-line-strong bg-overlay p-2.5 shadow-lg shadow-black/10"
      style={{ left, top, width: CARD_WIDTH, maxHeight: Math.max(200, size.h - top - 8) }}
    >
      {root && (
        <>
          <div className="flex items-center justify-end gap-0.5">
            {resolved && <span className="mr-auto pl-1 text-[12px] text-ink-3">Resolved</span>}
            {(!viewing || own(root)) && (
              <IconButton
                label={resolved ? "Reopen" : "Resolve"}
                onClick={() => {
                  void resolveThread(store, root.id, !resolved);
                  if (!resolved) onClose();
                }}
              >
                {resolved ? <RotateCcw size={15} /> : <Check size={15} />}
              </IconButton>
            )}
            <IconButton label="Close thread" onClick={onClose}>
              <X size={15} />
            </IconButton>
          </div>
          <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto overscroll-contain px-1">
            <Comment
              comment={root}
              own={own(root)}
              shade={shade(root)}
              first
              onDone={(deleted) => (deleted ? onClose() : toReply())}
            />
            {shown.length < replies.length && (
              <button
                type="button"
                className={cx("text-left text-[12px] text-ink-3 hover:text-ink", FOCUS)}
                onClick={() => setAll(true)}
              >
                Show {replies.length - shown.length} earlier
              </button>
            )}
            {shown.map((c) => (
              <Comment
                key={c.id}
                comment={c}
                own={own(c)}
                shade={shade(c)}
                first={false}
                onDone={toReply}
              />
            ))}
            <div ref={end} />
          </div>
        </>
      )}
      <Composer
        key={key}
        label={root ? "Reply" : "Comment"}
        placeholder={root ? "Reply…" : me ? "Comment… type @ to mention a teammate" : "Comment…"}
        send={root ? "Reply" : "Comment"}
        start={drafts.get(key) ?? ""}
        onDraft={(draft) => drafts.set(key, draft)}
        onEscape={onClose}
        onSend={async (body) => {
          const where = root ? { parent_id: root.id } : pin;
          const id = where && (await addBoardComment(store, boardId, where, body));
          if (id && !root) onStarted(id);
          return id;
        }}
      />
    </section>
  );
}

const ROW = 64;
const PANEL =
  "select-none rounded-xl border border-line-strong bg-overlay p-1 shadow-lg shadow-black/10";

/** The board's threads: open ones first, a click goes there. */
export function CommentsPanel({
  threads,
  open,
  resolved,
  current,
  onToggle,
  onResolved,
  onPick,
  shade,
}: {
  threads: Thread[];
  open: boolean;
  /** Resolved ones are shown, here and on the board. */
  resolved: boolean;
  current: string | null;
  onToggle(): void;
  onResolved(shown: boolean): void;
  onPick(thread: Thread): void;
  shade(comment: BoardComment): string;
}) {
  const unresolved = threads.filter((t) => t.root.resolved_at === null);
  const shown = resolved ? threads : unresolved;
  const list = useRef<HTMLDivElement>(null);
  const members = useStoreState((s) => s.members);
  const virtualizer = useVirtualizer({
    count: shown.length,
    getScrollElement: () => list.current,
    estimateSize: () => ROW,
    enabled: open,
    overscan: 6,
  });
  if (!threads.length) return null;
  if (!open) {
    return (
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onToggle}
        className={cx(
          PANEL,
          "flex h-9 items-center gap-2 px-3 text-[13px] text-ink-2 hover:text-ink",
          FOCUS,
        )}
      >
        <MessageCircle size={15} /> Comments{" "}
        <span className="text-ink-3 tabular-nums">{unresolved.length}</span>
      </button>
    );
  }
  let said: ReactNode = null;
  if (!shown.length) {
    said = <p className="px-2 py-3 text-center text-xs text-ink-3">No open comments.</p>;
  }
  return (
    <section aria-label="Comments" className={cx(PANEL, "w-72")}>
      <div className="flex items-center gap-1 pl-2">
        <h2 className="flex-1 text-[13px] font-medium text-ink-2">Comments</h2>
        <label className="flex items-center gap-1.5 text-[12px] text-ink-3">
          <input
            type="checkbox"
            checked={resolved}
            onChange={(e) => onResolved(e.target.checked)}
            className="accent-accent"
          />
          Resolved
        </label>
        <IconButton label="Close comments" onClick={onToggle}>
          <X size={15} />
        </IconButton>
      </div>
      {said}
      <div ref={list} className="max-h-[50vh] overflow-y-auto overscroll-contain">
        <ul className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const thread = shown[item.index];
            if (!thread) return null;
            const { root, replies } = thread;
            return (
              <li
                key={root.id}
                className="absolute inset-x-0"
                style={{ top: item.start, height: ROW }}
              >
                <button
                  type="button"
                  aria-current={root.id === current || undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onPick(thread)}
                  className={cx(
                    "flex h-full w-full flex-col justify-center rounded-lg px-2 text-left hover:bg-hover",
                    root.id === current && "bg-hover",
                    FOCUS,
                  )}
                >
                  <span className="flex w-full items-baseline gap-1.5 text-[12px] text-ink-3">
                    <span
                      className="size-2 shrink-0 self-center rounded-full"
                      style={{ background: shade(root) }}
                    />
                    <span className="min-w-0 truncate font-medium text-ink-2">
                      {root.author_id ? memberName(members, root.author_id) : "You"}
                    </span>
                    <span className="shrink-0">{formatAgo(thread.at)}</span>
                    <span className="ml-auto shrink-0">
                      {root.resolved_at !== null
                        ? "Resolved"
                        : replies.length
                          ? `${replies.length} ${replies.length === 1 ? "reply" : "replies"}`
                          : ""}
                    </span>
                  </span>
                  <span className="w-full truncate text-[13px] text-ink">{root.body}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
