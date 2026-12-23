// Adding a milestone from the roadmap, and what a click on one opens.
import { Diamond } from "lucide-react";
import { Popover } from "radix-ui";
import { useMemo, useState } from "react";
import { DatePicker } from "../components/DatePicker";
import { ExternalIcon } from "../components/TaskIcons";
import { Button, cx, FOCUS, INPUT, InlineInput, MENU, Select } from "../components/ui";
import { PickerBody } from "../features/task-detail/TaskPicker";
import type { Task } from "../lib/types";
import { isAgentTask } from "../lib/views";
import { createTask, updateTask } from "../store/actions";
import { useStoreState, useTaskStore } from "../store/context";
import type { Landmark } from "./landmarks";
import {
  addPlain,
  addTicket,
  allMilestones,
  placeOf,
  removeMilestone,
  updatePlain,
  useMilestones,
} from "./milestones";

/** Projects, each followed by its active epics; "" stands for all of them. */
function usePlaces(projectId: string | null) {
  const projects = useStoreState((s) => s.projects);
  const epics = useStoreState((s) => s.epics);
  return useMemo(() => {
    const byRank = <T extends { rank: string }>(a: T, b: T) => (a.rank < b.rank ? -1 : 1);
    const active = Object.values(epics)
      .filter((e) => e.state === "active")
      .sort(byRank);
    const shown = Object.values(projects)
      .filter((p) => p.archived_at === null && (!projectId || p.id === projectId))
      .sort(byRank);
    return [
      ...(projectId ? [] : [{ value: "", label: "All projects" }]),
      ...shown.flatMap((p) => [
        { value: `project:${p.id}`, label: p.name },
        ...active
          .filter((e) => e.project_id === p.id)
          .map((e) => ({ value: `epic:${e.id}`, label: `${p.name} / ${e.name}` })),
      ]),
      ...active
        .filter((e) => !e.project_id && !projectId)
        .map((e) => ({ value: `epic:${e.id}`, label: e.name })),
    ];
  }, [projects, epics, projectId]);
}

type Step = "plain" | "ticket" | "new-ticket";

/**
 * The roadmap's "Add milestone": a plain one (a name and a date), or a ticket (a task there
 * is, or a new one). It starts in the project or epic on screen.
 */
