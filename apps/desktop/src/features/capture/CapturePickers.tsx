// The project and epic of the task being captured, picked by hand instead of typed as
// markers. A marker in the line wins and locks its pill.

import { LozengeIcon as Diamond } from "../../components/TaskIcons";
import { epicsForProject } from "../../lib/epics";
import { epicBesideTyped } from "../../lib/newTaskPlace";
import type { Capture, Project } from "../../lib/types";
import { createProject, type NewTaskInput } from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";
import { useViewer } from "../../store/readOnly";
import { EpicMark } from "../organize/EpicMark";
import { ProjectMark } from "../organize/ProjectMark";
import { ContainerPicker } from "./ContainerPicker";

/** What was picked by hand; an absent field follows the line, then the view's defaults. */
export interface CapturePick {
  /** null: the Inbox. */
  project?: { id: string; name: string } | null;
  /** null: no epic. Without an id: an epic to create with the task. */
  epic?: { id: string | null; name: string } | null;
}

/** The line as it will be saved: its own markers, else what was picked. */
export function withPick(capture: Capture, pick: CapturePick): Capture {
  return {
    ...capture,
    project: capture.project ?? pick.project ?? null,
    epic: capture.epic ?? pick.epic ?? null,
  };
}

/** The view's defaults with those that were picked away (the Inbox, no epic) taken out. */
export function defaultsWithPick(
  defaults: Omit<NewTaskInput, "title"> | undefined,
  pick: CapturePick,
): Omit<NewTaskInput, "title"> {
  return {
    ...defaults,
    ...(pick.project === null && { project_id: null }),
    ...(pick.epic === null && { epic_id: null }),
  };
}

/** Live projects in the sidebar's order, an area's own after it ("Area / Project"). */
function projectTree(projects: Project[]): Array<{ project: Project; label: string }> {
  const byRank = (a: Project, b: Project) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0);
  const live = projects.filter((p) => p.deleted_at === null && p.archived_at === null);
  const ids = new Set(live.map((p) => p.id));
  return live
    .filter((p) => p.parent_id === null || !ids.has(p.parent_id))
    .sort(byRank)
    .flatMap((area) => [
      { project: area, label: area.name },
      ...live
        .filter((p) => p.parent_id === area.id)
        .sort(byRank)
        .map((p) => ({ project: p, label: `${area.name} / ${p.name}` })),
    ]);
}

export function CapturePickers({
  capture,
  defaults,
  pick,
  onPick,
  onClosed,
  beside,
}: {
  capture: Capture | null;
  defaults?: Omit<NewTaskInput, "title">;
  pick: CapturePick;
  onPick(pick: CapturePick): void;
  /** A list closed: takes the focus back to the line. */
  onClosed(): void;
  /** The lists open beside their pills (`ContainerPicker`). */
  beside?: boolean;
}) {
  const store = useTaskStore();
  const projects = useStoreState((s) => s.projects);
  const epics = useStoreState((s) => s.epics);
  const teamIds = useStoreState((s) => s.teamIds);
  // A viewer adds nothing to the team (ADR 048).
  const viewer = useViewer();

  const typedProject = capture?.project ?? null;
  const typedEpic = capture?.epic ?? null;
  const projectId = typedProject
    ? typedProject.id
    : pick.project !== undefined
      ? (pick.project?.id ?? null)
      : (defaults?.project_id ?? null);
  const project = projectId ? projects[projectId] : undefined;
  const epicId = typedEpic
    ? typedEpic.id
    : pick.epic !== undefined
      ? (pick.epic?.id ?? null)
      : epicBesideTyped(defaults, typedProject, { epics });
  const epic = epicId ? epics[epicId] : undefined;
  const epicName = typedEpic?.name ?? pick.epic?.name ?? epic?.name;

  // A task lives in one space (ADR 033): a project's epics are those of its space. Without
  // a project, a team epic with a home brings its project along (below).
  const team = projectId ? teamIds[projectId] === true : defaults?.space === "team";
  const active = Object.values(epics)
    .filter((e) => e.deleted_at === null && (e.state === "active" || e.id === epicId))
    .filter((e) => (teamIds[e.id] === true) === team || (!projectId && e.project_id !== null))
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
  // A project about to be created has no epics of its own yet.
  const fitting = epicsForProject(active, projectId, projects, epicId).filter(
    (e) => !(typedProject && !typedProject.id) || e.project_id === null,
  );

  const pickProject = (id: string) => {
    const next = id ? projects[id] : undefined;
    const before = pick.epic?.id ? epics[pick.epic.id] : undefined;
    const keepsEpic =
      !before ||
      ((teamIds[before.id] === true) === (next ? teamIds[next.id] === true : team) &&
        epicsForProject([before], id || null, projects).length > 0);
    const defaultEpic = pick.epic === undefined ? defaults?.epic_id : undefined;
    const keepsDefault =
      !defaultEpic ||
      !epics[defaultEpic] ||
      ((teamIds[defaultEpic] === true) === (next ? teamIds[next.id] === true : team) &&
        epicsForProject([epics[defaultEpic]], id || null, projects).length > 0);
    onPick({
      ...pick,
      project: next ? { id: next.id, name: next.name } : null,
      // An epic of another project does not follow.
      ...((!keepsEpic || !keepsDefault) && { epic: null }),
    });
  };

  const pickEpic = (id: string) => {
    const next = id ? epics[id] : undefined;
    if (!next) return onPick({ ...pick, epic: null });
    // In no project yet: the epic's home is where its task goes.
    const home = !projectId && !typedProject && next.project_id && projects[next.project_id];
    onPick({
      ...pick,
      epic: { id: next.id, name: next.name },
      ...(home && { project: { id: home.id, name: home.name } }),
    });
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <ContainerPicker
        label="Project"
        shown={typedProject?.name ?? project?.name ?? "Inbox"}
        icon={project && <ProjectMark project={project} />}
        set={Boolean(typedProject ?? project)}
        value={projectId ?? ""}
        disabledReason={typedProject ? `Set by @${typedProject.name} in the line` : undefined}
        onPick={pickProject}
        onCreate={async (name) => {
          const id = await createProject(store, name, null, defaults?.space);
          if (id) onPick({ ...pick, project: { id, name }, epic: null });
        }}
        onClosed={onClosed}
        beside={beside}
        options={[
          ...(defaults?.space === "team" ? [] : [{ id: "", label: "Inbox" }]),
          ...projectTree(Object.values(projects))
            .filter((o) => defaults?.space !== "team" || teamIds[o.project.id])
            .filter((o) => !viewer || !teamIds[o.project.id])
            .map(({ project: p, label }) => ({
              id: p.id,
              label,
              icon: <ProjectMark project={p} />,
            })),
        ]}
      />
      <ContainerPicker
        label="Epic"
        shown={epicName ? (epicId ? epicName : `${epicName} (new)`) : "No epic"}
        icon={epic ? <EpicMark epic={epic} size={12} /> : <Diamond size={11} />}
        set={Boolean(epicName)}
        value={epicId ?? (epicName ? "new" : "")}
        disabledReason={typedEpic ? `Set by +epic:${typedEpic.name} in the line` : undefined}
        onPick={pickEpic}
        onClosed={onClosed}
        beside={beside}
        onCreate={(name) => onPick({ ...pick, epic: { id: null, name } })}
        options={[
          { id: "", label: "No epic" },
          ...fitting.map((e) => ({ id: e.id, label: e.name, icon: <EpicMark epic={e} /> })),
        ]}
      />
    </div>
  );
}
