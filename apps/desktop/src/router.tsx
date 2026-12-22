import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
  redirect,
  useNavigate,
} from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { MoreIcon as MoreHorizontal } from "./components/TaskIcons";
import { IconButton } from "./components/ui";
import { AgentsPage } from "./features/agents/AgentsPage";
import { useDuplicateBoard, useFromTemplate, useSaveAsTemplate } from "./features/boards/useBoards";
import { CalendarPage } from "./features/calendar/CalendarPage";
import { LineagePage, SavedLineagePage } from "./features/lineage/LineagePage";
import { MetricsPage } from "./features/metrics/MetricsPage";
import { NotePage } from "./features/notes/NotePage";
import { EpicPage } from "./features/organize/EpicPage";
import { EpicsPage } from "./features/organize/EpicsPage";
import { ProjectPage } from "./features/organize/ProjectPage";
import { TagMenu } from "./features/organize/TagMenu";
import { RoadmapPage, SavedRoadmapPage } from "./features/roadmap/RoadmapPage";
import { MeetingPage } from "./features/scribe/MeetingPage";
import { ScribePage } from "./features/scribe/ScribePage";
import { SettingsPage } from "./features/settings/SettingsPage";
import { Layout } from "./features/shell/Layout";
import { useOpenTask } from "./features/shell/useOpenTask";
import { SavedViewPage, ViewPage } from "./features/shell/ViewPage";
import { TaskPage } from "./features/task-detail/TaskDetail";
import { TodayPage } from "./features/today/TodayPage";
import { useStoreState } from "./store/context";

// The team's screens load only on a team server (ADR 033).
const TeamPage = lazy(() => import("./features/team/TeamPage"));
// The board and its engine load when a board is opened (ADR 043).
const BoardPage = lazy(() => import("./features/boards/BoardPage"));

export type AppSearch = { task?: string; plan?: "1"; focus?: "description" };

const rootRoute = createRootRoute({
  component: Layout,
  // The detail panel is driven by ?task=<id> on every view.
  validateSearch: (search: Record<string, unknown>): AppSearch => ({
    ...(typeof search.task === "string" && { task: search.task }),
    // Opens the "Plan my day" picker on the Today view.
    ...((search.plan === "1" || search.plan === 1) && { plan: "1" as const }),
    // The task page opens with the cursor in the description (a task just created).
    ...(search.focus === "description" && { focus: "description" as const }),
  }),
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/inbox" });
  },
});

const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "inbox",
  component: () => <ViewPage scope={{ kind: "inbox" }} title="Inbox" />,
});

const todayRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "today",
  component: TodayPage,
});

const calendarRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "calendar",
  component: CalendarPage,
});

const allRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "all",
  component: () => <ViewPage scope={{ kind: "all" }} title="All tasks" todayPanel />,
});

const lineageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "lineage",
  // ?around=<task id> opens on one task's lineage (a task's "Lineage" button).
  validateSearch: (search: Record<string, unknown>): { around?: string } => ({
    ...(typeof search.around === "string" && { around: search.around }),
  }),
  component: function LineageView() {
    const { around } = lineageRoute.useSearch();
    // Remount per task so the selection and the fitted view start from it.
    return <LineagePage key={around ?? ""} {...(around && { around })} />;
  },
});

const roadmapRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "roadmap",
  // ?epic=<epic id> opens that epic's task timeline (an epic on the roadmap, or its page).
  validateSearch: (search: Record<string, unknown>): { epic?: string } => ({
    ...(typeof search.epic === "string" && search.epic && { epic: search.epic }),
  }),
  component: function RoadmapView() {
    const { epic } = roadmapRoute.useSearch();
    return <RoadmapPage key={epic ?? ""} {...(epic && { epic })} />;
  },
});

const agentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "agents",
  component: AgentsPage,
});

const scribeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "scribe",
  component: ScribePage,
});

const meetingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "meeting/$meetingId",
  // ?line=<segment id> opens on a transcript line (a search result).
  validateSearch: (search: Record<string, unknown>): { line?: string } => ({
    ...(typeof search.line === "string" && { line: search.line }),
  }),
  component: function MeetingView() {
    const { meetingId } = meetingRoute.useParams();
    const { line } = meetingRoute.useSearch();
    return <MeetingPage key={meetingId} meetingId={meetingId} {...(line && { line })} />;
  },
});

const noteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "note/$noteId",
  component: function NoteView() {
    const { noteId } = noteRoute.useParams();
    return <NotePage key={noteId} noteId={noteId} />;
  },
});

const boardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "board/$boardId",
  // ?element=<element id> opens on that element (a search result), ?thread=<comment id> on that
  // thread (a notice).
  validateSearch: (search: Record<string, unknown>): { element?: string; thread?: string } => ({
    ...(typeof search.element === "string" && search.element && { element: search.element }),
    ...(typeof search.thread === "string" && search.thread && { thread: search.thread }),
  }),
  component: function BoardRouteView() {
    const { boardId } = boardRoute.useParams();
    const { element, thread } = boardRoute.useSearch();
    const duplicate = useDuplicateBoard();
    const saveAsTemplate = useSaveAsTemplate();
    const fromTemplate = useFromTemplate();
    const openTask = useOpenTask();
    const navigate = useNavigate();
    return (
      <Suspense fallback={null}>
        <BoardPage
          key={boardId}
          boardId={boardId}
          {...(element && { element })}
          {...(thread && { thread })}
          nav={{
            duplicate: () => void duplicate(boardId),
            saveAsTemplate: () => void saveAsTemplate(boardId),
            useTemplate: () => void fromTemplate(boardId),
            openTask,
            openNote: (noteId) =>
              void navigate({ to: "/note/$noteId", params: { noteId }, search: {} }),
            openProject: (projectId) =>
              void navigate({ to: "/project/$projectId", params: { projectId }, search: {} }),
            openEpic: (epicId) =>
              void navigate({ to: "/epic/$epicId", params: { epicId }, search: {} }),
          }}
        />
      </Suspense>
    );
  },
});

const metricsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "metrics",
  // ?project=<project id | "inbox"> focuses one project's stats (a project's ⋯ → Metrics).
  validateSearch: (search: Record<string, unknown>): { project?: string } => ({
    ...(typeof search.project === "string" && search.project && { project: search.project }),
  }),
  component: function MetricsView() {
    const { project } = metricsRoute.useSearch();
    const navigate = useNavigate();
    return (
      <MetricsPage
        project={project ?? ""}
        onProject={(id) =>
          void navigate({ to: "/metrics", search: id ? { project: id } : {}, replace: true })
        }
      />
    );
  },
});

const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "project/$projectId",
  component: function ProjectView() {
    const { projectId } = projectRoute.useParams();
    const project = useStoreState((s) => s.projects[projectId]);
    if (!project) return <Missing what="Project" />;
    return <ProjectPage key={projectId} project={project} />;
  },
});

const epicsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "epics",
  component: EpicsPage,
});

const epicRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "epic/$epicId",
  component: function EpicView() {
    const { epicId } = epicRoute.useParams();
    const epic = useStoreState((s) => s.epics[epicId]);
    if (!epic) return <Missing what="Epic" />;
    return <EpicPage key={epicId} epic={epic} />;
  },
});

const tagRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "tag/$tagId",
  component: function TagView() {
    const { tagId } = tagRoute.useParams();
    const tag = useStoreState((s) => s.tags[tagId]);
    if (!tag) return <Missing what="Tag" />;
    return (
      <ViewPage
        key={tagId}
        scope={{ kind: "tag", id: tagId }}
        title={`#${tag.name}`}
        actions={
          <TagMenu
            tag={tag}
            align="end"
            trigger={
              <IconButton label="More tag actions">
                <MoreHorizontal size={16} />
              </IconButton>
            }
          />
        }
      />
    );
  },
});

const savedViewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "view/$viewId",
  component: function SavedView() {
    const { viewId } = savedViewRoute.useParams();
    const view = useStoreState((s) => s.views[viewId]);
    if (!view) return <Missing what="View" />;
    // Remount when the stored view changes (save, rename, undo) so the draft starts from it.
    const key = `${view.id}:${view.updated_at}`;
    if (view.spec.lineage) return <SavedLineagePage key={key} view={view} />;
    if (view.spec.roadmap) return <SavedRoadmapPage key={key} view={view} />;
    return <SavedViewPage key={key} view={view} />;
  },
});

const taskRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "task/$taskId",
  component: function TaskView() {
    const { taskId } = taskRoute.useParams();
    const { focus } = taskRoute.useSearch();
    return <TaskPage key={taskId} taskId={taskId} focusDescription={focus === "description"} />;
  },
});

const teamRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "team",
  component: () => (
    <Suspense fallback={null}>
      <TeamPage />
    </Suspense>
  ),
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "settings",
  validateSearch: (search: Record<string, unknown>): { project?: string } => ({
    ...(typeof search.project === "string" && search.project && { project: search.project }),
  }),
  component: SettingsPage,
});

function Missing({ what }: { what: string }) {
  return <p className="p-8 text-ink-3">{what} not found. It may have been deleted.</p>;
}

const routeTree = rootRoute.addChildren([
  indexRoute,
  inboxRoute,
  todayRoute,
  calendarRoute,
  metricsRoute,
  lineageRoute,
  roadmapRoute,
  agentsRoute,
  scribeRoute,
  meetingRoute,
  noteRoute,
  boardRoute,
  allRoute,
  projectRoute,
  epicsRoute,
  epicRoute,
  tagRoute,
  savedViewRoute,
  taskRoute,
  teamRoute,
  settingsRoute,
]);

export function createAppRouter(history?: RouterHistory) {
  // Hash history: the Tauri webview serves one file, so reloads must not hit the server path.
  return createRouter({ routeTree, history: history ?? createHashHistory() });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
