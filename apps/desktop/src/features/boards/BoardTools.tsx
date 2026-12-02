import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceBetween,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceBetween,
  Bold,
  Circle,
  Diamond,
  Eraser,
  Frame,
  Hand,
  Highlighter,
  ImagePlus,
  Layers,
  Link as LinkIcon,
  ListChecks,
  Lock,
  LockOpen,
  Maximize,
  MessageCircle,
  Minus,
  MousePointer2,
  Pen,
  Pencil,
  Plus,
  RectangleHorizontal,
  Slash,
  Spline,
  Square,
  SquareArrowOutUpRight,
  SquareCheck,
  StickyNote,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignStart,
  Trash2,
  Triangle,
  Type,
  Wand,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { type ReactNode, useState } from "react";
import { cx, Dot, FOCUS, MENU, MENU_ITEM, MENU_LABEL, MENU_SEPARATOR } from "../../components/ui";
import { isTeamTask, memberName } from "../../lib/team";
import type { BoardElement, Task, TextAlign } from "../../lib/types";
import { updateTasks } from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";
import {
  type BoardController,
  canBecomeTask,
  hasText,
  isCard,
  isLine,
  isShape,
  type Pen as PenStyle,
  type PenTool,
  type Tool,
} from "./engine/controller";
import type { Alignment, Stacking } from "./engine/gestures";
import { type BoardTheme, COLORS, color } from "./engine/palette";
import { type ElementStyle, styleOf, styleWith } from "./engine/style";

type ToolItem = { tool: Tool; label: string; keys?: string; icon: ReactNode };

const TOOLS: ToolItem[] = [
  { tool: "select", label: "Select", keys: "V", icon: <MousePointer2 size={17} /> },
  { tool: "hand", label: "Move the view", keys: "H", icon: <Hand size={17} /> },
  { tool: "pen", label: "Pen", keys: "P", icon: <Pen size={17} /> },
  { tool: "highlighter", label: "Highlighter", keys: "M", icon: <Highlighter size={17} /> },
  { tool: "eraser", label: "Eraser", keys: "E", icon: <Eraser size={17} /> },
  { tool: "sticky", label: "Sticky note", keys: "S", icon: <StickyNote size={17} /> },
  { tool: "text", label: "Text", keys: "T", icon: <Type size={17} /> },
];

const SHAPES: ToolItem[] = [
  { tool: "rect", label: "Rectangle", keys: "R", icon: <RectangleHorizontal size={17} /> },
  { tool: "round", label: "Rounded rectangle", icon: <Square size={17} /> },
  { tool: "ellipse", label: "Ellipse", keys: "O", icon: <Circle size={17} /> },
  { tool: "diamond", label: "Diamond", keys: "D", icon: <Diamond size={17} /> },
  { tool: "triangle", label: "Triangle", icon: <Triangle size={17} /> },
  { tool: "line", label: "Line", keys: "L", icon: <Slash size={17} /> },
];

const LAST_TOOLS: ToolItem[] = [
  { tool: "connector", label: "Connector", keys: "C", icon: <Spline size={17} /> },
  { tool: "frame", label: "Frame", keys: "F", icon: <Frame size={17} /> },
];

const COMMENT_TOOL: ToolItem = {
  tool: "comment",
  label: "Comment",
  keys: "K",
  icon: <MessageCircle size={17} />,
};

const LASER_TOOL: ToolItem = {
  tool: "laser",
  label: "Laser pointer",
  keys: "X",
  icon: <Wand size={17} />,
};

const BAR =
  "absolute z-10 flex gap-0.5 select-none rounded-xl border border-line-strong bg-overlay p-1 shadow-lg shadow-black/10";

function ToolButton({
  label,
  keys,
  pressed,
  onClick,
  children,
}: {
  label: string;
  keys?: string | undefined;
  pressed?: boolean;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={keys ? `${label} (${keys})` : label}
      // The canvas keeps the keyboard, and an open text editor its focus until it is done.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cx(
        "inline-flex size-8 items-center justify-center rounded-lg",
        pressed ? "bg-accent text-accent-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
        FOCUS,
      )}
    >
      {children}
    </button>
  );
}

