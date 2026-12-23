import { useNavigate, useRouterState } from "@tanstack/react-router";
import { CircleCheck, CircleSlash, RotateCcw } from "lucide-react";
import { ContextMenu } from "radix-ui";
import { type ReactNode, useState } from "react";
import {
  ExternalIcon,
  EditIcon as Pencil,
  AddIcon as Plus,
  RoadmapIcon,
  DeleteIcon as Trash2,
} from "../../components/TaskIcons";
import { cx, InlineInput } from "../../components/ui";
import type { Epic, EpicState } from "../../lib/types";
import { deleteEpic, updateEpic } from "../../store/actions";
import { useTaskStore } from "../../store/context";
import { useReadOnly } from "../../store/readOnly";
import { EPIC_SHAPES } from "../organize/EpicMark";
import { PROJECT_COLORS } from "../organize/projectColors";
import { useShell } from "../shell/shellContext";
import { MenuAction, MenuRule, SidebarMenu } from "./SidebarMenu";

const STATE_ACTIONS: Array<{ state: EpicState; label: string; icon: ReactNode }> = [
  { state: "active", label: "Reactivate", icon: <RotateCcw size={14} /> },
  { state: "done", label: "Mark done", icon: <CircleCheck size={14} /> },
  { state: "dropped", label: "Drop", icon: <CircleSlash size={14} /> },
];

/** An epic's row in the sidebar with its right-click menu; Rename edits the name in place. */
export function EpicMenu({ epic, children }: { epic: Epic; children: ReactNode }) {
  const store = useTaskStore();
  const shell = useShell();
  const navigate = useNavigate();
  const onPage = useRouterState({ select: (r) => r.location.pathname === `/epic/${epic.id}` });
  const [renaming, setRenaming] = useState(false);
  const readOnly = useReadOnly(epic.id);

  if (renaming) {
    return (
      <InlineInput
        initial={epic.name}
        placeholder="Epic name"
        autoFocus
        className="my-px"
        onCommit={(name) => {
          setRenaming(false);
          const next = name.trim();
          if (next && next !== epic.name) void updateEpic(store, epic.id, [{ name: next }]);
        }}
        onCancel={() => setRenaming(false)}
      />
    );
  }

  return (
    <SidebarMenu
      menu={
        <>
          <MenuAction
            icon={<ExternalIcon size={14} />}
            onSelect={() =>
              void navigate({ to: "/epic/$epicId", params: { epicId: epic.id }, search: {} })
            }
          >
            Open
          </MenuAction>
          {!readOnly && (
            <>
              <MenuAction
                icon={<Plus size={14} />}
                onSelect={() => shell.openNewTask({ epic_id: epic.id })}
              >
                New task
              </MenuAction>
              <MenuAction icon={<Pencil size={14} />} onSelect={() => setRenaming(true)}>
                Rename
              </MenuAction>
              <div className="grid grid-cols-5 gap-1.5 px-2 py-2">
                {PROJECT_COLORS.map((color) => (
                  <ContextMenu.Item
                    key={color}
                    aria-label={`Color ${color}`}
                    onSelect={() => void updateEpic(store, epic.id, [{ color }])}
                    className={cx(
                      "size-5 rounded-full outline-none data-highlighted:ring-2 data-highlighted:ring-ink-3",
                      epic.color === color && "ring-2 ring-ink ring-offset-1 ring-offset-overlay",
                    )}
                    style={{ background: color }}
                  />
                ))}
                {Object.entries(EPIC_SHAPES).map(([value, Shape]) => (
                  <ContextMenu.Item
                    key={value}
                    aria-label={`Shape ${value}`}
                    onSelect={() =>
                      void updateEpic(store, epic.id, [
                        { icon: value === "diamond" ? null : value },
                      ])
                    }
                    className={cx(
                      "flex size-6 items-center justify-center rounded-md outline-none data-highlighted:bg-hover",
                      (epic.icon ?? "diamond") === value && "bg-hover ring-1 ring-line-strong",
                    )}
                  >
                    <Shape size={15} style={epic.color ? { color: epic.color } : undefined} />
                  </ContextMenu.Item>
                ))}
              </div>
              {epic.color && (
                <ContextMenu.Item
                  className="rounded-lg px-2.5 py-1 text-center text-xs text-ink-3 outline-none data-highlighted:bg-hover"
                  onSelect={() => void updateEpic(store, epic.id, [{ color: null }])}
                >
                  Default color
                </ContextMenu.Item>
              )}
            </>
          )}
          <MenuRule />
          <MenuAction
            icon={<RoadmapIcon size={14} />}
            onSelect={() => void navigate({ to: "/roadmap", search: { epic: epic.id } })}
          >
            Timeline
          </MenuAction>
          {!readOnly && (
            <>
              {STATE_ACTIONS.filter((a) => a.state !== epic.state).map((a) => (
                <MenuAction
                  key={a.state}
                  icon={a.icon}
                  onSelect={() => void updateEpic(store, epic.id, [{ state: a.state }])}
                >
                  {a.label}
                </MenuAction>
              ))}
              <MenuRule />
              <MenuAction
                icon={<Trash2 size={14} />}
                danger
                onSelect={() => {
                  // Leave first, so the page never flashes "not found" while the epic goes.
                  if (onPage) void navigate({ to: "/inbox", search: {} });
                  void deleteEpic(store, epic.id);
                }}
              >
                Delete epic
              </MenuAction>
            </>
          )}
        </>
      }
    >
      <div className="flex flex-col">{children}</div>
    </SidebarMenu>
  );
}
