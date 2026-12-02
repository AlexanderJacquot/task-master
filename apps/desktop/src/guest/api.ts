// What a shared board's page asks of the sync server (ADR 046), with the link's token. The
// types mirror the core's (`crates/core/src/boards/guest.rs`): this page is no Tauri app,
// so they are not in the generated bindings.

import type { BoardBackground, BoardElement, ElementChange, NewBoardElement } from "../lib/types";

export type ShareMode = "view" | "edit";

export interface GuestCard {
  ref_id: string;
  title: string;
  text: string;
  meta: string;
  late: boolean;
  color: string | null;
  done: boolean;
  missing: boolean;
}

export interface GuestBoard {
  board_id: string;
  title: string;
  background: BoardBackground;
  mode: ShareMode;
  elements: BoardElement[];
  cards: GuestCard[];
  head: number;
}

export type GuestCommand =
  | { op: "add"; elements: NewBoardElement[] }
  | { op: "update"; updates: Array<{ id: string; changes: ElementChange[] }> }
  | { op: "delete"; ids: string[] };

export interface GuestApi {
  /** The whole board, or with `after` what changed since that head. */
  board(after?: number): Promise<GuestBoard>;
  /** Runs the writes together; answers what changed since they began. */
  write(commands: GuestCommand[]): Promise<GuestBoard>;
}

/** The server refused the link itself: revoked, expired, or never one. */
export class LinkClosed extends Error {}

/** A request the server answered with an error. */
export class Refused extends Error {}

async function answer<T>(resp: Response): Promise<T> {
  if (resp.ok) return (await resp.json()) as T;
  let message = `${resp.status} ${resp.statusText}`;
  try {
    const body = (await resp.json()) as { error?: string };
    if (body.error) message = body.error;
  } catch {
    // Not JSON: the status says it.
  }
  if (resp.status === 401) throw new LinkClosed(message);
  throw new Refused(message);
}

export function httpGuestApi(
  token: string,
  base = "",
): GuestApi & {
  file(id: string): Promise<Blob>;
  follow(onHead: (head: number) => void, onClosed: (why: string) => void): () => void;
} {
  const headers = { authorization: `Bearer ${token}` };
  return {
    async board(after) {
      const query = after === undefined ? "" : `?after=${after}`;
      return answer(await fetch(`${base}/share/board${query}`, { headers }));
    },
    async write(commands) {
      return answer(
        await fetch(`${base}/share/board/execute`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ commands }),
        }),
      );
    },
    async file(id) {
      const resp = await fetch(`${base}/share/board/files/${encodeURIComponent(id)}`, {
        headers,
      });
      if (!resp.ok) throw new Refused(`image ${id}: ${resp.status}`);
      return resp.blob();
    },
    /**
     * Reads the server's announcements of new heads until stopped; reconnects after a lost
     * connection, sooner at first. EventSource cannot send the token: a fetch reads the
     * stream.
     */
    follow(onHead, onClosed) {
      let stopped = false;
      let controller: AbortController | null = null;
      let wait = 1000;
      const run = async () => {
        while (!stopped) {
          controller = new AbortController();
          try {
            const resp = await fetch(`${base}/share/board/events`, {
              headers,
              signal: controller.signal,
            });
            if (resp.status === 401) {
              await answer(resp).catch((err: Error) => onClosed(err.message));
              return;
            }
            if (!resp.ok || !resp.body) throw new Error(`events: ${resp.status}`);
            wait = 1000;
            await readEvents(resp.body, onHead);
          } catch {
            if (stopped) return;
          }
          // The stream ended (a restart, a dropped connection, a revoked link): again.
          await new Promise((done) => setTimeout(done, wait));
          wait = Math.min(wait * 2, 30_000);
        }
      };
      void run();
      return () => {
        stopped = true;
        controller?.abort();
      };
    },
  };
}

/** Calls `onHead` with each `head` event's number of a server-sent-events body. */
export async function readEvents(
  body: ReadableStream<Uint8Array>,
  onHead: (head: number) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, "\n");
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end < 0) break;
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      let event = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      const head = Number(data);
      if (event === "head" && Number.isFinite(head)) onHead(head);
    }
  }
}
