import { Diamond } from "lucide-react";
import { useMemo } from "react";
import { cx, FOCUS } from "../components/ui";
import { dayNumber } from "../features/roadmap/timeline";
import { type Landmark, labelsThatFit, textWidth } from "./landmarks";

export const LANDMARK_HEIGHT = 26;

/** Milestones and all-day events on one line under the scale, each on its date. */
export function LandmarkLane({
  landmarks,
  from,
  days,
  dayWidth,
  left,
  hovered,
  onHover,
  onOpen,
}: {
  landmarks: Landmark[];
  /** The first day drawn (a day number), and how many. */
  from: number;
  days: number;
  dayWidth: number;
  /** The width of the name column beside it. */
  left: number;
  hovered: string | null;
  onHover(key: string | null): void;
  onOpen(mark: Landmark, rect: DOMRect): void;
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
          left: mark.kind === "milestone" ? x + width / 2 - 6 : x,
          mark: mark.kind === "milestone" ? 12 : Math.max(width, 4),
          width: textWidth(mark.title) + (mark.kind === "milestone" ? 18 : 12),
          first: mark.kind === "milestone",
        })),
      ),
    [placed],
  );
  return (
    <div className="flex" style={{ height: LANDMARK_HEIGHT }}>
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
          const hover = {
            onPointerEnter: () => onHover(mark.key),
            onPointerLeave: () => onHover(null),
          };
          const label = labelled.has(mark.key) || hovered === mark.key;
          const when = mark.start === mark.end ? mark.start : `${mark.start} to ${mark.end}`;
          return mark.kind === "milestone" ? (
            <li key={mark.key}>
              <button
                type="button"
                aria-label={`Milestone ${mark.title}, ${when}`}
                title={`${mark.title}, ${when}`}
                onClick={(e) => onOpen(mark, e.currentTarget.getBoundingClientRect())}
                onFocus={() => onHover(mark.key)}
                onBlur={() => onHover(null)}
                {...hover}
                className={cx(
                  // Over an event's box, which its label may reach.
                  "absolute top-0.5 bottom-0.5 z-[1] flex items-center gap-1.5 rounded whitespace-nowrap text-ink",
                  label && "bg-raised",
                  hovered === mark.key && "z-[2]",
                  FOCUS,
                )}
                style={{ left: x + width / 2 - 6 }}
              >
                <Diamond
                  size={12}
                  aria-hidden
                  className={cx("shrink-0 text-rubric", !mark.done && "fill-current")}
                />
                {label && <span className="pr-1.5">{mark.title}</span>}
              </button>
            </li>
          ) : (
            <li
              key={mark.key}
              title={`${mark.title}, ${when}`}
              {...hover}
              className={cx(
                "absolute top-1 bottom-1 flex items-center rounded bg-ink/[0.06] px-1.5 whitespace-nowrap text-ink-2",
                hovered === mark.key && "z-[2]",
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
