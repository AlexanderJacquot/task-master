// The board (plan section 6): a pure function of the store's entities + a view spec, like the
// list rows. Columns are statuses in workflow order, cards keep their manual rank order, and
// optional swimlanes split every column by project, epic, priority or assignee. A lane whose
// cards are all done or cancelled (a finished epic) is hidden unless the view shows closed
// lanes.

import { rankBetween } from "./rank";
import { memberColor } from "./team";
import type {
  Epic,
  Member,
  Priority,
  Project,
  Status,
  Swimlane,
  Task,
  TaskChange,
  ViewSpec,
} from "./types";
import {
  childrenByParent,
  comparator,
  compareRank,
  isOpen,
  matchesQuery,
  type ViewContext,
} from "./views";

export type { Swimlane };

/**
 * The spec fields a board uses. `show_subtasks` shows subtasks as their own cards (hidden
 * by default when their parent is on the board). A status filter limits the columns.
 * `show_closed_lanes` keeps swimlanes with no open card.
 */
export type BoardQuery = Pick<
  ViewSpec,
  | "scope"
  | "filter"
  | "swimlane"
  | "sort"
  | "show_subtasks"
  | "show_cancelled"
  | "show_agent_tasks"
  | "show_closed_lanes"
>;

export interface Card {
  task: Task;
  /** Subtask progress over all live children. */
  childCount: number;
  childDone: number;
}

export interface Column {
  status: Status;
  /** Cards in the column over every lane. */
  count: number;
  overLimit: boolean;
}

export interface Lane {
  /**
   * Stable id: `all`, or `project:<id|none>`, `epic:<id|none>`, `priority:<value>`,
   * `assignee:<id|none>`.
   */
  key: string;
  label: string;
  color: string | null;
  /** What a card dropped into this lane takes (none for the single `all` lane). */
  changes: TaskChange[];
  /** Cards per status id, in rank order. */
  cells: Record<string, Card[]>;
}

export interface Board {
  columns: Column[];
  lanes: Lane[];
  /**
   * Cards sit in their drag order (rank). False under another sort, which places them: a
   * drag then only moves a card to another column or lane, and ranks stay as they are.
   */
  ranked: boolean;
}

export interface BoardLookups {
  projects: Record<string, Project>;
  epics: Record<string, Epic>;
  /** The team's members, for lanes by assignee. */
  members?: Record<string, Member>;
  /** The signed-in member: their lane comes first. */
  me?: string | null;
}

const PRIORITY_LANES: Array<{ value: Priority; label: string }> = [
  { value: "urgent", label: "Urgent" },
  { value: "high", label: "High" },
  { value: "normal", label: "Normal" },
  { value: "low", label: "Low" },
];

interface LaneSpec {
  key: string;
  label: string;
  color: string | null;
  changes: TaskChange[];
  order: string;
}

function laneOf(task: Task, swimlane: Swimlane, lookups: BoardLookups): LaneSpec {
  switch (swimlane) {
    case "none":
      return { key: "all", label: "", color: null, changes: [], order: "" };
    case "project": {
      const project = task.project_id ? lookups.projects[task.project_id] : undefined;
      if (!project) {
        return {
          key: "project:none",
          label: "No project",
          color: null,
          changes: [{ project_id: null }],
          order: "￿",
        };
      }
      return {
        key: `project:${project.id}`,
        label: project.name,
        color: project.color,
        changes: [{ project_id: project.id }],
        order: project.rank,
      };
    }
    case "epic": {
      const epic = task.epic_id ? lookups.epics[task.epic_id] : undefined;
      if (!epic) {
        return {
          key: "epic:none",
          label: "No epic",
          color: null,
          changes: [{ epic_id: null }],
          order: "￿",
        };
      }
      return {
        key: `epic:${epic.id}`,
        label: epic.name,
        color: null,
        changes: [{ epic_id: epic.id }],
        order: epic.rank,
      };
    }
    case "priority": {
      const index = PRIORITY_LANES.findIndex((p) => p.value === task.priority);
      const lane = PRIORITY_LANES[index] ?? { value: task.priority, label: task.priority };
      return {
        key: `priority:${lane.value}`,
        label: lane.label,
        color: null,
        changes: [{ priority: lane.value }],
        order: String(index),
      };
    }
    case "assignee": {
      const id = task.assignee_id ?? null;
      if (!id) {
        return {
          key: "assignee:none",
          label: "Unassigned",
          color: null,
          changes: [{ assignee_id: null }],
          order: "￿",
        };
      }
      const member = lookups.members?.[id];
      return {
        key: `assignee:${id}`,
        label: member?.name ?? "Former member",
        color: memberColor(member ?? { id, color: null }),
        changes: [{ assignee_id: id }],
        // You first, then people by name (ties break on the label), then former members.
        order: id === lookups.me ? "0" : member ? "1" : "2",
      };
    }
  }
}

export interface LaneFields {
  project_id?: string | null;
  epic_id?: string | null;
  priority?: Priority;
  assignee_id?: string | null;
}

/** What a new task added from a lane's header takes, so it lands in that lane. */
export function laneFields(lane: Lane): LaneFields {
  const fields: LaneFields = {};
  for (const change of lane.changes) {
    if ("project_id" in change) fields.project_id = change.project_id ?? null;
    if ("epic_id" in change) fields.epic_id = change.epic_id ?? null;
    if ("priority" in change && change.priority) fields.priority = change.priority;
    if ("assignee_id" in change) fields.assignee_id = change.assignee_id ?? null;
  }
  return fields;
}

