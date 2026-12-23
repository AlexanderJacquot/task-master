import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { BookmarkIcon as Bookmark, RoadmapIcon } from "../../components/TaskIcons";
import { Button, cx, FOCUS, InlineInput, Select } from "../../components/ui";
import { useIdea } from "../../ideas/flags";
import { parseIso } from "../../lib/calendar";
import { isoDate } from "../../lib/dates";
import { loadOpenOnDoubleClick } from "../../lib/roadmapPrefs";
import type { RoadmapImage, View } from "../../lib/types";
import { FILTER_NONE } from "../../lib/views";
import {
  createProject,
  createTag,
  createView,
  deleteView,
  updateEpic,
  updateTask,
  updateView,
} from "../../store/actions";
import { useApi, useStoreState, useTaskStore } from "../../store/context";
import { useCalendarEvents } from "../calendar/useCalendarEvents";
import { type Completion, closedTaskIds } from "../lineage/graph";
import { EditableTitle } from "../shell/EditableTitle";
import { MultiPick } from "../shell/FilterBar";
import { useOpenTask } from "../shell/useOpenTask";
import { AddMilestoneButton } from "./AddMilestone";
import { ExportImageMenu } from "./ExportImageMenu";
import { currentImageTheme } from "./exportImage";
import { eventMarks, type Landmark, milestonesOf } from "./landmarks";
import {
  asOfLabel,
  cancelledTaskIds,
  milestoneProjects,
  roadmapImage,
  roadmapItems,
  roadmapTasks,
} from "./model";
import { RoadmapChart } from "./RoadmapChart";
import {
  filterOf,
  type Level,
  layoutOf,
  loadDayWidth,
  loadFilter,
  loadLayout,
  loadRowHeight,
  PAGES_ROW_HEIGHT,
  type RoadmapFilter,
  type RoadmapLayout,
  roadmapSpec,
  sameFilter,
  saveDayWidth,
  saveFilter,
  saveLayout,
  saveRowHeight,
} from "./saved";
import {
  type Bar,
  dayNumber,
  type Group,
  type Item,
  isoOf,
  linksOf,
  rangeOf,
  rowsOf,
  zoomFor,
} from "./timeline";

const control = "rounded-lg border border-line-strong bg-raised px-3 py-2 text-sm text-ink";

/**
 * A saved roadmap (ADR 031): of epics, or one epic's tasks. Its filters, timescale and bar
 * starts are a draft until "Save view"; "Revert" remounts the page from the stored view.
 */
export function SavedRoadmapPage({ view }: { view: View }) {
  const [revision, setRevision] = useState(0);
  return <RoadmapPage key={revision} view={view} onRevert={() => setRevision((r) => r + 1)} />;
}

/**
 * The Roadmap, on two levels. Without `epic`: the epics across projects, each a bar ending
 * on its target date; opening one shows its timeline. With `epic`: that epic's tasks, each a
 * bar ending on its due date, and the epic's target date as a line across them. Where bars
 * start belongs to the roadmap, kept on this machine or in a saved view.
 */
