// A board share link (ADR 046) in a list: what it is, and a revoke that asks once more.
// Shown by the board's "Share by link" dialog and by Settings → Sync.

import { useState } from "react";
import { Button, cx } from "../../components/ui";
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
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const gone = expired(link);
  return (
    <li className="flex items-center gap-3 py-1.5 text-[13px]">
      <div className="min-w-0 flex-1">
        <div className={cx("truncate", gone ? "text-ink-3" : "text-ink")}>
          {label ?? MODE_LABEL[link.mode]}
        </div>
        <div className="truncate text-[12px] text-ink-3">{describeLink(link)}</div>
      </div>
      {asking ? (
        <>
          <Button
            size="sm"
            className="border-danger text-danger"
            busy={busy}
            onClick={() => {
              setBusy(true);
              void onRevoke().finally(() => {
                setBusy(false);
                setAsking(false);
              });
            }}
          >
            Revoke
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
            Keep
          </Button>
        </>
      ) : (
        <Button size="sm" variant="ghost" onClick={() => setAsking(true)}>
          Revoke…
        </Button>
      )}
    </li>
  );
}
