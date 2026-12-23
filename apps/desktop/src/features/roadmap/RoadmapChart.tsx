import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Diamond,
  Expand,
  Minus,
  Plus,
} from "lucide-react";
import { ContextMenu } from "radix-ui";
import {
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  CalendarPlusIcon,
  CloseIcon,
  ExternalIcon,
  PriorityIcon,
} from "../../components/TaskIcons";
import { cx, FOCUS, IconButton, MENU, MENU_ITEM } from "../../components/ui";
import { FLAG_DAYS, labelSide } from "../../ideas/roadmapLabels";
import { useRegionZoom } from "../../lib/zoom";
import { useMiddleDragPan } from "../board/useMiddleDragPan";
import { LANE_HEIGHT, LandmarkLane, type MarkHandlers, MilestoneButton } from "./LandmarkLane";
import { type Landmark, textWidth } from "./landmarks";
import {
  addWorkingDays,
  type Bar,
  barLines,
  clampDayWidth,
  DAY_WIDTH,
  dayNumber,
  extentOf,
  type Focus,
  fitSpan,
  type Item,
  isoOf,
  isWeekend,
  type Link,
  nameLines,
  type Range,
  type Row,
  shiftBar,
  spanBetween,
  stepRowHeight,
  ticksOf,
  wheelZoomFactor,
  widenRange,
  ZOOM_FACTOR,
  type Zoom,
  zoomFor,
} from "./timeline";

export const HEADER_HEIGHT = 52;
export const NAME_WIDTH = 288;
/** Two clicks on the same bar within this many milliseconds are a double-click. */
export const DOUBLE_CLICK_MS = 500;
/** Bars narrower than this keep their label on one line: wrapping would split its words. */
const WRAP_WIDTH = 96;
/** Room under the last row, so the zoom controls never hide it. */
const CONTROLS_SPACE = 56;
/** A name or label cut to its lines: one line ends in "…", more wrap and then clamp. */
const LINES = {
  1: "truncate",
  2: "line-clamp-2 break-words",
  3: "line-clamp-3 break-words",
  4: "line-clamp-4 break-words",
} as const;

const TIMESCALES: ReadonlyArray<{ zoom: Zoom; label: string }> = [
  { zoom: "day", label: "Days" },
  { zoom: "week", label: "Weeks" },
  { zoom: "month", label: "Months" },
  { zoom: "quarter", label: "Quarters" },
];

/** WebKit's pinch on a Mac trackpad or a touch screen; `scale` is since it began. */
type PinchEvent = Event & { scale: number; clientX?: number };

/** A bar, a milestone or the target date being dragged: where it started and what it shows now. */
type Drag =
  | {
      kind: "bar";
      id: string;
      mode: "move" | "start" | "end";
      originX: number;
      from: Bar;
      bar: Bar;
    }
  | { kind: "draw"; id: string; left: number; anchor: string; bar: Bar }
  | { kind: "deadline"; originX: number; from: string; date: string }
  | { kind: "mark"; mark: Landmark; originX: number; date: string };

/** An epic's target date across its task timeline: a line, and a handle on the scale. */
export type Deadline = { date: string; label: string };

export type RoadmapChartProps = {
  rows: Row[];
  links: Link[];
  /** The days to show; the chart stretches it as zooming needs. */
  range: Range;
  /** Pixels per day: the zoom. */
  dayWidth: number;
  onDayWidth(width: number): void;
  /** The height of a row in px, one of `ROW_HEIGHTS`. */
  rowHeight: number;
  onRowHeight(height: number): void;
  today: string;
  /** The name column's heading: "Epic" or "Task". */
  nameHeader: string;
  /** What a bar's end is: "target date" or "due date". */
  dateName: string;
  deadline: Deadline | null;
  selected: string | null;
  busy: boolean;
  /** Bumped by "Today" to scroll back to today. */
  todaySeq: number;
  onSelect(id: string | null): void;
  /** The name's button: open the task, or the epic's timeline. */
  openLabel(item: Item): string;
  onOpen(id: string): void;
  /** Double-clicking a bar opens it too (Settings → General → Roadmap). */
  openOnDoubleClick?: boolean;
  onBar(id: string, bar: Bar): void;
  /** Takes a bar off the chart: the item has no end date any more (a mistake, undoable). */
  onClear(id: string): void;
  onDeadline(date: string): void;
  onToggleGroup(key: string): void;
  /** The line under the scale (ADR 056): milestones and all-day events. No line without any. */
  landmarks?: Landmark[];
  /** The milestones on an epic's row, by the epic's id. */
  rowMarks?: ReadonlyMap<string, Landmark[]>;
  /** A milestone of either moved to another day. */
  onMilestoneDate?(taskId: string, date: string): void;
  onOpenTask?(taskId: string): void;
  /** Makes a task a milestone, or an ordinary one; absent where rows are not tasks. */
  onToggleMilestone?(id: string): void;
  /**
   * An idea being tried (src/ideas): a band on today, labels beside bars too short for them,
   * flags on close due dates.
   */
  rich?: boolean;
};

const NO_LANDMARKS: Landmark[] = [];
/** From a diamond's middle to its edge, and to its name beside it. */
const DIAMOND = 9;

/** "Dec 1", with the year when it is not this year's. */
export function dateLabel(iso: string, today: string) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
    ...(iso.slice(0, 4) !== today.slice(0, 4) && { year: "numeric" }),
  });
}

/** "Plan, Dec 1 to Dec 5" (one day: "Plan, Dec 1"). */
function barLabel(item: Item, bar: Bar, today: string) {
  const start = dateLabel(bar.start, today);
  return bar.start === bar.end
    ? `${item.title}, ${start}`
    : `${item.title}, ${start} to ${dateLabel(bar.end, today)}`;
}

/** A bar drawn with one click: as long as the item takes. */
function newBar(item: Item, start: string): Bar {
  return { start, end: addWorkingDays(start, item.length - 1) };
}

