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
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { Copy, Folder, FolderPlus, LayoutTemplate, Presentation, Users } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import {
  type PointerEventHandler,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  FolderOpenIcon,
  MoreIcon as MoreHorizontal,
  EditIcon as Pencil,
  AddIcon as Plus,
  DeleteIcon as Trash2,
} from "../../components/TaskIcons";
import {
  cx,
  FOCUS,
  InlineInput,
  MENU,
  MENU_DANGER,
  MENU_ITEM,
  MENU_LABEL,
  MENU_SEPARATOR,
} from "../../components/ui";
import { ZoomDragOverlay } from "../../components/ZoomDragOverlay";
import { boardTitle } from "../../lib/boards";
import {
  type FolderNode,
  folderAndInside,
  folderOptions,
  notesInside,
  noteTree,
} from "../../lib/notes";
import type { Board, BoardFolder, Space } from "../../lib/types";
import {
  createBoardFolder,
  deleteBoard,
  deleteBoardFolder,
  moveBoard,
  updateBoard,
  updateBoardFolder,
} from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";
import { useReadOnly, useViewer } from "../../store/readOnly";
import { DROP_OVER_CLASS, useTaskDropTarget } from "../shell/taskDrop";
import { FOLD_CHILDREN_CLASS, FoldChevron } from "../sidebar/FoldChevron";
import { activeClass, rowBaseClass } from "../sidebar/rows";
import { shareToTeam } from "../team/ShareHost";
import { newBoard } from "./NewBoardHost";
import { useDuplicateBoard, useSaveAsTemplate } from "./useBoards";

const FOLDERS_KEY = "task-master.board-folders-open";

function loadOpenFolders(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}

/** Which folders are unfolded, remembered per machine. Folders start open. */
function useOpenFolders(): [(id: string) => boolean, (id: string, open: boolean) => void] {
  const [open, setOpen] = useState(loadOpenFolders);
  const set = (id: string, value: boolean) => {
    const next = { ...open, [id]: value };
    setOpen(next);
    try {
      localStorage.setItem(FOLDERS_KEY, JSON.stringify(next));
    } catch {
      // Not remembered; fine.
    }
  };
  return [(id) => open[id] ?? true, set];
}

const toolClass = cx(
  "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-hover hover:text-ink",
  "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100",
  FOCUS,
);

type FolderChoice = { folder: BoardFolder; path: string };

/** A ⋯ menu's "Move to" list. */
function MoveItems({
  current,
  top,
  targets,
  onMove,
}: {
  current: string | null;
  top: string;
  targets: FolderChoice[];
  onMove(folderId: string | null): void;
}) {
  if (!targets.length && !current) return null;
  return (
    <>
      <DropdownMenu.Separator className={MENU_SEPARATOR} />
      <div className={MENU_LABEL}>Move to</div>
      {current && (
        <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onMove(null)}>
          <Folder size={14} /> {top}
        </DropdownMenu.Item>
      )}
      {targets
        .filter((f) => f.folder.id !== current)
        .map((f) => (
          <DropdownMenu.Item
            key={f.folder.id}
            className={MENU_ITEM}
            onSelect={() => onMove(f.folder.id)}
          >
            <Folder size={14} /> <span className="truncate">{f.path}</span>
          </DropdownMenu.Item>
        ))}
    </>
  );
}

