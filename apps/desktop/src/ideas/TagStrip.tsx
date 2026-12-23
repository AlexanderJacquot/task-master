import { useMemo } from "react";
import { cx, FOCUS } from "../components/ui";
import { MultiPick } from "../features/shell/FilterBar";
import type { Tag, Task } from "../lib/types";
import { FILTER_NONE } from "../lib/views";
import { clickTag, stripTags } from "./stripTags";

/**
 * One-click tag filters over a view: All, then the tags its tasks use, then the rest in the
 * usual checklist. It edits the view's own tag filter, so saved views and the filter bar
 * agree with it (the bar leaves out its Tags pill while the strip shows).
 */
export function TagStrip({
  tasks,
  tags,
  selected,
  onChange,
  without,
}: {
  /** The view's tasks before its tag filter. */
  tasks: Task[];
  tags: Record<string, Tag>;
  selected: string[];
  onChange(next: string[]): void;
  /** A tag's own page leaves that tag out. */
  without?: string | undefined;
}) {
  const { shown, hidden } = useMemo(
    () => stripTags(tasks, tags, selected, { without }),
    [tasks, tags, selected, without],
  );
  const untagged = selected.includes(FILTER_NONE);
  if (!shown.length && !untagged) return null;
  const pill = (on: boolean) =>
    cx(
      "shrink-0 rounded-md px-2 py-0.5 text-[13px] transition-colors",
      FOCUS,
      on ? "bg-accent/12 text-accent" : "text-ink-2 hover:bg-hover hover:text-ink",
    );
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row of toggle buttons, not a form fieldset.
    <div
      role="group"
      aria-label="Filter by tag"
      className="flex flex-wrap items-center gap-0.5 px-8 pb-2"
    >
      <button
        type="button"
        aria-pressed={selected.length === 0}
        onClick={() => onChange([])}
        className={cx(pill(false), selected.length === 0 && "font-medium text-ink!")}
      >
        All
      </button>
      {shown.map((tag) => (
        <button
          key={tag.id}
          type="button"
          aria-pressed={selected.includes(tag.id)}
          title={`Only #${tag.name} (Ctrl/⌘+click adds it to the others)`}
          onClick={(e) => onChange(clickTag(selected, tag.id, e.ctrlKey || e.metaKey))}
          className={pill(selected.includes(tag.id))}
        >
          #{tag.name}
        </button>
      ))}
      {/* Only while it is on: a filter that is on can always be seen and taken off. */}
      {untagged && (
        <button
          type="button"
          aria-pressed
          onClick={(e) => onChange(clickTag(selected, FILTER_NONE, e.ctrlKey || e.metaKey))}
          className={pill(true)}
        >
          No tag
        </button>
      )}
      <span className="ml-1">
        <MultiPick
          label={hidden ? `${hidden} more` : "More"}
          ariaLabel="All tags"
          quiet
          options={[
            { value: FILTER_NONE, label: "No tag" },
            ...Object.values(tags)
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((t) => ({ value: t.id, label: `#${t.name}` })),
          ]}
          selected={selected}
          onChange={onChange}
        />
      </span>
    </div>
  );
}
