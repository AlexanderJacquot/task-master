import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DatePicker } from "../../components/DatePicker";
import {
  ArrowLeftIcon as ArrowLeft,
  ArrowRightIcon as ArrowUpRight,
  AgentsIcon as Bot,
  ExpandIcon as Maximize2,
  TodayIcon as Sun,
  DeleteIcon as Trash2,
  CloseIcon as X,
} from "../../components/TaskIcons";
import {
  cx,
  Dot,
  IconButton,
  PRIORITIES,
  PRIORITY_STYLE,
  SectionLabel,
  Select,
  TaskCheck,
} from "../../components/ui";
import { isoDate } from "../../lib/dates";
import { loadCloseOnDone } from "../../lib/detailPrefs";
import { epicsForProject } from "../../lib/epics";
import { playSound } from "../../lib/sounds";
import { statusesForProject } from "../../lib/statuses";
import { isTeamTask } from "../../lib/team";
import type { Task, TaskChange } from "../../lib/types";
import {
  adoptTask,
  createEpic,
  createProject,
  deleteTask,
  setParent,
  toggleDone,
  updateTask,
} from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";
import { ReadOnly, useReadOnlyTask } from "../../store/readOnly";
import { SessionsPanel } from "../agents/SessionsPanel";
import { BoardsSection } from "../boards/BoardsSection";
import { JiraLink } from "../jira/JiraLink";
import { TaskNotes } from "../notes/TaskNotes";
import { ProjectMark } from "../organize/ProjectMark";
import { MeetingsSection } from "../scribe/MeetingsSection";
import { DROP_OVER_CLASS, useTaskDropTarget } from "../shell/taskDrop";
import { useOpenTask } from "../shell/useOpenTask";
import { TaskTimer } from "../timer/Timer";
import { ActivityFeed } from "./ActivityFeed";
import { AttachmentList } from "./AttachmentList";
import { Comments } from "./Comments";
import { CopyIdButton } from "./CopyIdButton";
import { DependencyList } from "./DependencyList";
import { DescriptionEditor } from "./DescriptionEditor";
import { parentCandidates } from "./hierarchy";
import { MilestoneToggle } from "./MilestoneToggle";
import { PropertyPills } from "./PropertyPills";
import { SubtaskList } from "./SubtaskList";
import { TagPicker } from "./TagPicker";
import { TaskPicker } from "./TaskPicker";
import { fitHeight, TitleField } from "./TitleField";
import { descriptionExcerpt, useDescriptionFolded } from "./useDescriptionFolded";
import { useTaskAttachments, useTaskFiles } from "./useTaskFiles";

type Variant = "panel" | "page";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[5.5rem_1fr] items-center gap-2 py-[3px]">
      <span className="text-[13px] text-ink-3">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

const fieldInput =
  "w-full rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-ink hover:border-line-strong focus:border-accent focus:outline-none";

/**
 * Keeps what is typed in a field while the task changes elsewhere (an agent, a sync, another
 * window): those edits show only while it is not focused, so a write landing meanwhile
 * neither wipes the text nor takes the focus. `edited` says whether the user typed since
 * focusing, so leaving the field untouched never writes the old value back.
 */
function useDraft<T extends HTMLElement>(value: string) {
  const [draft, setDraft] = useState(value);
  const ref = useRef<T>(null);
  const edited = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (el && document.activeElement !== el) setDraft(value);
  }, [value]);
  const type = (next: string) => {
    edited.current = true;
    setDraft(next);
  };
  /** Ends the edit: what was typed, or null when nothing was (the field shows `value`). */
  const finish = (): string | null => {
    const typed = edited.current ? draft : null;
    edited.current = false;
    if (typed === null) setDraft(value);
    return typed;
  };
  return { draft, setDraft, ref, type, finish };
}

function TaskTitle({
  title,
  onSave,
  className,
}: {
  title: string;
  onSave(title: string): void;
  className: string;
}) {
  const { draft, setDraft, ref, type, finish } = useDraft<HTMLTextAreaElement>(title);
  // The height follows a title set from outside too (TitleField fits it only as it is typed in).
  // biome-ignore lint/correctness/useExhaustiveDependencies: refits whenever the text changes
  useLayoutEffect(() => {
    if (ref.current) fitHeight(ref.current);
  }, [draft]);
  return (
    <TitleField
      ref={ref}
      value={draft}
      aria-label="Title"
      className={className}
      onChange={(e) => type(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        const value = finish()?.trim();
        if (!value || value === title) setDraft(title);
        else onSave(value);
      }}
    />
  );
}