export function AddMilestoneButton({
  projectId,
  epicId,
}: {
  projectId: string | null;
  epicId: string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button size="sm">
          <Diamond size={13} />
          Add milestone
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label="Add a milestone"
          className={cx(MENU, "flex w-80 flex-col gap-3 p-3")}
        >
          <AddMilestone projectId={projectId} epicId={epicId} onDone={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function AddMilestone({
  projectId,
  epicId,
  onDone,
}: {
  projectId: string | null;
  epicId: string | null;
  onDone(): void;
}) {
  const store = useTaskStore();
  const epics = useStoreState((s) => s.epics);
  const places = usePlaces(projectId);
  const [step, setStep] = useState<Step>("plain");
  const [title, setTitle] = useState("");
  const [date, setDate] = useState<string | null>(null);
  const [place, setPlace] = useState(
    epicId ? `epic:${epicId}` : projectId ? `project:${projectId}` : "",
  );
  /** A task picked without a due date: a milestone needs one. */
  const [undated, setUndated] = useState<Task | null>(null);
  const [error, setError] = useState("");

  const candidates = () => {
    const { tasks, statuses } = store.getState();
    const open = new Set(
      statuses.filter((s) => s.category !== "done" && s.category !== "cancelled").map((s) => s.id),
    );
    const marked = new Set(allMilestones().map((m) => m.task_id));
    return Object.values(tasks).filter(
      (t) =>
        open.has(t.status_id) &&
        !isAgentTask(t) &&
        !marked.has(t.id) &&
        (!projectId || t.project_id === projectId) &&
        (!epicId || t.epic_id === epicId),
    );
  };
  const pick = (task: Task) => {
    if (!task.due_date) {
      setUndated(task);
      return;
    }
    addTicket(task.id);
    onDone();
  };
  const ready = !!date && (undated ? true : !!title.trim());
  const submit = async () => {
    if (!date || !ready) return;
    if (undated) {
      if (!(await updateTask(store, undated.id, [{ due_date: date }])))
        return setError("Could not set the due date.");
      addTicket(undated.id);
    } else if (step === "plain") {
      addPlain({ title: title.trim(), date, ...placeOf(place, epics) });
    } else {
      const id = await createTask(store, { title, due_date: date, ...placeOf(place, epics) });
      if (!id) return setError("Could not create the ticket.");
      addTicket(id);
    }
    onDone();
  };
  const tab = (value: Step, label: string) => {
    const on = value === "plain" ? step === "plain" : step !== "plain";
    return (
      <button
        type="button"
        aria-pressed={on}
        onClick={() => {
          setStep(value);
          setUndated(null);
          setError("");
        }}
        className={cx(
          "flex-1 rounded-[7px] px-3 py-1 transition-colors",
          FOCUS,
          on ? "bg-selected text-ink shadow-sm" : "text-ink-2 hover:text-ink",
        )}
      >
        {label}
      </button>
    );
  };

  return (
    <>
      <fieldset aria-label="Kind" className="flex rounded-[9px] bg-hover p-0.5 text-[13px]">
        {tab("plain", "Milestone")}
        {tab("ticket", "Ticket")}
      </fieldset>
      {step === "ticket" && !undated ? (
        <div>
          <PickerBody
            key={step}
            label="Ticket to mark as a milestone"
            candidates={candidates}
            onPick={pick}
          />
          <button
            type="button"
            onClick={() => setStep("new-ticket")}
            className={cx(
              "mt-1 w-full rounded-md px-2.5 py-1.5 text-left text-[13px] text-accent hover:bg-hover",
              FOCUS,
            )}
          >
            New ticket…
          </button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {undated ? (
            <p className="text-[13px] text-ink">
              “{undated.title}” has no due date. Pick the milestone's:
            </p>
          ) : (
            <input
              key={step}
              // biome-ignore lint/a11y/noAutofocus: the popover exists to type a name
              autoFocus
              aria-label={step === "plain" ? "Milestone name" : "Ticket title"}
              placeholder={step === "plain" ? "Milestone name" : "Ticket title"}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className={INPUT}
            />
          )}
          <div className="flex items-center gap-2 text-[13px]">
            <DatePicker
              aria-label="Milestone date"
              value={date}
              onValueChange={setDate}
              placeholder="Pick a date"
            />
            {!undated && (
              <Select
                aria-label="Belongs to"
                value={place}
                onValueChange={setPlace}
                options={places}
                className="ml-auto max-w-40"
              />
            )}
          </div>
          {error && (
            <p role="alert" className="text-[12.5px] text-danger">
              {error}
            </p>
          )}
          <Button size="sm" variant="primary" type="submit" className="self-end" disabled={!ready}>
            {step === "new-ticket" ? "Create ticket" : "Add milestone"}
          </Button>
        </form>
      )}
    </>
  );
}

/** What was clicked, and where the popover goes. */
export interface OpenMark {
  mark: Landmark;
  rect: DOMRect;
}

/** A milestone's popover: a plain one is edited here, a ticket opens its task. */
export function MilestonePopover({
  open,
  onClose,
  onOpenTask,
}: {
  open: OpenMark | null;
  onClose(): void;
  onOpenTask(id: string): void;
}) {
  const milestone = useMilestones().find((m) => m.id === open?.mark.milestoneId);
  if (!open || !milestone) return null;
  const { mark, rect } = open;
  return (
    <Popover.Root open onOpenChange={(next) => !next && onClose()}>
      <Popover.Anchor virtualRef={{ current: { getBoundingClientRect: () => rect } }} />
      <Popover.Portal>
        <Popover.Content
          key={milestone.id}
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label={`Milestone ${mark.title}`}
          className={cx(MENU, "flex w-72 flex-col gap-2.5 p-3 text-[13px]")}
        >
          {milestone.task_id === null ? (
            <>
              <InlineInput
                initial={milestone.title}
                placeholder="Milestone name"
                onCommit={(title) => {
                  if (title.trim()) updatePlain(milestone.id, { title: title.trim() });
                }}
              />
              <div className="flex items-center justify-between gap-2">
                <DatePicker
                  aria-label="Milestone date"
                  value={milestone.date}
                  onValueChange={(date) => date && updatePlain(milestone.id, { date })}
                />
                <label className="flex items-center gap-2 text-ink-2">
                  <input
                    type="checkbox"
                    className="accent-accent"
                    checked={milestone.done}
                    onChange={(e) => updatePlain(milestone.id, { done: e.target.checked })}
                  />
                  Reached
                </label>
              </div>
            </>
          ) : (
            <>
              <p className="font-medium text-ink">{mark.title}</p>
              <Button
                size="sm"
                onClick={() => {
                  onClose();
                  onOpenTask(milestone.task_id);
                }}
              >
                <ExternalIcon size={14} /> Open ticket
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="self-start"
            title={milestone.task_id ? "The ticket stays, as an ordinary one" : undefined}
            onClick={() => {
              removeMilestone(milestone.id);
              onClose();
            }}
          >
            {milestone.task_id ? "Not a milestone any more" : "Delete milestone"}
          </Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