function RowMenu({
  label,
  open,
  onOpenChange,
  children,
}: {
  label: string;
  open: boolean;
  onOpenChange(open: boolean): void;
  children: ReactNode;
}) {
  return (
    <DropdownMenu.Root open={open} onOpenChange={onOpenChange} modal={false}>
      <DropdownMenu.Trigger aria-label={label} className={toolClass}>
        <MoreHorizontal size={15} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={4} className={cx(MENU, "min-w-44")}>
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const FOLDER_PREFIX = "folder:";

function BoardRow({ board, folders }: { board: Board; folders: FolderChoice[] }) {
  const store = useTaskStore();
  const navigate = useNavigate();
  const duplicate = useDuplicateBoard();
  const saveAsTemplate = useSaveAsTemplate();
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const shareable = useStoreState((s) => s.team !== null && !s.teamIds[board.id]);
  const active = useRouterState({ select: (r) => r.location.pathname === `/board/${board.id}` });
  const readOnly = useReadOnly(board.id);
  const drag = useDraggable({ id: board.id, disabled: readOnly });
  const taskDrop = useTaskDropTarget({ kind: "board", id: board.id });
  if (renaming) {
    return (
      <InlineInput
        initial={board.title}
        placeholder="Board title"
        autoFocus
        className="my-px"
        onCommit={(title) => {
          setRenaming(false);
          if (title.trim() !== board.title) void updateBoard(store, board.id, [{ title }]);
        }}
        onCancel={() => setRenaming(false)}
      />
    );
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: right-click anywhere on the row; the ⋯ button is the keyboard way in.
    <div
      ref={drag.setNodeRef}
      data-board-row={board.id}
      {...taskDrop.props}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu(true);
      }}
      // Pointer drag only: the link keeps Enter and keyboard focus to itself.
      onPointerDown={drag.listeners?.onPointerDown as PointerEventHandler | undefined}
      className={cx(
        rowBaseClass,
        "relative pr-1",
        active && activeClass,
        drag.isDragging && "opacity-40",
        taskDrop.isOver && DROP_OVER_CLASS,
      )}
    >
      <Link
        to="/board/$boardId"
        params={{ boardId: board.id }}
        search={{}}
        title={boardTitle(board)}
        className={cx("flex min-w-0 flex-1 items-center gap-2.5 py-[5px]", FOCUS)}
      >
        <Presentation size={14} className="shrink-0" />
        <span className={cx("min-w-0 flex-1 truncate", !board.title.trim() && "text-ink-3 italic")}>
          {boardTitle(board)}
        </span>
      </Link>
      {!readOnly && (
        <RowMenu label={`${boardTitle(board)} actions`} open={menu} onOpenChange={setMenu}>
          <DropdownMenu.Item className={MENU_ITEM} onSelect={() => setRenaming(true)}>
            <Pencil size={14} /> Rename
          </DropdownMenu.Item>
          <DropdownMenu.Item className={MENU_ITEM} onSelect={() => void duplicate(board.id)}>
            <Copy size={14} /> Duplicate
          </DropdownMenu.Item>
          <DropdownMenu.Item className={MENU_ITEM} onSelect={() => void saveAsTemplate(board.id)}>
            <LayoutTemplate size={14} /> Save as template
          </DropdownMenu.Item>
          {shareable && (
            <DropdownMenu.Item
              className={MENU_ITEM}
              onSelect={() => shareToTeam("board", board.id)}
            >
              <Users size={14} /> Share to team
            </DropdownMenu.Item>
          )}
          <MoveItems
            current={board.folder_id}
            top="No folder"
            targets={folders}
            onMove={(id) => void moveBoard(store, board.id, id)}
          />
          <DropdownMenu.Separator className={MENU_SEPARATOR} />
          <DropdownMenu.Item
            className={cx(MENU_ITEM, MENU_DANGER)}
            onSelect={() => {
              void deleteBoard(store, board.id);
              if (active) void navigate({ to: "/inbox", search: {} });
            }}
          >
            <Trash2 size={14} /> Delete
          </DropdownMenu.Item>
        </RowMenu>
      )}
    </div>
  );
}

