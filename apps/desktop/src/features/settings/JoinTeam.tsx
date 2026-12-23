// Settings → Team on a device that is on no team: join one with an invite link (ADR 048).
// The link names the server, so nothing else is typed: paste it, see who invites you to
// what, name this device, join. One's own tasks, and where they sync, are left alone.

import { useState } from "react";
import { Button, cx, INPUT } from "../../components/ui";
import type { TeamAdminApi } from "../../lib/api";
import { until } from "../../lib/shareLinks";
import { invitesYou, ROLE_HINT, ROLE_LABEL } from "../../lib/team";
import type { InviteOffer, SyncStatus } from "../../lib/types";
import { message } from "./syncConnection";

export function JoinTeam({
  api,
  onJoined,
}: {
  api: TeamAdminApi;
  onJoined(status: SyncStatus): void;
}) {
  const [link, setLink] = useState("");
  const [offer, setOffer] = useState<InviteOffer | null>(null);
  const [device, setDevice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const look = () =>
    run(async () => {
      const found = await api.previewInvite(link);
      setOffer(found);
      setDevice(found.device_name);
    });
  const join = () => run(async () => onJoined(await api.joinTeam(link, device)));

  return (
    <div className="flex flex-col gap-2">
      {!offer ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void look();
          }}
        >
          <label className="flex items-center gap-2 text-xs">
            <span className="w-24 shrink-0 text-ink-3">Invite link</span>
            <input
              value={link}
              onChange={(e) => setLink(e.target.value)}
              placeholder="https://tasks.example.org/join/#tmi_…"
              className={cx(INPUT, "w-80 py-1 text-[13px]")}
            />
          </label>
          <Button
            size="sm"
            variant="primary"
            type="submit"
            busy={busy}
            disabled={!link.trim() || busy}
          >
            Continue
          </Button>
        </form>
      ) : (
        <form
          aria-label="Join the team"
          className="flex max-w-xl flex-col gap-3 rounded-xl border border-line bg-surface p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void join();
          }}
        >
          <div className="text-sm text-ink-2">
            {offer.invite.for_device ? (
              <p>
                Adds this device to <span className="text-ink">{offer.invite.name}</span>'s in the
                team <span className="text-ink">{offer.invite.team}</span>.
              </p>
            ) : (
              <p>
                {invitesYou(offer.invite.invited_by)}{" "}
                <span className="text-ink">{offer.invite.team}</span> as{" "}
                <span className="text-ink">{offer.invite.name}</span>.
              </p>
            )}
            <p className="mt-1 text-[12.5px] text-ink-3">
              {ROLE_LABEL[offer.invite.role]}: {ROLE_HINT[offer.invite.role].toLowerCase()}. On{" "}
              {offer.server}. Use the link before it expires,{" "}
              {until(offer.invite.expires_at, Date.now())}
              {offer.invite.for_device ? "." : ": once you join, you stay until you leave."}
            </p>
            <p className="mt-1 text-[12.5px] text-ink-3">
              Your own tasks stay as they are: none of them go to the team or its server.
            </p>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <span className="w-24 shrink-0 text-ink-3">This device</span>
            <input
              value={device}
              onChange={(e) => setDevice(e.target.value)}
              maxLength={60}
              className={cx(INPUT, "w-60 py-1 text-[13px]")}
            />
          </label>
          <div className="flex gap-2">
            <Button size="sm" variant="primary" type="submit" busy={busy} disabled={busy}>
              Join
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setOffer(null);
                setLink("");
                setError(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
