// User actions: each builds the core command(s) plus the optimistic entities to show
// immediately. Ids and ranks are computed here and sent, so local and confirmed rows agree.

import { DEFAULT_BOX, makeElement } from "../features/boards/engine/make";
import { ranksForDrop } from "../lib/board";
import {
  type BoardElementPatch,
  copyElements,
  elementChanges,
  newElement,
  patchElement,
} from "../lib/boards";
import type { RestorePlan } from "../lib/history";
import { applyMeetingChanges, cleanParticipants } from "../lib/meetings";
import { epicBesideTyped } from "../lib/newTaskPlace";
import { applyNoteChanges, type NotePlace, tidy } from "../lib/notes";
import { rankBetween } from "../lib/rank";
import { playSound } from "../lib/sounds";
import {
  globalStatuses,
  statusesForProject,
  statusForCategory,
  statusInWorkflow,
} from "../lib/statuses";
import { isTeamTask } from "../lib/team";
import {
  dropTimer,
  getTimers,
  putTimer,
  type RunningTimer,
  runToBlocks,
  subscribeTimers,
  timerOf,
} from "../lib/timer";
import { applySegmentChanges, deduceSpeaker, splitSegment } from "../lib/transcript";
import type {
  AgentSession,
  Attachment,
  BlockOutcome,
  Board,
  BoardBackground,
  BoardChange,
  BoardComment,
  BoardCommentChange,
  BoardElement,
  BoardFolder,
  BoardFolderChange,
  BoardOwner,
  BoardTemplate,
  Capture,
  Command,
  Comment,
  Epic,
  EpicChange,
  Meeting,
  MeetingChange,
  MeetingState,
  Note,
  NoteChange,
  NoteFolder,
  NoteFolderChange,
  Priority,
  Project,
  ProjectChange,
  SegmentChange,
  ShowAs,
  Space,
  Status,
  StatusChange,
  StoredUpload,
  Tag,
  Task,
  TaskChange,
  TimeBlock,
  TimeBlockChange,
  View,
  ViewChange,
  ViewSpec,
} from "../lib/types";
import { uuidv7 } from "../lib/uuid";
import { childrenByParent, compareRank, descendantIds } from "../lib/views";
import type { TaskStore } from "./store";

export interface NewTaskInput {
  title: string;
  project_id?: string | null;
  epic_id?: string | null;
  parent_id?: string | null;
  status_id?: string;
  priority?: Priority;
  due_date?: string | null;
  today_on?: string | null;
  tag_ids?: string[];
  /** Markdown. */
  description?: string;
  /** A day that matters (ADR 056): a diamond on the roadmap, on its due date. */
  milestone?: boolean;
  /** A team member (ADR 033): only on a task created in the team space. */
  assignee_id?: string | null;
  /** Where a task outside any project or parent goes (default personal). */
  space?: Space;
}

function firstStatus(statuses: Status[], category: Status["category"]): Status | undefined {
  return statuses.find((s) => s.category === category);
}

function lastRank<T extends { rank: string }>(
  items: Iterable<T>,
  keep: (item: T) => boolean,
): string | null {
  let max: string | null = null;
  for (const item of items) if (keep(item) && (max === null || item.rank > max)) max = item.rank;
  return max;
}

/** Commands and entities to send in the same batch as a new task (capture's new tags...). */
export interface WithTask {
  before?: Command[];
  upsert?: { tags?: Tag[]; projects?: Project[]; epics?: Epic[] };
  /** Also puts the new task on the calendar (same batch, so one undo removes both). */
  schedule?: { start_at: number; end_at: number };
  /** Links the new task to an existing one in the same batch (Lineage's plus buttons). */
  link?: { prerequisiteOf: string } | { dependentOf: string };
  /** Also puts the new task on a board, as this card. */
  card?: BoardElement;
}

export async function createTask(
  store: TaskStore,
  input: NewTaskInput,
  extra: WithTask = {},
): Promise<string | null> {
  const s = store.getState();
  const title = input.title.trim();
  if (!title) return null;
  const parent = input.parent_id ? s.tasks[input.parent_id] : undefined;
  // The team has its own workflow (ADR 033).
  const team = input.space === "team";
  const statuses = (team && s.team?.statuses) || s.statuses;
  const project = input.project_id ?? parent?.project_id ?? null;
  const columns = statusesForProject(statuses, project);
  const picked = input.status_id && statusInWorkflow(statuses, project, input.status_id);
  const status =
    (picked && statuses.find((st) => st.id === picked)) ||
    firstStatus(columns, "todo") ||
    columns[0];
  if (!status) return null;
  const now = Date.now();
  const id = uuidv7(now);
  // Subtasks go to the end of their parent's checklist, others to the end of the column.
  const rank = rankBetween(
    parent
      ? lastRank(Object.values(s.tasks), (t) => t.parent_id === parent.id)
      : lastRank(Object.values(s.tasks), (t) => t.status_id === status.id),
    null,
  );
  const task: Task = {
    id,
    owner: "me",
    project_id: input.project_id ?? parent?.project_id ?? null,
    epic_id: input.epic_id ?? parent?.epic_id ?? null,
    parent_id: input.parent_id ?? null,
    status_id: status.id,
    title,
    description: input.description ?? "",
    priority: input.priority ?? "normal",
    due_date: input.due_date ?? null,
    today_on: input.today_on ?? null,
    estimate_min: null,
    rank,
    dependency_ids: extra.link && "dependentOf" in extra.link ? [extra.link.dependentOf] : [],
    tag_ids: [...new Set(input.tag_ids ?? [])].sort(),
    created_at: now,
    updated_at: now,
    completed_at: status.category === "done" ? now : null,
    deleted_at: null,
  };
  const assignee = team ? (input.assignee_id ?? null) : null;
  if (assignee) task.assignee_id = assignee;
  if (input.milestone) task.milestone = true;
  const reporter = team ? s.team?.info?.me?.id : undefined;
  if (reporter) task.reporter_id = reporter;
  const block: TimeBlock | null =
    extra.schedule && extra.schedule.end_at > extra.schedule.start_at
      ? {
          id: uuidv7(now),
          task_id: id,
          start_at: extra.schedule.start_at,
          end_at: extra.schedule.end_at,
          outcome: "planned",
          created_at: now,
          updated_at: now,
          deleted_at: null,
        }
      : null;
  const linked =
    extra.link && "prerequisiteOf" in extra.link ? s.tasks[extra.link.prerequisiteOf] : undefined;
  const linkChanges: TaskChange[] = linked
    ? [{ dependency_ids: [...(linked.dependency_ids ?? []), id] }]
    : [];
  const linkCommands: Command[] = linked
    ? [{ type: "update_task", id: linked.id, changes: linkChanges }]
    : task.dependency_ids.length
      ? [{ type: "update_task", id, changes: [{ dependency_ids: task.dependency_ids }] }]
      : [];
  playSound("scribble");
  const changes = await store.getState().mutate(
    [
      ...(extra.before ?? []),
      {
        type: "create_task",
        task: {
          id,
          title,
          project_id: task.project_id,
          epic_id: task.epic_id,
          parent_id: task.parent_id,
          status_id: status.id,
          priority: task.priority,
          due_date: task.due_date,
          today_on: task.today_on,
          rank,
          tag_ids: task.tag_ids,
          ...(task.description && { description: task.description }),
          ...(assignee && { assignee_id: assignee }),
          ...(input.milestone && { milestone: true }),
        },
      },
      ...(block
        ? [
            {
              type: "create_time_block" as const,
              block: {
                id: block.id,
                task_id: id,
                start_at: block.start_at,
                end_at: block.end_at,
                outcome: "planned" as const,
              },
            },
          ]
        : []),
      ...linkCommands,
      ...(extra.card
        ? [addCardsCommand(extra.card.board_id, [{ ...extra.card, ref_id: id }])]
        : []),
    ],
    {
      upsert: {
        ...extra.upsert,
        ...(extra.card &&
          s.board?.id === extra.card.board_id && {
            board_elements: [{ ...extra.card, ref_id: id }],
          }),
        tasks: [task, ...(linked ? [applyTaskChanges(linked, linkChanges, s.statuses, now)] : [])],
        ...(block && { time_blocks: [block] }),
      },
    },
    input.space,
  );
  return changes ? id : null;
}

/** Applies changes to a copy of the task the way the core will (for optimistic display). */
export function applyTaskChanges(
  task: Task,
  changes: TaskChange[],
  statuses: Status[],
  now: number,
): Task {
  const next: Task = { ...task, updated_at: now };
  const categoryOf = (id: string) => statuses.find((s) => s.id === id)?.category;
  let moved = false;
  for (const change of changes) {
    if ("dependency_ids" in change && change.dependency_ids !== undefined)
      next.dependency_ids = [...new Set(change.dependency_ids)].sort();
    else if ("owner" in change && change.owner !== undefined) next.owner = change.owner;
    else if ("title" in change && change.title !== undefined) next.title = change.title.trim();
    else if ("description" in change && change.description !== undefined)
      next.description = change.description;
    else if ("priority" in change && change.priority !== undefined) next.priority = change.priority;
    else if ("due_date" in change) next.due_date = change.due_date ?? null;
    else if ("today_on" in change) next.today_on = change.today_on ?? null;
    else if ("plan_skip_calendar" in change && change.plan_skip_calendar !== undefined)
      next.plan_skip_calendar = change.plan_skip_calendar;
    else if ("due_skip_calendar" in change && change.due_skip_calendar !== undefined)
      next.due_skip_calendar = change.due_skip_calendar;
    else if ("milestone" in change && change.milestone !== undefined)
      next.milestone = change.milestone;
    else if ("jira_key" in change) next.jira_key = change.jira_key ?? undefined;
    else if ("assignee_id" in change) next.assignee_id = change.assignee_id ?? undefined;
    else if ("estimate_min" in change) next.estimate_min = change.estimate_min ?? null;
    else if ("project_id" in change) {
      next.project_id = change.project_id ?? null;
      moved = true;
    } else if ("epic_id" in change) next.epic_id = change.epic_id ?? null;
    else if ("rank" in change && change.rank !== undefined) next.rank = change.rank;
    else if ("status_id" in change && change.status_id !== undefined) {
      next.status_id = change.status_id;
      moved = true;
    }
  }
  if (moved) {
    // The core does the same: the project it ends up in may have columns of its own.
    next.status_id = statusInWorkflow(statuses, next.project_id, next.status_id);
    const wasDone = categoryOf(task.status_id) === "done";
    const isDone = categoryOf(next.status_id) === "done";
    if (isDone && !wasDone) next.completed_at = now;
    if (!isDone && wasDone) next.completed_at = null;
  }
  return next;
}

export function updateTask(store: TaskStore, id: string, changes: TaskChange[]) {
  const s = store.getState();
  const task = s.tasks[id];
  if (!task || !changes.length) return Promise.resolve(null);
  const updated = applyTaskChanges(task, changes, s.statuses, Date.now());
  return s.mutate([{ type: "update_task", id, changes }], { upsert: { tasks: [updated] } });
}

/** Puts a task back to an earlier version (lib/history.ts) as one undoable batch. */
export function restoreTask(store: TaskStore, id: string, plan: RestorePlan) {
  const s = store.getState();
  const task = s.tasks[id];
  if (!task) return Promise.resolve(null);
  const commands: Command[] = [];
  if (plan.changes.length) commands.push({ type: "update_task", id, changes: plan.changes });
  for (const tag_id of plan.addTags) commands.push({ type: "tag_task", task_id: id, tag_id });
  for (const tag_id of plan.removeTags) commands.push({ type: "untag_task", task_id: id, tag_id });
  if (!commands.length) return Promise.resolve(null);
  const updated = applyTaskChanges(task, plan.changes, s.statuses, Date.now());
  const tag_ids = [
    ...updated.tag_ids.filter((t) => !plan.removeTags.includes(t)),
    ...plan.addTags.filter((t) => !updated.tag_ids.includes(t)),
  ].sort();
  return s.mutate(commands, { upsert: { tasks: [{ ...updated, tag_ids }] } });
}

