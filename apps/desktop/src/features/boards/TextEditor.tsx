import { useLayoutEffect, useRef, useState } from "react";
import type { BoardElement } from "../../lib/types";
import { type Camera, toScreen } from "./engine/camera";
import { BoardController } from "./engine/controller";
import { textLayout } from "./engine/draw";
import { type BoardTheme, color, SURFACE } from "./engine/palette";
import { styleOf } from "./engine/style";
import { LINE_HEIGHT, type Measure } from "./engine/text";

/** Typing pauses this long before the text is saved. */
const SAVE_MS = 600;

/** The text of one element, edited in place over the canvas. */
export function TextEditor({
  element,
  camera,
  theme,
  measure,
  onWrite,
  onTab,
  onDraft,
}: {
  element: BoardElement;
  camera: Camera;
  theme: BoardTheme;
  measure: Measure;
  onWrite(text: string, done: boolean): void;
  onTab(): void;
  /** What is typed, as it is typed; null when the editor closes. */
  onDraft?(text: string | null): void;
}) {
  const [text, setText] = useState(element.text ?? "");
  const ref = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef(text);
  latest.current = text;
  const write = useRef(onWrite);
  write.current = onWrite;
  const draft = useRef(onDraft);
  draft.current = onDraft;
  const ended = useRef(false);

  const finish = () => {
    if (ended.current) return;
    ended.current = true;
    clearTimeout(timer.current);
    write.current(latest.current, true);
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;

  useLayoutEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  // Leaving the page while typing keeps the text. A layout effect: the board is still open.
  useLayoutEffect(
    () => () => {
      clearTimeout(timer.current);
      if (!ended.current) write.current(latest.current, false);
      draft.current?.(null);
    },
    [],
  );

  const inset = BoardController.editorInset(element);
  const layout = textLayout({ ...element, text }, measure);
  const frame = element.kind === "frame";
  const width = element.w - 2 * inset;
  // A frame's name sits above it; other texts are where they are drawn.
  const height = frame
    ? layout.lineHeight
    : element.kind === "text"
      ? Math.max(layout.height, layout.lineHeight)
      : element.h - 2 * inset;
  const centered =
    element.kind === "sticky" || element.kind === "shape" || element.kind === "connector";
  const pad = centered ? Math.max(0, (height - layout.height) / 2) : 0;
  const at = toScreen({ x: element.x, y: element.y }, camera);
  const ink = element.kind === "text" ? color(element.stroke_color, "stroke", theme) : null;
  return (
    <div
      className="pointer-events-none absolute top-0 left-0"
      style={{
        width: element.w,
        height: element.h,
        transformOrigin: "0 0",
        transform: `translate(${at.x}px, ${at.y}px) scale(${camera.zoom}) translate(${element.w / 2}px, ${element.h / 2}px) rotate(${element.rotation}rad) translate(${-element.w / 2}px, ${-element.h / 2}px)`,
      }}
    >
      <textarea
        ref={ref}
        value={text}
        aria-label={frame ? "Frame name" : "Text"}
        placeholder={frame ? "Frame name" : undefined}
        maxLength={10_000}
        spellCheck={false}
        onChange={(e) => {
          const value = frame ? e.target.value.replace(/\n/g, " ") : e.target.value;
          setText(value);
          latest.current = value;
          draft.current?.(value);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => write.current(value, false), SAVE_MS);
        }}
        onBlur={() => finishRef.current()}
        onKeyDown={(e) => {
          if (e.key === "Escape" || (e.key === "Enter" && (frame || e.ctrlKey || e.metaKey))) {
            e.preventDefault();
            e.stopPropagation();
            finish();
          } else if (e.key === "Tab" && element.kind === "sticky" && !e.shiftKey) {
            e.preventDefault();
            finish();
            onTab();
          }
        }}
        className="pointer-events-auto absolute m-0 resize-none overflow-hidden border-0 bg-transparent p-0 outline-none"
        style={{
          left: inset,
          // A label hides the line under it.
          ...(element.kind === "connector" && { background: SURFACE[theme].page }),
          top: frame ? -26 : inset,
          width,
          height,
          paddingTop: pad,
          font: layout.font,
          lineHeight: LINE_HEIGHT,
          textAlign: element.text_align ?? (centered ? "center" : "left"),
          color: ink ?? (frame ? SURFACE[theme].frame : SURFACE[theme].text),
          fontWeight: frame || styleOf(element).bold ? 600 : undefined,
        }}
      />
    </div>
  );
}
