// The Epics page (/epics): every epic in one place, across projects first, then by home
// project, with progress, target date, home and state editable in the row.

import { Link, useNavigate } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Popover } from "radix-ui";
import { useMemo, useRef, useState } from "react";
import { DatePicker } from "../../components/DatePicker";
import { CrownIcon } from "../../components/TaskIcons";
import { Button, cx, FOCUS, INPUT, MENU, Select } from "../../components/ui";
import { isoDate } from "../../lib/dates";
import {
  ACROSS_PROJECTS,
  type EpicStats,
  epicRows,
  epicStats,
  HOME_HINT,
  isLate,
  NO_TASKS,
  placesLabel,
} from "../../lib/epics";
import type { Epic, EpicState, Project } from "../../lib/types";
import { createEpic, updateEpic } from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";
import { TitleCrest, TitleFlourish } from "../ornaments/Ornaments";
import { FoldChevron } from "../sidebar/FoldChevron";
import { useProjectOrder } from "../sidebar/useProjectOrder";
import { EpicMark } from "./EpicMark";
import { HomeProjectSelect, homeChoices } from "./HomeProjectSelect";
import { ProjectMark } from "./ProjectMark";

const STATES: Array<{ value: EpicState; label: string }> = [
  { value: "active", label: "Active" },
  { value: "done", label: "Done" },
  { value: "dropped", label: "Dropped" },
];

const HEIGHT = { group: 44, epic: 56, finished: 44 } as const;

