// A pill that picks a project or an epic for the task being captured: a list to search with
// the arrow keys, and (epics) a last entry that creates the name typed.

import { ChevronDown } from "lucide-react";
import { Popover } from "radix-ui";
import { type ReactNode, useId, useState } from "react";
import {
  CheckIcon as Check,
  AddIcon as Plus,
  SearchIcon as Search,
} from "../../components/TaskIcons";
import { cx, FOCUS, INPUT, MENU, MENU_ITEM } from "../../components/ui";

export interface ContainerOption {
  /** Empty: none (the Inbox, no epic). */
  id: string;
  label: string;
  icon?: ReactNode;
}

export function ContainerPicker({
  label,
  shown,
  icon,
  set,
  value,
  options,
  onPick,
  onCreate,
  onClosed,
  disabledReason,
  beside,
}: {
  /** "Project" or "Epic": the accessible name. */
  label: string;
  /** What the pill reads. */
  shown: string;
  icon?: ReactNode;
  /** A value is set (a quieter pill otherwise). */
  set: boolean;
  /** The chosen option's id, empty for none. */
  value: string;
  options: ContainerOption[];
  onPick(id: string): void;
  /** Offers creating a name no option has. */
  onCreate?(name: string): void;
  /** The list closed: takes the focus (the pill gets it when absent). */
  onClosed?(): void;
  /** Set: the pill cannot be changed, and why. */
  disabledReason?: string;
  /**
   * For the short quick-capture window: the list opens beside the pill, where it can slide
   * up and use the window's whole height. Below the pill, only two rows would fit.
   */
  beside?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();

  const name = query.trim();
  const matches = options.filter((o) => o.label.toLowerCase().includes(name.toLowerCase()));
  const exact = options.some((o) => o.label.toLowerCase() === name.toLowerCase());
  const entries: Array<{ key: string; run(): void; content: ReactNode; selected: boolean }> =
    matches.map((o) => ({
      key: o.id || "none",
      run: () => onPick(o.id),
      selected: o.id === value,
      content: (
        <>
          {o.icon}
          <span className="min-w-0 flex-1 truncate text-left">{o.label}</span>
          {o.id === value && <Check size={14} className="text-accent!" />}
        </>
      ),
    }));
  if (onCreate && name && !exact) {
    entries.push({
      key: "create",
      run: () => onCreate(name),
      selected: false,
      content: (
        <>
          <Plus size={14} className="text-accent!" />
          <span className="min-w-0 flex-1 truncate text-left text-accent">
            Create {label.toLowerCase()} “{name}”
          </span>
        </>
      ),
    });
  }
  const at = Math.min(active, entries.length - 1);
  const choose = (i: number) => {
    const entry = entries[i];
    if (!entry) return;
    setOpen(false);
    entry.run();
  };
  const optionId = (i: number) => `${listId}-${i}`;

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setQuery("");
        setActive(
          Math.max(
            options.findIndex((o) => o.id === value),
            0,
          ),
        );
      }}
    >
      <Popover.Trigger
        aria-label={`${label}: ${shown}`}
        title={disabledReason ?? `Choose the ${label.toLowerCase()}`}
        disabled={disabledReason !== undefined}
        className={cx(
          beside ? "max-w-[11rem]" : "max-w-[16rem]",
          "inline-flex h-7 min-w-0 items-center gap-1.5 rounded-full border border-line-strong px-2.5 text-[13px] transition-colors data-[state=open]:border-accent",
          set ? "bg-hover text-ink" : "text-ink-2",
          disabledReason === undefined && (set ? "hover:bg-selected" : "hover:bg-hover"),
          FOCUS,
        )}
      >
        {icon}
        <span className="truncate">{shown}</span>
        {disabledReason === undefined && (
          <ChevronDown size={13} aria-hidden className="shrink-0 text-ink-3" />
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side={beside ? "right" : "bottom"}
          align="start"
          aria-label={`Choose the ${label.toLowerCase()}`}
          sideOffset={4}
          collisionPadding={8}
          onCloseAutoFocus={(e) => {
            if (!onClosed) return;
            e.preventDefault();
            onClosed();
          }}
          className={cx(
            MENU,
            "z-[60] flex max-h-[min(18rem,var(--radix-popover-content-available-height))] max-w-[calc(100vw-1rem)] flex-col p-1.5",
            beside ? "w-64" : "w-72",
          )}
        >
          <div className="relative mb-1 shrink-0">
            <Search size={14} className="pointer-events-none absolute top-2 left-2.5 text-ink-3" />
            <input
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={at >= 0 ? optionId(at) : undefined}
              aria-label={`Find ${onCreate ? "or create " : ""}${label.toLowerCase()}`}
              value={query}
              placeholder={onCreate ? "Find or create…" : "Find…"}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const step = e.key === "ArrowDown" ? 1 : -1;
                  const n = entries.length;
                  if (n === 0) return;
                  const next = (at + step + n) % n;
                  setActive(next);
                  document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  choose(at);
                }
              }}
              className={cx(INPUT, "py-1 pl-8 text-[13px]")}
            />
          </div>
          <div
            id={listId}
            role="listbox"
            aria-label={label}
            className="min-h-0 space-y-0.5 overflow-y-auto"
          >
            {entries.map((entry, i) => (
              <button
                key={entry.key}
                id={optionId(i)}
                type="button"
                role="option"
                aria-selected={entry.selected}
                tabIndex={-1}
                onMouseMove={() => setActive(i)}
                onClick={() => choose(i)}
                className={cx(MENU_ITEM, "w-full cursor-pointer", i === at && "bg-accent/10")}
              >
                {entry.content}
              </button>
            ))}
            {entries.length === 0 && (
              <p className="px-2 py-2 text-[12.5px] text-ink-3">Nothing found</p>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
