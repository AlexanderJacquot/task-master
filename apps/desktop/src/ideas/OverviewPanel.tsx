import { Link } from "@tanstack/react-router";
import { Diamond } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { CloseIcon } from "../components/TaskIcons";
import { cx, Dot, FOCUS, IconButton } from "../components/ui";
import { useCalendarEvents } from "../features/calendar/useCalendarEvents";
import { EpicMark } from "../features/organize/EpicMark";
import { useOpenTask } from "../features/shell/useOpenTask";
import {
  addDays,
  formatDuration,
  formatTime,
  parseIso,
  type Span,
  timedSpans,
} from "../lib/calendar";
import { isoDate } from "../lib/dates";
import { readHours } from "../lib/planner";
import { todayTasks, type ViewContext } from "../lib/views";
import { scheduleTask } from "../store/actions";
import { useApi, useStoreState, useTaskStore } from "../store/context";
import { useIsMilestone, useMilestones } from "./milestones";
import {
  countdown,
  type DayLoad,
  dayLoad,
  fitTasks,
  type LoadState,
  loadState,
  needTime,
  upcoming,
} from "./overview";

const OPEN_KEY = "task-master.overview-panel";
const DAYS = 7;
const UPCOMING_SHOWN = 6;

export function useOverviewOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) !== "0";
    } catch {
      return true;
    }
  });
  return [
    open,
    (next) => {
      setOpen(next);
      try {
        localStorage.setItem(OPEN_KEY, next ? "1" : "0");
      } catch {
        // Not remembered; fine.
      }
    },
  ];
}