function FolderRow({
  folder,
  folders,
  count,
  open,
  onToggle,
  space,
  children,
}: {
  folder: BoardFolder;
  folders: FolderChoice[];
  /** Boards inside, subfolders included. */
  count: number;
  open: boolean;
  onToggle(open: boolean): void;
  space: Space;
  children: ReactNode;
}) {
  const store = useTaskStore();
  const all = useStoreState((s) => s.board_folders);
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [addingFolder, setAddingFolder] = useState(false);
  const readOnly = useReadOnly(folder.id);
  const drop = useDroppable({ id: `${FOLDER_PREFIX}${folder.id}` });
  const blocked = folderAndInside(all, folder.id);
  return (
    <div>
      {renaming ? (
        <InlineInput
          initial={folder.name}
          placeholder="Folder name"
          autoFocus
          className="my-px"
          onCommit={(name) => {
            setRenaming(false);
            const next = name.trim();
            if (next && next !== folder.name)
              void updateBoardFolder(store, folder.id, [{ name: next }]);
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        // biome-ignore lint/a11y/noStaticElementInteractions: right-click anywhere on the row; the ⋯ button is the keyboard way in.
        <div
          ref={drop.setNodeRef}
          data-board-folder={folder.id}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu(true);
          }}
          className={cx(rowBaseClass, "relative pr-1", drop.isOver && DROP_OVER_CLASS)}
        >
          <button
            type="button"
            aria-expanded={open}
            onClick={() => onToggle(!open)}
            onDoubleClick={() => !readOnly && setRenaming(true)}
            className={cx("flex min-w-0 flex-1 items-center gap-2.5 py-[5px] text-left", FOCUS)}
          >
            <FoldChevron open={open} size={12} />
            {open ? (
              <FolderOpenIcon size={14} className="shrink-0" />
            ) : (
              <Folder size={14} className="shrink-0" />
            )}
            <span className="min-w-0 flex-1 truncate">{folder.name}</span>
          </button>
          {!readOnly && (
            <RowMenu label={`${folder.name} actions`} open={menu} onOpenChange={setMenu}>
              <DropdownMenu.Item
                className={MENU_ITEM}
                onSelect={() => {
                  onToggle(true);
                  newBoard({ folder_id: folder.id });
                }}
              >
                <Plus size={14} /> New board here
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={MENU_ITEM}
                onSelect={() => {
                  onToggle(true);
                  setAddingFolder(true);
                }}
              >
                <FolderPlus size={14} /> New folder inside
              </DropdownMenu.Item>
              <DropdownMenu.Item className={MENU_ITEM} onSelect={() => setRenaming(true)}>
                <Pencil size={14} /> Rename
              </DropdownMenu.Item>
              <MoveItems
                current={folder.parent_id}
                top="Top level"
                targets={folders.filter((f) => !blocked.has(f.folder.id))}
                onMove={(parent_id) => void updateBoardFolder(store, folder.id, [{ parent_id }])}
              />
              <DropdownMenu.Separator className={MENU_SEPARATOR} />
              <DropdownMenu.Item
                className={cx(MENU_ITEM, MENU_DANGER)}
                title="Its boards and folders move up one level"
                onSelect={() => void deleteBoardFolder(store, folder.id)}
              >
                <Trash2 size={14} /> Delete folder
              </DropdownMenu.Item>
            </RowMenu>
          )}
          <span className="w-5 text-right text-[12.5px] text-ink-3 tabular-nums">
            {count > 0 ? count : ""}
          </span>
        </div>
      )}
      {open && (
        <div className={FOLD_CHILDREN_CLASS}>
          {children}
          {addingFolder && (
            <InlineInput
              initial=""
              placeholder="Folder name"
              autoFocus
              className="my-px"
              onCommit={(name) => {
                setAddingFolder(false);
                void createBoardFolder(store, name, space, folder.id);
              }}
              onCancel={() => setAddingFolder(false)}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** While a board in a folder is dragged: a strip that takes it out of any folder. */
function TopLevelDrop() {
  const drop = useDroppable({ id: FOLDER_PREFIX });
  return (
    <p
      ref={drop.setNodeRef}
      className={cx(
        "rounded-lg border border-dashed border-line-strong px-2.5 py-1 text-[12.5px] text-ink-3",
        drop.isOver && DROP_OVER_CLASS,
      )}
    >
      Drop here for no folder
    </p>
  );
}

/** The sidebar's Boards (ADR 043): the folder tree, then the boards outside any folder. */
export function BoardsTree({
  space = "personal",
  addingFolder = false,
  onAddingFolder,
}: {
  space?: Space;
  addingFolder?: boolean;
  onAddingFolder?: (adding: boolean) => void;
} = {}) {
  const store = useTaskStore();
  const boards = useStoreState((s) => s.boards);
  const folders = useStoreState((s) => s.board_folders);
  const teamIds = useStoreState((s) => s.teamIds);
  const viewer = useViewer();
  const [isOpen, setOpen] = useOpenFolders();
  // Personal and team boards show in their own sections (ADR 033).
  const { tree, choices } = useMemo(() => {
    const mine = (id: string) => (teamIds[id] === true) === (space === "team");
    const own = Object.values(folders).filter((f) => mine(f.id));
    return {
      tree: noteTree(
        Object.values(boards).filter((b) => mine(b.id) && !b.is_template),
        own,
      ),
      choices: folderOptions(Object.fromEntries(own.map((f) => [f.id, f]))),
    };
  }, [boards, folders, teamIds, space]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const [dragged, setDragged] = useState<string | null>(null);
  // A drop ends with a click on the dragged link: cancel its navigation (see ProjectTree).
  const droppedAt = useRef(0);
  useEffect(() => {
    const onClick = (e: globalThis.MouseEvent) => {
      if (Date.now() - droppedAt.current < 250) e.preventDefault();
    };
    window.addEventListener("click", onClick, { capture: true });
    return () => window.removeEventListener("click", onClick, { capture: true });
  }, []);
  const end = () => {
    droppedAt.current = Date.now();
    setDragged(null);
  };
  const draggedBoard = dragged ? boards[dragged] : undefined;

  const renderFolder = (node: FolderNode<Board, BoardFolder>): ReactNode => (
    <FolderRow
      key={node.folder.id}
      folder={node.folder}
      folders={choices}
      count={notesInside(node)}
      open={isOpen(node.folder.id)}
      onToggle={(open) => setOpen(node.folder.id, open)}
      space={space}
    >
      {node.children.map((child) => renderFolder(child))}
      {node.notes.map((b) => (
        <BoardRow key={b.id} board={b} folders={choices} />
      ))}
    </FolderRow>
  );

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={(event: DragStartEvent) => {
        droppedAt.current = Number.POSITIVE_INFINITY;
        setDragged(String(event.active.id));
      }}
      onDragEnd={(event: DragEndEvent) => {
        const over = event.over ? String(event.over.id) : "";
        end();
        if (!over.startsWith(FOLDER_PREFIX)) return;
        const folderId = over.slice(FOLDER_PREFIX.length) || null;
        if (folderId) setOpen(folderId, true);
        void moveBoard(store, String(event.active.id), folderId);
      }}
      onDragCancel={end}
    >
      {tree.folders.map((node) => renderFolder(node))}
      {tree.loose.map((b) => (
        <BoardRow key={b.id} board={b} folders={choices} />
      ))}
      {draggedBoard?.folder_id && <TopLevelDrop />}
      <ZoomDragOverlay dropAnimation={null}>
        {draggedBoard && (
          <div className="flex items-center gap-2.5 rounded-lg border border-line-strong bg-overlay px-2.5 py-[5px] text-ink shadow-lg shadow-black/20">
            <Presentation size={14} className="shrink-0" />
            <span className="max-w-52 truncate">{boardTitle(draggedBoard)}</span>
          </div>
        )}
      </ZoomDragOverlay>
      {space === "team" && viewer ? (
        !tree.loose.length &&
        !tree.folders.length && (
          <p className="px-2.5 py-1 text-[12.5px] text-ink-3">No boards yet.</p>
        )
      ) : space === "team" ? (
        <button
          type="button"
          onClick={() => newBoard({ space })}
          className={cx(
            "flex items-center gap-2 rounded-lg px-2.5 py-1 text-left text-[12.5px] text-ink-3 hover:bg-hover hover:text-ink",
            FOCUS,
          )}
        >
          <Plus size={13} /> New team board
        </button>
      ) : (
        !tree.loose.length &&
        !tree.folders.length &&
        !addingFolder && (
          <p className="px-2.5 py-1 text-[12.5px] text-ink-3">
            Whiteboards to think on. Use + to start one.
          </p>
        )
      )}
      {addingFolder && (
        <InlineInput
          initial=""
          placeholder="Folder name"
          autoFocus
          className="mt-1"
          onCommit={(name) => {
            onAddingFolder?.(false);
            void createBoardFolder(store, name, space);
          }}
          onCancel={() => onAddingFolder?.(false)}
        />
      )}
    </DndContext>
  );
}
