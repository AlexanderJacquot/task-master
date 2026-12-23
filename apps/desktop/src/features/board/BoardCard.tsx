import { memo } from "react";
import { AssigneeAvatar } from "../../components/MemberAvatar";
import {
  AgentsIcon as Bot,
  EstimateIcon as Clock,
  ChildIcon as CornerDownRight,
  DoneIcon,
  ListChecksIcon as ListChecks,
} from "../../components/TaskIcons";
import { Chip, cx, Dot, PRIORITY_PILL } from "../../components/ui";
import { MilestoneMark } from "../../ideas/MilestoneMark";
import { MILESTONE_TAG, useIsMilestone } from "../../ideas/milestones";
import { daysFrom, formatDue, isoDate } from "../../lib/dates";
import { useOrnament } from "../../lib/ornaments";
import type { Epic, Project, Status, Tag, Task } from "../../lib/types";
import { isAgentTask } from "../../lib/views";
import { useStoreState } from "../../store/context";
import { SessionChip } from "../agents/SessionChip";
import { EpicMark } from "../organize/EpicMark";
import { DoneStamp, PriorityRibbon, useDoneStamp } from "../ornaments/Ornaments";

/** Height of a card plus the gap below it; fixed so columns virtualize without measuring. */
export const CARD_SLOT = 98;

export interface CardLookups {
  statuses: Status[];
  projects: Record<string, Project>;
  epics: Record<string, Epic>;
  tags: Record<string, Tag>;
  today: string;
  /** Hide the project label in a project's own view. */
  showProject: boolean;
}

interface Props extends CardLookups {
  task: Task;
  childCount: number;
  childDone: number;
  selected?: boolean;
  /** In the multi-selection (Ctrl/Shift+click). */
  picked?: boolean;
  /** The card left in place while its overlay is dragged. */
  placeholder?: boolean;
  /** The floating copy under the pointer. */
  overlay?: boolean;
}

/**
 * The face of a card: title, project, epic, tags, priority, due date, subtask progress,
 * the assignee on a team task and, on a subtask, its parent.
 */
export const CardFace = memo(function CardFace(p: Props) {
  const { task } = p;
  const category = p.statuses.find((s) => s.id === task.status_id)?.category;
  const done = category === "done" || category === "cancelled";
  const overdue = !done && task.due_date !== null && task.due_date < p.today;
  const untouchedDays = daysFrom(isoDate(new Date(task.updated_at)), p.today);
  const stale = !done && untouchedDays >= 30;
  const project = task.project_id ? p.projects[task.project_id] : undefined;
  const epic = task.epic_id ? p.epics[task.epic_id] : undefined;
  const milestone = useIsMilestone()(task);
  const tags = task.tag_ids
    .flatMap((id) => (p.tags[id] ? [p.tags[id]] : []))
    // The diamond says it already.
    .filter((tag) => !milestone || tag.name.toLowerCase() !== MILESTONE_TAG);
  const stamp = useDoneStamp();
  const flagged = (task.priority === "urgent" || task.priority === "high") && !done;
  const ribbon = useOrnament("priorityRibbon") !== null && flagged;
  const parentTitle = useStoreState((s) =>
    task.parent_id ? (s.tasks[task.parent_id]?.title ?? null) : null,
  );

  return (
    <div
      className={cx(
        "relative flex h-[88px] flex-col gap-1.5 overflow-hidden rounded-[11px] border bg-raised px-3 py-2.5 shadow-sm shadow-black/10 transition-colors clean:rounded-lg clean:shadow-black/5",
        p.picked
          ? "border-accent ring-2 ring-accent"
          : p.selected
            ? "border-accent ring-1 ring-accent"
            : "border-line hover:border-line-strong",
        p.placeholder && "opacity-40",
        p.overlay && "rotate-1 shadow-xl shadow-black/30",
      )}
    >
      {done && stamp && <DoneStamp cancelled={category === "cancelled"} />}
      {flagged && <PriorityRibbon urgent={task.priority === "urgent"} />}
      <p
        className={cx(
          "line-clamp-2 min-h-0 leading-snug text-ink",
          ribbon && "pr-6",
          done && "text-ink-3 line-through",
        )}
      >
        {done && !stamp && (
          <DoneIcon
            size={15}
            className="mr-1 inline align-[-3px] text-rubric"
            aria-label={category === "done" ? "Done" : "Cancelled"}
          />
        )}
        {isAgentTask(task) && (
          <Bot size={13} className="mr-1 inline align-[-2px] text-accent" aria-label="Agent task" />
        )}
        {milestone && <MilestoneMark done={done} />}
        {task.title}
      </p>
      <div className="mt-auto flex min-w-0 items-center gap-1.5 text-xs text-ink-2">
        {(task.priority === "urgent" || task.priority === "high") && !done && (
          <span className={cx("shrink-0 rounded-md px-1.5", PRIORITY_PILL[task.priority])}>
            {task.priority === "urgent" ? "Urgent" : "High"}
          </span>
        )}
        {p.showProject && project && (
          <span className="flex min-w-8 shrink items-center gap-1" title={project.name}>
            <Dot color={project.color} />
            <span className="truncate">{project.name}</span>
          </span>
        )}
        {epic && (
          <span
            className="flex min-w-8 shrink items-center gap-1 text-violet-800 dark:text-violet-300"
            style={epic.color ? { color: epic.color } : undefined}
            title={epic.name}
          >
            <EpicMark epic={epic} size={10} />
            <span className="truncate">{epic.name}</span>
          </span>
        )}
        {parentTitle !== null && (
          <span
            className="flex min-w-0 max-w-32 shrink items-center gap-1 text-ink-3"
            title={`Subtask of ${parentTitle}`}
          >
            <CornerDownRight size={12} className="shrink-0" aria-hidden="true" />
            <span className="sr-only">Subtask of </span>
            <span className="truncate">{parentTitle}</span>
          </span>
        )}
        <SessionChip taskId={task.id} className="max-w-36 shrink-0" />
        {/* Tags give way first, so the project and the epic stay readable. */}
        <span className="flex min-w-0 shrink-[4] gap-1 overflow-hidden">
          {tags.map((tag) => (
            <Chip key={tag.id} className="min-w-0 shrink whitespace-nowrap">
              <span className="truncate" title={`#${tag.name}`}>
                #{tag.name}
              </span>
            </Chip>
          ))}
        </span>
        {/* Pushes the counts and the due date right; takes no room from the labels. */}
        <span className="flex-1" />
        {stale && (
          <span
            className="flex shrink-0 items-center gap-1 text-ink-3"
            title={`Not updated for ${untouchedDays} days`}
          >
            <Clock size={12} aria-hidden="true" />
            Stale
            <span className="sr-only">: not updated for {untouchedDays} days</span>
          </span>
        )}
        {p.childCount > 0 && (
          <span className="flex shrink-0 items-center gap-1 tabular-nums" title="Subtasks done">
            <ListChecks size={12} /> {p.childDone}/{p.childCount}
          </span>
        )}
        {task.due_date && (
          <span className={cx("shrink-0 tabular-nums", overdue && "text-danger")}>
            {formatDue(task.due_date, p.today)}
          </span>
        )}
        <AssigneeAvatar assigneeId={task.assignee_id} />
      </div>
    </div>
  );
});