function EstimateInput({
  minutes,
  onSave,
}: {
  minutes: number | null;
  onSave(minutes: number | null): void;
}) {
  const { draft, setDraft, ref, type, finish } = useDraft<HTMLInputElement>(
    minutes === null ? "" : String(minutes),
  );
  return (
    <input
      ref={ref}
      type="number"
      min={0}
      step={5}
      aria-label="Estimate in minutes"
      placeholder="minutes"
      value={draft}
      onChange={(e) => type(e.currentTarget.value)}
      onBlur={() => {
        const raw = finish();
        if (raw === null) return;
        const value = raw === "" ? null : Math.max(0, Math.round(Number(raw)));
        if (value !== minutes && !Number.isNaN(value)) onSave(value);
        else setDraft(minutes === null ? "" : String(minutes));
      }}
      className={fieldInput}
    />
  );
}

function useProjectOptions(task: Task | undefined) {
  const projects = useStoreState((s) => s.projects);
  return useMemo(() => {
    const list = Object.values(projects).filter(
      (p) => p.archived_at === null || p.id === task?.project_id,
    );
    const areas = list
      .filter((p) => p.parent_id === null)
      .sort((a, b) => (a.rank < b.rank ? -1 : 1));
    return areas.flatMap((area) => [
      { id: area.id, label: area.name, name: area.name, color: area.color, icon: area.icon },
      ...list
        .filter((p) => p.parent_id === area.id)
        .sort((a, b) => (a.rank < b.rank ? -1 : 1))
        .map((p) => ({
          id: p.id,
          label: `  ${area.name} / ${p.name}`,
          name: p.name,
          color: p.color,
          icon: p.icon,
        })),
    ]);
  }, [projects, task?.project_id]);
}

/**
 * Every editable part of a task, laid out for the side panel or the full page (also used
 * by the expanded quick-capture window).
 */
