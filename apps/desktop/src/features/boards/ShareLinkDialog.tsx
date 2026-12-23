// Share a board by link (ADR 046): make a view or edit link on the sync server, copy it
// while it shows (its token is never shown again), and revoke the board's links.

import { Dialog } from "radix-ui";
import { useCallback, useEffect, useState } from "react";
import { OneTimeLink } from "../../components/OneTimeLink";
import { Button, Select } from "../../components/ui";
import {
  EXPIRIES,
  type Expiry,
  expiresAt,
  MODE_LABEL,
  type ShareModeName,
} from "../../lib/shareLinks";
import type { ShareLink } from "../../lib/types";
import { useApi, useStoreState } from "../../store/context";
import { LinkRow } from "./LinkRow";

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export default function ShareLinkDialog({
  boardId,
  title,
  onClose,
}: {
  boardId: string;
  /** The board's. */
  title: string;
  onClose(): void;
}) {
  const sync = useApi().sync;
  /** Its links are on the server of the space it lives in (ADR 055). */
  const space = useStoreState((s) => (s.teamIds[boardId] ? "team" : "personal"));
  /** null while asking; false: that space syncs with no server. */
  const [joined, setJoined] = useState<boolean | null>(null);
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [mode, setMode] = useState<ShareModeName>("view");
  const [expiry, setExpiry] = useState<Expiry>("7");
  const [made, setMade] = useState<{ url: string; mode: ShareModeName } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!sync) return;
    await sync.shareLinks(boardId).then(
      (found) => setLinks(found.links.map((l) => l.link)),
      (e) => {
        setLinks([]);
        setError(message(e));
      },
    );
  }, [sync, boardId]);

  useEffect(() => {
    let live = true;
    if (!sync) {
      setJoined(false);
      return;
    }
    sync.status(space).then(
      (s) => {
        if (!live) return;
        setJoined(s.joined);
        if (s.joined) void reload();
      },
      () => live && setJoined(false),
    );
    return () => {
      live = false;
    };
  }, [sync, space, reload]);

  const make = async () => {
    if (!sync) return;
    setBusy(true);
    setError(null);
    try {
      const issued = await sync.createShareLink({
        board_id: boardId,
        mode,
        expires_at: expiresAt(expiry),
      });
      setMade({ url: issued.url ?? "", mode });
      await reload();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    if (!sync) return;
    setError(null);
    try {
      await sync.revokeShareLink(space, id);
      await reload();
    } catch (e) {
      setError(message(e));
    }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[30rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line-strong bg-overlay p-5 shadow-xl">
          <Dialog.Title className="mb-1 font-display text-[18px]">
            Share “{title}” by link
          </Dialog.Title>
          <Dialog.Description className="mb-3 text-[13px] text-ink-3">
            Anyone with the link opens this board in a browser, a phone's too, with no account. A
            view link shows it and follows your changes; an edit link also lets them draw and add
            stickies, shapes and text.
          </Dialog.Description>

          {joined === false ? (
            <p className="text-[13.5px] text-ink-2">
              {space === "team"
                ? "Links to a team board are made on the team's server. Connect to it in Settings → Team first."
                : "Links are made on your sync server. Connect to one in Settings → Sync first."}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Select<ShareModeName>
                  aria-label="Link"
                  value={mode}
                  options={[
                    { value: "view", label: "Can view" },
                    { value: "edit", label: "Can edit" },
                  ]}
                  onValueChange={setMode}
                />
                <Select<Expiry>
                  aria-label="Lasts"
                  value={expiry}
                  options={EXPIRIES.map((e) => ({ value: e.value, label: e.label }))}
                  onValueChange={setExpiry}
                />
                <Button variant="primary" busy={busy} disabled={joined === null} onClick={make}>
                  Make link
                </Button>
              </div>

              {made && (
                <div className="mt-3">
                  <OneTimeLink
                    url={made.url}
                    label={`New ${MODE_LABEL[made.mode].toLowerCase()}`}
                    note="Copy it now: the link is shown only this once. You can revoke it below."
                  />
                </div>
              )}

              <div className="mt-4">
                <div className="text-[12px] font-medium tracking-wide text-ink-3">
                  This board's links
                </div>
                {links === null ? (
                  <p className="py-1.5 text-[13px] text-ink-3">Asking the server…</p>
                ) : links.length === 0 ? (
                  <p className="py-1.5 text-[13px] text-ink-3">None yet.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {links.map((link) => (
                      <LinkRow key={link.id} link={link} onRevoke={() => revoke(link.id)} />
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}

          {error && (
            <p role="alert" className="mt-2 text-[13px] text-danger">
              {error}
            </p>
          )}
          <div className="mt-4 flex justify-end">
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
