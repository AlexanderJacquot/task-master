import {
  DndContext,
  type DragEndEvent,
  type DragStartEvent,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { cx, Dot, FOCUS } from "../components/ui";
import { ZoomDragOverlay } from "../components/ZoomDragOverlay";
import { CardFace, type CardLookups } from "../features/board/BoardCard";
import { useMiddleDragPan } from "../features/board/useMiddleDragPan";
import { EpicMark } from "../features/organize/EpicMark";
import { isoDate } from "../lib/dates";
import { epicFitsProject } from "../lib/epics";
import { statusesForView } from "../lib/statuses";
import type { Task } from "../lib/types";
import { childrenByParent, isAgentTask, isInProject, isOpen } from "../lib/views";
import { updateTask } from "../store/actions";
import { useStoreState, useTaskStore } from "../store/context";
import { PhaseMeta, usePhases } from "./PhaseMeta";
import { type Phase, phaseSections } from "./phases";

const NONE = "none";

/**
 * A project's epics as columns, in time order: when each runs, how far it is, and its open
 * tasks under their status. Dragging a card to another column moves it to that epic; its
 * status stays (the status board changes that).
 */
export function PhaseBoard({
  projectId,
  selectedId,
  onOpen,
}: {
  projectId: string;
  selectedId: string | null;
  onOpen(id: string): void;
}) {
  const store = useTaskStore();
  const allTasks = useStoreState((s) => s.tasks);
  const statuses = useStoreState((s) => s.statuses);
  const projects = useStoreState((s) => s.projects);
  const epics = useStoreState((s) => s.epics);
  const tags = useStoreState((s) => s.tags);
  const today = isoDate();
  const [active, setActive] = useState<Task | null>(null);
  const panRef = useMiddleDragPan<HTMLDivElement>();

  const statusMap = useMemo(() => Object.fromEntries(statuses.map((s) => [s.id, s])), [statuses]);
  const tasks = useMemo(
    () =>
      Object.values(allTasks).filter((t) => !isAgentTask(t) && isInProject(t, projectId, projects)),
    [allTasks, projectId, projects],
  );
  const shown = useMemo(() => {
    const used = new Set(tasks.map((t) => t.epic_id));
    return Object.values(epics).filter(
      (e) =>
        used.has(e.id) ||
        (e.state === "active" && e.project_id && epicFitsProject(e, projectId, projects)),
    );
  }, [epics, tasks, projectId, projects]);
  const phases = usePhases(shown);
  const children = useMemo(() => childrenByParent(Object.values(allTasks)), [allTasks]);
  const columns = useMemo(
    () => statusesForView(statuses, projectId, tasks),
    [statuses, projectId, tasks],
  );
  const lookups: CardLookups = useMemo(
    // The column says the epic already: the card leaves it out.
    () => ({ statuses, projects, epics: {}, tags, today, showProject: false }),
    [statuses, projects, tags, today],
  );
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const cardsOf = (epicId: string | null) =>
    tasks.filter((t) => t.epic_id === epicId && !(t.parent_id && allTasks[t.parent_id]));
  const face = (task: Task, extra: { overlay?: boolean; placeholder?: boolean } = {}) => {
    const kids = children.get(task.id) ?? [];
    return (
      <CardFace
        {...lookups}
        {...extra}
        task={task}
        childCount={kids.length}
        childDone={kids.filter((k) => !isOpen(k, { statuses: statusMap })).length}
        selected={task.id === selectedId}
      />
    );
  };
  const column = (phase: Phase | null) => {
    const own = cardsOf(phase?.epic.id ?? null);
    const closed = own.filter((t) => !isOpen(t, { statuses: statusMap })).length;
    return (
      <PhaseColumn key={phase?.epic.id ?? NONE} phase={phase} today={today} closed={closed}>
        {phaseSections(own, columns).map(({ status, tasks: list }) => (
          <section key={status.id} aria-label={status.name}>
            <h3 className="flex items-center gap-1.5 px-1 pt-1 pb-1.5 font-sans text-[12px] text-ink-3">
              <Dot color={status.color} className="size-1.5" />
              {status.name}
            </h3>
            <ul>
              {list.map((task) => (
                <li key={task.id}>
                  <PhaseCard task={task} onOpen={onOpen}>
                    {face(task, { placeholder: active?.id === task.id })}
                  </PhaseCard>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </PhaseColumn>
    );
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={({ active: a }: DragStartEvent) => setActive(allTasks[String(a.id)] ?? null)}
      onDragCancel={() => setActive(null)}
      onDragEnd={({ active: a, over }: DragEndEvent) => {
        setActive(null);
        const task = allTasks[String(a.id)];
        if (!over || !task) return;
        const epic_id = over.id === NONE ? null : String(over.id);
        if (epic_id !== task.epic_id) void updateTask(store, task.id, [{ epic_id }]);
      }}
    >
      <div
        ref={panRef}
        data-testid="phase-board"
        className="flex min-h-0 flex-1 gap-3.5 overflow-x-auto overscroll-x-contain px-7 pt-2 pb-4"
      >
        {phases.map(column)}
        {cardsOf(null).length > 0 && column(null)}
      </div>
      <ZoomDragOverlay>
        {active && <div className="w-64">{face(active, { overlay: true })}</div>}
      </ZoomDragOverlay>
    </DndContext>
  );
}

function PhaseColumn({
  phase,
  today,
  closed,
  children,
}: {
  phase: Phase | null;
  today: string;
  closed: number;
  children: React.ReactNode[];
}) {
  const { setNodeRef, isOver } = useDroppable({ id: phase?.epic.id ?? NONE });
  const now = !!phase?.dates && phase.dates.start <= today && today <= phase.dates.end;
  return (
    <section
      aria-label={phase?.epic.name ?? "No phase"}
      className="flex w-64 min-w-56 flex-1 flex-col"
    >
      <header className="flex h-[52px] shrink-0 flex-col justify-center gap-0.5 px-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {phase ? (
            <>
              <EpicMark epic={phase.epic} />
              <Link
                to="/epic/$epicId"
                params={{ epicId: phase.epic.id }}
                className={cx(
                  "truncate font-display text-[15px] text-rubric hover:underline",
                  FOCUS,
                )}
              >
                {phase.epic.name}
              </Link>
              {now && <span className="shrink-0 text-[12px] text-accent">Now</span>}
            </>
          ) : (
            <span className="truncate font-display text-[15px] text-ink-3">No epic</span>
          )}
        </div>
        {phase && <PhaseMeta phase={phase} />}
      </header>
      <div
        ref={setNodeRef}
        className={cx(
          "min-h-24 flex-1 overflow-y-auto rounded-[14px] border border-line bg-hover/60 p-2 clean:rounded-[10px] clean:border-transparent clean:bg-hover/80",
          isOver && "ring-2 ring-accent/60",
        )}
      >
        {children.length ? (
          children
        ) : (
          <p className="px-1 py-2 text-[12.5px] text-ink-3">Nothing open</p>
        )}
        {closed > 0 && <p className="px-1 pt-1 pb-1 text-[12.5px] text-ink-3">{closed} done</p>}
      </div>
    </section>
  );
}

function PhaseCard({
  task,
  onOpen,
  children,
}: {
  task: Task;
  onOpen(id: string): void;
  children: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef } = useDraggable({ id: task.id });
  return (
    // biome-ignore lint/a11y/useSemanticElements: the card face holds block content, as on the board
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      role="button"
      tabIndex={0}
      aria-label={task.title}
      data-testid="phase-card"
      onClick={() => onOpen(task.id)}
      onKeyDown={(e) => e.key === "Enter" && onOpen(task.id)}
      className="cursor-grab rounded-md pb-2 outline-none focus-visible:[&>div]:ring-2 focus-visible:[&>div]:ring-accent"
    >
      {children}
    </div>
  );
}