export function buildBoard(
  tasks: Iterable<Task>,
  query: BoardQuery,
  ctx: ViewContext,
  statuses: Status[],
  lookups: BoardLookups,
): Board {
  const all = Array.from(tasks);
  const children = childrenByParent(all);
  // Unlike the list, a card dropped on Done in the Inbox or Today stays for the day.
  const visible = new Set(
    all
      .filter((t) =>
        matchesQuery(query, t, ctx, {
          keepClosedToday: true,
          showAgentTasks: query.show_agent_tasks,
        }),
      )
      .map((t) => t.id),
  );
  const { status_ids } = query.filter;
  const shownStatuses = statuses.filter(
    (s) =>
      (s.category !== "cancelled" || query.show_cancelled || status_ids.includes(s.id)) &&
      (!status_ids.length || status_ids.includes(s.id)),
  );
  const shownStatusIds = new Set(shownStatuses.map((s) => s.id));

  const lanes = new Map<string, LaneSpec & { cells: Record<string, Card[]> }>();
  for (const task of all) {
    if (!visible.has(task.id) || !shownStatusIds.has(task.status_id)) continue;
    const parentShown = task.parent_id !== null && visible.has(task.parent_id);
    if (parentShown && !query.show_subtasks) continue;
    const spec = laneOf(task, query.swimlane, lookups);
    let lane = lanes.get(spec.key);
    if (!lane) {
      lane = { ...spec, cells: {} };
      lanes.set(spec.key, lane);
    }
    const kids = children.get(task.id) ?? [];
    const card: Card = {
      task,
      childCount: kids.length,
      childDone: kids.filter((k) => !isOpen(k, ctx)).length,
    };
    const cell = lane.cells[task.status_id];
    if (cell) cell.push(card);
    else lane.cells[task.status_id] = [card];
  }

  // Lanes with no open card go, unless asked for or only closed columns are shown (the
  // board would be empty).
  const hideClosed =
    query.swimlane !== "none" &&
    !query.show_closed_lanes &&
    shownStatuses.some((s) => s.category !== "done" && s.category !== "cancelled");
  if (hideClosed) {
    for (const [key, lane] of lanes) {
      const open = Object.values(lane.cells).some((cell) => cell.some((c) => isOpen(c.task, ctx)));
      if (!open) lanes.delete(key);
    }
  }
  const counts = new Map<string, number>();
  for (const lane of lanes.values()) {
    for (const [statusId, cell] of Object.entries(lane.cells)) {
      counts.set(statusId, (counts.get(statusId) ?? 0) + cell.length);
    }
  }

  // Manual (and the smart order, which a board has no use for) is the drag order.
  const ranked = query.sort === "default" || query.sort === "manual";
  const byCard = ranked ? compareRank : comparator(query.sort, ctx);
  for (const lane of lanes.values()) {
    for (const cell of Object.values(lane.cells)) cell.sort((a, b) => byCard(a.task, b.task));
  }
  const ordered = Array.from(lanes.values()).sort((a, b) =>
    a.order < b.order ? -1 : a.order > b.order ? 1 : a.label.localeCompare(b.label),
  );
  if (ordered.length === 0) {
    ordered.push({ key: "all", label: "", color: null, changes: [], order: "", cells: {} });
  }

  return {
    columns: shownStatuses.map((status) => {
      const count = counts.get(status.id) ?? 0;
      return {
        status,
        count,
        overLimit: status.wip_limit !== null && count > status.wip_limit,
      };
    }),
    lanes: ordered.map(({ order: _order, ...lane }) => lane),
    ranked,
  };
}

/**
 * New ranks after dropping `moved` (one card, or several dragged together) so that a cell
 * reads `order` (ids, top to bottom, the moved cards included; several cards must sit next
 * to each other). Usually new keys between the new neighbours only. When those neighbours
 * share a rank (or are out of order), the cards below the drop that are not above the card
 * before it get new keys too, between that card and the next higher rank, so the drop still
 * lands where it was shown. The rest keep theirs: `order` may be only the cards a filter
 * shows, and renumbering it from scratch would collide with the hidden ones. Returns only
 * the ranks that change.
 */
export function ranksForDrop(
  order: string[],
  moved: string | readonly string[],
  ranks: Record<string, string>,
): Record<string, string> {
  const movedSet = new Set(typeof moved === "string" ? [moved] : moved);
  const at = order.findIndex((id) => movedSet.has(id));
  const block = at < 0 ? [] : order.slice(at, at + movedSet.size);
  if (block.length !== movedSet.size || block.some((id) => !movedSet.has(id))) {
    throw new Error(`cards ${[...movedSet].join(", ")} are not together in the drop order`);
  }
  const before = at > 0 ? ranks[order[at - 1] as string] : undefined;
  const next = at + block.length;
  const after = next < order.length ? ranks[order[next] as string] : undefined;
  const out: Record<string, string> = {};
  if (before === undefined || after === undefined || before < after) {
    let prev = before ?? null;
    for (const id of block) {
      prev = rankBetween(prev, after ?? null);
      out[id] = prev;
    }
    return out;
  }
  let end = next;
  while (end < order.length && (ranks[order[end] as string] as string) <= before) end += 1;
  const upper = end < order.length ? (ranks[order[end] as string] as string) : null;
  let prev = before;
  for (const id of order.slice(at, end)) {
    prev = rankBetween(prev, upper);
    out[id] = prev;
  }
  return out;
}

/** The status a keyboard move (`Alt+←/→`) lands in, or null at the board's edge. */
export function adjacentStatus(columns: Column[], statusId: string, step: -1 | 1): string | null {
  const index = columns.findIndex((c) => c.status.id === statusId);
  if (index < 0) return null;
  return columns[index + step]?.status.id ?? null;
}
