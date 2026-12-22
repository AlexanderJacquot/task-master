// A project's epics on its page: the active epics it is home to, then the epics across
// projects that have tasks here. Shown once there is one.

import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { cx, FOCUS, SectionLabel } from "../../components/ui";
import { ACROSS_PROJECTS, type EpicStats, epicStats, NO_TASKS } from "../../lib/epics";
import type { Epic, Project } from "../../lib/types";
import { useStoreState } from "../../store/context";
import { EpicMark } from "./EpicMark";

/** The project's epics, and the ones across projects with an open or done task in it. */
export function projectEpics(
  project: Pick<Project, "id">,
  epics: Epic[],
  stats: Map<string, EpicStats>,
): { home: Epic[]; visiting: Epic[] } {
  const active = epics
    .filter((e) => e.state === "active")
    .sort((a, b) => (a.rank < b.rank ? -1 : 1));
  return {
    home: active.filter((e) => e.project_id === project.id),
    visiting: active.filter(
      (e) =>
        e.project_id === null &&
        (stats.get(e.id)?.places ?? []).some((p) => p.projectId === project.id),
    ),
  };
}

export function ProjectEpics({ project, className }: { project: Project; className?: string }) {
  const epics = useStoreState((s) => s.epics);
  const tasks = useStoreState((s) => s.tasks);
  const statuses = useStoreState((s) => s.statuses);
  const { home, visiting, stats } = useMemo(() => {
    const stats = epicStats(
      Object.values(tasks),
      Object.fromEntries(statuses.map((s) => [s.id, s])),
    );
    return { ...projectEpics(project, Object.values(epics), stats), stats };
  }, [epics, tasks, statuses, project]);
  if (!home.length && !visiting.length) return null;
  return (
    <section aria-label="Epics" className={className}>
      <div className="mb-1.5 flex items-center gap-2">
        <SectionLabel>Epics</SectionLabel>
        <span className="text-[12px] text-ink-3">{home.length}</span>
        <span className="flex-1" />
        <Link
          to="/epics"
          search={{}}
          className={cx(
            "rounded-md px-2 py-0.5 text-[13px] text-ink-2 hover:bg-hover hover:text-ink",
            FOCUS,
          )}
        >
          All epics
        </Link>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {home.map((e) => (
          <EpicChip key={e.id} epic={e} stats={stats.get(e.id) ?? NO_TASKS} />
        ))}
        {visiting.length > 0 && (
          <span
            className="self-center px-1 text-[12px] text-ink-3"
            title="Epics without a home project that have tasks here"
          >
            {ACROSS_PROJECTS}:
          </span>
        )}
        {visiting.map((e) => (
          <EpicChip key={e.id} epic={e} stats={stats.get(e.id) ?? NO_TASKS} />
        ))}
      </div>
    </section>
  );
}

function EpicChip({ epic, stats }: { epic: Epic; stats: EpicStats }) {
  const { done, total } = stats;
  return (
    <Link
      to="/epic/$epicId"
      params={{ epicId: epic.id }}
      search={{}}
      title={`${done} of ${total} done`}
      className={cx(
        "inline-flex max-w-64 items-center gap-2 rounded-lg border border-line px-2.5 py-1 text-[13px] text-ink-2 hover:bg-hover hover:text-ink",
        FOCUS,
      )}
    >
      <EpicMark epic={epic} />
      <span className="truncate">{epic.name}</span>
      <span className="h-1 w-8 shrink-0 overflow-hidden rounded-full bg-line-strong">
        <span
          className="block h-full bg-green-700 dark:bg-green-500"
          style={{ width: total ? `${(100 * done) / total}%` : 0 }}
        />
      </span>
      <span className="text-[12px] text-ink-3 tabular-nums">
        {done}/{total}
      </span>
    </Link>
  );
}
