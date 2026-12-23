// Settings → Team (ADR 048): who is on the team and what each may do. Admins invite, rename,
// change roles, sign devices out and remove people; everyone adds devices of their own. The
// server enforces all of it: this page only asks. Joining, one's picture and leaving are here
// too, over a connection of the team's own (ADR 055): one's own tasks sync, or not, in
// Settings → Sync.

import { useCallback, useEffect, useMemo, useState } from "react";
import { AskButton } from "../../components/AskButton";
import { MemberAvatar } from "../../components/MemberAvatar";
import { OneTimeLink } from "../../components/OneTimeLink";
import { Button, cx, INPUT, InlineInput, Select } from "../../components/ui";
import type { TeamAdminApi } from "../../lib/api";
import { formatAgo } from "../../lib/dates";
import { until } from "../../lib/shareLinks";
import { myRole, ROLE_HINT, ROLE_LABEL } from "../../lib/team";
import type { IssuedTeamInvite, MemberRole, TeamInvite, TeamPerson } from "../../lib/types";
import { useApi, useStoreState } from "../../store/context";
import { ReadOnly } from "../../store/readOnly";
import { JoinTeam } from "./JoinTeam";
import { MemberPicture } from "./MemberPicture";
import { Section } from "./SettingsPage";
import {
  type Connection,
  Credentials,
  Disconnect,
  message,
  needsCredentials,
  Outcome,
  ServerAddress,
  SyncState,
  useConnection,
} from "./syncConnection";

const ROLES = (["admin", "member", "viewer"] as const).map((value) => ({
  value,
  label: ROLE_LABEL[value],
}));

const DAY = 86_400_000;
const VALIDITY = [
  { value: "1", label: "Link works for a day" },
  { value: "7", label: "Link works for a week" },
  { value: "30", label: "Link works for 30 days" },
] as const;
type Validity = (typeof VALIDITY)[number]["value"];

export function TeamSettings() {
  const connection = useConnection(useApi().sync, "team");
  const team = useStoreState((s) => s.team);
  const members = useStoreState((s) => s.members);
  const role = myRole({ team, members });
  const me = team?.info?.me;

  const api = connection?.api.team;
  if (!connection || !api) return null;
  if (!me || !role) return <Join connection={connection} api={api} />;
  return (
    <>
      {role === "admin" ? <Admin api={api} /> : <Members role={role} />}
      <Section title="Your picture">
        <MemberPicture me={me} />
      </Section>
      <OwnDevices api={api} />
      <Membership connection={connection} api={api} />
    </>
  );
}

/** Not on a team (yet): the way in, by invite link or by the team server's address. */
function Join({ connection, api }: { connection: Connection; api: TeamAdminApi }) {
  const { status, setStatus } = connection;
  const team = status?.team?.name ?? status?.server_team ?? undefined;

  let body = null;
  if (!status) {
    body = null;
  } else if (!status.configured) {
    body = (
      <>
        <JoinTeam api={api} onJoined={setStatus} />
        <ServerAddress connection={connection} label="Or its address" />
        <p className="text-xs text-ink-3">
          With the address you also need a token, from whoever runs the server.
        </p>
      </>
    );
  } else if (status.joined && !status.team && !status.syncing && status.last_sync_at) {
    body = (
      <>
        <p className="text-sm text-ink-2">
          This app is connected to <span className="text-ink">{status.url}</span>, but is not on its
          team{team && `, ${team}`}: you left it or were removed. To join again, disconnect, then
          paste a new invite link.
        </p>
        <div>
          <Disconnect connection={connection} label="Disconnect from it" />
        </div>
      </>
    );
  } else {
    body = (
      <>
        <p className="text-sm text-ink-2">
          Team <span className="text-ink">{team}</span>
          <span className="text-ink-3"> · {status.url}</span>
        </p>
        {needsCredentials(status) && (
          <Credentials
            connection={connection}
            hint="Whoever runs the server makes one for you. With an invite link you need none: use another server, then paste the link."
          />
        )}
        {status.joined && <SyncState status={status} />}
        <div>
          <Disconnect
            connection={connection}
            label={status.joined ? "Disconnect" : "Use another server"}
          />
        </div>
      </>
    );
  }
  return (
    <Section
      title="Team"
      hint="Share projects, notes and boards with the people you work with. Someone on the team sends you an invite link: paste it here, and you are in until you leave. Your own tasks are not part of it."
    >
      {body}
      <Outcome connection={connection} />
    </Section>
  );
}