export function EpicsPage() {
  const epics = useStoreState((s) => s.epics);
  const projects = useStoreState((s) => s.projects);
  const tasks = useStoreState((s) => s.tasks);
  const statuses = useStoreState((s) => s.statuses);
  const order = useProjectOrder();
  const [showFinished, setShowFinished] = useState(false);
  const scrollRef = useRef<HTMLElement>(null);

  const stats = useMemo(
    () => epicStats(Object.values(tasks), Object.fromEntries(statuses.map((s) => [s.id, s]))),
    [tasks, statuses],
  );
  const rows = useMemo(() => {
    const sorted = Object.values(epics).sort((a, b) => (a.rank < b.rank ? -1 : 1));
    return epicRows(sorted, projects, order, showFinished);
  }, [epics, projects, order, showFinished]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => HEIGHT[rows[i]?.kind ?? "epic"],
    getItemKey: (i) => rows[i]?.key ?? i,
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-end justify-between gap-4 px-10 pt-7 pb-4">
        <div>
          <h1 className="flex items-center gap-3 font-display text-[34px] leading-tight font-normal tracking-wide">
            <TitleCrest />
            <CrownIcon size={28} className="text-rubric" />
            Epics
          </h1>
          <TitleFlourish />
          <p className="mt-1 max-w-2xl text-sm text-ink-3">
            An epic groups tasks toward one outcome. {HOME_HINT}
          </p>
        </div>
        <NewEpicPopover />
      </header>
      {/* Only the list scrolls, so the virtualizer's offsets start at its first row. */}
      <section
        ref={scrollRef}
        aria-label="Epic list"
        className="min-h-0 flex-1 overflow-y-auto px-10 pb-7"
      >
        {rows.length === 0 ? (
          <p className="py-6 text-sm text-ink-3">
            No epics yet. Create one here, from a project's page, or by typing{" "}
            <code className="rounded bg-hover px-1">+epic:Name</code> in a new task.
          </p>
        ) : (
          <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const row = rows[item.index];
              if (!row) return null;
              return (
                <div
                  key={item.key}
                  className="absolute inset-x-0 top-0"
                  style={{ height: item.size, transform: `translateY(${item.start}px)` }}
                >
                  {row.kind === "group" ? (
                    <GroupHeading project={row.project} count={row.count} />
                  ) : row.kind === "finished" ? (
                    <button
                      type="button"
                      aria-expanded={row.open}
                      onClick={() => setShowFinished(!row.open)}
                      className={cx(
                        "relative mt-3 flex items-center gap-1.5 rounded-md px-2 py-1 pl-5 text-[13px] text-ink-3 hover:text-ink",
                        FOCUS,
                      )}
                    >
                      <FoldChevron open={row.open} size={12} />
                      Done & dropped ({row.count})
                    </button>
                  ) : (
                    <EpicLine
                      epic={row.epic}
                      stats={stats.get(row.epic.id) ?? NO_TASKS}
                      projects={projects}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

/** "Across projects", or the home project's name (a link to it), with the epic count. */
function GroupHeading({ project, count }: { project: Project | null; count: number }) {
  return (
    <h2 className="flex h-full items-end gap-2 border-b border-line px-2 pb-1.5 text-[13px] font-medium text-ink-2">
      {project ? (
        <Link
          to="/project/$projectId"
          params={{ projectId: project.id }}
          search={{}}
          className={cx("flex min-w-0 items-center gap-2 rounded hover:underline", FOCUS)}
        >
          <ProjectMark project={project} />
          <span className={cx("truncate", project.archived_at !== null && "text-ink-3")}>
            {project.name}
          </span>
        </Link>
      ) : (
        <span title="Epics without a home project: any task can join them">{ACROSS_PROJECTS}</span>
      )}
      <span className="text-ink-3 tabular-nums">{count}</span>
    </h2>
  );
}

function EpicLine({
  epic,
  stats,
  projects,
}: {
  epic: Epic;
  stats: EpicStats;
  projects: Record<string, Project>;
}) {
  const store = useTaskStore();
  const { done, total } = stats;
  const where = placesLabel(epic, stats.places, projects);
  const finished = epic.state !== "active";
  return (
    <div className="flex h-full items-center gap-3 border-b border-line/60 px-2">
      <Link
        to="/epic/$epicId"
        params={{ epicId: epic.id }}
        search={{}}
        className={cx("flex min-w-0 flex-1 items-center gap-2.5 rounded-md py-1", FOCUS)}
      >
        <EpicMark epic={epic} size={16} />
        <span className="min-w-0">
          <span
            className={cx("block truncate text-[14.5px] hover:underline", finished && "text-ink-3")}
          >
            {epic.name}
          </span>
          <span className="block truncate text-[12px] text-ink-3">
            {total === 0 ? "No tasks yet" : where || `${total} ${total === 1 ? "task" : "tasks"}`}
          </span>
        </span>
      </Link>
      <span
        className="flex w-32 shrink-0 items-center gap-2 text-[12.5px] text-ink-3 tabular-nums"
        title={`${done} of ${total} done`}
      >
        <span className="block h-1.5 w-16 overflow-hidden rounded-full bg-line-strong">
          <span
            className="block h-full bg-green-700 dark:bg-green-500"
            style={{ width: total ? `${(100 * done) / total}%` : 0 }}
          />
        </span>
        {done}/{total}
      </span>
      <DatePicker
        aria-label={`Target date of ${epic.name}`}
        value={epic.target_date}
        placeholder="No target"
        onValueChange={(target_date) => void updateEpic(store, epic.id, [{ target_date }])}
        className={cx("w-28 shrink-0", isLate(epic, isoDate()) && "text-danger")}
      />
      <HomeProjectSelect epic={epic} className="w-44 shrink-0" />
      <Select
        aria-label={`State of ${epic.name}`}
        value={epic.state}
        onValueChange={(state) => void updateEpic(store, epic.id, [{ state }])}
        options={STATES}
        className="w-28 shrink-0"
      />
    </div>
  );
}

/** New epic: a name and where it lives (across projects, or a home project), then opens it. */
function NewEpicPopover() {
  const store = useTaskStore();
  const navigate = useNavigate();
  const projects = useStoreState((s) => s.projects);
  const teamIds = useStoreState((s) => s.teamIds);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [home, setHome] = useState("");
  // A new epic is personal: the personal projects can be its home (ADR 033).
  const choices = useMemo(
    () => homeChoices({ id: "", project_id: null }, projects, teamIds),
    [projects, teamIds],
  );
  const submit = async () => {
    if (!name.trim()) return;
    setOpen(false);
    setName("");
    const id = await createEpic(store, name, home || null);
    if (id) void navigate({ to: "/epic/$epicId", params: { epicId: id }, search: {} });
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button size="sm" variant="primary">
          <CrownIcon size={14} />
          New epic
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label="New epic"
          className={cx(MENU, "flex w-80 flex-col gap-2 p-3")}
        >
          <input
            aria-label="Epic name"
            placeholder="Epic name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              void submit();
            }}
            className={cx(INPUT, "py-1")}
          />
          <Select
            aria-label="Home project of the new epic"
            value={home}
            onValueChange={setHome}
            options={[
              { value: "", label: ACROSS_PROJECTS },
              ...choices.map((p) => ({
                value: p.id,
                label: p.name,
                icon: <ProjectMark project={p} />,
              })),
            ]}
          />
          <p className="text-[12px] text-ink-3">{HOME_HINT}</p>
          <Button
            size="sm"
            variant="primary"
            className="self-end"
            disabled={!name.trim()}
            onClick={() => void submit()}
          >
            Create epic
          </Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
