// A board opened from a share link (ADR 046): the app's engine and tools in a plain
// browser, on a phone as well as a desktop. Pinching zooms; with an edit link, the tools
// write through the server, without undo, comments, cards or images. The Frames panel
// (and ← and →) goes from one frame to the next, with either kind of link.

import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { cx } from "../components/ui";
import { ContextBar, PenBar, ToolBar, ZoomBar } from "../features/boards/BoardTools";
import { clampZoom, toScreen, toWorld } from "../features/boards/engine/camera";
import { BoardController, type Pointer, type Writer } from "../features/boards/engine/controller";
import { forgetLayouts, LABEL_WIDTH, textLayout } from "../features/boards/engine/draw";
import { type Point, union } from "../features/boards/engine/geometry";
import { drawOverlay } from "../features/boards/engine/overlay";
import type { BoardTheme } from "../features/boards/engine/palette";
import { Scene } from "../features/boards/engine/scene";
import type { Measure } from "../features/boards/engine/text";
import { BoardView, type ViewState } from "../features/boards/engine/view";
import { FramesPanel } from "../features/boards/FramesPanel";
import { Pictures } from "../features/boards/pictures";
import { TextEditor } from "../features/boards/TextEditor";
import { boardTitle } from "../lib/boards";
import type { BoardElement } from "../lib/types";
import { httpGuestApi, LinkClosed } from "./api";
import { GuestSession, messageOf } from "./session";

