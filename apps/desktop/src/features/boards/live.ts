// The live layer of the open team board (ADR 043), between the engine and the server's relay.
// Loaded only when a team board opens.

import type { LiveApi } from "../../lib/api";
import type { BoardElement, LiveUpdateEvent } from "../../lib/types";
import { fitCamera, MAX_ZOOM, toWorld, visibleRect } from "./engine/camera";
import type { BoardController } from "./engine/controller";
import type { Point } from "./engine/geometry";
import { type ElementPatch, Others, Outbox } from "./engine/live";
import { drawOthers, type Face } from "./engine/liveOverlay";
import type { ViewState } from "./engine/view";

/** Between two batches: under the server's 15 per second. */
const SEND_MS = 72;
/** After one that did not get through. */
const RETRY_MS = 1000;
/** Everything is told again this often, in case something was lost. */
const AGAIN_MS = 5000;
/** How fast the view follows someone's. */
const FOLLOW_MS = 120;

/** What the board's page tells and asks; see `LiveBoard`. */
export interface LiveHooks {
  /** Something changed on this side. */
  touch(): void;
  /** Where the pointer is on the canvas, in screen px. */
  pointAt(at: Point | null): void;
  /** Written; `changed` has a gesture's elements as it left them. */
  updated(changed: Iterable<BoardElement>, patches: readonly ElementPatch[]): void;
  added(elements: readonly BoardElement[]): void;
  removed(ids: readonly string[]): void;
  /** The text typed so far in the element edited; null when the editor closes. */
  typing(id: string, text: string | null): void;
  /** An element as someone else is moving it. */
  moved(id: string): BoardElement | undefined;
  /** Before a frame is drawn. */
  step(now: number): void;
  /** What the scene leaves out: what this side and the others are changing. */
  hidden(own: ReadonlySet<string>): ReadonlySet<string>;
  /** Draws the others; whether another frame should follow. */
  draw(g: CanvasRenderingContext2D, state: ViewState, dpr: number, now: number): boolean;
}

export class LiveBoard implements LiveHooks {
  readonly others: Others;
  /** The peer whose view is followed. */
  following: string | null = null;
  private readonly outbox: Outbox;
  private at: Point | null = null;
  private draft: { id: string; text: string } | null = null;
  private me: string | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly repeat: ReturnType<typeof setInterval>;
  private waiting: ReturnType<typeof setTimeout> | undefined;
  private sending = false;
  private nextAt = 0;
  private stopped = false;
  private moving = false;
  private union: { own: ReadonlySet<string>; theirs: ReadonlySet<string>; both: Set<string> } = {
    own: new Set(),
    theirs: new Set(),
    both: new Set(),
  };
  /** Where following last put the camera: elsewhere, it was moved by hand. */
  private led: BoardController["camera"] | null = null;
  private lastStep = 0;

