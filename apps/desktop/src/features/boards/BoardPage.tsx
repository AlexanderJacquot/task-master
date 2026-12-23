import { DropdownMenu } from "radix-ui";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { MoreIcon as MoreHorizontal } from "../../components/TaskIcons";
import {
  Button,
  Chip,
  cx,
  FOCUS,
  IconButton,
  MENU,
  MENU_ITEM,
  MENU_LABEL,
  MENU_SEPARATOR,
} from "../../components/ui";
import type { FilesApi } from "../../lib/api";
import { fileToBase64, formatSize, MAX_ATTACHMENT_BYTES, pastedName } from "../../lib/attachments";
import { boardTitle } from "../../lib/boards";
import { linkMarkdown } from "../../lib/notes";
import { initials, memberName } from "../../lib/team";
import { useLook } from "../../lib/theme";
import type { BoardBackground, BoardComment, BoardElement, StoredUpload } from "../../lib/types";
import { useRegionZoom, zoomOf } from "../../lib/zoom";
import { boardAttachment, createTask, taskDefaults, updateBoard } from "../../store/actions";
import { useApi, useStoreState, useTaskStore } from "../../store/context";
import { useReadOnly } from "../../store/readOnly";
import type { TaskStore } from "../../store/store";
import { FILE_DROP_EVENT, type FileDropDetail } from "../shell/useFileDrop";
import { isEditable } from "../shell/useShortcuts";
import { shareToTeam } from "../team/ShareHost";
import { ContextBar, PenBar, ToolBar, ZoomBar } from "./BoardTools";
import { CardPanel, type CardPick } from "./CardPanel";
import { CommentsPanel, NEW_THREAD, type OpenThread, ThreadCard } from "./Comments";
import { Cards } from "./cards";
import { heldCopy, holdCopy } from "./clipboard";
import { type Camera, toScreen, visibleRect } from "./engine/camera";
import { BoardController, type Pen, type PenTool, type Pointer } from "./engine/controller";
import { forgetLayouts, LABEL_WIDTH, textLayout } from "./engine/draw";
import { union } from "./engine/geometry";
import { drawOverlay } from "./engine/overlay";
import type { BoardTheme } from "./engine/palette";
import { drawPins, type PinFace } from "./engine/pins";
import { Scene } from "./engine/scene";
import type { Measure } from "./engine/text";
import { BoardView, type ViewState } from "./engine/view";
import type { ExportSource } from "./exportBoard";
import { FramesPanel } from "./FramesPanel";
import type { LiveHooks } from "./live";
import { MakeTasksDialog } from "./MakeTasksDialog";
import { OwnerChip } from "./OwnerChip";
import { type LiveCanvas, People } from "./People";
import { Pictures } from "./pictures";
import { memberShade } from "./shades";
import { addImages, storeWriter, syncScene } from "./source";
import { TaskMenus } from "./TaskMenus";
import { TextEditor } from "./TextEditor";
import { type Thread, threadsOf } from "./threads";

const CAMERA_KEY = (boardId: string) => `task-master.board-camera.${boardId}`;
/** Elements the off-screen list names at most. */
const LISTED = 100;
/** The list follows the view this long after it stops, and the camera is remembered. */
const LIST_MS = 250;
const SAVE_CAMERA_MS = 400;

function loadCamera(boardId: string): Camera | null {
  try {
    const saved = JSON.parse(localStorage.getItem(CAMERA_KEY(boardId)) ?? "null") as Camera | null;
    const ok = saved && [saved.x, saved.y, saved.zoom].every(Number.isFinite) && saved.zoom > 0;
    return ok ? saved : null;
  } catch {
    return null;
  }
}

function saveCamera(boardId: string, { x, y, zoom }: Camera) {
  try {
    localStorage.setItem(CAMERA_KEY(boardId), JSON.stringify({ x, y, zoom }));
  } catch {
    // Not remembered; the board opens showing everything.
  }
}

const SNAP_KEY = "task-master.board-snap";

function loadSnap(): boolean {
  try {
    return localStorage.getItem(SNAP_KEY) === "true";
  } catch {
    return false;
  }
}

const PENS_KEY = "task-master.board-pens";

function loadPens(board: BoardController) {
  try {
    const saved = JSON.parse(localStorage.getItem(PENS_KEY) ?? "null") as Partial<
      Record<PenTool, Pen>
    > | null;
    for (const tool of ["pen", "highlighter"] as const) {
      const pen = saved?.[tool];
      if (pen && typeof pen.color === "string" && pen.width > 0) board.pens[tool] = pen;
    }
  } catch {
    // The pens it starts with.
  }
}

const ExportDialog = lazy(() => import("./ExportDialog"));
const ShareLinkDialog = lazy(() => import("./ShareLinkDialog"));

/** Pins of one's own boards. */
const PERSONAL_PIN = "#2563eb";

/** The size of an image whose header did not say (an SVG). */
const DEFAULT_IMAGE = { w: 320, h: 240 };

