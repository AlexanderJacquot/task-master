// The selected task cards' status and assignee on a board's selection bar: they change the
// tasks themselves, so they need the store (a shared board in a browser has none).

import { DropdownMenu } from "radix-ui";
import { cx, Dot, MENU_ITEM } from "../../components/ui";
import { statusesForProject } from "../../lib/statuses";
import { isTeamTask, memberName } from "../../lib/team";
import type { BoardElement, Task } from "../../lib/types";
import { updateTasks } from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";
import { BarMenu } from "./BoardTools";

/** Status and assignee of the selected cards' tasks: they change the tasks themselves. */
export function TaskMenus({ selected, onDone }: { selected: BoardElement[]; onDone(): void }) {
  const store = useTaskStore();
  const tasks = useStoreState((s) => s.tasks);
  const teamIds = useStoreState((s) => s.teamIds);
  const members = useStoreState((s) => s.members);
  const own = useStoreState((s) => s.statuses);
  const teams = useStoreState((s) => s.team?.statuses);
  const chosen = selected.flatMap((e) =>
    e.kind === "task" && e.ref_id ? (tasks[e.ref_id] ?? []) : [],
  );
  if (!chosen.length) return null;
  const ids = [...new Set(chosen.map((t) => t.id))];
  const teamTasks = chosen.filter((t) => isTeamTask(t, teamIds));
  // The team has its own workflow (ADR 033): a mixed selection has no common one.
  const mixed = teamTasks.length > 0 && teamTasks.length < chosen.length;
  const first = chosen[0] as Task;
  // Cards of one project take its own columns; of several, the global ones, which stand for
  // each project's matching one.
  const project = chosen.every((t) => t.project_id === first.project_id) ? first.project_id : null;
  const statuses = statusesForProject((teamTasks.length > 0 && teams) || own, project);
  const same = chosen.every((t) => t.status_id === first.status_id);
  const status = same ? statuses.find((x) => x.id === first.status_id) : undefined;
  const assigned = chosen.every((t) => t.assignee_id === first.assignee_id)
    ? (first.assignee_id ?? null)
    : undefined;
  return (
    <>
      {!mixed && (
        <BarMenu
          label="Status"
          onDone={onDone}
          trigger={
            <>
              <Dot color={status?.color ?? null} />
              <span className="max-w-28 truncate text-[12.5px]">{status?.name ?? "Status"}</span>
            </>
          }
        >
          {statuses.map((x) => (
            <DropdownMenu.Item
              key={x.id}
              className={cx(MENU_ITEM, x.id === status?.id && "bg-accent/8")}
              onSelect={() => void updateTasks(store, ids, [{ status_id: x.id }])}
            >
              <Dot color={x.color} /> {x.name}
            </DropdownMenu.Item>
          ))}
        </BarMenu>
      )}
      {teamTasks.length === chosen.length && (
        <BarMenu
          label="Assignee"
          onDone={onDone}
          trigger={
            <span className="max-w-28 truncate text-[12.5px]">
              {assigned ? memberName(members, assigned) : "Assignee"}
            </span>
          }
        >
          <DropdownMenu.Item
            className={MENU_ITEM}
            onSelect={() => void updateTasks(store, ids, [{ assignee_id: null }])}
          >
            No one
          </DropdownMenu.Item>
          {Object.values(members)
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((m) => (
              <DropdownMenu.Item
                key={m.id}
                className={cx(MENU_ITEM, m.id === assigned && "bg-accent/8")}
                onSelect={() => void updateTasks(store, ids, [{ assignee_id: m.id }])}
              >
                {m.name}
              </DropdownMenu.Item>
            ))}
        </BarMenu>
      )}
    </>
  );
}

/** What the selection looks like and where it is, above it. */
