import { DropdownMenu } from "radix-ui";
import { type ReactNode, useState } from "react";
import { DatePicker } from "../../components/DatePicker";
import {
  AddIcon,
  CloseIcon,
  DeleteIcon,
  DueDateIcon,
  LozengeIcon,
  PriorityIcon,
  ProjectsIcon,
  TagIcon,
} from "../../components/TaskIcons";
import {
  Button,
  cx,
  Dot,
  IconButton,
  InlineInput,
  MENU,
  MENU_ITEM,
  MENU_LABEL,
  PRIORITIES,
  PRIORITY_STYLE,
  type SelectCreate,
} from "../../components/ui";
import { epicsForProject } from "../../lib/epics";
import { common } from "../../lib/selection";
import { statusesForProject } from "../../lib/statuses";
import { isTeamTask } from "../../lib/team";
import type { Task, TaskChange } from "../../lib/types";
import {
  createEpic,
  createProject,
  createTagOnTasks,
  deleteTasks,
  setTaggedMany,
  updateTasks,
} from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";
import { useViewer } from "../../store/readOnly";
import { EpicMark } from "../organize/EpicMark";

interface Choice {
  value: string;
  label: string;
  icon?: ReactNode;
  className?: string;
}

/** The radio value when the picked tasks differ: matches no choice, so none is checked. */
const MIXED = "\u0000mixed";

const BAR =
  "tm-menu tex-sheet absolute bottom-5 left-1/2 z-30 flex max-w-[calc(100%-2.5rem)] -translate-x-1/2 flex-wrap items-center gap-1 rounded-xl border border-line-strong bg-overlay px-2 py-1.5 text-sm shadow-xl";

const byRank = <T extends { rank: string }>(a: T, b: T) =>
  a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0;