/**
 * Puts each target in the source's project and epic and adds the source's tags (tags the
 * target already has stay), as one undoable batch. Lineage uses it to make a task's
 * dependents follow it. Resolves to null when nothing needed to change.
 */
export function copyBelonging(store: TaskStore, sourceId: string, targetIds: string[]) {
  const s = store.getState();
  const source = s.tasks[sourceId];
  if (!source) return Promise.resolve(null);
  const now = Date.now();
  const commands: Command[] = [];
  const updated: Task[] = [];
  for (const id of new Set(targetIds)) {
    const target = s.tasks[id];
    if (!target || id === sourceId) continue;
    const changes: TaskChange[] = [];
    if ((target.project_id ?? null) !== (source.project_id ?? null))
      changes.push({ project_id: source.project_id ?? null });
    if ((target.epic_id ?? null) !== (source.epic_id ?? null))
      changes.push({ epic_id: source.epic_id ?? null });
    const addTags = source.tag_ids.filter((tag) => !target.tag_ids.includes(tag));
    if (!changes.length && !addTags.length) continue;
    if (changes.length) commands.push({ type: "update_task", id, changes });
    for (const tag_id of addTags) commands.push({ type: "tag_task", task_id: id, tag_id });
    const next = applyTaskChanges(target, changes, s.statuses, now);
    updated.push({ ...next, tag_ids: [...target.tag_ids, ...addTags].sort(), updated_at: now });
  }
  if (!commands.length) return Promise.resolve(null);
  return s.mutate(commands, { upsert: { tasks: updated } });
}

/** Checkbox: open → first `done` status; done → first `todo` status in the task's workflow. */
export function toggleDone(store: TaskStore, id: string) {
  const s = store.getState();
  const task = s.tasks[id];
  if (!task) return Promise.resolve(null);
  const workflow = statusesForProject(s.statuses, task.project_id);
  const current = s.statuses.find((st) => st.id === task.status_id)?.category;
  const target =
    current === "done"
      ? (firstStatus(workflow, "todo") ?? firstStatus(s.statuses, "todo"))
      : (firstStatus(workflow, "done") ?? firstStatus(s.statuses, "done"));
  if (!target) return Promise.resolve(null);
  return updateTask(store, id, [{ status_id: target.id }]);
}

/** Soft-deletes the task and its subtasks (undo restores them). */
export function deleteTask(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.tasks[id]) return Promise.resolve(null);
  const ids = [id, ...descendantIds(id, childrenByParent(Object.values(s.tasks)))];
  playSound("burn");
  return s.mutate([{ type: "delete_task", id }], { remove: { tasks: ids } });
}

/** Makes `id` a subtask of `parentId`, or a top-level task when null. */
export function setParent(store: TaskStore, id: string, parentId: string | null) {
  return setParents(store, [id], parentId);
}

/**
 * Makes several tasks subtasks of `parentId` (or top-level when null) as one undoable
 * batch. A task whose ancestor is also given keeps its place under that ancestor.
 */
export function setParents(store: TaskStore, ids: Iterable<string>, parentId: string | null) {
  const s = store.getState();
  const picked = new Set([...ids].filter((id) => s.tasks[id]));
  const roots = [...picked].filter((id) => !hasPickedAncestor(s.tasks, id, picked));
  if (!roots.length) return Promise.resolve(null);
  const now = Date.now();
  const children = childrenByParent(Object.values(s.tasks));
  const commands: Command[] = [];
  const updated: Task[] = [];
  for (const id of roots) {
    commands.push({ type: "set_parent", id, parent_id: parentId });
    updated.push(...reparented(s.tasks, children, id, parentId, s.statuses, now));
  }
  return s.mutate(commands, { upsert: { tasks: updated } });
}

function hasPickedAncestor(tasks: Record<string, Task>, id: string, picked: ReadonlySet<string>) {
  const seen = new Set([id]); // a parent cycle in corrupt data ends the walk
  for (let p = tasks[id]?.parent_id; p && !seen.has(p); p = tasks[p]?.parent_id) {
    if (picked.has(p)) return true;
    seen.add(p);
  }
  return false;
}

/** The optimistic rows after `set_parent`: the task, and subtasks that follow its project. */
function reparented(
  tasks: Record<string, Task>,
  children: ReturnType<typeof childrenByParent>,
  id: string,
  parentId: string | null,
  statuses: Status[],
  now: number,
): Task[] {
  const task = tasks[id] as Task;
  const parent = parentId ? tasks[parentId] : undefined;
  const belonging = parent ? [{ project_id: parent.project_id }, { epic_id: parent.epic_id }] : [];
  const updated: Task[] = [
    { ...applyTaskChanges(task, belonging, statuses, now), parent_id: parentId },
  ];
  // As the core does: subtasks that shared the task's project or epic follow it.
  if (parent) {
    for (const subId of descendantIds(id, children)) {
      const sub = tasks[subId];
      if (!sub) continue;
      const project = sub.project_id === task.project_id ? parent.project_id : sub.project_id;
      const epic = sub.epic_id === task.epic_id ? parent.epic_id : sub.epic_id;
      if (project !== sub.project_id || epic !== sub.epic_id) {
        updated.push(
          applyTaskChanges(sub, [{ project_id: project }, { epic_id: epic }], statuses, now),
        );
      }
    }
  }
  return updated;
}

/** Moves a subtask one step up or down its parent's checklist. */
export function moveSubtask(store: TaskStore, id: string, direction: -1 | 1) {
  const s = store.getState();
  const task = s.tasks[id];
  if (!task?.parent_id) return Promise.resolve(null);
  const siblings = Object.values(s.tasks)
    .filter((t) => t.parent_id === task.parent_id)
    .sort(compareRank);
  const index = siblings.findIndex((t) => t.id === id);
  const target = index + direction;
  if (target < 0 || target >= siblings.length) return Promise.resolve(null);
  // New neighbours once moved: [target-1, target] going up, [target, target+1] going down.
  const before = direction < 0 ? siblings[target - 1] : siblings[target];
  const after = direction < 0 ? siblings[target] : siblings[target + 1];
  const rank = rankBetween(before?.rank ?? null, after?.rank ?? null);
  return updateTask(store, id, [{ rank }]);
}

export function setTagged(store: TaskStore, taskId: string, tagId: string, tagged: boolean) {
  const s = store.getState();
  const task = s.tasks[taskId];
  if (!task || task.tag_ids.includes(tagId) === tagged) return Promise.resolve(null);
  const tag_ids = tagged
    ? [...task.tag_ids, tagId].sort()
    : task.tag_ids.filter((t) => t !== tagId);
  return s.mutate([{ type: tagged ? "tag_task" : "untag_task", task_id: taskId, tag_id: tagId }], {
    upsert: { tasks: [{ ...task, tag_ids, updated_at: Date.now() }] },
  });
}

// ---------------------------------------------------------------------------------------
// Bulk edits (multi-select in list and board views): one batch each, so one undo.

/** True when `change` leaves the task as it is (bulk edits skip those tasks). */
function changeIsNoop(task: Task, change: TaskChange): boolean {
  if ("status_id" in change) return change.status_id === task.status_id;
  if ("due_date" in change) return (change.due_date ?? null) === task.due_date;
  if ("today_on" in change) return (change.today_on ?? null) === task.today_on;
  return isNoop(task, change);
}

/**
 * Applies the same changes to several tasks as one undoable batch. Tasks the changes
 * would leave as they are get no command. Resolves to null when nothing changes.
 */
export function updateTasks(store: TaskStore, ids: Iterable<string>, changes: TaskChange[]) {
  const s = store.getState();
  const now = Date.now();
  const commands: Command[] = [];
  const updated: Task[] = [];
  for (const id of new Set(ids)) {
    const task = s.tasks[id];
    if (!task) continue;
    const effective = changes.filter((c) => !changeIsNoop(task, c));
    if (!effective.length) continue;
    commands.push({ type: "update_task", id, changes: effective });
    updated.push(applyTaskChanges(task, effective, s.statuses, now));
  }
  if (!commands.length) return Promise.resolve(null);
  return s.mutate(commands, { upsert: { tasks: updated } });
}

/** Adds a tag to (or takes it off) several tasks as one undoable batch. */
export function setTaggedMany(
  store: TaskStore,
  ids: Iterable<string>,
  tagId: string,
  tagged: boolean,
) {
  const s = store.getState();
  const now = Date.now();
  const commands: Command[] = [];
  const updated: Task[] = [];
  for (const id of new Set(ids)) {
    const task = s.tasks[id];
    if (!task || task.tag_ids.includes(tagId) === tagged) continue;
    const tag_ids = tagged
      ? [...task.tag_ids, tagId].sort()
      : task.tag_ids.filter((t) => t !== tagId);
    commands.push({ type: tagged ? "tag_task" : "untag_task", task_id: id, tag_id: tagId });
    updated.push({ ...task, tag_ids, updated_at: now });
  }
  if (!commands.length) return Promise.resolve(null);
  return s.mutate(commands, { upsert: { tasks: updated } });
}

/**
 * Soft-deletes several tasks and their subtasks as one undoable batch. A task whose
 * parent (or any ancestor) is also picked goes with it: the core refuses to delete a
 * task twice in one batch.
 */
export function deleteTasks(store: TaskStore, ids: Iterable<string>) {
  const s = store.getState();
  const picked = new Set([...ids].filter((id) => s.tasks[id]));
  const roots = [...picked].filter((id) => !hasPickedAncestor(s.tasks, id, picked));
  if (!roots.length) return Promise.resolve(null);
  const children = childrenByParent(Object.values(s.tasks));
  const removed = roots.flatMap((id) => [id, ...descendantIds(id, children)]);
  const commands: Command[] = roots.map((id) => ({ type: "delete_task", id }));
  return s.mutate(commands, { remove: { tasks: removed } });
}

/** Renames a tag; the core refuses a name with spaces or one another tag has. */
export function renameTag(store: TaskStore, id: string, rawName: string) {
  const name = rawName.trim().replace(/^#+/, "");
  const s = store.getState();
  const tag = s.tags[id];
  if (!tag || !name || name === tag.name) return Promise.resolve(null);
  return s.mutate([{ type: "update_tag", id, changes: [{ name }] }], {
    upsert: { tags: [{ ...tag, name, updated_at: Date.now() }] },
  });
}

/** Deletes a tag; the core takes it off every task in the same undoable batch. */
export function deleteTag(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.tags[id]) return Promise.resolve(null);
  const now = Date.now();
  const untagged = Object.values(s.tasks)
    .filter((t) => t.tag_ids.includes(id))
    .map((t) => ({ ...t, tag_ids: t.tag_ids.filter((x) => x !== id), updated_at: now }));
  return s.mutate([{ type: "delete_tag", id }], {
    remove: { tags: [id] },
    upsert: { tasks: untagged },
  });
}

