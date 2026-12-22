// /agents (ADR 017): the Claude plan's 5-hour and weekly usage (read with Claude Code's
// sign-in, refreshed every 5 minutes while open); what agents cost and how long they
// worked, against the spend limits;
// what they are doing and did; and the agents' own tasks, kept apart from the user's views.
// Claude Code sessions run in a terminal count too (M21, ADR 028): read from their
// transcripts, filed under a project by folder or by hand. Filtered by project, period and
// where sessions come from. Lists are capped (50 sessions, 100 tasks), so none is
// virtualized.

import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AgentsIcon as Bot, CloseIcon, StopIcon } from "../../components/TaskIcons";
import { cx, FOCUS, IconButton, SectionLabel, Select, TaskCheck } from "../../components/ui";
import { formatAgo, isoDate } from "../../lib/dates";
import type {
  AgentProvider,
  AgentSession,
  PlanUsage,
  Project,
  SpendLimits,
  Task,
  TerminalSession,
} from "../../lib/types";
import { isOpen } from "../../lib/views";
import {
  adoptTask,
  createProject,
  removeTerminalSession,
  setTerminalSessionProject,
  toggleDone,
} from "../../store/actions";
import { useApi, useStoreState, useTaskStore } from "../../store/context";
import { useNow } from "../calendar/TimeGrid";
import { EpicMark } from "../organize/EpicMark";
import { ProjectMark } from "../organize/ProjectMark";
import { useOpenTask } from "../shell/useOpenTask";
import { StateBadge } from "./SessionChip";
import {
  folderName,
  formatCost,
  formatDayHeading,
  formatDuration,
  isActive,
  sessionsByDay,
  sortedSessions,
} from "./sessions";
import {
  countedSessions,
  formatReset,
  inFilter,
  type LimitStatus,
  limitStatuses,
  PERIOD_LABEL,
  type PeriodFilter,
  planTone,
  SOURCE_LABEL,
  type SourceFilter,
  sessionProject,
  type UsageFilter,
  usageByProject,
  usageOf,
} from "./usage";

const MAX_SESSIONS = 50;
const MAX_TASKS = 100;
const FILTER_KEY = "task-master.agents.filter";
const panel = "rounded-xl border border-line bg-raised p-4";
/** The project filter's name for sessions without a project. */
const NO_PROJECT = "No project";

/** A finished session in the Recent list: the app's own, or one run in a terminal. */
type Recent =
  | { kind: "app"; session: AgentSession; started_at: number }
  | { kind: "terminal"; session: TerminalSession; started_at: number };

function loadFilter(): UsageFilter {
  try {
    const saved = JSON.parse(localStorage.getItem(FILTER_KEY) ?? "{}") as Partial<UsageFilter>;
    const period =
      saved.period && Object.hasOwn(PERIOD_LABEL, saved.period) ? saved.period : "month";
    const source = saved.source && Object.hasOwn(SOURCE_LABEL, saved.source) ? saved.source : "all";
    return { project: typeof saved.project === "string" ? saved.project : "", period, source };
  } catch {
    return { project: "", period: "month", source: "all" };
  }
}