export function RoadmapPage({
  epic: epicParam,
  projectId,
  embedded = false,
  view,
  onRevert,
}: {
  epic?: string;
  /** When inside a project view: locks the roadmap to this project's epics. */
  projectId?: string;
  /** Compact header for embedding inside a project view (no duplicate page title). */
  embedded?: boolean;
  view?: View;
  onRevert?: () => void;
} = {}) {
  const store = useTaskStore();
  const navigate = useNavigate();
  const tasks = useStoreState((s) => s.tasks);
  const projects = useStoreState((s) => s.projects);
  const tags = useStoreState((s) => s.tags);
  const epics = useStoreState((s) => s.epics);
  const statuses = useStoreState((s) => s.statuses);
  const pending = useStoreState((s) => s.pending);
  const openTask = useOpenTask();
  const epicId = (view ? view.spec.roadmap?.epic : epicParam) ?? null;
  const level: Level = epicId ? "tasks" : "epics";
  const epic = epicId ? epics[epicId] : undefined;
  const savedFilter = useMemo(() => (view ? filterOf(view.spec) : null), [view]);
  const [filter, setFilter] = useState<RoadmapFilter>(() => {
    const base = savedFilter ?? loadFilter(level);
    return projectId ? { ...base, projects: [projectId], group: "none" } : base;
  });
  // Keep the effective filter locked to the project when embedded in a project view.
  const effectiveFilter = useMemo(
    () =>
      projectId && level === "epics"
        ? { ...filter, projects: [projectId], group: "none" as const }
        : filter,
    [filter, projectId, level],
  );
  // The newest filter, for zoom events that arrive faster than the page renders.
  const filterRef = useRef(effectiveFilter);
  filterRef.current = effectiveFilter;
  const scaleKey = view?.id ?? (projectId ? `project:${projectId}` : level);
  const [dayWidth, setDayWidth] = useState(() => loadDayWidth(scaleKey, effectiveFilter.zoom));
  // One height for the roadmap and every epic's timeline; a saved view keeps its own.
  const rowHeightKey = view?.id ?? PAGES_ROW_HEIGHT;
  const [rowHeight, setRowHeight] = useState(() => loadRowHeight(rowHeightKey));
  const [layout, setLayout] = useState<RoadmapLayout>(() =>
    view ? layoutOf(view.spec) : loadLayout(),
  );
  const [layoutEdited, setLayoutEdited] = useState(false);
  const [savingAs, setSavingAs] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [todaySeq, setTodaySeq] = useState(0);
  const [openOnDoubleClick] = useState(loadOpenOnDoubleClick);
  const today = isoDate();

  const all = useMemo(() => roadmapTasks(tasks), [tasks]);
  // Done or cancelled among every task: a prerequisite can be an agent's.
  const closed = useMemo(() => closedTaskIds(Object.values(tasks), statuses), [tasks, statuses]);
  const cancelled = useMemo(() => cancelledTaskIds(all, statuses), [all, statuses]);

  const items = useMemo(
    (): Item[] =>
      roadmapItems({
        level,
        epicId,
        all,
        tasks,
        epics,
        closed,
        cancelled,
        filter: effectiveFilter,
        starts: layout.starts,
      }),
    [level, epicId, all, tasks, epics, closed, cancelled, effectiveFilter, layout.starts],
  );
  const collapsed = useMemo(() => new Set(layout.collapsed), [layout.collapsed]);
  const rows = useMemo(
    () =>
      rowsOf(
        items,
        level === "epics" && effectiveFilter.group === "project" ? projects : null,
        "No project",
        collapsed,
      ),
    [items, level, effectiveFilter.group, projects, collapsed],
  );
  const links = useMemo(() => linksOf(items), [items]);
  const deadlineDate = level === "tasks" ? (epic?.target_date ?? null) : null;
  const deadline = useMemo(
    () => (deadlineDate && epic ? { date: deadlineDate, label: epic.name } : null),
    [deadlineDate, epic],
  );
  // Milestones and the calendar's all-day events, on a line under the scale (ADR 056).
  const milestones = useMemo(
    () =>
      milestonesOf(all, {
        projects: milestoneProjects(epic, effectiveFilter),
        epicId,
        closed,
        cancelled,
      }),
    [all, epic, effectiveFilter, epicId, closed, cancelled],
  );
  const range = useMemo(() => {
    const dates: string[] = [];
    for (const item of items) if (item.bar) dates.push(item.bar.start, item.bar.end);
    if (deadlineDate) dates.push(deadlineDate);
    for (const mark of milestones) dates.push(mark.start);
    return rangeOf(dates, today, effectiveFilter.zoom);
  }, [items, deadlineDate, today, effectiveFilter.zoom, milestones]);
  const eventRange = useMemo(() => {
    const after = isoOf(dayNumber(range.from) + range.days);
    return {
      from: parseIso(range.from).getTime(),
      to: parseIso(after).getTime(),
      from_date: range.from,
      to_date: after,
    };
  }, [range]);
  const richRoadmap = useIdea("roadmap");
  const { events } = useCalendarEvents(useApi().calendar, eventRange);
  const landmarks = useMemo(() => [...milestones, ...eventMarks(events)], [milestones, events]);
  const rowMarks = useMemo(() => {
    const map = new Map<string, Landmark[]>();
    if (level === "epics")
      for (const mark of milestones) {
        const id = mark.task?.epicId;
        if (id) map.set(id, [...(map.get(id) ?? []), mark]);
      }
    return map;
  }, [milestones, level]);
  const scheduled = items.filter((item) => item.bar).length;
  const late = links.filter((link) => link.late).length;
  const pastDeadline = deadlineDate
    ? items.filter((item) => !item.done && item.bar && item.bar.end > deadlineDate).length
    : 0;
  const noun = (n: number) =>
    level === "epics" ? (n === 1 ? "epic" : "epics") : n === 1 ? "task" : "tasks";

  function changeFilter(next: Partial<RoadmapFilter>) {
    const value = { ...filterRef.current, ...next };
    filterRef.current = value;
    setFilter(value);
    if (!view && !projectId) saveFilter(level, value);
  }
  /** A zoom: the timescale follows the width of a day. */
  function changeDayWidth(width: number) {
    setDayWidth(width);
    saveDayWidth(scaleKey, width);
    const zoom = zoomFor(width);
    if (zoom !== filterRef.current.zoom) changeFilter({ zoom });
  }
  function changeRowHeight(height: number) {
    setRowHeight(height);
    saveRowHeight(rowHeightKey, height);
  }
  function changeLayout(next: RoadmapLayout) {
    setLayout(next);
    if (view) setLayoutEdited(true);
    else saveLayout(next);
  }

  /**
   * A bar moved, resized or drawn: its end is the epic's target date or the task's due date
   * (their own fields, changed at once); its start is the roadmap's.
   */
  async function setBar(id: string, bar: Bar) {
    const state = store.getState();
    // A milestone has no start: should it become an ordinary task, its estimate says.
    if (level === "epics" || !state.tasks[id]?.milestone)
      changeLayout({ ...layout, starts: { ...layout.starts, [id]: bar.start } });
    let result: unknown = true;
    if (level === "epics") {
      const e = state.epics[id];
      if (e && e.target_date !== bar.end)
        result = await updateEpic(store, id, [{ target_date: bar.end }]);
    } else {
      const task = state.tasks[id];
      if (task && task.due_date !== bar.end)
        result = await updateTask(store, id, [{ due_date: bar.end }]);
    }
    if (result) setError("");
    else setError(store.getState().lastError ?? "Could not change the date.");
  }
  /** A milestone moved on the line or on its epic's row: its task's due date. */
  async function setMilestoneDate(id: string, date: string) {
    const result = await updateTask(store, id, [{ due_date: date }]);
    if (result) setError("");
    else setError(store.getState().lastError ?? "Could not move the milestone.");
  }
  async function toggleMilestone(id: string) {
    const task = store.getState().tasks[id];
    if (!task) return;
    const result = await updateTask(store, id, [{ milestone: !task.milestone }]);
    if (result) setError("");
    else setError(store.getState().lastError ?? "Could not change the milestone.");
  }
  /**
   * A bar taken off the chart (put there by mistake): the epic loses its target date, the
   * task its due date, and the roadmap forgets its start. Undo puts the date back.
   */
  async function clearBar(id: string) {
    const { [id]: _, ...starts } = layout.starts;
    if (id in layout.starts) changeLayout({ ...layout, starts });
    if (selected === id) setSelected(null);
    const state = store.getState();
    let result: unknown = true;
    if (level === "epics") {
      if (state.epics[id]?.target_date)
        result = await updateEpic(store, id, [{ target_date: null }]);
    } else if (state.tasks[id]?.due_date) {
      result = await updateTask(store, id, [{ due_date: null }]);
    }
    if (result) setError("");
    else setError(store.getState().lastError ?? "Could not remove it from the roadmap.");
  }
  async function setDeadline(date: string) {
    if (!epicId) return;
    const result = await updateEpic(store, epicId, [{ target_date: date }]);
    if (result) setError("");
    else setError(store.getState().lastError ?? "Could not change the target date.");
  }
  function toggleGroup(key: string) {
    changeLayout({
      ...layout,
      collapsed: collapsed.has(key)
        ? layout.collapsed.filter((k) => k !== key)
        : [...layout.collapsed, key],
    });
  }
  /** An epic opens its timeline; a task opens in the detail panel. */
  function open(id: string) {
    if (level === "epics") void navigate({ to: "/roadmap", search: { epic: id } });
    else openTask(id);
  }

  function currentSpec() {
    const shown = new Set(items.flatMap((item) => (item.bar ? [item.id] : [])));
    return roadmapSpec(effectiveFilter, layout, shown, epicId);
  }
  async function saveAsView(name: string) {
    setSavingAs(false);
    if (!name.trim()) return;
    const id = await createView(store, name, currentSpec());
    if (id) {
      saveDayWidth(id, dayWidth);
      saveRowHeight(id, rowHeight);
      void navigate({ to: "/view/$viewId", params: { viewId: id } });
    } else setError(store.getState().lastError ?? "Could not save the view.");
  }
  async function saveView() {
    if (!view) return;
    // The page remounts from the stored view once it has changed.
    const result = await updateView(store, view.id, [{ spec: currentSpec() }]);
    if (!result) setError(store.getState().lastError ?? "Could not save the view.");
  }
  async function removeView() {
    if (!view) return;
    if ((await deleteView(store, view.id)) !== null)
      void navigate({ to: "/roadmap", search: epicId ? { epic: epicId } : {} });
  }
  const dirty = !!view && (layoutEdited || !savedFilter || !sameFilter(filter, savedFilter));

  // A note that an export worked fades after a few seconds.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  /** The page as an image (ADR 034): what has a bar, and milestones; no calendar events. */
  function exportedImage(): RoadmapImage {
    return roadmapImage({
      level,
      epic,
      viewName: view?.name ?? (projectId ? (projects[projectId]?.name ?? null) : null),
      items,
      milestones,
      filter: effectiveFilter,
      collapsed,
      projects,
      today,
      asOf: asOfLabel(today),
      theme: currentImageTheme(),
    });
  }

  if (epicId && !epic)
    return (
      <div className="px-6 py-10 text-center text-sm text-ink-3">
        <p>This epic no longer exists.</p>
        <Link
          to="/roadmap"
          search={{}}
          className={cx("mt-2 inline-block text-accent underline", FOCUS)}
        >
          Back to the roadmap
        </Link>
      </div>
    );

  const actionButtons = (
    <>
      {epic && (
        <Button
          size="sm"
          onClick={() => void navigate({ to: "/epic/$epicId", params: { epicId: epic.id } })}
        >
          Epic page
        </Button>
      )}
      <AddMilestoneButton projectId={epic?.project_id ?? projectId ?? null} epicId={epicId} />
      <Button size="sm" onClick={() => setTodaySeq((n) => n + 1)}>
        Today
      </Button>
      <ExportImageMenu
        build={exportedImage}
        today={today}
        disabled={scheduled === 0 && milestones.length === 0}
        onDone={(message) => {
          setError("");
          setNotice(message);
        }}
        onError={(message) => {
          setNotice("");
          setError(message);
        }}
      />
      {view ? (
        <>
          {dirty && (
            <>
              <Button size="sm" onClick={onRevert}>
                Revert
              </Button>
              <Button size="sm" variant="primary" onClick={() => void saveView()}>
                Save view
              </Button>
            </>
          )}
          <Button size="sm" onClick={() => void removeView()}>
            Delete view
          </Button>
        </>
      ) : savingAs ? (
        <InlineInput
          initial=""
          autoFocus
          placeholder="Name of the new view"
          onCommit={(name) => void saveAsView(name)}
          onCancel={() => setSavingAs(false)}
        />
      ) : (
        <Button
          size="sm"
          title="Keep these filters, the timescale and where bars start as a saved view"
          onClick={() => setSavingAs(true)}
        >
          <Bookmark size={14} />
          Save as view
        </Button>
      )}
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className={cx("border-b border-line", embedded ? "px-10 py-2" : "px-6 py-3")}>
        {!embedded && (
          <>
            {/* The buttons go below a name they leave no room for. */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="flex min-w-0 items-center gap-3">
                <RoadmapIcon size={24} className="shrink-0 text-rubric" />
                {level === "tasks" && !view && (
                  <Link
                    to="/roadmap"
                    search={{}}
                    className={cx("shrink-0 font-display text-xl text-ink-3 hover:text-ink", FOCUS)}
                  >
                    Roadmap /
                  </Link>
                )}
                {view ? (
                  <h1 className="min-w-0 font-display text-3xl text-ink">
                    <EditableTitle
                      value={view.name}
                      placeholder="View name"
                      onRename={(name) => void updateView(store, view.id, [{ name }])}
                    />
                  </h1>
                ) : (
                  <h1 className="min-w-0 truncate font-display text-3xl text-ink">
                    {epic ? epic.name : "Roadmap"}
                  </h1>
                )}
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-2">{actionButtons}</div>
            </div>
            <p className="mt-2 text-sm text-ink-3">
              {level === "epics"
                ? `Epics across projects. A bar ends on the epic's target date: drag it to move, drag an end to resize, or drag across an empty row to schedule an epic. Open an epic (its name${openOnDoubleClick ? ", or double-click its bar" : ""}) to line up its tasks.`
                : `${view && epic ? `The tasks of ${epic.name}. ` : ""}A bar ends on the task's due date${openOnDoubleClick ? " (double-click it to open the task)" : ""}; the dashed line is the epic's target date.`}
              {" Ctrl+scroll or pinch over the timeline to zoom."}
              {view && " Dates change at once; the rest stays a draft until you save the view."}
            </p>
          </>
        )}
        <div className={cx("flex flex-wrap items-center gap-3", !embedded && "mt-2")}>
          {level === "epics" ? (
            <>
              {!projectId && (
                <MultiPick
                  label="Projects"
                  ariaLabel="Filter roadmap by project"
                  createLabel="project"
                  onCreate={(name) => createProject(store, name)}
                  options={[
                    { value: FILTER_NONE, label: "No project" },
                    ...Object.values(projects)
                      .filter((p) => !p.archived_at)
                      .sort((a, b) => a.name.localeCompare(b.name))
                      .map((p) => ({ value: p.id, label: p.name, color: p.color })),
                  ]}
                  selected={effectiveFilter.projects}
                  onChange={(next) => changeFilter({ projects: next })}
                />
              )}
              <Select<Completion>
                aria-label="Filter roadmap by state"
                className={cx(control, FOCUS)}
                value={effectiveFilter.completion === "ready" ? "open" : effectiveFilter.completion}
                onValueChange={(value) => changeFilter({ completion: value })}
                options={[
                  { value: "open", label: "Active epics" },
                  { value: "all", label: "Active, done and dropped" },
                ]}
              />
              {!projectId && (
                <Select<Group>
                  aria-label="Group roadmap"
                  className={cx(control, FOCUS)}
                  value={effectiveFilter.group}
                  onValueChange={(value) => changeFilter({ group: value })}
                  options={[
                    { value: "project", label: "By project" },
                    { value: "none", label: "No groups" },
                  ]}
                />
              )}
            </>
          ) : (
            <>
              <MultiPick
                label="Tags"
                ariaLabel="Filter timeline by tag"
                createLabel="tag"
                disallowSpaces
                onCreate={(name) => createTag(store, name)}
                options={[
                  { value: FILTER_NONE, label: "No tag" },
                  ...Object.values(tags)
                    .sort((a, b) => a.name.localeCompare(b.name))
                    .map((t) => ({ value: t.id, label: `#${t.name}`, color: t.color })),
                ]}
                selected={effectiveFilter.tags}
                onChange={(next) => changeFilter({ tags: next })}
              />
              <Select<Completion>
                aria-label="Filter timeline by completion"
                className={cx(control, FOCUS)}
                value={effectiveFilter.completion}
                onValueChange={(value) => changeFilter({ completion: value })}
                options={[
                  { value: "open", label: "Open only" },
                  { value: "all", label: "Open and done" },
                  { value: "ready", label: "Ready (not blocked)" },
                ]}
              />
            </>
          )}
          <label className="flex items-center gap-2 text-sm text-ink-2">
            <input
              type="checkbox"
              checked={effectiveFilter.unscheduled}
              onChange={(e) => changeFilter({ unscheduled: e.target.checked })}
            />
            {level === "epics" ? "Epics without a target date" : "Unscheduled tasks"}
          </label>
          {level === "tasks" && (
            <label className="flex items-center gap-2 text-sm text-ink-2">
              <input
                type="checkbox"
                checked={effectiveFilter.subtasks}
                onChange={(e) => changeFilter({ subtasks: e.target.checked })}
              />
              Show subtasks
            </label>
          )}
          <span className="text-xs text-ink-3">
            {items.length} {noun(items.length)} · {scheduled} scheduled
            {late > 0 && (
              <span className="text-danger">
                {" "}
                · {late} {noun(late)} {late === 1 ? "starts" : "start"} before{" "}
                {level === "epics" ? "an epic it waits on" : "a prerequisite"} ends
              </span>
            )}
            {pastDeadline > 0 && (
              <span className="text-danger">
                {" "}
                · {pastDeadline} {noun(pastDeadline)} {pastDeadline === 1 ? "ends" : "end"} after
                the target date
              </span>
            )}
          </span>
          {embedded && (
            <div className="ml-auto flex shrink-0 items-center gap-2">{actionButtons}</div>
          )}
        </div>
      </header>
      {error && (
        <p role="alert" className="px-6 py-2 text-sm text-danger">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="px-6 py-2 text-sm text-ink-3">
          {notice}
        </p>
      )}
      {rows.length || milestones.length ? (
        <RoadmapChart
          rows={rows}
          links={links}
          range={range}
          dayWidth={dayWidth}
          onDayWidth={changeDayWidth}
          rowHeight={rowHeight}
          onRowHeight={changeRowHeight}
          today={today}
          nameHeader={level === "epics" ? "Epic" : "Task"}
          dateName={level === "epics" ? "target date" : "due date"}
          deadline={deadline}
          selected={selected}
          busy={pending > 0}
          todaySeq={todaySeq}
          onSelect={setSelected}
          openLabel={(item) =>
            level === "epics" ? `Open the timeline of ${item.title}` : `Open ${item.title}`
          }
          onOpen={open}
          openOnDoubleClick={openOnDoubleClick}
          onBar={(id, bar) => void setBar(id, bar)}
          onClear={(id) => void clearBar(id)}
          onDeadline={(date) => void setDeadline(date)}
          onToggleGroup={toggleGroup}
          landmarks={landmarks}
          rowMarks={rowMarks}
          onMilestoneDate={(id, date) => void setMilestoneDate(id, date)}
          onOpenTask={openTask}
          onToggleMilestone={level === "tasks" ? (id) => void toggleMilestone(id) : undefined}
          rich={richRoadmap}
        />
      ) : (
        <p className="px-6 py-10 text-center text-sm text-ink-3">
          {level === "epics"
            ? "No epics match these filters. Give epics a target date, or show epics without one to plan them here."
            : "No tasks of this epic match these filters."}
        </p>
      )}
    </div>
  );
}
