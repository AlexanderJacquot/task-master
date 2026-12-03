// Right-click menus for the sidebar's elements. Rows with a ⋯ button (projects, tags, notes,
// boards) open that menu instead; everything else gets one of these, at the pointer.

import { useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, EyeOff } from "lucide-react";
import { ContextMenu } from "radix-ui";
import type { ReactNode } from "react";
import { NO_ROW_DRAG } from "../../components/SortableList";
import { ExternalIcon, SettingsIcon } from "../../components/TaskIcons";
import { cx, MENU, MENU_DANGER, MENU_ITEM, MENU_SEPARATOR } from "../../components/ui";
import {
  type SidebarList,
  type SidebarListKey,
  type SidebarPage,
  type SidebarSection,
  useSidebarLayout,
  visibleEntries,
} from "../../lib/sidebarLayout";
import { useStoreState } from "../../store/context";

/**
 * Gives its child (one DOM element, which takes the ref and the handlers) a right-click
 * menu. Nested ones are fine: the innermost wins.
 */
export function SidebarMenu({ menu, children }: { menu: ReactNode; children: ReactNode }) {
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          {...NO_ROW_DRAG}
          className={cx(MENU, "min-w-48")}
          // React bubbles this through the portal: without it, a right-click inside the
          // menu would open the menu of whatever the row sits in.
          onContextMenu={(e) => e.preventDefault()}
          // A name field or dialog that an item opened keeps the focus.
          onCloseAutoFocus={(e) => {
            const focused = document.activeElement;
            const menuNode = e.target as Node;
            if (focused && focused !== document.body && !menuNode.contains(focused))
              e.preventDefault();
          }}
        >
          {menu}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

export function MenuAction({
  icon,
  danger,
  onSelect,
  children,
}: {
  icon: ReactNode;
  danger?: boolean;
  onSelect(): void;
  children: ReactNode;
}) {
  return (
    <ContextMenu.Item className={cx(MENU_ITEM, danger && MENU_DANGER)} onSelect={onSelect}>
      {icon}
      {children}
    </ContextMenu.Item>
  );
}

export function MenuRule() {
  return <ContextMenu.Separator className={MENU_SEPARATOR} />;
}

export function FoldAction({ open, onToggle }: { open: boolean; onToggle(): void }) {
  return (
    <MenuAction
      icon={open ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
      onSelect={onToggle}
    >
      {open ? "Collapse" : "Expand"}
    </MenuAction>
  );
}

export function SidebarSettingsAction() {
  const navigate = useNavigate();
  return (
    <MenuAction
      icon={<SettingsIcon size={14} />}
      onSelect={() => void navigate({ to: "/settings", search: {}, hash: "sidebar" })}
    >
      Customize sidebar…
    </MenuAction>
  );
}

/** Reorder or hide an entry of one of the sidebar's two lists (as Settings → Sidebar does). */
function LayoutActions({ list, id }: { list: SidebarListKey; id: string }) {
  const entries = useSidebarLayout((s) => s.layout[list]) as SidebarList<string>;
  const move = useSidebarLayout((s) => s.move);
  const setHidden = useSidebarLayout((s) => s.setHidden);
  const hasTeam = useStoreState((s) => s.team !== null);
  // Without a team its section is not drawn: moving past it would seem to do nothing.
  const shown = visibleEntries(entries).filter((e) => e !== "team" || hasTeam);
  const at = shown.indexOf(id);
  const above = shown[at - 1];
  const below = shown[at + 1];
  return (
    <>
      {above && (
        <MenuAction icon={<ArrowUp size={14} />} onSelect={() => move(list, id, above)}>
          Move up
        </MenuAction>
      )}
      {below && (
        <MenuAction icon={<ArrowDown size={14} />} onSelect={() => move(list, id, below)}>
          Move down
        </MenuAction>
      )}
      <MenuAction icon={<EyeOff size={14} />} onSelect={() => setHidden(list, id, true)}>
        Hide from sidebar
      </MenuAction>
      <SidebarSettingsAction />
    </>
  );
}

const PAGE_PATHS: Partial<Record<SidebarPage, string>> = {
  inbox: "/inbox",
  today: "/today",
  calendar: "/calendar",
  all: "/all",
  lineage: "/lineage",
  roadmap: "/roadmap",
  scribe: "/scribe",
  agents: "/agents",
  metrics: "/metrics",
};

/** A page link at the top of the sidebar (or in the rail). `actions` come before the rest. */
export function PageMenu({
  id,
  actions,
  children,
}: {
  id: SidebarPage;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const to = PAGE_PATHS[id];
  return (
    <SidebarMenu
      menu={
        <>
          {to && (
            <MenuAction
              icon={<ExternalIcon size={14} />}
              onSelect={() => void navigate({ to, search: {} })}
            >
              Open
            </MenuAction>
          )}
          {actions}
          {(to || actions) && <MenuRule />}
          <LayoutActions list="pages" id={id} />
        </>
      }
    >
      {children}
    </SidebarMenu>
  );
}

/** A section's header. `actions` come before reordering and hiding. */
export function SectionMenu({
  id,
  actions,
  children,
}: {
  id: SidebarSection;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <SidebarMenu
      menu={
        <>
          {actions}
          <MenuRule />
          <LayoutActions list="sections" id={id} />
        </>
      }
    >
      {children}
    </SidebarMenu>
  );
}
