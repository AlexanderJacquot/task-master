// Settings → Sync (M13, ADR 015): where one's own tasks sync. Connect to a task-master server,
// sign in or paste a token when it asks for one, choose how this device starts, then see the
// sync status. The team's space has its own connection in Settings → Team (ADR 055); its
// server can keep one's own tasks too, when asked to. Setup of a server: docs/server.md.

import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import { Button, Select } from "../../components/ui";
import { settingsApi } from "../../lib/settingsApi";
import type { ConfigView, SyncStatus } from "../../lib/types";
import { useApi } from "../../store/context";
import { frequencyOptions, Section } from "./SettingsPage";
import {
  type Connection,
  Credentials,
  Disconnect,
  message,
  needsCredentials,
  Outcome,
  ServerAddress,
  StartSyncing,
  SyncNow,
  SyncState,
  useConnection,
} from "./syncConnection";

/** Loaded once this device syncs anything: most never share a board by link. */
const SharedLinks = lazy(() => import("./SharedLinks"));

const AUTH_LABEL = {
  none: "no sign-in",
  token: "token",
  oidc: "sign-in",
} as const;

const SYNC_MINUTES = [0, 1, 5, 15, 30, 60];

function SyncFrequency() {
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    settingsApi.getConfig().then(
      (c) => live && setConfig(c),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);

  if (!config) return null;
  return (
    <Section
      title="Sync frequency"
      hint="How often this device syncs, with your server and your team's. Sync also runs shortly after each edit, when the server announces changes and when the window gets focus."
    >
      <Select
        aria-label="Sync frequency"
        value={String(config.schedule.sync_minutes)}
        onValueChange={(v) =>
          settingsApi
            .setSchedule({ ...config.schedule, sync_minutes: Number(v) })
            .then(setConfig, (e) => setError(message(e)))
        }
        className="w-40"
        options={frequencyOptions(SYNC_MINUTES, config.schedule.sync_minutes)}
      />
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </Section>
  );
}

function OpenTeam() {
  const navigate = useNavigate();
  return (
    <Button
      size="sm"
      onClick={() => void navigate({ to: "/settings", search: {}, hash: "team", replace: true })}
    >
      Open Team
    </Button>
  );
}

/** With no server of one's own: the team's can do, for those who want that. */
function UseTeamServer({ connection, team }: { connection: Connection; team: SyncStatus }) {
  const { api, busy, run } = connection;
  return (
    <div className="flex flex-col items-start gap-2">
      <p className="max-w-xl text-sm text-ink-2">
        Your own tasks sync with no server: what you change stays on this device. Your team's server
        can keep them, in a space the team does not see, but whoever runs it can read them.
      </p>
      <Button
        size="sm"
        disabled={!!busy}
        onClick={() => void run("connect", () => api.connect("personal", team.url))}
      >
        Use your team's server
      </Button>
    </div>
  );
}

/** What the team has to do with the server one's own tasks sync with. */
function TeamOfServer({ status, team }: { status: SyncStatus; team: Connection }) {
  if (!status.joined) return null;
  if (team.status?.configured) {
    if (team.status.url !== status.url) return null;
    return (
      <p className="max-w-xl text-xs text-ink-3">
        This is your team's server: whoever runs it can read your tasks. To move them to a server of
        your own, disconnect here, connect to yours and pick Merge, on each of your devices. You
        stay on the team.
      </p>
    );
  }
  if (!status.team?.me) return null;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-sm text-ink-2">
        This server runs the team <span className="text-ink">{status.team.name}</span>, and you are
        on it.
      </p>
      <Button
        size="sm"
        disabled={!!team.busy}
        onClick={() => void team.run("connect", () => team.api.connect("team", status.url))}
      >
        Open the team here
      </Button>
      {team.error && (
        <p role="alert" className="text-sm text-danger">
          {team.error}
        </p>
      )}
    </div>
  );
}

export function SyncSettings() {
  const sync = useApi().sync;
  const connection = useConnection(sync, "personal");
  const team = useConnection(sync, "team");
  if (!connection || !team) return null;
  const { api, status } = connection;

  let body = null;
  if (!status) {
    body = null;
  } else if (!status.configured) {
    body = (
      <>
        <ServerAddress connection={connection} label="Server address" />
        {team.status?.joined ? (
          <UseTeamServer connection={connection} team={team.status} />
        ) : (
          api.team && (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-xs text-ink-3">
                Joining a team? Its invite link or address goes in Settings → Team.
              </p>
              <OpenTeam />
            </div>
          )
        )}
      </>
    );
  } else {
    const signIn = needsCredentials(status);
    const signedIn = status.signed_in || status.auth === "none";
    body = (
      <>
        <p className="text-sm text-ink-2">
          Server <span className="text-ink">{status.url}</span>
          {status.auth && <span className="text-ink-3"> ({AUTH_LABEL[status.auth]})</span>}
          {status.device_name && (
            <span className="text-ink-3"> · this device: {status.device_name}</span>
          )}
        </p>
        {signIn && (
          <Credentials
            connection={connection}
            hint={
              status.server_team ? (
                "Whoever runs the server makes one for you."
              ) : (
                <>
                  Make one on the server with <code>task-master-server token add &lt;name&gt;</code>
                  .
                </>
              )
            }
          />
        )}
        {signedIn && !status.joined && (
          <StartSyncing
            connection={connection}
            team={status.team?.me ? status.team.name : undefined}
          />
        )}
        {status.joined && <SyncState status={status} />}
        <TeamOfServer status={status} team={team} />
        <div className="flex gap-2">
          {status.joined && <SyncNow connection={connection} />}
          <Disconnect
            connection={connection}
            label={status.joined ? "Disconnect" : "Use another server"}
          />
        </div>
      </>
    );
  }

  return (
    <>
      <Section
        title="Sync"
        hint="Keep your own tasks in sync between your devices, through a task-master server. Edits stay instant and work offline; they reach the server a moment later. When two devices change the same thing, the latest edit wins."
      >
        {body}
        <Outcome connection={connection} />
      </Section>
      <SyncFrequency />
      {(status?.joined || team.status?.joined) && (
        <Section
          title="Shared links"
          hint="Links that open a board in a browser, with no account. Make one from a board's menu, Share by link; its address is shown only then. Revoking a link stops it at once."
        >
          <Suspense fallback={null}>
            <SharedLinks />
          </Suspense>
        </Section>
      )}
    </>
  );
}
