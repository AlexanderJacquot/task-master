import { useNavigate } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, Presentation } from "lucide-react";
import { DropdownMenu, Popover } from "radix-ui";
import { useMemo, useState } from "react";
import {
  ArchiveIcon as Archive,
  UnarchiveIcon as ArchiveRestore,
  ColumnsIcon,
  FileTextIcon,
  MoreIcon as MoreHorizontal,
  DeleteIcon as Trash2,
} from "../../components/TaskIcons";
import {
  cx,
  IconButton,
  MENU,
  MENU_DANGER,
  MENU_ITEM,
  MENU_SEPARATOR,
  Select,
} from "../../components/ui";
import { boardsOf } from "../../lib/boards";
import { epicStats } from "../../lib/epics";
import { meetingsLinkedTo } from "../../lib/meetings";
import { notesForProject } from "../../lib/notes";
import type { Project } from "../../lib/types";
import { createProject, deleteProject, moveProject, updateProject } from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";
import { ReadOnly, useReadOnly } from "../../store/readOnly";
import { ProjectFolderButton } from "../agents/ProjectFolderButton";
import { BoardsSection, useNewOwnedBoard } from "../boards/BoardsSection";
import { ProjectNotes, useNewProjectNote } from "../notes/ProjectNotes";
import { RoadmapPage } from "../roadmap/RoadmapPage";
import { MeetingsSection } from "../scribe/MeetingsSection";
import { EditableTitle } from "../shell/EditableTitle";
import { ViewPage } from "../shell/ViewPage";
import { NewEpicButton } from "./NewEpic";
import { ProjectEpics, projectEpics } from "./ProjectEpics";
import { PROJECT_ENGRAVINGS, ProjectMark } from "./ProjectMark";
import { PROJECT_COLORS } from "./projectColors";

