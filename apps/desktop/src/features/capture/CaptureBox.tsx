import { forwardRef, useCallback, useRef, useState } from "react";
import { PlayIcon, AddIcon as Plus } from "../../components/TaskIcons";
import { Button, Chip, cx, PRIORITY_PILL } from "../../components/ui";
import { formatDue, isoDate } from "../../lib/dates";
import type { Capture } from "../../lib/types";
import { captureTask, missingContainers, type NewTaskInput } from "../../store/actions";
import { useApi, useTaskStore } from "../../store/context";
import { type CapturePick, CapturePickers, defaultsWithPick, withPick } from "./CapturePickers";

export const CAPTURE_HINT = "#tag  @Project  +epic:Name  !high  ^fri";

function hasMarkers(c: Capture): boolean {
  return (
    c.tags.length > 0 ||
    c.project !== null ||
    c.epic !== null ||
    c.priority !== null ||
    c.due_date !== null ||
    c.warnings.length > 0
  );
}

/** What the line will create, read by the core parser as you type. */
function Preview({
  capture,
  today,
  oneLine,
}: {
  capture: Capture;
  today: string;
  /** Keeps to one line, which scrolls sideways (the window's row beside the pickers). */
  oneLine?: boolean;
}) {
  const known = "text-green-800 dark:text-green-300";
  const unknown = "text-amber-800 dark:text-amber-300";
  return (
    <div
      className={cx(
        "flex items-center gap-1.5 text-xs",
        oneLine
          ? "overflow-x-auto whitespace-nowrap [scrollbar-width:none] *:shrink-0"
          : "flex-wrap",
      )}
      data-testid="capture-preview"
    >
      {capture.project && (
        <Chip className={capture.project.id ? known : unknown}>
          @{capture.project.name}
          {!capture.project.id && " (new project)"}
        </Chip>
      )}
      {capture.epic && (
        <Chip className={capture.epic.id ? known : unknown}>
          ◆ {capture.epic.name}
          {!capture.epic.id && " (new epic)"}
        </Chip>
      )}
      {capture.tags.map((t) => (
        <Chip key={t.name} className={t.id ? undefined : unknown}>
          #{t.name}
          {!t.id && " (new)"}
        </Chip>
      ))}
      {capture.priority && (
        <Chip className={PRIORITY_PILL[capture.priority]}>!{capture.priority}</Chip>
      )}
      {capture.due_date && <Chip>Due {formatDue(capture.due_date, today)}</Chip>}
      {capture.warnings.map((w) => (
        <span key={w} className="text-danger">
          {w}
        </span>
      ))}
    </div>
  );
}

/**
 * The capture input used everywhere (every view and the quick-capture window): plain text
 * plus inline markers, previewed live. An unknown project or epic needs a second Enter. The
 * large variants also pick the project and epic from lists (a new epic can be made there).
 */
export const CaptureBox = forwardRef<
  HTMLInputElement,
  {
    id?: string;
    /** What the current view adds (its project, epic, tag or today). Markers win. */
    defaults?: Omit<NewTaskInput, "title">;
    placeholder?: string;
    autoFocus?: boolean;
    /**
     * `open`: Shift+Enter was used, so the caller may open the new task. `timer`: Alt+Enter
     * or the timer button was used (only with `withTimer`), so the caller starts its timer.
     */
    onCaptured?(taskId: string, how: { open: boolean; timer: boolean }): void;
    /** Offers saving and starting a timer at once: Alt+Enter and a button (large variants). */
    withTimer?: boolean;
    onEscape?(): void;
    className?: string;
    /** `inline`: the row above a list; `dialog` / `window`: large input with a footer. */
    variant?: "inline" | "dialog" | "window";
    /** Footer text for the large variants. */
    footer?: string;
  }
