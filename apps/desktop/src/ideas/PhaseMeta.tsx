import { useMemo } from "react";
import { cx } from "../components/ui";
import { dateLabel } from "../features/roadmap/RoadmapChart";
import { loadLayout } from "../features/roadmap/saved";
import { isoDate } from "../lib/dates";
import type { Epic } from "../lib/types";
import { useStoreState } from "../store/context";
import { type Phase, phasesOf } from "./phases";

const R = 6;
const AROUND = 2 * Math.PI * R;

/** A small ring that fills with the share done, in the green of the epics' bars. */
export function ProgressRing({ done, total }: { done: number; total: number }) {
  const share = total ? done / total : 0;
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden className="shrink-0 -rotate-90">
      <circle cx={8} cy={8} r={R} fill="none" strokeWidth={2.5} className="stroke-ink-3/25" />
      {share > 0 && (
        <circle
          cx={8}
          cy={8}
          r={R}
          fill="none"
          strokeWidth={2.5}
          strokeDasharray={`${share * AROUND} ${AROUND}`}
          className="stroke-done"
        />
      )}
    </svg>
  );
}

/** The phases among `epics`, with the roadmap's dates and starts (this machine's). */
export function usePhases(epics: Epic[]): Phase[] {
  const tasks = useStoreState((s) => s.tasks);
  const statuses = useStoreState((s) => s.statuses);
  return useMemo(
    () => phasesOf(epics, Object.values(tasks), statuses, loadLayout().starts),
    [epics, tasks, statuses],
  );
}

/** "Dec 14 – Dec 24 · ring 3/7", in plain text; the end turns red once it is past. */
export function PhaseMeta({ phase }: { phase: Phase }) {
  const today = isoDate();
  const { dates, done, total } = phase;
  const late = !!dates && dates.end < today && done < total;
  return (
    <span className="flex min-w-0 items-center gap-2.5 font-sans text-[12.5px] font-normal tracking-normal text-ink-3">
      {dates && (
        <span
          className={cx("truncate tabular-nums", late && "text-danger")}
          title={late ? "Past its target date" : "From the roadmap: its start and target date"}
        >
          {dateLabel(dates.start, today)} – {dateLabel(dates.end, today)}
        </span>
      )}
      <span className="flex shrink-0 items-center gap-1 tabular-nums" title="Tasks done">
        <ProgressRing done={done} total={total} />
        {done}/{total}
      </span>
    </span>
  );
}

/** The same on an epic's swimlane. */
export function LanePhase({ epicId }: { epicId: string }) {
  const epic = useStoreState((s) => s.epics[epicId]);
  const list = useMemo(() => (epic ? [epic] : []), [epic]);
  const phase = usePhases(list)[0];
  return phase ? <PhaseMeta phase={phase} /> : null;
}