export function ToolBar({
  tool,
  onTool,
  laser,
  cards,
  onCards,
  onImage,
  onDone,
}: {
  tool: Tool;
  onTool(tool: Tool): void;
  /** Others may be there to see it. */
  laser: boolean;
  /** The task and note search is open. */
  cards: boolean;
  onCards(): void;
  /** Asks for image files; absent where there are none (a plain browser). */
  onImage?: (() => void) | undefined;
  onDone(): void;
}) {
  const [shape, setShape] = useState<Tool>("rect");
  // The button shows the shape drawn last.
  const shown = SHAPES.find((s) => s.tool === (isShape(tool) ? tool : shape)) ?? SHAPES[0];
  const button = (t: ToolItem) => (
    <ToolButton
      key={t.tool}
      label={t.label}
      keys={t.keys}
      pressed={tool === t.tool}
      onClick={() => onTool(t.tool)}
    >
      {t.icon}
    </ToolButton>
  );
  return (
    <div
      role="toolbar"
      aria-label="Board tools"
      aria-orientation="vertical"
      className={cx(BAR, "top-1/2 left-3 -translate-y-1/2 flex-col")}
    >
      {TOOLS.map(button)}
      <BarMenu
        label="Shapes"
        side="right"
        onDone={onDone}
        className="min-w-44"
        pressed={isShape(tool)}
        trigger={shown?.icon}
      >
        {SHAPES.map((s) => (
          <DropdownMenu.Item
            key={s.tool}
            className={MENU_ITEM}
            onSelect={() => {
              setShape(s.tool);
              onTool(s.tool);
            }}
          >
            {s.icon} <span className="flex-1">{s.label}</span>
            {s.keys && <span className="text-[11.5px] text-ink-3">{s.keys}</span>}
          </DropdownMenu.Item>
        ))}
      </BarMenu>
      {LAST_TOOLS.map(button)}
      {laser && button(LASER_TOOL)}
      {button(COMMENT_TOOL)}
      <ToolButton label="Task or note" pressed={cards} onClick={onCards}>
        <SquareCheck size={17} />
      </ToolButton>
      {onImage && (
        <ToolButton label="Image" onClick={onImage}>
          <ImagePlus size={17} />
        </ToolButton>
      )}
    </div>
  );
}

export function ZoomBar({
  zoom,
  onZoom,
  onFit,
}: {
  zoom: number;
  onZoom(zoom: number): void;
  onFit(): void;
}) {
  return (
    <div role="toolbar" aria-label="Zoom" className={cx(BAR, "right-3 bottom-3 items-center")}>
      <ToolButton label="Zoom out" keys="Ctrl+-" onClick={() => onZoom(zoom / 1.25)}>
        <Minus size={16} />
      </ToolButton>
      <button
        type="button"
        title="Zoom to 100%"
        onClick={() => onZoom(1)}
        className={cx(
          "w-12 rounded-lg py-1 text-[12.5px] text-ink-2 tabular-nums hover:bg-hover",
          FOCUS,
        )}
      >
        {Math.round(zoom * 100)}%
      </button>
      <ToolButton label="Zoom in" keys="Ctrl++" onClick={() => onZoom(zoom * 1.25)}>
        <Plus size={16} />
      </ToolButton>
      <ToolButton label="Show everything" keys="Shift+1" onClick={onFit}>
        <Maximize size={15} />
      </ToolButton>
    </div>
  );
}

const SIZES = [12, 16, 20, 24, 32, 48, 72];
const WIDTHS = [1, 2, 4, 8];
const PEN_WIDTHS: Record<PenTool, number[]> = { pen: [2, 3, 6, 12], highlighter: [12, 20, 32] };

