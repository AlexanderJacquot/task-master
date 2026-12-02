// Settings → Sync → Shared links: every board share link on the sync server (ADR 046).
// Loaded lazily, so it imports nothing of the settings page (whose section frames it).

import { useCallback, useEffect, useState } from "react";
import { boardTitle } from "../../lib/boards";
import { MODE_LABEL } from "../../lib/shareLinks";
import type { ShareLink } from "../../lib/types";
import { useApi, useStoreState } from "../../store/context";
import { LinkRow } from "../boards/LinkRow";

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Every board share link on the server this device's token reaches (ADR 046). */
export default function SharedLinks() {
  const sync = useApi().sync;
  const boards = useStoreState((s) => s.boards);
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!sync) return;
    await sync.shareLinks(null).then(
      (all) => {
        setLinks(all);
        setError(null);
      },
      (e) => setError(message(e)),
    );
  }, [sync]);
  useEffect(() => {
    void reload();
  }, [reload]);

  return (
    <>
      {links === null ? (
        !error && <p className="text-sm text-ink-3">Asking the server…</p>
      ) : links.length === 0 ? (
        <p className="text-sm text-ink-3">No board is shared by link.</p>
      ) : (
        <ul className="max-w-xl divide-y divide-line">
          {links.map((link) => {
            const board = boards[link.board_id];
            const name = board ? boardTitle(board) : "A board not on this device";
            return (
              <LinkRow
                key={link.id}
                link={link}
                label={`${name} · ${MODE_LABEL[link.mode].toLowerCase()}`}
                onRevoke={async () => {
                  if (!sync) return;
                  await sync.revokeShareLink(link.id).then(reload, (e) => setError(message(e)));
                }}
              />
            );
          })}
        </ul>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </>
  );
}
