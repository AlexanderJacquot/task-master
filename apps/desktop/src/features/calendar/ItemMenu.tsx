// The right-click menu of a task's items on the calendar (time blocks, day plans and
// deadlines): open the task, grey the item out or show it normally again, keep it out of the
// connected calendar or send it there (ADR 044).

// Eye, EyeOff, CalendarOff and CalendarCheck have no glyph in the app's icon set yet.
import { CalendarCheck, CalendarOff, Eye, EyeOff } from "lucide-react";
import { ContextMenu } from "radix-ui";
import type { ReactNode } from "react";
import { ExternalIcon } from "../../components/TaskIcons";
import { cx, MENU, MENU_ITEM } from "../../components/ui";
import { useCalendarView, useGreyed } from "../../lib/calendarView";
import { isTeamTask } from "../../lib/team";
import type { Task, TimeBlock } from "../../lib/types";
import { setBlockSkipsCalendar, updateTask } from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";
import { useCalendar } from "./shared";

/** Very faint, still readable and clickable. */
export const GREYED_CLASS = "opacity-25 grayscale";

/** Marks an item kept out of the connected calendar; nothing without one. */
export function KeptOut({ when, className }: { when: boolean | undefined; className?: string }) {
  const { syncsTo } = useCalendar();
  if (!when || !syncsTo) return null;
  return (
    <CalendarOff
      size={11}
      className={cx("shrink-0 text-ink-3", className)}
      aria-label={`Kept out of ${syncsTo}`}
    />
  );
}

interface Choice {
  /** What the menu calls the item when the task has another one here. */
  name: string;
  kept: boolean;
  set(kept: boolean): void;
}

/** What of this item the sync sends. A task planned for the day it is due has one chip for
 * both. Team tasks are never sent. */
function useCalendarChoices(
  task: Task | undefined,
  block: TimeBlock | undefined,
  day: "plan" | "due" | undefined,
): Choice[] {
  const store = useTaskStore();
  const team = useStoreState((s) => task !== undefined && isTeamTask(task, s.teamIds));
  if (!task || team) return [];
  if (block) {
    return [
      {
        name: "block",
        kept: Boolean(block.skip_calendar),
        set: (kept) => void setBlockSkipsCalendar(store, block.id, kept),
      },
    ];
  }
  const plan: Choice = {
    name: "day plan",
    kept: Boolean(task.plan_skip_calendar),
    set: (kept) => void updateTask(store, task.id, [{ plan_skip_calendar: kept }]),
  };
  const due: Choice = {
    name: "due date",
    kept: Boolean(task.due_skip_calendar),
    set: (kept) => void updateTask(store, task.id, [{ due_skip_calendar: kept }]),
  };
  if (day === "due") return [due];
  return task.due_date !== null && task.due_date === task.today_on ? [plan, due] : [plan];
}

export function ItemMenu({
  itemKey,
  task,
  block,
  day,
  children,
}: {
  /** The item, as `greyKey` names it. */
  itemKey: string;
  task: Task | undefined;
  /** The time block, or which of the task's days the item is. */
  block?: TimeBlock;
  day?: "plan" | "due";
  /** The item's button. */
  children: ReactNode;
}) {
  const { openTask, syncsTo } = useCalendar();
  const choices = useCalendarChoices(task, block, day);
  const greyed = useGreyed(itemKey);
  const setGreyed = useCalendarView((s) => s.setGreyed);
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild onContextMenu={(e) => e.stopPropagation()}>
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={cx(MENU, "min-w-48")}>
          {task && (
            <ContextMenu.Item className={MENU_ITEM} onSelect={() => openTask(task.id)}>
              <ExternalIcon size={14} /> Open task
            </ContextMenu.Item>
          )}
          <ContextMenu.Item className={MENU_ITEM} onSelect={() => setGreyed(itemKey, !greyed)}>
            {greyed ? <Eye size={14} /> : <EyeOff size={14} />}
            {greyed ? "Show normally" : "Grey out"}
          </ContextMenu.Item>
          {syncsTo &&
            choices.map((c) => {
              const what = choices.length > 1 ? `the ${c.name} ` : "";
              return (
                <ContextMenu.Item
                  key={c.name}
                  className={MENU_ITEM}
                  onSelect={() => c.set(!c.kept)}
                >
                  {c.kept ? <CalendarCheck size={14} /> : <CalendarOff size={14} />}
                  {c.kept ? `Send ${what}to ${syncsTo}` : `Keep ${what}out of ${syncsTo}`}
                </ContextMenu.Item>
              );
            })}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
