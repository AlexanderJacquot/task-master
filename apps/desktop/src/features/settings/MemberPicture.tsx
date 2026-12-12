// Your picture in the team (ADR 047), under the team line of Settings → Sync: pick an
// image, the app makes a 128 px square of it and the server sets it on your member.
// Teammates see it on the tasks assigned to you once their next sync brings it.

import { useRef, useState } from "react";
import { MemberAvatar } from "../../components/MemberAvatar";
import { Button } from "../../components/ui";
import { makePicture } from "../../lib/picture";
import { useApi, useStoreState } from "../../store/context";

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function MemberPicture({ me }: { me: { id: string; name: string } }) {
  const sync = useApi().sync;
  const member = useStoreState((s) => s.members[me.id]);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setPicture = sync?.setMemberPicture;
  if (!setPicture) return null;

  const run = async (make: () => Promise<Uint8Array | null>) => {
    setBusy(true);
    setError(null);
    try {
      await setPicture(await make());
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-3">
      <MemberAvatar member={member ?? { ...me, color: null }} size="lg" decorative />
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <Button size="sm" disabled={busy} onClick={() => input.current?.click()}>
            {member?.picture ? "Change picture…" : "Add a picture…"}
          </Button>
          {member?.picture && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(async () => null)}>
              Remove
            </Button>
          )}
          <input
            ref={input}
            type="file"
            accept="image/*"
            aria-label="Picture file"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void run(() => makePicture(file));
            }}
          />
        </div>
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : (
          <p className="text-xs text-ink-3">
            {busy ? "Saving…" : "Shown on the tasks assigned to you, for the whole team."}
          </p>
        )}
      </div>
    </div>
  );
}
