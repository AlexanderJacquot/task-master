import { ChevronDown, ChevronRight } from "lucide-react";
import { memo, useState } from "react";
import { DatePicker } from "../../components/DatePicker";
import { AssigneeAvatar } from "../../components/MemberAvatar";
import { MilestoneMark } from "../../components/MilestoneMark";
import { AgentsIcon as Bot, PriorityIcon as Flag } from "../../components/TaskIcons";
import { Chip, cx, Dot, PRIORITIES, PRIORITY_STYLE, Select, TaskCheck } from "../../components/ui";
import { formatDue } from "../../lib/dates";
import { type ClickMods, isSelectClick, modsOf } from "../../lib/selection";
import { statusesForProject } from "../../lib/statuses";
import type { Project, Status, Tag, Task, TaskChange } from "../../lib/types";
import { isAgentTask } from "../../lib/views";
import { ReadOnly, useReadOnlyTask } from "../../store/readOnly";
import { SessionChip } from "../agents/SessionChip";

export interface RowHandlers {
  onOpen(id: string): void;
  /** Opens the full task page. */
  onOpenPage(id: string): void;
  onToggleDone(id: string): void;
  onToggleCollapse(id: string): void;
  onChange(id: string, changes: TaskChange[]): void;
  /** Ctrl/Shift+click: adds the task to the multi-selection (or a range of tasks). */
  onPick(id: string, mods: ClickMods): void;
}

export interface RowLookups {
  statuses: Status[];
  projects: Record<string, Project>;
  tags: Record<string, Tag>;
  today: string;
  /** Hide the project label in a project's own view. */
  showProject: boolean;
}

interface Props extends RowHandlers, RowLookups {
  task: Task;
  depth: number;
  childCount: number;
  childDone: number;
  visibleChildren: number;
  expanded: boolean;
  selected: boolean;
  /** In the multi-selection (Ctrl/Shift+click): marked more strongly than the open task. */
  picked?: boolean;
}

/** Levels of indentation drawn; deeper subtasks line up with the last one. */
const MAX_INDENT = 8;

/** Each level steps in by the chevron and the check: a subtask's chevron sits under its
 * parent's title. */
function indent(depth: number): string {
  return `${0.5 + Math.min(depth, MAX_INDENT) * 2.4}rem`;
}

