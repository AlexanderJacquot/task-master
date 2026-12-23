// A connection of this app to a sync server, shared by Settings → Sync (one's own tasks) and
// Settings → Team (the team's space, ADR 055): the status with what changes it, and the steps
// both show. The two are apart: each page has its own, and either may be missing.

import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button, cx, INPUT } from "../../components/ui";
import type { SyncApi } from "../../lib/api";
import { formatAgo } from "../../lib/dates";
import type { JoinMode, Space, SyncStatus } from "../../lib/types";

export function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface Connection {
  api: SyncApi;
  /** The space it syncs. */
  space: Space;
  status: SyncStatus | null;
  setStatus(status: SyncStatus): void;
  /** What is running, by its label. */
  busy: string | null;
  error: string | null;
  run(label: string, work: () => Promise<SyncStatus>): Promise<void>;
}

/** A space's connection as it is and changes; null where the app does not sync at all. */
export function useConnection(api: SyncApi | undefined, space: Space): Connection | null {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Only the latest run reports: starting a sign-in over replaces the waiting one.
  const latestRun = useRef(0);

  useEffect(() => {
    if (!api) return;
    let live = true;
    api.status(space).then(
      (s) => live && setStatus(s),
      (e) => live && setError(message(e)),
    );
    const off = api.onChanged((of, s) => live && of === space && setStatus(s));
    return () => {
      live = false;
      void off.then((stop) => stop());
    };
  }, [api, space]);

  if (!api) return null;
  const run = async (label: string, work: () => Promise<SyncStatus>) => {
    const id = ++latestRun.current;
    const current = () => id === latestRun.current;
    setError(null);
    setBusy(label);
    try {
      const next = await work();
      if (current()) setStatus(next);
    } catch (e) {
      if (current()) setError(message(e));
    } finally {
      if (current()) setBusy(null);
    }
  };
  return { api, space, status, setStatus, busy, error, run };
}

/** Whether signing in comes next; not before the server said what it asks for. */
export function needsCredentials(status: SyncStatus): boolean {
  return status.auth !== null && status.auth !== "none" && !status.signed_in;
}

export function ServerAddress({
  connection: { api, space, busy, run },
  label,
}: {
  connection: Connection;
  label: string;
}) {
  const [url, setUrl] = useState("");
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void run("connect", () => api.connect(space, url));
      }}
    >
      <label className="flex items-center gap-2 text-xs">
        <span className="w-24 shrink-0 text-ink-3">{label}</span>
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://tasks.example.org"
          className={cx(INPUT, "w-80 py-1 text-[13px]")}
        />
      </label>
      <Button size="sm" type="submit" disabled={!url.trim() || !!busy}>
        Connect
      </Button>
    </form>
  );
}

/** Signing in to the saved server: in the browser when it can, or with a token. */
export function Credentials({
  connection: { api, space, status, busy, run },
  hint,
}: {
  connection: Connection;
  hint: ReactNode;
}) {
  const [token, setToken] = useState("");
  const signIn = () => void run("sign-in", () => api.signIn(space));
  const oidc = status?.auth === "oidc";
  return (
    <>
      {oidc && (
        <div className="flex items-center gap-3">
          <Button size="sm" variant="primary" disabled={!!busy} onClick={signIn}>
            Sign in
          </Button>
          {busy === "sign-in" && (
            <>
              <span role="status" className="text-xs text-ink-3">
                Finish signing in in your browser…
              </span>
              <Button size="sm" variant="ghost" onClick={signIn}>
                Start over
              </Button>
            </>
          )}
        </div>
      )}
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run("token", () => api.setToken(space, token)).then(() => setToken(""));
        }}
      >
        <label className="flex items-center gap-2 text-xs">
          <span className="w-24 shrink-0 text-ink-3">{oidc ? "Or a token" : "Token"}</span>
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="tm_…"
            className={cx(INPUT, "w-80 py-1 text-[13px]")}
          />
        </label>
        <Button size="sm" type="submit" disabled={!token.trim() || !!busy}>
          Save token
        </Button>
      </form>
      <p className="text-xs text-ink-3">{hint}</p>
    </>
  );
}