export function TaskEditor({
  task,
  variant,
  focusDescription = false,
  onDone,
}: {
  task: Task;
  variant: Variant;
  /** Opens with the cursor in the description (a task just created). */
  focusDescription?: boolean;
  /**
   * Closes the task once the user marks it done here (its check or the status menu), when
   * Settings → Finishing tasks asks for it. Unset: the task stays open.
   */
  onDone?: () => void;
}) {
  const store = useTaskStore();
  const allStatuses = useStoreState((s) => s.statuses);
  const statuses = useMemo(
    () => statusesForProject(allStatuses, task.project_id),
    [allStatuses, task.project_id],
  );
  const epics = useStoreState((s) => s.epics);
  const projects = useStoreState((s) => s.projects);
  const parent = useStoreState((s) => (task.parent_id ? s.tasks[task.parent_id] : undefined));
  const teamIds = useStoreState((s) => s.teamIds);
  const members = useStoreState((s) => s.members);
  // A team task is assigned to a member and moves between team projects only (ADR 033).
  const team = isTeamTask(task, teamIds);
  // A viewer of the team reads the task and comments (ADR 048).
  const readOnly = useReadOnlyTask(task);
  const projectOptions = useProjectOptions(task).filter((p) => (teamIds[p.id] === true) === team);
  const memberList = Object.values(members).sort((a, b) => a.name.localeCompare(b.name));
  const files = useTaskFiles(task.id);
  const attachments = useTaskAttachments(task.id);
  const attachmentsById = useStoreState((s) => s.attachments);
  const today = isoDate();
  const pickedToday = task.today_on === today;
  const status = statuses.find((s) => s.id === task.status_id);
  const done = status?.category === "done" || status?.category === "cancelled";
  const page = variant === "page";
  /** After a move to `statusId`: closes the task when that finished it. */
  const closeIfFinished = (statusId: string | undefined) => {
    const category = statuses.find((s) => s.id === statusId)?.category;
    if (onDone && !done && category === "done" && loadCloseOnDone()) onDone();
  };
  const change = (changes: TaskChange[]) => {
    void updateTask(store, task.id, changes);
    for (const c of changes) if ("status_id" in c) closeIfFinished(c.status_id);
  };
  const boardOwner = useMemo(() => ({ task: task.id }), [task.id]);
  const [descriptionFolded, setDescriptionFolded] = useDescriptionFolded(variant, focusDescription);
  const excerpt = descriptionFolded ? descriptionExcerpt(task.description) : "";
  // Active epics of the task's project (or of none); its own epic stays whatever it is.
  const epicOptions = epicsForProject(
    Object.values(epics).filter((e) => e.state === "active"),
    task.project_id,
    projects,
  );
  const current = task.epic_id ? epics[task.epic_id] : undefined;
  if (current && !epicOptions.includes(current)) epicOptions.push(current);

  const title = (
    <div className={cx("flex items-start", page ? "gap-4" : "gap-3")}>
      <ReadOnly when={readOnly}>
        <span className={page ? "mt-3.5" : "mt-1.5"}>
          <TaskCheck
            checked={done}
            onChange={() => {
              void toggleDone(store, task.id);
              // The optimistic write has already moved the task to its new status.
              closeIfFinished(store.getState().tasks[task.id]?.status_id);
            }}
            label={done ? "Reopen" : "Mark done"}
            color={status?.color ?? null}
            size={page ? "lg" : "md"}
          />
        </span>
        <TaskTitle
          key={task.id}
          title={task.title}
          onSave={(title) => change([{ title }])}
          className={cx(
            "w-full resize-none overflow-hidden rounded-lg border border-transparent bg-transparent px-1 focus:outline-none",
            page
              ? "font-display text-[40px] leading-[1.15] tracking-wide"
              : "font-display text-[22px] leading-tight hover:border-line-strong focus:border-accent",
            done && "text-ink-3",
          )}
        />
      </ReadOnly>
    </div>
  );

  const statusSelect = (className?: string) => (
    <Select
      value={task.status_id}
      onValueChange={(status_id) => change([{ status_id }])}
      aria-label="Status"
      className={className}
      options={statuses.map((s) => ({
        value: s.id,
        label: s.name,
        icon: <Dot color={s.color ?? null} />,
      }))}
    />
  );

  const properties = page ? (
    <div className="flex flex-col gap-3 pl-10">
      <PropertyPills
        task={task}
        today={today}
        change={change}
        statuses={statuses}
        epics={epicOptions}
        projects={projectOptions}
      />
      <TaskTimer task={task} />
    </div>
  ) : (
    <div>
      <ReadOnly when={readOnly}>
        <Field label="Status">{statusSelect("w-full")}</Field>
        <Field label="Project">
          <Select
            value={task.project_id ?? ""}
            onValueChange={(id) => change([{ project_id: id || null }])}
            aria-label="Project"
            className="w-full"
            create={{
              label: "New project…",
              placeholder: "Project name",
              onCreate: async (name) => {
                const id = await createProject(store, name, null, team ? "team" : undefined);
                if (id) change([{ project_id: id }]);
                return id;
              },
            }}
            options={[
              { value: "", label: "Inbox (no project)" },
              ...projectOptions.map((p) => ({
                value: p.id,
                label: p.label.trim(),
                icon: <ProjectMark project={p} />,
              })),
            ]}
          />
        </Field>
        <Field label="Epic">
          <Select
            value={task.epic_id ?? ""}
            onValueChange={(id) => change([{ epic_id: id || null }])}
            aria-label="Epic"
            className="w-full"
            create={{
              label: "New epic…",
              placeholder: "Epic name",
              onCreate: async (name) => {
                const id = await createEpic(store, name, task.project_id);
                if (id) change([{ epic_id: id }]);
                return id;
              },
            }}
            options={[
              { value: "", label: "None" },
              ...epicOptions.map((e) => ({ value: e.id, label: e.name })),
            ]}
          />
        </Field>
        <Field label="Priority">
          <Select
            value={task.priority}
            onValueChange={(priority) => change([{ priority }])}
            aria-label="Priority"
            className="w-full"
            options={PRIORITIES.map((p) => ({ ...p, className: PRIORITY_STYLE[p.value] }))}
          />
        </Field>
        {team && (
          <Field label="Assignee">
            <Select
              value={task.assignee_id ?? ""}
              onValueChange={(id) => change([{ assignee_id: id || null }])}
              aria-label="Assignee"
              className="w-full"
              options={[
                { value: "", label: "Unassigned" },
                ...memberList.map((m) => ({ value: m.id, label: m.name })),
              ]}
            />
          </Field>
        )}
        <Field label="Due">
          <DatePicker
            aria-label="Due date"
            value={task.due_date}
            today={today}
            onValueChange={(due_date) => change([{ due_date }])}
            className="w-full"
          />
        </Field>
        <Field label="Milestone">
          <MilestoneToggle task={task} change={change} />
        </Field>
      </ReadOnly>
      {/* Today and the timer are one's own, also on a team task. */}
      <Field label="Today">
        <button
          type="button"
          aria-pressed={pickedToday}
          onClick={() => change([{ today_on: pickedToday ? null : today }])}
          className={cx(
            "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[13px] transition-colors",
            pickedToday
              ? "bg-amber-600/15 text-amber-800 dark:bg-amber-400/15 dark:text-amber-200"
              : "text-ink-2 hover:bg-hover",
          )}
        >
          <Sun size={13} />
          {pickedToday ? "Picked for today" : "Add to today"}
        </button>
      </Field>
      <ReadOnly when={readOnly}>
        <Field label="Estimate">
          <EstimateInput
            key={task.id}
            minutes={task.estimate_min}
            onSave={(estimate_min) => change([{ estimate_min }])}
          />
        </Field>
      </ReadOnly>
      <Field label="Time">
        <TaskTimer task={task} />
      </Field>
      <ReadOnly when={readOnly}>
        <Field label="Tags">
          <TagPicker task={task} />
        </Field>
      </ReadOnly>
    </div>
  );

  const attachmentList = (
    <AttachmentList
      key="attachments"
      attachments={attachments}
      files={files}
      page={page}
      readOnly={readOnly}
      onInsert={(markdown) => {
        const text = task.description.replace(/\s+$/, "");
        change([{ description: text ? `${text}\n\n${markdown}` : markdown }]);
      }}
    />
  );

  const subtasks = (
    <section key="subtasks" aria-label="Subtasks" className={page ? "pl-10" : undefined}>
      {!page && <SectionLabel className="mb-1.5 block">Subtasks</SectionLabel>}
      <SubtaskList parent={task} variant={variant} readOnly={readOnly} />
    </section>
  );

  return (
    <div className={cx("flex flex-col", page ? "gap-7" : "gap-5")}>
      {title}
      {readOnly && (
        <p className={cx("text-[13px] text-ink-3", page && "ml-10")}>
          You are a viewer in this team: you can read and comment.
        </p>
      )}
      {task.owner === "agent" && !readOnly && (
        <p
          className={cx(
            "flex items-center gap-2 rounded-lg bg-accent/8 px-2.5 py-1.5 text-[13px] text-ink-2",
            page && "ml-10",
          )}
        >
          <Bot size={14} className="shrink-0 text-accent" aria-hidden />
          <span className="flex-1">
            An agent's own task: hidden from your views unless you show agent tasks.
          </span>
          <button
            type="button"
            onClick={() => void adoptTask(store, task.id)}
            className="text-accent hover:underline"
          >
            Make it mine
          </button>
        </p>
      )}
      {properties}
      {!readOnly && (
        <div className={cx("flex items-center gap-4 self-start text-[13px]", page && "ml-10")}>
          <TaskPicker
            label={parent ? "Move under another task" : "Make it a subtask of"}
            trigger={parent ? "Move under another task…" : "Make it a subtask of…"}
            triggerClassName="text-accent hover:underline"
            candidates={() => parentCandidates(task.id, store.getState().tasks)}
            onPick={(p) => void setParent(store, task.id, p.id)}
          />
          {parent && (
            <button
              type="button"
              onClick={() => void setParent(store, task.id, null)}
              className="text-accent hover:underline"
            >
              Promote to a top-level task
            </button>
          )}
        </div>
      )}
      <section aria-label="Description" className={page ? "pl-10" : undefined}>
        <button
          type="button"
          aria-expanded={!descriptionFolded}
          onClick={() => setDescriptionFolded(!descriptionFolded)}
          title={descriptionFolded ? "Show the description" : "Fold the description"}
          className={cx(
            "group flex max-w-full items-center gap-1 text-left",
            page ? "-ml-5 mb-1" : "-ml-1 mb-1.5",
          )}
        >
          <ChevronRight
            size={14}
            aria-hidden
            className={cx(
              "shrink-0 text-ink-3 transition-transform group-hover:text-ink-2",
              !descriptionFolded && "rotate-90",
            )}
          />
          <SectionLabel>Description</SectionLabel>
          {excerpt && (
            <span className="ml-2 min-w-0 truncate text-[13px] text-ink-3">{excerpt}</span>
          )}
        </button>
        {!descriptionFolded && (
          <DescriptionEditor
            value={task.description}
            onSave={(description) => change([{ description }])}
            size={variant}
            attachments={attachmentsById}
            actions={files.actions}
            upload={files.uploader}
            autoFocus={focusDescription}
            readOnly={readOnly}
          />
        )}
      </section>
      {/* The page follows the mockup: subtasks right under the text, files after. */}
      {page ? [subtasks, attachmentList] : [attachmentList, subtasks]}
      <DependencyList task={task} page={page} />
      <TaskNotes task={task} page={page} readOnly={readOnly} />
      <BoardsSection
        owner={boardOwner}
        shows={task.id}
        title={task.title}
        always
        className={page ? "pl-10" : undefined}
      />
      <MeetingsSection link={{ task: task.id }} page={page} />
      <SessionsPanel task={task} page={page} />
      <div className={page ? "pl-10" : undefined}>
        <Comments task={task} />
      </div>
      {page ? (
        <details className="pl-10">
          <summary className="cursor-pointer font-display text-[15px] tracking-wide text-ink-2">
            Activity
          </summary>
          <div className="pt-2">
            <ActivityFeed task={task} />
          </div>
        </details>
      ) : (
        <section aria-label="Activity">
          <SectionLabel className="mb-1.5 block">Activity</SectionLabel>
          <ActivityFeed task={task} />
        </section>
      )}
    </div>
  );
}

