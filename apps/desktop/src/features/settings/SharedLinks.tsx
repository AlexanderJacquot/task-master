// Settings → Sync → Shared links: every board share link (ADR 046), on one's own server and
// on the team's (ADR 055).
// Loaded lazily, so it imports nothing of the settings page (whose section frames it).

import { useCallback, useEffect, useState } from "react";
import { boardTitle } from "../../lib/boards";
import { MODE_LABEL } from "../../lib/shareLinks";
import type { ShareLinks } from "../../lib/types";
import { useApi, useStoreState } from "../../store/context";
import { LinkRow } from "../boards/LinkRow";

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Every board share link this device's connections reach. */
export default function SharedLinks() {
  const sync = useApi().sync;
  const boards = useStoreState((s) => s.boards);
  const [found, setFound] = useState<ShareLinks | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!sync) return;
    await sync.shareLinks(null).then(
      (all) => {
        setFound(all);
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
      {found === null ? (
        !error && <p className="text-sm text-ink-3">Asking the server…</p>
      ) : found.links.length === 0 ? (
        !found.errors.length && <p className="text-sm text-ink-3">No board is shared by link.</p>
      ) : (
        <ul className="max-w-xl divide-y divide-line">
          {found.links.map(({ space, link }) => {
            const board = boards[link.board_id];
            const name = board ? boardTitle(board) : "A board not on this device";
            return (
              <LinkRow
                key={link.id}
                link={link}
                label={`${name} · ${MODE_LABEL[link.mode].toLowerCase()}`}
                onRevoke={async () => {
                  if (!sync) return;
                  await sync
                    .revokeShareLink(space, link.id)
                    .then(reload, (e) => setError(message(e)));
                }}
              />
            );
          })}
        </ul>
      )}
      {[...(found?.errors ?? []), ...(error ? [error] : [])].map((e) => (
        <p key={e} role="alert" className="text-sm text-danger">
          {e}
        </p>
      ))}
    </>
  );
}