/** A bar button opening a list of values; the one every picked task shares is checked. */
function PickMenu({
  label,
  icon,
  choices,
  current,
  onPick,
  create,
}: {
  label: string;
  icon: ReactNode;
  choices: Choice[];
  current: string | null;
  onPick(value: string): void;
  create?: SelectCreate;
}) {
  const [creating, setCreating] = useState(false);
  if (creating && create) {
    return (
      <InlineInput
        initial=""
        autoFocus
        placeholder={create.placeholder ?? create.label}
        className="h-7 w-40 py-0.5 text-[13px]"
        onCommit={async (raw) => {
          const trimmed = raw.trim();
          setCreating(false);
          if (!trimmed || (create.disallowSpaces && /\s/.test(trimmed))) return;
          await create.onCreate(trimmed);
        }}
        onCancel={() => setCreating(false)}
      />
    );
  }
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button size="sm" variant="ghost">
          {icon}
          {label}
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side="top"
          sideOffset={8}
          collisionPadding={12}
          className={cx(MENU, "max-h-80 min-w-48 overflow-y-auto")}
        >
          <DropdownMenu.Label className={MENU_LABEL}>{label}</DropdownMenu.Label>
          <DropdownMenu.RadioGroup value={current ?? MIXED} onValueChange={onPick}>
            {choices.map((c) => (
              <DropdownMenu.RadioItem key={c.value} value={c.value} className={MENU_ITEM}>
                {c.icon}
                <span className={cx("truncate", c.className)}>{c.label}</span>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
          {create && (
            <div className="mt-1 border-t border-line pt-1">
              <DropdownMenu.Item
                onSelect={() => setCreating(true)}
                className={cx(MENU_ITEM, "cursor-pointer text-accent")}
              >
                <AddIcon size={14} className="text-accent!" />
                <span>{create.label}</span>
              </DropdownMenu.Item>
            </div>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * Shown while tasks are picked in a list or board (Ctrl/Shift+click, Ctrl+A): sets status,
 * priority, project, epic, due date or tags on all of them, or deletes them. Each action
 * is one batch, so Ctrl+Z undoes it at once.
 */
export function BulkBar({ ids, onClear }: { ids: ReadonlySet<string>; onClear(): void }) {
  const store = useTaskStore();
  const allTasks = useStoreState((s) => s.tasks);
  const statuses = useStoreState((s) => s.statuses);
  const projects = useStoreState((s) => s.projects);
  const epics = useStoreState((s) => s.epics);
  const tags = useStoreState((s) => s.tags);
  const teamIds = useStoreState((s) => s.teamIds);
  const viewer = useViewer();
  const [creatingTag, setCreatingTag] = useState(false);
  const picked = [...ids].flatMap((id) => (allTasks[id] ? [allTasks[id] as Task] : []));
  if (picked.length === 0) return null;
  const theirs = viewer ? picked.filter((t) => isTeamTask(t, teamIds)).length : 0;
  if (theirs > 0) {
    // One batch changes all of them or none: the team's are not a viewer's to change.
    return (
      <div role="toolbar" aria-label="Selected tasks" className={BAR}>
        <span className="px-2 text-ink-2" aria-live="polite">
          {picked.length} selected · {theirs === picked.length ? "these are" : `${theirs} are`} the
          team's, which you view
        </span>
        <IconButton label="Clear selection (Esc)" onClick={onClear}>
          <CloseIcon size={14} />
        </IconButton>
      </div>
    );
  }

  const set = (changes: TaskChange[]) => void updateTasks(store, ids, changes);
  const shared = <T,>(f: (t: Task) => T) => common(picked.map(f));
  const sharedProject = shared((t) => t.project_id);
  const tagList = Object.values(tags).sort((a, b) => a.name.localeCompare(b.name));
  const sharedDue = shared((t) => t.due_date);
  const statusChoices = statusesForProject(statuses, sharedProject);
  const sharedStatus = statusChoices.find((s) => s.id === shared((t) => t.status_id));

  return (
    <div role="toolbar" aria-label="Selected tasks" className={BAR}>
      <span className="px-2 font-display tracking-wide text-ink" aria-live="polite">
        {picked.length} selected
      </span>
      <span className="mx-1 h-5 w-px bg-line" />
      <PickMenu
        label="Status"
        icon={<Dot color={sharedStatus?.color ?? null} />}
        current={sharedStatus?.id ?? null}
        choices={statusChoices.map((s) => ({
          value: s.id,
          label: s.name,
          icon: <Dot color={s.color ?? null} />,
        }))}
        onPick={(status_id) => set([{ status_id }])}
      />
      <PickMenu
        label="Priority"
        icon={<PriorityIcon size={14} />}
        current={shared((t) => t.priority)}
        choices={PRIORITIES.map((p) => ({ ...p, className: PRIORITY_STYLE[p.value] }))}
        onPick={(priority) => set([{ priority: priority as Task["priority"] }])}
      />
      <PickMenu
        label="Project"
        icon={<ProjectsIcon size={14} />}
        current={shared((t) => t.project_id ?? "")}
        create={{
          label: "New project…",
          placeholder: "Project name",
          onCreate: async (name) => {
            const id = await createProject(store, name);
            if (id) set([{ project_id: id }]);
            return id;
          },
        }}
        choices={[
          { value: "", label: "No project" },
          ...Object.values(projects)
            .sort(byRank)
            .map((p) => ({ value: p.id, label: p.name, icon: <Dot color={p.color} /> })),
        ]}
        onPick={(id) => set([{ project_id: id || null }])}
      />
      <PickMenu
        label="Epic"
        icon={<LozengeIcon size={14} />}
        current={shared((t) => t.epic_id ?? "")}
        create={{
          label: "New epic…",
          placeholder: "Epic name",
          onCreate: async (name) => {
            const id = await createEpic(store, name, sharedProject);
            if (id) set([{ epic_id: id }]);
            return id;
          },
        }}
        choices={[
          { value: "", label: "No epic" },
          ...epicsForProject(
            Object.values(epics),
            sharedProject,
            projects,
            shared((t) => t.epic_id),
          )
            .sort(byRank)
            .map((e) => ({
              value: e.id,
              label: e.name,
              icon: <EpicMark epic={e} size={12} />,
            })),
        ]}
        onPick={(id) => set([{ epic_id: id || null }])}
      />
      <DatePicker
        value={sharedDue}
        onValueChange={(due_date) => set([{ due_date }])}
        aria-label="Set due date of the selected tasks"
        className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-ink-2 hover:bg-hover hover:text-ink"
      >
        <DueDateIcon size={14} />
        Due
      </DatePicker>
      {creatingTag ? (
        <InlineInput
          initial=""
          autoFocus
          placeholder="Tag name"
          className="h-7 w-36 py-0.5 text-[13px]"
          onCommit={async (raw) => {
            setCreatingTag(false);
            await createTagOnTasks(store, ids, raw);
          }}
          onCancel={() => setCreatingTag(false)}
        />
      ) : (
        <DropdownMenu.Root modal={false}>
          <DropdownMenu.Trigger asChild>
            <Button size="sm" variant="ghost">
              <TagIcon size={14} />
              Tags
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              side="top"
              sideOffset={8}
              collisionPadding={12}
              className={cx(MENU, "max-h-80 min-w-48 overflow-y-auto")}
            >
              <DropdownMenu.Label className={MENU_LABEL}>
                Add to all, or take off all
              </DropdownMenu.Label>
              {tagList.map((tag) => {
                const count = picked.filter((t) => t.tag_ids.includes(tag.id)).length;
                const all = count === picked.length;
                return (
                  <DropdownMenu.CheckboxItem
                    key={tag.id}
                    checked={all ? true : count > 0 ? "indeterminate" : false}
                    // Keep the menu open to tag several at once.
                    onSelect={(e) => e.preventDefault()}
                    onCheckedChange={() => void setTaggedMany(store, ids, tag.id, !all)}
                    className={MENU_ITEM}
                  >
                    <span className="w-3.5 text-accent">{all ? "✓" : count > 0 ? "–" : ""}</span>
                    <span className="truncate">#{tag.name}</span>
                  </DropdownMenu.CheckboxItem>
                );
              })}
              <div className="mt-1 border-t border-line pt-1">
                <DropdownMenu.Item
                  onSelect={() => setCreatingTag(true)}
                  className={cx(MENU_ITEM, "cursor-pointer text-accent")}
                >
                  <AddIcon size={14} className="text-accent!" />
                  <span>New tag…</span>
                </DropdownMenu.Item>
              </div>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
      <span className="mx-1 h-5 w-px bg-line" />
      <Button
        size="sm"
        variant="ghost"
        className="text-danger! hover:bg-danger/10"
        onClick={() => {
          void deleteTasks(store, ids);
          onClear();
        }}
        title="Delete the selected tasks and their subtasks (Ctrl+Z brings them back)"
      >
        <DeleteIcon size={14} />
        Delete
      </Button>
      <IconButton label="Clear selection (Esc)" onClick={onClear}>
        <CloseIcon size={14} />
      </IconButton>
    </div>
  );
}
