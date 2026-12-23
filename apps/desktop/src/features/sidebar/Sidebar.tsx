import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  FolderPlus,
  Keyboard,
  NotebookPen,
  PanelLeftClose,
  PanelLeftOpen,
  Presentation,
  Users,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import {
  Fragment,
  type MouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { NO_ROW_DRAG, SortableList } from "../../components/SortableList";
import {
  ArchiveIcon as Archive,
  UnarchiveIcon as ArchiveRestore,
  UpdateIcon as ArrowDownCircle,
  BookmarkIcon as Bookmark,
  AgentsIcon as Bot,
  CalendarIcon as CalendarDays,
  MetricsIcon as ChartNoAxesCombined,
  CrownIcon,
  ExternalIcon,
  LineageIcon as GitBranch,
  TagIcon as Hash,
  InboxIcon as Inbox,
  AllTasksIcon as Layers,
  ListIcon,
  SpinnerIcon as Loader2,
  MoreIcon as MoreHorizontal,
  EditIcon as Pencil,
  AddIcon as Plus,
  ProjectsIcon,
  RoadmapIcon,
  ScribeIcon,
  SearchIcon as Search,
  SettingsIcon as Settings2,
  TodayIcon as Sun,
  TagIcon,
  DeleteIcon as Trash2,
} from "../../components/TaskIcons";
import {
  cx,
  FOCUS,
  IconButton,
  InlineInput,
  MENU,
  MENU_DANGER,
  MENU_ITEM,
  MENU_SEPARATOR,
} from "../../components/ui";
import { isoDate } from "../../lib/dates";
import { ACROSS_PROJECTS, epicFolders } from "../../lib/epics";
import { useKeymap, withKeys } from "../../lib/keymap";
import {
  type SidebarPage,
  type SidebarSection,
  useSidebarLayout,
  visibleEntries,
} from "../../lib/sidebarLayout";
import { ROLE_LABEL, seenNotice } from "../../lib/team";
import type { Epic, Project, Tag } from "../../lib/types";
import { useUpdates } from "../../lib/updater";
import { inView, isOpen, type ViewContext } from "../../lib/views";
import { zoomOf } from "../../lib/zoom";
import {
  createEpic,
  createProject,
  deleteProject,
  renameTag,
  updateProject,
} from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";
import { useReadOnly, useViewer } from "../../store/readOnly";
import { isActive } from "../agents/sessions";
import { BoardsTree } from "../boards/BoardsTree";
import { newBoard } from "../boards/NewBoardHost";
import { NotesTree, useNewNote } from "../notes/NotesTree";
import { EpicMark } from "../organize/EpicMark";
import { useNewEpic } from "../organize/NewEpic";
import { ProjectMark } from "../organize/ProjectMark";
import { PROJECT_COLORS } from "../organize/projectColors";
import { TagMenu } from "../organize/TagMenu";
import { AppLogo, NavIcon, Wordmark } from "../ornaments/Ornaments";
import { useShell } from "../shell/shellContext";
import { DROP_OVER_CLASS, type TaskDropTarget, useTaskDropTarget } from "../shell/taskDrop";
import { shareToTeam } from "../team/ShareHost";
import { TimerPill } from "../timer/Timer";
import { DraggableEpic, EpicDnd } from "./EpicDnd";
import { EpicMenu } from "./EpicMenu";
import { useEpicDropTarget } from "./epicDrag";
import { FOLD_CHILDREN_CLASS, FoldChevron } from "./FoldChevron";
import { ProjectTree } from "./ProjectTree";
import { activeClass, rowBaseClass, rowClass } from "./rows";
import {
  FoldAction,
  MenuAction,
  MenuRule,
  PageMenu,
  SectionMenu,
  SidebarMenu,
  SidebarSettingsAction,
} from "./SidebarMenu";
import { useProjectOrder } from "./useProjectOrder";
import { ViewMenu } from "./ViewMenu";

/** The expanded sidebar adapts to the window; the Windows title bar uses the same width. */
export const SIDEBAR_WIDTH = {
  open: "var(--sidebar-w, clamp(208px, 22vw, 264px))",
  rail: 60,
} as const;

const SIDEBAR_W_KEY = "tm.sidebarWidth";
const SIDEBAR_MIN = 208;
const SIDEBAR_MAX = 480;

function applySidebarWidth(px: number | null) {
  if (px == null) document.documentElement.style.removeProperty("--sidebar-w");
  else document.documentElement.style.setProperty("--sidebar-w", `${px}px`);
}

function loadSidebarWidth() {
  const saved = Number(localStorage.getItem(SIDEBAR_W_KEY));
  if (saved >= SIDEBAR_MIN && saved <= SIDEBAR_MAX) applySidebarWidth(saved);
}
if (typeof localStorage !== "undefined") loadSidebarWidth();

/** Drag handle on the sidebar's right edge. Double-click resets to the default width. */
function SidebarResizer() {
  const onPointerDown = (e: ReactPointerEvent<HTMLHRElement>) => {
    e.preventDefault();
    const left = e.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
    const zoom = zoomOf(e.currentTarget);
    let last = 0;
    const move = (ev: PointerEvent) => {
      const width = (ev.clientX - left) / zoom;
      last = Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width)));
      applySidebarWidth(last);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      if (last) localStorage.setItem(SIDEBAR_W_KEY, String(last));
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <hr
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      onPointerDown={onPointerDown}
      onDoubleClick={() => {
        applySidebarWidth(null);
        localStorage.removeItem(SIDEBAR_W_KEY);
      }}
      className="absolute inset-y-0 right-0 z-20 m-0 h-full w-1.5 cursor-col-resize border-0 hover:bg-accent/30"
    />
  );
}

/** Projects and the team come first by default; a rule sets them apart from what follows. */
const OWN_GROUP: readonly SidebarSection[] = ["projects", "team"];
function startsSmallGroup(previous: SidebarSection | undefined, id: SidebarSection) {
  return previous !== undefined && OWN_GROUP.includes(previous) && !OWN_GROUP.includes(id);
}

function NavItem({
  to,
  params,
  icon,
  children,
  count,
  title,
  dropProps,
  dropOver,
}: {
  to: string;
  params?: Record<string, string>;
  icon?: ReactNode;
  children: ReactNode;
  count?: number;
  title?: string;
  /** From `useTaskDropTarget` (see `DropNavItem`). */
  dropProps?: Record<string, string>;
  dropOver?: boolean;
}) {
  return (
    <Link
      to={to}
      params={params as never}
      search={{}}
      title={title}
      {...dropProps}
      className={cx(rowClass, FOCUS, dropOver && DROP_OVER_CLASS)}
      activeProps={{ className: activeClass }}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {count !== undefined && count > 0 && (
        <span className="text-[12.5px] text-ink-3 tabular-nums">{count}</span>
      )}
    </Link>
  );
}

/** A nav row that takes a task dragged from a view (board card) and applies `drop`. */
function DropNavItem({
  drop,
  ...rest
}: Omit<Parameters<typeof NavItem>[0], "dropProps" | "dropOver"> & { drop: TaskDropTarget }) {
  const target = useTaskDropTarget(drop);
  return <NavItem {...rest} dropProps={target.props} dropOver={target.isOver} />;
}