export function RoadmapChart({
  rows,
  links,
  range: baseRange,
  dayWidth,
  onDayWidth,
  rowHeight,
  onRowHeight,
  today,
  nameHeader,
  dateName,
  deadline,
  selected,
  busy,
  todaySeq,
  onSelect,
  openLabel,
  onOpen,
  openOnDoubleClick = false,
  onBar,
  onClear,
  onDeadline,
  onToggleGroup,
  landmarks = NO_LANDMARKS,
  rowMarks,
  onMilestoneDate,
  onOpenTask,
  onToggleMilestone,
  rich = false,
}: RoadmapChartProps) {
  /** The landmark under the pointer (or focused): its days show down the chart. */
  const [hovered, setHovered] = useState<string | null>(null);
  // Middle-button drag pans the chart, as on the board.
  const scrollRef = useMiddleDragPan<HTMLDivElement>();
  /** The scrolling timeline and the zoom controls over it: zoom gestures work on both. */
  const chartRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  /**
   * The last click on a bar that did not move it. Pressing a bar captures the pointer on
   * the chart, so the browser's dblclick never reaches the bar: two such clicks make one.
   */
  const lastClick = useRef<{ id: string; at: number } | null>(null);
  const markerId = useId();
  const zoom = zoomFor(dayWidth);
  // A day in screen px, for pointer distances (the interface zoom, lib/zoom.ts).
  const regionZoom = useRegionZoom();
  const screenDay = dayWidth * regionZoom;
  const [viewWidth, setViewWidth] = useState(0);
  /** The days the last zoom had in view; the range holds them too. */
  const [reach, setReach] = useState<{ first: number; last: number } | null>(null);
  const range = useMemo(() => {
    const start = dayNumber(baseRange.from);
    // At least as wide as the pane.
    const filled = start + Math.max(0, viewWidth - NAME_WIDTH) / dayWidth - 1;
    return widenRange(
      baseRange,
      zoom,
      reach?.first ?? start,
      Math.max(reach?.last ?? start, filled),
    );
  }, [baseRange, zoom, dayWidth, viewWidth, reach]);
  const from = dayNumber(range.from);
  const width = range.days * dayWidth;
  const x = (iso: string) => (dayNumber(iso) - from) * dayWidth;
  const ticks = useMemo(() => ticksOf(range, zoom), [range, zoom]);
  const todayX = x(today);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });
  const total = rows.length * rowHeight;
  const lines = { name: LINES[nameLines(rowHeight)], bar: LINES[barLines(rowHeight)] };

  // Taller or shorter rows keep the row at the top of the view where it is.
  const previousRowHeight = useRef(rowHeight);
  useLayoutEffect(() => {
    const before = previousRowHeight.current;
    if (before === rowHeight) return;
    previousRowHeight.current = rowHeight;
    const el = scrollRef.current;
    if (el) el.scrollTop = (el.scrollTop * rowHeight) / before;
    virtualizer.measure();
  }, [rowHeight, scrollRef, virtualizer]);

  const todayRef = useRef(todayX);
  todayRef.current = todayX;
  /** Puts today a third of the way across the visible part of the timeline. */
  const scrollToToday = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, todayRef.current - Math.max(0, el.clientWidth - NAME_WIDTH) / 3);
  }, [scrollRef]);

  // Opens on today, and returns to it on "Today".
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll only on opening or "Today"
  useLayoutEffect(scrollToToday, [todaySeq]);

  // A page opened in a hidden pane has no width yet: center on today once it gets one.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let wide = el.clientWidth > NAME_WIDTH;
    const observer = new ResizeObserver(() => {
      if (!wide && el.clientWidth > NAME_WIDTH) scrollToToday();
      wide = el.clientWidth > NAME_WIDTH;
      setViewWidth(el.clientWidth);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRef, scrollToToday]);

  /** A zoom asked for and not yet on screen. */
  const pending = useRef<Focus | null>(null);
  /** The last zoom on screen, and where it left the scroll. */
  const applied = useRef<(Focus & { scrollLeft: number }) | null>(null);
  const previous = useRef({ from, dayWidth });
  // A zoom scrolls its day back under the pointer. A range that grows to the left (a bar
  // moved before it) keeps what is in view in place.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const before = previous.current;
    previous.current = { from, dayWidth };
    if (!el) return;
    const next = pending.current;
    if (next) {
      if (next.width !== dayWidth) return;
      pending.current = null;
      el.scrollLeft = Math.max(0, (next.day - from) * dayWidth - next.px);
      applied.current = { ...next, scrollLeft: el.scrollLeft };
    } else if (before.dayWidth === dayWidth && before.from !== from) {
      el.scrollLeft += (before.from - from) * dayWidth;
    }
  });

  /** The width of the timeline beside the name column, in layout px. */
  const visibleWidth = () => Math.max(0, (scrollRef.current?.clientWidth ?? 0) - NAME_WIDTH);
  const nextWidth = () => pending.current?.width ?? dayWidth;
  /** The day (fractional) now `px` into the visible timeline. */
  function dayAt(px: number): number {
    const asked = pending.current;
    if (asked) return asked.day + (px - asked.px) / asked.width;
    const scrollLeft = scrollRef.current?.scrollLeft ?? 0;
    // Browsers round scroll positions: repeated zooms at one spot keep the exact day.
    const last = applied.current;
    if (last && last.width === dayWidth && last.px === px && last.scrollLeft === scrollLeft)
      return last.day;
    return from + (scrollLeft + px) / dayWidth;
  }
  function focus(next: Focus) {
    if (drag) return;
    pending.current = next;
    const first = next.day - next.px / next.width;
    setReach({ first, last: first + visibleWidth() / next.width });
    onDayWidth(next.width);
  }
  /** Zooms to `width` px a day, keeping the day at `px` (else the middle) where it is. */
  function zoomTo(width: number, px = visibleWidth() / 2) {
    const clamped = clampDayWidth(width);
    if (clamped !== nextWidth()) focus({ width: clamped, day: dayAt(px), px });
  }
  const extent = useMemo(
    () =>
      extentOf(rows, [
        ...(deadline ? [deadline.date] : []),
        ...landmarks.flatMap((mark) => (mark.task ? [mark.start] : [])),
      ]),
    [rows, deadline, landmarks],
  );
  function fitAll() {
    if (extent) focus(fitSpan(extent, visibleWidth()));
  }

  // Ctrl/⌘+wheel and pinches zoom the timeline around the pointer; handling them here
  // keeps the interface zoom (useUiZoom) out of it. Plain scrolling stays the browser's.
  const gestures = useRef({ zoomTo, nextWidth, regionZoom });
  gestures.current = { zoomTo, nextWidth, regionZoom };
  useEffect(() => {
    const el = chartRef.current;
    if (!el) return;
    /** How far into the visible timeline a pointer is, in layout px. */
    const offset = (clientX: number | undefined) => {
      if (clientX === undefined) return undefined;
      const left = el.getBoundingClientRect().left;
      return Math.max(0, (clientX - left) / gestures.current.regionZoom - NAME_WIDTH);
    };
    /** The width of a day when a pinch began, while one lasts. */
    let pinch: number | null = null;
    const wheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      if (pinch !== null) return;
      const factor = wheelZoomFactor(event.deltaY, event.deltaMode);
      gestures.current.zoomTo(gestures.current.nextWidth() * factor, offset(event.clientX));
    };
    const start = (event: Event) => {
      event.preventDefault();
      pinch = gestures.current.nextWidth();
    };
    const change = (event: Event) => {
      event.preventDefault();
      const { scale, clientX } = event as PinchEvent;
      if (pinch !== null) gestures.current.zoomTo(pinch * scale, offset(clientX));
    };
    const end = (event: Event) => {
      event.preventDefault();
      pinch = null;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("gesturestart", start);
    el.addEventListener("gesturechange", change);
    el.addEventListener("gestureend", end);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("gesturestart", start);
      el.removeEventListener("gesturechange", change);
      el.removeEventListener("gestureend", end);
    };
  }, []);

  /** `+` and `-` zoom, `0` fits everything in view. */
  function zoomKey(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Not keys from a row's menu, which is outside the chart on the page.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (event.key === "+" || event.key === "=") zoomTo(nextWidth() * ZOOM_FACTOR);
    else if (event.key === "-") zoomTo(nextWidth() / ZOOM_FACTOR);
    else if (event.key === "0") fitAll();
    else return;
    event.preventDefault();
  }

  /** Where each item's row is, for the dependency arrows. */
  const rowIndex = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((row, i) => {
      if (row.kind === "item") map.set(row.item.id, i);
    });
    return map;
  }, [rows]);

  /** The bar as shown: the one being dragged follows the pointer. */
  const shown = (item: Item): Bar | null =>
    drag && (drag.kind === "bar" || drag.kind === "draw") && drag.id === item.id
      ? drag.bar
      : item.bar;
  /** A milestone where it is being dragged to, on the line and on its row alike. */
  const placed = (mark: Landmark): Landmark =>
    drag?.kind === "mark" && drag.mark.key === mark.key
      ? { ...mark, start: drag.date, end: drag.date }
      : mark;
  const marks = drag?.kind === "mark" ? landmarks.map(placed) : landmarks;
  const headerHeight = HEADER_HEIGHT + (marks.length ? LANE_HEIGHT : 0);
  const pointed = drag?.kind === "mark" ? drag.mark.key : hovered;
  const pointedMark = marks.find((mark) => mark.key === pointed);
  const deadlineDate = drag?.kind === "deadline" ? drag.date : deadline?.date;

  function startBar(event: PointerEvent, item: Item, bar: Bar) {
    // Ctrl+click is a right-click on macOS: it opens the row's menu, not a drag.
    if (event.button !== 0 || event.ctrlKey || busy) return;
    event.stopPropagation();
    const handle = (event.target as HTMLElement).closest<HTMLElement>("[data-handle]")?.dataset
      .handle;
    const mode = handle === "start" || handle === "end" ? handle : "move";
    scrollRef.current?.setPointerCapture?.(event.pointerId);
    onSelect(item.id);
    setDrag({ kind: "bar", id: item.id, mode, originX: event.clientX, from: bar, bar });
  }
  /** Drawing a bar on an unscheduled item's empty track. */
  function startDraw(event: PointerEvent<HTMLElement>, item: Item) {
    if (event.button !== 0 || event.ctrlKey || busy) return;
    const left = event.currentTarget.getBoundingClientRect().left;
    const anchor = isoOf(from + Math.floor((event.clientX - left) / screenDay));
    scrollRef.current?.setPointerCapture?.(event.pointerId);
    onSelect(item.id);
    setDrag({ kind: "draw", id: item.id, left, anchor, bar: { start: anchor, end: anchor } });
  }
  function startDeadline(event: PointerEvent, date: string) {
    if (event.button !== 0 || busy) return;
    event.stopPropagation();
    scrollRef.current?.setPointerCapture?.(event.pointerId);
    setDrag({ kind: "deadline", originX: event.clientX, from: date, date });
  }
  const markHandlers: MarkHandlers = {
    onPointerDown(event, mark) {
      if (event.button !== 0 || event.ctrlKey || busy) return;
      event.stopPropagation();
      scrollRef.current?.setPointerCapture?.(event.pointerId);
      setDrag({ kind: "mark", mark, originX: event.clientX, date: mark.start });
    },
    onKeyDown(event, mark) {
      if (!mark.task) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onOpenTask?.(mark.task.id);
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      if (busy) return;
      const days = (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 7 : 1);
      onMilestoneDate?.(mark.task.id, isoOf(dayNumber(mark.start) + days));
    },
    onOpen: (mark) => mark.task && onOpenTask?.(mark.task.id),
    onHover: setHovered,
  };
  function move(event: PointerEvent) {
    if (!drag) return;
    if (drag.kind === "draw") {
      const day = isoOf(from + Math.floor((event.clientX - drag.left) / screenDay));
      const bar = spanBetween(drag.anchor, day);
      if (bar.start !== drag.bar.start || bar.end !== drag.bar.end) setDrag({ ...drag, bar });
      return;
    }
    const days = Math.round((event.clientX - drag.originX) / screenDay);
    if (drag.kind === "mark") {
      const date = isoOf(dayNumber(drag.mark.start) + days);
      if (date !== drag.date) setDrag({ ...drag, date });
      return;
    }
    if (drag.kind === "deadline") {
      const date = isoOf(dayNumber(drag.from) + days);
      if (date !== drag.date) setDrag({ ...drag, date });
      return;
    }
    const bar = shiftBar(drag.from, drag.mode, days);
    if (bar.start !== drag.bar.start || bar.end !== drag.bar.end) setDrag({ ...drag, bar });
  }
  const isMilestone = (id: string) => {
    const row = rows[rowIndex.get(id) ?? -1];
    return row?.kind === "item" && row.item.milestone;
  };
  function finish() {
    if (!drag) return;
    setDrag(null);
    if (drag.kind === "mark") {
      // A press that did not move it is a click: it opens the task.
      const id = drag.mark.task?.id;
      if (id && drag.date !== drag.mark.start) onMilestoneDate?.(id, drag.date);
      else if (id) onOpenTask?.(id);
    } else if (drag.kind === "deadline") {
      if (drag.date !== drag.from) onDeadline(drag.date);
    } else if (drag.kind === "draw") {
      const item = rows.find(
        (row): row is Extract<Row, { kind: "item" }> =>
          row.kind === "item" && row.item.id === drag.id,
      )?.item;
      // A click without dragging gives it a bar as long as it takes (its estimate).
      if (item)
        onBar(item.id, drag.bar.start === drag.bar.end ? newBar(item, drag.bar.start) : drag.bar);
    } else if (drag.bar.start !== drag.from.start || drag.bar.end !== drag.from.end) {
      lastClick.current = null;
      onBar(drag.id, drag.bar);
    } else if (isMilestone(drag.id)) {
      onOpen(drag.id);
    } else if (openOnDoubleClick) {
      const now = Date.now();
      const previous = lastClick.current;
      if (previous && previous.id === drag.id && now - previous.at <= DOUBLE_CLICK_MS) {
        lastClick.current = null;
        onOpen(drag.id);
      } else lastClick.current = { id: drag.id, at: now };
    }
  }
  /**
   * ←/→ move a bar a day (with Shift a week); Alt moves its start, Ctrl/⌘ its end.
   * Delete or Backspace takes it off the chart.
   */
  function barKey(event: KeyboardEvent, item: Item, bar: Bar) {
    if (event.key === "Enter") {
      event.preventDefault();
      onOpen(item.id);
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      if (!busy) onClear(item.id);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    if (busy) return;
    const days = (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 7 : 1);
    const mode = item.milestone
      ? "move"
      : event.altKey
        ? "start"
        : event.ctrlKey || event.metaKey
          ? "end"
          : "move";
    const next = shiftBar(bar, mode, days);
    if (next.start !== bar.start || next.end !== bar.end) onBar(item.id, next);
  }
  function deadlineKey(event: KeyboardEvent, date: string) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    if (busy) return;
    const days = (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 7 : 1);
    onDeadline(isoOf(dayNumber(date) + days));
  }

  const lateInto = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const link of links)
      if (link.late) map.set(link.to, [...(map.get(link.to) ?? []), link.from]);
    return map;
  }, [links]);
  /** The items an arrow leaves from, and the ones it reaches. */
  const arrowEnds = useMemo(
    () => ({ out: new Set(links.map((l) => l.from)), in: new Set(links.map((l) => l.to)) }),
    [links],
  );
  const titleOf = (id: string) => {
    const row = rows[rowIndex.get(id) ?? -1];
    return row?.kind === "item" ? row.item.title : "";
  };

  /** Arrows from a prerequisite's end to its dependent's start, while both rows show. */
  const arrows = links.flatMap((link) => {
    const a = rowIndex.get(link.from);
    const b = rowIndex.get(link.to);
    const fromRow = a === undefined ? undefined : rows[a];
    const toRow = b === undefined ? undefined : rows[b];
    if (a === undefined || b === undefined || fromRow?.kind !== "item" || toRow?.kind !== "item")
      return [];
    const fromBar = shown(fromRow.item);
    const toBar = shown(toRow.item);
    if (!fromBar || !toBar) return [];
    // A diamond may be wider than its day.
    const x1 = Math.max(
      x(fromBar.end) + dayWidth,
      fromRow.item.milestone ? x(fromBar.end) + dayWidth / 2 + DIAMOND : 0,
    );
    const y1 = a * rowHeight + rowHeight / 2;
    const x2 = toRow.item.milestone
      ? Math.min(x(toBar.start), x(toBar.start) + dayWidth / 2 - DIAMOND)
      : x(toBar.start);
    const y2 = b * rowHeight + rowHeight / 2;
    const late = toBar.start <= fromBar.end;
    const bend = Math.max(16, Math.abs(x2 - x1) / 2);
    return [
      {
        key: `${link.from}>${link.to}`,
        late,
        d: `M${x1} ${y1} C${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2 - 2} ${y2}`,
      },
    ];
  });

  return (
    <div ref={chartRef} className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        role="application"
        aria-label="Roadmap timeline"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart takes keys to zoom and fit.
        tabIndex={0}
        className="relative min-h-0 flex-1 overflow-auto overscroll-x-contain bg-canvas select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
        onPointerMove={move}
        onPointerUp={finish}
        onLostPointerCapture={() => setDrag(null)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && drag) {
            event.preventDefault();
            setDrag(null);
            return;
          }
          zoomKey(event);
        }}
      >
        <div
          className="relative"
          style={{ width: NAME_WIDTH + width, height: headerHeight + total + CONTROLS_SPACE }}
        >
          {/* The scale: months or years above, days, weeks, months or quarters below. */}
          <div className="sticky top-0 z-30" style={{ height: headerHeight }}>
            <div className="flex" style={{ height: HEADER_HEIGHT }}>
              <div
                className="sticky left-0 z-10 flex shrink-0 items-end border-r border-b border-line bg-raised px-4 pb-2 text-xs font-medium text-ink-3"
                style={{ width: NAME_WIDTH }}
              >
                {nameHeader}
              </div>
              <div
                className="relative shrink-0 border-b border-line bg-raised text-xs"
                style={{ width }}
              >
                {ticks.top.map((tick) => (
                  <div
                    key={tick.key}
                    className="absolute top-0 h-1/2 border-l border-line pt-1 font-medium whitespace-nowrap text-ink-2"
                    style={{ left: tick.offset * dayWidth, width: tick.length * dayWidth }}
                  >
                    {/* Stays in view while its month or year is, beside the task column. */}
                    <span className="sticky px-1.5" style={{ left: NAME_WIDTH }}>
                      {tick.label}
                    </span>
                  </div>
                ))}
                {ticks.bottom.map((tick) => {
                  const day = dayNumber(range.from) + tick.offset;
                  return (
                    <div
                      key={tick.key}
                      className={cx(
                        "absolute bottom-0 h-1/2 truncate border-l border-line px-1 pt-1 text-ink-3",
                        zoom === "day" && isWeekend(day) && "text-ink-3/60",
                        zoom === "day" && isoOf(day) === today && "font-semibold text-accent",
                        zoom === "day" && isoOf(day) === today && rich && "bg-accent/10",
                      )}
                      style={{ left: tick.offset * dayWidth, width: tick.length * dayWidth }}
                    >
                      {tick.label}
                    </div>
                  );
                })}
                {deadline && deadlineDate && (
                  <button
                    type="button"
                    aria-label={`Target date of ${deadline.label}, ${dateLabel(deadlineDate, today)}`}
                    title={`Target date: ${deadlineDate}. Drag, or use ←/→, to move it.`}
                    onPointerDown={(event) => startDeadline(event, deadline.date)}
                    onKeyDown={(event) => deadlineKey(event, deadline.date)}
                    className={cx(
                      "absolute bottom-1 z-[4] size-3.5 -translate-x-1/2 rotate-45 cursor-ew-resize border-2 border-raised bg-rubric shadow-sm",
                      FOCUS,
                    )}
                    style={{ left: x(deadlineDate) + dayWidth }}
                  />
                )}
              </div>
            </div>
            {marks.length > 0 && (
              <LandmarkLane
                landmarks={marks}
                from={from}
                days={range.days}
                dayWidth={dayWidth}
                left={NAME_WIDTH}
                today={today}
                hovered={pointed}
                handlers={markHandlers}
              />
            )}
          </div>

          <div className="relative" style={{ height: total }}>
            {/* Grid: a line per tick, weekends shaded when days are wide enough, and today. */}
            <div
              aria-hidden
              className="pointer-events-none absolute top-0 bottom-0"
              style={{ left: NAME_WIDTH, width }}
            >
              {(zoom === "day" || zoom === "week") &&
                Array.from({ length: range.days }, (_, i) => from + i)
                  .filter(isWeekend)
                  .map((day) => (
                    <div
                      key={day}
                      className="absolute top-0 bottom-0 bg-ink/[0.035]"
                      style={{ left: (day - from) * dayWidth, width: dayWidth }}
                    />
                  ))}
              {ticks.bottom.map((tick) => (
                <div
                  key={tick.key}
                  className="absolute top-0 bottom-0 border-l border-line/60"
                  style={{ left: tick.offset * dayWidth }}
                />
              ))}
              {rich && (
                <div
                  data-testid="today-band"
                  className="absolute top-0 bottom-0 bg-accent/10"
                  style={{ left: todayX, width: Math.max(dayWidth, 6) }}
                />
              )}
              {pointedMark && (
                <div
                  data-testid="landmark-days"
                  className="absolute top-0 bottom-0 z-[2] border-x border-rubric/40 bg-rubric/5"
                  style={{
                    left: x(pointedMark.start),
                    width: x(pointedMark.end) - x(pointedMark.start) + dayWidth,
                  }}
                />
              )}
              <div
                data-testid="today-line"
                className="absolute top-0 bottom-0 z-[2] border-l-2 border-accent/70"
                style={{ left: todayX + dayWidth / 2 }}
              />
              {deadlineDate && (
                <div
                  data-testid="deadline-line"
                  className="absolute top-0 bottom-0 z-[2] border-l-2 border-dashed border-rubric/70"
                  style={{ left: x(deadlineDate) + dayWidth }}
                />
              )}
            </div>

            <svg
              aria-hidden
              className="pointer-events-none absolute top-0 z-[3] overflow-visible"
              style={{ left: NAME_WIDTH }}
              width={width}
              height={total}
            >
              <defs>
                {(["ok", "late"] as const).map((kind) => (
                  <marker
                    key={kind}
                    id={`${markerId}-${kind}`}
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto"
                  >
                    <path
                      d="M0 0L8 4L0 8Z"
                      className={kind === "late" ? "fill-danger" : "fill-ink-3"}
                    />
                  </marker>
                ))}
              </defs>
              {arrows.map((arrow) => (
                <path
                  key={arrow.key}
                  data-link={arrow.key}
                  data-late={arrow.late || undefined}
                  d={arrow.d}
                  fill="none"
                  strokeWidth={1.5}
                  strokeDasharray={arrow.late ? "4 3" : undefined}
                  className={arrow.late ? "stroke-danger" : "stroke-ink-3/70"}
                  markerEnd={`url(#${markerId}-${arrow.late ? "late" : "ok"})`}
                />
              ))}
            </svg>

            {virtualizer.getVirtualItems().map((virtual) => {
              const row = rows[virtual.index];
              if (!row) return null;
              const top = virtual.index * rowHeight;
              if (row.kind === "group") {
                return (
                  <div
                    key={`g:${row.key}`}
                    className="absolute left-0 flex"
                    style={{ top, height: rowHeight, width: NAME_WIDTH + width }}
                  >
                    <div
                      className="sticky left-0 z-20 flex shrink-0 items-center gap-1.5 border-r border-b border-line bg-raised pr-3 pl-2"
                      style={{ width: NAME_WIDTH }}
                    >
                      <button
                        type="button"
                        aria-expanded={!row.collapsed}
                        aria-label={`${row.collapsed ? "Unfold" : "Fold"} ${row.label}`}
                        onClick={() => onToggleGroup(row.key)}
                        className={cx(
                          "flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-1 text-left text-sm font-medium text-ink hover:bg-hover",
                          FOCUS,
                        )}
                      >
                        {row.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                        <span
                          aria-hidden
                          className="inline-block size-2 shrink-0 rounded-full bg-ink-3"
                          style={row.color ? { backgroundColor: row.color } : undefined}
                        />
                        <span className={cx("min-w-0", lines.name)}>{row.label}</span>
                        <span className="ml-auto shrink-0 text-xs font-normal text-ink-3">
                          {row.count}
                        </span>
                      </button>
                    </div>
                    <div
                      className="relative shrink-0 border-b border-line bg-raised/50"
                      style={{ width }}
                    >
                      {row.span && (
                        <div
                          aria-hidden
                          className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-ink-3/40"
                          style={{
                            left: x(row.span.start),
                            width: x(row.span.end) - x(row.span.start) + dayWidth,
                            ...(row.color && { backgroundColor: row.color, opacity: 0.5 }),
                          }}
                        />
                      )}
                    </div>
                  </div>
                );
              }
              const { item, depth } = row;
              const bar = shown(item);
              const { done } = item;
              const late = lateInto.get(item.id);
              const overdue = !done && !!bar && bar.end < today;
              const pastDeadline = !done && !!bar && !!deadlineDate && bar.end > deadlineDate;
              const isSelected = selected === item.id;
              const warning = [
                late && `Starts before ${late.map((id) => `“${titleOf(id)}”`).join(", ")} ends`,
                pastDeadline && "Ends after the epic's target date",
              ]
                .filter(Boolean)
                .join(". ");
              const barWidth = bar ? Math.max(dayWidth, x(bar.end) - x(bar.start) + dayWidth) : 0;
              const flag =
                rich &&
                bar &&
                !item.milestone &&
                !done &&
                dayNumber(bar.end) - dayNumber(today) <= FLAG_DAYS
                  ? overdue
                    ? "late"
                    : "soon"
                  : null;
              // Beside the bar when it is too short; taller rows wrap longer labels inside.
              const side = !rich
                ? "in"
                : barWidth >= WRAP_WIDTH && barLines(rowHeight) > 1
                  ? "in"
                  : labelSide(
                      textWidth(item.title) +
                        (item.progress === null ? 0 : textWidth(" · 100% done")),
                      barWidth,
                      { out: arrowEnds.out.has(item.id), in: arrowEnds.in.has(item.id) },
                    );
              // A milestone on the bar's last day reaches past its end.
              const beyond = rowMarks?.get(item.id)?.some((m) => bar && placed(m).start === bar.end)
                ? Math.max(0, 9 - dayWidth / 2)
                : 0;
              const progress =
                item.progress === null ? "" : ` · ${Math.round(item.progress * 100)}% done`;
              return (
                <ContextMenu.Root key={item.id} modal={false}>
                  <ContextMenu.Trigger asChild>
                    <div
                      data-row={item.id}
                      className={cx("absolute left-0 flex", isSelected && "bg-selected/40")}
                      style={{ top, height: rowHeight, width: NAME_WIDTH + width }}
                    >
                      <div
                        className={cx(
                          "group/name sticky left-0 z-20 flex shrink-0 items-center gap-1 border-r border-b border-line/70 bg-raised pr-2 pl-7",
                          // The tint is translucent: lay it over the opaque fill so bars
                          // scrolling under the sticky column stay hidden.
                          isSelected &&
                            "bg-[linear-gradient(var(--color-selected),var(--color-selected))]",
                        )}
                        style={{ width: NAME_WIDTH, paddingLeft: 28 + depth * 14 }}
                      >
                        {item.progress !== null && (
                          <span
                            aria-hidden
                            className="inline-block size-2 shrink-0 rounded-full bg-ink-3"
                            style={item.color ? { backgroundColor: item.color } : undefined}
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => onOpen(item.id)}
                          title={item.title}
                          aria-label={openLabel(item)}
                          className={cx(
                            "min-w-0 flex-1 rounded px-1 py-0.5 text-left text-sm text-ink hover:underline",
                            lines.name,
                            done && "text-ink-3 line-through",
                            depth > 0 && "text-ink-2",
                            FOCUS,
                          )}
                        >
                          {item.title}
                        </button>
                        {!bar && (
                          <button
                            type="button"
                            aria-label={`Schedule ${item.title} from today`}
                            title="Schedule from today (or drag across its row)"
                            disabled={busy}
                            onClick={() => onBar(item.id, newBar(item, today))}
                            className={cx(
                              "flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 opacity-0 hover:bg-hover hover:text-ink focus-visible:opacity-100 group-hover/name:opacity-100",
                              FOCUS,
                            )}
                          >
                            <CalendarPlusIcon size={14} />
                          </button>
                        )}
                        {bar && (
                          <button
                            type="button"
                            aria-label={`Remove ${item.title} from the roadmap`}
                            title={`Remove from the roadmap: clears its ${dateName} (or select its bar and press Delete)`}
                            disabled={busy}
                            onClick={() => onClear(item.id)}
                            className={cx(
                              "flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 opacity-0 hover:bg-hover hover:text-ink focus-visible:opacity-100 group-hover/name:opacity-100",
                              FOCUS,
                            )}
                          >
                            <CloseIcon size={14} />
                          </button>
                        )}
                      </div>
                      {/* Drawing a bar is a pointer shortcut; the Schedule button does it from the keyboard. */}
                      <div
                        data-track={item.id}
                        className={cx(
                          "relative shrink-0 border-b border-line/40",
                          !bar && "cursor-crosshair",
                        )}
                        style={{ width }}
                        onPointerDown={(event) => {
                          // The middle button pans: it selects nothing.
                          if (event.button === 1) return;
                          if (bar) onSelect(item.id);
                          else startDraw(event, item);
                        }}
                      >
                        {!bar && item.span && (
                          <div
                            aria-hidden
                            data-span={item.id}
                            title="Where its tasks are planned"
                            className="pointer-events-none absolute top-2 bottom-2 rounded-md border border-dashed border-ink-3/50"
                            style={{
                              left: x(item.span.start),
                              width: x(item.span.end) - x(item.span.start) + dayWidth,
                            }}
                          />
                        )}
                        {bar && item.milestone && (
                          <>
                            <button
                              type="button"
                              data-bar={item.id}
                              aria-label={`Milestone ${barLabel(item, bar, today)}`}
                              aria-pressed={isSelected}
                              title={
                                warning ||
                                `${bar.end}. Drag, or use ←/→, to move it; click or press Enter to open it; Delete or right-click to remove it from the roadmap.`
                              }
                              onPointerDown={(event) => startBar(event, item, bar)}
                              onKeyDown={(event) => barKey(event, item, bar)}
                              className={cx(
                                "absolute top-1/2 z-[5] flex size-5 -translate-x-1/2 -translate-y-1/2 cursor-grab items-center justify-center rounded active:cursor-grabbing",
                                done
                                  ? "text-ink-3"
                                  : overdue || pastDeadline
                                    ? "text-danger"
                                    : "text-rubric",
                                warning && "ring-2 ring-danger/60",
                                isSelected && "ring-2 ring-accent",
                                FOCUS,
                              )}
                              style={{ left: x(bar.end) + dayWidth / 2 }}
                            >
                              <Diamond
                                size={15}
                                aria-hidden
                                className={cx(!done && "fill-current")}
                              />
                            </button>
                            <span
                              className={cx(
                                "pointer-events-none absolute top-1/2 z-[4] -translate-y-1/2 rounded bg-canvas/85 px-1 text-xs whitespace-nowrap",
                                done ? "text-ink-3" : "text-ink-2",
                              )}
                              style={{ left: x(bar.end) + dayWidth / 2 + DIAMOND + 2 }}
                            >
                              {item.title}
                            </span>
                          </>
                        )}
                        {bar && !item.milestone && side !== "in" && (
                          <span
                            data-outside={side}
                            className={cx(
                              "pointer-events-none absolute top-1/2 z-[4] -translate-y-1/2 rounded bg-canvas/85 px-1 text-xs whitespace-nowrap",
                              done ? "text-ink-3" : "text-ink-2",
                            )}
                            style={
                              side === "right"
                                ? { left: x(bar.start) + barWidth + beyond + (flag ? 20 : 3) }
                                : { right: width - x(bar.start) + 3 }
                            }
                          >
                            {item.title}
                            {item.progress !== null && (
                              <span className="text-ink-3">{progress}</span>
                            )}
                          </span>
                        )}
                        {bar && flag && (
                          <span
                            title={
                              flag === "late" ? `Late: it ended ${bar.end}` : `Ends ${bar.end}`
                            }
                            className={cx(
                              "absolute top-1/2 z-[4] -translate-y-1/2",
                              flag === "late" ? "text-danger" : "text-high",
                            )}
                            style={{ left: x(bar.start) + barWidth + beyond + 5 }}
                          >
                            <PriorityIcon
                              size={13}
                              className="fill-current"
                              aria-label={flag === "late" ? "Late" : "Due soon"}
                            />
                          </span>
                        )}
                        {rowMarks?.get(item.id)?.map((stored) => {
                          const mark = placed(stored);
                          return (
                            <MilestoneButton
                              key={mark.key}
                              mark={mark}
                              overdue={mark.start < today}
                              handlers={markHandlers}
                              size={14}
                              // A rim, so it stands out from the bar it lies on.
                              className="top-1/2 z-[5] size-5 -translate-x-1/2 -translate-y-1/2 justify-center [&_svg]:drop-shadow-[0_0_1.5px_var(--color-raised)]"
                              style={{ left: x(mark.start) + dayWidth / 2 }}
                            />
                          );
                        })}
                        {bar && !item.milestone && (
                          <button
                            type="button"
                            data-bar={item.id}
                            aria-label={barLabel(item, bar, today)}
                            aria-pressed={isSelected}
                            title={
                              warning ||
                              `${bar.start} to ${bar.end}${progress}. Drag to move, drag an end to resize; ←/→ move, Alt or Ctrl+←/→ resize${openOnDoubleClick ? "; double-click or Enter opens it" : "; Enter opens it"}; Delete or right-click to remove it from the roadmap.`
                            }
                            onPointerDown={(event) => startBar(event, item, bar)}
                            onKeyDown={(event) => barKey(event, item, bar)}
                            className={cx(
                              "group/bar absolute top-1.5 bottom-1.5 flex cursor-grab items-center overflow-hidden rounded-md border text-left text-xs shadow-sm active:cursor-grabbing",
                              side === "in" && "px-2",
                              done
                                ? "border-line-strong bg-done/25 text-ink-3"
                                : "border-accent/60 bg-accent/20 text-ink",
                              (overdue || pastDeadline) && "border-danger/70",
                              warning && "ring-2 ring-danger/60",
                              isSelected && "ring-2 ring-accent",
                              FOCUS,
                            )}
                            style={{
                              left: x(bar.start),
                              width: barWidth,
                              ...(!done &&
                                !overdue &&
                                !pastDeadline &&
                                item.color && { borderColor: item.color }),
                            }}
                          >
                            {item.progress !== null && (
                              <span
                                aria-hidden
                                data-progress={Math.round(item.progress * 100)}
                                className="pointer-events-none absolute inset-y-0 left-0 bg-accent/35"
                                style={{
                                  width: `${item.progress * 100}%`,
                                  ...(item.color && { backgroundColor: item.color, opacity: 0.35 }),
                                }}
                              />
                            )}
                            <span
                              data-handle="start"
                              aria-hidden
                              className="absolute inset-y-0 left-0 z-[1] w-1.5 cursor-ew-resize hover:bg-accent/40"
                            />
                            <span
                              className={cx(
                                "pointer-events-none relative min-w-0",
                                barWidth < WRAP_WIDTH ? LINES[1] : lines.bar,
                              )}
                            >
                              {side === "in" && item.title}
                              {side === "in" && item.progress !== null && (
                                <span className="text-ink-3">{progress}</span>
                              )}
                            </span>
                            <span
                              data-handle="end"
                              aria-hidden
                              className="absolute inset-y-0 right-0 z-[1] w-1.5 cursor-ew-resize hover:bg-accent/40"
                            />
                          </button>
                        )}
                      </div>
                    </div>
                  </ContextMenu.Trigger>
                  <ContextMenu.Portal>
                    <ContextMenu.Content className={cx(MENU, "min-w-52")}>
                      <ContextMenu.Item className={MENU_ITEM} onSelect={() => onOpen(item.id)}>
                        <ExternalIcon size={14} /> {openLabel(item)}
                      </ContextMenu.Item>
                      {onToggleMilestone && (
                        <ContextMenu.Item
                          className={MENU_ITEM}
                          disabled={busy}
                          onSelect={() => onToggleMilestone(item.id)}
                        >
                          <Diamond size={14} />
                          {item.milestone ? "Not a milestone any more" : "Make it a milestone"}
                        </ContextMenu.Item>
                      )}
                      {bar ? (
                        <ContextMenu.Item
                          className={MENU_ITEM}
                          disabled={busy}
                          onSelect={() => onClear(item.id)}
                        >
                          <CloseIcon size={14} /> Remove from the roadmap
                          <span className="ml-auto pl-4 text-xs text-ink-3">Del</span>
                        </ContextMenu.Item>
                      ) : (
                        <ContextMenu.Item
                          className={MENU_ITEM}
                          disabled={busy}
                          onSelect={() => onBar(item.id, newBar(item, today))}
                        >
                          <CalendarPlusIcon size={14} /> Schedule from today
                        </ContextMenu.Item>
                      )}
                    </ContextMenu.Content>
                  </ContextMenu.Portal>
                </ContextMenu.Root>
              );
            })}
          </div>
        </div>
      </div>
      <div className="absolute right-4 bottom-4 z-40 flex items-center gap-1 rounded-xl border border-line-strong bg-overlay p-1.5 shadow-lg shadow-black/5">
        <IconButton
          label="Zoom out"
          title="Zoom out (-, or Ctrl+scroll)"
          onClick={() => zoomTo(nextWidth() / ZOOM_FACTOR)}
        >
          <Minus size={15} />
        </IconButton>
        {/* biome-ignore lint/a11y/useSemanticElements: a row of toggle buttons, not a form fieldset. */}
        <div role="group" aria-label="Timescale" className="flex items-center">
          {TIMESCALES.map((scale) => (
            <button
              key={scale.zoom}
              type="button"
              aria-pressed={zoom === scale.zoom}
              onClick={() => zoomTo(DAY_WIDTH[scale.zoom])}
              className={cx(
                "rounded-md px-2 py-1 text-xs hover:bg-hover",
                zoom === scale.zoom ? "bg-selected font-medium text-ink" : "text-ink-3",
                FOCUS,
              )}
            >
              {scale.label}
            </button>
          ))}
        </div>
        <IconButton
          label="Zoom in"
          title="Zoom in (+, or Ctrl+scroll)"
          onClick={() => zoomTo(nextWidth() * ZOOM_FACTOR)}
        >
          <Plus size={15} />
        </IconButton>
        <span aria-hidden className="mx-1 h-5 w-px bg-line" />
        <IconButton
          label="Fit view"
          title="Fit everything in view (0)"
          disabled={!extent}
          className="disabled:opacity-40"
          onClick={fitAll}
        >
          <Expand size={15} />
        </IconButton>
        <span aria-hidden className="mx-1 h-5 w-px bg-line" />
        <IconButton
          label="Shorter rows"
          title="Shorter rows"
          disabled={stepRowHeight(rowHeight, -1) === rowHeight}
          className="disabled:opacity-40"
          onClick={() => onRowHeight(stepRowHeight(rowHeight, -1))}
        >
          <ChevronsDownUp size={15} />
        </IconButton>
        <IconButton
          label="Taller rows"
          title="Taller rows: long names wrap onto more lines"
          disabled={stepRowHeight(rowHeight, 1) === rowHeight}
          className="disabled:opacity-40"
          onClick={() => onRowHeight(stepRowHeight(rowHeight, 1))}
        >
          <ChevronsUpDown size={15} />
        </IconButton>
      </div>
    </div>
  );
}