>(function CaptureBox(p, ref) {
  const store = useTaskStore();
  const api = useApi();
  const [text, setText] = useState("");
  const [capture, setCapture] = useState<Capture | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<CapturePick>({});
  const seq = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  // What the input holds now, for a write that lands after more was typed.
  const typed = useRef("");
  // Set from Enter until the line leaves the input: a second Enter would save it twice.
  const submitting = useRef(false);

  const changeText = (value: string) => {
    typed.current = value;
    setText(value);
  };
  const today = isoDate();

  const parse = useCallback(
    async (value: string) => {
      const mine = ++seq.current;
      try {
        const result = await api.parseCapture(value, isoDate());
        if (mine === seq.current) setCapture(result);
        return result;
      } catch {
        return null;
      }
    },
    [api],
  );

  const submit = async (open = false, timer = false) => {
    // Parse the exact text being saved, even if a keystroke's parse is still in flight
    // (read from the ref: a handler from an older render would see an older line).
    const line = typed.current;
    if (!line.trim() || submitting.current) return;
    submitting.current = true;
    let result: Capture | null;
    try {
      result = await parse(line);
    } finally {
      submitting.current = false;
    }
    if (!result) {
      setError("Could not read this line. Try again, or check the markers.");
      return;
    }
    if (!result.title.trim()) {
      setError("The task needs a title, not only markers.");
      return;
    }
    setError(null);
    const missing = missingContainers(result);
    if (missing.length && !confirming) {
      setConfirming(true);
      return;
    }
    // Empty the input at once so the next line can be typed while this one is saved.
    const chosen = pick;
    changeText("");
    setPick({});
    setCapture(null);
    setConfirming(false);
    const id = await captureTask(
      store,
      withPick(result, chosen),
      defaultsWithPick(p.defaults, chosen),
    );
    if (id) {
      p.onCaptured?.(id, { open, timer: timer && !!p.withTimer });
      return;
    }
    // Refused (the toast says why): give the line back, unless a new one is being typed.
    if (typed.current === "") {
      changeText(line);
      setPick(chosen);
      void parse(line);
    }
  };

  const missing = capture ? missingContainers(capture) : [];

  const variant = p.variant ?? "inline";
  const big = variant !== "inline";
  // The quick-capture window has a fixed height, kept to what it shows: the markers sit
  // beside the pickers, and the error or the "Create …?" question takes the footer's line
  // in place of the key hints.
  const compact = variant === "window";

  const markers =
    capture && text.trim() && hasMarkers(capture) ? (
      <Preview capture={capture} today={today} oneLine={compact} />
    ) : (
      big && (
        <p className={cx("font-mono text-[12px] text-ink-3", compact && "truncate")}>
          {CAPTURE_HINT}
        </p>
      )
    );
  const question =
    confirming && missing.length > 0
      ? `Create ${missing.join(" and ")}? ${compact ? "Enter confirms, Esc edits." : "Enter or Create to confirm, Esc to edit."}`
      : null;

  return (
    <div
      ref={root}
      className={cx(
        "flex flex-col",
        big ? "gap-0" : "gap-1.5",
        compact && "min-h-0 flex-1",
        p.className,
      )}
    >
      <div
        className={cx(
          "flex items-center gap-3",
          variant === "inline" &&
            "rounded-[10px] border border-dashed border-line-strong px-3.5 py-1.5 transition-colors focus-within:border-solid focus-within:border-accent focus-within:bg-raised/60",
          big && "border-b border-line px-5 py-4",
        )}
      >
        <Plus aria-hidden size={big ? 18 : 16} className="shrink-0 text-accent" />
        <input
          ref={ref}
          id={p.id}
          value={text}
          // biome-ignore lint/a11y/noAutofocus: the capture window and dialog exist to type into
          autoFocus={p.autoFocus}
          aria-label="New task"
          placeholder={p.placeholder ?? `New task… (press n)   ${CAPTURE_HINT}`}
          className={cx(
            "min-w-0 flex-1 bg-transparent text-ink placeholder:text-ink-3 focus:outline-none",
            big ? "text-[19px]" : "py-0.5",
          )}
          onChange={(e) => {
            changeText(e.target.value);
            setConfirming(false);
            setError(null);
            if (e.target.value.trim()) void parse(e.target.value);
            else {
              seq.current += 1;
              setCapture(null);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void submit(e.shiftKey, e.altKey);
            } else if (e.key === "Escape") {
              if (confirming) {
                e.stopPropagation();
                setConfirming(false);
              } else p.onEscape?.();
            }
          }}
        />
        {variant === "inline" && (
          <Button variant="primary" size="sm" onClick={() => void submit()} disabled={!text.trim()}>
            {confirming ? "Create" : "Add task"}
          </Button>
        )}
      </div>
      {big && (
        <div className={cx("px-4", compact ? "flex items-center gap-3 py-3" : "pt-2.5")}>
          <div className={cx(compact && "shrink-0")}>
            <CapturePickers
              capture={text.trim() ? capture : null}
              defaults={p.defaults}
              pick={pick}
              onPick={setPick}
              onClosed={() => root.current?.querySelector("input")?.focus()}
              beside={compact}
            />
          </div>
          {compact && <div className="min-w-0 flex-1">{markers}</div>}
        </div>
      )}
      {!compact && (
        <div className={cx("flex flex-col gap-1.5", big ? "px-5 py-3" : "px-1")}>
          {markers}
          {error && (
            <p className="text-[13px] text-danger" role="alert">
              {error}
            </p>
          )}
          {question && (
            <p className="text-[13px] text-amber-800 dark:text-amber-300" role="alert">
              {question}
            </p>
          )}
        </div>
      )}
      {big && (
        <div className="mt-auto flex items-center gap-2.5 border-t border-line bg-hover/50 px-5 py-3 text-[12.5px] text-ink-3">
          {compact && (error || question) ? (
            // Two lines at most: the window's height does not grow (the full text in `title`).
            <span
              className={cx(
                "line-clamp-2 flex-1",
                error ? "text-danger" : "text-amber-800 dark:text-amber-300",
              )}
              title={error ?? question ?? undefined}
              role="alert"
            >
              {error ?? question}
            </span>
          ) : (
            <span className="flex-1">
              {p.footer ?? "Enter adds · Shift+Enter adds and opens · Esc closes"}
            </span>
          )}
          {p.onEscape && (
            <Button size="sm" onClick={p.onEscape}>
              Cancel
            </Button>
          )}
          {p.withTimer && (
            <Button
              size="sm"
              onClick={() => void submit(false, true)}
              disabled={!text.trim()}
              title="Save the task and start a timer on it (Alt+Enter)"
              aria-label={confirming ? "Create and start timer" : "Add and start timer"}
            >
              <PlayIcon size={13} aria-hidden />
              {confirming ? "Create, start timer" : "Start timer"}
            </Button>
          )}
          <Button variant="primary" size="sm" onClick={() => void submit()} disabled={!text.trim()}>
            {confirming ? "Create" : "Add task"}
          </Button>
        </div>
      )}
    </div>
  );
});
