import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronLeft, ChevronRight, Frame, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { cx, FOCUS, IconButton } from "../../components/ui";
import type { BoardController } from "./engine/controller";
import type { Scene } from "./engine/scene";

const ROW = 32;
const PANEL =
  "select-none rounded-xl border border-line-strong bg-overlay p-1 shadow-lg shadow-black/10";

/**
 * The board's frames, in reading order: click one to look at it, ←/→ for its neighbours.
 * `closeOnPick` folds the list once one is picked (a phone, where it covers the board).
 */
export function FramesPanel({
  board,
  scene,
  closeOnPick = false,
}: {
  board: BoardController;
  scene: Scene;
  closeOnPick?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { version } = scene;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when the scene changes
  const frames = useMemo(() => scene.frames(), [scene, version]);
  const list = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: frames.length,
    getScrollElement: () => list.current,
    estimateSize: () => ROW,
    enabled: open,
    overscan: 8,
  });
  if (!frames.length) return null;
  if (!open) {
    return (
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen(true)}
        title="Frames (← and → go from one to the next)"
        className={cx(
          PANEL,
          "flex h-9 items-center gap-2 px-3 text-[13px] text-ink-2 hover:text-ink",
          FOCUS,
        )}
      >
        <Frame size={15} /> Frames <span className="text-ink-3 tabular-nums">{frames.length}</span>
      </button>
    );
  }
  return (
    <section aria-label="Frames" className={cx(PANEL, "w-60")}>
      <div className="flex items-center gap-1 pl-2">
        <h2 className="flex-1 text-[13px] font-medium text-ink-2">Frames</h2>
        <IconButton label="Previous frame" onClick={() => board.stepFrame(-1)}>
          <ChevronLeft size={15} />
        </IconButton>
        <IconButton label="Next frame" onClick={() => board.stepFrame(1)}>
          <ChevronRight size={15} />
        </IconButton>
        <IconButton label="Close frames" onClick={() => setOpen(false)}>
          <X size={15} />
        </IconButton>
      </div>
      <div ref={list} className="max-h-[50vh] overflow-y-auto overscroll-contain">
        <ul className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const frame = frames[item.index];
            if (!frame) return null;
            return (
              <li
                key={frame.id}
                className="absolute inset-x-0"
                style={{ top: item.start, height: ROW }}
              >
                <button
                  type="button"
                  aria-current={frame.id === board.shownFrame || undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    board.goToFrame(frame.id);
                    if (closeOnPick) setOpen(false);
                  }}
                  className={cx(
                    "flex h-full w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-hover",
                    frame.id === board.shownFrame ? "bg-hover text-ink" : "text-ink-2",
                    FOCUS,
                  )}
                >
                  <span className="w-5 shrink-0 text-right text-ink-3 tabular-nums">
                    {item.index + 1}
                  </span>
                  <span className={cx("truncate", !frame.text?.trim() && "text-ink-3 italic")}>
                    {frame.text?.trim() || "Untitled frame"}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