/** Spend limits from this device's agent settings; none outside the desktop app. */
function useLimits(): SpendLimits | null {
  const api = useApi().agents;
  const [limits, setLimits] = useState<SpendLimits | null>(null);
  useEffect(() => {
    if (!api) return;
    let live = true;
    api.settings().then(
      (s) => live && setLimits(s.limits ?? null),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api]);
  return limits;
}

export function AgentsPage() {
  const store = useTaskStore();
  const sessions = useStoreState((s) => s.agent_sessions);
  const terminal = useStoreState((s) => s.terminal_sessions);
  const tasks = useStoreState((s) => s.tasks);
  const projects = useStoreState((s) => s.projects);
  const statuses = useStoreState((s) => s.statuses);
  const now = useNow();
  const limits = useLimits();
  const [filter, setFilterState] = useState(loadFilter);
  const [showClosed, setShowClosed] = useState(false);
  const setFilter = (patch: Partial<UsageFilter>) => {
    const next = { ...filter, ...patch };
    setFilterState(next);
    try {
      localStorage.setItem(FILTER_KEY, JSON.stringify(next));
    } catch {
      // Not kept; the filter still applies.
    }
  };
  const ctx = useMemo(
    () => ({ statuses: Object.fromEntries(statuses.map((s) => [s.id, s])) }),
    [statuses],
  );
  const projectOptions = Object.values(projects)
    .filter((p) => !p.deleted_at)
    .sort((a, b) => a.name.localeCompare(b.name));
  // A focused project that was deleted falls back to all.
  const project = filter.project === "inbox" || projects[filter.project] ? filter.project : "";
  const source = filter.source ?? "all";
  const view = { ...filter, project, source };

  const all = sortedSessions(sessions);
  const everything = countedSessions(all, Object.values(terminal), tasks, projects);
  const counted = everything.filter((c) => inFilter(c, view, now));
  const countedIds = new Set(counted.map((c) => c.id));
  const showApp = source !== "terminal";
  const inProject = all.filter((s) => !project || sessionProject(s, tasks) === project);
  const active = showApp ? inProject.filter(isActive) : [];
  const ended: Recent[] = [
    ...all
      .filter((s) => !isActive(s) && countedIds.has(s.id))
      .map((session): Recent => ({ kind: "app", session, started_at: session.started_at })),
    ...Object.values(terminal)
      .filter((t) => countedIds.has(t.id))
      .map((session): Recent => ({ kind: "terminal", session, started_at: session.started_at })),
  ].sort((a, b) => b.started_at - a.started_at);
  const recent = ended.slice(0, MAX_SESSIONS);
  const usage = usageOf(counted);
  const byProject = project ? [] : usageByProject(counted);
  const meters = limitStatuses(everything, limits, now);

  // Agent tasks under the user's task they belong to (the nearest non-agent ancestor).
  const { groups, totalTasks } = useMemo(() => {
    const matching = Object.values(tasks)
      .filter(
        (t) =>
          t.owner === "agent" &&
          (showClosed || isOpen(t, ctx)) &&
          (!project || (t.project_id ?? "inbox") === project),
      )
      .sort((a, b) => b.updated_at - a.updated_at);
    const agentTasks = matching.slice(0, MAX_TASKS);
    const owner = (t: Task): Task | undefined => {
      let parent = t.parent_id ? tasks[t.parent_id] : undefined;
      for (let i = 0; parent && parent.owner === "agent" && i < 64; i++) {
        parent = parent.parent_id ? tasks[parent.parent_id] : undefined;
      }
      return parent;
    };
    const map = new Map<string, { root: Task | undefined; items: Task[] }>();
    for (const task of agentTasks) {
      const root = owner(task);
      const key = root?.id ?? "";
      const group = map.get(key) ?? { root, items: [] };
      group.items.push(task);
      map.set(key, group);
    }
    return { groups: [...map.values()], totalTasks: matching.length };
  }, [tasks, ctx, showClosed, project]);

  const periodName = PERIOD_LABEL[view.period].toLowerCase();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-10 py-7">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-3 font-display text-[34px] font-normal tracking-wide">
            <Bot size={28} className="text-rubric" />
            Agents
          </h1>
          <p className="mt-1 text-sm text-ink-3">
            What agents cost and did, and the tasks they keep for themselves.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <div className="text-xs text-ink-3">
            Project
            <Select
              aria-label="Project"
              value={project}
              onValueChange={(p) => setFilter({ project: p })}
              create={{
                label: "New project…",
                placeholder: "Project name",
                onCreate: async (name) => {
                  const id = await createProject(store, name);
                  if (id) setFilter({ project: id });
                  return id;
                },
              }}
              options={[
                { value: "", label: "All projects" },
                { value: "inbox", label: NO_PROJECT },
                ...projectOptions.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
          </div>
          <div className="text-xs text-ink-3">
            Sessions
            <Select
              aria-label="Sessions"
              value={source}
              onValueChange={(s) => setFilter({ source: s as SourceFilter })}
              options={(Object.keys(SOURCE_LABEL) as SourceFilter[]).map((s) => ({
                value: s,
                label: SOURCE_LABEL[s],
              }))}
            />
          </div>
          <div className="text-xs text-ink-3">
            Period
            <Select
              aria-label="Period"
              value={view.period}
              onValueChange={(period) => setFilter({ period: period as PeriodFilter })}
              options={(Object.keys(PERIOD_LABEL) as PeriodFilter[]).map((p) => ({
                value: p,
                label: PERIOD_LABEL[p],
              }))}
            />
          </div>
        </div>
      </header>

      <section aria-label="Usage" className="mb-7 flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Tile
            label="Spent"
            value={formatCost(usage.costMicros) ?? ""}
            detail={
              usage.sessions
                ? `${formatCost(Math.round(usage.costMicros / usage.sessions))} per session`
                : `Nothing ${periodName === "all time" ? "yet" : periodName}`
            }
          />
          <Tile
            label="Agent time"
            value={formatDuration(usage.durationMs)}
            detail="Time the agent worked, not waiting"
          />
          <Tile
            label="Sessions"
            value={String(usage.sessions)}
            detail={`${active.length} running now`}
          />
          <Tile label="Turns" value={String(usage.turns)} detail="Round trips with the model" />
        </div>
        <p className="text-xs text-ink-3">
          {PERIOD_LABEL[view.period]}
          {project && `, ${project === "inbox" ? NO_PROJECT : projects[project]?.name}`}
          {source !== "all" && `, ${SOURCE_LABEL[source].toLowerCase()}`}. A session counts when it
          was last active; its cost arrives when a run ends. <ScanTerminal />
        </p>
      </section>

      <PlanLimits now={now} />

      <Limits meters={meters} />

      {byProject.length > 1 && (
        <ProjectBreakdown
          rows={byProject}
          projects={projects}
          onFocus={(id) => setFilter({ project: id })}
        />
      )}

      <section aria-label="Active" className="mb-7 flex flex-col gap-2">
        <SectionLabel>Active</SectionLabel>
        {active.length === 0 ? (
          <p className="text-xs text-ink-3">Nothing running. Use "Send to agent" on a task.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {active.map((s) => (
              <SessionRow key={s.id} session={s} task={tasks[s.task_id]} showProject={!project} />
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Recent sessions" className="mb-7 flex flex-col gap-2">
        <SectionLabel>Recent sessions</SectionLabel>
        {recent.length === 0 ? (
          <p className="text-xs text-ink-3">No finished sessions {periodName}.</p>
        ) : (
          sessionsByDay(recent).map(({ day, sessions: list }) => {
            const label = formatDayHeading(day, isoDate(new Date(now)));
            const spent = formatCost(
              list.reduce((sum, item) => sum + (item.session.cost_usd_micros ?? 0), 0),
            );
            return (
              <div key={day} className="flex flex-col gap-1">
                <h3 className="mt-1 flex items-center gap-3 px-2 text-xs text-ink-3">
                  <span className="shrink-0 font-medium text-ink-2">{label}</span>
                  <span aria-hidden className="h-px flex-1 bg-line" />
                  <span className="shrink-0 tabular-nums">
                    {list.length} {list.length === 1 ? "session" : "sessions"}
                    {spent && ` · ${spent}`}
                  </span>
                </h3>
                <ul aria-label={label} className="flex flex-col gap-1">
                  {list.map((item) =>
                    item.kind === "app" ? (
                      <SessionRow
                        key={item.session.id}
                        session={item.session}
                        task={tasks[item.session.task_id]}
                        showProject={!project}
                        timeOfDay
                      />
                    ) : (
                      <TerminalRow key={item.session.id} session={item.session} />
                    ),
                  )}
                </ul>
              </div>
            );
          })
        )}
        {ended.length > MAX_SESSIONS && (
          <p className="text-xs text-ink-3">
            The latest {MAX_SESSIONS} of {ended.length}; older ones stay on their tasks, and the
            totals above count them all.
          </p>
        )}
      </section>

      <section aria-label="Agent tasks" className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <SectionLabel>Agent tasks</SectionLabel>
          <label className="flex items-center gap-2 text-xs text-ink-2">
            <input
              type="checkbox"
              checked={showClosed}
              onChange={(e) => setShowClosed(e.target.checked)}
              className="accent-accent"
            />
            Show finished
          </label>
        </div>
        {groups.length === 0 ? (
          <p className="text-xs text-ink-3">Agents add tasks here to plan and track their work.</p>
        ) : (
          groups.map((group) => (
            <AgentTaskGroup key={group.root?.id ?? "none"} root={group.root} items={group.items} />
          ))
        )}
        {totalTasks > MAX_TASKS && (
          <p className="text-xs text-ink-3">
            The {MAX_TASKS} most recently updated of {totalTasks}; search finds the others.
          </p>
        )}
      </section>
    </div>
  );
}

function Tile({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className={panel}>
      <p className="text-xs font-medium text-ink-2">{label}</p>
      <p className="my-1 font-display text-3xl tabular-nums">{value}</p>
      <p className="text-xs text-ink-3">{detail}</p>
    </div>
  );
}

/** How often the plan usage is read again while the page is open. */
const PLAN_REFRESH_MS = 5 * 60_000;
const PLAN_FILL = { ok: "bg-accent", close: "bg-high", full: "bg-rubric" } as const;

type PlanState =
  | { kind: "loading" }
  | { kind: "ok"; usage: PlanUsage }
  | { kind: "error"; message: string; usage: PlanUsage | null };

/** The active provider's quota windows: Claude plan (/usage) or Antigravity (agy usage). */
function PlanLimits({ now }: { now: number }) {
  const api = useApi().agents;
  const [provider, setProvider] = useState<AgentProvider>("claude");
  const [state, setState] = useState<PlanState>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    if (!api) return;
    setBusy(true);
    try {
      const [settings, usage] = await Promise.all([
        api.settings().catch(() => null),
        api.planUsage(),
      ]);
      if (settings) setProvider(settings.provider);
      setState({ kind: "ok", usage });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      void api.settings().then(
        (s) => setProvider(s.provider),
        () => undefined,
      );
      // Keep the last reading on screen under the error.
      setState((prev) => ({
        kind: "error",
        message,
        usage: prev.kind === "loading" ? null : prev.usage,
      }));
    } finally {
      setBusy(false);
    }
  }, [api]);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), PLAN_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);
  if (!api) return null;

  const usage = state.kind === "loading" ? null : state.usage;
  const isAntigravity = provider === "antigravity" || usage?.plan === "antigravity";
  const plan =
    !isAntigravity && usage?.plan
      ? `${usage.plan[0]?.toUpperCase()}${usage.plan.slice(1)} plan`
      : null;
  const heading = isAntigravity ? "Antigravity quota" : "Claude plan";
  return (
    <section aria-label={heading} className="mb-7 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <SectionLabel>
          {heading}
          {plan && ` · ${plan}`}
        </SectionLabel>
        <span className="flex items-center gap-2 text-xs text-ink-3">
          {usage && `Updated ${formatAgo(usage.fetched_at, now)}`}
          <button
            type="button"
            disabled={busy}
            onClick={() => void refresh()}
            className={`rounded text-accent enabled:hover:underline disabled:opacity-60 ${FOCUS}`}
          >
            {busy ? "Reading…" : "Refresh"}
          </button>
        </span>
      </div>
      {state.kind === "error" && <p className="text-xs text-rubric">{state.message}</p>}
      {state.kind === "loading" && <p className="text-xs text-ink-3">Reading usage…</p>}
      {usage && usage.windows.length === 0 && (
        <p className="text-xs text-ink-3">
          {isAntigravity
            ? "Antigravity reported no quota windows."
            : "Anthropic reported no usage windows for this plan."}
        </p>
      )}
      {usage && usage.windows.length > 0 && (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {usage.windows.map((w) => {
            const used = w.percent ?? 0;
            const percent = Math.round(used);
            const tone = planTone(used);
            return (
              <li key={w.kind} className={panel}>
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="font-medium text-ink-2">{w.label}</span>
                  <span className="text-ink-3 tabular-nums">{percent}% used</span>
                </div>
                {/* biome-ignore lint/a11y/useSemanticElements: a styled bar, as for spend limits */}
                <div
                  role="meter"
                  aria-label={`${w.label} usage`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.min(100, percent)}
                  className="my-2 h-2 overflow-hidden rounded-full bg-hover"
                >
                  <div
                    className={cx("h-full rounded-full", PLAN_FILL[tone])}
                    style={{ width: `${Math.min(100, used)}%` }}
                  />
                </div>
                <p className="flex items-baseline justify-between gap-2 text-sm tabular-nums">
                  <span className={tone === "full" ? "text-rubric" : "text-ink"}>
                    {percent >= 100 ? "Limit reached" : `${100 - percent}% left`}
                  </span>
                  <span className="text-xs text-ink-3">{formatReset(w.resets_at, now)}</span>
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const LIMIT_NAME = { day: "Today", week: "This week", month: "This month" } as const;

/** Each spend limit: spent of the limit, a meter, and what is left (all projects). */
function Limits({ meters }: { meters: LimitStatus[] }) {
  return (
    <section aria-label="Spend limits" className="mb-7 flex flex-col gap-2">
      <SectionLabel>Spend limits</SectionLabel>
      {meters.length === 0 ? (
        <p className="text-xs text-ink-3">
          No limits set.{" "}
          <Link to="/settings" hash="agents" className="text-accent hover:underline">
            Set a daily, weekly or monthly limit
          </Link>{" "}
          to see what is left.
        </p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {meters.map((m) => {
            const share = Math.min(1, m.spentMicros / m.limitMicros);
            return (
              <li key={m.period} className={panel}>
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="font-medium text-ink-2">{LIMIT_NAME[m.period]}</span>
                  <span className="text-ink-3 tabular-nums">
                    {formatCost(m.spentMicros)} of {formatCost(m.limitMicros)}
                  </span>
                </div>
                {/* biome-ignore lint/a11y/useSemanticElements: a styled bar; a native meter cannot take the theme's fill colors in every WebView */}
                <div
                  role="meter"
                  aria-label={`${LIMIT_NAME[m.period]} spend`}
                  aria-valuemin={0}
                  aria-valuemax={m.limitMicros / 1_000_000}
                  aria-valuenow={Math.min(m.spentMicros, m.limitMicros) / 1_000_000}
                  className="my-2 h-2 overflow-hidden rounded-full bg-hover"
                >
                  <div
                    className={cx("h-full rounded-full", m.over ? "bg-rubric" : "bg-accent")}
                    style={{ width: `${share * 100}%` }}
                  />
                </div>
                <p className={cx("text-sm tabular-nums", m.over ? "text-rubric" : "text-ink")}>
                  {m.over
                    ? m.leftMicros === 0
                      ? "Limit reached"
                      : `Over by ${formatCost(-m.leftMicros)}`
                    : `${formatCost(m.leftMicros)} left`}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function ProjectBreakdown({
  rows,
  projects,
  onFocus,
}: {
  rows: ReturnType<typeof usageByProject>;
  projects: Record<string, Project>;
  onFocus(id: string): void;
}) {
  const max = Math.max(1, ...rows.map((r) => r.usage.costMicros));
  const name = (id: string) =>
    id === "inbox"
      ? NO_PROJECT
      : id
        ? (projects[id]?.name ?? "A deleted project")
        : "Deleted tasks and projects";
  return (
    <section aria-label="By project" className="mb-7 flex flex-col gap-2">
      <SectionLabel>By project</SectionLabel>
      <table className="w-full text-left text-[13px] tabular-nums">
        <thead className="text-xs text-ink-3">
          <tr>
            <th className="pb-2 font-normal">Project</th>
            <th className="w-1/3 pb-2 font-normal">
              <span className="sr-only">Share of the cost</span>
            </th>
            {["Spent", "Agent time", "Sessions"].map((h) => (
              <th key={h} className="pb-2 pl-3 text-right font-normal">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ project: id, usage }) => {
            const p = projects[id];
            const focusable = id === "inbox" || !!p;
            return (
              <tr key={id || "deleted"} className="border-t border-line">
                <th scope="row" className="py-2 pr-3 font-normal">
                  <span className="flex items-center gap-2">
                    {p && <ProjectMark project={p} dotClass="size-2.5" className="text-[15px]" />}
                    {focusable ? (
                      <button
                        type="button"
                        title={`Show only ${name(id)}`}
                        onClick={() => onFocus(id)}
                        className={`rounded text-left underline-offset-4 hover:text-rubric hover:underline ${FOCUS}`}
                      >
                        {name(id)}
                      </button>
                    ) : (
                      <span className="text-ink-3">{name(id)}</span>
                    )}
                  </span>
                </th>
                <td className="py-2">
                  <div className="h-1.5 overflow-hidden rounded-full bg-hover" aria-hidden>
                    <div
                      className="h-full rounded-full bg-accent"
                      style={{ width: `${(usage.costMicros / max) * 100}%` }}
                    />
                  </div>
                </td>
                <td className="py-2 pl-3 text-right">{formatCost(usage.costMicros)}</td>
                <td className="py-2 pl-3 text-right">{formatDuration(usage.durationMs)}</td>
                <td className="py-2 pl-3 text-right">{usage.sessions}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function SessionRow({
  session,
  task,
  showProject,
  timeOfDay = false,
}: {
  session: AgentSession;
  task: Task | undefined;
  /** Off when the page is focused on one project, where it would repeat on every row. */
  showProject: boolean;
  /** The start time instead of "3 h ago", under a day divider that gives the date. */
  timeOfDay?: boolean;
}) {
  const api = useApi().agents;
  const openTask = useOpenTask();
  const activity = useStoreState((s) => s.agentActivity[session.id]);
  const [error, setError] = useState<string | null>(null);
  const projects = useStoreState((s) => s.projects);
  const epics = useStoreState((s) => s.epics);
  const project = task?.project_id ? projects[task.project_id] : undefined;
  const epic = task?.epic_id ? epics[task.epic_id] : undefined;
  const started = timeOfDay
    ? new Date(session.started_at).toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      })
    : formatAgo(session.started_at);
  const running = session.state === "running";
  const cost = formatCost(session.cost_usd_micros);
  const worked = session.duration_ms ? formatDuration(session.duration_ms) : null;
  const detail = running
    ? (activity ?? "Running on another device")
    : session.state === "terminal"
      ? (session.summary ?? "Continuing in a terminal")
      : session.state === "desktop"
        ? (session.summary ??
          (session.provider === "antigravity"
            ? "Open in the Antigravity app"
            : "Open in the Claude desktop app"))
        : (session.summary ?? session.error ?? "");
  return (
    <li className="flex items-center gap-3 rounded-lg px-2 py-1.5 text-[13px] hover:bg-hover">
      <StateBadge session={session} className="w-24 shrink-0 text-center" onError={setError} />
      <button
        type="button"
        onClick={() => openTask(session.task_id)}
        className="w-64 shrink-0 truncate text-left text-ink hover:underline"
        title={task?.title}
      >
        {task?.title ?? "A deleted task"}
      </button>
      {(showProject || epic) && (
        <span className="flex w-52 shrink-0 items-center gap-2 text-xs text-ink-2">
          {showProject &&
            (project && !project.deleted_at ? (
              <span
                className="flex min-w-0 max-w-[60%] items-center gap-1"
                title={`Project: ${project.name}`}
              >
                <ProjectMark project={project} dotClass="size-2" className="text-[13px]" />
                <span className="truncate">{project.name}</span>
              </span>
            ) : (
              task && <span className="shrink-0 text-ink-3">Inbox</span>
            ))}
          {epic && !epic.deleted_at && (
            <span
              className="flex min-w-0 items-center gap-1 text-violet-800 dark:text-violet-300"
              style={epic.color ? { color: epic.color } : undefined}
              title={`Epic: ${epic.name}`}
            >
              <EpicMark epic={epic} size={11} />
              <span className="truncate">{epic.name}</span>
            </span>
          )}
        </span>
      )}
      {error ? (
        <span
          role="alert"
          className="min-w-0 flex-1 truncate text-red-700 dark:text-red-300"
          title={error}
        >
          {error}
        </span>
      ) : (
        <span className="min-w-0 flex-1 truncate text-ink-3" title={detail}>
          {detail.split("\n")[0]}
        </span>
      )}
      <span className="shrink-0 text-xs text-ink-3 tabular-nums" title={session.folder}>
        {folderName(session.folder)} · {started}
        {worked && ` · ${worked}`}
        {cost && ` · ${cost}`}
      </span>
      {running && api && (
        <IconButton label="Stop" onClick={() => void api.cancel(session.id)}>
          <StopIcon size={14} />
        </IconButton>
      )}
    </li>
  );
}

/** Reads the terminal sessions now, instead of waiting for the next scan (every 5 min). */
function ScanTerminal() {
  const api = useApi().agents;
  const [state, setState] = useState<{ busy: boolean; note: string | null }>({
    busy: false,
    note: null,
  });
  if (!api) return null;
  const scan = async () => {
    setState({ busy: true, note: null });
    try {
      const r = await api.scanTerminal();
      setState({
        busy: false,
        note: r.recorded
          ? `${r.recorded} ${r.recorded === 1 ? "session" : "sessions"} updated.`
          : "Nothing new.",
      });
    } catch (e) {
      setState({ busy: false, note: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <>
      Sessions run in a terminal are read from Claude Code's transcripts{" "}
      <button
        type="button"
        disabled={state.busy}
        onClick={() => void scan()}
        className={`rounded text-accent enabled:hover:underline disabled:opacity-60 ${FOCUS}`}
      >
        {state.busy ? "reading…" : "read them now"}
      </button>
      .{state.note && ` ${state.note}`}
    </>
  );
}

/**
 * A Claude Code session run in a terminal: its title, a project to file it under (from
 * its folder until changed here), and what it cost.
 */
function TerminalRow({ session }: { session: TerminalSession }) {
  const store = useTaskStore();
  const openTask = useOpenTask();
  const projects = useStoreState((s) => s.projects);
  const tasks = useStoreState((s) => s.tasks);
  const task = session.task_id ? tasks[session.task_id] : undefined;
  const options = [
    { value: "", label: NO_PROJECT },
    ...Object.values(projects)
      .filter((p) => !p.deleted_at)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p) => ({ value: p.id, label: p.name })),
  ];
  const started = new Date(session.started_at).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  const cost = formatCost(session.cost_usd_micros);
  const worked = session.duration_ms ? formatDuration(session.duration_ms) : null;
  const title = session.title ?? "Untitled session";
  return (
    <li className="group flex items-center gap-3 rounded-lg px-2 py-1.5 text-[13px] hover:bg-hover">
      <span className="w-24 shrink-0 rounded-md bg-hover px-1.5 text-center text-[12px] leading-5 text-ink-2">
        Terminal
      </span>
      <span className="w-64 shrink-0 truncate text-ink" title={title}>
        {title}
      </span>
      <span className="w-52 shrink-0 text-xs">
        <Select
          aria-label={`Project of “${title}”`}
          value={session.project_id && projects[session.project_id] ? session.project_id : ""}
          onValueChange={(p) =>
            void setTerminalSessionProject(store, session.id, p || null, session.task_id)
          }
          options={options}
        />
      </span>
      <span className="min-w-0 flex-1 truncate text-ink-3">
        {task ? (
          <button
            type="button"
            onClick={() => openTask(task.id)}
            className="truncate hover:underline"
            title={task.title}
          >
            {task.title}
          </button>
        ) : (
          (session.model ?? "")
        )}
      </span>
      <span className="shrink-0 text-xs text-ink-3 tabular-nums" title={session.folder}>
        {folderName(session.folder)} · {started}
        {worked && ` · ${worked}`}
        {cost && ` · ${cost}`}
      </span>
      <IconButton
        label={`Leave “${title}” out of the totals`}
        onClick={() => void removeTerminalSession(store, session.id)}
        className="opacity-0 group-hover:opacity-100 focus:opacity-100"
      >
        <CloseIcon size={14} />
      </IconButton>
    </li>
  );
}

function AgentTaskGroup({ root, items }: { root: Task | undefined; items: Task[] }) {
  const store = useTaskStore();
  const openTask = useOpenTask();
  const statuses = useStoreState((s) => s.statuses);
  const name = (t: Task) => statuses.find((s) => s.id === t.status_id)?.name ?? "";
  return (
    <div className="flex flex-col gap-0.5">
      <button
        type="button"
        disabled={!root}
        onClick={() => root && openTask(root.id)}
        className="self-start text-xs text-ink-2 enabled:hover:underline"
      >
        {root ? `For “${root.title}”` : "Not under one of your tasks"}
      </button>
      <ul className="flex flex-col">
        {items.map((task) => {
          const status = statuses.find((s) => s.id === task.status_id);
          const category = status?.category;
          return (
            <li
              key={task.id}
              className="group flex items-center gap-2 rounded-lg px-2 py-1 text-[13px] hover:bg-hover"
            >
              <TaskCheck
                checked={category === "done"}
                onChange={() => void toggleDone(store, task.id)}
                label={`Mark “${task.title}” done`}
                color={status?.color ?? null}
              />
              <button
                type="button"
                onClick={() => openTask(task.id)}
                className="min-w-0 flex-1 truncate text-left text-ink"
              >
                {task.title}
              </button>
              <span className="text-xs text-ink-3">{name(task)}</span>
              <button
                type="button"
                onClick={() => void adoptTask(store, task.id)}
                className="text-xs text-accent opacity-0 group-hover:opacity-100 hover:underline focus:opacity-100"
              >
                Make it mine
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
