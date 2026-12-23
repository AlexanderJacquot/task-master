import { Popover } from "radix-ui";
import { useRef, useState } from "react";
import { AddIcon as Plus } from "../../components/TaskIcons";
import { cx, Dot, MENU, MENU_ITEM, MENU_LABEL, PRIORITIES, Select } from "../../components/ui";
import { epicFitsProject } from "../../lib/epics";
import type { DueFilter, Epic, Priority, Project, Status, Tag, ViewFilter } from "../../lib/types";
import { EMPTY_FILTER, FILTER_NONE, filterIsEmpty } from "../../lib/views";
import { createEpic, createProject, createTag } from "../../store/actions";
import { useTaskStore } from "../../store/context";

interface Option {
  value: string;
  label: string;
  color?: string | null;
}

/** A chip that opens a searchable checklist; shows how many values are picked. */
export function MultiPick({
  label,
  ariaLabel,
  options,
  selected,
  onChange,
  createLabel,
  onCreate,
  disallowSpaces,
  quiet,
}: {
  label: string;
  /** Defaults to "Filter by <label>". */
  ariaLabel?: string;
  options: Option[];
  selected: string[];
  onChange(next: string[]): void;
  /** Button prefix when creating a missing option, e.g. "project". */
  createLabel?: string;
  /** Optional creator: offers creating the typed query when no option matches exactly. */
  onCreate?(name: string): Promise<string | null> | undefined;
  /** Reject whitespace when creating (tags). */
  disallowSpaces?: boolean;
  /** Plain text at the end of a row that shows the picks itself (the tag strip). */
  quiet?: boolean;
}) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const toggle = (value: string) =>
    onChange(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value]);
  const names = options.filter((o) => selected.includes(o.value)).map((o) => o.label);
  const trimmed = query.trim();
  const cleanName = disallowSpaces ? trimmed.replace(/^#/, "") : trimmed;
  const needle = cleanName.toLowerCase();
  const visible = needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;
  const exact = options.some((o) => o.label.replace(/^#/, "").toLowerCase() === needle);
  const invalidSpaces = Boolean(disallowSpaces && /\s/.test(cleanName));
  const canCreate = Boolean(onCreate && cleanName && !exact);
  const runCreate = async () => {
    if (!onCreate || !cleanName || exact || invalidSpaces) return;
    const id = await onCreate(cleanName);
    setQuery("");
    if (id && !selected.includes(id)) onChange([...selected, id]);
  };
  return (
    <Popover.Root
      onOpenChange={(open) => {
        if (!open) setQuery("");
      }}
    >
      <Popover.Trigger
        aria-label={ariaLabel ?? `Filter by ${label.toLowerCase()}`}
        className={cx(
          "max-w-52 truncate py-0.5 text-[13px]",
          quiet
            ? "rounded-md px-2 text-ink-3 hover:bg-hover hover:text-ink"
            : cx(
                "rounded-full border px-3",
                selected.length
                  ? "border-accent/60 bg-accent/10 text-accent"
                  : "border-line-strong text-ink-2 hover:bg-hover",
              ),
        )}
      >
        {label}
        {!quiet &&
          names.length > 0 &&
          `: ${names.length > 2 ? `${names.length} selected` : names.join(", ")}`}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          onOpenAutoFocus={(event) => {
            if (inputRef.current) {
              event.preventDefault();
              inputRef.current.focus();
            }
          }}
          className={cx(MENU, "flex max-h-72 w-56 flex-col")}
        >
          {(options.length > 0 || onCreate) && (
            <div className="border-b border-line p-1 pb-1.5">
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && needle) {
                    event.preventDefault();
                    if (visible[0]) toggle(visible[0].value);
                    else if (canCreate) void runCreate();
                  }
                }}
                placeholder={onCreate ? "Type to filter or create…" : "Type to filter…"}
                aria-label={`Search ${label.toLowerCase()}`}
                className="w-full rounded-md bg-transparent px-2 py-1 text-[13px] text-ink outline-none placeholder:text-ink-3 focus:bg-hover/60"
              />
            </div>
          )}
          <div className="overflow-y-auto pt-1">
            {options.length === 0 && !canCreate && <p className={MENU_LABEL}>Nothing yet</p>}
            {options.length > 0 && visible.length === 0 && !canCreate && (
              <p className={MENU_LABEL}>No match</p>
            )}
            {visible.map((o) => (
              <label key={o.value} className={cx(MENU_ITEM, "cursor-pointer hover:bg-accent/10")}>
                <input
                  type="checkbox"
                  checked={selected.includes(o.value)}
                  onChange={() => toggle(o.value)}
                />
                {o.color !== undefined && <Dot color={o.color} />}
                <span className="truncate">{o.label}</span>
              </label>
            ))}
            {canCreate && (
              <button
                type="button"
                disabled={invalidSpaces}
                onClick={() => void runCreate()}
                className={cx(
                  MENU_ITEM,
                  "w-full cursor-pointer text-accent hover:bg-accent/10 disabled:cursor-default disabled:text-ink-3",
                )}
              >
                <Plus size={14} className="text-accent!" />
                <span className="truncate">
                  {invalidSpaces
                    ? "Tags cannot contain spaces"
                    : `Create ${createLabel ?? label.toLowerCase()} “${cleanName}”`}
                </span>
              </button>
            )}
          </div>
          {selected.length > 0 && (
            <div className="border-t border-line pt-1">
              <button
                type="button"
                onClick={() => onChange([])}
                className={cx(
                  MENU_ITEM,
                  "w-full cursor-pointer text-xs text-ink-2 hover:bg-accent/10 hover:text-ink",
                )}
              >
                Unselect all
              </button>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const DUE_OPTIONS: Array<{ value: DueFilter | ""; label: string }> = [
  { value: "", label: "Any due date" },
  { value: "overdue", label: "Overdue" },
  { value: "today", label: "Due today or earlier" },
  { value: "week", label: "Due within 7 days" },
  { value: "none", label: "No due date" },
];

/**
 * Whether the Epic filter offers `epic`: one picked already, or one that fits the picked
 * projects (any of them), else the view's project; with neither, every epic.
 */
function epicOffered(
  epic: Epic,
  filter: ViewFilter,
  projects: Record<string, Project>,
  projectId: string | undefined,
): boolean {
  if (filter.epic_ids.includes(epic.id)) return true;
  const picked = filter.project_ids.filter((id) => projects[id]);
  const within = picked.length ? picked : projectId ? [projectId] : [];
  return !within.length || within.some((id) => epicFitsProject(epic, id, projects));
}

/** Filters on top of the view's scope: status, priority, project, epic, tags, due date. */
export function FilterBar({
  filter,
  onChange,
  statuses,
  projects,
  epics,
  tags,
  projectId,
  hideTags = false,
}: {
  filter: ViewFilter;
  onChange(filter: ViewFilter): void;
  statuses: Status[];
  projects: Record<string, Project>;
  epics: Record<string, Epic>;
  tags: Record<string, Tag>;
  /** The project the view is scoped to, if any: its epics (and loose ones) are offered. */
  projectId?: string;
  /** The tag strip over the view picks the tags (an idea being tried, src/ideas). */
  hideTags?: boolean;
}) {
  const store = useTaskStore();
  const set = (patch: Partial<ViewFilter>) => onChange({ ...filter, ...patch });
  const byRank = <T extends { rank: string }>(a: T, b: T) => (a.rank < b.rank ? -1 : 1);
  return (
    <div className="flex flex-wrap items-center gap-2 px-10 pb-2">
      <span className="text-[13px] text-ink-3">Filter by</span>
      <MultiPick
        label="Status"
        options={statuses.map((s) => ({ value: s.id, label: s.name, color: s.color }))}
        selected={filter.status_ids}
        onChange={(status_ids) => set({ status_ids })}
      />
      <MultiPick
        label="Priority"
        options={PRIORITIES}
        selected={filter.priorities}
        onChange={(priorities) => set({ priorities: priorities as Priority[] })}
      />
      <MultiPick
        label="Project"
        createLabel="project"
        onCreate={(name) => createProject(store, name)}
        options={Object.values(projects)
          .filter((p) => p.archived_at === null)
          .sort(byRank)
          .map((p) => ({ value: p.id, label: p.name, color: p.color }))}
        selected={filter.project_ids}
        onChange={(project_ids) => set({ project_ids })}
      />
      <MultiPick
        label="Epic"
        createLabel="epic"
        onCreate={(name) =>
          createEpic(
            store,
            name,
            filter.project_ids.length === 1 ? (filter.project_ids[0] ?? null) : (projectId ?? null),
          )
        }
        options={[
          { value: FILTER_NONE, label: "No epic" },
          ...Object.values(epics)
            .filter((e) => epicOffered(e, filter, projects, projectId))
            .sort(byRank)
            .map((e) => ({ value: e.id, label: e.name })),
        ]}
        selected={filter.epic_ids}
        onChange={(epic_ids) => set({ epic_ids })}
      />
      {!hideTags && (
        <MultiPick
          label="Tags"
          createLabel="tag"
          disallowSpaces
          onCreate={(name) => createTag(store, name)}
          options={[
            { value: FILTER_NONE, label: "No tag" },
            ...Object.values(tags)
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((t) => ({ value: t.id, label: `#${t.name}` })),
          ]}
          selected={filter.tag_ids}
          onChange={(tag_ids) => set({ tag_ids })}
        />
      )}
      <Select
        aria-label="Filter by due date"
        value={filter.due ?? ""}
        onValueChange={(due) => set({ due: due || null })}
        className={cx(
          "rounded-full! border px-3 text-[13px]",
          filter.due
            ? "border-accent/60 bg-accent/10 text-accent"
            : "border-line-strong text-ink-2 hover:bg-hover",
        )}
        options={DUE_OPTIONS}
      />
      {!filterIsEmpty(filter) && (
        <button
          type="button"
          onClick={() => onChange(EMPTY_FILTER)}
          className="text-[13px] text-ink-3 underline hover:text-ink"
        >
          Clear
        </button>
      )}
    </div>
  );
}
