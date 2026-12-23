// Settings → Sync (M13, ADR 015): connect to your own task-master server, sign in or paste a
// token when it asks for one, choose how this device starts, then see the sync status. A
// team's server is joined and left in Settings → Team, which this page then points to.
// Setup of the server itself: docs/server.md.

import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import { Button, Select } from "../../components/ui";
import { settingsApi } from "../../lib/settingsApi";
import type { ConfigView } from "../../lib/types";
import { useApi } from "../../store/context";
import { frequencyOptions, Section } from "./SettingsPage";
import {
  Credentials,
  Disconnect,
  message,
  needsCredentials,
  Outcome,
  ServerAddress,
  StartSyncing,
  SyncNow,
  SyncState,
  throughTeam,
  useConnection,
} from "./syncConnection";

/** Loaded once this device syncs: most never share a board by link. */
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
      hint="How often this device syncs with the server. Sync also runs shortly after each edit, when the server announces changes and when the window gets focus."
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

export function SyncSettings() {
  const connection = useConnection(useApi().sync);
  if (!connection) return null;
  const { api, status } = connection;

  let body = null;
  if (!status?.configured) {
    body = (
      <>
        <ServerAddress connection={connection} label="Server address" />
        {api.team && (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs text-ink-3">
              Joining a team? Its invite link or address goes in Settings → Team.
            </p>
            <OpenTeam />
          </div>
        )}
      </>
    );
  } else if (api.team && throughTeam(status)) {
    body = (
      <>
        <p className="text-sm text-ink-2">
          This app syncs through your team's server,{" "}
          <span className="text-ink">{status.team?.name ?? status.server_team}</span>: the team's
          tasks, and your own in a space only you see.
        </p>
        {status.joined && <SyncState status={status} />}
        <div className="flex gap-2">
          {status.joined && <SyncNow connection={connection} />}
          <OpenTeam />
        </div>
      </>
    );
  } else {
    const signIn = needsCredentials(status);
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
              <>
                Make one on the server with <code>task-master-server token add &lt;name&gt;</code>.
              </>
            }
          />
        )}
        {!signIn && !status.joined && <StartSyncing connection={connection} />}
        {status.joined && <SyncState status={status} />}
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
        hint="Keep this device in sync with your task-master server. Edits stay instant and work offline; they reach the server a moment later. When two devices change the same thing, the latest edit wins."
      >
        {body}
        <Outcome connection={connection} />
      </Section>
      <SyncFrequency />
      {status?.joined && (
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