/**
 * While a task is dragged from a view (a board card), the panel shows two drop zones:
 * a strip at the top makes the dragged task this task's parent, the rest adds it as a
 * subtask. A zone that would change nothing or make a cycle is not shown.
 */
function DropZones({ taskId }: { taskId: string }) {
  const parent = useTaskDropTarget({ kind: "parent-of", id: taskId });
  const subtask = useTaskDropTarget({ kind: "subtask-of", id: taskId });
  const readOnly = useReadOnlyTask(useStoreState((s) => s.tasks[taskId]));
  if (readOnly || (!parent.active && !subtask.active)) return null;
  const zone =
    "flex items-center justify-center rounded-xl border-2 border-dashed border-accent/50 bg-raised/90 text-[13.5px] text-ink-2 backdrop-blur-sm";
  return (
    <div className="absolute inset-0 z-20 flex flex-col gap-2 p-2">
      {parent.active && (
        <div
          {...parent.props}
          className={cx(zone, "h-24 shrink-0", parent.isOver && DROP_OVER_CLASS)}
        >
          Make it the parent of this task
        </div>
      )}
      {subtask.active && (
        <div {...subtask.props} className={cx(zone, "flex-1", subtask.isOver && DROP_OVER_CLASS)}>
          Add as a subtask
        </div>
      )}
    </div>
  );
}

