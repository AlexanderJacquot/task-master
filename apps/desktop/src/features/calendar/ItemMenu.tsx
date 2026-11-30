// The right-click menu of a task's items on the calendar (time blocks, day plans and
// deadlines): open the task, grey the item out or show it normally again.

// Eye and EyeOff have no glyph in the app's icon set yet.
import { Eye, EyeOff } from "lucide-react";
import { ContextMenu } from "radix-ui";
import type { ReactNode } from "react";
import { ExternalIcon } from "../../components/TaskIcons";
import { cx, MENU, MENU_ITEM } from "../../components/ui";
import { useCalendarView, useGreyed } from "../../lib/calendarView";
import type { Task } from "../../lib/types";
import { useCalendar } from "./shared";

/** Very faint, still readable and clickable. */
export const GREYED_CLASS = "opacity-25 grayscale";

export function ItemMenu({
  itemKey,
  task,
  children,
}: {
  /** The item, as `greyKey` names it. */
  itemKey: string;
  task: Task | undefined;
  /** The item's button. */
  children: ReactNode;
}) {
  const { openTask } = useCalendar();
  const greyed = useGreyed(itemKey);
  const setGreyed = useCalendarView((s) => s.setGreyed);
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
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
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
