import { Diamond } from "lucide-react";
import { cx, FOCUS } from "../components/ui";
import { GHOST, PILL, SET } from "../features/task-detail/pill";
import type { Task } from "../lib/types";
import { setMilestone, useIsMilestone } from "./milestones";

/** The yes/no in a task's details: a pill on its page, a small button in the side panel. */
export function MilestoneToggle({ task, pill = false }: { task: Task; pill?: boolean }) {
  const on = useIsMilestone()(task);
  return (
    <button
      type="button"
      aria-pressed={on}
      title={on && !task.due_date ? "Set a due date to see it on the roadmap" : undefined}
      onClick={() => setMilestone(task.id, !on)}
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
      <Diamond size={12} className={cx(on && "fill-current text-rubric")} />
      {on ? "Milestone" : "Make it a milestone"}
    </button>
  );
}