  constructor(
    private readonly board: BoardController,
    private readonly boardId: string,
    private readonly api: LiveApi,
    /** How a member is shown. */
    readonly face: (user: string) => Face,
    /** Draws a frame. */
    private readonly redraw: () => void,
    /** Who is here, or who is followed, changed. */
    private readonly onPeople: () => void,
  ) {
    this.others = new Others(board.scene, boardId);
    this.outbox = new Outbox(board.scene);
    this.repeat = setInterval(() => {
      this.outbox.again();
      this.touch();
    }, AGAIN_MS);
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.waiting);
    clearInterval(this.repeat);
  }

  receive(event: LiveUpdateEvent): void {
    if (this.stopped) return;
    if (event.type === "frames") {
      let frames: unknown;
      try {
        frames = JSON.parse(event.frames);
      } catch {
        return;
      }
      if (!Array.isArray(frames)) return;
      this.others.receive(event.peer, frames, performance.now());
      this.redraw();
      return;
    }
    const before = this.others.peers.size;
    if (event.type === "down") this.others.setRoster([], null);
    else {
      this.me = event.me;
      // Whoever comes is told everything.
      if (this.others.setRoster(event.peers, this.me)) this.outbox.again();
    }
    if (before && !this.others.peers.size) this.outbox.forget();
    if (this.following && !this.others.peers.has(this.following)) this.following = null;
    this.onPeople();
    this.redraw();
    this.touch();
  }

  // -------------------------------------------------------------------------------------
  // Sending

  touch(): void {
    if (this.stopped || this.sending || this.timer || !this.others.peers.size) return;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        void this.send();
      },
      Math.max(0, this.nextAt - performance.now()),
    );
  }

  private async send(): Promise<void> {
    if (this.stopped || !this.others.peers.size) return;
    const { board } = this;
    const now = performance.now();
    const frames = this.outbox.collect(
      {
        cursor: this.at && toWorld(this.at, board.camera),
        view: visibleRect(board.camera, board.size),
        selected: board.selected(),
        changing: board.changing(),
        ink: board.inkSoFar(),
        editing: board.editing?.id ?? null,
        draft: this.draft,
        laser: board.laser,
      },
      now,
    );
    this.nextAt = now + SEND_MS;
    if (frames.length) {
      this.sending = true;
      try {
        await this.api.send(this.boardId, JSON.stringify(frames));
      } catch {
        // Offline or too fast: the others see less, and later how things are then.
        this.nextAt = performance.now() + RETRY_MS;
        this.outbox.again();
      }
      this.sending = false;
      // What happened meanwhile.
      this.touch();
    } else if (this.outbox.pending) this.touch();
  }

  pointAt(at: Point | null): void {
    this.at = at;
    this.touch();
  }

  updated(changed: Iterable<BoardElement>, patches: readonly ElementPatch[]): void {
    if (this.others.peers.size) this.outbox.updated(changed, patches);
    this.touch();
  }

  added(elements: readonly BoardElement[]): void {
    // A stroke told while drawn is settled even with nobody left to tell.
    this.outbox.added(this.others.peers.size ? elements : []);
    this.touch();
  }

  removed(ids: readonly string[]): void {
    if (this.others.peers.size) this.outbox.removed(ids);
    this.touch();
  }

  typing(id: string, text: string | null): void {
    if (text === null) {
      if (this.draft?.id === id) this.draft = null;
    } else this.draft = { id, text };
    this.touch();
  }

  // -------------------------------------------------------------------------------------
  // Following

  /** Shows the part of the board someone looks at. */
  goTo(peer: string): void {
    const view = this.others.peers.get(peer)?.view;
    if (view) this.board.setCamera(fitCamera(view, this.board.size, 0, MAX_ZOOM));
  }

  follow(peer: string | null): void {
    this.following = peer;
    this.led = null;
    this.onPeople();
    this.redraw();
  }

  private lead(passed: number): boolean {
    const view = this.following && this.others.peers.get(this.following)?.view;
    if (!view) return false;
    const { board } = this;
    if (this.led && this.led !== board.camera) {
      this.follow(null);
      return false;
    }
    const from = board.camera;
    const to = fitCamera(view, board.size, 0, MAX_ZOOM);
    const close =
      Math.abs(from.zoom / to.zoom - 1) < 0.002 &&
      Math.hypot(from.x - to.x, from.y - to.y) * to.zoom < 0.5;
    this.led = from;
    if (close) return false;
    const part = 1 - Math.exp(-passed / FOLLOW_MS);
    // By the middle of the view, so zooming does not swing it.
    const middle = (c: typeof to) => ({
      x: c.x + board.size.w / 2 / c.zoom,
      y: c.y + board.size.h / 2 / c.zoom,
    });
    const [a, b] = [middle(from), middle(to)];
    const zoom = from.zoom * (to.zoom / from.zoom) ** part;
    this.led = {
      x: a.x + (b.x - a.x) * part - board.size.w / 2 / zoom,
      y: a.y + (b.y - a.y) * part - board.size.h / 2 / zoom,
      zoom,
    };
    board.setCamera(this.led);
    return true;
  }

  // -------------------------------------------------------------------------------------
  // Drawing

  step(now: number): void {
    const passed = Math.min(50, Math.max(0, now - this.lastStep));
    this.lastStep = now;
    this.moving = this.others.step(now);
    if (this.lead(passed)) this.moving = true;
    // What was written but does not arrive is let go of, though nothing else moves.
    if (this.others.waiting && !this.waiting) {
      this.waiting = setTimeout(() => {
        this.waiting = undefined;
        this.redraw();
      }, 1000);
    }
  }

  moved(id: string): BoardElement | undefined {
    return this.others.moved.get(id);
  }

  hidden(own: ReadonlySet<string>): ReadonlySet<string> {
    const theirs = this.others.hidden;
    if (!theirs.size) return own;
    if (!own.size) return theirs;
    // The same set while neither changes: another one draws the whole scene again.
    if (this.union.own !== own || this.union.theirs !== theirs) {
      this.union = { own, theirs, both: new Set([...own, ...theirs]) };
    }
    return this.union.both;
  }

  draw(g: CanvasRenderingContext2D, state: ViewState, dpr: number, now: number): boolean {
    if (this.others.peers.size || this.others.hidden.size || this.others.strokes.size) {
      drawOthers(g, this.others, this.board, state, dpr, (p) => this.face(p.user), now);
    }
    return this.moving;
  }
}