/** The theme the app is drawn in, followed as it changes. */
function useBoardTheme(): BoardTheme {
  const look = useLook((s) => s.look);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const root = document.documentElement;
    const read = () => setDark(root.classList.contains("dark"));
    const observer = new MutationObserver(read);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    read();
    return () => observer.disconnect();
  }, []);
  if (dark) return "dark";
  return look === "medieval" ? "parchment" : "light";
}

/** Measures text on a canvas of its own, remembering widths per font. */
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

/** Where the page leads. From the route: a router hook in here splits the startup chunk. */
export interface BoardNav {
  duplicate(): void;
  saveAsTemplate(): void;
  /** Makes a board from this template. */
  useTemplate(): void;
  openTask(id: string): void;
  openNote(id: string): void;
  openProject(id: string): void;
  openEpic(id: string): void;
}

/** `/board/$boardId` (ADR 043): the canvas with its tools. Loaded when a board opens. */
export default function BoardPage({
  boardId,
  element,
  thread,
  nav,
}: {
  boardId: string;
  element?: string;
  /** A thread to open. */
  thread?: string;
  nav: BoardNav;
}) {
  const store = useTaskStore();
  const board = useStoreState((s) => s.boards[boardId]);
  const exists = board !== undefined;
  const [snapGrid, setSnapGrid] = useState(loadSnap);
  const liveApi = useApi().live;
  const team = useStoreState((s) => s.teamIds[boardId] === true);
  const [canvas, setCanvas] = useState<LiveCanvas | null>(null);
  const [exporting, setExporting] = useState(false);
  const [linking, setLinking] = useState(false);
  // A viewer of the team looks and comments (ADR 048).
  const readOnly = useReadOnly(boardId);
  const syncs = useApi().sync !== undefined && !readOnly;
  const shareable = useStoreState((s) => s.team !== null && !s.teamIds[boardId]);
  const status = useStoreState((s) => (s.board?.id === boardId ? s.board.status : "loading"));
  useEffect(() => {
    if (!exists) return;
    void store.getState().openBoard(boardId);
    return () => store.getState().closeBoard(boardId);
  }, [store, boardId, exists]);

  if (!board) return <p className="p-8 text-ink-3">Board not found. It may have been deleted.</p>;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4">
        <BoardTitle
          key={board.title}
          readOnly={readOnly}
          title={board.title}
          onRename={(title) => void updateBoard(store, boardId, [{ title }])}
        />
        <OwnerChip
          board={board}
          readOnly={readOnly}
          onOpen={({ kind, id }) =>
            kind === "task"
              ? nav.openTask(id)
              : kind === "epic"
                ? nav.openEpic(id)
                : nav.openProject(id)
          }
          onChange={(owner) => void updateBoard(store, boardId, [{ owner }])}
        />
        {board.is_template && (
          <>
            <Chip>Template</Chip>
            {!readOnly && (
              <Button size="sm" onClick={nav.useTemplate}>
                New board from it
              </Button>
            )}
          </>
        )}
        {readOnly && <Chip>View and comment</Chip>}
        {team && liveApi && canvas && status === "ready" && (
          <People boardId={boardId} canvas={canvas} api={liveApi} />
        )}
        <BoardMenu
          readOnly={readOnly}
          background={board.background}
          onBackground={(background) => void updateBoard(store, boardId, [{ background }])}
          snapGrid={snapGrid}
          onSnapGrid={(snap) => {
            setSnapGrid(snap);
            try {
              localStorage.setItem(SNAP_KEY, String(snap));
            } catch {
              // Kept until the board closes.
            }
          }}
          onDuplicate={nav.duplicate}
          template={board.is_template}
          onTemplate={() =>
            board.is_template
              ? void updateBoard(store, boardId, [{ is_template: false }])
              : nav.saveAsTemplate()
          }
          onCopyLink={() => void copyLink(store, boardId)}
          onExport={() => setExporting(true)}
          {...(shareable && { onShare: () => shareToTeam("board", boardId) })}
          {...(syncs && { onShareLink: () => setLinking(true) })}
        />
      </header>
      {linking && (
        <Suspense fallback={null}>
          <ShareLinkDialog
            boardId={boardId}
            title={boardTitle(board)}
            onClose={() => setLinking(false)}
          />
        </Suspense>
      )}
      {status === "ready" ? (
        <BoardCanvas
          boardId={boardId}
          background={board.background}
          snapGrid={snapGrid}
          label={boardTitle(board)}
          nav={nav}
          onCanvas={setCanvas}
          exporting={exporting}
          onExported={() => setExporting(false)}
          {...(element && { element })}
          {...(thread && { thread })}
        />
      ) : (
        <p className="p-8 text-ink-3">
          {status === "failed" ? "Could not read this board." : "Loading…"}
        </p>
      )}
    </div>
  );
}

function BoardTitle({
  title,
  readOnly,
  onRename,
}: {
  title: string;
  readOnly: boolean;
  onRename(title: string): void;
}) {
  const [draft, setDraft] = useState(title);
  const save = () => {
    if (draft.trim() !== title) onRename(draft);
  };
  return (
    <input
      value={draft}
      maxLength={300}
      aria-label="Board title"
      readOnly={readOnly}
      placeholder="Untitled board"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      className={cx("min-w-0 flex-1 rounded-md bg-transparent px-1 font-medium text-ink", FOCUS)}
    />
  );
}

