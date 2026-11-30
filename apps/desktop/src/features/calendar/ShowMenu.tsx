// The calendar's Show menu: which kinds of items are drawn (lib/calendarView.ts).

import { DropdownMenu } from "radix-ui";
import { CheckIcon as Check, FilterIcon } from "../../components/TaskIcons";
import { Button, cx, MENU, MENU_ITEM, MENU_SEPARATOR } from "../../components/ui";
import { type CalendarShow, SHOW_ALL, useCalendarView } from "../../lib/calendarView";

export function ShowMenu({ provider }: { provider: string }) {
  const show = useCalendarView((s) => s.show);
  const setShow = useCalendarView((s) => s.setShow);
  const kinds: Array<{ id: keyof CalendarShow; label: string; note?: string }> = [
    { id: "events", label: `${provider} events` },
    { id: "meetings", label: "Meetings" },
    { id: "tasks", label: "Tasks", note: "blocks, day plans, due dates" },
  ];
  const hidden = kinds.filter((k) => !show[k.id]).length;
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button
          size="sm"
          title="Choose what the calendar shows"
          className={cx(hidden > 0 && "bg-selected text-ink")}
        >
          <FilterIcon size={14} />
          Show
          {hidden > 0 && <span className="text-ink-3">· {hidden} hidden</span>}
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className={cx(MENU, "min-w-60")}>
          {kinds.map((k) => (
            <DropdownMenu.CheckboxItem
              key={k.id}
              checked={show[k.id]}
              onCheckedChange={(on) => setShow({ [k.id]: on === true })}
              // Several can be changed in one go.
              onSelect={(e) => e.preventDefault()}
              className={cx(MENU_ITEM, "pl-7")}
            >
              <DropdownMenu.ItemIndicator className="absolute left-2 inline-flex">
                <Check size={14} className="text-accent!" />
              </DropdownMenu.ItemIndicator>
              {k.label}
              {k.note && <span className="ml-auto pl-3 text-xs text-ink-3">{k.note}</span>}
            </DropdownMenu.CheckboxItem>
          ))}
          <DropdownMenu.Separator className={MENU_SEPARATOR} />
          <DropdownMenu.Item
            className={cx(MENU_ITEM, "pl-7")}
            onSelect={() => setShow({ events: true, meetings: true, tasks: false })}
          >
            Only the calendar, no tasks
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={cx(MENU_ITEM, "pl-7")}
            disabled={hidden === 0}
            onSelect={() => setShow(SHOW_ALL)}
          >
            Show everything
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