/** A tag in the sidebar: link, open-task count, ⋯ menu (also on right-click). */
function TagRow({ tag, count }: { tag: Tag; count?: number }) {
  const store = useTaskStore();
  const shell = useShell();
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const active = useRouterState({
    select: (r) => r.location.pathname === `/tag/${tag.id}`,
  });
  if (renaming) {
    return (
      <InlineInput
        initial={tag.name}
        placeholder="Tag name"
        autoFocus
        className="my-px"
        onCommit={(name) => {
          setRenaming(false);
          void renameTag(store, tag.id, name);
        }}
        onCancel={() => setRenaming(false)}
      />
    );
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: right-click anywhere on the row; the ⋯ button is the keyboard way in.
    <div
      className={cx(rowBaseClass, "pr-1", active && activeClass)}
      onContextMenu={(e: MouseEvent) => {
        e.preventDefault();
        setMenu(true);
      }}
    >
      <Link
        to="/tag/$tagId"
        params={{ tagId: tag.id }}
        search={{}}
        className={cx("flex min-w-0 flex-1 items-center gap-2.5 py-[5px]", FOCUS)}
      >
        <Hash size={14} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">{tag.name}</span>
        {count !== undefined && count > 0 && (
          <span className="text-[12.5px] text-ink-3 tabular-nums">{count}</span>
        )}
      </Link>
      <TagMenu
        tag={tag}
        open={menu}
        onOpenChange={setMenu}
        onRename={() => setRenaming(true)}
        onNewTask={() => shell.openNewTask({ tag_ids: [tag.id] })}
        trigger={
          <button
            type="button"
            aria-label={`${tag.name} actions`}
            title="New task, rename, delete"
            className={cx(
              "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-hover hover:text-ink",
              "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100",
              FOCUS,
            )}
          >
            <MoreHorizontal size={15} />
          </button>
        }
      />
    </div>
  );
}

/** The "?" box: opens the keyboard shortcuts overlay. */
function ShortcutsButton({
  onClick,
  className,
  matchRow,
}: {
  onClick(): void;
  className?: string;
  /** Square, as tall as the neighbouring row, instead of a fixed size. */
  matchRow?: boolean;
}) {
  const keymap = useKeymap();
  return (
    <button
      type="button"
      aria-label="Keyboard shortcuts"
      title={withKeys(keymap, "help", "Keyboard shortcuts")}
      onClick={onClick}
      className={cx(
        matchRow ? "size-10" : "size-7",
        "inline-flex shrink-0 items-center justify-center rounded-md border border-line-strong font-display text-[15px] text-ink-3 transition-colors hover:border-ink-3 hover:bg-hover hover:text-ink",
        FOCUS,
        className,
      )}
    >
      ?
    </button>
  );
}

const SECTIONS_KEY = "task-master.sidebar-sections";

function loadOpenSections(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}

/** Whether the sidebar section `id` is open, remembered per machine. */
function useOpenSection(id: string, defaultOpen: boolean): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => loadOpenSections()[id] ?? defaultOpen);
  const set = (next: boolean) => {
    setOpen(next);
    try {
      localStorage.setItem(SECTIONS_KEY, JSON.stringify({ ...loadOpenSections(), [id]: next }));
    } catch {
      // Not remembered; fine.
    }
  };
  return [open, set];
}

/**
 * Notes in the top nav list (above Roadmap): a nav-styled row that folds the notes tree
 * open, with New folder and New note beside it on hover.
 */
function NotesSection() {
  const [open, setOpen] = useOpenSection("notes", true);
  const [addingFolder, setAddingFolder] = useState(false);
  // Team notes are counted in the team's section (ADR 033).
  const count = useStoreState((s) => Object.keys(s.notes).filter((id) => !s.teamIds[id]).length);
  const newNote = useNewNote();
  const addFolder = () => {
    setOpen(true);
    setAddingFolder(true);
  };
  const header = (
    <div className="group/section flex items-center">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cx(rowClass, "relative flex-1 text-left", FOCUS)}
      >
        <FoldChevron open={open} />
        <NotebookPen size={17} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">Notes</span>
        {count > 0 && <span className="text-[12.5px] text-ink-3 tabular-nums">{count}</span>}
      </button>
      <IconButton
        label="New folder"
        onClick={addFolder}
        className="size-6 opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100"
      >
        <FolderPlus size={14} />
      </IconButton>
      <IconButton
        label="New note"
        onClick={() => void newNote()}
        className="size-6 opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100"
      >
        <Plus size={14} />
      </IconButton>
    </div>
  );
  return (
    <section>
      <PageMenu
        id="notes"
        actions={
          <>
            <MenuAction icon={<Plus size={14} />} onSelect={() => void newNote()}>
              New note
            </MenuAction>
            <MenuAction icon={<FolderPlus size={14} />} onSelect={addFolder}>
              New folder
            </MenuAction>
            <FoldAction open={open} onToggle={() => setOpen(!open)} />
          </>
        }
      >
        {header}
      </PageMenu>
      {open && (
        <div {...NO_ROW_DRAG} className={cx(FOLD_CHILDREN_CLASS, "mt-0.5 mb-1")}>
          <NotesTree addingFolder={addingFolder} onAddingFolder={setAddingFolder} />
        </div>
      )}
    </section>
  );
}

/** Boards (ADR 043), as Notes: a row that folds the tree, with New folder and New board. */
function BoardsSection() {
  const [open, setOpen] = useOpenSection("boards", false);
  const [addingFolder, setAddingFolder] = useState(false);
  const count = useStoreState(
    (s) => Object.values(s.boards).filter((b) => !b.is_template && !s.teamIds[b.id]).length,
  );
  const addFolder = () => {
    setOpen(true);
    setAddingFolder(true);
  };
  const addBoard = () => {
    setOpen(true);
    newBoard();
  };
  const header = (
    <div className="group/section flex items-center">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cx(rowClass, "relative flex-1 text-left", FOCUS)}
      >
        <FoldChevron open={open} />
        <Presentation size={17} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">Boards</span>
        {count > 0 && <span className="text-[12.5px] text-ink-3 tabular-nums">{count}</span>}
      </button>
      <IconButton
        label="New board folder"
        onClick={addFolder}
        className="size-6 opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100"
      >
        <FolderPlus size={14} />
      </IconButton>
      <IconButton
        label="New board"
        onClick={addBoard}
        className="size-6 opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100"
      >
        <Plus size={14} />
      </IconButton>
    </div>
  );
  return (
    <section>
      <PageMenu
        id="boards"
        actions={
          <>
            <MenuAction icon={<Plus size={14} />} onSelect={addBoard}>
              New board
            </MenuAction>
            <MenuAction icon={<FolderPlus size={14} />} onSelect={addFolder}>
              New folder
            </MenuAction>
            <FoldAction open={open} onToggle={() => setOpen(!open)} />
          </>
        }
      >
        {header}
      </PageMenu>
      {open && (
        <div {...NO_ROW_DRAG} className={cx(FOLD_CHILDREN_CLASS, "mt-0.5 mb-1")}>
          <BoardsTree addingFolder={addingFolder} onAddingFolder={setAddingFolder} />
        </div>
      )}
    </section>
  );
}

