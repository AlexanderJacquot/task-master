import { Diamond } from "lucide-react";
import { cx, FOCUS } from "../../components/ui";
import type { Task, TaskChange } from "../../lib/types";
import { GHOST, PILL, SET } from "./pill";

/** Whether the task is a milestone (ADR 056): a pill on its page, a button in the panel. */
export function MilestoneToggle({
  task,
  change,
  pill = false,
}: {
  task: Task;
  change: (changes: TaskChange[]) => void;
  pill?: boolean;
}) {
  const on = !!task.milestone;
  return (
    <button
      type="button"
      aria-pressed={on}
      title={
        on
          ? task.due_date
            ? "On the roadmap, on its due date. Click to make it an ordinary task."
            : "Set a due date to see it on the roadmap"
          : "Show it on the roadmap as a diamond, on its due date"
      }
      onClick={() => change([{ milestone: !on }])}
      className={
        pill
          ? cx(PILL, on ? SET : GHOST)
          : cx(
              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[13px] transition-colors",
              FOCUS,
              on ? "bg-selected text-ink" : "text-ink-2 hover:bg-hover",
            )
      }
    >
      <Diamond size={12} aria-hidden className={cx(on && "fill-current text-rubric")} />
      {on ? "Milestone" : "Make it a milestone"}
      {on && !task.due_date && <span className="text-ink-3">(no due date)</span>}
    </button>
  );
}
