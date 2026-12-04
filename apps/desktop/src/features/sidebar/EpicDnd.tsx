import { DndContext, PointerSensor, useDraggable, useSensor, useSensors } from "@dnd-kit/core";
import { type ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useDropClickGuard } from "../../components/dropClickGuard";
import { cx } from "../../components/ui";
import { ZoomDragOverlay } from "../../components/ZoomDragOverlay";
import { useStoreState, useTaskStore } from "../../store/context";
import { EpicMark } from "../organize/EpicMark";
import { applyEpicDrop, finishEpicDrag, startEpicDrag } from "./epicDrag";

/** An epic row that can be dragged onto a project (see `epicDrag.ts`). */
export function DraggableEpic({ id, children }: { id: string; children: ReactNode }) {
  const { listeners, setNodeRef, isDragging } = useDraggable({ id });
  return (
    // Pointer drag only: the link inside keeps Enter/Space to itself. The epic page's Home
    // project field is the keyboard's way.
    <div
      ref={setNodeRef}
      onPointerDown={listeners?.onPointerDown as React.PointerEventHandler | undefined}
      className={cx("flex flex-col", isDragging && "opacity-50")}
    >
      {children}
    </div>
  );
}

/** The drag context of the sidebar's epic rows. */
export function EpicDnd({ children }: { children: ReactNode }) {
  const store = useTaskStore();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const click = useDropClickGuard();
  const [dragged, setDragged] = useState<string | null>(null);
  const epic = useStoreState((s) => (dragged ? s.epics[dragged] : undefined));
  // Folding the section away mid-drag ends it.
  useEffect(() => () => void finishEpicDrag(), []);

  const end = () => {
    click.release();
    setDragged(null);
    return finishEpicDrag();
  };

  return (
    <DndContext
      sensors={sensors}
      // The sidebar scrolls only near its very edges, so the targets hold still elsewhere.
      autoScroll={{ threshold: { x: 0, y: 0.1 } }}
      onDragStart={({ active }) => {
        click.arm();
        setDragged(String(active.id));
        startEpicDrag(String(active.id));
      }}
      onDragEnd={({ active }) => {
        const projectId = end();
        if (projectId) void applyEpicDrop(store, String(active.id), projectId);
      }}
      onDragCancel={() => void end()}
    >
      {children}
      {/* On the body: the sidebar is a size container, which must not place the overlay. */}
      {createPortal(
        <ZoomDragOverlay dropAnimation={null}>
          {epic && (
            // Below the pointer, so the target under it stays in sight.
            <div className="pointer-events-none flex w-fit max-w-full translate-x-3 translate-y-6 items-center gap-2 rounded-lg border border-line-strong bg-raised px-2.5 py-[5px] text-ink shadow-lg shadow-black/20">
              <EpicMark epic={epic} />
              <span className="min-w-0 truncate">{epic.name}</span>
            </div>
          )}
        </ZoomDragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}