const BACKGROUNDS: Array<{ value: BoardBackground; label: string }> = [
  { value: "dots", label: "Dots" },
  { value: "grid", label: "Grid" },
  { value: "none", label: "Plain" },
];

function BoardMenu({
  readOnly,
  background,
  onBackground,
  snapGrid,
  onSnapGrid,
  onDuplicate,
  template,
  onTemplate,
  onCopyLink,
  onExport,
  onShare,
  onShareLink,
}: {
  /** Only what changes nothing on the board. */
  readOnly: boolean;
  background: BoardBackground;
  onBackground(background: BoardBackground): void;
  snapGrid: boolean;
  onSnapGrid(snap: boolean): void;
  onDuplicate(): void;
  template: boolean;
  /** Saves it as a template, or makes a template a board again. */
  onTemplate(): void;
  onCopyLink(): void;
  onExport(): void;
  onShare?(): void;
  /** Share links on the sync server (ADR 046); absent without one. */
  onShareLink?(): void;
}) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <IconButton label="Board options">
          <MoreHorizontal size={16} />
        </IconButton>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className={cx(MENU, "min-w-40")}>
          {!readOnly && (
            <>
              <div className={MENU_LABEL}>Background</div>
              {BACKGROUNDS.map(({ value, label }) => (
                <DropdownMenu.Item
                  key={value}
                  className={MENU_ITEM}
                  disabled={value === background}
                  onSelect={() => onBackground(value)}
                >
                  {label}
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator className={MENU_SEPARATOR} />
              <DropdownMenu.CheckboxItem
                className={MENU_ITEM}
                checked={snapGrid}
                onCheckedChange={onSnapGrid}
              >
                <span className="w-3.5 text-accent">{snapGrid ? "✓" : ""}</span> Snap to grid
              </DropdownMenu.CheckboxItem>
              <DropdownMenu.Separator className={MENU_SEPARATOR} />
              <DropdownMenu.Item className={MENU_ITEM} onSelect={onDuplicate}>
                Duplicate board
              </DropdownMenu.Item>
              <DropdownMenu.Item className={MENU_ITEM} onSelect={onTemplate}>
                {template ? "Make it a board" : "Save as template"}
              </DropdownMenu.Item>
            </>
          )}
          <DropdownMenu.Item className={MENU_ITEM} onSelect={onCopyLink}>
            Copy link
          </DropdownMenu.Item>
          <DropdownMenu.Item className={MENU_ITEM} onSelect={onExport}>
            Export as an image…
          </DropdownMenu.Item>
          {onShare && (
            <DropdownMenu.Item className={MENU_ITEM} onSelect={onShare}>
              Share to team
            </DropdownMenu.Item>
          )}
          {onShareLink && (
            <DropdownMenu.Item className={MENU_ITEM} onSelect={onShareLink}>
              Share by link…
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function BoardCanvas({
  boardId,
  background,
  snapGrid,
  label,
  nav,
  onCanvas,
  exporting,
  onExported,
  element,
  thread: asked,
}: {
  boardId: string;
  background: BoardBackground;
  snapGrid: boolean;
  label: string;
  nav: BoardNav;
  /** For the live layer. Null when it closes. */
  onCanvas(canvas: LiveCanvas | null): void;
  /** The export dialog is open. */
  exporting: boolean;
  onExported(): void;
  /** Shown in the middle and selected. */
  element?: string;
  /** Opened, with its pin in the middle. */
  thread?: string;
}) {
  const store = useTaskStore();
  const boardRow = useStoreState((s) => s.boards[boardId]);
  const theme = useBoardTheme();
  const regionZoom = useRegionZoom();
  const host = useRef<HTMLDivElement>(null);
  const layers = useRef<Array<HTMLCanvasElement | null>>([]);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const liveApi = useApi().live;
  const team = useStoreState((s) => s.teamIds[boardId] === true);
  const live = useRef<LiveHooks | null>(null);
  const { measure, forget } = useMemo(makeMeasure, []);

  const { scene, board } = useMemo(() => {
    const made = new Scene();
    made.load(Object.values(store.getState().board_elements));
    const writer = storeWriter(store, boardId, made);
    const controller: BoardController = new BoardController(
      made,
      boardId,
      {
        ...writer,
        // The others go on seeing it where it was left until the change reaches them.
        add(elements) {
          live.current?.added(elements);
          writer.add(elements);
        },
        update(patches) {
          live.current?.updated(controller.preview.values(), patches);
          writer.update(patches);
        },
        remove(ids) {
          live.current?.removed(ids);
          writer.remove(ids);
        },
      },
      measure,
      () => changed.current(),
    );
    loadPens(controller);
    return { scene: made, board: controller };
  }, [store, boardId, measure]);
  board.snapGrid = snapGrid;
  const readOnly = useReadOnly(boardId);
  board.readOnly = readOnly;
  // Made a viewer with a pen in hand: it is put down.
  useEffect(() => {
    if (readOnly) board.setTool("select");
  }, [board, readOnly]);
  board.onOpen = (card) => {
    const s = store.getState();
    const id = card.ref_id ?? "";
    if (card.kind === "task" && s.tasks[id]) nav.openTask(id);
    else if (card.kind === "note" && s.notes[id]) nav.openNote(id);
  };
  const { threads, opened, shade, setOpened, drafts, commentsOpen, setCommentsOpen, ...comments } =
    useThreads(board, boardId, asked, () => changed.current());
  const cards = useMemo(() => new Cards(), []);
  const [panel, setPanel] = useState(false);
  const [making, setMaking] = useState<string[] | null>(null);

  const files = useApi().files;
  const filesRef = useRef(files);
  filesRef.current = files;
  const pictures = useRef<Pictures | null>(null);
  useEffect(() => {
    const made = new Pictures(
      (id) => (store.getState().attachments[id] && filesRef.current?.url(id)) || null,
      () => {
        view.current?.invalidate();
        changed.current();
      },
    );
    pictures.current = made;
    view.current?.invalidate();
    changed.current();
    return () => made.dispose();
  }, [store]);

  const exportSource = useMemo<ExportSource>(
    () => ({
      scene,
      context: { measure, card: (e) => cards.get(e, store.getState()) },
      file(id) {
        const mime = store.getState().attachments[id]?.mime;
        const url = mime && filesRef.current?.url(id);
        return url ? { url, mime } : null;
      },
    }),
    [scene, measure, cards, store],
  );

  /** Puts stored files on the board, as one step; what is no image is left out. */
  const placeImages = async (
    list: Array<() => Promise<StoredUpload>>,
    at?: { x: number; y: number },
  ) => {
    if (readOnly) return;
    const stored: StoredUpload[] = [];
    for (const put of list) {
      try {
        const upload = await put();
        if (upload.mime.startsWith("image/")) stored.push(upload);
        else store.setState({ lastError: `${upload.name} is not an image` });
      } catch (err) {
        store.setState({ lastError: err instanceof Error ? err.message : String(err) });
      }
    }
    if (!stored.length) return;
    const sizes = stored.map(({ width, height }) =>
      width && height ? { w: width, h: height } : DEFAULT_IMAGE,
    );
    const attachments = stored.map((upload) => boardAttachment(boardId, upload));
    const elements = board
      .imageElements(sizes, at)
      .map((e, i) => ({ ...e, ref_id: attachments[i]?.id ?? null }));
    addImages(store, boardId, scene, elements, attachments);
    board.setTool("select");
    board.select(elements.map((e) => e.id));
  };
  const placeRef = useRef(placeImages);
  placeRef.current = placeImages;

  const view = useRef<BoardView | null>(null);
  const dpr = useRef(1);
  const pending = useRef(0);
  const started = useRef(false);
  const saving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const draw = useRef(() => {});
  draw.current = () => {
    const top = layers.current[2]?.getContext("2d");
    if (!view.current || !top) return;
    const now = performance.now();
    live.current?.step(now);
    const hidden = live.current?.hidden(board.hidden) ?? board.hidden;
    const state: ViewState = {
      camera: board.camera,
      background,
      theme,
      measure,
      editing: board.editing?.id ?? null,
      card: (e) => cards.get(e, store.getState()),
      picture: (id, width) => pictures.current?.get(id, width * dpr.current) ?? null,
      ...(hidden.size > 0 && { hidden }),
    };
    view.current.render(state);
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--tm-accent");
    drawOverlay(top, board, state, dpr.current, accent.trim() || "#2563eb");
    const more = live.current?.draw(top, state, dpr.current, now);
    if (board.threads.length) {
      const pins = board.pins((id) => live.current?.moved(id));
      drawPins(top, pins, comments.face, board.camera, board.size, dpr.current);
    }
    if (more || board.laser.fade(now)) redraw.current();
  };
  /** Draws a frame; with `bars`, what follows the camera and the selection too. */
  const schedule = useRef((_bars: boolean) => {});
  const barsToo = useRef(false);
  schedule.current = (bars) => {
    barsToo.current ||= bars;
    if (pending.current) return;
    pending.current = requestAnimationFrame(() => {
      pending.current = 0;
      const both = barsToo.current;
      barsToo.current = false;
      draw.current();
      if (both) rerender();
    });
  };
  const redraw = useRef(() => schedule.current(false));
  useEffect(() => {
    onCanvas({ board, hooks: live, redraw: redraw.current });
    return () => onCanvas(null);
  }, [board, onCanvas]);
  const changed = useRef(() => {});
  const shownEditor = useRef<string | null>(null);
  changed.current = () => {
    // The editor opens within the event that asked for it: what is typed next is its.
    const id = board.editing?.id ?? null;
    if (id !== shownEditor.current) {
      shownEditor.current = id;
      rerender();
    }
    live.current?.touch();
    schedule.current(true);
    // Kept as it settles: closing the window runs no cleanup.
    clearTimeout(saving.current);
    saving.current = setTimeout(() => {
      if (started.current) saveCamera(boardId, board.camera);
    }, SAVE_CAMERA_MS);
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
      dpr.current = devicePixelRatio * regionZoom;
      view.current?.resize(size, dpr.current);
      if (top) {
        top.canvas.width = Math.round(size.w * dpr.current);
        top.canvas.height = Math.round(size.h * dpr.current);
      }
      board.size = size;
      if (!started.current) {
        started.current = true;
        const saved = loadCamera(boardId);
        if (saved) board.camera = saved;
        else board.fitAll();
      }
      draw.current();
      changed.current();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(pending.current);
      pending.current = 0;
      clearTimeout(saving.current);
      if (started.current) saveCamera(boardId, board.camera);
    };
  }, [scene, board, boardId, regionZoom]);

  // The tool keys work as soon as the board opens, also from a sidebar link.
  useEffect(() => host.current?.focus({ preventScroll: true }), []);

  useEffect(() => {
    if (element) board.reveal(element);
  }, [board, element]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: drawn again for these
  useEffect(() => changed.current(), [theme, background]);

  // The canvas measures and draws with the app's font: again once it is there.
  useEffect(() => {
    let live = true;
    const late = document.fonts?.check('20px "Inter Variable"') === false;
    void document.fonts?.ready.then(() => {
      if (!live) return;
      if (late) {
        forget();
        forgetLayouts(scene.all());
      }
      view.current?.invalidate();
      changed.current();
    });
    return () => {
      live = false;
    };
  }, [scene, forget]);

  // Cards show what their tasks and notes are now, wherever they were changed.
  useEffect(() => {
    let before = store.getState();
    return store.subscribe((s) => {
      const was = before;
      before = s;
      const same =
        s.tasks === was.tasks &&
        s.notes === was.notes &&
        s.statuses === was.statuses &&
        s.projects === was.projects &&
        s.members === was.members &&
        s.team === was.team &&
        s.board?.unknown === was.board?.unknown;
      if (same || !cards.changed(scene.cards(), s)) return;
      view.current?.invalidate();
      changed.current();
    });
  }, [store, scene, cards]);

  const addCard = (pick: CardPick, at?: [number, number]) => {
    const none = { button: 0, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
    const point = at && pointer({ ...none, clientX: at[0], clientY: at[1] });
    const e = board.cardElement(pick.kind, pick.id, point);
    storeWriter(store, boardId, scene).add([e]);
    board.setTool("select");
    board.select([e.id]);
    // A dragged row keeps no focus: the next Space would add it again.
    if (at) focusBoard();
  };
  const newTaskCard = (title: string) => {
    const s = store.getState();
    const e = board.cardElement("task", "");
    const { status_id: _, ...fields } = taskDefaults(store, boardId);
    const team = s.teamIds[boardId] === true;
    void createTask(
      store,
      { title, ...fields, ...(team && { space: "team" as const }) },
      { card: e },
    );
    board.setTool("select");
    board.select([e.id]);
  };

  // What the store changes (undo, a pull, the core's answer) shows on the board.
  useEffect(() => {
    let before = store.getState().board_elements;
    const take = () => {
      const s = store.getState();
      if (s.board?.id !== boardId || s.board_elements === before) return;
      const was = before;
      before = s.board_elements;
      if (syncScene(scene, was, before)) {
        board.prune();
        changed.current();
      }
    };
    take();
    return store.subscribe(take);
  }, [store, boardId, scene, board]);

  const pointer = (
    e: { clientX: number; clientY: number; button: number } & Modifiers & Partial<PenEvent>,
  ): Pointer => {
    const el = host.current as HTMLDivElement;
    const box = el.getBoundingClientRect();
    const zoom = zoomOf(el);
    return {
      x: (e.clientX - box.left) / zoom,
      y: (e.clientY - box.top) / zoom,
      button: e.button,
      shift: e.shiftKey,
      alt: e.altKey,
      mod: e.ctrlKey || e.metaKey,
      ...(e.pointerType === "pen" && e.pressure !== undefined && { pressure: e.pressure }),
    };
  };
  const pointerRef = useRef(pointer);
  pointerRef.current = pointer;

  // React's wheel listeners are passive: this one keeps the page from scrolling or zooming.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (e.target instanceof Element && e.target.closest("[role=toolbar],section")) return;
      e.preventDefault();
      const scale = e.deltaMode === 0 ? 1 : 32;
      const p = pointerRef.current(e);
      let [dx, dy] = [e.deltaX * scale, e.deltaY * scale];
      if (e.shiftKey && !dx) [dx, dy] = [dy, 0];
      board.wheel(p, dx, dy, e.ctrlKey || e.metaKey);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [board]);

  // Keys and the clipboard, unless a field or a dialog has them. Captured, so a key the
  // board uses does not also reach the app; after the G of a "G T" it is the app's.
  useEffect(() => {
    let lastG = 0;
    // Not in a field, a dialog, the sidebar, or the panel of a task opened beside the board.
    const mine = (target: EventTarget | null) =>
      !isEditable(target) &&
      (!(target instanceof Element) ||
        target === document.body ||
        host.current?.contains(target) === true);
    const down = (e: KeyboardEvent) => {
      // A text editor about to open takes what is typed, never the tools.
      if (!mine(e.target) || board.editing) return;
      if (e.key === "Escape" && closeThread.current()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      const sequence = Date.now() - lastG < 1000;
      lastG = plain && e.key.toLowerCase() === "g" ? Date.now() : 0;
      if (sequence && plain) return;
      // A focused button keeps Enter and Space.
      const button = e.target instanceof Element && e.target.closest("button,a");
      if (button && (e.key === "Enter" || e.key === " ")) return;
      const mod = e.ctrlKey || e.metaKey;
      const used = board.keyDown({ key: e.key, shift: e.shiftKey, alt: e.altKey, mod });
      // With nothing to delete too: macOS's web view goes back on a Backspace nobody took.
      if (used || e.key === "Backspace") {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const up = (e: KeyboardEvent) => board.keyUp(e.key);
    const blur = () => board.keyUp(" ");
    const copy = (e: ClipboardEvent) => {
      if (!mine(e.target) || !board.selection.size) return;
      e.clipboardData?.setData("text/plain", holdCopy(board.copied()));
      e.preventDefault();
      if (e.type === "cut") board.remove();
    };
    const paste = (e: ClipboardEvent) => {
      if (!mine(e.target)) return;
      const images = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      const api = filesRef.current;
      if (images.length && api) {
        e.preventDefault();
        void placeRef.current(images.map((file) => () => storePasted(api, file)));
        return;
      }
      const text = e.clipboardData?.getData("text/plain") ?? "";
      const held = heldCopy(text);
      if (held ? board.pasteHere(held) : board.pasteText(text)) e.preventDefault();
    };
    window.addEventListener("keydown", down, { capture: true });
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    document.addEventListener("copy", copy);
    document.addEventListener("cut", copy);
    document.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("keydown", down, { capture: true });
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      document.removeEventListener("copy", copy);
      document.removeEventListener("cut", copy);
      document.removeEventListener("paste", paste);
    };
  }, [board]);

  // Images dropped from the desktop.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const drop = (event: Event) => {
      const { paths, at } = (event as CustomEvent<FileDropDetail>).detail;
      const api = filesRef.current;
      if (!api) return;
      const none = { button: 0, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
      const point = at && pointerRef.current({ ...none, clientX: at[0], clientY: at[1] });
      void placeRef.current(
        paths.map((path) => () => api.storeFile(path)),
        point,
      );
    };
    el.addEventListener(FILE_DROP_EVENT, drop);
    return () => el.removeEventListener(FILE_DROP_EVENT, drop);
  }, []);

  const pickImages = async (api: FilesApi) => {
    try {
      const paths = await api.pickFiles();
      await placeImages(paths.map((path) => () => api.storeFile(path)));
    } catch (err) {
      store.setState({ lastError: err instanceof Error ? err.message : String(err) });
    }
  };

  /** The pointer that began a gesture: another finger or a palm does not join it. */
  const held = useRef<number | null>(null);
  const focusBoard = () => host.current?.focus({ preventScroll: true });
  const penTool = board.tool === "pen" || board.tool === "highlighter" ? board.tool : null;

  const closeThread = useRef<() => boolean>(() => false);
  closeThread.current = () => {
    if (!opened) return false;
    setOpened(null);
    return true;
  };
  const shown = opened && "id" in opened ? threads.find((t) => t.root.id === opened.id) : undefined;
  const place = shown?.root ?? (opened && "pin" in opened ? opened.pin : null);
  const pinned = place && board.threadAt(place, (id) => live.current?.moved(id));

  const edited = board.editing ? scene.get(board.editing.id) : undefined;
  // A connector's label is edited half way along it.
  const editing = edited?.kind === "connector" ? labelBox(edited, scene, measure) : edited;
  const selected = board.selected();
  const box = union(selected.map((e) => scene.boundsOf(e)));
  const showBar = box && !board.busy && !editing && !readOnly;
  const barAt = box && toScreen({ x: box.x + box.w / 2, y: box.y }, board.camera);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the canvas; its list is below
    <div
      ref={host}
      tabIndex={-1}
      data-file-drop
      className="relative min-h-0 flex-1 touch-none overflow-hidden outline-none"
      onPointerDown={(e) => {
        if (e.target instanceof HTMLCanvasElement) {
          // Ends an open edit, and takes the focus from whatever had it.
          e.currentTarget.focus({ preventScroll: true });
          e.preventDefault();
          if (board.busy) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          held.current = e.pointerId;
          // What is being written stays.
          if (opened && ("id" in opened || !drafts.get(NEW_THREAD)?.trim())) setOpened(null);
          board.pointerDown(pointer(e));
        }
      }}
      onPointerMove={(e) => {
        live.current?.pointAt(pointer(e));
        if (board.busy) {
          if (e.pointerId !== held.current) return;
          const all = e.nativeEvent.getCoalescedEvents?.() ?? [];
          board.pointerMove(pointer(e), all.map(pointer));
        } else if (e.target instanceof HTMLCanvasElement) {
          e.currentTarget.style.cursor = board.cursor(pointer(e));
          board.hover(pointer(e));
        }
      }}
      onPointerLeave={() => {
        live.current?.pointAt(null);
        board.leave();
      }}
      onPointerUp={(e) => {
        if (e.pointerId === held.current) board.pointerUp(pointer(e));
      }}
      onPointerCancel={(e) => {
        if (e.pointerId === held.current) board.cancel();
      }}
      onDoubleClick={(e) => {
        // The target is this box while it has the pointer captured.
        const here = e.target === e.currentTarget || e.target instanceof HTMLCanvasElement;
        if (here) board.doubleClick(pointer(e));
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
      <ToolBar
        tool={board.tool}
        readOnly={readOnly}
        laser={team && liveApi !== undefined}
        onTool={(tool) => board.setTool(tool)}
        cards={panel}
        onCards={readOnly ? undefined : () => setPanel(!panel)}
        onImage={files && !readOnly ? () => void pickImages(files) : undefined}
        onDone={focusBoard}
      />
      {penTool && (
        <PenBar
          tool={penTool}
          pen={board.pens[penTool]}
          theme={theme}
          onPen={(pen) => {
            board.pens[penTool] = pen;
            rerender();
            try {
              localStorage.setItem(PENS_KEY, JSON.stringify(board.pens));
            } catch {
              // Kept until the board closes.
            }
          }}
        />
      )}
      <ZoomBar
        zoom={board.camera.zoom}
        onZoom={(zoom) => board.zoomTo(zoom)}
        onFit={() => board.fitAll()}
      />
      {panel && !readOnly && (
        <CardPanel
          team={store.getState().teamIds[boardId] === true}
          projectId={boardRow?.project_id ?? null}
          onAdd={addCard}
          onNewTask={newTaskCard}
          onClose={() => {
            setPanel(false);
            focusBoard();
          }}
        />
      )}
      {exporting && (
        <Suspense fallback={null}>
          <ExportDialog
            title={label}
            source={exportSource}
            selection={board.selection}
            onClose={onExported}
          />
        </Suspense>
      )}
      {making && boardRow && (
        <MakeTasksDialog board={boardRow} elementIds={making} onClose={() => setMaking(null)} />
      )}
      <div className="pointer-events-none absolute top-3 right-3 z-10 flex flex-row-reverse items-start gap-2 *:pointer-events-auto">
        <FramesPanel board={board} scene={scene} />
        <CommentsPanel
          threads={threads}
          open={commentsOpen}
          resolved={comments.resolved}
          current={opened && "id" in opened ? opened.id : null}
          onToggle={() => setCommentsOpen(!commentsOpen)}
          onResolved={comments.setResolved}
          onPick={comments.go}
          shade={shade}
        />
      </div>
      {opened && pinned && (
        <ThreadCard
          key={"id" in opened ? opened.id : NEW_THREAD}
          boardId={boardId}
          thread={shown ?? null}
          pin={"pin" in opened ? opened.pin : null}
          at={toScreen(pinned, board.camera)}
          size={board.size}
          shade={shade}
          onStarted={comments.started}
          onClose={() => {
            setOpened(null);
            focusBoard();
          }}
          drafts={drafts}
        />
      )}
      {showBar && barAt && (
        <ContextBar
          board={board}
          selected={selected}
          theme={theme}
          top={Math.max(8, barAt.y - 84)}
          left={Math.min(Math.max(barAt.x, 220), Math.max(220, board.size.w - 220))}
          onDone={focusBoard}
          taskMenus={<TaskMenus selected={selected} onDone={focusBoard} />}
          onMakeTasks={setMaking}
          onComment={(e) => setOpened({ pin: { element_id: e.id, x: null, y: null } })}
          onCopyLink={(e) =>
            void copyLink(store, boardId, e, cards.get(e, store.getState())?.title)
          }
        />
      )}
      {editing && (
        <TextEditor
          key={editing.id}
          element={editing}
          camera={board.camera}
          theme={theme}
          measure={measure}
          onWrite={(text, done) => {
            // Blurred by switching boards or an edit that ended: nothing left to write to.
            if (board.editing?.id !== editing.id) return;
            board.writeText(text, done);
            if (done && document.activeElement === document.body) {
              host.current?.focus({ preventScroll: true });
            }
          }}
          onTab={() => board.nextSticky(editing.id)}
          onDraft={(text) => live.current?.typing(editing.id, text)}
        />
      )}
      <ElementList
        label={label}
        board={board}
        scene={scene}
        textOf={(e) => e.text ?? cards.get(e, store.getState())?.title ?? ""}
      />
    </div>
  );
}

/** The threads of the open board: which is open, which pins are shown and how they look. */
function useThreads(
  board: BoardController,
  boardId: string,
  asked: string | undefined,
  changed: () => void,
) {
  const all = useStoreState((s) => s.board_comments);
  const members = useStoreState((s) => s.members);
  const threads = useMemo(() => threadsOf(all), [all]);
  const [opened, open] = useState<OpenThread | null>(null);
  const [resolved, setResolved] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  /** What was typed and not sent, by thread. */
  const [drafts] = useState(() => new Map<string, string>());
  const setOpened = (next: OpenThread | null) => {
    if (opened && "pin" in opened) drafts.delete(NEW_THREAD);
    open(next);
  };
  const current = opened && "id" in opened ? opened.id : null;
  const shade = (c: BoardComment) =>
    c.author_id ? memberShade(members, c.author_id) : PERSONAL_PIN;
  const face = (id: string): PinFace => {
    const root = all[id];
    const name = root?.author_id ? memberName(members, root.author_id) : null;
    return {
      label: name ? initials(name) : "•",
      color: root ? shade(root) : PERSONAL_PIN,
      resolved: root?.resolved_at != null,
      open: id === current,
    };
  };
  // The latest ones on top.
  board.threads = useMemo(
    () =>
      threads
        .map((t) => t.root)
        .filter((c) => resolved || c.resolved_at === null || c.id === current)
        .sort((a, b) => a.created_at - b.created_at),
    [threads, resolved, current],
  );
  board.onThread = (id) => setOpened({ id });
  board.onComment = (pin) => setOpened({ pin });
  const changedRef = useRef(changed);
  changedRef.current = changed;
  // biome-ignore lint/correctness/useExhaustiveDependencies: drawn again for these
  useEffect(() => changedRef.current(), [all, resolved, opened, members]);
  // A thread deleted elsewhere closes.
  const gone = current !== null && !all[current];
  useEffect(() => {
    if (gone) open(null);
  }, [gone]);
  const go = ({ root }: Thread) => {
    board.showThread(root);
    setOpened({ id: root.id });
  };
  const first = asked ? all[asked] : undefined;
  const root = first?.parent_id ? all[first.parent_id] : first;
  const goRef = useRef(go);
  goRef.current = go;
  const askedRoot = root?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per board and thread asked for
  useEffect(() => {
    if (root) goRef.current({ root, replies: [], at: 0 });
  }, [boardId, askedRoot]);
  return {
    threads,
    opened,
    setOpened,
    /** A thread was started: shown, unless another one was opened meanwhile. */
    started: (id: string) => open((now) => (now && "pin" in now ? { id } : now)),
    drafts,
    commentsOpen,
    setCommentsOpen,
    resolved,
    setResolved,
    shade,
    face,
    go,
  };
}

/** Puts the markdown link to a board, or to an element of it, on the clipboard. */
async function copyLink(store: TaskStore, boardId: string, e?: BoardElement, card?: string) {
  const board = store.getState().boards[boardId];
  if (!board) return;
  const title = boardTitle(board);
  const label = (card ?? e?.text ?? "").trim().split("\n")[0]?.slice(0, 80);
  try {
    await navigator.clipboard.writeText(linkMarkdown("board", boardId, label || title, e?.id));
  } catch {
    store.setState({ lastError: "The link could not be copied" });
  }
}

interface PenEvent {
  pointerType: string;
  pressure: number;
}

/** Stores a pasted image. */
async function storePasted(api: FilesApi, file: File): Promise<StoredUpload> {
  if (file.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`The image is ${formatSize(file.size)}; files are limited to 50 MB`);
  }
  return api.storeData(pastedName(file), file.type, await fileToBase64(file));
}

/** A connector with the box its label is edited in. */
function labelBox(e: BoardElement, scene: Scene, measure: Measure): BoardElement {
  const { middle } = scene.routeOf(e);
  const h = Math.max(textLayout(e, measure).height, 24);
  return { ...e, x: middle.x - LABEL_WIDTH / 2, y: middle.y - h / 2, w: LABEL_WIDTH, h };
}

interface Modifiers {
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

const KIND_NAMES: Record<BoardElement["kind"], string> = {
  stroke: "Drawing",
  shape: "Shape",
  sticky: "Sticky note",
  text: "Text",
  frame: "Frame",
  image: "Image",
  connector: "Connector",
  task: "Task",
  note: "Note",
};

/** For keyboards and screen readers: the frames, then what is in view. */
function ElementList({
  label,
  board,
  scene,
  textOf,
}: {
  label: string;
  board: BoardController;
  scene: Scene;
  textOf(e: BoardElement): string;
}) {
  // Once things settle: not with every frame of a pan or a drag.
  const [shown, setShown] = useState<BoardElement[]>([]);
  const { camera, busy, size } = board;
  const { version } = scene;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when these change
  useEffect(() => {
    if (busy) return;
    const timer = setTimeout(() => {
      const inView = scene.inArea(visibleRect(camera, size));
      const frames = scene.all().filter((e) => e.kind === "frame");
      setShown([...frames, ...inView.filter((e) => e.kind !== "frame")].slice(0, LISTED));
    }, LIST_MS);
    return () => clearTimeout(timer);
  }, [scene, camera, size, busy, version]);
  return (
    <ul className="sr-only" aria-label={`On ${label}`}>
      {shown.map((e) => (
        <li key={e.id}>
          <button
            type="button"
            aria-pressed={board.selection.has(e.id)}
            onFocus={() => board.select([e.id])}
            onClick={() => board.reveal(e.id)}
          >
            {KIND_NAMES[e.kind]}
            {textOf(e) ? `: ${textOf(e).slice(0, 80)}` : ""}
          </button>
        </li>
      ))}
    </ul>
  );
}