let lastOpened = { id: "", at: 0 };

/**
 * Crumples a sheet when a task opens (paper sounds, parchment theme), but not for a task
 * just created (it already scribbled). The same task opened again within half a second is
 * one opening (React's dev double effects, the panel handing over to the full page).
 */
function useOpenSound(taskId: string, exists: boolean, justCreated: boolean) {
  useEffect(() => {
    if (!exists || justCreated) return;
    const now = Date.now();
    if (lastOpened.id === taskId && now - lastOpened.at < 500) return;
    lastOpened = { id: taskId, at: now };
    playSound("crumple");
  }, [taskId, exists, justCreated]);
}

/** Right-hand panel for one task, opened with `?task=<id>`. Every field saves on change. */
export function TaskDetail({
  taskId,
  focusDescription = false,
}: {
  taskId: string;
  /** Opens with the cursor in the description (a task just created). */
  focusDescription?: boolean;
}) {
  const store = useTaskStore();
  const task = useStoreState((s) => s.tasks[taskId]);
  const readOnly = useReadOnlyTask(task);
  useOpenSound(taskId, !!task, focusDescription);
  const parent = useStoreState((s) => (task?.parent_id ? s.tasks[task.parent_id] : undefined));
  const openTask = useOpenTask();
  const navigate = useNavigate();

  if (!task) {
    return (
      <aside className="flex w-[30rem] shrink-0 flex-col items-center justify-center gap-2 border-l border-line bg-raised p-6 text-ink-3">
        This task no longer exists.
        <button
          type="button"
          onClick={() => openTask(null)}
          className="text-accent hover:underline"
        >
          Close
        </button>
      </aside>
    );
  }

  return (
    <aside
      aria-label="Task details"
      className="tex-sheet relative m-2 ml-0 flex w-[30rem] shrink-0 flex-col overflow-hidden rounded-2xl border border-line bg-raised shadow-2xl shadow-black/15"
    >
      <DropZones taskId={task.id} />
      <div className="flex items-center gap-1 border-b border-line px-3 py-2 text-[13px] text-ink-3">
        {parent ? (
          <button
            type="button"
            onClick={() => openTask(parent.id)}
            className="flex min-w-0 items-center gap-1 truncate rounded-md px-1.5 py-0.5 hover:bg-hover hover:text-ink"
          >
            <ArrowUpRight size={13} className="rotate-[-90deg]" /> {parent.title}
          </button>
        ) : (
          <span className="px-1.5">Task</span>
        )}
        <span className="flex-1" />
        <button
          type="button"
          onClick={() =>
            void navigate({
              to: "/task/$taskId",
              params: { taskId: task.id },
              // A task just created keeps the cursor in its description on the full page.
              search: focusDescription ? { focus: "description" } : {},
            })
          }
          title="Open the full page (Shift+Enter in a list)"
          className="flex items-center gap-1.5 rounded-md bg-hover px-2.5 py-1 text-ink-2 hover:bg-selected hover:text-ink"
        >
          <Maximize2 size={13} /> Open
        </button>
        {!readOnly && <JiraLink task={task} />}
        <CopyIdButton taskId={task.id} />
        {!readOnly && (
          <IconButton
            label="Delete (Ctrl+Z to undo)"
            onClick={() => {
              void deleteTask(store, task.id);
              openTask(null);
            }}
            className="hover:text-danger"
          >
            <Trash2 size={15} />
          </IconButton>
        )}
        <IconButton label="Close" onClick={() => openTask(null)}>
          <X size={16} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <TaskEditor
          task={task}
          variant="panel"
          focusDescription={focusDescription}
          onDone={() => openTask(null)}
        />
      </div>
    </aside>
  );
}

