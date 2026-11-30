import { Presentation } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { EditIcon as Pencil, DeleteIcon as Trash2 } from "../../components/TaskIcons";
import { cx, FOCUS, IconButton, INPUT, NO_TEXT_PREDICTION } from "../../components/ui";
import { boardTitle } from "../../lib/boards";
import type { Board } from "../../lib/types";
import { createBoard, deleteBoard, type NewBoardInput } from "../../store/actions";
import { useStoreState, useTaskStore } from "../../store/context";
import { exportCanvas, shotOf } from "./engine/export";
import { Scene } from "./engine/scene";
import { BUILT_IN, type BuiltInTemplate, templateElements } from "./templates";

/** Own templates listed at most; more are found by their name. */
const MOST = 60;
/** With more than this, there is a box to find one. */
const FEW = 8;
const THUMB = { w: 168, h: 96 };
const TILE =
  "flex flex-col gap-1.5 rounded-xl border border-line p-2 text-left hover:border-line-strong hover:bg-hover";

/** A template, small. */
function Thumbnail({ template }: { template: BuiltInTemplate }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const g = canvas?.getContext("2d");
    if (!canvas || !g) return;
    const scene = new Scene();
    scene.load(templateElements(template));
    const measure = (text: string, font: string) => {
      g.font = font;
      return g.measureText(text).width;
    };
    const shot = shotOf(scene, { kind: "board" }, measure);
    if (!shot) return;
    const fit = Math.min(THUMB.w / shot.area.w, THUMB.h / shot.area.h);
    const scale = fit * Math.min(2, devicePixelRatio);
    exportCanvas(canvas, shot, scene, { measure }, { page: false, scale });
    canvas.style.width = `${shot.area.w * fit}px`;
    canvas.style.height = `${shot.area.h * fit}px`;
  }, [template]);
  return (
    <span
      aria-hidden
      className="flex items-center justify-center rounded-lg bg-[#fafafa]"
      style={{ height: THUMB.h + 8 }}
    >
      <canvas ref={ref} width={1} height={1} />
    </span>
  );
}

/** What a new board starts from: nothing, or a template. */
export default function NewBoardDialog({
  input,
  onOpen,
  onClose,
}: {
  input: NewBoardInput;
  onOpen(boardId: string): void;
  onClose(): void;
}) {
  const store = useTaskStore();
  const boards = useStoreState((s) => s.boards);
  const teamIds = useStoreState((s) => s.teamIds);
  const [query, setQuery] = useState("");
  const { owner, folder_id } = input;
  const at = owner?.project ?? owner?.epic ?? owner?.task ?? folder_id;
  const team = input.space ? input.space === "team" : !!at && teamIds[at] === true;
  const own = useMemo(
    () =>
      Object.values(boards)
        .filter((b) => b.is_template && (teamIds[b.id] === true) === team)
        .sort((a, b) => boardTitle(a).localeCompare(boardTitle(b))),
    [boards, teamIds, team],
  );
  const words = query.trim().toLowerCase();
  const found = own.filter((b) => boardTitle(b).toLowerCase().includes(words));

  const make = (template?: NewBoardInput["template"]) => {
    onClose();
    void createBoard(store, { ...input, ...(template && { template }) }).then(
      (id) => id && onOpen(id),
    );
  };
  const copy = (board: Board) =>
    make({ from: { board: board.id }, name: board.title, background: board.background });

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-4rem)] w-[40rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-line-strong bg-overlay p-5 shadow-xl"
        >
          <Dialog.Title className="mb-3 font-display text-[18px]">
            {team ? "New team board" : "New board"}
          </Dialog.Title>
          <div className="min-h-0 overflow-y-auto overscroll-contain">
            <div className="grid grid-cols-3 gap-2">
              <button type="button" className={cx(TILE, FOCUS)} onClick={() => make()}>
                <span
                  aria-hidden
                  className="flex items-center justify-center rounded-lg border border-dashed border-line-strong text-ink-3"
                  style={{ height: THUMB.h + 8 }}
                >
                  <Presentation size={22} />
                </span>
                <span className="text-[13.5px] font-medium">Blank</span>
              </button>
              {BUILT_IN.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  title={t.about}
                  className={cx(TILE, FOCUS)}
                  onClick={() =>
                    make({ from: { built_in: t.key }, name: t.name, background: t.background })
                  }
                >
                  <Thumbnail template={t} />
                  <span className="truncate text-[13.5px] font-medium">{t.name}</span>
                </button>
              ))}
            </div>
            <h3 className="mt-4 mb-1 text-[13px] text-ink-3">
              {team ? "Team templates" : "Your templates"}
            </h3>
            {own.length > FEW && (
              <input
                {...NO_TEXT_PREDICTION}
                aria-label="Find a template"
                placeholder="Find a template"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className={cx(INPUT, "mb-1 w-full")}
              />
            )}
            {own.length === 0 ? (
              <p className="text-[13px] text-ink-3">
                Save a board as a template from its menu, and it shows here.
              </p>
            ) : (
              <ul>
                {found.slice(0, MOST).map((b) => (
                  <li key={b.id} className="flex items-center gap-1 rounded-lg hover:bg-hover">
                    <button
                      type="button"
                      onClick={() => copy(b)}
                      className={cx(
                        "flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[14px]",
                        FOCUS,
                      )}
                    >
                      <Presentation size={14} className="shrink-0 text-ink-3" />
                      <span className="truncate">{boardTitle(b)}</span>
                    </button>
                    <IconButton
                      label={`Edit ${boardTitle(b)}`}
                      onClick={() => {
                        onClose();
                        onOpen(b.id);
                      }}
                    >
                      <Pencil size={14} />
                    </IconButton>
                    <IconButton
                      label={`Delete ${boardTitle(b)}`}
                      onClick={() => void deleteBoard(store, b.id)}
                    >
                      <Trash2 size={14} />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
            {found.length > MOST && (
              <p className="px-2 py-1 text-[12.5px] text-ink-3">
                And {found.length - MOST} more: find one by its name.
              </p>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
