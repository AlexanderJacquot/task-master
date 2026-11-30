// The markdown cheatsheet, for people who do not know the syntax: what to type beside how
// it looks. Opened from a description's corner or, while writing, from under the text.

// CircleQuestionMark has no glyph in the app's icon set yet.
import { CircleQuestionMark } from "lucide-react";
import { Popover } from "radix-ui";
import type { RefObject } from "react";
import { CloseIcon as X } from "../../components/TaskIcons";
import { cx, FOCUS } from "../../components/ui";
import { MarkdownView } from "./MarkdownView";

/** Each entry is rendered by the app's own view, so the sheet cannot promise too much. */
export const CHEATSHEET: Array<{ name: string; source: string }> = [
  { name: "Headings", source: "# Large\n## Medium\n### Small" },
  { name: "Bold, italic, struck", source: "**bold**  *italic*  ~~struck~~" },
  { name: "List", source: "- one\n- two\n  - inside two" },
  { name: "Numbered list", source: "1. first\n2. second" },
  { name: "Checklist", source: "- [ ] to do\n- [x] done" },
  { name: "Link", source: "[the text](https://example.org)" },
  { name: "Quote", source: "> quoted text" },
  { name: "Code", source: "`code` in a line" },
  { name: "Code block", source: "```\nseveral lines\nof code\n```" },
  { name: "Table", source: "| Name | Age |\n| --- | --- |\n| Ada | 36 |" },
  { name: "Divider", source: "above\n\n---\n\nbelow" },
];

export function MarkdownHelp({
  open,
  onOpenChange,
  keepOpenOver,
  taskLinks,
  attach,
  label,
  className,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Clicks in here (the text being written) leave the sheet open beside it. */
  keepOpenOver: RefObject<HTMLElement | null>;
  /** `[[` links work in this text. */
  taskLinks: boolean;
  /** Files can be pasted into this text. */
  attach: boolean;
  /** Shown beside the icon; icon only when absent. */
  label?: string;
  className?: string;
}) {
  // Pressing here must not take the focus from the editor, which closes when it loses it.
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger
        aria-label="Markdown cheatsheet"
        title="Markdown cheatsheet"
        onMouseDown={keepFocus}
        className={cx(
          "inline-flex items-center gap-1 rounded-md text-ink-3 hover:bg-hover hover:text-ink",
          FOCUS,
          className,
        )}
      >
        <CircleQuestionMark size={14} />
        {label}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label="Markdown cheatsheet"
          onMouseDown={keepFocus}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (keepOpenOver.current?.contains(e.target as Node)) e.preventDefault();
          }}
          className="z-[60] max-h-(--radix-popover-content-available-height) w-[30rem] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-xl border border-line-strong bg-overlay p-3 text-sm shadow-xl"
        >
          <div className="mb-1 flex items-center gap-2">
            <p className="flex-1 font-display text-[15px] tracking-wide text-accent">Markdown</p>
            <Popover.Close
              aria-label="Close"
              className={cx("rounded-md p-0.5 text-ink-3 hover:bg-hover", FOCUS)}
            >
              <X size={14} />
            </Popover.Close>
          </div>
          <table className="w-full table-fixed border-collapse text-left text-[13px]">
            <thead>
              <tr className="text-[12px] text-ink-3">
                <th className="py-1 pr-3 font-normal">You type</th>
                <th className="py-1 font-normal">You get</th>
              </tr>
            </thead>
            <tbody>
              {CHEATSHEET.map(({ name, source }) => (
                <tr key={name} className="border-t border-line align-top">
                  <td className="py-1.5 pr-3">
                    <div className="text-[11.5px] text-ink-3">{name}</div>
                    <pre className="font-mono text-[12.5px] whitespace-pre-wrap text-ink">
                      {source}
                    </pre>
                  </td>
                  <td className="py-1.5">
                    {/* A sample: its link and boxes do nothing. */}
                    <div inert>
                      <MarkdownView source={source} attachments={{}} actions={{}} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="mt-2 flex list-disc flex-col gap-1 border-t border-line pt-2 pl-4 text-[12.5px] text-ink-2">
            <li>Leave an empty line between two paragraphs.</li>
            {taskLinks && (
              <li>
                Type <code className="font-mono">[[</code> to link a task, project, epic or meeting.
              </li>
            )}
            {attach && <li>Paste or drop a file to attach it here.</li>}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
