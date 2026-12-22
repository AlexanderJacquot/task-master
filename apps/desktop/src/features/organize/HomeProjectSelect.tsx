// The picker for an epic's home project: on the epic page and on the Epics page.

import { Select } from "../../components/ui";
import { ACROSS_PROJECTS } from "../../lib/epics";
import type { Epic, Project } from "../../lib/types";
import { createProject, updateEpic } from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";
import { ProjectMark } from "./ProjectMark";

/**
 * The projects that can be `epic`'s home: open projects of its own space (ADR 033: the
 * other space is another database, which cannot take it), and the home it has.
 */
export function homeChoices(
  epic: Pick<Epic, "id" | "project_id">,
  projects: Record<string, Project>,
  teamIds: Record<string, true>,
): Project[] {
  return Object.values(projects)
    .filter(
      (p) =>
        p.id === epic.project_id ||
        (p.archived_at === null && Boolean(teamIds[p.id]) === Boolean(teamIds[epic.id])),
    )
    .sort((a, b) => (a.rank < b.rank ? -1 : 1));
}

/** Sets an epic's home project; the empty choice makes it an epic across projects. */
export function HomeProjectSelect({ epic, className }: { epic: Epic; className?: string }) {
  const store = useTaskStore();
  const projects = useStoreState((s) => s.projects);
  const teamIds = useStoreState((s) => s.teamIds);
  return (
    <Select
      aria-label="Home project"
      value={epic.project_id ?? ""}
      onValueChange={(id) => void updateEpic(store, epic.id, [{ project_id: id || null }])}
      create={{
        label: "New project…",
        placeholder: "Project name",
        // In the epic's own space: it cannot have a home in the other one (ADR 033).
        onCreate: async (name) => {
          const space = teamIds[epic.id] ? "team" : undefined;
          const id = await createProject(store, name, null, space);
          if (id) void updateEpic(store, epic.id, [{ project_id: id }]);
          return id;
        },
      }}
      {...(className && { className })}
      options={[
        { value: "", label: ACROSS_PROJECTS },
        ...homeChoices(epic, projects, teamIds).map((p) => ({
          value: p.id,
          label: p.name,
          icon: <ProjectMark project={p} />,
        })),
      ]}
    />
  );
}