/** Signed in: how this device's own tasks and the server's come together. */
export function StartSyncing({
  connection: { api, status, busy, run },
  team,
}: {
  connection: Connection;
  /** The server is this team's: it then holds a space of this person's, not "tasks". */
  team?: string;
}) {
  const [confirmReplace, setConfirmReplace] = useState(false);
  const join = (mode: JoinMode) => {
    setConfirmReplace(false);
    void run("join", () => api.join(mode));
  };
  const lead = team && (
    <p className="text-sm text-ink-2">
      This is the server of <span className="text-ink">{team}</span>. Your own tasks go in a space
      there that the team does not see, but whoever runs the server can read them.
    </p>
  );
  if (status?.server_empty) {
    return (
      <div className="flex flex-col gap-2">
        {lead || (
          <p className="text-sm text-ink-2">
            The server is empty. This device's tasks will be its first copy.
          </p>
        )}
        <div>
          <Button size="sm" variant="primary" disabled={!!busy} onClick={() => join("merge")}>
            {team ? "Start syncing" : "Upload this device's tasks"}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {lead}
      <p className="text-sm text-ink-2">
        {team ? "It already has tasks of yours." : "The server already has tasks."} How should this
        device start?
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" disabled={!!busy} onClick={() => join("merge")}>
          Merge: keep this device's tasks too
        </Button>
        <Button size="sm" disabled={!!busy} onClick={() => setConfirmReplace(true)}>
          Replace with the server's tasks
        </Button>
      </div>
      {confirmReplace && (
        <div
          role="alertdialog"
          aria-label="Replace this device's tasks"
          className="flex flex-wrap items-center gap-2 text-sm"
        >
          <span className="text-ink-2">
            This device's tasks are backed up, then replaced by the server's.
          </span>
          <Button size="sm" className="border-danger text-danger" onClick={() => join("replace")}>
            Replace
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmReplace(false)}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

/** How the last sync went. */
export function SyncState({ status }: { status: SyncStatus }) {
  return (
    <>
      <p className="text-sm text-ink-2" role="status">
        {status.syncing
          ? "Syncing…"
          : status.last_sync_at
            ? `Synced ${formatAgo(status.last_sync_at)}.`
            : "The first sync starts in a few seconds."}
        {!status.syncing && status.last_sync_at && (
          <span className="text-ink-3">
            {" "}
            ({status.last_pushed} sent, {status.last_pulled} received)
          </span>
        )}
        {status.pending > 0 && !status.syncing && (
          <span className="text-ink-3">
            {" "}
            {status.pending >= 1000 ? "1000+" : status.pending} change
            {status.pending === 1 ? "" : "s"} waiting to be sent.
          </span>
        )}
      </p>
      {status.last_error && status.last_error !== status.notice && (
        <p role="alert" className="text-sm text-danger">
          Last sync failed: {status.last_error}
        </p>
      )}
      {status.clock_warning && (
        <p className="text-sm text-high">
          This computer's clock is off by {Math.round(Math.abs(status.clock_offset_ms) / 1000)}{" "}
          seconds. Sync corrects for it, but set the clock to update automatically.
        </p>
      )}
    </>
  );
}

export function SyncNow({
  connection: { api, space, status, busy, run },
}: {
  connection: Connection;
}) {
  const syncing = busy === "sync" || !!status?.syncing;
  return (
    <Button size="sm" busy={syncing} onClick={() => void run("sync", () => api.syncNow(space))}>
      {syncing ? "Syncing…" : "Sync now"}
    </Button>
  );
}

export function Disconnect({
  connection: { api, space, busy, run },
  label,
}: {
  connection: Connection;
  label: string;
}) {
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={!!busy}
      onClick={() => void run("disconnect", () => api.disconnect(space))}
    >
      {label}
    </Button>
  );
}

/** What went wrong or is worth knowing, or that the server is being asked. */
export function Outcome({ connection: { status, busy, error } }: { connection: Connection }) {
  // Once syncing, `SyncState` tells how that goes.
  const failed = error ?? (status?.configured && !status.joined ? status.last_error : null);
  const asking = !!status?.configured && !status.joined && status.auth === null;
  return (
    <>
      {(busy === "connect" || (asking && !failed)) && (
        <p role="status" className="text-xs text-ink-3">
          Contacting the server…
        </p>
      )}
      {status?.notice && <p className="max-w-xl text-sm break-words text-high">{status.notice}</p>}
      {failed && (
        <p role="alert" className="text-sm text-danger">
          {failed}
        </p>
      )}
    </>
  );
}