/** A collapsible sidebar section whose open state is remembered per machine. */
function Collapsible({
  id,
  title,
  count,
  icon,
  badge,
  defaultOpen = false,
  onAdd,
  addLabel,
  actions,
  children,
}: {
  id: SidebarSection;
  title: string;
  count?: number;
  icon?: ReactNode;
  /** A word beside the title. */
  badge?: string;
  defaultOpen?: boolean;
  onAdd?: () => void;
  /** What the right-click menu calls `onAdd`. */
  addLabel?: string;
  /** More for the header's right-click menu. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useOpenSection(id, defaultOpen);
  const toggle = () => setOpen(!open);
  return (
    <section className="mt-1">
      <SectionMenu
        id={id}
        actions={
          <>
            {onAdd && addLabel && (
              <MenuAction
                icon={<Plus size={14} />}
                onSelect={() => {
                  setOpen(true);
                  onAdd();
                }}
              >
                {addLabel}
              </MenuAction>
            )}
            {actions}
            <FoldAction open={open} onToggle={toggle} />
          </>
        }
      >
        <div className="group/section flex items-center">
          <button
            type="button"
            aria-expanded={open}
            onClick={toggle}
            className={cx(
              "relative flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-[5px] text-left text-ink-2 hover:bg-hover hover:text-ink",
              FOCUS,
            )}
          >
            <FoldChevron open={open} />
            {icon}
            <span className="min-w-0 flex-1 truncate font-display tracking-wide clean:font-medium!">
              {title}
            </span>
            {badge && (
              <span className="rounded-full bg-hover px-2 py-px text-[11px] text-ink-3">
                {badge}
              </span>
            )}
            {count !== undefined && count > 0 && (
              <span className="text-[12.5px] text-ink-3 tabular-nums">{count}</span>
            )}
          </button>
          {onAdd && (
            <IconButton
              label={`New ${title.toLowerCase().replace(/s$/, "")}`}
              onClick={onAdd}
              className="size-6 opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100"
            >
              <Plus size={14} />
            </IconButton>
          )}
        </div>
      </SectionMenu>
      {open && <div className={cx(FOLD_CHILDREN_CLASS, "mt-0.5")}>{children}</div>}
    </section>
  );
}

/**
 * A project's epics in the sidebar's Epics section: a folder row that folds them (open
 * state remembered per machine), with New epic beside it on hover.
 */
function EpicFolder({
  project,
  count,
  onAdd,
  children,
}: {
  project: Project;
  count: number;
  onAdd(): void;
  children: ReactNode;
}) {
  const [open, setOpen] = useOpenSection(`epics:${project.id}`, true);
  const navigate = useNavigate();
  const add = () => {
    setOpen(true);
    onAdd();
  };
  const drop = useEpicDropTarget("folder", project.id);
  const readOnly = useReadOnly(project.id);
  return (
    <div {...drop.props} className={cx("rounded-lg", drop.isOver && DROP_OVER_CLASS)}>
      <SidebarMenu
        menu={
          <>
            <MenuAction
              icon={<ExternalIcon size={14} />}
              onSelect={() =>
                void navigate({
                  to: "/project/$projectId",
                  params: { projectId: project.id },
                  search: {},
                })
              }
            >
              Open project
            </MenuAction>
            {!readOnly && (
              <MenuAction icon={<CrownIcon size={14} />} onSelect={add}>
                New epic
              </MenuAction>
            )}
            <FoldAction open={open} onToggle={() => setOpen(!open)} />
          </>
        }
      >
        <div className="group/folder flex items-center">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            title={project.name}
            className={cx(rowClass, "relative flex-1 text-left", FOCUS)}
          >
            <FoldChevron open={open} />
            <ProjectMark project={project} dotClass="size-[9px]" className="text-[13px]" />
            <span
              className={cx(
                "min-w-0 flex-1 truncate",
                project.archived_at !== null && "text-ink-3",
              )}
            >
              {project.name}
            </span>
            {count > 0 && <span className="text-[12.5px] text-ink-3 tabular-nums">{count}</span>}
          </button>
          {!readOnly && (
            <IconButton
              label={`New epic in ${project.name}`}
              onClick={add}
              className="size-6 opacity-0 group-hover/folder:opacity-100 focus-visible:opacity-100"
            >
              <Plus size={14} />
            </IconButton>
          )}
        </div>
      </SidebarMenu>
      {open && <div className={FOLD_CHILDREN_CLASS}>{children}</div>}
    </div>
  );
}

/** The ⋯ menu of a project (also opened with a right-click on the row). */
function ProjectMenu({
  project,
  open,
  onOpenChange,
  onRename,
  onNewEpic,
}: {
  project: Project;
  open: boolean;
  onOpenChange(open: boolean): void;
  onRename(): void;
  onNewEpic(): void;
}) {
  const store = useTaskStore();
  const shell = useShell();
  const navigate = useNavigate();
  const shareable = useStoreState((s) => s.team !== null && !s.teamIds[project.id]);
  const archived = project.archived_at !== null;
  const item = MENU_ITEM;
  // The name field or dialog that "New epic" or "New task" opens keeps the focus the
  // closing menu would take back.
  const naming = useRef(false);
  return (
    <DropdownMenu.Root open={open} onOpenChange={onOpenChange} modal={false}>
      <DropdownMenu.Trigger
        aria-label={`${project.name} actions`}
        title="New task, new epic, rename, color, metrics, archive, delete"
        className={cx(
          "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-hover hover:text-ink",
          "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100",
          FOCUS,
        )}
      >
        <MoreHorizontal size={15} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          onCloseAutoFocus={(e) => {
            if (naming.current) e.preventDefault();
            naming.current = false;
          }}
          className={cx(MENU, "min-w-48")}
        >
          <DropdownMenu.Item
            className={item}
            onSelect={() => {
              naming.current = true;
              shell.openNewTask({ project_id: project.id });
            }}
          >
            <Plus size={14} /> New task
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={item}
            onSelect={() => {
              naming.current = true;
              onNewEpic();
            }}
          >
            <CrownIcon size={14} /> New epic
          </DropdownMenu.Item>
          <DropdownMenu.Item className={item} onSelect={onRename}>
            <Pencil size={14} /> Rename
          </DropdownMenu.Item>
          <div className="grid grid-cols-5 gap-1.5 px-2 py-2">
            {PROJECT_COLORS.map((color) => (
              <DropdownMenu.Item
                key={color}
                aria-label={`Color ${color}`}
                onSelect={() => void updateProject(store, project.id, [{ color }])}
                className={cx(
                  "size-5 rounded-full outline-none data-highlighted:ring-2 data-highlighted:ring-ink-3",
                  project.color === color && "ring-2 ring-ink ring-offset-1 ring-offset-overlay",
                )}
                style={{ background: color }}
              />
            ))}
          </div>
          <DropdownMenu.Separator className={MENU_SEPARATOR} />
          <DropdownMenu.Item
            className={item}
            onSelect={() => void navigate({ to: "/metrics", search: { project: project.id } })}
          >
            <ChartNoAxesCombined size={14} /> Metrics
          </DropdownMenu.Item>
          {shareable && (
            <DropdownMenu.Item className={item} onSelect={() => shareToTeam("project", project.id)}>
              <Users size={14} /> Share to team
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item
            className={item}
            onSelect={() => void updateProject(store, project.id, [{ archived: !archived }])}
          >
            {archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
            {archived ? "Unarchive" : "Archive"}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={cx(item, MENU_DANGER)}
            onSelect={() => void deleteProject(store, project.id)}
          >
            <Trash2 size={14} /> Delete
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** A project in the sidebar: link, hover tools (+ add task, ⋯ menu), inline rename. */
function ProjectRow({
  project,
  count,
  shortcut,
  muted,
}: {
  project: Project;
  count: number;
  shortcut?: number;
  muted?: boolean;
}) {
  const store = useTaskStore();
  const shell = useShell();
  const [renaming, setRenaming] = useState(false);
  const [menu, setMenu] = useState(false);
  const [addingEpic, setAddingEpic] = useState(false);
  const newEpic = useNewEpic();
  const active = useRouterState({
    select: (r) => r.location.pathname === `/project/${project.id}`,
  });
  const drop = useTaskDropTarget({ kind: "project", id: project.id });
  const epicDrop = useEpicDropTarget("row", project.id);
  // A viewer of the team opens its projects and changes none (ADR 048).
  const readOnly = useReadOnly(project.id);

  if (renaming) {
    return (
      <InlineInput
        initial={project.name}
        placeholder="Project name"
        autoFocus
        className="my-px"
        onCommit={(name) => {
          setRenaming(false);
          const next = name.trim();
          if (next && next !== project.name)
            void updateProject(store, project.id, [{ name: next }]);
        }}
        onCancel={() => setRenaming(false)}
      />
    );
  }

  const row = (
    // biome-ignore lint/a11y/noStaticElementInteractions: right-click anywhere on the row; the ⋯ button is the keyboard way in.
    <div
      {...drop.props}
      {...epicDrop.props}
      onContextMenu={(e: MouseEvent) => {
        e.preventDefault();
        setMenu(true);
      }}
      className={cx(
        rowClass,
        "py-0 pr-1",
        active && activeClass,
        muted && "text-ink-3",
        (drop.isOver || epicDrop.isOver) && DROP_OVER_CLASS,
      )}
    >
      <Link
        to="/project/$projectId"
        params={{ projectId: project.id }}
        search={{}}
        title={shortcut ? `${project.name}  (Ctrl+${shortcut})` : project.name}
        className={cx("flex min-w-0 flex-1 items-center gap-2.5 py-[5px]", FOCUS)}
        onDoubleClick={(e: MouseEvent<HTMLAnchorElement>) => {
          e.preventDefault();
          if (!readOnly) setRenaming(true);
        }}
      >
        <ProjectMark project={project} dotClass="size-[9px]" className="text-[13px]" />
        <span className="min-w-0 flex-1 truncate">{project.name}</span>
      </Link>
      {!readOnly && (
        <>
          <IconButton
            label={`Add task to ${project.name}`}
            onClick={() => shell.openNewTask({ project_id: project.id })}
            className="size-6 w-0 shrink-0 overflow-hidden opacity-0 group-hover:w-6 group-hover:opacity-100 focus-visible:w-6 focus-visible:opacity-100"
          >
            <Plus size={14} />
          </IconButton>
          <ProjectMenu
            project={project}
            open={menu}
            onOpenChange={setMenu}
            onRename={() => setRenaming(true)}
            onNewEpic={() => setAddingEpic(true)}
          />
        </>
      )}
      <span className="w-5 text-right text-[12.5px] text-ink-3 tabular-nums">
        {count > 0 ? count : ""}
      </span>
    </div>
  );
  if (!addingEpic) return row;
  return (
    <>
      {row}
      <InlineInput
        initial=""
        placeholder={`New epic in ${project.name}`}
        autoFocus
        className="my-px ml-5 w-[calc(100%-1.25rem)]"
        onCommit={(name) => {
          setAddingEpic(false);
          void newEpic(name, project.id);
        }}
        onCancel={() => setAddingEpic(false)}
      />
    </>
  );
}

export function Sidebar({
  collapsed,
  onToggleCollapsed,
}: {
  collapsed: boolean;
  onToggleCollapsed(): void;
}) {
  const store = useTaskStore();
  const shell = useShell();
  const navigate = useNavigate();
  const keymap = useKeymap();
  const tasks = useStoreState((s) => s.tasks);
  const projects = useStoreState((s) => s.projects);
  const epics = useStoreState((s) => s.epics);
  const tags = useStoreState((s) => s.tags);
  const views = useStoreState((s) => s.views);
  const statusList = useStoreState((s) => s.statuses);
  const team = useStoreState((s) => s.team);
  const notices = useStoreState((s) => s.notices);
  const onTeamPage = useRouterState({ select: (r) => r.location.pathname === "/team" });
  const unseenNotices = onTeamPage ? 0 : notices.filter((n) => n.seq > seenNotice()).length;
  const teamIds = useStoreState((s) => s.teamIds);
  const runningAgents = useStoreState(
    (s) => Object.values(s.agent_sessions).filter(isActive).length,
  );
  const [adding, setAdding] = useState<"project" | "team-project" | "epic" | null>(null);
  const [projectsOpen, setProjectsOpen] = useOpenSection("projects", true);
  const [showArchived, setShowArchived] = useState(false);
  const order = useProjectOrder();

  const ctx: ViewContext = useMemo(
    () => ({
      today: isoDate(),
      statuses: Object.fromEntries(statusList.map((s) => [s.id, s])),
      projects,
      teamIds,
    }),
    [statusList, projects, teamIds],
  );

  const counts = useMemo(() => {
    const all = Object.values(tasks);
    const open = (t: (typeof all)[number]) => isOpen(t, ctx);
    const perProject = new Map<string, number>();
    const perEpic = new Map<string, { done: number; total: number }>();
    const perTag = new Map<string, number>();
    for (const t of all) {
      // Agents' own tasks stay out of the user's counts (ADR 017).
      if (t.owner === "agent") continue;
      if (t.project_id && open(t))
        perProject.set(t.project_id, (perProject.get(t.project_id) ?? 0) + 1);
      if (t.epic_id && ctx.statuses[t.status_id]?.category !== "cancelled") {
        const e = perEpic.get(t.epic_id) ?? { done: 0, total: 0 };
        e.total += 1;
        if (!open(t)) e.done += 1;
        perEpic.set(t.epic_id, e);
      }
      if (open(t)) for (const tag of t.tag_ids) perTag.set(tag, (perTag.get(tag) ?? 0) + 1);
    }
    return {
      inbox: all.filter((t) => inView({ kind: "inbox" }, t, ctx)).length,
      today: all.filter((t) => inView({ kind: "today" }, t, ctx) && open(t)).length,
      perProject,
      perEpic,
      perTag,
    };
  }, [tasks, ctx]);

  // Personal and team projects in their own sections (ADR 033).
  const [areas, teamAreas] = useMemo(() => {
    const byRank = (a: Project, b: Project) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0);
    const tree = (team: boolean) => {
      const list = Object.values(projects).filter(
        (p) => p.archived_at === null && (teamIds[p.id] === true) === team,
      );
      return list
        .filter((p) => p.parent_id === null)
        .sort(byRank)
        .map((area) => ({
          area,
          children: list.filter((p) => p.parent_id === area.id).sort(byRank),
        }));
    };
    return [tree(false), tree(true)];
  }, [projects, teamIds]);

  const archived = useMemo(
    () =>
      Object.values(projects)
        .filter((p) => p.archived_at !== null && !teamIds[p.id])
        .sort((a, b) => a.name.localeCompare(b.name)),
    [projects, teamIds],
  );

  const [epicList, finishedEpics] = useMemo(() => {
    const sorted = Object.values(epics).sort((a, b) => (a.rank < b.rank ? -1 : 1));
    return [sorted.filter((e) => e.state === "active"), sorted.filter((e) => e.state !== "active")];
  }, [epics]);
  // Active epics: those across projects (no home) first, then a folder per home project.
  // Done and dropped ones fold away below them.
  const epicGroups = useMemo(
    () => epicFolders(epicList, projects, order),
    [epicList, projects, order],
  );
  const [showFinishedEpics, setShowFinishedEpics] = useOpenSection("epics:finished", false);
  const [addingEpicIn, setAddingEpicIn] = useState<string | null>(null);

  const viewList = useMemo(
    () => Object.values(views).sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0)),
    [views],
  );
  const tagList = useMemo(
    () => Object.values(tags).sort((a, b) => a.name.localeCompare(b.name)),
    [tags],
  );

  const projectCount = (id: string, children: Project[]) =>
    (counts.perProject.get(id) ?? 0) +
    children.reduce((n, c) => n + (counts.perProject.get(c.id) ?? 0), 0);
  const shortcutOf = (id: string) => {
    const i = order.indexOf(id);
    return i >= 0 && i < 9 ? i + 1 : undefined;
  };

  const epicLink = (epic: Epic) => {
    if (epic.state !== "active")
      return (
        <NavItem to="/epic/$epicId" params={{ epicId: epic.id }} icon={<EpicMark epic={epic} />}>
          <span className="text-ink-3">
            {epic.name} · {epic.state}
          </span>
        </NavItem>
      );
    const progress = counts.perEpic.get(epic.id) ?? { done: 0, total: 0 };
    return (
      <DropNavItem
        drop={{ kind: "epic", id: epic.id }}
        to="/epic/$epicId"
        params={{ epicId: epic.id }}
        icon={<EpicMark epic={epic} />}
        title={`${progress.done} of ${progress.total} done`}
      >
        <span className="flex items-center gap-2">
          <span className="truncate">{epic.name}</span>
          <span className="h-1 w-10 shrink-0 overflow-hidden rounded-full bg-line-strong">
            <span
              className="block h-full bg-green-700 dark:bg-green-500"
              style={{
                width: progress.total ? `${(100 * progress.done) / progress.total}%` : 0,
              }}
            />
          </span>
        </span>
      </DropNavItem>
    );
  };
  const epicRow = (epic: Epic) => (
    <DraggableEpic key={epic.id} id={epic.id}>
      <EpicMenu epic={epic}>{epicLink(epic)}</EpicMenu>
    </DraggableEpic>
  );

  const layout = useSidebarLayout((s) => s.layout);
  const timersOnTop = layout.timers === "top";
  const moveLayout = useSidebarLayout((s) => s.move);
  const pages = visibleEntries(layout.pages);
  const sectionIds = visibleEntries(layout.sections);
  const shownProjects = sectionIds.includes("projects");

  const pageRows: Record<SidebarPage, ReactNode> = {
    inbox: (
      <NavItem
        to="/inbox"
        count={counts.inbox}
        icon={
          <NavIcon
            name="inbox"
            size={17}
            fallback={
              <Inbox
                size={17}
                className="shrink-0 text-sky-700 dark:text-sky-300 clean:text-ink-2"
              />
            }
          />
        }
      >
        Inbox
      </NavItem>
    ),
    today: (
      <DropNavItem
        drop={{ kind: "today" }}
        to="/today"
        count={counts.today}
        icon={
          <NavIcon
            name="today"
            size={17}
            fallback={
              <Sun
                size={17}
                className="shrink-0 text-amber-700 dark:text-amber-300 clean:text-ink-2"
              />
            }
          />
        }
      >
        Today
      </DropNavItem>
    ),
    calendar: (
      <NavItem
        to="/calendar"
        icon={
          <NavIcon
            name="due-date"
            size={17}
            fallback={<CalendarDays size={17} className="shrink-0 text-rubric clean:text-ink-2" />}
          />
        }
      >
        Calendar
      </NavItem>
    ),
    all: (
      <NavItem
        to="/all"
        icon={
          <NavIcon
            name="all-tasks"
            size={17}
            fallback={<Layers size={17} className="shrink-0" />}
          />
        }
      >
        All tasks
      </NavItem>
    ),
    lineage: (
      <NavItem
        to="/lineage"
        icon={
          <GitBranch
            size={17}
            className="shrink-0 text-green-700 dark:text-green-300 clean:text-ink-2"
          />
        }
      >
        Lineage
      </NavItem>
    ),
    notes: <NotesSection />,
    boards: <BoardsSection />,
    roadmap: (
      <NavItem
        to="/roadmap"
        icon={
          <RoadmapIcon
            size={17}
            className="shrink-0 text-sky-700 dark:text-sky-300 clean:text-ink-2"
          />
        }
      >
        Roadmap
      </NavItem>
    ),
    scribe: (
      <NavItem
        to="/scribe"
        icon={
          <ScribeIcon
            size={17}
            className="shrink-0 text-amber-800 dark:text-amber-200 clean:text-ink-2"
          />
        }
      >
        Scribe
      </NavItem>
    ),
    agents: (
      <NavItem
        to="/agents"
        count={runningAgents || undefined}
        title={runningAgents ? `${runningAgents} active` : undefined}
        icon={<Bot size={17} className={cx("shrink-0", runningAgents > 0 && "text-accent")} />}
      >
        Agents
      </NavItem>
    ),
    metrics: (
      <NavItem
        to="/metrics"
        icon={
          <ChartNoAxesCombined
            size={17}
            className="shrink-0 text-purple-700 dark:text-purple-300 clean:text-ink-2"
          />
        }
      >
        Metrics
      </NavItem>
    ),
  };

  const railRows: Partial<Record<SidebarPage, ReactNode>> = {
    inbox: (
      <RailLink to="/inbox" label="Inbox">
        <Inbox size={18} className="text-sky-700 dark:text-sky-300 clean:text-ink-2" />
      </RailLink>
    ),
    today: (
      <RailLink to="/today" label="Today">
        <Sun size={18} className="text-amber-700 dark:text-amber-300 clean:text-ink-2" />
      </RailLink>
    ),
    calendar: (
      <RailLink to="/calendar" label="Calendar">
        <CalendarDays size={18} className="text-rubric clean:text-ink-2" />
      </RailLink>
    ),
    all: (
      <RailLink to="/all" label="All tasks">
        <Layers size={18} />
      </RailLink>
    ),
    lineage: (
      <RailLink to="/lineage" label="Lineage">
        <GitBranch size={18} className="text-green-700 dark:text-green-300 clean:text-ink-2" />
      </RailLink>
    ),
    roadmap: (
      <RailLink to="/roadmap" label="Roadmap">
        <RoadmapIcon size={18} className="text-sky-700 dark:text-sky-300 clean:text-ink-2" />
      </RailLink>
    ),
    scribe: (
      <RailLink to="/scribe" label="Scribe">
        <ScribeIcon size={18} className="text-amber-800 dark:text-amber-200 clean:text-ink-2" />
      </RailLink>
    ),
    agents: (
      <RailLink to="/agents" label="Agents">
        <Bot size={18} className={cx(runningAgents > 0 && "animate-pulse text-accent")} />
      </RailLink>
    ),
    metrics: (
      <RailLink to="/metrics" label="Metrics">
        <ChartNoAxesCombined
          size={18}
          className="text-purple-700 dark:text-purple-300 clean:text-ink-2"
        />
      </RailLink>
    ),
  };

  const newTaskAction = (label: string, defaults?: Parameters<typeof shell.openNewTask>[0]) => (
    <MenuAction icon={<Plus size={14} />} onSelect={() => shell.openNewTask(defaults)}>
      {label}
    </MenuAction>
  );
  const pageActions: Partial<Record<SidebarPage, ReactNode>> = {
    // Named outright, so the default project of new tasks does not take it elsewhere.
    inbox: newTaskAction("New task in Inbox", { project_id: null }),
    today: newTaskAction("New task for today", { today_on: ctx.today }),
    all: newTaskAction("New task", {}),
  };
  /** Notes and Boards give their own header the menu: their trees have menus of their own. */
  const withPageMenu = (id: SidebarPage, row: ReactNode) =>
    id === "notes" || id === "boards" ? (
      row
    ) : (
      <PageMenu id={id} actions={pageActions[id]}>
        <div className="flex flex-col">{row}</div>
      </PageMenu>
    );

  const viewer = useViewer();
  const addProject = () => {
    setProjectsOpen(true);
    setAdding("project");
  };
  /** The right-click menu of the sidebar itself: everywhere without a closer one. */
  const sidebarMenu = (
    <>
      {newTaskAction("New task")}
      {!collapsed && shownProjects && (
        <MenuAction icon={<ProjectsIcon size={14} />} onSelect={addProject}>
          New project
        </MenuAction>
      )}
      <MenuAction icon={<Search size={14} />} onSelect={shell.openPalette}>
        Jump to…
      </MenuAction>
      <MenuRule />
      <MenuAction
        icon={collapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
        onSelect={onToggleCollapsed}
      >
        {collapsed ? "Expand sidebar" : "Collapse sidebar"}
      </MenuAction>
      <MenuAction icon={<Keyboard size={14} />} onSelect={shell.showShortcuts}>
        Keyboard shortcuts
      </MenuAction>
      <SidebarSettingsAction />
    </>
  );

  const sectionBlocks: Record<SidebarSection, ReactNode> = {
    projects: (
      <section>
        <SectionMenu
          id="projects"
          actions={
            <>
              <MenuAction icon={<Plus size={14} />} onSelect={addProject}>
                New project
              </MenuAction>
              <FoldAction open={projectsOpen} onToggle={() => setProjectsOpen(!projectsOpen)} />
            </>
          }
        >
          <div className="group/section flex items-center justify-between pb-1.5">
            <button
              type="button"
              aria-expanded={projectsOpen}
              onClick={() => setProjectsOpen(!projectsOpen)}
              className={cx(
                "relative flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-0.5 text-left font-display text-[14px] tracking-wide text-rubric hover:bg-hover clean:text-[13px] clean:font-medium! clean:text-ink-3",
                FOCUS,
              )}
            >
              <FoldChevron open={projectsOpen} />
              <ProjectsIcon size={16} />
              <span className="flex-1">Projects</span>
            </button>
            <IconButton label="New project" onClick={addProject} className="size-6">
              <Plus size={14} />
            </IconButton>
          </div>
        </SectionMenu>
        {projectsOpen && (
          <div className={FOLD_CHILDREN_CLASS}>
            <ProjectTree
              nodes={areas}
              renderProject={(p, children) => (
                <ProjectRow
                  project={p}
                  count={projectCount(p.id, children)}
                  shortcut={shortcutOf(p.id)}
                />
              )}
            />
            {adding === "project" && (
              <InlineInput
                initial=""
                placeholder="Project name"
                autoFocus
                onCommit={(name) => {
                  setAdding(null);
                  void createProject(store, name);
                }}
                onCancel={() => setAdding(null)}
                className="mt-1"
              />
            )}
            {!areas.length && adding !== "project" && (
              <button
                type="button"
                onClick={() => setAdding("project")}
                className="rounded-lg px-2.5 py-1 text-left text-[13px] text-ink-3 hover:bg-hover"
              >
                Create your first project
              </button>
            )}
            {archived.length > 0 && (
              <>
                <button
                  type="button"
                  aria-expanded={showArchived}
                  onClick={() => setShowArchived((v) => !v)}
                  className="relative mt-1 flex items-center gap-1.5 px-2.5 py-0.5 text-left text-[12.5px] text-ink-3 hover:text-ink"
                >
                  <FoldChevron open={showArchived} size={12} />
                  Archived ({archived.length})
                </button>
                {showArchived &&
                  archived.map((p) => <ProjectRow key={p.id} project={p} count={0} muted />)}
              </>
            )}
          </div>
        )}
      </section>
    ),
    team: team ? (
      <Collapsible
        id="team"
        title={team.info?.name ?? "Team"}
        icon={<Users size={16} className="shrink-0" />}
        {...(viewer && { badge: ROLE_LABEL.viewer })}
        {...(!viewer && { onAdd: () => setAdding("team-project") })}
        addLabel="New team project"
        actions={
          <MenuAction
            icon={<ExternalIcon size={14} />}
            onSelect={() => void navigate({ to: "/team", search: {} })}
          >
            Team overview
          </MenuAction>
        }
        defaultOpen
      >
        <NavItem
          to="/team"
          count={unseenNotices || undefined}
          title={unseenNotices ? `${unseenNotices} new for you` : undefined}
          icon={<Users size={17} className="shrink-0" />}
        >
          Team overview
        </NavItem>
        <ProjectTree
          nodes={teamAreas}
          renderProject={(p, children) => (
            <ProjectRow project={p} count={projectCount(p.id, children)} />
          )}
        />
        {adding === "team-project" && (
          <InlineInput
            initial=""
            placeholder="Team project name"
            autoFocus
            onCommit={(name) => {
              setAdding(null);
              void createProject(store, name, null, "team");
            }}
            onCancel={() => setAdding(null)}
            className="mt-1"
          />
        )}
        <p className="mt-2 px-2.5 text-[12px] text-ink-3">Team notes</p>
        <NotesTree space="team" />
        <p className="mt-2 px-2.5 text-[12px] text-ink-3">Team boards</p>
        <BoardsTree space="team" />
      </Collapsible>
    ) : null,
    epics: (
      <>
        <Collapsible
          id="epics"
          title="Epics"
          icon={<CrownIcon size={16} className="shrink-0" />}
          count={epicList.length}
          onAdd={() => setAdding("epic")}
          addLabel="New epic"
          defaultOpen={false}
          actions={
            <MenuAction
              icon={<ExternalIcon size={14} />}
              onSelect={() => void navigate({ to: "/epics", search: {} })}
            >
              All epics
            </MenuAction>
          }
        >
          <NavItem to="/epics" icon={<ListIcon size={17} className="shrink-0" />}>
            All epics
          </NavItem>
          <EpicDnd>
            {epicGroups.loose.length > 0 && (
              <p
                className="mt-1 px-2.5 text-[12px] text-ink-3"
                title="Epics without a home project: any task can join them"
              >
                {ACROSS_PROJECTS}
              </p>
            )}
            {epicGroups.loose.map(epicRow)}
            {epicGroups.folders.map(({ project, epics: inFolder }) => (
              <EpicFolder
                key={project.id}
                project={project}
                count={inFolder.filter((e) => e.state === "active").length}
                onAdd={() => setAddingEpicIn(project.id)}
              >
                {inFolder.map(epicRow)}
                {addingEpicIn === project.id && (
                  <InlineInput
                    initial=""
                    placeholder="Epic name"
                    autoFocus
                    onCommit={(name) => {
                      setAddingEpicIn(null);
                      void createEpic(store, name, project.id);
                    }}
                    onCancel={() => setAddingEpicIn(null)}
                    className="mt-1"
                  />
                )}
              </EpicFolder>
            ))}
            {finishedEpics.length > 0 && (
              <>
                <button
                  type="button"
                  aria-expanded={showFinishedEpics}
                  onClick={() => setShowFinishedEpics(!showFinishedEpics)}
                  className="relative mt-1 flex items-center gap-1.5 px-2.5 py-0.5 text-left text-[12.5px] text-ink-3 hover:text-ink"
                >
                  <FoldChevron open={showFinishedEpics} size={12} />
                  Done & dropped ({finishedEpics.length})
                </button>
                {showFinishedEpics && finishedEpics.map(epicRow)}
              </>
            )}
          </EpicDnd>
          {!epicList.length && !finishedEpics.length && (
            <p className="px-2.5 py-1 text-[12.5px] text-ink-3">No epics yet</p>
          )}
        </Collapsible>
        {adding === "epic" && (
          <InlineInput
            initial=""
            placeholder="Epic name"
            autoFocus
            onCommit={(name) => {
              setAdding(null);
              void createEpic(store, name);
            }}
            onCancel={() => setAdding(null)}
            className="mt-1"
          />
        )}
      </>
    ),
    views: (
      <Collapsible
        id="views"
        title="Saved views"
        icon={<Bookmark size={16} className="shrink-0" />}
        count={viewList.length}
      >
        {viewList.map((view) => (
          <ViewMenu key={view.id} view={view}>
            <NavItem
              to="/view/$viewId"
              params={{ viewId: view.id }}
              icon={
                view.spec.lineage ? (
                  <GitBranch size={14} className="shrink-0" />
                ) : view.spec.roadmap ? (
                  <RoadmapIcon size={14} className="shrink-0" />
                ) : (
                  <Bookmark size={14} className="shrink-0" />
                )
              }
            >
              {view.name}
            </NavItem>
          </ViewMenu>
        ))}
        {viewList.length === 0 && (
          <p className="px-2.5 py-1 text-[12.5px] text-ink-3">
            Use "Save as view" in any view's Display menu, or on the Lineage or Roadmap page
          </p>
        )}
      </Collapsible>
    ),
    tags: (
      <Collapsible
        id="tags"
        title="Tags"
        icon={<TagIcon size={16} className="shrink-0" />}
        count={tagList.length}
      >
        {tagList.map((tag) => (
          <TagRow key={tag.id} tag={tag} count={counts.perTag.get(tag.id)} />
        ))}
        {tagList.length === 0 && (
          <p className="px-2.5 py-1 text-[12.5px] text-ink-3">Type #tag when adding a task</p>
        )}
      </Collapsible>
    ),
  };
  const shownSections = sectionIds.filter((id) => sectionBlocks[id] != null);

  if (collapsed) {
    return (
      <SidebarMenu menu={sidebarMenu}>
        <nav
          aria-label="Sidebar"
          style={{ width: SIDEBAR_WIDTH.rail }}
          className="tex-sidebar flex shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-line bg-sidebar py-4"
        >
          <AppLogo size={30} alt="Task Master" className="mb-1 shrink-0" />
          <IconButton label="Expand sidebar" onClick={onToggleCollapsed} className="mb-1 size-8">
            <PanelLeftOpen size={17} />
          </IconButton>
          <button
            type="button"
            aria-label="New task"
            title={withKeys(keymap, "newTask", "New task")}
            onClick={() => shell.openNewTask()}
            className={cx(
              "mb-2 flex size-9 items-center justify-center rounded-[10px] bg-accent text-accent-ink shadow-sm hover:bg-accent-hover",
              FOCUS,
            )}
          >
            <Plus size={18} />
          </button>
          {timersOnTop && (
            <div className="mb-2 flex flex-col empty:hidden">
              <TimerPill compact />
            </div>
          )}
          {pages.map((id) =>
            railRows[id] ? <Fragment key={id}>{withPageMenu(id, railRows[id])}</Fragment> : null,
          )}
          <div className="my-2 h-px w-6 bg-line" />
          {order.map((id, i) => {
            const p = projects[id];
            if (!p) return null;
            return (
              <RailProject key={id} project={p}>
                <RailLink
                  to="/project/$projectId"
                  params={{ projectId: id }}
                  label={i < 9 ? `${p.name}  (Ctrl+${i + 1})` : p.name}
                >
                  <ProjectMark project={p} dotClass="size-2.5" className="text-[15px]" />
                </RailLink>
              </RailProject>
            );
          })}
          <div className="flex-1" />
          {!timersOnTop && <TimerPill compact />}
          <UpdatePill compact />
          <ShortcutsButton onClick={shell.showShortcuts} className="mb-1" />
          <RailLink to="/settings" label="Settings">
            <Settings2 size={17} />
          </RailLink>
        </nav>
      </SidebarMenu>
    );
  }

  return (
    <div className="relative flex shrink-0" style={{ width: SIDEBAR_WIDTH.open }}>
      <SidebarMenu menu={sidebarMenu}>
        <nav
          aria-label="Sidebar"
          className="tex-sidebar @container/sidebar relative flex h-full min-w-0 flex-1 flex-col overflow-y-auto border-r border-line bg-sidebar px-3 pt-4 pb-3"
        >
          <div className="flex items-center gap-2 px-2 pb-3">
            <AppLogo size={30} className="hidden shrink-0 @[216px]/sidebar:block" />
            <span className="min-w-0 flex-1 truncate font-display text-[21px] tracking-wide text-accent">
              <Wordmark>Task Master</Wordmark>
            </span>
            <IconButton label="Collapse sidebar" onClick={onToggleCollapsed}>
              <PanelLeftClose size={16} />
            </IconButton>
          </div>
          <div className="flex gap-1.5 px-0.5 pb-4">
            <button
              type="button"
              onClick={() => shell.openNewTask()}
              title={withKeys(keymap, "newTask", "New task")}
              className={cx(
                "flex h-9 flex-1 items-center justify-center gap-2 rounded-[10px] bg-accent font-display text-[15px] tracking-wide text-accent-ink shadow-sm transition-colors hover:bg-accent-hover",
                FOCUS,
              )}
            >
              <Plus size={16} />
              New task
            </button>
            <button
              type="button"
              aria-label="Jump to"
              title={withKeys(keymap, "palette", "Jump to…")}
              onClick={shell.openPalette}
              className={cx(
                "flex size-9 items-center justify-center rounded-[10px] border border-line-strong text-ink-2 transition-colors hover:bg-hover hover:text-ink",
                FOCUS,
              )}
            >
              <NavIcon
                name="search"
                size={24}
                fallback={<Search size={26} className="clean:size-[18px]" />}
              />
            </button>
          </div>

          {timersOnTop && (
            <div className="px-0.5 pb-4 empty:hidden">
              <TimerPill />
            </div>
          )}

          <SortableList
            ids={pages}
            onMove={(id, over) => moveLayout("pages", id, over)}
            wholeRow
            className="flex flex-col gap-px"
          >
            {(id) => withPageMenu(id, pageRows[id])}
          </SortableList>

          {pages.length > 0 && shownSections.length > 0 && (
            <div className="mx-2 mt-4 mb-3 h-px bg-line" />
          )}

          {shownSections.map((id, i) => (
            <Fragment key={id}>
              {startsSmallGroup(shownSections[i - 1], id) && (
                <div className="mx-2 mt-4 mb-2 h-px bg-line" />
              )}
              {sectionBlocks[id]}
            </Fragment>
          ))}

          <div className="mt-auto flex flex-col gap-1 pt-4">
            {!timersOnTop && <TimerPill />}
            <UpdatePill />
            <div className="flex items-stretch gap-1">
              <div className="flex min-w-0 flex-1 flex-col [&>a]:flex-1">
                <NavItem
                  to="/settings"
                  icon={
                    <NavIcon
                      name="settings"
                      size={20}
                      fallback={<Settings2 size={20} className="shrink-0" />}
                    />
                  }
                  title={withKeys(keymap, "goSettings", "Settings")}
                >
                  <span className="font-display text-[15px] tracking-wide">Settings</span>
                </NavItem>
              </div>
              <ShortcutsButton onClick={shell.showShortcuts} matchRow />
            </div>
          </div>
        </nav>
      </SidebarMenu>
      <SidebarResizer />
    </div>
  );
}

/**
 * Shown above Settings when a newer release is waiting, downloading, or installed and needs a
 * restart. Clicking it does the next step (install, or restart) and opens Settings → About,
 * where the progress and any error show.
 */
function UpdatePill({ compact }: { compact?: boolean }) {
  const updates = useUpdates();
  const status = updates?.status;
  if (
    !updates ||
    !status ||
    (status.kind !== "available" && status.kind !== "installing" && status.kind !== "ready")
  )
    return null;
  const label =
    status.kind === "ready"
      ? `Restart to use ${status.update.version}`
      : status.kind === "installing"
        ? `Downloading ${status.update.version}${
            status.progress !== null ? ` · ${Math.round(status.progress * 100)}%` : "…"
          }`
        : `Update to ${status.update.version}`;
  return (
    <Link
      to="/settings"
      search={{}}
      hash="about"
      aria-label={label}
      title={label}
      onClick={() => {
        if (status.kind === "available") void updates.install();
        else if (status.kind === "ready") void updates.restart();
      }}
      className={cx(
        "flex items-center gap-2 rounded-lg border border-accent/50 bg-accent/10 text-accent hover:bg-accent/15",
        compact ? "size-9 justify-center" : "px-2.5 py-1.5 text-[13.5px]",
        FOCUS,
      )}
    >
      {status.kind === "installing" ? (
        <Loader2 size={compact ? 17 : 15} className="shrink-0 animate-spin" />
      ) : (
        <ArrowDownCircle size={compact ? 17 : 15} className="shrink-0" />
      )}
      {!compact && label}
    </Link>
  );
}

/** A project in the rail, which has no room to rename in place: the actions that need none. */
function RailProject({ project, children }: { project: Project; children: ReactNode }) {
  const store = useTaskStore();
  const shell = useShell();
  const navigate = useNavigate();
  return (
    <SidebarMenu
      menu={
        <>
          <MenuAction
            icon={<ExternalIcon size={14} />}
            onSelect={() =>
              void navigate({
                to: "/project/$projectId",
                params: { projectId: project.id },
                search: {},
              })
            }
          >
            Open
          </MenuAction>
          <MenuAction
            icon={<Plus size={14} />}
            onSelect={() => shell.openNewTask({ project_id: project.id })}
          >
            New task
          </MenuAction>
          <MenuAction
            icon={<ChartNoAxesCombined size={14} />}
            onSelect={() => void navigate({ to: "/metrics", search: { project: project.id } })}
          >
            Metrics
          </MenuAction>
          <MenuRule />
          <MenuAction
            icon={<Archive size={14} />}
            onSelect={() => void updateProject(store, project.id, [{ archived: true }])}
          >
            Archive
          </MenuAction>
          <MenuAction
            icon={<Trash2 size={14} />}
            danger
            onSelect={() => void deleteProject(store, project.id)}
          >
            Delete
          </MenuAction>
        </>
      }
    >
      <div className="flex shrink-0">{children}</div>
    </SidebarMenu>
  );
}

function RailLink({
  to,
  params,
  label,
  children,
}: {
  to: string;
  params?: Record<string, string>;
  label: string;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      params={params as never}
      search={{}}
      aria-label={label}
      title={label}
      className={cx(
        "flex size-9 shrink-0 items-center justify-center rounded-[9px] text-ink-2 hover:bg-hover hover:text-ink",
        FOCUS,
      )}
      activeProps={{ className: "bg-selected text-ink" }}
    >
      {children}
    </Link>
  );
}