/** Creates a tag (without attaching it to a task); returns its id or null. */
export async function createTag(
  store: TaskStore,
  rawName: string,
  space?: Space,
): Promise<string | null> {
  const name = rawName.trim().replace(/^#/, "");
  const s = store.getState();
  if (!name || /\s/.test(name)) return null;
  const existing = Object.values(s.tags).find((t) => t.name.toLowerCase() === name.toLowerCase());
  if (existing) return existing.id;
  const now = Date.now();
  const tag: Tag = {
    id: uuidv7(now),
    name,
    color: null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  const changes = await s.mutate(
    [{ type: "create_tag", tag: { id: tag.id, name } }],
    { upsert: { tags: [tag] } },
    space,
  );
  return changes ? tag.id : null;
}

/** Creates a tag and adds it to every task in `taskIds` in one undoable batch. */
export async function createTagOnTasks(
  store: TaskStore,
  taskIds: Iterable<string>,
  rawName: string,
) {
  const name = rawName.trim().replace(/^#/, "");
  const s = store.getState();
  if (!name || /\s/.test(name)) return null;
  const targets = [...taskIds].flatMap((id) => (s.tasks[id] ? [s.tasks[id] as Task] : []));
  if (!targets.length) return null;
  const now = Date.now();
  const tag: Tag = {
    id: uuidv7(now),
    name,
    color: null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  return s.mutate(
    [
      { type: "create_tag", tag: { id: tag.id, name } },
      ...targets.map((t) => ({ type: "tag_task" as const, task_id: t.id, tag_id: tag.id })),
    ],
    {
      upsert: {
        tags: [tag],
        tasks: targets.map((t) => ({
          ...t,
          tag_ids: [...t.tag_ids, tag.id].sort(),
          updated_at: now,
        })),
      },
    },
  );
}

/** Creates a tag and adds it to a task in one undoable batch. */
export async function createTagOnTask(store: TaskStore, taskId: string, rawName: string) {
  const name = rawName.trim().replace(/^#/, "");
  const s = store.getState();
  const task = s.tasks[taskId];
  if (!name || !task) return null;
  const now = Date.now();
  const tag: Tag = {
    id: uuidv7(now),
    name,
    color: null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  return s.mutate(
    [
      { type: "create_tag", tag: { id: tag.id, name } },
      { type: "tag_task", task_id: taskId, tag_id: tag.id },
    ],
    {
      upsert: {
        tags: [tag],
        tasks: [{ ...task, tag_ids: [...task.tag_ids, tag.id].sort(), updated_at: now }],
      },
    },
  );
}

export async function createProject(
  store: TaskStore,
  rawName: string,
  parentId: string | null = null,
  space?: Space,
): Promise<string | null> {
  const name = rawName.trim();
  const s = store.getState();
  if (!name) return null;
  const now = Date.now();
  const rank = rankBetween(
    lastRank(Object.values(s.projects), (p) => p.parent_id === parentId),
    null,
  );
  const project: Project = {
    id: uuidv7(now),
    parent_id: parentId,
    name,
    color: null,
    icon: null,
    rank,
    archived_at: null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  const changes = await s.mutate(
    [{ type: "create_project", project: { id: project.id, name, parent_id: parentId, rank } }],
    { upsert: { projects: [project] } },
    space,
  );
  return changes ? project.id : null;
}

/** A new active epic, last in order; `projectId` is its home project (none: a loose epic). */
export async function createEpic(
  store: TaskStore,
  rawName: string,
  projectId: string | null = null,
): Promise<string | null> {
  const name = rawName.trim();
  const s = store.getState();
  if (!name) return null;
  const now = Date.now();
  const rank = rankBetween(
    lastRank(Object.values(s.epics), () => true),
    null,
  );
  const id = uuidv7(now);
  const epic = projectId ? { id, name, rank, project_id: projectId } : { id, name, rank };
  const changes = await s.mutate([{ type: "create_epic", epic }], {
    upsert: {
      epics: [
        {
          id,
          project_id: projectId,
          name,
          description: null,
          target_date: null,
          state: "active",
          color: null,
          icon: null,
          rank,
          created_at: now,
          updated_at: now,
          deleted_at: null,
        },
      ],
    },
  });
  return changes ? id : null;
}

export interface CardDrop {
  id: string;
  statusId: string;
  /** The target cell's card ids, top to bottom, the moved card included. */
  order: string[];
  /** What the target swimlane sets (project, epic, priority or assignee); empty without lanes. */
  laneChanges?: TaskChange[];
  /** The board is sorted by something else than rank: only the column and lane change. */
  keepRanks?: boolean;
}

/** True when `change` would leave the task as it is. */
function isNoop(task: Task, change: TaskChange): boolean {
  if ("project_id" in change) return (change.project_id ?? null) === task.project_id;
  if ("epic_id" in change) return (change.epic_id ?? null) === task.epic_id;
  if ("priority" in change) return change.priority === task.priority;
  if ("assignee_id" in change) return (change.assignee_id ?? null) === (task.assignee_id ?? null);
  return false;
}

/**
 * A board drop: new column, position and (with swimlanes) lane, as one undoable batch.
 * The rank comes from the new neighbours; the core rebalances the column if it grows long.
 */
export function moveCard(store: TaskStore, drop: CardDrop) {
  const { id, ...rest } = drop;
  return moveCards(store, { ...rest, ids: [id] });
}

export interface CardsDrop extends Omit<CardDrop, "id"> {
  /** The cards dragged together, top to bottom; they sit next to each other in `order`. */
  ids: string[];
}

/**
 * Several selected cards dragged together onto one cell: each takes the column (and lane),
 * and they keep their order at the drop point. One undoable batch.
 */
export function moveCards(store: TaskStore, drop: CardsDrop) {
  const s = store.getState();
  const moved = drop.ids.filter((id) => s.tasks[id]);
  if (!moved.length) return Promise.resolve(null);
  const ranks: Record<string, string> = {};
  for (const id of drop.order) {
    const rank = s.tasks[id]?.rank;
    if (rank !== undefined) ranks[id] = rank;
  }
  const order = drop.order.filter((id) => id in ranks);
  const newRanks = drop.keepRanks
    ? Object.fromEntries(moved.map((id) => [id, ranks[id] ?? (s.tasks[id] as Task).rank]))
    : ranksForDrop(order, moved, ranks);

  const now = Date.now();
  const commands: Command[] = [];
  const upserts: Task[] = [];
  for (const id of moved) {
    const task = s.tasks[id] as Task;
    const rank = newRanks[id] as string;
    // Only a team task has an assignee: a personal card keeps to its column in a person's lane.
    const team = isTeamTask(task, s.teamIds);
    const laneChanges = (drop.laneChanges ?? []).filter(
      (c) => !isNoop(task, c) && (team || !("assignee_id" in c)),
    );
    const changes: TaskChange[] = [{ status_id: drop.statusId }, { rank }, ...laneChanges];
    commands.push(
      laneChanges.length
        ? { type: "update_task", id, changes }
        : { type: "move_task", id, status_id: drop.statusId, rank },
    );
    upserts.push(applyTaskChanges(task, changes, s.statuses, now));
  }
  const movedSet = new Set(moved);
  for (const [id, key] of Object.entries(newRanks)) {
    const other = s.tasks[id];
    if (movedSet.has(id) || !other) continue;
    commands.push({ type: "update_task", id, changes: [{ rank: key }] });
    upserts.push(applyTaskChanges(other, [{ rank: key }], s.statuses, now));
  }
  return s.mutate(commands, { upsert: { tasks: upserts } });
}

// ---------------------------------------------------------------------------------------
// Saved views

export async function createView(
  store: TaskStore,
  rawName: string,
  spec: ViewSpec,
): Promise<string | null> {
  const name = rawName.trim();
  const s = store.getState();
  if (!name) return null;
  const now = Date.now();
  const rank = rankBetween(
    lastRank(Object.values(s.views), () => true),
    null,
  );
  const view: View = {
    id: uuidv7(now),
    name,
    spec,
    rank,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  const changes = await s.mutate(
    [{ type: "create_view", view: { id: view.id, name, spec, rank } }],
    { upsert: { views: [view] } },
  );
  return changes ? view.id : null;
}

export function updateView(store: TaskStore, id: string, changes: ViewChange[]) {
  const s = store.getState();
  const view = s.views[id];
  if (!view || !changes.length) return Promise.resolve(null);
  const next: View = { ...view, updated_at: Date.now() };
  for (const change of changes) {
    if ("name" in change && change.name !== undefined) next.name = change.name.trim();
    else if ("spec" in change && change.spec !== undefined) next.spec = change.spec as ViewSpec;
    else if ("rank" in change && change.rank !== undefined) next.rank = change.rank;
  }
  return s.mutate([{ type: "update_view", id, changes }], { upsert: { views: [next] } });
}

export function deleteView(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.views[id]) return Promise.resolve(null);
  return s.mutate([{ type: "delete_view", id }], { remove: { views: [id] } });
}

// ---------------------------------------------------------------------------------------
// Projects and epics

export function updateProject(store: TaskStore, id: string, changes: ProjectChange[]) {
  const s = store.getState();
  const project = s.projects[id];
  if (!project || !changes.length) return Promise.resolve(null);
  const now = Date.now();
  const next: Project = { ...project, updated_at: now };
  for (const c of changes) {
    if ("name" in c && c.name !== undefined) next.name = c.name.trim();
    else if ("color" in c) next.color = c.color ?? null;
    else if ("icon" in c) next.icon = c.icon ?? null;
    else if ("parent_id" in c) next.parent_id = c.parent_id ?? null;
    else if ("rank" in c && c.rank !== undefined) next.rank = c.rank;
    else if ("archived" in c && c.archived !== undefined)
      next.archived_at = c.archived ? (project.archived_at ?? now) : null;
  }
  return s.mutate([{ type: "update_project", id, changes }], { upsert: { projects: [next] } });
}

/** Refused by the core while the project holds tasks, epics or projects (shown as a toast). */
export function deleteProject(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.projects[id]) return Promise.resolve(null);
  return s.mutate([{ type: "delete_project", id }], { remove: { projects: [id] } });
}

/**
 * Moves a project among its siblings (same area, or the top level), or into another area
 * (`parentId`), landing between `before` and `after` (ids of its new neighbours).
 */
export function moveProject(
  store: TaskStore,
  id: string,
  parentId: string | null,
  before: string | null,
  after: string | null,
) {
  const s = store.getState();
  const project = s.projects[id];
  if (!project) return Promise.resolve(null);
  const rankOf = (pid: string | null) => (pid ? (s.projects[pid]?.rank ?? null) : null);
  let low = rankOf(before);
  let high = rankOf(after);
  if (low !== null && high !== null && low >= high) high = null;
  if (low === null && high === null && parentId !== project.parent_id) {
    // Into another area with no neighbours given: append.
    low = lastRank(Object.values(s.projects), (p) => p.parent_id === parentId && p.id !== id);
  }
  const rank = rankBetween(low, high);
  const changes: ProjectChange[] = [{ rank }];
  if (parentId !== project.parent_id) changes.unshift({ parent_id: parentId });
  return updateProject(store, id, changes);
}

export function updateEpic(store: TaskStore, id: string, changes: EpicChange[]) {
  const s = store.getState();
  const epic = s.epics[id];
  if (!epic || !changes.length) return Promise.resolve(null);
  const next: Epic = { ...epic, updated_at: Date.now() };
  for (const c of changes) {
    if ("name" in c && c.name !== undefined) next.name = c.name.trim();
    else if ("color" in c) next.color = c.color ?? null;
    else if ("icon" in c) next.icon = c.icon ?? null;
    else if ("description" in c) next.description = c.description ?? null;
    else if ("target_date" in c) next.target_date = c.target_date ?? null;
    else if ("state" in c && c.state !== undefined) next.state = c.state;
    else if ("project_id" in c) next.project_id = c.project_id ?? null;
    else if ("rank" in c && c.rank !== undefined) next.rank = c.rank;
  }
  return s.mutate([{ type: "update_epic", id, changes }], { upsert: { epics: [next] } });
}

/** Deletes the epic; its tasks stay, without an epic (undo restores both). */
export function deleteEpic(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.epics[id]) return Promise.resolve(null);
  const now = Date.now();
  const detached = Object.values(s.tasks)
    .filter((t) => t.epic_id === id)
    .map((t) => ({ ...t, epic_id: null, updated_at: now }));
  return s.mutate([{ type: "delete_epic", id }], {
    remove: { epics: [id] },
    upsert: { tasks: detached },
  });
}

// ---------------------------------------------------------------------------------------
// Quick capture

/** What a capture still needs the user to confirm: names that match nothing yet. */
export function missingContainers(capture: Capture): string[] {
  const out: string[] = [];
  if (capture.project && !capture.project.id) out.push(`project "${capture.project.name}"`);
  if (capture.epic && !capture.epic.id) out.push(`epic "${capture.epic.name}"`);
  return out;
}

/**
 * Creates the task a capture line describes, as one undoable batch: unknown tags are
 * created; an unknown project or epic is created too (the caller asks first, see
 * `missingContainers`). Markers in the line win over the view's defaults.
 */
export async function captureTask(
  store: TaskStore,
  capture: Capture,
  defaults: Omit<NewTaskInput, "title"> = {},
  schedule?: WithTask["schedule"],
): Promise<string | null> {
  const s = store.getState();
  const title = capture.title.trim();
  if (!title) return null;
  const now = Date.now();
  const commands: Command[] = [];
  const upsert: { tags: Tag[]; projects: Project[]; epics: Epic[] } = {
    tags: [],
    projects: [],
    epics: [],
  };

  const tagIds = capture.tags.map((t) => {
    if (t.id) return t.id;
    const tag: Tag = {
      id: uuidv7(now),
      name: t.name,
      color: null,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    commands.push({ type: "create_tag", tag: { id: tag.id, name: tag.name } });
    upsert.tags.push(tag);
    return tag.id;
  });

  let projectId = defaults.project_id ?? null;
  if (capture.project) {
    projectId = capture.project.id;
    if (!projectId) {
      const rank = rankBetween(
        lastRank(Object.values(s.projects), (p) => p.parent_id === null),
        null,
      );
      const project: Project = {
        id: uuidv7(now),
        parent_id: null,
        name: capture.project.name,
        color: null,
        icon: null,
        rank,
        archived_at: null,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };
      commands.push({
        type: "create_project",
        project: { id: project.id, name: project.name, parent_id: null, rank },
      });
      upsert.projects.push(project);
      projectId = project.id;
    }
  }

  let epicId = epicBesideTyped(defaults, capture.project, s);
  if (capture.epic) {
    epicId = capture.epic.id;
    if (!epicId) {
      const rank = rankBetween(
        lastRank(Object.values(s.epics), () => true),
        null,
      );
      // The task's project is the new epic's home.
      const epic: Epic = {
        id: uuidv7(now),
        project_id: projectId,
        name: capture.epic.name,
        description: null,
        target_date: null,
        state: "active",
        color: null,
        icon: null,
        rank,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };
      commands.push({
        type: "create_epic",
        epic: {
          id: epic.id,
          name: epic.name,
          rank,
          ...(projectId && { project_id: projectId }),
        },
      });
      upsert.epics.push(epic);
      epicId = epic.id;
    }
  }

  const input: NewTaskInput = {
    ...defaults,
    title,
    project_id: projectId,
    epic_id: epicId,
    // A new epic of a team project is made in the team's space, and the task with it.
    ...(projectId && s.teamIds[projectId] && { space: "team" as const }),
    priority: capture.priority ?? defaults.priority,
    due_date: capture.due_date ?? defaults.due_date ?? null,
    tag_ids: [...new Set([...(defaults.tag_ids ?? []), ...tagIds])],
  };
  return createTask(store, input, { before: commands, upsert, schedule });
}

// ---------------------------------------------------------------------------------------
// Statuses (settings)

export function createStatus(
  store: TaskStore,
  rawName: string,
  category: Status["category"],
  projectId: string | null = null,
) {
  const name = rawName.trim();
  const s = store.getState();
  if (!name) return Promise.resolve(null);
  const now = Date.now();
  const peerStatuses = s.statuses.filter((st) => (st.project_id ?? null) === projectId);
  const rank = rankBetween(
    lastRank(peerStatuses, () => true),
    null,
  );
  const status: Status = {
    id: uuidv7(now),
    ...(projectId ? { project_id: projectId } : {}),
    name,
    category,
    color: null,
    rank,
    wip_limit: null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  return s.mutate(
    [
      {
        type: "create_status",
        status: { id: status.id, project_id: projectId, name, category, rank },
      },
    ],
    { upsert: { statuses: [status] } },
  );
}

/**
 * Copies the global default workflow into `projectId` and moves every live task in that
 * project to the matching new column, in one undoable batch.
 */
export function customizeProjectWorkflow(store: TaskStore, projectId: string) {
  const s = store.getState();
  if (!s.projects[projectId]) return Promise.resolve(null);
  if (s.statuses.some((st) => st.project_id === projectId && st.deleted_at === null)) {
    return Promise.resolve(null);
  }
  const source = globalStatuses(s.statuses);
  if (!source.length) return Promise.resolve(null);
  const now = Date.now();
  const commands: Command[] = [];
  const created: Status[] = [];
  const oldToNew = new Map<string, string>();
  let prevRank: string | null = null;
  for (const st of source) {
    const id = uuidv7(now);
    const rank = rankBetween(prevRank, null);
    prevRank = rank;
    oldToNew.set(st.id, id);
    const copy: Status = {
      id,
      project_id: projectId,
      name: st.name,
      category: st.category,
      color: st.color,
      rank,
      wip_limit: st.wip_limit,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    created.push(copy);
    commands.push({
      type: "create_status",
      status: {
        id,
        project_id: projectId,
        name: st.name,
        category: st.category,
        color: st.color,
        rank,
        wip_limit: st.wip_limit,
      },
    });
  }
  const updatedTasks: Task[] = [];
  for (const task of Object.values(s.tasks)) {
    if (task.project_id !== projectId || task.deleted_at !== null) continue;
    const mapped =
      oldToNew.get(task.status_id) ??
      statusForCategory(
        created,
        s.statuses.find((st) => st.id === task.status_id)?.category ?? "todo",
      )?.id;
    if (mapped && mapped !== task.status_id) {
      commands.push({ type: "update_task", id: task.id, changes: [{ status_id: mapped }] });
      updatedTasks.push({ ...task, status_id: mapped, updated_at: now });
    }
  }
  return s.mutate(commands, { upsert: { statuses: created, tasks: updatedTasks } });
}

/** Moves a project's tasks back to global statuses and deletes its custom columns. */
export function resetProjectWorkflow(store: TaskStore, projectId: string) {
  const s = store.getState();
  const custom = s.statuses.filter((st) => st.project_id === projectId && st.deleted_at === null);
  if (!custom.length) return Promise.resolve(null);
  const globals = globalStatuses(s.statuses);
  const now = Date.now();
  const updatedTasks: Task[] = [];
  for (const task of Object.values(s.tasks)) {
    if (task.deleted_at !== null) continue;
    const st = custom.find((c) => c.id === task.status_id);
    if (!st) continue;
    const mapped = statusInWorkflow(s.statuses, null, st.id);
    const target = globals.find((g) => g.id === mapped) ?? statusForCategory(globals, st.category);
    if (target) {
      const wasDone = st.category === "done";
      const isDone = target.category === "done";
      updatedTasks.push({
        ...task,
        status_id: target.id,
        completed_at: isDone ? (wasDone ? task.completed_at : now) : null,
        updated_at: now,
      });
    }
  }
  return s.mutate([{ type: "reset_project_workflow", project_id: projectId }], {
    remove: { statuses: custom.map((c) => c.id) },
    upsert: { tasks: updatedTasks },
  });
}

export function updateStatus(store: TaskStore, id: string, changes: StatusChange[]) {
  const s = store.getState();
  const status = s.statuses.find((st) => st.id === id);
  if (!status || !changes.length) return Promise.resolve(null);
  const next: Status = { ...status, updated_at: Date.now() };
  for (const c of changes) {
    if ("name" in c && c.name !== undefined) next.name = c.name.trim();
    else if ("category" in c && c.category !== undefined) next.category = c.category;
    else if ("color" in c) next.color = c.color ?? null;
    else if ("rank" in c && c.rank !== undefined) next.rank = c.rank;
    else if ("wip_limit" in c) next.wip_limit = c.wip_limit ?? null;
  }
  return s.mutate([{ type: "update_status", id, changes }], { upsert: { statuses: [next] } });
}

/** Moves a column one step left (-1) or right (1) within its workflow. */
export function moveStatus(store: TaskStore, id: string, direction: -1 | 1) {
  const all = store.getState().statuses;
  const current = all.find((st) => st.id === id);
  if (!current) return Promise.resolve(null);
  const list = all.filter((st) => (st.project_id ?? null) === (current.project_id ?? null));
  const index = list.findIndex((st) => st.id === id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= list.length) return Promise.resolve(null);
  const before = direction < 0 ? list[target - 1] : list[target];
  const after = direction < 0 ? list[target] : list[target + 1];
  return updateStatus(store, id, [
    { rank: rankBetween(before?.rank ?? null, after?.rank ?? null) },
  ]);
}

/** Refused by the core while tasks are in it, or for the last todo/done column. */
export function deleteStatus(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.statuses.some((st) => st.id === id)) return Promise.resolve(null);
  return s.mutate([{ type: "delete_status", id }], { remove: { statuses: [id] } });
}

// ---------------------------------------------------------------------------------------
// Attachments (ADR 011). The content is stored first (`FilesApi.store*`); these record it.

/** What files are attached to: a task, a meeting or a note. */
export type AttachmentOwner = { task: string } | { meeting: string } | { note: string };

/**
 * Attaches stored files to a task in one undoable batch. Resolves to the new attachments
 * (empty when the core refused them).
 */
export function attachFiles(
  store: TaskStore,
  taskId: string,
  uploads: StoredUpload[],
): Promise<Attachment[]> {
  return attachFilesTo(store, { task: taskId }, uploads);
}

/** Attaches stored files to a task, a meeting or a note in one undoable batch. */
export async function attachFilesTo(
  store: TaskStore,
  owner: AttachmentOwner,
  uploads: StoredUpload[],
): Promise<Attachment[]> {
  const s = store.getState();
  const task_id = "task" in owner ? owner.task : null;
  const meeting_id = "meeting" in owner ? owner.meeting : null;
  const note_id = "note" in owner ? owner.note : null;
  const task = task_id ? s.tasks[task_id] : undefined;
  const meeting = meeting_id ? s.meetings[meeting_id] : undefined;
  const note = note_id ? s.notes[note_id] : undefined;
  if ((!task && !meeting && !note) || !uploads.length) return [];
  const now = Date.now();
  const attachments: Attachment[] = uploads.map((u, i) => ({
    id: uuidv7(now + i),
    task_id,
    meeting_id,
    note_id,
    board_id: null,
    hash: u.hash,
    name: u.name,
    mime: u.mime,
    size: u.size,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  }));
  const changes = await s.mutate(
    attachments.map((a) => ({
      type: "create_attachment" as const,
      attachment: {
        id: a.id,
        ...(task_id ? { task_id } : meeting_id ? { meeting_id } : { note_id }),
        hash: a.hash,
        name: a.name,
        mime: a.mime,
        size: a.size,
      },
    })),
    {
      upsert: {
        attachments,
        ...(task && { tasks: [{ ...task, updated_at: now }] }),
        ...(meeting && { meetings: [{ ...meeting, updated_at: now }] }),
        ...(note && { notes: [{ ...note, updated_at: now }] }),
      },
    },
  );
  if (!changes) return [];
  const confirmed = store.getState().attachments;
  return attachments.map((a) => confirmed[a.id] ?? a);
}

export function renameAttachment(store: TaskStore, id: string, rawName: string) {
  const s = store.getState();
  const attachment = s.attachments[id];
  const name = rawName.trim();
  if (!attachment || !name || name === attachment.name) return Promise.resolve(null);
  return s.mutate([{ type: "update_attachment", id, changes: [{ name }] }], {
    upsert: { attachments: [{ ...attachment, name, updated_at: Date.now() }] },
  });
}

export function deleteAttachment(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.attachments[id]) return Promise.resolve(null);
  return s.mutate([{ type: "delete_attachment", id }], { remove: { attachments: [id] } });
}

/**
 * Removes every attachment using one of these files, in one undoable batch: the first
 * step of deleting files from Settings → Files (ADR 023; the shell then purges the content).
 */
export function deleteAttachmentsOfFiles(store: TaskStore, hashes: string[]) {
  const s = store.getState();
  const wanted = new Set(hashes);
  const ids = Object.values(s.attachments)
    .filter((a) => wanted.has(a.hash))
    .map((a) => a.id);
  if (!ids.length) return Promise.resolve(null);
  return s.mutate(
    ids.map((id) => ({ type: "delete_attachment" as const, id })),
    { remove: { attachments: ids } },
  );
}

// ---------------------------------------------------------------------------------------
// Time blocks (M9, ADR 013)

/**
 * Puts a task on the calendar. Resolves to the new block's id, or null when refused.
 * `skipCalendar` keeps the block out of the connected calendar (a replanned block follows
 * the one it replaces).
 */
export async function scheduleTask(
  store: TaskStore,
  taskId: string,
  start_at: number,
  end_at: number,
  skipCalendar = false,
): Promise<string | null> {
  const s = store.getState();
  const task = s.tasks[taskId];
  if (!task || end_at <= start_at) return null;
  const now = Date.now();
  const block: TimeBlock = {
    id: uuidv7(now),
    task_id: taskId,
    start_at,
    end_at,
    outcome: "planned",
    ...(skipCalendar && { skip_calendar: true }),
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  const commands: Command[] = [
    {
      type: "create_time_block",
      block: { id: block.id, task_id: taskId, start_at, end_at, outcome: "planned" },
    },
  ];
  if (skipCalendar) {
    commands.push({ type: "update_time_block", id: block.id, changes: [{ skip_calendar: true }] });
  }
  const changes = await s.mutate(commands, {
    upsert: { time_blocks: [block], tasks: [{ ...task, updated_at: now }] },
  });
  return changes ? block.id : null;
}

/**
 * Puts several blocks on the calendar as one undoable batch (the planner's approved
 * plan). Blocks of unknown tasks or with no length are skipped. Resolves to the new ids.
 */
export async function scheduleBlocks(
  store: TaskStore,
  wanted: Array<{ task_id: string; start_at: number; end_at: number }>,
): Promise<string[]> {
  const s = store.getState();
  const now = Date.now();
  const blocks: TimeBlock[] = [];
  const touched = new Map<string, Task>();
  for (const w of wanted) {
    const task = s.tasks[w.task_id];
    if (!task || w.end_at <= w.start_at) continue;
    blocks.push({
      id: uuidv7(now),
      task_id: w.task_id,
      start_at: w.start_at,
      end_at: w.end_at,
      outcome: "planned",
      created_at: now,
      updated_at: now,
      deleted_at: null,
    });
    touched.set(task.id, { ...task, updated_at: now });
  }
  if (!blocks.length) return [];
  const changes = await s.mutate(
    blocks.map((b) => ({
      type: "create_time_block" as const,
      block: {
        id: b.id,
        task_id: b.task_id,
        start_at: b.start_at,
        end_at: b.end_at,
        outcome: "planned" as const,
      },
    })),
    { upsert: { time_blocks: blocks, tasks: [...touched.values()] } },
  );
  return changes ? blocks.map((b) => b.id) : [];
}

/**
 * Logs time worked on a task as `worked` blocks (one undoable batch): a run under a minute
 * logs nothing, a run over 24 hours is split. Resolves to the new ids.
 */
export async function logWork(
  store: TaskStore,
  taskId: string,
  start: number,
  end: number,
): Promise<string[]> {
  const s = store.getState();
  const task = s.tasks[taskId];
  const pieces = runToBlocks(start, end);
  if (!task || !pieces.length) return [];
  const now = Date.now();
  const blocks: TimeBlock[] = pieces.map((p) => ({
    id: uuidv7(now),
    task_id: taskId,
    ...p,
    outcome: "worked",
    created_at: now,
    updated_at: now,
    deleted_at: null,
  }));
  const changes = await s.mutate(
    blocks.map((b) => ({
      type: "create_time_block" as const,
      block: {
        id: b.id,
        task_id: taskId,
        start_at: b.start_at,
        end_at: b.end_at,
        outcome: "worked" as const,
      },
    })),
    { upsert: { time_blocks: blocks, tasks: [{ ...task, updated_at: now }] } },
  );
  return changes ? blocks.map((b) => b.id) : [];
}

/**
 * Starts a work timer on a task. Timers on other tasks keep running: several can run at
 * once. A task not started yet moves to the first in-progress status.
 * With `sessionId` (a task sent to an agent) the timer follows that session and stops
 * when it ends (`followAgentTimer`); a timer already running on the task keeps its start.
 */
export async function startTimer(
  store: TaskStore,
  taskId: string,
  now = Date.now(),
  sessionId?: string,
) {
  const running = timerOf(taskId);
  if (running) {
    if (sessionId) putTimer({ ...running, session_id: sessionId });
    return;
  }
  putTimer(
    sessionId
      ? { task_id: taskId, started_at: now, session_id: sessionId }
      : { task_id: taskId, started_at: now },
  );
  const s = store.getState();
  const task = s.tasks[taskId];
  const category = task && s.statuses.find((st) => st.id === task.status_id)?.category;
  const doing = firstStatus(
    statusesForProject(s.statuses, task?.project_id ?? null),
    "in_progress",
  );
  if (task && doing && (category === "todo" || category === "backlog")) {
    await updateTask(store, taskId, [{ status_id: doing.id }]);
  }
}

/** Stops a task's timer and logs the run. Resolves to the new block ids. */
export async function stopTimer(
  store: TaskStore,
  taskId: string,
  now = Date.now(),
): Promise<string[]> {
  const running = timerOf(taskId);
  if (!running) return [];
  dropTimer(taskId);
  return logWork(store, running.task_id, running.started_at, now);
}

/**
 * When a timer following an agent session should stop: the session's end, once it is done,
 * failed, stopped or interrupted. Null while it runs (or goes on in a terminal), and for an
 * end older than the timer (a follow-up just sent, the session not marked running yet).
 */
export function agentTimerEnd(
  timer: RunningTimer | null,
  sessions: Record<string, AgentSession>,
): number | null {
  if (!timer?.session_id) return null;
  const session = sessions[timer.session_id];
  if (
    !session ||
    session.state === "running" ||
    session.state === "terminal" ||
    session.state === "desktop"
  )
    return null;
  const end = session.ended_at ?? session.updated_at;
  return end >= timer.started_at ? end : null;
}

/**
 * Stops the timer when the agent session it follows ends, logging the run up to the
 * session's end. Run it in one window only. Returns the unsubscribe function.
 */
export function followAgentTimer(store: TaskStore): () => void {
  const check = () => {
    for (const timer of getTimers()) {
      const end = agentTimerEnd(timer, store.getState().agent_sessions);
      if (end !== null) void stopTimer(store, timer.task_id, end);
    }
  };
  check();
  return store.subscribe(check);
}

/**
 * Stops a task's timer, logging the run, when the task moves to a done or cancelled
 * status, wherever that happens (its panel, the board, a list, an agent, another device).
 * Only the move stops it: a timer started on a task already finished keeps running. Run
 * it in one window only. Returns the unsubscribe function.
 */
export function stopTimersOnFinish(store: TaskStore): () => void {
  /** Whether each timed task was finished when last seen. */
  const seen = new Map<string, boolean>();
  const check = () => {
    const s = store.getState();
    const timers = getTimers();
    for (const id of seen.keys()) if (!timers.some((t) => t.task_id === id)) seen.delete(id);
    for (const timer of timers) {
      const task = s.tasks[timer.task_id];
      if (!task) continue;
      const category = s.statuses.find((st) => st.id === task.status_id)?.category;
      const finished = category === "done" || category === "cancelled";
      const before = seen.get(timer.task_id);
      seen.set(timer.task_id, finished);
      if (finished && before === false) void stopTimer(store, timer.task_id);
    }
  };
  check();
  const unsubscribeStore = store.subscribe(check);
  const unsubscribeTimers = subscribeTimers(check);
  return () => {
    unsubscribeStore();
    unsubscribeTimers();
  };
}

/** Moves or resizes a block. */
export function moveBlock(store: TaskStore, id: string, start_at: number, end_at: number) {
  const s = store.getState();
  const block = s.time_blocks[id];
  if (!block || end_at <= start_at) return Promise.resolve(null);
  const changes: TimeBlockChange[] = [];
  if (start_at !== block.start_at) changes.push({ start_at });
  if (end_at !== block.end_at) changes.push({ end_at });
  if (!changes.length) return Promise.resolve(null);
  const task = s.tasks[block.task_id];
  const now = Date.now();
  return s.mutate([{ type: "update_time_block", id, changes }], {
    upsert: {
      time_blocks: [{ ...block, start_at, end_at, updated_at: now }],
      ...(task && { tasks: [{ ...task, updated_at: now }] }),
    },
  });
}

/** Keeps a block out of the connected calendar, or sends it there (ADR 044). */
export function setBlockSkipsCalendar(store: TaskStore, id: string, skip: boolean) {
  const s = store.getState();
  const block = s.time_blocks[id];
  if (!block || Boolean(block.skip_calendar) === skip) return Promise.resolve(null);
  return s.mutate([{ type: "update_time_block", id, changes: [{ skip_calendar: skip }] }], {
    upsert: { time_blocks: [{ ...block, skip_calendar: skip, updated_at: Date.now() }] },
  });
}

/**
 * Sets what became of a block. `done` also completes the task (one undo), since the
 * outcome says it was finished then.
 */
export function setBlockOutcome(store: TaskStore, id: string, outcome: BlockOutcome) {
  const s = store.getState();
  const block = s.time_blocks[id];
  if (!block || block.outcome === outcome) return Promise.resolve(null);
  const now = Date.now();
  const commands: Command[] = [{ type: "update_time_block", id, changes: [{ outcome }] }];
  let task = s.tasks[block.task_id];
  const done = firstStatus(statusesForProject(s.statuses, task?.project_id ?? null), "done");
  const category = task && s.statuses.find((st) => st.id === task?.status_id)?.category;
  if (task && outcome === "done" && done && category !== "done" && category !== "cancelled") {
    const change: TaskChange = { status_id: done.id };
    commands.push({ type: "update_task", id: task.id, changes: [change] });
    task = applyTaskChanges(task, [change], s.statuses, now);
  }
  return s.mutate(commands, {
    upsert: {
      time_blocks: [{ ...block, outcome, updated_at: now }],
      ...(task && { tasks: [{ ...task, updated_at: now }] }),
    },
  });
}

// ---------------------------------------------------------------------------------------
// Agent sessions (ADR 017). Runs start and end through the shell (`api.agents`); these are
// the user's own edits, so they are undoable.

/** Makes an agent's task the user's own, so it shows in their views. */
export function adoptTask(store: TaskStore, id: string) {
  return updateTask(store, id, [{ owner: "me" }]);
}

/**
 * Ends a session continued in a terminal, or opened in the desktop app, that the app could
 * not follow to its end.
 */
export function markSessionDone(store: TaskStore, id: string) {
  const s = store.getState();
  const session = s.agent_sessions[id];
  if (session?.state !== "terminal" && session?.state !== "desktop") return Promise.resolve(null);
  const now = Date.now();
  return s.mutate([{ type: "update_agent_session", id, changes: [{ state: "done" }] }], {
    upsert: { agent_sessions: [{ ...session, state: "done", ended_at: now, updated_at: now }] },
  });
}

/** Removes an ended session (and its notes) from the task's history. */
export function removeAgentSession(store: TaskStore, id: string) {
  const s = store.getState();
  const session = s.agent_sessions[id];
  if (
    !session ||
    session.state === "running" ||
    session.state === "terminal" ||
    session.state === "desktop"
  )
    return Promise.resolve(null);
  const task = s.tasks[session.task_id];
  return s.mutate([{ type: "delete_agent_session", id }], {
    remove: { agent_sessions: [id] },
    ...(task && { upsert: { tasks: [{ ...task, updated_at: Date.now() }] } }),
  });
}

/**
 * Files a terminal session (M21) under a project and, optionally, one of its tasks; `null`
 * for no project. A task outside the project is let go.
 */
export function setTerminalSessionProject(
  store: TaskStore,
  id: string,
  projectId: string | null,
  taskId: string | null = null,
) {
  const s = store.getState();
  const session = s.terminal_sessions[id];
  if (!session) return Promise.resolve(null);
  const task = taskId ? s.tasks[taskId] : undefined;
  const keepTask = task && (task.project_id ?? null) === projectId ? task.id : null;
  return s.mutate(
    [
      {
        type: "update_terminal_session",
        id,
        changes: [{ project_id: projectId }, { task_id: keepTask }],
      },
    ],
    {
      upsert: {
        terminal_sessions: [
          { ...session, project_id: projectId, task_id: keepTask, updated_at: Date.now() },
        ],
      },
    },
  );
}

/** Leaves a terminal session out of the totals; reading its transcript again does not add it back. */
export function removeTerminalSession(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.terminal_sessions[id]) return Promise.resolve(null);
  return s.mutate([{ type: "delete_terminal_session", id }], {
    remove: { terminal_sessions: [id] },
  });
}

/** Takes a block off the calendar (the task stays). */
export function deleteBlock(store: TaskStore, id: string) {
  const s = store.getState();
  const block = s.time_blocks[id];
  if (!block) return Promise.resolve(null);
  const task = s.tasks[block.task_id];
  return s.mutate([{ type: "delete_time_block", id }], {
    remove: { time_blocks: [id] },
    ...(task && { upsert: { tasks: [{ ...task, updated_at: Date.now() }] } }),
  });
}

// ---------------------------------------------------------------------------------------
// Meetings (Scribe, ADR 025)

export interface NewMeetingInput {
  title: string;
  started_at: number;
  ended_at: number | null;
  project_id?: string | null;
  epic_id?: string | null;
  task_id?: string | null;
  state?: MeetingState;
  participants?: string[];
  notes?: string;
  /** How it shows in calendars; busy unless said. */
  show_as?: ShowAs;
  /** Private unless said. */
  private?: boolean;
}

/** Adds a meeting. Resolves to its id, or null when the core refused it. */
export async function createMeeting(
  store: TaskStore,
  input: NewMeetingInput,
): Promise<string | null> {
  const s = store.getState();
  const title = input.title.trim();
  if (!title) return null;
  const now = Date.now();
  const meeting: Meeting = {
    id: uuidv7(now),
    title,
    started_at: input.started_at,
    ended_at: input.ended_at,
    project_id: input.project_id ?? null,
    epic_id: input.epic_id ?? null,
    task_id: input.task_id ?? null,
    state: input.state ?? "scheduled",
    participants: cleanParticipants(input.participants ?? []),
    notes: input.notes ?? "",
    summary: null,
    transcribed_at: null,
    validated_at: input.state === "validated" ? now : null,
    speakers: {},
    show_as: input.show_as ?? "busy",
    private: input.private ?? true,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  const changes = await s.mutate(
    [
      {
        type: "create_meeting",
        meeting: {
          id: meeting.id,
          title,
          started_at: meeting.started_at,
          ended_at: meeting.ended_at,
          project_id: meeting.project_id,
          epic_id: meeting.epic_id,
          task_id: meeting.task_id,
          state: meeting.state,
          participants: meeting.participants,
          notes: meeting.notes,
          show_as: meeting.show_as,
          private: meeting.private,
        },
      },
    ],
    { upsert: { meetings: [meeting] } },
  );
  return changes ? meeting.id : null;
}

export function updateMeeting(store: TaskStore, id: string, changes: MeetingChange[]) {
  const s = store.getState();
  const meeting = s.meetings[id];
  if (!meeting || !changes.length) return Promise.resolve(null);
  const next = applyMeetingChanges(meeting, changes, Date.now());
  return s.mutate([{ type: "update_meeting", id, changes }], { upsert: { meetings: [next] } });
}

/** Deletes a meeting; its attachments go with it (undo restores both). */
export function deleteMeeting(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.meetings[id]) return Promise.resolve(null);
  const files = Object.values(s.attachments)
    .filter((a) => a.meeting_id === id)
    .map((a) => a.id);
  return s.mutate([{ type: "delete_meeting", id }], {
    remove: { meetings: [id], attachments: files },
  });
}

// ---------------------------------------------------------------------------------------
// Transcripts (Scribe, M20)

/** Corrects a line's text or speaker. */
export function updateSegment(store: TaskStore, id: string, changes: SegmentChange[]) {
  const s = store.getState();
  const seg = s.transcript_segments[id];
  if (!seg || !changes.length) return Promise.resolve(null);
  const next = applySegmentChanges(seg, changes, Date.now());
  return s.mutate([{ type: "update_segment", id, changes }], {
    upsert: { transcript_segments: [next] },
  });
}

/** Cuts a line in two at character `at` (between two words). */
export function splitTranscriptSegment(store: TaskStore, id: string, at: number) {
  const s = store.getState();
  const seg = s.transcript_segments[id];
  if (!seg) return Promise.resolve(null);
  const now = Date.now();
  const newId = uuidv7(now);
  const parts = splitSegment(seg, at, newId, now);
  if (!parts) return Promise.resolve(null);
  return s.mutate([{ type: "split_segment", id, at, new_id: newId }], {
    upsert: { transcript_segments: parts },
  });
}

export function deleteSegment(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.transcript_segments[id]) return Promise.resolve(null);
  return s.mutate([{ type: "delete_segment", id }], { remove: { transcript_segments: [id] } });
}

/** One voice found as two: every line of `from` goes to `to`. */
export function reassignSpeaker(store: TaskStore, meetingId: string, from: string, to: string) {
  const s = store.getState();
  if (from === to) return Promise.resolve(null);
  const now = Date.now();
  const moved = Object.values(s.transcript_segments)
    .filter((seg) => seg.meeting_id === meetingId && seg.speaker === from)
    .map((seg) => ({ ...seg, speaker: to, updated_at: now }));
  return s.mutate([{ type: "reassign_speaker", meeting_id: meetingId, from, to }], {
    upsert: { transcript_segments: moved },
  });
}

/**
 * Names a voice for the whole meeting (a blank name clears it). A name not among the
 * participants is added to them (not for "me", this device's own voice). When that leaves
 * one voice and one participant unnamed, that voice gets that name in the same command,
 * so one undo takes back both.
 */
export function nameSpeaker(store: TaskStore, meetingId: string, speaker: string, name: string) {
  const s = store.getState();
  const meeting = s.meetings[meetingId];
  if (!meeting) return Promise.resolve(null);
  const clean = name.trim();
  const changes: MeetingChange[] = [{ speaker_name: { speaker, name: clean || null } }];
  let participants = meeting.participants;
  const listed = participants.some((p) => p.trim().toLowerCase() === clean.toLowerCase());
  if (clean && speaker !== "me" && !listed) {
    participants = cleanParticipants([...participants, clean]);
    changes.push({ participants });
  }
  const names = { ...meeting.speakers };
  if (clean) names[speaker] = clean;
  else delete names[speaker];
  const keys = new Set<string>();
  for (const seg of Object.values(s.transcript_segments))
    if (seg.meeting_id === meetingId) keys.add(seg.speaker);
  const guess = clean ? deduceSpeaker([...keys], names, participants) : null;
  if (guess) changes.push({ speaker_name: { speaker: guess.key, name: guess.name } });
  return updateMeeting(store, meetingId, changes);
}

// ---------------------------------------------------------------------------------------
// Notes (ADR 032)

function byRank<T extends { rank: string; id: string }>(a: T, b: T): number {
  return a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : 1;
}

/** The rank after the last live note (or board) of a folder (`null`: the top level). */
function endOfFolder(
  notes: Record<string, { folder_id: string | null; rank: string }>,
  folderId: string | null,
): string {
  return rankBetween(
    lastRank(Object.values(notes), (n) => (n.folder_id ?? null) === folderId),
    null,
  );
}

export interface NewNoteInput {
  title?: string;
  body?: string;
  folder_id?: string | null;
  task_id?: string | null;
  /** Where a note outside any folder goes (ADR 033). */
  space?: Space;
}

/** Adds a note at the end of its folder. Resolves to its id, or null when refused. */
export async function createNote(
  store: TaskStore,
  input: NewNoteInput = {},
): Promise<string | null> {
  const s = store.getState();
  const now = Date.now();
  const folderId = input.folder_id ?? null;
  const note: Note = {
    id: uuidv7(now),
    title: tidy(input.title ?? ""),
    body: input.body ?? "",
    folder_id: folderId,
    task_id: input.task_id ?? null,
    rank: endOfFolder(s.notes, folderId),
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  const changes = await s.mutate(
    [
      {
        type: "create_note",
        note: {
          id: note.id,
          title: note.title,
          body: note.body,
          folder_id: note.folder_id,
          task_id: note.task_id,
          rank: note.rank,
        },
      },
    ],
    { upsert: { notes: [note] } },
    input.space,
  );
  return changes ? note.id : null;
}

export function updateNote(store: TaskStore, id: string, changes: NoteChange[]) {
  const s = store.getState();
  const note = s.notes[id];
  if (!note || !changes.length) return Promise.resolve(null);
  const next = applyNoteChanges(note, changes, Date.now());
  return s.mutate([{ type: "update_note", id, changes }], { upsert: { notes: [next] } });
}

/** Moves a note to the end of a folder (`null`: the top level). */
export function moveNote(store: TaskStore, id: string, folderId: string | null) {
  const s = store.getState();
  const note = s.notes[id];
  if (!note || (note.folder_id ?? null) === folderId) return Promise.resolve(null);
  return updateNote(store, id, [{ folder_id: folderId }, { rank: endOfFolder(s.notes, folderId) }]);
}

/**
 * Puts a dragged note where the sidebar dropped it (ADR 032): into `place.folderId`,
 * between the ranks either side. Equal neighbours (from a sync) fall back to the end.
 */
export function placeNote(store: TaskStore, id: string, place: NotePlace) {
  const s = store.getState();
  const note = s.notes[id];
  if (!note) return Promise.resolve(null);
  let rank: string;
  try {
    rank = rankBetween(place.before, place.after);
  } catch {
    rank = endOfFolder(s.notes, place.folderId);
  }
  const changes: NoteChange[] = [];
  if ((note.folder_id ?? null) !== place.folderId) changes.push({ folder_id: place.folderId });
  changes.push({ rank });
  return updateNote(store, id, changes);
}

export function deleteNote(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.notes[id]) return Promise.resolve(null);
  return s.mutate([{ type: "delete_note", id }], { remove: { notes: [id] } });
}

/**
 * Adds a folder after the others at its level: the top, or inside `parentId` (ADR 042).
 * Resolves to its id, or null when refused.
 */
export async function createNoteFolder(
  store: TaskStore,
  name: string,
  space?: Space,
  parentId: string | null = null,
): Promise<string | null> {
  const s = store.getState();
  const clean = tidy(name);
  if (!clean) return null;
  const now = Date.now();
  const folder: NoteFolder = {
    id: uuidv7(now),
    name: clean,
    parent_id: parentId,
    rank: rankBetween(
      lastRank(Object.values(s.note_folders), (f) => (f.parent_id ?? null) === parentId),
      null,
    ),
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  const changes = await s.mutate(
    [
      {
        type: "create_note_folder",
        folder: { id: folder.id, name: clean, parent_id: parentId, rank: folder.rank },
      },
    ],
    { upsert: { note_folders: [folder] } },
    space,
  );
  return changes ? folder.id : null;
}

export function updateNoteFolder(store: TaskStore, id: string, changes: NoteFolderChange[]) {
  const s = store.getState();
  const folder = s.note_folders[id];
  if (!folder || !changes.length) return Promise.resolve(null);
  const next = { ...folder, updated_at: Date.now() };
  let moved = false;
  for (const change of changes) {
    if ("name" in change && change.name !== undefined) next.name = tidy(change.name);
    else if ("parent_id" in change) {
      moved = (change.parent_id ?? null) !== (folder.parent_id ?? null);
      next.parent_id = change.parent_id ?? null;
    } else if ("rank" in change && change.rank !== undefined) next.rank = change.rank;
  }
  // Moved without a rank: after the folders already there, as the core does.
  if (moved && !changes.some((c) => "rank" in c)) {
    next.rank = rankBetween(
      lastRank(
        Object.values(s.note_folders),
        (f) => f.id !== id && (f.parent_id ?? null) === next.parent_id,
      ),
      null,
    );
  }
  return s.mutate([{ type: "update_note_folder", id, changes }], {
    upsert: { note_folders: [next] },
  });
}

/**
 * Deletes a folder; its notes and subfolders move up into its parent (the top level for a
 * top-level folder), at the end and in their order (undo puts them back).
 */
export function deleteNoteFolder(store: TaskStore, id: string) {
  const s = store.getState();
  const folder = s.note_folders[id];
  if (!folder) return Promise.resolve(null);
  const parent = folder.parent_id ?? null;
  const now = Date.now();
  let last = lastRank(Object.values(s.notes), (n) => n.folder_id === parent);
  const moved = Object.values(s.notes)
    .filter((n) => n.folder_id === id)
    .sort(byRank)
    .map((n) => {
      last = rankBetween(last, null);
      return { ...n, folder_id: parent, rank: last, updated_at: now };
    });
  let lastFolder = lastRank(
    Object.values(s.note_folders),
    (f) => f.id !== id && (f.parent_id ?? null) === parent,
  );
  const children = Object.values(s.note_folders)
    .filter((f) => f.parent_id === id)
    .sort(byRank)
    .map((f) => {
      lastFolder = rankBetween(lastFolder, null);
      return { ...f, parent_id: parent, rank: lastFolder, updated_at: now };
    });
  return s.mutate([{ type: "delete_note_folder", id }], {
    remove: { note_folders: [id] },
    upsert: { notes: moved, note_folders: children },
  });
}

// ---------------------------------------------------------------------------------------
// Comments (ADR 033, T5)

/** Adds a comment to a task, written as the signed-in member. */
export async function addComment(
  store: TaskStore,
  taskId: string,
  rawBody: string,
): Promise<string | null> {
  const body = rawBody.trim();
  const s = store.getState();
  if (!body || !s.tasks[taskId]) return null;
  const now = Date.now();
  const comment: Comment = {
    id: uuidv7(now),
    task_id: taskId,
    body,
    author_id: s.team?.info?.me?.id ?? null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  const changes = await s.mutate(
    [{ type: "create_comment", comment: { id: comment.id, task_id: taskId, body } }],
    { upsert: { comments: [comment] } },
  );
  return changes ? comment.id : null;
}

export function editComment(store: TaskStore, id: string, rawBody: string) {
  const body = rawBody.trim();
  const s = store.getState();
  const comment = s.comments[id];
  if (!comment || !body || body === comment.body) return Promise.resolve(null);
  return s.mutate([{ type: "update_comment", id, body }], {
    upsert: { comments: [{ ...comment, body, updated_at: Date.now() }] },
  });
}

export function deleteComment(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.comments[id]) return Promise.resolve(null);
  return s.mutate([{ type: "delete_comment", id }], { remove: { comments: [id] } });
}

// ---------------------------------------------------------------------------------------
// Boards (ADR 043). The elements of the open board are in the store's `board_elements`.

export interface NewBoardInput {
  title?: string;
  folder_id?: string | null;
  /** The project, epic or task it belongs to. */
  owner?: BoardOwner;
  /** Where a board outside any folder goes (ADR 033); its owner's space when absent. */
  space?: Space;
  /** What it starts from; the template's name is the title of a board without one. */
  template?: { from: BoardTemplate; name: string; background: BoardBackground };
}

/** Adds a board at the end of its folder. Resolves to its id, or null when refused. */
export function createBoard(store: TaskStore, input: NewBoardInput = {}): Promise<string | null> {
  return addBoard(store, input, false);
}

async function addBoard(
  store: TaskStore,
  input: NewBoardInput,
  isTemplate: boolean,
): Promise<string | null> {
  const s = store.getState();
  const now = Date.now();
  const folderId = input.folder_id ?? null;
  const { owner, template } = input;
  const ownerId = owner?.project ?? owner?.epic ?? owner?.task;
  const team = ownerId !== undefined && s.teamIds[ownerId] === true;
  const board: Board = {
    id: uuidv7(now),
    title: tidy(input.title ?? "") || tidy(template?.name ?? ""),
    folder_id: folderId,
    project_id: owner?.project ?? null,
    epic_id: owner?.epic ?? null,
    task_id: owner?.task ?? null,
    background: template?.background ?? "dots",
    is_template: isTemplate,
    rank: endOfFolder(s.boards, folderId),
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  const { id, title, folder_id, rank } = board;
  const row = {
    id,
    title,
    folder_id,
    rank,
    ...(owner && { owner }),
    ...(isTemplate && { is_template: true }),
  };
  const changes = await s.mutate(
    [
      template
        ? { type: "create_board_from_template", template: template.from, board: row }
        : { type: "create_board", board: row },
    ],
    { upsert: { boards: [board] } },
    input.space ?? (team ? "team" : undefined),
  );
  return changes ? id : null;
}

/** Copies a board, with what is on it, as a template. Resolves to the template's id. */
export function saveAsTemplate(store: TaskStore, boardId: string): Promise<string | null> {
  const s = store.getState();
  const board = s.boards[boardId];
  if (!board) return Promise.resolve(null);
  const { title: name, background } = board;
  const template = { from: { board: boardId }, name, background };
  const space: Space = s.teamIds[boardId] ? "team" : "personal";
  return addBoard(store, { template, space }, true);
}

/**
 * Copies a board with what is on it, next to it: one undo step. Resolves to the copy's id, or
 * null when it could not be read or was refused.
 */
export async function duplicateBoard(store: TaskStore, boardId: string): Promise<string | null> {
  const elements = await store.getState().readBoard(boardId);
  const s = store.getState();
  const from = s.boards[boardId];
  if (!from || !elements) return null;
  const now = Date.now();
  const next = Object.values(s.boards)
    .filter((b) => b.folder_id === from.folder_id && b.rank > from.rank)
    .sort(byRank)[0];
  const board: Board = {
    ...from,
    id: uuidv7(now),
    title: `${from.title.slice(0, 290) || "Untitled board"} (copy)`,
    rank: rankBetween(from.rank, next?.rank ?? null),
    created_at: now,
    updated_at: now,
  };
  const { id, title, folder_id, rank, background, is_template } = board;
  const owner: BoardOwner | null = from.project_id
    ? { project: from.project_id }
    : from.epic_id
      ? { epic: from.epic_id }
      : from.task_id
        ? { task: from.task_id }
        : null;
  const { elements: copied, attachments } = ownImages(store, id, copyElements(elements));
  const changes = await s.mutate(
    [
      {
        type: "create_board",
        board: { id, title, folder_id, rank, background, is_template, ...(owner && { owner }) },
      },
      ...attachments.map(createBoardAttachment),
      ...(copied.length
        ? [
            {
              type: "add_board_elements" as const,
              board_id: id,
              elements: copied.map(newElement),
            },
          ]
        : []),
    ],
    { upsert: { boards: [board], ...(attachments.length && { attachments }) } },
    s.teamIds[boardId] ? "team" : undefined,
  );
  return changes ? id : null;
}

export function updateBoard(store: TaskStore, id: string, changes: BoardChange[]) {
  const s = store.getState();
  const board = s.boards[id];
  if (!board || !changes.length) return Promise.resolve(null);
  const next = { ...board, updated_at: Date.now() };
  for (const change of changes) {
    if ("title" in change && change.title !== undefined) next.title = tidy(change.title);
    else if ("folder_id" in change) next.folder_id = change.folder_id ?? null;
    else if ("background" in change && change.background) next.background = change.background;
    else if ("is_template" in change) next.is_template = change.is_template === true;
    else if ("rank" in change && change.rank !== undefined) next.rank = change.rank;
    else if ("owner" in change) {
      next.project_id = change.owner?.project ?? null;
      next.epic_id = change.owner?.epic ?? null;
      next.task_id = change.owner?.task ?? null;
    }
  }
  return s.mutate([{ type: "update_board", id, changes }], { upsert: { boards: [next] } });
}

/** Moves a board to the end of a folder (`null`: the top level). */
export function moveBoard(store: TaskStore, id: string, folderId: string | null) {
  const s = store.getState();
  const board = s.boards[id];
  if (!board || board.folder_id === folderId) return Promise.resolve(null);
  return updateBoard(store, id, [
    { folder_id: folderId },
    { rank: endOfFolder(s.boards, folderId) },
  ]);
}

export function deleteBoard(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.boards[id]) return Promise.resolve(null);
  return s.mutate([{ type: "delete_board", id }], { remove: { boards: [id] } });
}

/** The rank after the last board folder in `parentId`, leaving `except` out. */
function endOfBoardFolders(
  s: { board_folders: Record<string, BoardFolder> },
  parentId: string | null,
  except?: string,
) {
  return rankBetween(
    lastRank(
      Object.values(s.board_folders),
      (f) => f.id !== except && (f.parent_id ?? null) === parentId,
    ),
    null,
  );
}

/** Adds a folder after the others at its level. Resolves to its id, or null when refused. */
export async function createBoardFolder(
  store: TaskStore,
  name: string,
  space?: Space,
  parentId: string | null = null,
): Promise<string | null> {
  const s = store.getState();
  const clean = tidy(name);
  if (!clean) return null;
  const now = Date.now();
  const folder: BoardFolder = {
    id: uuidv7(now),
    name: clean,
    parent_id: parentId,
    rank: endOfBoardFolders(s, parentId),
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  const { id, rank } = folder;
  const changes = await s.mutate(
    [{ type: "create_board_folder", folder: { id, name: clean, parent_id: parentId, rank } }],
    { upsert: { board_folders: [folder] } },
    space,
  );
  return changes ? id : null;
}

export function updateBoardFolder(store: TaskStore, id: string, changes: BoardFolderChange[]) {
  const s = store.getState();
  const folder = s.board_folders[id];
  if (!folder || !changes.length) return Promise.resolve(null);
  const next = { ...folder, updated_at: Date.now() };
  for (const change of changes) {
    if ("name" in change && change.name !== undefined) next.name = tidy(change.name);
    else if ("parent_id" in change) next.parent_id = change.parent_id ?? null;
    else if ("rank" in change && change.rank !== undefined) next.rank = change.rank;
  }
  // Moved without a rank: after the folders already there, as the core does.
  if (next.parent_id !== folder.parent_id && !changes.some((c) => "rank" in c)) {
    next.rank = endOfBoardFolders(s, next.parent_id, id);
  }
  return s.mutate([{ type: "update_board_folder", id, changes }], {
    upsert: { board_folders: [next] },
  });
}

/** Deletes a folder; its boards and subfolders move up one level (undo puts them back). */
export function deleteBoardFolder(store: TaskStore, id: string) {
  const s = store.getState();
  const folder = s.board_folders[id];
  if (!folder) return Promise.resolve(null);
  const parent = folder.parent_id;
  const now = Date.now();
  let last = lastRank(Object.values(s.boards), (b) => b.folder_id === parent);
  const boards = Object.values(s.boards)
    .filter((b) => b.folder_id === id)
    .sort(byRank)
    .map((b) => {
      last = rankBetween(last, null);
      return { ...b, folder_id: parent, rank: last, updated_at: now };
    });
  let lastFolder = lastRank(
    Object.values(s.board_folders),
    (f) => f.id !== id && f.parent_id === parent,
  );
  const board_folders = Object.values(s.board_folders)
    .filter((f) => f.parent_id === id)
    .sort(byRank)
    .map((f) => {
      lastFolder = rankBetween(lastFolder, null);
      return { ...f, parent_id: parent, rank: lastFolder, updated_at: now };
    });
  return s.mutate([{ type: "delete_board_folder", id }], {
    remove: { board_folders: [id] },
    upsert: { boards, board_folders },
  });
}

/** A stored file as an attachment of a board: an image on it. */
export function boardAttachment(
  boardId: string,
  file: Pick<Attachment, "hash" | "name" | "mime" | "size">,
): Attachment {
  const now = Date.now();
  const { hash, name, mime, size } = file;
  const owner = { task_id: null, meeting_id: null, note_id: null, board_id: boardId };
  const times = { created_at: now, updated_at: now, deleted_at: null };
  return { id: uuidv7(now), ...owner, hash, name, mime, size, ...times };
}

function createBoardAttachment(a: Attachment): Command {
  const { id, board_id, hash, name, mime, size } = a;
  return { type: "create_attachment", attachment: { id, board_id, hash, name, mime, size } };
}

/**
 * Elements as they go on a board: an image of another board gets an attachment of its own,
 * with the same content. An image whose file is gone, or a card of a deleted task or note, is
 * left out: the core would refuse them all.
 */
export function ownImages(
  store: TaskStore,
  boardId: string,
  elements: BoardElement[],
): { elements: BoardElement[]; attachments: Attachment[] } {
  const { attachments: files, tasks, notes } = store.getState();
  const made = new Map<string, Attachment>();
  const own = elements.flatMap((e) => {
    if (e.kind === "task" && !tasks[e.ref_id ?? ""]) return [];
    if (e.kind === "note" && !notes[e.ref_id ?? ""]) return [];
    if (e.kind !== "image") return e;
    const file = e.ref_id ? files[e.ref_id] : undefined;
    if (!file) return [];
    if (file.board_id === boardId) return e;
    const copy = made.get(file.id) ?? boardAttachment(boardId, file);
    made.set(file.id, copy);
    return { ...e, ref_id: copy.id };
  });
  return { elements: own, attachments: [...made.values()] };
}

/** Adds elements to the open board, with the files of new images: one gesture. */
export function addElements(
  store: TaskStore,
  boardId: string,
  elements: BoardElement[],
  attachments: Attachment[] = [],
) {
  const s = store.getState();
  if (s.board?.id !== boardId || !elements.length) return Promise.resolve(null);
  return s.mutate(
    [
      ...attachments.map(createBoardAttachment),
      { type: "add_board_elements", board_id: boardId, elements: elements.map(newElement) },
    ],
    { upsert: { board_elements: elements, ...(attachments.length && { attachments }) } },
  );
}

function addCardsCommand(board_id: string, cards: BoardElement[]): Command {
  return { type: "add_board_elements", board_id, elements: cards.map(newElement) };
}

const CARD_GAP = 24;

/**
 * Puts cards of tasks on a board, open or not, to the right of what is on it. A team board takes
 * the team's tasks (ADR 033).
 */
export async function addTaskCards(store: TaskStore, boardId: string, taskIds: readonly string[]) {
  const there = await store.getState().readBoard(boardId);
  if (!there) return null;
  const s = store.getState();
  const allowed = taskIds.flatMap((id) => {
    const task = s.tasks[id];
    return task && (!s.teamIds[boardId] || isTeamTask(task, s.teamIds)) ? [id] : [];
  });
  if (allowed.length < taskIds.length) {
    store.setState({ lastError: "A team board shows only the team's tasks" });
  }
  if (!allowed.length) return null;
  const right = there.length ? Math.max(...there.map((e) => e.x + e.w)) + 2 * CARD_GAP : 0;
  const top = there.length ? Math.min(...there.map((e) => e.y)) : 0;
  let rank = lastRank(there, () => true);
  const cards = allowed.map((ref_id, i) => {
    rank = rankBetween(rank, null);
    const { w, h } = DEFAULT_BOX.task;
    const box = { x: right, y: top + i * (h + CARD_GAP), w, h };
    return makeElement(boardId, "task", box, rank, { ref_id });
  });
  return s.mutate([addCardsCommand(boardId, cards)], {
    ...(s.board?.id === boardId && { upsert: { board_elements: cards } }),
  });
}

/** Where tasks made from a board go. */
export interface TaskFields {
  project_id: string | null;
  epic_id: string | null;
  status_id: string | null;
  tag_ids: string[];
}

/** Tasks made from a board go with what it belongs to. */
export function taskDefaults(store: TaskStore, boardId: string): TaskFields {
  const s = store.getState();
  const board = s.boards[boardId];
  const task = board?.task_id ? s.tasks[board.task_id] : undefined;
  const epicId = board?.epic_id ?? task?.epic_id ?? null;
  const epic = epicId ? s.epics[epicId] : undefined;
  return {
    project_id: board?.project_id ?? task?.project_id ?? epic?.project_id ?? null,
    epic_id: epic ? epicId : null,
    status_id: null,
    tag_ids: [],
  };
}

/**
 * Turns elements of the open board into tasks shown as cards in their place: the first line of
 * each is the title, the rest the description. One step: one undo puts the elements back.
 */
export function makeTasks(
  store: TaskStore,
  boardId: string,
  elementIds: string[],
  fields: TaskFields,
) {
  const s = store.getState();
  const team =
    s.teamIds[boardId] === true ||
    (fields.project_id !== null && s.teamIds[fields.project_id] === true);
  const statuses = (team && s.team?.statuses) || s.statuses;
  const columns = statusesForProject(statuses, fields.project_id);
  const status =
    columns.find((x) => x.id === fields.status_id) ?? firstStatus(columns, "todo") ?? columns[0];
  if (s.board?.id !== boardId || !status) return Promise.resolve(null);
  const now = Date.now();
  const reporter = team ? s.team?.info?.me?.id : undefined;
  let rank = lastRank(Object.values(s.tasks), (t) => t.status_id === status.id);
  const tasks: Task[] = [];
  const board_elements: BoardElement[] = [];
  // In reading order, so the list reads as the board does.
  const chosen = elementIds
    .flatMap((id) => s.board_elements[id] ?? [])
    .sort((a, b) => a.y - b.y || a.x - b.x);
  for (const e of chosen) {
    const [title = "", ...rest] = (e.text ?? "").trim().split("\n");
    if (!title.trim()) continue;
    rank = rankBetween(rank, null);
    const task: Task = {
      id: uuidv7(now),
      owner: "me",
      project_id: fields.project_id,
      epic_id: fields.epic_id,
      parent_id: null,
      status_id: status.id,
      title: tidy(title),
      description: rest.join("\n").trim(),
      priority: "normal",
      due_date: null,
      today_on: null,
      estimate_min: null,
      rank,
      dependency_ids: [],
      tag_ids: [...fields.tag_ids].sort(),
      created_at: now,
      updated_at: now,
      completed_at: status.category === "done" ? now : null,
      deleted_at: null,
      ...(reporter && { reporter_id: reporter }),
    };
    tasks.push(task);
    board_elements.push({
      ...e,
      kind: "task",
      ref_id: task.id,
      text: null,
      font_size: null,
      text_align: null,
      shape: null,
      updated_at: now,
    });
  }
  if (!tasks.length) return Promise.resolve(null);
  return s.mutate(
    [
      ...tasks.map(
        (t): Command => ({
          type: "create_task",
          task: {
            id: t.id,
            title: t.title,
            project_id: t.project_id,
            epic_id: t.epic_id,
            status_id: t.status_id,
            rank: t.rank,
            tag_ids: t.tag_ids,
            ...(t.description && { description: t.description }),
          },
        }),
      ),
      {
        type: "update_board_elements",
        board_id: boardId,
        updates: board_elements.map((e) => ({
          id: e.id,
          changes: [{ kind: "task" as const }, { ref_id: e.ref_id ?? "" }],
        })),
      },
    ],
    { upsert: { tasks, board_elements } },
    team ? "team" : undefined,
  );
}

/** Changes elements of the open board: one gesture, one undo step. */
export function updateElements(
  store: TaskStore,
  boardId: string,
  patches: Array<{ id: string; patch: BoardElementPatch }>,
) {
  const s = store.getState();
  if (s.board?.id !== boardId) return Promise.resolve(null);
  const now = Date.now();
  const updates: Array<{ id: string; changes: ReturnType<typeof elementChanges> }> = [];
  const board_elements: BoardElement[] = [];
  for (const { id, patch } of patches) {
    const before = s.board_elements[id];
    if (!before) continue;
    const changes = elementChanges(before, patch);
    if (!changes.length) continue;
    updates.push({ id, changes });
    board_elements.push(patchElement(before, patch, now));
  }
  if (!updates.length) return Promise.resolve(null);
  return s.mutate([{ type: "update_board_elements", board_id: boardId, updates }], {
    upsert: { board_elements },
  });
}

/** Where a thread is: on an element (at a part of its box) or at a point of the board. */
export interface CommentPin {
  element_id: string | null;
  x: number | null;
  y: number | null;
}

/** Comments on the open board: a new thread, or a reply to one. Resolves to its id. */
export async function addBoardComment(
  store: TaskStore,
  boardId: string,
  where: CommentPin | { parent_id: string },
  rawBody: string,
): Promise<string | null> {
  const s = store.getState();
  const body = rawBody.trim();
  if (s.board?.id !== boardId || !body) return null;
  const now = Date.now();
  const comment: BoardComment = {
    id: uuidv7(now),
    board_id: boardId,
    element_id: null,
    x: null,
    y: null,
    parent_id: null,
    ...where,
    body,
    author_id: (s.teamIds[boardId] && s.team?.info?.me?.id) || null,
    resolved_at: null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  const { id, element_id, x, y, parent_id } = comment;
  const changes = await s.mutate(
    [
      {
        type: "create_board_comment",
        comment: { id, board_id: boardId, element_id, x, y, parent_id, body },
      },
    ],
    { upsert: { board_comments: [comment] } },
  );
  return changes ? id : null;
}

function updateBoardComment(
  store: TaskStore,
  id: string,
  change: BoardCommentChange,
  shown: Partial<BoardComment>,
) {
  const s = store.getState();
  const comment = s.board_comments[id];
  if (!comment) return Promise.resolve(null);
  return s.mutate([{ type: "update_board_comment", id, changes: [change] }], {
    upsert: { board_comments: [{ ...comment, ...shown, updated_at: Date.now() }] },
  });
}

export function editBoardComment(store: TaskStore, id: string, rawBody: string) {
  const body = rawBody.trim();
  if (!body || body === store.getState().board_comments[id]?.body) return Promise.resolve(null);
  return updateBoardComment(store, id, { body }, { body });
}

/** Resolves a thread, or opens it again. */
export function resolveThread(store: TaskStore, id: string, resolved: boolean) {
  const resolved_at = resolved ? Date.now() : null;
  return updateBoardComment(store, id, { resolved }, { resolved_at });
}

/** Deletes a comment; the first of a thread takes its replies along. */
export function deleteBoardComment(store: TaskStore, id: string) {
  const s = store.getState();
  if (!s.board_comments[id]) return Promise.resolve(null);
  return s.mutate([{ type: "delete_board_comment", id }], { remove: { board_comments: [id] } });
}

/** Removes elements of the open board; what sat in a removed frame stays where it is. */
export function deleteElements(store: TaskStore, boardId: string, ids: string[]) {
  const s = store.getState();
  const gone = new Set(ids.filter((id) => s.board_elements[id]));
  if (s.board?.id !== boardId || !gone.size) return Promise.resolve(null);
  const freed = Object.values(s.board_elements)
    .filter((e) => e.frame_id && gone.has(e.frame_id) && !gone.has(e.id))
    .map((e) => ({ ...e, frame_id: null }));
  return s.mutate([{ type: "delete_board_elements", board_id: boardId, ids: [...gone] }], {
    remove: { board_elements: [...gone] },
    upsert: { board_elements: freed },
  });
}
