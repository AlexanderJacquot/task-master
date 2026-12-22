import { Dialog } from "radix-ui";
import { useMemo, useState } from "react";
import { Button, cx, FOCUS, InlineInput, Select } from "../../components/ui";
import { statusesForProject } from "../../lib/statuses";
import type { Board } from "../../lib/types";
import {
  createEpic,
  createProject,
  createTag,
  makeTasks,
  type TaskFields,
  taskDefaults,
} from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";

/** Turns stickies into tasks, as one step: where they go, then one click. */
export function MakeTasksDialog({
  board,
  elementIds,
  onClose,
}: {
  board: Board;
  elementIds: string[];
  onClose(): void;
}) {
  const store = useTaskStore();
  const projects = useStoreState((s) => s.projects);
  const epics = useStoreState((s) => s.epics);
  const personalStatuses = useStoreState((s) => s.statuses);
  const teamStatuses = useStoreState((s) => s.team?.statuses);
  const tags = useStoreState((s) => s.tags);
  const teamIds = useStoreState((s) => s.teamIds);
  const [fields, setFields] = useState<TaskFields>(() => taskDefaults(store, board.id));
  const [creatingTag, setCreatingTag] = useState(false);
  const teamBoard = teamIds[board.id] === true;
  // A team board's cards are team tasks (ADR 033).
  const team = teamBoard || (fields.project_id !== null && teamIds[fields.project_id] === true);
  const statuses = statusesForProject(
    (team && teamStatuses) || personalStatuses,
    fields.project_id,
  );

  const projectOptions = useMemo(() => {
    const list = Object.values(projects)
      .filter((p) => p.archived_at === null && (!teamBoard || teamIds[p.id] === true))
      .sort((a, b) => a.name.localeCompare(b.name));
    return [
      { value: "", label: teamBoard ? "No project" : "Inbox" },
      ...list.map((p) => ({ value: p.id, label: p.name })),
    ];
  }, [projects, teamIds, teamBoard]);
  const epicOptions = useMemo(() => {
    const list = Object.values(epics)
      .filter((e) => e.project_id === fields.project_id || e.project_id === null)
      .filter((e) => (teamIds[e.id] === true) === team)
      .sort((a, b) => a.name.localeCompare(b.name));
    return [{ value: "", label: "No epic" }, ...list.map((e) => ({ value: e.id, label: e.name }))];
  }, [epics, teamIds, fields.project_id, team]);
  const shownTags = Object.values(tags)
    .filter((t) => (teamIds[t.id] === true) === team)
    .sort((a, b) => a.name.localeCompare(b.name));
  const count = elementIds.length;
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 w-[26rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line-strong bg-overlay p-5 shadow-xl"
        >
          <Dialog.Title className="mb-3 font-display text-[18px]">
            Make {count === 1 ? "a task" : `${count} tasks`}
          </Dialog.Title>
          <div className="grid grid-cols-[5rem_1fr] items-center gap-y-2 text-[13.5px]">
            <span className="text-ink-3">Project</span>
            <Select
              aria-label="Project"
              value={fields.project_id ?? ""}
              options={projectOptions}
              create={{
                label: "New project…",
                placeholder: "Project name",
                onCreate: async (name) => {
                  const id = await createProject(store, name, null, teamBoard ? "team" : undefined);
                  if (id) setFields((f) => ({ ...f, project_id: id, epic_id: null }));
                  return id;
                },
              }}
              onValueChange={(id) =>
                setFields((f) => ({ ...f, project_id: id || null, epic_id: null, tag_ids: [] }))
              }
            />
            <span className="text-ink-3">Epic</span>
            <Select
              aria-label="Epic"
              value={fields.epic_id ?? ""}
              options={epicOptions}
              create={{
                label: "New epic…",
                placeholder: "Epic name",
                onCreate: async (name) => {
                  const id = await createEpic(store, name, fields.project_id);
                  if (id) setFields((f) => ({ ...f, epic_id: id }));
                  return id;
                },
              }}
              onValueChange={(id) => setFields((f) => ({ ...f, epic_id: id || null }))}
            />
            <span className="text-ink-3">Status</span>
            <Select
              aria-label="Status"
              value={
                statuses.some((s) => s.id === fields.status_id)
                  ? (fields.status_id ?? "")
                  : (statuses.find((s) => s.category === "todo")?.id ?? "")
              }
              options={statuses.map((s) => ({ value: s.id, label: s.name }))}
              onValueChange={(status_id) => setFields((f) => ({ ...f, status_id }))}
            />
          </div>
          <fieldset className="mt-3 flex max-h-28 flex-wrap items-center gap-1 overflow-y-auto">
            <legend className="mb-1 text-[13px] text-ink-3">Tags</legend>
            {shownTags.map((tag) => {
              const on = fields.tag_ids.includes(tag.id);
              return (
                <button
                  key={tag.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    setFields((f) => ({
                      ...f,
                      tag_ids: on ? f.tag_ids.filter((x) => x !== tag.id) : [...f.tag_ids, tag.id],
                    }))
                  }
                  className={cx(
                    "rounded-md px-2 py-0.5 text-[12.5px]",
                    on ? "bg-accent text-accent-ink" : "bg-hover text-ink-2 hover:text-ink",
                    FOCUS,
                  )}
                >
                  #{tag.name}
                </button>
              );
            })}
            {creatingTag ? (
              <InlineInput
                initial=""
                autoFocus
                placeholder="Tag name"
                className="h-6 w-28 py-0 text-[12.5px]"
                onCommit={async (raw) => {
                  setCreatingTag(false);
                  const id = await createTag(store, raw, team ? "team" : undefined);
                  if (id)
                    setFields((f) =>
                      f.tag_ids.includes(id) ? f : { ...f, tag_ids: [...f.tag_ids, id] },
                    );
                }}
                onCancel={() => setCreatingTag(false)}
              />
            ) : (
              <button
                type="button"
                onClick={() => setCreatingTag(true)}
                className={cx(
                  "rounded-md border border-dashed border-line-strong px-2 py-0.5 text-[12.5px] text-accent hover:bg-hover",
                  FOCUS,
                )}
              >
                + New tag
              </button>
            )}
          </fieldset>
          <p className="mt-3 text-[12.5px] text-ink-3">
            The first line becomes the title, the rest the description. Undo puts the notes back.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                void makeTasks(store, board.id, elementIds, fields);
                onClose();
              }}
            >
              Make {count === 1 ? "task" : "tasks"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
