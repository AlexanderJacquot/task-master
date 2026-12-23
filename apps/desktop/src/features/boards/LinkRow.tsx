// A board share link (ADR 046) in a list: what it is, and a revoke that asks once more.
// Shown by the board's "Share by link" dialog and by Settings → Sync.

import { AskButton } from "../../components/AskButton";
import { cx } from "../../components/ui";
import { describeLink, expired, MODE_LABEL } from "../../lib/shareLinks";
import type { ShareLink } from "../../lib/types";

export function LinkRow({
  link,
  label,
  onRevoke,
}: {
  link: ShareLink;
  /** What it is, when the mode alone does not say (Settings names the board). */
  label?: string;
  onRevoke(): Promise<void>;
}) {
  const gone = expired(link);
  return (
    <li className="flex items-center gap-3 py-1.5 text-[13px]">
      <div className="min-w-0 flex-1">
        <div className={cx("truncate", gone ? "text-ink-3" : "text-ink")}>
          {label ?? MODE_LABEL[link.mode]}
        </div>
        <div className="truncate text-[12px] text-ink-3">{describeLink(link)}</div>
      </div>
      <AskButton label="Revoke" onConfirm={onRevoke} />
    </li>
  );
}