function ColorPicker({ project }: { project: Project }) {
  const store = useTaskStore();
  const setIcon = (icon: string | null) => {
    if (icon !== project.icon) void updateProject(store, project.id, [{ icon }]);
  };
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label="Project color and icon"
        title="Color and icon"
        className="flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-hover"
      >
        <ProjectMark project={project} dotClass="size-3" className="text-[0.85em]" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          className={cx(MENU, "grid min-w-0 grid-cols-5 gap-1.5 p-2.5")}
        >
          {PROJECT_COLORS.map((color) => (
            <Popover.Close
              key={color}
              aria-label={`Color ${color}`}
              onClick={() => void updateProject(store, project.id, [{ color }])}
              className={cx(
                "h-5 w-5 rounded-full",
                project.color === color && "ring-2 ring-ink ring-offset-1 ring-offset-overlay",
              )}
              style={{ background: color }}
            />
          ))}
          <Popover.Close
            onClick={() => void updateProject(store, project.id, [{ color: null }])}
            className="col-span-5 mt-1 text-xs text-ink-3 hover:underline"
          >
            No color
          </Popover.Close>
          <div className="col-span-5 my-1 h-px bg-line" />
          {PROJECT_ENGRAVINGS.map((e) => (
            <Popover.Close
              key={e.id}
              aria-label={`Engraving ${e.name}`}
              title={e.name}
              onClick={() => setIcon(e.id)}
              className={cx(
                "flex size-8 items-center justify-center rounded-md hover:bg-hover",
                project.icon === e.id && "bg-hover ring-1 ring-line-strong",
              )}
            >
              <img src={e.url} alt="" draggable={false} className="size-7 object-contain" />
            </Popover.Close>
          ))}
          {project.icon && (
            <Popover.Close
              onClick={() => setIcon(null)}
              className="col-span-5 mt-1 text-xs text-ink-3 hover:underline"
            >
              No icon (show the color dot)
            </Popover.Close>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function projectTopKey(projectId: string) {
  return `task-master.project-top-collapsed.${projectId}`;
}

function loadTopCollapsed(projectId: string): boolean {
  try {
    return localStorage.getItem(projectTopKey(projectId)) === "1";
  } catch {
    return false;
  }
}

function saveTopCollapsed(projectId: string, collapsed: boolean) {
  try {
    if (collapsed) localStorage.setItem(projectTopKey(projectId), "1");
    else localStorage.removeItem(projectTopKey(projectId));
  } catch {
    // Storage unavailable: keep the choice in memory only.
  }
}

function ProjectTopRow({ project }: { project: Project }) {
  const boards = useStoreState((s) => s.boards);
  const epics = useStoreState((s) => s.epics);
  const tasks = useStoreState((s) => s.tasks);
  const notes = useStoreState((s) => s.notes);
  const projects = useStoreState((s) => s.projects);
  const meetings = useStoreState((s) => s.meetings);
  const statuses = useStoreState((s) => s.statuses);
  const owner = useMemo(() => ({ project: project.id }), [project.id]);
  const [collapsed, setCollapsed] = useState(() => loadTopCollapsed(project.id));

  const epicCount = useMemo(() => {
    const stats = epicStats(
      Object.values(tasks),
      Object.fromEntries(statuses.map((s) => [s.id, s])),
    );
    const { home, visiting } = projectEpics(project, Object.values(epics), stats);
    return home.length + visiting.length;
  }, [epics, tasks, statuses, project]);
  const boardCount = useMemo(
    () => boardsOf(Object.values(boards), owner, epics, tasks).length,
    [boards, owner, epics, tasks],
  );
  const noteCount = useMemo(() => {
    const ids = new Set([project.id]);
    for (const p of Object.values(projects)) if (p.parent_id === project.id) ids.add(p.id);
    return notesForProject(Object.values(notes), tasks, ids, epics, meetings).length;
  }, [notes, tasks, projects, epics, meetings, project.id]);
  const meetingCount = useMemo(
    () => meetingsLinkedTo(Object.values(meetings), { project: project.id }).length,
    [meetings, project.id],
  );

  if (epicCount === 0 && boardCount === 0 && noteCount === 0 && meetingCount === 0) return null;

  const summary = [
    epicCount > 0 ? `Epics (${epicCount})` : null,
    boardCount > 0 ? `Boards (${boardCount})` : null,
    noteCount > 0 ? `Notes (${noteCount})` : null,
    meetingCount > 0 ? `Meetings (${meetingCount})` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    saveTopCollapsed(project.id, next);
  };

  return (
    <div className="px-10 pb-2">
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={toggle}
        className="mb-1 flex items-center gap-1.5 rounded-md px-1 py-0.5 text-[12.5px] text-ink-3 transition-colors hover:bg-hover hover:text-ink"
      >
        {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
        <span>{summary}</span>
      </button>
      {!collapsed && (
        <div className="flex flex-col gap-2 pt-1">
          <ProjectEpics project={project} />
          <BoardsSection owner={owner} title={project.name} />
          <ProjectNotes project={project} />
          <MeetingsSection link={{ project: project.id }} page={false} limit={3} />
        </div>
      )}
    </div>
  );
}

/** A project's tasks, with its settings in the header: name (the mark beside it picks color and icon), area, archive, delete. */
export function ProjectPage({ project }: { project: Project }) {
  const store = useTaskStore();
  const navigate = useNavigate();
  const projects = useStoreState((s) => s.projects);
  const isArea = Object.values(projects).some((p) => p.parent_id === project.id);
  // One level of areas: a project with children stays at the top; areas are top-level ones.
  const areas = Object.values(projects)
    .filter((p) => p.parent_id === null && p.id !== project.id && p.archived_at === null)
    .sort((a, b) => (a.rank < b.rank ? -1 : 1));
  const archived = project.archived_at !== null;
  const area = project.parent_id ? projects[project.parent_id] : undefined;
  const item = MENU_ITEM;
  const newNote = useNewProjectNote(project);
  const owner = useMemo(() => ({ project: project.id }), [project.id]);
  const newBoard = useNewOwnedBoard(owner, project.name);
  const readOnly = useReadOnly(project.id);

  return (
    <ViewPage
      scope={{ kind: "project", id: project.id }}
      eyebrow={area?.name}
      details={<ProjectTopRow project={project} />}
      roadmap={<RoadmapPage projectId={project.id} embedded />}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <ReadOnly when={readOnly}>
            <ColorPicker project={project} />
          </ReadOnly>
          <EditableTitle
            readOnly={readOnly}
            value={project.name}
            placeholder="Project name"
            onRename={(name) => void updateProject(store, project.id, [{ name }])}
          />
          {archived && (
            <span className="rounded-md bg-hover px-2 font-sans text-xs text-ink-2">Archived</span>
          )}
        </span>
      }
      actions={
        <>
          {!readOnly && <NewEpicButton project={project} />}
          <ProjectFolderButton projectId={project.id} />
          {!isArea && !readOnly && (
            <Select
              aria-label="Area"
              value={project.parent_id ?? ""}
              onValueChange={(id) => void moveProject(store, project.id, id || null, null, null)}
              className="h-7 text-[13px] text-ink-2"
              create={{
                label: "New area…",
                placeholder: "Area name",
                onCreate: async (name) => {
                  const id = await createProject(store, name, null);
                  if (id) void moveProject(store, project.id, id, null, null);
                  return id;
                },
              }}
              options={[
                { value: "", label: "No area" },
                ...areas.map((a) => ({
                  value: a.id,
                  label: `In ${a.name}`,
                  icon: <ProjectMark project={a} />,
                })),
              ]}
            />
          )}
          <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger asChild>
              <IconButton label="More project actions">
                <MoreHorizontal size={16} />
              </IconButton>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="end" sideOffset={6} className={cx(MENU, "min-w-44")}>
                <DropdownMenu.Item className={item} onSelect={() => void newNote()}>
                  <FileTextIcon size={14} /> New note about it
                </DropdownMenu.Item>
                {!readOnly && (
                  <>
                    <DropdownMenu.Item className={item} onSelect={() => void newBoard()}>
                      <Presentation size={14} /> New board for it
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className={item}
                      onSelect={() =>
                        void navigate({
                          to: "/settings",
                          search: { project: project.id },
                          hash: "workflow",
                        })
                      }
                    >
                      <ColumnsIcon size={14} /> Board steps…
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator className={MENU_SEPARATOR} />
                    <DropdownMenu.Item
                      className={item}
                      onSelect={() =>
                        void updateProject(store, project.id, [{ archived: !archived }])
                      }
                    >
                      {archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                      {archived ? "Unarchive" : "Archive"}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className={cx(item, MENU_DANGER)}
                      onSelect={async () => {
                        if ((await deleteProject(store, project.id)) !== null) {
                          void navigate({ to: "/inbox" });
                        }
                      }}
                    >
                      <Trash2 size={14} /> Delete project
                    </DropdownMenu.Item>
                  </>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </>
      }
    />
  );
}