/** What an element's colours are for. */
const filled = (e: BoardElement) =>
  e.kind === "sticky" || e.kind === "frame" || (e.kind === "shape" && !isLine(e));
const lined = (e: BoardElement) =>
  e.kind === "shape" || e.kind === "frame" || e.kind === "connector";
const stroked = (e: BoardElement) => lined(e) || e.kind === "stroke";
const inked = (e: BoardElement) => stroked(e) || e.kind === "text";
/** Only stickies are always filled. */
const fillable = (e: BoardElement) => filled(e) && e.kind !== "sticky";

/** The value all of them share, or undefined. */
function shared<T>(list: BoardElement[], read: (e: BoardElement) => T): T | undefined {
  const [first] = list;
  if (!first) return undefined;
  const value = read(first);
  return list.every((e) => read(e) === value) ? value : undefined;
}

/** What the pen draws with, while it is the tool. */
export function PenBar({
  tool,
  pen,
  theme,
  onPen,
}: {
  tool: PenTool;
  pen: PenStyle;
  theme: BoardTheme;
  onPen(pen: PenStyle): void;
}) {
  const role = tool === "highlighter" ? "highlight" : "stroke";
  return (
    <div
      role="toolbar"
      aria-label={tool === "pen" ? "Pen" : "Highlighter"}
      className={cx(BAR, "top-3 left-1/2 -translate-x-1/2 items-center")}
    >
      {COLORS.filter((key) => tool === "pen" || (key !== "ink" && key !== "white")).map((key) => (
        <button
          key={key}
          type="button"
          aria-label={`Colour ${key}`}
          title={key}
          aria-pressed={pen.color === key}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPen({ ...pen, color: key })}
          className={cx(
            "flex size-7 items-center justify-center rounded-lg hover:bg-hover",
            pen.color === key && "ring-2 ring-accent",
            FOCUS,
          )}
        >
          <span className={SWATCH} style={{ background: color(key, role, theme) ?? undefined }} />
        </button>
      ))}
      <span className="mx-1 h-5 w-px bg-line" />
      {PEN_WIDTHS[tool].map((width) => (
        <ToolButton
          key={width}
          label={`Width ${width}`}
          pressed={pen.width === width}
          onClick={() => onPen({ ...pen, width })}
        >
          <span
            className="rounded-full bg-current"
            style={{ width: Math.min(20, width + 1), height: Math.min(20, width + 1) }}
          />
        </ToolButton>
      ))}
    </div>
  );
}

/** A button of the bar that opens a menu; closing it gives the keyboard back to the board. */
function BarMenu({
  label,
  trigger,
  onDone,
  side = "bottom",
  pressed = false,
  className,
  children,
}: {
  label: string;
  trigger: ReactNode;
  onDone(): void;
  side?: "bottom" | "right";
  pressed?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        aria-label={label}
        title={label}
        className={cx(
          "inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg px-1.5",
          pressed
            ? "bg-accent text-accent-ink"
            : "text-ink-2 hover:bg-hover hover:text-ink data-[state=open]:bg-hover",
          FOCUS,
        )}
      >
        {trigger}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side={side}
          sideOffset={8}
          collisionPadding={12}
          className={cx(MENU, className)}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            onDone();
          }}
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const SWATCH = "size-5 rounded-full border border-line-strong";

function Colors({
  paint,
  theme,
  current,
  none,
  onPick,
}: {
  paint: "fill" | "stroke";
  theme: BoardTheme;
  current: string | null | undefined;
  /** Offers no colour too. */
  none: boolean;
  onPick(color: string | null): void;
}) {
  return (
    <div className="grid grid-cols-5 gap-1 p-1">
      {COLORS.map((key) => (
        <DropdownMenu.Item
          key={key}
          aria-label={key}
          title={key}
          onSelect={() => onPick(key)}
          className={cx(
            "flex size-7 items-center justify-center rounded-lg outline-none data-highlighted:bg-hover",
            current === key && "ring-2 ring-accent",
          )}
        >
          <span className={SWATCH} style={{ background: color(key, paint, theme) ?? undefined }} />
        </DropdownMenu.Item>
      ))}
      {none && (
        <DropdownMenu.Item
          className={cx(MENU_ITEM, "col-span-5 justify-center")}
          onSelect={() => onPick(null)}
        >
          No fill
        </DropdownMenu.Item>
      )}
    </div>
  );
}

