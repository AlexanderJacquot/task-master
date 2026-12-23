# ADR 055: Your own server and a team's at the same time

Status: accepted (2026-12-23); M1 to M3 (the desktop) built on branch
`feat/own-and-team-server`, M4 (the phones) on `feat/phone-team-connection`. "As built" at the
end says where the build differs. Changes ADR 033 ("the desktop follows its server", "work and
personal run on separate machines") and lifts "one server per device" of ADR 048. Extends
ADR 015.

## Context

The app syncs with one server. If that server runs a team, the team space comes with it, and
the same account syncs both: the personal space over `/sync/*`, the team's over `/team/*`
(ADR 033). That was right when the team server was for a work computer and the home server for
another one. Invite links (ADR 048) changed who arrives: someone who already uses the app, often
with a server of their own, is invited to a team. Today they must

- disconnect from their own server, so their phone and other computers stop following, and
- sync their own tasks to the team's server. The team cannot see them in the app, but whoever
  runs that server can read them: a space there is a plain SQLite file.

The user asked for the team's address to be apart from sync (2026-12-23). The settings pages now
are; the account behind them is still one.

What the code already gives:

- The two spaces are two databases with their own log, cursor, device id and clock offset. A
  round is `sync_with(client, store)`, for one pair. Nothing in merging knows of the other space.
- A server creates a member's personal space at the first request to a personal route. A device
  that only calls `/info` and `/team/*` never makes one.
- What ties them is the account: `config.sync`, read by the engine, the calendar, share links,
  member pictures and the live layer; and the engine's round, which syncs the team space from
  `Host::after_round`, so only once the personal round succeeded. When the personal space cannot
  sync, a whole round leaves the team's out too.

## Decision

**Two connections, one per space.** The app keeps up to two accounts: the *personal* one syncs
the personal space, the *team* one syncs the team space. Either may be absent, and both may name
the same server. Neither knows of the other.

| Personal connection | Team connection | What the app is |
| --- | --- | --- |
| none | none | on this device only |
| own server | none | today's personal app |
| none | team server | on a team; own tasks on this device only |
| own server | team server | **new**: both |
| team server | team server | today's team app, for those who want it |

**No server change.** The team connection uses `/info` and `/team/*`, the personal one `/sync/*`,
`/blobs/*`, `/events` and the calendar routes, all as they are. No schema change, no new route.

### Accounts

- `config.sync` stays the personal account. `config.team_sync` is the team's, a `SyncAccount`
  too, its token in the keychain under `team.token`. Phones: `team-account.json` beside
  `account.json`.
- A token is only ever sent to the server it came from: each connection makes its own `Client`.
- **On update**, a device whose one account is a member's gets it in both places: nothing
  changes for it. It is known from `team/member.json`, also offline, else from the first
  `/info`. This happens once (`accounts_split` in the config), so a team left later stays left.

### Engine

One `Engine` per connection, the same type, each with its own state, round lock, loop and event
stream. The team's round is: read `/info`, open or close the team space (`follow_team`), sync it.

- `Host::store` gives a `&dyn Replica` instead of a `&Mutex<Store>`, since the team's store may
  close during a round. The trait exists for that already.
- `after_round`, `team_only_round`, `pending_elsewhere`, `unsent_elsewhere`, `team_cursor`,
  `watch_team`, `announced_team` and the `TEAM_ERROR` prefix go away: they carry one space's sync
  through the other's.
- A server that is down, too old or refuses a token stops its own space only.
- Lock order is unchanged (history, personal, team). The two rounds never hold both stores.

### Which connection does what

| | Connection |
| --- | --- |
| Tasks, notes, boards, attachments | the one of the space they live in |
| People, invites, picture, leaving, live boards | team |
| Calendar on the server, its lease | personal |
| Share links | the one of the board's space; Settings lists both, and still lists one when the other is unreachable |
| Files page, remote MCP | personal, as today |

The calendar gains from this: a team server refuses its calendar routes to members (ADR 033), an
own server does not. Someone on a team can now have their own server run it.

### Joining, disconnecting, leaving

- **Joining a team touches the team connection only.** No merge-or-replace question and nothing
  to disconnect first: paste the link, Join.
- **Own tasks do not go to the team's server unless asked.** With no personal connection they stay
  on this device, and Settings → Sync offers "Use your team's server" beside the address of one's
  own. That copies the team account to the personal one and asks how to start, as today.
- **Disconnect** (Team) drops the team account and this device's copy of the team space. **Leave**
  (ADR 048) also takes the person out on the server. The personal connection goes on, unless it
  uses the same server: its token is then gone, so it is dropped too, and the confirmation says
  that own tasks will no longer sync.
- **Moving one's own tasks home**: disconnect in Settings → Sync, connect to the own server,
  Merge. The team stays. Each device does this once; until then, one still on the team's server
  does not see what the others change.
- **Unsent team edits are kept.** Closing the team space deletes its copy, today even with edits
  the server never got. It is first saved to `backups/` when it has any, as already done for
  someone made a viewer.

A member's token pasted in Settings → Sync makes a personal connection only; the page then says
which team the server runs and offers to open it. The phones do the same (M4).

### Settings and IPC

Settings → Sync shows the personal connection, Settings → Team the team's, each with its own
state, error and last sync. The rule that decides which page has the one connection
(`throughTeam`) goes away. The sync frequency applies to both.

No new command. `sync_status`, `sync_connect`, `sync_set_token`, `sync_sign_in`, `sync_now`,
`sync_disconnect` and `revoke_share_link` take a `space` (`personal | team`), and the
`SyncChanged` event names it. `sync_join` stays personal: a team space has nothing to merge.

## Consequences

- **Two servers must match the app's version.** Sync needs the same database version on both
  sides (ADR 015). With one server, its owner updates both together. With two, run by different
  people, an update of the app that brings a migration stops the space whose server is behind
  until someone updates it. Work goes on offline and is sent afterwards, and the other space is
  not affected, but this will happen with every migration. Settings and the sync error name the
  server that is behind. This is the main cost of the decision.
- **Devices on only one side see only that side.** A phone on the own server alone does not show
  the team. Time blocks and notes about a team task reach it, but the task does not: such blocks
  are hidden there, as for a deleted task. "Share to team" makes a project vanish from it.
- **Notes about team work follow the personal space.** A meeting, a personal note or an agent
  session about a team task goes to one's own server. Team rows themselves never do. A team that
  minds should know.
- **Share to team spans two servers.** The two local writes stay one undoable action, but the
  deletion may reach the own server before the team's gets the project. Until then this device
  holds the only live copy; the backup on close covers losing the membership in between.
- Two event streams and two rounds, as a team device has today; one of each without a team.
- Going back to an older version with two different servers: it reads the personal account only,
  finds no team there and deletes the team copy. Joining again pulls it back.

## Choices

Asked as open questions; the user took each default (2026-12-23).

1. **Where do a new member's own tasks go when they have no server?** Default: they stay on the
   device. The other choice, syncing them through the team's server as today, backs them up and
   follows them to a second work computer, but puts them on someone else's machine unasked.
2. **Is stopping on a version difference good enough?** Default: yes at first, with the message
   above. Warning before an update that would leave a server behind is a small next step; letting
   neighbouring versions sync is a decision about ADR 015, not this one.
3. **Do the phones come in the same release?** Default: no. They keep one sign-in that fills both
   connections and get a team page after the desktop.

## Deferred

- Several teams at once: the team connection is one, as the team space is.
- Deleting one's personal space from a team's server in the app after moving home or on leaving.
  The operator deletes `spaces/user-<id>/` for now (docs/server.md). It needs a route, and an
  answer for the person's other devices that still sync there and would send everything again.
- Google Calendar sync of blocks on team tasks (ADR 033).

## Rejected

- **Profiles** (one data folder per server, switched or in two windows): no Today, calendar or
  search across work and personal, which is the reason to use one app for both.
- **The own server syncs with the team's** on the person's behalf: one connection per device, and
  a phone would get the team for free. But that server would hold the team's data and the
  person's team token, carry roles, live boards and pictures across, and be needed for team work
  to move at all. Someone without a server would need the direct way too.
- **Encrypting the personal space on a team's server**: it answers who can read it, not that the
  person's other devices are elsewhere. The server also reads ops to order and check them, runs
  the calendar and serves share links.
- **One engine with two accounts**: the least code to write, but it keeps each space waiting on
  the other, which two servers make worse.

## Milestones

1. **M1 Engine**: `Host` over a `Replica`, one engine per connection, the hooks above removed;
   the desktop and the phones run two connections from one account. Nothing changes on screen.
   Tests: a dead personal server leaves the team syncing and the reverse; a removed member loses
   the team space only; unsent edits are backed up.
2. **M2 Accounts**: `team_sync`, its keychain entry, the split on update, `space` on the
   commands; calendar, share links, pictures and live boards on the right connection. Tests: two
   test servers and one device; no personal space appears on the team's server; neither server
   ever sees the other's token.
3. **M3 Desktop**: the two settings pages, joining without disconnecting, "Use your team's
   server", moving home. `scripts/team-sim` gains a second, personal server for Carol.
4. **M4 Phones**: a team page with its own sign-in, on both (docs/phone-features.md).

## As built (M1 to M3)

- **What closes the team space is the server's word only.** `/info` names no member when the
  request has no token, so a device whose token is missing (a locked keychain) reports that and
  keeps its copy; before, the personal round failing first hid this. A 401 or 403 on a team
  route closes it only when `/info` agrees: a proxy in front of the server can answer the same.
- **`after_round` became `synced`**, called after a round of its own space: the phone refreshes
  its calendar there, and the desktop finishes the split of the accounts. The team's side of a
  round (open, close, start over for a new viewer) moved from the two shells into the engine.
- **`SyncStatus.notice`** (new) keeps where unsent team edits were saved, past the next round.
  The backup is `backups/team-unsent-<ms>.sqlite`, with the files those edits attached. When it
  cannot be written, the copy stays.
- **`sync_status` answers without the network** and lets `SyncChanged` tell what the server says:
  the app's first screen waits for it, and a team server that is down must not hold it up.
- **No token is typed twice**: connecting to the address the other connection uses takes its
  token ("Use your team's server", and "Open the team here" the other way round).
- **`share_links` returns** the links with the connection that reaches each, and which servers
  did not answer.
- **Leaving** drops the personal connection when it has the same token, or when the server
  refuses its other one.
- **Phones** ran two engines on their one account until M4.

## As built (M4, the phones)

- **`team-account.json` is also the mark that the accounts are split.** No file: `account.json`
  may still be a member's from when it served both. `null` in it: looked at, and no team, so a
  team left later stays left. There is no `accounts_split` to keep beside it. A file that cannot
  be read is an error, never "no team".
- **Only the process that syncs changes the accounts** (`Core::start`). Widgets, the share
  extension and shortcuts open the same folder in processes of their own: they work the split out
  in memory, write nothing and delete nothing. A widget already running opens the team the app
  joined meanwhile, or lets go of the one it left, when it next redraws (`Core::resume`).
- **Every sync function takes a `SyncSpace`**, and `Listener::sync_changed` names it, except
  `sync_join` (one's own tasks only) and `sync_all`, which syncs both at once for pull to refresh
  and the background round: a slow server must not use up the other's time.
- **What both phones show comes from the core**: `SyncStatus.step` (what a page offers next),
  `sync_health` (the one sync button for two connections), `team_membership` (role, only admin,
  whether one's own tasks are on that server too).
- **`engine::leave_team`** is shared by the desktop and the phones: who else is signed out by
  leaving is decided in one place.
- **The kept copy of unsent edits** is named inside the app's folder. A phone has no way to open
  it yet: it is there for whoever can read the app's files.
- **People, roles and invites stay on the desktop**; the phones say so. Share links too.