/** One task line. Memoized: re-renders only when its task (or the lookups) change. */
export const TaskRow = memo(function TaskRow(p: Props) {
  const { task } = p;
  const readOnly = useReadOnlyTask(task);
  const [editingTitle, setEditingTitle] = useState(false);
  const category = p.statuses.find((s) => s.id === task.status_id)?.category;
  const done = category === "done" || category === "cancelled";
  const overdue = !done && task.due_date !== null && task.due_date < p.today;
  const project = task.project_id ? p.projects[task.project_id] : undefined;

  const status = p.statuses.find((s) => s.id === task.status_id);
  const hasFlag = !done && (task.priority === "urgent" || task.priority === "high");

  return (
    <div
      className={cx(
        // A size container: on a narrow row (the detail panel open in a small window) the
        // hover controls give their width to the title instead of hiding it entirely.
        "group @container/row mx-6 flex h-[34px] items-center gap-3 rounded-[9px] pr-2 transition-colors",
        p.picked
          ? "bg-selected ring-1 ring-accent/50 ring-inset"
          : p.selected
            ? "bg-selected"
            : "hover:bg-hover",
      )}
      style={{ paddingLeft: indent(p.depth) }}
      data-testid="task-row"
      data-picked={p.picked || undefined}
    >
      <button
        type="button"
        aria-label={p.expanded ? "Collapse subtasks" : "Expand subtasks"}
        aria-expanded={p.expanded}
        onClick={() => p.onToggleCollapse(task.id)}
        className={cx(
          "-mr-1.5 flex w-4 shrink-0 justify-center text-ink-3 hover:text-ink",
          !p.visibleChildren && "invisible",
        )}
      >
        {p.expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      <ReadOnly when={readOnly}>
        <TaskCheck
          checked={done}
          onChange={() => p.onToggleDone(task.id)}
          label={`Done: ${task.title}`}
          color={status?.color ?? null}
        />
      </ReadOnly>

      {editingTitle ? (
        <input
          // biome-ignore lint/a11y/noAutofocus: entered by an explicit double-click
          autoFocus
          defaultValue={task.title}
          aria-label="Title"
          className="min-w-0 flex-1 rounded-md border border-accent bg-raised px-1.5 text-ink focus:outline-none"
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              e.currentTarget.value = task.title;
              e.currentTarget.blur();
            }
          }}
          onBlur={(e) => {
            const title = e.currentTarget.value.trim();
            setEditingTitle(false);
            if (title && title !== task.title) p.onChange(task.id, [{ title }]);
          }}
        />
      ) : (
        <button
          type="button"
          aria-pressed={p.picked ? true : undefined}
          // Shift+click would also select the page's text.
          onMouseDown={(e) => e.shiftKey && e.preventDefault()}
          onClick={(e) => {
            if (isSelectClick(e)) p.onPick(task.id, modsOf(e));
            else p.onOpen(task.id);
          }}
          onDoubleClick={(e) => !readOnly && !isSelectClick(e) && setEditingTitle(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.shiftKey) {
              e.preventDefault();
              p.onOpenPage(task.id);
            }
          }}
          className={cx(
            "min-w-0 flex-1 truncate rounded-sm text-left focus-visible:outline-2 focus-visible:outline-accent",
            done ? "text-ink-3 line-through" : "text-ink",
          )}
          title={`Click to open · Ctrl/Shift+click to select · Shift+Enter for the full page${readOnly ? "" : " · double-click to rename"}`}
        >
          {isAgentTask(task) && (
            <Bot
              size={13}
              className="mr-1 inline align-[-2px] text-accent"
              aria-label="Agent task"
            />
          )}
          {task.milestone && <MilestoneMark done={done} />}
          {task.title}
        </button>
      )}

      {p.childCount > 0 && (
        <span className="text-[12.5px] text-ink-3 tabular-nums" title="Subtasks done">
          {p.childDone}/{p.childCount}
        </span>
      )}
      <SessionChip taskId={task.id} className="max-w-52" />
      {task.tag_ids.map((id) => (p.tags[id] ? <Chip key={id}>#{p.tags[id].name}</Chip> : null))}
      {p.showProject && project && (
        <span className="hidden max-w-36 items-center gap-1.5 truncate text-[12.5px] text-ink-3 md:flex">
          <Dot color={project.color} />
          {project.name}
        </span>
      )}
      <AssigneeAvatar assigneeId={task.assignee_id} />

      <ReadOnly when={readOnly}>
        <DatePicker
          value={task.due_date}
          today={p.today}
          onValueChange={(due_date) => p.onChange(task.id, [{ due_date }])}
          className={cx(
            "shrink-0 rounded text-right text-[12.5px] tabular-nums hover:bg-hover",
            overdue ? "text-danger" : "text-ink-2",
            task.due_date
              ? "px-1"
              : // No padding while hidden: a zero-width box with padding still shows a sliver.
                "w-0 overflow-hidden group-hover:w-auto group-hover:px-1 focus-visible:w-auto focus-visible:px-1 data-[state=open]:w-auto data-[state=open]:px-1",
          )}
          aria-label="Set due date"
        >
          {task.due_date ? formatDue(task.due_date, p.today) : "Due…"}
        </DatePicker>
      </ReadOnly>
      {hasFlag && (
        <Flag
          size={14}
          aria-label={`${task.priority} priority`}
          className={cx("shrink-0 fill-current", PRIORITY_STYLE[task.priority])}
        />
      )}

      {!readOnly && (
        <span className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 @max-[32rem]/row:hidden">
          <Select
            aria-label="Priority"
            value={task.priority}
            onValueChange={(priority) => p.onChange(task.id, [{ priority }])}
            className="w-[5.5rem] text-xs"
            options={PRIORITIES.map((pr) => ({ ...pr, className: PRIORITY_STYLE[pr.value] }))}
          />
          <Select
            aria-label="Status"
            value={task.status_id}
            onValueChange={(status_id) => p.onChange(task.id, [{ status_id }])}
            className="w-28 text-xs text-ink-2"
            options={statusesForProject(p.statuses, task.project_id).map((s) => ({
              value: s.id,
              label: s.name,
              icon: <Dot color={s.color ?? null} />,
            }))}
          />
        </span>
      )}
    </div>
  );
});