/** This device's place in the team, and the way out. */
function Membership({ connection, api }: { connection: Connection; api: TeamAdminApi }) {
  const me = useStoreState((s) => s.team?.info?.me?.id);
  const members = useStoreState((s) => s.members);
  const { status, busy, run } = connection;
  const own = useConnection(connection.api, "personal")?.status;
  const admins = Object.values(members).filter((m) => m.role === "admin");
  const onlyAdmin = admins.length === 1 && admins[0]?.id === me;
  /** One's own tasks sync with the team's server too: leaving ends that. */
  const shared = !!own?.joined && own.url === status?.url;
  return (
    <Section
      title="This device and leaving"
      hint="Disconnecting stops this device only: you stay on the team. Leaving takes you off it on all your devices, and coming back needs a new invite. Either way your own tasks stay on this device, and the team's go from it."
    >
      {status?.url && (
        <p className="text-sm text-ink-2">
          Server <span className="text-ink">{status.url}</span>
          {status.device_name && (
            <span className="text-ink-3"> · this device: {status.device_name}</span>
          )}
        </p>
      )}
      {status?.joined && <SyncState status={status} />}
      {status?.configured && needsCredentials(status) && (
        <Credentials
          connection={connection}
          hint="This device's sign-in is missing: the team's changes wait until it has one again. Whoever runs the server makes a token."
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Disconnect connection={connection} label="Disconnect this device" />
        {!onlyAdmin && (
          <AskButton
            label="Leave the team"
            confirm="Leave the team"
            keep="Stay"
            warning={
              shared
                ? "Your own tasks sync with this server too, and will no longer. They stay on this device; you can connect to a server of your own in Settings → Sync."
                : undefined
            }
            onConfirm={() => run("leave", () => api.leaveTeam())}
          />
        )}
      </div>
      {onlyAdmin && (
        <p className="text-xs text-ink-3">
          You are the team's only admin: to leave, make someone else an admin first.
        </p>
      )}
      {busy === "leave" && (
        <p role="status" className="text-xs text-ink-3">
          Sending your last changes, then leaving…
        </p>
      )}
      <Outcome connection={connection} />
    </Section>
  );
}

/** Who is on the team, for those who do not run it. */
function Members({ role }: { role: MemberRole }) {
  const team = useStoreState((s) => s.team);
  const members = useStoreState((s) => s.members);
  const me = team?.info?.me?.id;
  const list = useMemo(
    () => Object.values(members).sort((a, b) => a.name.localeCompare(b.name)),
    [members],
  );
  return (
    <Section
      title={team?.info?.name ?? "Team"}
      hint={`You are ${role === "viewer" ? "a viewer" : "a member"}: ${ROLE_HINT[role].toLowerCase()}. An admin invites people and changes roles.`}
    >
      <ul className="max-w-xl divide-y divide-line" aria-label="People">
        {list.map((m) => (
          <li key={m.id} className="flex items-center gap-3 py-2 text-sm">
            <MemberAvatar member={m} size="md" decorative />
            <span className="min-w-0 flex-1 truncate">
              {m.name}
              {m.id === me && <span className="text-ink-3"> (you)</span>}
            </span>
            <span className="text-[13px] text-ink-3">{ROLE_LABEL[m.role]}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The people and the invites, as the server has them. */
function Admin({ api }: { api: TeamAdminApi }) {
  const team = useStoreState((s) => s.team);
  const members = useStoreState((s) => s.members);
  const [people, setPeople] = useState<TeamPerson[] | null>(null);
  const [invites, setInvites] = useState<TeamInvite[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(
    () =>
      Promise.all([api.people(), api.invites()]).then(
        ([p, i]) => {
          setPeople(p);
          setInvites(i);
        },
        (e) => setError(message(e)),
      ),
    [api],
  );
  // Read again when the team's members change: someone joined, another admin was here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `members` is why it is read again
  useEffect(() => {
    void reload();
  }, [reload, members]);

  /** Runs a change, then shows what the server has. */
  const change = async (work: () => Promise<unknown>) => {
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(message(e));
    }
    await reload();
  };

  const me = team?.info?.me?.id;
  const admins = people?.filter((p) => p.role === "admin").length ?? 0;
  return (
    <>
      <Section
        title={team?.info?.name ?? "Team"}
        hint="Admins edit everything, invite people and change roles. Members edit everything. Viewers read everything and comment."
      >
        {people === null ? (
          !error && <p className="text-sm text-ink-3">Asking the server…</p>
        ) : (
          <ul className="divide-y divide-line" aria-label="People">
            {people.map((person) => (
              <PersonRow
                key={person.id}
                person={person}
                picture={members[person.id]?.picture ?? null}
                color={members[person.id]?.color ?? null}
                mine={person.id === me}
                onlyAdmin={person.role === "admin" && admins === 1}
                onChange={(patch) => change(() => api.changePerson(person.id, patch))}
                onRemove={() => change(() => api.removePerson(person.id))}
                onRevoke={(device) => change(() => api.revokeDevice(person.id, device))}
              />
            ))}
          </ul>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </Section>
      <Invites api={api} invites={invites} onChanged={reload} />
    </>
  );
}

function PersonRow({
  person,
  picture,
  color,
  mine,
  onlyAdmin,
  onChange,
  onRemove,
  onRevoke,
}: {
  person: TeamPerson;
  picture: string | null;
  color: string | null;
  mine: boolean;
  /** The team keeps an admin: this one stays, as one. */
  onlyAdmin: boolean;
  onChange(patch: { name?: string; role?: MemberRole }): Promise<void>;
  onRemove(): Promise<void>;
  onRevoke(device: string): Promise<void>;
}) {
  const [renaming, setRenaming] = useState(false);
  const [open, setOpen] = useState(false);
  const { devices, name } = person;
  const why = onlyAdmin ? "The team's only admin: make someone else an admin first" : undefined;
  return (
    <li className="flex flex-col gap-1 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <MemberAvatar member={{ id: person.id, name, color, picture }} size="md" decorative />
        {renaming ? (
          <InlineInput
            initial={name}
            autoFocus
            placeholder="Name"
            className="w-44 py-0.5"
            onCommit={(next) => {
              setRenaming(false);
              if (next.trim() && next.trim() !== name) void onChange({ name: next.trim() });
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <span className="min-w-0 truncate">
            {name}
            {mine && <span className="text-ink-3"> (you)</span>}
          </span>
        )}
        <span className="flex-1" />
        <span title={why}>
          <ReadOnly when={onlyAdmin}>
            <Select<MemberRole>
              aria-label={`Role of ${name}`}
              value={person.role}
              className="w-28"
              options={ROLES}
              onValueChange={(role) => void onChange({ role })}
            />
          </ReadOnly>
        </span>
        <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
          {devices.length} {devices.length === 1 ? "device" : "devices"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Rename ${name}`}
          onClick={() => setRenaming(true)}
        >
          Rename
        </Button>
        {/* As wide without a button, so the roles line up. */}
        <span className="flex min-w-20 justify-end gap-2">
          {!onlyAdmin && !mine && (
            <AskButton
              label="Remove"
              about={name}
              confirm={`Remove ${name}`}
              onConfirm={onRemove}
            />
          )}
        </span>
      </div>
      {open && (
        <ul className="ml-9 flex flex-col" aria-label={`Devices of ${name}`}>
          {devices.map((d) => (
            <li key={d.name} className="flex items-center gap-2 py-0.5 text-[13px]">
              <span className="min-w-0 truncate">{d.name}</span>
              <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3">
                {d.this_device
                  ? "this device"
                  : d.last_used_at
                    ? `used ${formatAgo(d.last_used_at)}`
                    : "never used"}
              </span>
              {!d.this_device && (
                <AskButton
                  label="Sign out"
                  about={d.name}
                  confirm="Sign it out"
                  onConfirm={() => onRevoke(d.name)}
                />
              )}
            </li>
          ))}
          {!devices.length && (
            <li className="text-[13px] text-ink-3">None: they cannot reach the team.</li>
          )}
        </ul>
      )}
    </li>
  );
}

function Invites({
  api,
  invites,
  onChanged,
}: {
  api: TeamAdminApi;
  invites: TeamInvite[] | null;
  onChanged(): Promise<void>;
}) {
  const [name, setName] = useState("");
  const [role, setRole] = useState<MemberRole>("member");
  const [validity, setValidity] = useState<Validity>("7");
  const [made, setMade] = useState<IssuedTeamInvite | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      const expires_at = Date.now() + Number(validity) * DAY;
      setMade(await api.createInvite({ name: name.trim(), role, expires_at }));
      setName("");
      await onChanged();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  // Used or revoked meanwhile: its link leads nowhere.
  const live = made && (invites === null || invites.some((i) => i.id === made.invite.id));

  return (
    <Section
      title="Invite someone"
      hint="Makes a link for one person, to paste in Settings → Team of their app. Once they join, they are on the team for good: until they leave or an admin removes them. Only a link nobody used expires."
    >
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void make();
        }}
      >
        <div className="w-48">
          <input
            aria-label="Their name"
            placeholder="Their name"
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            className={cx(INPUT, "py-1 text-[13px]")}
          />
        </div>
        <Select<MemberRole>
          aria-label="Role"
          value={role}
          options={ROLES}
          className="w-28"
          onValueChange={setRole}
        />
        <Select<Validity>
          aria-label="How long the link works"
          value={validity}
          options={VALIDITY.map((v) => ({ ...v }))}
          className="w-48"
          onValueChange={setValidity}
        />
        <Button
          size="sm"
          variant="primary"
          type="submit"
          busy={busy}
          disabled={!name.trim() || busy}
        >
          Make invite link
        </Button>
      </form>
      <p className="text-xs text-ink-3">{ROLE_HINT[role]}.</p>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {live && (
        <OneTimeLink
          url={made.url ?? ""}
          label={`Invite link for ${made.invite.name}`}
          note={`Send it to ${made.invite.name} now: it is shown only this once, and whoever has it can join.`}
        />
      )}
      {invites && invites.length > 0 && (
        <ul className="max-w-xl divide-y divide-line" aria-label="Open invites">
          {invites.map((i) => (
            <li key={i.id} className="flex items-center gap-2 py-1.5 text-[13px]">
              <div className="min-w-0 flex-1">
                <div className="truncate">
                  {i.name}{" "}
                  <span className="text-ink-3">
                    · {i.user_id ? "another device" : ROLE_LABEL[i.role].toLowerCase()}
                  </span>
                </div>
                <div className="truncate text-[12px] text-ink-3">
                  made by {i.invited_by} {formatAgo(i.created_at)} ·{" "}
                  {i.expires_at <= Date.now()
                    ? "link expired"
                    : `link expires ${until(i.expires_at, Date.now())}`}
                </div>
              </div>
              <AskButton
                label="Revoke"
                about={`the invite of ${i.name}`}
                onConfirm={async () => {
                  setError(null);
                  await api.revokeInvite(i.id).catch((e) => setError(message(e)));
                  await onChanged();
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** A link for one's own second computer or phone, whatever the role. */
function OwnDevices({ api }: { api: TeamAdminApi }) {
  const [made, setMade] = useState<IssuedTeamInvite | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Section
      title="Add a device of yours"
      hint="Makes a link that signs in another computer as you: open Settings → Team there and paste it. It works once, within the hour."
    >
      <div>
        <Button
          size="sm"
          busy={busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            void api
              .inviteOwnDevice()
              .then(setMade, (e) => setError(message(e)))
              .finally(() => setBusy(false));
          }}
        >
          Make a device link
        </Button>
      </div>
      {made && (
        <OneTimeLink
          url={made.url ?? ""}
          label="Device link"
          note="Keep it to yourself: whoever has it is signed in as you."
        />
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </Section>
  );
}
