import { Copy } from "lucide-react";
import { Dialog } from "radix-ui";
import { useState } from "react";
import { DownloadIcon } from "../../components/TaskIcons";
import { Button, Checkbox, Select } from "../../components/ui";
import { isoDate } from "../../lib/dates";
import { copyPng, type ImageFormat, imageFileName, saveImage } from "../../lib/imageFile";
import { type ExportScope, pngScale, shotOf } from "./engine/export";
import { boardPng, boardSvg, type ExportSource } from "./exportBoard";

/** What is missing in an image, to say after it. */
function without(missing: number): string {
  if (!missing) return "";
  return missing === 1
    ? " One picture could not be read."
    : ` ${missing} pictures could not be read.`;
}

const SCALES = [1, 2, 4] as const;

/** Saves a picture of the board, a frame or the selection, or copies it. */
export default function ExportDialog({
  title,
  source,
  selection: now,
  onClose,
}: {
  /** The board's. */
  title: string;
  source: ExportSource;
  /** What is selected, offered first. */
  selection: ReadonlySet<string>;
  onClose(): void;
}) {
  const { scene, context } = source;
  const [selection] = useState(() => new Set(now));
  const [what, setWhat] = useState(selection.size ? "selection" : "board");
  const [format, setFormat] = useState<ImageFormat>("png");
  const [scale, setScale] = useState(2);
  const [page, setPage] = useState(true);
  const [fonts, setFonts] = useState(true);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);

  // Teammates may go on drawing: as the board is now.
  const frames = scene.frames();
  const options = [
    { value: "board", label: "Whole board" },
    ...(selection.size ? [{ value: "selection", label: `Selection (${selection.size})` }] : []),
    ...frames.map((f, i) => ({ value: f.id, label: f.text?.trim() || `Frame ${i + 1}` })),
  ];
  const scope: ExportScope =
    what === "board"
      ? { kind: "board" }
      : what === "selection"
        ? { kind: "selection", ids: selection }
        : { kind: "frame", id: what };
  const shot = shotOf(scene, scope, context.measure);
  const drawn = shot ? pngScale(shot.area, scale) : scale;
  const px = shot && [shot.area.w, shot.area.h].map((v) => Math.floor(v * drawn));

  const run = (work: () => Promise<string | null>) => {
    setBusy(true);
    setSaid(null);
    work()
      .then((text) => text && setSaid({ text }))
      .catch((err: unknown) => {
        const why = err instanceof Error ? err.message : String(err);
        setSaid({ text: `Could not export the board: ${why}`, failed: true });
      })
      .finally(() => setBusy(false));
  };
  const copy = () => {
    if (!shot) return;
    // Straight from the click: the clipboard is only open to the page during it.
    run(async () => {
      let missing = 0;
      const make = async () => {
        const made = await boardPng(source, shot, { page, scale });
        missing = made.missing;
        return made.image;
      };
      await copyPng(make);
      return `Copied the image to the clipboard.${without(missing)}`;
    });
  };
  const save = () => {
    if (!shot) return;
    const frame = frames.find((f) => f.id === what)?.text?.trim();
    const name = frame ? `${title} ${frame}` : title;
    run(async () => {
      let missing = 0;
      const make = async () => {
        const made =
          format === "png"
            ? await boardPng(source, shot, { page, scale })
            : await boardSvg(source, shot, { page, fonts });
        missing = made.missing;
        return made.image;
      };
      const file = imageFileName(name, isoDate(new Date()), format, "board");
      const path = await saveImage("Save the board image", file, { format, make });
      return path && `Saved the image to ${path}.${without(missing)}`;
    });
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 w-[26rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line-strong bg-overlay p-5 shadow-xl"
        >
          <Dialog.Title className="mb-3 font-display text-[18px]">Export as an image</Dialog.Title>
          <div className="grid grid-cols-[6rem_1fr] items-center gap-y-2 text-[13.5px]">
            <span className="text-ink-3">What</span>
            <Select aria-label="What" value={what} options={options} onValueChange={setWhat} />
            <span className="text-ink-3">Format</span>
            <Select<ImageFormat>
              aria-label="Format"
              value={format}
              options={[
                { value: "png", label: "PNG" },
                { value: "svg", label: "SVG" },
              ]}
              onValueChange={setFormat}
            />
            {format === "png" && (
              <>
                <span className="text-ink-3">Size</span>
                <Select
                  aria-label="Size"
                  value={String(scale)}
                  options={SCALES.map((s) => ({ value: String(s), label: `${s}×` }))}
                  onValueChange={(s) => setScale(Number(s))}
                />
              </>
            )}
            <span className="text-ink-3">Background</span>
            <Checkbox checked={page} onChange={() => setPage(!page)} label="Background" />
            {format === "svg" && (
              <>
                <span className="text-ink-3">Embed fonts</span>
                <Checkbox checked={fonts} onChange={() => setFonts(!fonts)} label="Embed fonts" />
              </>
            )}
          </div>
          <p role="status" className="mt-3 text-[12.5px] wrap-anywhere text-ink-3">
            {said ? (
              <span className={said.failed ? "text-danger" : undefined}>{said.text}</span>
            ) : !shot ? (
              "There is nothing on this board yet."
            ) : format === "png" && px ? (
              `${px[0]} × ${px[1]} px${drawn < scale ? ": as large as an image can be here" : ""}`
            ) : (
              "Text can be searched and edited."
            )}
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            {format === "png" && (
              <Button disabled={!shot || busy} onClick={copy}>
                <Copy size={14} /> Copy
              </Button>
            )}
            <Button variant="primary" busy={busy} disabled={!shot} onClick={save}>
              {!busy && <DownloadIcon size={14} />}
              Save…
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