/** Follows the system's light or dark setting. */
function useTheme(): BoardTheme {
  const query = useMemo(() => window.matchMedia("(prefers-color-scheme: dark)"), []);
  const [dark, setDark] = useState(query.matches);
  useEffect(() => {
    const change = () => setDark(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, [query]);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  return dark ? "dark" : "light";
}

function makeMeasure(): { measure: Measure; forget(): void } {
  const g = document.createElement("canvas").getContext("2d");
  const widths = new Map<string, number>();
  const measure: Measure = (text, font) => {
    if (!g) return text.length * 8;
    const key = `${font}\n${text}`;
    let width = widths.get(key);
    if (width === undefined) {
      g.font = font;
      width = g.measureText(text).width;
      if (widths.size > 20_000) widths.clear();
      widths.set(key, width);
    }
    return width;
  };
  return { measure, forget: () => widths.clear() };
}

/** A connector's label is edited half way along it (as on the app's board page). */
function labelBox(e: BoardElement, scene: Scene, measure: Measure): BoardElement {
  const { middle } = scene.routeOf(e);
  const h = Math.max(textLayout(e, measure).height, 24);
  return { ...e, x: middle.x - LABEL_WIDTH / 2, y: middle.y - h / 2, w: LABEL_WIDTH, h };
}

const NO_WRITES: Writer = { add() {}, update() {}, remove() {} };
const coarse = () => window.matchMedia("(pointer: coarse)").matches;

type Status = { kind: "loading" } | { kind: "ready" } | { kind: "closed"; message: string };

export function GuestBoard({ token }: { token: string }) {
  const api = useMemo(() => httpGuestApi(token), [token]);
  const theme = useTheme();
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [notice, setNotice] = useState<string | null>(null);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const host = useRef<HTMLDivElement>(null);
  const layers = useRef<Array<HTMLCanvasElement | null>>([]);
  const view = useRef<BoardView | null>(null);
  const dpr = useRef(1);
  const pending = useRef(0);
  const started = useRef(false);
  const { measure, forget } = useMemo(makeMeasure, []);

  const changed = useRef(() => {});
  const { scene, session } = useMemo(() => {
    const made = new Scene();
    const s = new GuestSession(
      api,
      made,
      (what) => {
        if (what.cards) view.current?.invalidate();
        changed.current();
      },
      (message) => setNotice(message),
    );
    return { scene: made, session: s };
  }, [api]);

  // The writer follows the link's mode, which is known once the board is read.
  const writer = useRef<Writer>(NO_WRITES);
  const board = useMemo(
    () =>
      new BoardController(
        scene,
        "shared",
        {
          add: (e) => writer.current.add(e),
          update: (p) => writer.current.update(p),
          remove: (ids) => writer.current.remove(ids),
        },
        measure,
        () => changed.current(),
      ),
    [scene, measure],
  );
  const editable = status.kind === "ready" && session.mode === "edit";

  // Images: fetched with the token, shown from memory.
  const blobs = useRef(new Map<string, string | null>());
  const pictures = useMemo(
    () =>
      new Pictures(
        (id) => {
          const known = blobs.current.get(id);
          if (known !== undefined) return known;
          blobs.current.set(id, null);
          void api
            .file(id)
            .then((blob) => {
              blobs.current.set(id, URL.createObjectURL(blob));
              view.current?.invalidate();
              changed.current();
            })
            .catch(() => blobs.current.delete(id));
          return null;
        },
        () => {
          view.current?.invalidate();
          changed.current();
        },
      ),
    [api],
  );
  useEffect(
    () => () => {
      pictures.dispose();
      for (const url of blobs.current.values()) if (url) URL.revokeObjectURL(url);
    },
    [pictures],
  );

  // Read the board, then follow its changes.
  useEffect(() => {
    let live = true;
    session
      .load()
      .then(() => {
        if (!live) return;
        writer.current = session.mode === "edit" ? session.writer() : NO_WRITES;
        board.setTool(session.mode === "edit" && !coarse() ? "select" : "hand");
        document.title = `${boardTitle({ title: session.title })} · Task Master`;
        setStatus({ kind: "ready" });
        if (started.current) board.fitAll();
      })
      .catch((err) => {
        if (!live) return;
        setStatus({
          kind: "closed",
          message:
            err instanceof LinkClosed
              ? "This link was revoked or has expired."
              : `The board could not be opened: ${messageOf(err)}`,
        });
      });
    const stop = api.follow(
      (head) => void session.follow(head),
      () => setStatus({ kind: "closed", message: "This link was revoked or has expired." }),
    );
    return () => {
      live = false;
      stop();
    };
  }, [api, session, board]);

  const draw = () => {
    const top = layers.current[2]?.getContext("2d");
    if (!view.current || !top) return;
    const state: ViewState = {
      camera: board.camera,
      background: session.background,
      theme,
      measure,
      editing: board.editing?.id ?? null,
      card: (e) => session.card(e),
      picture: (id, width) => pictures.get(id, width * dpr.current),
      ...(board.hidden.size > 0 && { hidden: board.hidden }),
    };
    view.current.render(state);
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--tm-accent");
    drawOverlay(top, board, state, dpr.current, accent.trim() || "#2563eb");
  };
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const shownEditor = useRef<string | null>(null);
  changed.current = () => {
    const id = board.editing?.id ?? null;
    if (id !== shownEditor.current) shownEditor.current = id;
    if (pending.current) return;
    pending.current = requestAnimationFrame(() => {
      pending.current = 0;
      drawRef.current();
      rerender();
    });
  };

  // Layers and size.
  useLayoutEffect(() => {
    const el = host.current;
    const [bg, sc, top] = layers.current.map((c) => c?.getContext("2d") ?? null);
    if (!el) return;
    if (bg && sc) view.current = new BoardView(bg, sc, scene);
    const resize = () => {
      const size = { w: el.clientWidth, h: el.clientHeight };
      if (!size.w || !size.h) return;
      dpr.current = devicePixelRatio;
      view.current?.resize(size, dpr.current);
      if (top) {
        top.canvas.width = Math.round(size.w * dpr.current);
        top.canvas.height = Math.round(size.h * dpr.current);
      }
      board.size = size;
      if (!started.current) {
        started.current = true;
        board.fitAll();
      }
      drawRef.current();
      changed.current();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(pending.current);
      pending.current = 0;
    };
  }, [scene, board]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: drawn again for the theme
  useEffect(() => {
    view.current?.invalidate();
    changed.current();
  }, [theme]);

  // Measured with the page's font once it is there.
  useEffect(() => {
    let live = true;
    void document.fonts?.ready.then(() => {
      if (!live) return;
      forget();
      forgetLayouts(scene.all());
      view.current?.invalidate();
      changed.current();
    });
    return () => {
      live = false;
    };
  }, [scene, forget]);

  const pointer = (e: {
    clientX: number;
    clientY: number;
    button: number;
    shiftKey: boolean;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    pointerType?: string;
    pressure?: number;
  }): Pointer => {
    const box = (host.current as HTMLDivElement).getBoundingClientRect();
    return {
      x: e.clientX - box.left,
      y: e.clientY - box.top,
      button: e.button,
      shift: e.shiftKey,
      alt: e.altKey,
      mod: e.ctrlKey || e.metaKey,
      ...(e.pointerType === "pen" && e.pressure !== undefined && { pressure: e.pressure }),
    };
  };
  const pointerRef = useRef(pointer);
  pointerRef.current = pointer;

  // The wheel pans, and zooms with Ctrl (a trackpad's pinch).
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (e.target instanceof Element && e.target.closest("[role=toolbar],section")) return;
      e.preventDefault();
      const scale = e.deltaMode === 0 ? 1 : 32;
      board.wheel(
        pointerRef.current(e),
        e.deltaX * scale,
        e.deltaY * scale,
        e.ctrlKey || e.metaKey,
      );
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [board]);

  // Keys, on a computer: the tools' and the selection's, unless typing.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (board.editing || (e.target instanceof HTMLElement && e.target.isContentEditable)) return;
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
      const viewing = ["+", "-", "=", "0", "!", "ArrowLeft", "ArrowRight"];
      if (!editable && !viewing.includes(e.key)) return;
      const mod = e.ctrlKey || e.metaKey;
      // There is no undo here: the owner's app has it.
      if (mod && e.key.toLowerCase() === "z") return;
      if (board.keyDown({ key: e.key, shift: e.shiftKey, alt: e.altKey, mod })) e.preventDefault();
    };
    const up = (e: KeyboardEvent) => board.keyUp(e.key);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [board, editable]);

  // Two fingers pan and zoom, whatever the tool; one finger is the tool's.
  const touches = useRef(new Map<number, Point>());
  const pinch = useRef<{ dist: number; world: Point; zoom: number } | null>(null);
  const held = useRef<number | null>(null);
  const middle = () => {
    const [a, b] = [...touches.current.values()];
    if (!a || !b) return null;
    return {
      at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      dist: Math.hypot(a.x - b.x, a.y - b.y),
    };
  };

  if (status.kind === "closed") {
    return (
      <main className="flex h-dvh items-center justify-center bg-canvas p-8 text-center text-ink-2">
        <p>{status.message}</p>
      </main>
    );
  }

  const edited = board.editing ? scene.get(board.editing.id) : undefined;
  const editing = edited?.kind === "connector" ? labelBox(edited, scene, measure) : edited;
  const selected = editable ? board.selected() : [];
  const box = union(selected.map((e) => scene.boundsOf(e)));
  const barAt = box && toScreen({ x: box.x + box.w / 2, y: box.y }, board.camera);
  const penTool = board.tool === "pen" || board.tool === "highlighter" ? board.tool : null;
  return (
    <main className="flex h-dvh flex-col bg-canvas text-ink">
      <header className="flex h-11 shrink-0 items-center gap-2 border-line border-b px-3">
        <h1 className="min-w-0 flex-1 truncate font-medium">
          {status.kind === "ready" ? boardTitle({ title: session.title }) : "Loading…"}
        </h1>
        {status.kind === "ready" && (
          <span
            className={cx(
              "rounded-full px-2 py-0.5 text-[12px]",
              editable ? "bg-accent/15 text-accent" : "bg-hover text-ink-2",
            )}
          >
            {editable ? (session.saving ? "Saving…" : "Can edit") : "View only"}
          </span>
        )}
      </header>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the canvas */}
      <div
        ref={host}
        tabIndex={-1}
        className="relative min-h-0 flex-1 touch-none overflow-hidden outline-none"
        onPointerDown={(e) => {
          if (!(e.target instanceof HTMLCanvasElement)) return;
          e.preventDefault();
          e.currentTarget.focus({ preventScroll: true });
          if (e.pointerType === "touch") {
            const p = pointer(e);
            touches.current.set(e.pointerId, p);
            if (touches.current.size === 2) {
              // A second finger: whatever the first began is a pinch instead.
              if (board.busy) board.cancel();
              held.current = null;
              const m = middle();
              if (m) {
                pinch.current = {
                  dist: Math.max(1, m.dist),
                  world: toWorld(m.at, board.camera),
                  zoom: board.camera.zoom,
                };
              }
              return;
            }
            if (touches.current.size > 2) return;
          }
          if (board.busy) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          held.current = e.pointerId;
          board.pointerDown(pointer(e));
        }}
        onPointerMove={(e) => {
          if (e.pointerType === "touch" && touches.current.has(e.pointerId)) {
            touches.current.set(e.pointerId, pointer(e));
            const m = pinch.current && middle();
            if (pinch.current && m) {
              const zoom = clampZoom((pinch.current.zoom * m.dist) / pinch.current.dist);
              const { world } = pinch.current;
              board.setCamera({ x: world.x - m.at.x / zoom, y: world.y - m.at.y / zoom, zoom });
              return;
            }
          }
          if (board.busy) {
            if (e.pointerId !== held.current) return;
            const all = e.nativeEvent.getCoalescedEvents?.() ?? [];
            board.pointerMove(pointer(e), all.map(pointer));
          } else if (e.target instanceof HTMLCanvasElement && e.pointerType !== "touch") {
            e.currentTarget.style.cursor = board.cursor(pointer(e));
            board.hover(pointer(e));
          }
        }}
        onPointerUp={(e) => {
          touches.current.delete(e.pointerId);
          if (touches.current.size < 2) pinch.current = null;
          if (e.pointerId === held.current) {
            held.current = null;
            board.pointerUp(pointer(e));
          }
        }}
        onPointerCancel={(e) => {
          touches.current.delete(e.pointerId);
          if (touches.current.size < 2) pinch.current = null;
          if (e.pointerId === held.current) {
            held.current = null;
            board.cancel();
          }
        }}
        onPointerLeave={() => board.leave()}
        onDoubleClick={(e) => {
          const here = e.target === e.currentTarget || e.target instanceof HTMLCanvasElement;
          if (here && editable) board.doubleClick(pointer(e));
        }}
      >
        {["background", "elements", "interaction"].map((name, i) => (
          <canvas
            key={name}
            ref={(el) => {
              layers.current[i] = el;
            }}
            aria-hidden
            data-layer={name}
            className="absolute inset-0 size-full"
          />
        ))}
        {editable && (
          <ToolBar
            tool={board.tool}
            laser={false}
            comments={false}
            onTool={(tool) => board.setTool(tool)}
            onDone={() => host.current?.focus({ preventScroll: true })}
          />
        )}
        {editable && penTool && (
          <PenBar
            tool={penTool}
            pen={board.pens[penTool]}
            theme={theme}
            onPen={(pen) => {
              board.pens[penTool] = pen;
              rerender();
            }}
          />
        )}
        {status.kind === "ready" && (
          <div className="pointer-events-none absolute top-3 right-3 z-10 *:pointer-events-auto">
            <FramesPanel board={board} scene={scene} closeOnPick={coarse()} />
          </div>
        )}
        <ZoomBar
          zoom={board.camera.zoom}
          onZoom={(zoom) => board.zoomTo(zoom)}
          onFit={() => board.fitAll()}
        />
        {editable && box && barAt && !board.busy && !editing && (
          <ContextBar
            board={board}
            selected={selected}
            theme={theme}
            top={Math.max(8, barAt.y - 84)}
            left={Math.min(Math.max(barAt.x, 160), Math.max(160, board.size.w - 160))}
            onDone={() => host.current?.focus({ preventScroll: true })}
          />
        )}
        {editable && editing && (
          <TextEditor
            key={editing.id}
            element={editing}
            camera={board.camera}
            theme={theme}
            measure={measure}
            onWrite={(text, done) => {
              if (board.editing?.id !== editing.id) return;
              board.writeText(text, done);
            }}
            onTab={() => board.nextSticky(editing.id)}
          />
        )}
        {notice && (
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="absolute bottom-16 left-1/2 max-w-[90%] -translate-x-1/2 rounded-lg bg-overlay px-3 py-2 text-[13px] text-ink shadow-lg"
          >
            {notice}
          </button>
        )}
      </div>
    </main>
  );
}
