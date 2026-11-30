import type { BoardComment } from "../../lib/types";

/** A thread on the open board. */
export interface Thread {
  root: BoardComment;
  /** Oldest first. */
  replies: BoardComment[];
  /** When something was last said. */
  at: number;
}

/** The threads, open ones first, the latest first. Replies without their thread are left out. */
export function threadsOf(comments: Record<string, BoardComment>): Thread[] {
  const threads = new Map<string, Thread>();
  const all = Object.values(comments).sort(
    (a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1),
  );
  for (const root of all) {
    if (!root.parent_id) threads.set(root.id, { root, replies: [], at: root.created_at });
  }
  for (const reply of all) {
    const thread = reply.parent_id ? threads.get(reply.parent_id) : undefined;
    if (!thread) continue;
    thread.replies.push(reply);
    thread.at = reply.created_at;
  }
  const open = (t: Thread) => t.root.resolved_at === null;
  return [...threads.values()].sort((a, b) =>
    open(a) !== open(b) ? (open(a) ? -1 : 1) : b.at - a.at || (a.root.id < b.root.id ? 1 : -1),
  );
}
