// The Roadmap's "Add milestone" (ADR 056): a new task, marked as one, on its due date.
import { Diamond } from "lucide-react";
import { Popover } from "radix-ui";
import { useMemo, useState } from "react";
import { DatePicker } from "../../components/DatePicker";
import { Button, cx, INPUT, MENU, Select } from "../../components/ui";
import { createTask } from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";

/** No project, then the projects, each followed by its active epics. */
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
      ...(projectId ? [] : [{ value: "", label: "No project" }]),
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

interface Where {
  /** The project and epic on screen: where a new milestone goes unless changed. */
  projectId: string | null;
  epicId: string | null;
}

export function AddMilestoneButton(where: Where) {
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
          className={cx(MENU, "w-80 p-3")}
        >
          <AddMilestone {...where} onDone={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function AddMilestone({ projectId, epicId, onDone }: Where & { onDone(): void }) {
  const store = useTaskStore();
  const epics = useStoreState((s) => s.epics);
  const teamIds = useStoreState((s) => s.teamIds);
  const places = usePlaces(projectId);
  const [title, setTitle] = useState("");
  const [date, setDate] = useState<string | null>(null);
  const [place, setPlace] = useState(
    epicId ? `epic:${epicId}` : projectId ? `project:${projectId}` : "",
  );
  const [error, setError] = useState("");
  const ready = !!date && !!title.trim();
  const submit = async () => {
    if (!ready) return;
    // "project:<id>", "epic:<id>" (in its home project), or "" for neither.
    const epic_id = place.startsWith("epic:") ? place.slice(5) : null;
    const project_id = epic_id
      ? (epics[epic_id]?.project_id ?? null)
      : place.startsWith("project:")
        ? place.slice(8)
        : null;
    const team = teamIds[epic_id ?? project_id ?? ""] === true;
    const id = await createTask(store, {
      title,
      due_date: date,
      milestone: true,
      project_id,
      epic_id,
      ...(team && { space: "team" as const }),
    });
    if (!id) return setError(store.getState().lastError ?? "Could not create the milestone.");
    onDone();
  };
  return (
    <form
      className="flex flex-col gap-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input
        // biome-ignore lint/a11y/noAutofocus: the popover exists to type a name
        autoFocus
        aria-label="Milestone name"
        placeholder="Milestone name"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        className={INPUT}
      />
      <div className="flex items-center gap-2 text-[13px]">
        <DatePicker
          aria-label="Milestone date"
          value={date}
          onValueChange={setDate}
          placeholder="Pick a date"
        />
        <Select
          aria-label="Project or epic"
          value={place}
          onValueChange={setPlace}
          options={places}
          className="ml-auto max-w-40"
        />
      </div>
      {error && (
        <p role="alert" className="text-[12.5px] text-danger">
          {error}
        </p>
      )}
      <Button size="sm" variant="primary" type="submit" className="self-end" disabled={!ready}>
        Add milestone
      </Button>
    </form>
  );
}