const TEXT_ALIGNS: Array<{ value: TextAlign; label: string; icon: ReactNode }> = [
  { value: "left", label: "Left", icon: <TextAlignStart size={15} /> },
  { value: "center", label: "Centre", icon: <TextAlignCenter size={15} /> },
  { value: "right", label: "Right", icon: <TextAlignEnd size={15} /> },
];

const PATHS: Array<{ path: NonNullable<ElementStyle["path"]>; label: string }> = [
  { path: "straight", label: "Straight" },
  { path: "elbow", label: "Elbow" },
  { path: "curve", label: "Curved" },
];

const ALIGNMENTS: Array<{ how: Alignment; label: string; icon: ReactNode }> = [
  { how: "left", label: "Align left", icon: <AlignStartVertical size={15} /> },
  { how: "center", label: "Align centres across", icon: <AlignCenterVertical size={15} /> },
  { how: "right", label: "Align right", icon: <AlignEndVertical size={15} /> },
  { how: "top", label: "Align top", icon: <AlignStartHorizontal size={15} /> },
  { how: "middle", label: "Align middles", icon: <AlignCenterHorizontal size={15} /> },
  { how: "bottom", label: "Align bottom", icon: <AlignEndHorizontal size={15} /> },
];

const STACKINGS: Array<{ to: Stacking; label: string; keys: string }> = [
  { to: "front", label: "Bring to front", keys: "Ctrl+Shift+]" },
  { to: "forward", label: "Bring forward", keys: "Ctrl+]" },
  { to: "backward", label: "Send backward", keys: "Ctrl+[" },
  { to: "back", label: "Send to back", keys: "Ctrl+Shift+[" },
];

/** Status and assignee of the selected cards' tasks: they change the tasks themselves. */
function TaskMenus({ selected, onDone }: { selected: BoardElement[]; onDone(): void }) {
  const store = useTaskStore();
  const tasks = useStoreState((s) => s.tasks);
  const teamIds = useStoreState((s) => s.teamIds);
  const members = useStoreState((s) => s.members);
  const own = useStoreState((s) => s.statuses);
  const teams = useStoreState((s) => s.team?.statuses);
  const chosen = selected.flatMap((e) =>
    e.kind === "task" && e.ref_id ? (tasks[e.ref_id] ?? []) : [],
  );
  if (!chosen.length) return null;
  const ids = [...new Set(chosen.map((t) => t.id))];
  const teamTasks = chosen.filter((t) => isTeamTask(t, teamIds));
  // The team has its own workflow (ADR 033): a mixed selection has no common one.
  const mixed = teamTasks.length > 0 && teamTasks.length < chosen.length;
  const statuses = (teamTasks.length > 0 && teams) || own;
  const first = chosen[0] as Task;
  const same = chosen.every((t) => t.status_id === first.status_id);
  const status = same ? statuses.find((x) => x.id === first.status_id) : undefined;
  const assigned = chosen.every((t) => t.assignee_id === first.assignee_id)
    ? (first.assignee_id ?? null)
    : undefined;
  return (
    <>
      {!mixed && (
        <BarMenu
          label="Status"
          onDone={onDone}
          trigger={
            <>
              <Dot color={status?.color ?? null} />
              <span className="max-w-28 truncate text-[12.5px]">{status?.name ?? "Status"}</span>
            </>
          }
        >
          {statuses.map((x) => (
            <DropdownMenu.Item
              key={x.id}
              className={cx(MENU_ITEM, x.id === status?.id && "bg-accent/8")}
              onSelect={() => void updateTasks(store, ids, [{ status_id: x.id }])}
            >
              <Dot color={x.color} /> {x.name}
            </DropdownMenu.Item>
          ))}
        </BarMenu>
      )}
      {teamTasks.length === chosen.length && (
        <BarMenu
          label="Assignee"
          onDone={onDone}
          trigger={
            <span className="max-w-28 truncate text-[12.5px]">
              {assigned ? memberName(members, assigned) : "Assignee"}
            </span>
          }
        >
          <DropdownMenu.Item
            className={MENU_ITEM}
            onSelect={() => void updateTasks(store, ids, [{ assignee_id: null }])}
          >
            No one
          </DropdownMenu.Item>
          {Object.values(members)
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((m) => (
              <DropdownMenu.Item
                key={m.id}
                className={cx(MENU_ITEM, m.id === assigned && "bg-accent/8")}
                onSelect={() => void updateTasks(store, ids, [{ assignee_id: m.id }])}
              >
                {m.name}
              </DropdownMenu.Item>
            ))}
        </BarMenu>
      )}
    </>
  );
}

