import { Diamond } from "lucide-react";
import { type KeyboardEvent, type PointerEvent, useMemo } from "react";
import { cx, FOCUS } from "../../components/ui";
import { type Landmark, labelsThatFit, textWidth } from "./landmarks";
import { dayNumber } from "./timeline";

export const LANE_HEIGHT = 26;

/** What a diamond answers to, on the line and on an epic's row. */
export type MarkHandlers = {
  onPointerDown(event: PointerEvent, mark: Landmark): void;
  onKeyDown(event: KeyboardEvent, mark: Landmark): void;
  onOpen(mark: Landmark): void;
  onHover(key: string | null): void;
};

/** A milestone's diamond: drag or ←/→ move it, a click or Enter opens its task. */
export function MilestoneButton({
  mark,
  overdue,
  label = false,
  size = 13,
  className,
  style,
  handlers,
}: {
  mark: Landmark;
  overdue: boolean;
  /** Writes its name beside it. */
  label?: boolean;
  size?: number;
  className?: string;
  style?: React.CSSProperties;
  handlers: MarkHandlers;
}) {
  const done = !!mark.task?.done;
  return (
    <button
      type="button"
      data-milestone={mark.task?.id}
      aria-label={`Milestone ${mark.title}, ${mark.start}`}
      title={`${mark.title}, ${mark.start}. Drag, or use ←/→, to move it; click to open it.`}
      onPointerDown={(event) => handlers.onPointerDown(event, mark)}
      onKeyDown={(event) => handlers.onKeyDown(event, mark)}
      // A press is captured by the chart, which opens it on release: this is for clicks
      // that are not a pointer's (assistive technology).
      onClick={(event) => event.detail === 0 && handlers.onOpen(mark)}
      onPointerEnter={() => handlers.onHover(mark.key)}
      onPointerLeave={() => handlers.onHover(null)}
      onFocus={() => handlers.onHover(mark.key)}
      onBlur={() => handlers.onHover(null)}
      className={cx(
        "absolute flex cursor-grab items-center rounded-sm whitespace-nowrap active:cursor-grabbing",
        FOCUS,
        className,
      )}
      style={style}
    >
      <Diamond
        size={size}
        aria-hidden
        className={cx(
          "shrink-0",
          done ? "fill-raised text-ink-3" : "fill-current",
          !done && (overdue ? "text-danger" : "text-rubric"),
        )}
      />
      {label && <span className="pr-1.5 pl-1.5 text-ink">{mark.title}</span>}
    </button>
  );
}

/** Milestones and all-day events on one line under the scale, each on its date. */
export function LandmarkLane({
  landmarks,
  from,
  days,
  dayWidth,
  left,
  today,
  hovered,
  handlers,
}: {
  landmarks: Landmark[];
  /** The first day drawn (a day number), and how many. */
  from: number;
  days: number;
  dayWidth: number;
  /** The width of the name column beside it. */
  left: number;
  today: string;
  hovered: string | null;
  handlers: MarkHandlers;
}) {
  const placed = useMemo(
    () =>
      landmarks
        .map((mark) => ({
          mark,
          x: (dayNumber(mark.start) - from) * dayWidth,
          width: (dayNumber(mark.end) - dayNumber(mark.start) + 1) * dayWidth,
        }))
        .filter(({ x, width }) => x + width > 0 && x < days * dayWidth),
    [landmarks, from, days, dayWidth],
  );
  const labelled = useMemo(
    () =>
      labelsThatFit(
        placed.map(({ mark, x, width }) => ({
          key: mark.key,
          left: mark.task ? x + width / 2 - 7 : x,
          mark: mark.task ? 14 : Math.max(width, 4),
          width: textWidth(mark.title) + (mark.task ? 24 : 12),
          first: !!mark.task,
        })),
      ),
    [placed],
  );
  return (
    <div className="flex" style={{ height: LANE_HEIGHT }}>
      <div
        className="sticky left-0 z-10 flex shrink-0 items-center border-r border-b border-line bg-raised px-4 text-xs text-ink-3"
        style={{ width: left }}
      >
        Milestones and events
      </div>
      <ul
        aria-label="Milestones and events"
        className="relative shrink-0 border-b border-line bg-raised text-xs"
        style={{ width: days * dayWidth }}
      >
        {placed.map(({ mark, x, width }) => {
          const near = hovered === mark.key;
          const label = near || labelled.has(mark.key);
          return mark.task ? (
            <li key={mark.key}>
              <MilestoneButton
                mark={mark}
                overdue={mark.start < today}
                label={label}
                handlers={handlers}
                className={cx(
                  "top-0.5 bottom-0.5",
                  // Over an event's box, which its name may reach.
                  label && "bg-raised",
                  near ? "z-[2]" : "z-[1]",
                  // A name shown only while pointed at may cover the next diamond: the
                  // pointer goes through it, so that one can still be taken.
                  !labelled.has(mark.key) && "pointer-events-none [&_svg]:pointer-events-auto",
                )}
                style={{ left: x + width / 2 - 6.5 }}
              />
            </li>
          ) : (
            <li
              key={mark.key}
              title={`${mark.title}, ${mark.start === mark.end ? mark.start : `${mark.start} to ${mark.end}`}`}
              onPointerEnter={() => handlers.onHover(mark.key)}
              onPointerLeave={() => handlers.onHover(null)}
              className={cx(
                "absolute top-1 bottom-1 flex items-center rounded bg-ink/[0.06] px-1.5 whitespace-nowrap text-ink-2",
                near && "z-[2]",
              )}
              style={{ left: x, width: Math.max(width, 4) }}
            >
              {label && <span>{mark.title}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
