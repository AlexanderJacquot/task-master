import { useNavigate, useRouterState } from "@tanstack/react-router";
import { Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ExternalIcon, EditIcon as Pencil, DeleteIcon as Trash2 } from "../../components/TaskIcons";
import { InlineInput } from "../../components/ui";
import type { View } from "../../lib/types";
import { createView, deleteView, updateView } from "../../store/actions";
import { useTaskStore } from "../../store/context";
import { MenuAction, MenuRule, SidebarMenu } from "./SidebarMenu";

/** A saved view's row in the sidebar with its right-click menu; Rename edits in place. */
export function ViewMenu({ view, children }: { view: View; children: ReactNode }) {
  const store = useTaskStore();
  const navigate = useNavigate();
  const onPage = useRouterState({ select: (r) => r.location.pathname === `/view/${view.id}` });
  const [renaming, setRenaming] = useState(false);
  const open = (viewId: string) =>
    void navigate({ to: "/view/$viewId", params: { viewId }, search: {} });

  if (renaming) {
    return (
      <InlineInput
        initial={view.name}
        placeholder="View name"
        autoFocus
        className="my-px"
        onCommit={(name) => {
          setRenaming(false);
          const next = name.trim();
          if (next && next !== view.name) void updateView(store, view.id, [{ name: next }]);
        }}
        onCancel={() => setRenaming(false)}
      />
    );
  }

  return (
    <SidebarMenu
      menu={
        <>
          <MenuAction icon={<ExternalIcon size={14} />} onSelect={() => open(view.id)}>
            Open
          </MenuAction>
          <MenuAction icon={<Pencil size={14} />} onSelect={() => setRenaming(true)}>
            Rename
          </MenuAction>
          <MenuAction
            icon={<Copy size={14} />}
            onSelect={async () => {
              const id = await createView(store, `${view.name} copy`, view.spec);
              if (id) open(id);
            }}
          >
            Duplicate
          </MenuAction>
          <MenuRule />
          <MenuAction
            icon={<Trash2 size={14} />}
            danger
            onSelect={() => {
              // Leave first, so the page never flashes "not found" while the view goes.
              if (onPage) void navigate({ to: "/inbox", search: {} });
              void deleteView(store, view.id);
            }}
          >
            Delete view
          </MenuAction>
        </>
      }
    >
      <div className="flex flex-col">{children}</div>
    </SidebarMenu>
  );
}