/** What the selection looks like and where it is, above it. */
export function ContextBar({
  board,
  selected,
  theme,
  top,
  left,
  onDone,
  onMakeTasks,
  onCopyLink,
  onComment,
}: {
  board: BoardController;
  selected: BoardElement[];
  theme: BoardTheme;
  top: number;
  left: number;
  /** A menu of the bar has closed. */
  onDone(): void;
  onMakeTasks(ids: string[]): void;
  onCopyLink(e: BoardElement): void;
  onComment(e: BoardElement): void;
}) {
  const becoming = selected.filter(canBecomeTask);
  const [lone] = selected.length === 1 ? selected : [];
  const open = selected.filter((e) => !e.locked);
  const fills = open.filter(filled);
  const inks = open.filter(inked);
  const strokes = open.filter(stroked);
  // A frame's name has one look, a connector's label one place.
  const texts = open.filter((e) => hasText(e) && e.kind !== "frame");
  const aligned = texts.filter((e) => e.kind !== "connector");
  const connectors = open.filter((e) => e.kind === "connector");
  const dashable = open.filter(lined);
  const dashed = dashable.length > 0 && dashable.every((e) => styleOf(e).dash);
  const restyle = (wanted: (e: BoardElement) => boolean, over: ElementStyle) =>
    board.style((e) => (!e.locked && wanted(e) ? { style: styleWith(e, over) } : null));
  const isConnector = (e: BoardElement) => e.kind === "connector";
  const arrowAt = (end: "start" | "end") =>
    connectors.length > 0 &&
    connectors.every((e) => (styleOf(e)[end] ?? (end === "end" ? "arrow" : "none")) === "arrow");
  const movable = board.movable().length;
  const bold = texts.length > 0 && texts.every((e) => styleOf(e).bold);
  const align = shared(aligned, (e) => e.text_align ?? (e.kind === "text" ? "left" : "center"));
  const fill = shared(fills, (e) => e.fill_color ?? (e.kind === "sticky" ? "yellow" : null));
  const ink = shared(inks, (e) => e.stroke_color);
  const width = shared(strokes, (e) => e.stroke_width ?? 2);
  const size = shared(texts, (e) => e.font_size);
  const textOnly = inks.every((e) => e.kind === "text");
  const separator = <span className="mx-0.5 h-5 w-px bg-line" />;
  return (
    <div
      role="toolbar"
      aria-label="Selection"
      className={cx(BAR, "-translate-x-1/2 items-center")}
      style={{ top, left }}
    >
      {lone && isCard(lone) && (
        <ToolButton
          label={lone.kind === "task" ? "Open task" : "Open note"}
          keys="Enter"
          onClick={() => board.onOpen?.(lone)}
        >
          <SquareArrowOutUpRight size={15} />
        </ToolButton>
      )}
      {lone?.kind === "frame" && !lone.locked && (
        <ToolButton label="Rename frame" keys="Enter" onClick={() => board.edit(lone.id)}>
          <Pencil size={15} />
        </ToolButton>
      )}
      <TaskMenus selected={selected} onDone={onDone} />
      {becoming.length > 0 && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onMakeTasks(becoming.map((e) => e.id))}
          className={cx(
            "inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] whitespace-nowrap text-ink-2 hover:bg-hover hover:text-ink",
            FOCUS,
          )}
        >
          <ListChecks size={16} /> {becoming.length > 1 ? "Make tasks" : "Make task"}
        </button>
      )}
      {fills.length > 0 && (
        <BarMenu
          label="Fill colour"
          onDone={onDone}
          trigger={
            <span
              className={SWATCH}
              style={{ background: color(fill ?? null, "fill", theme) ?? "transparent" }}
            />
          }
        >
          <Colors
            paint="fill"
            theme={theme}
            current={fill}
            none={fills.some(fillable)}
            onPick={(fill_color) =>
              board.style((e) =>
                !e.locked && filled(e) && (fill_color || fillable(e)) ? { fill_color } : null,
              )
            }
          />
        </BarMenu>
      )}
      {inks.length > 0 && (
        <BarMenu
          label={textOnly ? "Text colour" : "Line style"}
          onDone={onDone}
          trigger={
            <span
              className="size-5 rounded-full border-[3px]"
              style={{ borderColor: color(ink ?? "ink", "stroke", theme) ?? undefined }}
            />
          }
        >
          <Colors
            paint="stroke"
            theme={theme}
            current={ink ?? (ink === null ? "ink" : undefined)}
            none={false}
            onPick={(stroke_color) =>
              board.style((e) => (!e.locked && inked(e) ? { stroke_color } : null))
            }
          />
          {strokes.length > 0 && (
            <>
              <DropdownMenu.Separator className={MENU_SEPARATOR} />
              <div className={MENU_LABEL}>Width</div>
              {WIDTHS.map((w) => (
                <DropdownMenu.Item
                  key={w}
                  aria-label={`${w} px`}
                  className={cx(MENU_ITEM, width === w && "bg-accent/8")}
                  onSelect={() =>
                    board.style((e) => (!e.locked && stroked(e) ? { stroke_width: w } : null))
                  }
                >
                  <span className="w-full rounded-full bg-ink" style={{ height: w }} />
                </DropdownMenu.Item>
              ))}
            </>
          )}
          {dashable.length > 0 && (
            <DropdownMenu.CheckboxItem
              className={MENU_ITEM}
              checked={dashed}
              onCheckedChange={(dash) => restyle(lined, { dash })}
            >
              <span className="w-3.5 text-accent">{dashed ? "✓" : ""}</span> Dashed
            </DropdownMenu.CheckboxItem>
          )}
        </BarMenu>
      )}
      {connectors.length > 0 && (
        <BarMenu label="Connector" onDone={onDone} trigger={<Spline size={16} />}>
          {PATHS.map(({ path, label }) => {
            const on = connectors.every((e) => (styleOf(e).path ?? "straight") === path);
            return (
              <DropdownMenu.Item
                key={path}
                className={cx(MENU_ITEM, on && "bg-accent/8")}
                onSelect={() => restyle(isConnector, { path })}
              >
                {label}
              </DropdownMenu.Item>
            );
          })}
          <DropdownMenu.Separator className={MENU_SEPARATOR} />
          {(["start", "end"] as const).map((end) => {
            const on = arrowAt(end);
            return (
              <DropdownMenu.CheckboxItem
                key={end}
                className={MENU_ITEM}
                checked={on}
                onCheckedChange={(arrow) =>
                  restyle(isConnector, { [end]: arrow ? "arrow" : "none" })
                }
              >
                <span className="w-3.5 text-accent">{on ? "✓" : ""}</span>
                {end === "start" ? "Arrow at the start" : "Arrow at the end"}
              </DropdownMenu.CheckboxItem>
            );
          })}
        </BarMenu>
      )}
      {texts.length > 0 && (
        <>
          {separator}
          <select
            aria-label="Text size"
            title="Text size"
            value={size ?? ""}
            onChange={(ev) => {
              const value = ev.target.value ? Number(ev.target.value) : null;
              board.style((e) =>
                !e.locked && hasText(e) && e.kind !== "frame" ? { font_size: value } : null,
              );
              onDone();
            }}
            className={cx("h-7 rounded-lg bg-transparent px-1 text-[12.5px]", FOCUS)}
          >
            <option value="">Auto</option>
            {SIZES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <ToolButton label="Bold" keys="Ctrl+B" pressed={bold} onClick={() => board.toggleBold()}>
            <Bold size={15} />
          </ToolButton>
          {aligned.length > 0 && (
            <BarMenu
              label="Text alignment"
              onDone={onDone}
              trigger={TEXT_ALIGNS.find((a) => a.value === align)?.icon ?? TEXT_ALIGNS[0]?.icon}
            >
              {TEXT_ALIGNS.map(({ value, label, icon }) => (
                <DropdownMenu.Item
                  key={value}
                  className={cx(MENU_ITEM, align === value && "bg-accent/8")}
                  onSelect={() =>
                    board.style((e) =>
                      !e.locked && hasText(e) && e.kind !== "frame" && e.kind !== "connector"
                        ? { text_align: value }
                        : null,
                    )
                  }
                >
                  {icon} {label}
                </DropdownMenu.Item>
              ))}
            </BarMenu>
          )}
        </>
      )}
      {open.length > 0 && (
        <>
          {separator}
          <BarMenu label="Arrange" onDone={onDone} trigger={<Layers size={16} />}>
            {STACKINGS.map(({ to, label, keys }) => (
              <DropdownMenu.Item key={to} className={MENU_ITEM} onSelect={() => board.stack(to)}>
                <span className="flex-1">{label}</span>
                <span className="pl-4 text-[11.5px] text-ink-3">{keys}</span>
              </DropdownMenu.Item>
            ))}
            {lone && (
              <>
                <DropdownMenu.Separator className={MENU_SEPARATOR} />
                <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onComment(lone)}>
                  <MessageCircle size={14} /> Comment on it
                </DropdownMenu.Item>
                <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onCopyLink(lone)}>
                  <LinkIcon size={14} /> Copy link to it
                </DropdownMenu.Item>
              </>
            )}
            {movable > 1 && (
              <>
                <DropdownMenu.Separator className={MENU_SEPARATOR} />
                {ALIGNMENTS.map(({ how, label, icon }) => (
                  <DropdownMenu.Item
                    key={how}
                    className={MENU_ITEM}
                    onSelect={() => board.alignSelection(how)}
                  >
                    {icon} {label}
                  </DropdownMenu.Item>
                ))}
              </>
            )}
            {movable > 2 && (
              <>
                <DropdownMenu.Separator className={MENU_SEPARATOR} />
                <DropdownMenu.Item
                  className={MENU_ITEM}
                  onSelect={() => board.distributeSelection("x")}
                >
                  <AlignHorizontalSpaceBetween size={15} /> Space evenly across
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className={MENU_ITEM}
                  onSelect={() => board.distributeSelection("y")}
                >
                  <AlignVerticalSpaceBetween size={15} /> Space evenly down
                </DropdownMenu.Item>
              </>
            )}
          </BarMenu>
        </>
      )}
      <ToolButton
        label={open.length ? "Lock" : "Unlock"}
        onClick={() => board.style(() => ({ locked: open.length > 0 }))}
      >
        {open.length ? <Lock size={16} /> : <LockOpen size={16} />}
      </ToolButton>
      {open.length > 0 && (
        <ToolButton label="Delete" keys="Delete" onClick={() => board.remove()}>
          <Trash2 size={16} />
        </ToolButton>
      )}
    </div>
  );
}