/** The calendar's working hours (its Plan mode keeps them on this machine). */
function loadHours() {
  try {
    return readHours(
      JSON.parse(localStorage.getItem("task-master.calendar-plan") ?? "null")?.hours,
    );
  } catch {
    return readHours(null);
  }
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * Beside Today: how full the day is, the week ahead, what comes next, and the free times
 * that would hold what is not on the calendar yet. It says nothing the list already does.
 * A small window has no room for it beside the task titles: it hides, with its button.
 */
export function OverviewPanel({ onClose }: { onClose(): void }) {
  const store = useTaskStore();
  const openTask = useOpenTask();
  const api = useApi();
  const taskMap = useStoreState((s) => s.tasks);
  const blockMap = useStoreState((s) => s.time_blocks);
  const meetings = useStoreState((s) => s.meetings);
  const epics = useStoreState((s) => s.epics);
  const projects = useStoreState((s) => s.projects);
  const statuses = useStoreState((s) => s.statuses);
  const isMilestone = useIsMilestone();
  const milestones = useMilestones();
  const now = useNow();
  const today = isoDate(new Date(now));
  const [hours] = useState(loadHours);

  const range = useMemo(() => {
    const after = addDays(today, DAYS);
    return {
      from: parseIso(today).getTime(),
      to: parseIso(after).getTime(),
      from_date: today,
      to_date: after,
    };
  }, [today]);
  const { events } = useCalendarEvents(api.calendar, range);
  const ctx: ViewContext = useMemo(
    () => ({ today, statuses: Object.fromEntries(statuses.map((s) => [s.id, s])), projects }),
    [today, statuses, projects],
  );
  const tasks = useMemo(() => Object.values(taskMap), [taskMap]);
  const busy: Span[] = useMemo(
    () => [
      ...timedSpans(events).filter((e) => e.event.show_as !== "free"),
      ...Object.values(meetings).flatMap((m) =>
        m.ended_at === null ? [] : [{ id: m.id, start_at: m.started_at, end_at: m.ended_at }],
      ),
    ],
    [events, meetings],
  );
  const blocks = useMemo(() => Object.values(blockMap), [blockMap]);
  const waiting = useMemo(
    () => needTime(tasks, blocks, ctx).filter((t) => !isMilestone(t)),
    [tasks, blocks, ctx, isMilestone],
  );
  const week = useMemo(
    () =>
      Array.from({ length: DAYS }, (_, i) =>
        dayLoad(addDays(today, i), { waiting, blocks, events: busy, hours, ctx }),
      ),
    [today, waiting, blocks, busy, hours, ctx],
  );
  const { fits, left, free } = useMemo(
    () => fitTasks(todayTasks(waiting, ctx), { days: [today], hours, now, blocks, events: busy }),
    [waiting, ctx, today, hours, now, blocks, busy],
  );
  const next = useMemo(
    () => upcoming(tasks, Object.values(epics), ctx, isMilestone, milestones),
    [tasks, epics, ctx, isMilestone, milestones],
  );
  const load = week[0];
  if (!load) return null;

  return (
    <aside
      aria-label="Overview"
      className="tex-sheet m-2 ml-0 flex max-[1180px]:hidden w-72 shrink-0 flex-col overflow-hidden rounded-2xl border border-line bg-raised shadow-xl shadow-black/10 clean:shadow-black/5"
    >
      <header className="flex items-center gap-2 border-b border-line py-2 pr-2 pl-4">
        <h2 className="flex-1 font-display text-[17px] tracking-wide">Overview</h2>
        <IconButton label="Close the overview" onClick={onClose}>
          <CloseIcon size={14} />
        </IconButton>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4">
        <Capacity load={load} free={free} />
        {fits.length > 0 && (
          <Section title="Free times today">
            <ul className="flex flex-col">
              {fits.slice(0, 4).map(({ task, start, end }) => (
                <li key={task.id}>
                  <button
                    type="button"
                    onClick={() => void scheduleTask(store, task.id, start, end)}
                    title={`Put “${task.title}” on the calendar, ${formatTime(start)} to ${formatTime(end)}`}
                    className={cx(
                      "group -mx-2 flex w-[calc(100%+1rem)] items-baseline gap-2.5 rounded-md px-2 py-1 text-left text-[13px] hover:bg-hover",
                      FOCUS,
                    )}
                  >
                    <span className="shrink-0 text-ink-3 tabular-nums group-hover:text-accent">
                      {formatTime(start)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-ink">{task.title}</span>
                    <span className="shrink-0 text-[12px] text-ink-3 tabular-nums">
                      {/* No estimate: an hour, as on the calendar. */}
                      {!task.estimate_min && "~"}
                      {formatDuration((end - start) / 60_000)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {left.length > 0 && (
              <p className="pt-1 text-[12px] text-ink-3">
                {left.length === 1 ? `“${left[0]?.title}” does` : `${left.length} tasks do`} not fit
                today
              </p>
            )}
          </Section>
        )}
        <Week week={week} today={today} />
        {next.length > 0 && (
          <Section title="Coming up">
            <ul className="flex flex-col">
              {next.slice(0, UPCOMING_SHOWN).map((item) => {
                const epic = item.kind === "epic" ? epics[item.id] : undefined;
                const row = cx(
                  "-mx-2 flex w-[calc(100%+1rem)] items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] hover:bg-hover",
                  FOCUS,
                );
                const face = (
                  <>
                    <span className="flex w-3.5 shrink-0 justify-center">
                      {epic ? (
                        <EpicMark epic={epic} size={12} />
                      ) : item.kind === "milestone" ? (
                        <Diamond
                          size={11}
                          aria-label="Milestone"
                          className="fill-current text-rubric"
                        />
                      ) : (
                        <Dot color={null} className="size-1.5" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-ink">{item.title}</span>
                    <span
                      className={cx(
                        "shrink-0 text-[12px] tabular-nums",
                        item.days <= 2 ? "font-medium text-ink" : "text-ink-3",
                      )}
                    >
                      {countdown(item.days)}
                    </span>
                  </>
                );
                return (
                  <li key={`${item.kind}:${item.id}`} title={item.date}>
                    {epic || !taskMap[item.id] ? (
                      // An epic opens its timeline, a plain milestone the roadmap it is on.
                      <Link to="/roadmap" search={epic ? { epic: epic.id } : {}} className={row}>
                        {face}
                      </Link>
                    ) : (
                      <button type="button" onClick={() => openTask(item.id)} className={row}>
                        {face}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {next.length > UPCOMING_SHOWN && (
              <p className="pt-1 text-[12px] text-ink-3">
                {next.length - UPCOMING_SHOWN} more in the next four weeks
              </p>
            )}
          </Section>
        )}
      </div>
    </aside>
  );
}

function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <div className="mb-1.5 flex items-baseline gap-2">
        <h3 className="flex-1 text-[12.5px] font-medium text-ink-2">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Today: the working day as a bar, with what is on the calendar and what is only estimated. */
function Capacity({ load, free }: { load: DayLoad; free: number }) {
  const planned = load.booked + load.unplaced;
  // Outside working days there is no day to fill: the bar shows the plan alone.
  const whole = Math.max(load.capacity, planned, 1);
  // What is on the calendar has its time already: only the rest needs the free time.
  const over = load.unplaced > free;
  const width = (minutes: number) => `${(minutes / whole) * 100}%`;
  return (
    <section aria-label="Today's capacity">
      <p className="text-[15px] text-ink">
        <span className="font-medium">{formatDuration(planned)}</span> planned
        <span className="text-ink-3">
          {" "}
          · {free > 0 ? `${formatDuration(free)} free` : "no free time left"}
        </span>
      </p>
      <div
        className="mt-2 flex h-2 gap-0.5 overflow-hidden rounded-full bg-hover"
        title={`On the calendar: ${formatDuration(load.booked)}. Estimated, not placed yet: ${formatDuration(load.unplaced)}.`}
      >
        {load.booked > 0 && (
          <span className="h-full bg-accent" style={{ width: width(load.booked) }} />
        )}
        {load.unplaced > 0 && (
          <span className="h-full bg-accent/35" style={{ width: width(load.unplaced) }} />
        )}
      </div>
      <p className="mt-1.5 text-[12px] text-ink-3">
        {[
          `${formatDuration(load.booked)} on the calendar`,
          load.unplaced > 0 && `${formatDuration(load.unplaced)} not placed`,
          load.unknown > 0 && `${load.unknown} without an estimate`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {over && (
        <p className="mt-1 text-[12px] text-danger">
          {formatDuration(load.unplaced - free)} more than the free time left
        </p>
      )}
    </section>
  );
}

const STATE_TEXT: Record<LoadState, string> = {
  off: "Day off",
  light: "Light",
  balanced: "Balanced",
  over: "Overloaded",
};
const PLOT = 56;

/** The next seven days, each against the working day (the line). */
function Week({ week, today }: { week: DayLoad[]; today: string }) {
  const [hover, setHover] = useState<string | null>(null);
  const capacity = Math.max(...week.map((d) => d.capacity));
  const top = Math.max(capacity * 1.25, ...week.map((d) => d.booked + d.unplaced), 1);
  const height = (minutes: number) => (minutes / top) * PLOT;
  const weekday = (iso: string, style: "short" | "long") =>
    parseIso(iso).toLocaleDateString(undefined, { weekday: style });
  const over = week.filter((d) => loadState(d) === "over");
  const shown = week.find((d) => d.iso === hover);
  const summary = shown
    ? `${weekday(shown.iso, "short")}: ${formatDuration(shown.booked + shown.unplaced)} · ${STATE_TEXT[loadState(shown)]}`
    : over.length
      ? `${over.map((d) => (d.iso === today ? "Today" : weekday(d.iso, "short"))).join(", ")} overloaded`
      : "Balanced";
  return (
    <Section
      title="Next 7 days"
      aside={
        <span
          className={cx("text-[12px]", !shown && over.length ? "text-danger" : "text-ink-3")}
          aria-live="polite"
        >
          {summary}
        </span>
      }
    >
      <ul className="relative flex gap-0.5">
        {capacity > 0 && (
          <li
            aria-hidden
            className="pointer-events-none absolute inset-x-0 border-t border-dashed border-ink-3/50"
            style={{ top: PLOT - height(capacity) }}
          />
        )}
        {week.map((day) => {
          const state = loadState(day);
          const total = day.booked + day.unplaced;
          return (
            <li
              key={day.iso}
              onPointerEnter={() => setHover(day.iso)}
              onPointerLeave={() => setHover(null)}
              className="flex flex-1 flex-col items-center gap-1 rounded-md hover:bg-hover"
            >
              <span className="sr-only">
                {weekday(day.iso, "long")}: {formatDuration(total)} planned, {STATE_TEXT[state]}
              </span>
              <span
                aria-hidden
                className="flex w-3.5 flex-col justify-end gap-0.5"
                style={{ height: PLOT }}
              >
                {day.unplaced > 0 && (
                  <span
                    className={cx("rounded-t", state === "over" ? "bg-danger/40" : "bg-accent/35")}
                    style={{ height: height(day.unplaced) }}
                  />
                )}
                {day.booked > 0 && (
                  <span
                    className={cx(
                      state === "over" ? "bg-danger" : "bg-accent",
                      day.unplaced === 0 && "rounded-t",
                    )}
                    style={{ height: height(day.booked) }}
                  />
                )}
                {total === 0 && <span className="h-0.5 rounded-full bg-ink-3/30" />}
              </span>
              <span
                aria-hidden
                className={cx(
                  "text-[11px]",
                  day.iso === today ? "font-medium text-ink" : "text-ink-3",
                  day.off && "opacity-60",
                )}
              >
                {weekday(day.iso, "short")}
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