/** The full task page (`/task/:id`): a wide sheet for writing. */
export function TaskPage({
  taskId,
  focusDescription = false,
}: {
  taskId: string;
  focusDescription?: boolean;
}) {
  const store = useTaskStore();
  const navigate = useNavigate();
  const task = useStoreState((s) => s.tasks[taskId]);
  const readOnly = useReadOnlyTask(task);
  useOpenSound(taskId, !!task, focusDescription);
  const project = useStoreState((s) =>
    task?.project_id ? s.projects[task.project_id] : undefined,
  );
  const status = useStoreState((s) => s.statuses.find((x) => x.id === task?.status_id));
  const parent = useStoreState((s) => (task?.parent_id ? s.tasks[task.parent_id] : undefined));

  const back = project
    ? ({ to: "/project/$projectId", params: { projectId: project.id } } as const)
    : ({ to: "/inbox" } as const);

  if (!task) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-ink-3">
        This task no longer exists.
        <Link to="/inbox" search={{}} className="text-accent hover:underline">
          Back to the Inbox
        </Link>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-6 py-3 text-[13.5px] text-ink-2">
        <Link
          {...back}
          search={{ task: task.id }}
          title="Back (Esc)"
          className="flex items-center gap-2 rounded-md px-1.5 py-0.5 hover:bg-hover hover:text-ink"
        >
          <ArrowLeft size={15} />
          {project ? (
            <>
              <ProjectMark project={project} />
              {project.name}
            </>
          ) : (
            "Inbox"
          )}
        </Link>
        {parent && (
          <>
            <ChevronRight size={13} className="text-ink-3" />
            <Link
              to="/task/$taskId"
              params={{ taskId: parent.id }}
              search={{}}
              className="max-w-64 truncate rounded-md px-1.5 py-0.5 hover:bg-hover hover:text-ink"
            >
              {parent.title}
            </Link>
          </>
        )}
        {status && (
          <>
            <ChevronRight size={13} className="text-ink-3" />
            <span>{status.name}</span>
          </>
        )}
        <span className="flex-1" />
        {!readOnly && <JiraLink task={task} />}
        <CopyIdButton taskId={task.id} />
        {!readOnly && (
          <IconButton
            label="Delete (Ctrl+Z to undo)"
            onClick={() => {
              void deleteTask(store, task.id);
              void navigate({ ...back, search: {} });
            }}
            className="hover:text-danger"
          >
            <Trash2 size={15} />
          </IconButton>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-8">
        <article className="tex-sheet mx-auto max-w-[820px] rounded-xl border border-line bg-raised px-10 py-11 shadow-xl shadow-black/10 sm:px-14 clean:border-transparent clean:pt-4 clean:shadow-none">
          <TaskEditor
            key={task.id}
            task={task}
            variant="page"
            focusDescription={focusDescription}
            onDone={() => void navigate({ ...back, search: {} })}
          />
        </article>
      </div>
    </div>
  );
}
