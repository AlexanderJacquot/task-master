# ADR 048: Team management: roles and invite links

Status: accepted (2026-12-23), built on branch `feat/team-management`. Proposed 2026-12-07.
Follows ADR 033 (team spaces), which deferred "roles (viewer, admin)" and "invites by link
instead of handing out tokens". Task `01a24131`. Where the build differs from the proposal,
"As built" at the end says so and wins.

## Context

A team today is run from the server's shell. The operator adds a user
(`task-master-server user add`), makes a token for them (`token add … --user`) and hands it
over; the newcomer pastes the server address and the token into Settings → Sync. Removing
someone is `user remove`. Every member can do everything: edit and delete any team task,
project, epic, note or board, share a personal project into the team, and make share links
to team boards (ADR 046).

That is fine for the person who runs the server and nobody else. A team lead cannot invite
anyone from the app, a stakeholder who should only look and comment gets full write access,
and a token sent over chat stays valid until someone remembers to revoke it.

Chosen by the user (2026-12-07):

- **Three roles**: admin, member, viewer.
- **Invites by link**, made in the desktop app, single use.

## Decision

### Roles

| | Viewer | Member | Admin |
| --- | --- | --- | --- |
| Read every team row, follow the team boards live | yes | yes | yes |
| Comment on tasks and boards, edit or delete their own comments | yes | yes | yes |
| Their own personal space, Today picks, time blocks on team tasks | yes | yes | yes |
| Create, edit, move and delete team rows (tasks, projects, epics, notes, boards…) | no | yes | yes |
| Be assigned a task | yes | yes | yes |
| Share a personal project or board to the team (`share_project`, `share_board`) | no | yes | yes |
| Make view links to team boards (ADR 046) | no | yes | yes |
| Make edit links to team boards | no | yes | yes |
| Invite, change roles, rename and remove people, revoke their devices | no | no | yes |

A role belongs to a **user** on the server, not to a token: every device of a person has
the same rights. There is always at least one admin: the server refuses to demote or remove
the last one.

### Where roles live

- `server.sqlite`: `users` gains `role TEXT NOT NULL DEFAULT 'member'`
  (`admin | member | viewer`). The server is the authority; every check below reads it.
- The team space: the `members` entity gains `role` (migration 29: 27 went to Jira, ADR 049, and 28 to member pictures, ADR 047; a plain column, `member`
  for existing rows), written by `reconcile_members` like the name and color, so every
  device knows everyone's role offline. Clients still may not push member ops.
- `/info` gains `team.me.role`, so the desktop knows its own rights before the first pull.

**On upgrade, existing users become admins.** Today everyone can do everything; making
them members or viewers would take rights away from people without anyone choosing to.
An admin then lowers whoever should have fewer rights. A server with no users yet gets its
first admin from the CLI (`user add <name> --role admin`), or from the first invite
redeemed (below).

### Enforcement

On the server, at the one place every team write passes:

- **Team push** (`/team/sync/push`): a viewer's batch may only hold ops on `comment` and `board_comment` entities
  (task comments, board threads and replies) that they authored, and `task_marks` never
  reach the team space anyway. Any other op is refused with 403 and the role named, and the
  whole push is refused, as for an op of another author today. Members and admins pass as
  today.
- **Live layer** (`/team/live`, ADR 043): a viewer's element writes are dropped by the
  relay; cursors and presence still go out.
- **Remote MCP** (ADR 024): a viewer's token gets the read tools only.
- **Share links**: `POST /share/links` refuses a team board to a viewer. Their existing
  links stay; an admin revokes them in Settings → Sync → Shared links.
- **Admin routes** (below) require an admin.

In the core, nothing new is enforced: a store has no notion of who may write, and a
viewer's desktop never sends what the server would refuse because the UI does not offer
it. If it did (an older desktop, a bug), the push fails and the sync error names the role,
as other refused pushes do today. The ops stay in the local log; ADR 015's repair path
already covers rejected pushes.

In the desktop, a viewer sees team rows read-only: no inline edits, no drag between
columns, no create inputs in team projects, the board's tools reduced to the hand and
comments (as for a view link), and "Share to team" hidden. A small "Viewer" badge sits next
to the team's name in the sidebar so the difference is never a mystery.

### Invite links

An admin makes an invite in Settings → Team → Invite: a **name** (shown to the team,
editable later), a **role**, and how long it is valid (a day, a week; a week by default).
The server stores it in a new `invites` table of `server.sqlite`: id, SHA-256 of the token
(as share links, ADR 046), name, role, made by (user), made at, expires at, redeemed at.

The token (`tmi_…`) is shown once, inside a link: `https://<server>/join/#tmi_…`. As with
share links, the token rides in the fragment, so it never reaches access logs or
`Referer`. The `/join/` page is static (served from `TM_WEB_DIR` with the guest page):
it says who invited them and to which team (read with `GET /team/invite` and the token),
offers the installers, and shows the steps "Open Task Master → Settings → Sync → Join with
an invite link → paste". It never asks for a password.

**Redeeming.** In the desktop, Settings → Sync has "Join with an invite link": paste the
link, check the server's name and the team's, choose this device's name, Join. The desktop
calls `POST /team/join` with the invite token and the device name. The server, in one
transaction: checks the invite (exists, not expired, not redeemed), creates the user with
the invite's name and role, marks the invite redeemed, and issues a `sync` token bound to
that user, named `<user>@<device>`. The desktop stores the token and server address as if
they had been typed, and syncs. A redeemed, expired or revoked invite answers 410 with a
message the desktop shows as is.

**More devices for the same person.** Settings → Team → "Add a device" makes a one-use,
one-hour link of the same kind bound to the *caller's* user (`invites.user_id` set, no new
user created). The person opens it on their other machine.

**With OIDC sign-in** (ADR 024): team mode still needs `TM_AUTH=token` (ADR 033), so
invites stay the only way in. Mapping OIDC users to team users stays deferred.

### Admin routes

All under `/team/admin/`, with a team-member token whose user is an admin:

- `GET members`: users with role, made at, and their devices (token name, last used).
- `PATCH members/{id}`: `{ name?, role? }`; refuses to leave the team without an admin.
- `DELETE members/{id}`: as `user remove` (their tokens are deleted, their devices drop
  the team copy at the next sync, ADR 033); refuses the last admin.
- `DELETE members/{id}/devices/{name}`: revokes one device token.
- `GET invites`, `POST invites`, `DELETE invites/{id}`: open invites, make one (the answer
  holds the token and link once), revoke one.

Plus, for anyone: `GET /team/invite` (with the invite token: team and inviter names,
role, expiry) and `POST /team/join` (above). Both are rate limited per address (10 a
minute), since they take no account.

The CLI keeps working and gains `user role <name> <role>` and `invite add <name> --role …`
(prints the link), for a server without any admin device yet.

### Desktop

Settings → Team (shown with a team, as today):

- **People**: everyone with their avatar, name, role and devices. An admin can rename,
  change a role (a select), remove (with a confirmation naming what happens to their
  devices), and revoke a single device. Others see the list read-only.
- **Invites** (admins): "Invite someone…" (name, role, validity → shows the link with Copy,
  once) and the open invites with Revoke.
- **Add a device** (everyone): the one-hour link for one's own other machine.

New IPC commands, on the injected `SyncApi` like the share-link ones (ADR 046):
`team_admin_members`, `team_admin_update_member`, `team_admin_remove_member`,
`team_admin_revoke_device`, `team_invites`, `create_team_invite`, `revoke_team_invite`,
`join_team` (redeem). CLAUDE.md's IPC list gains them.

## Consequences

- Migration 27 (`members.role`) and the new push checks: desktops and server update
  together, as every team change so far. A 0.38 desktop on a 0.39 server sees no roles
  (no column) and is refused nothing it was allowed before, since everyone starts admin.
- The `/join/` page and the admin routes need `TM_PUBLIC_URL` to build links; without it
  the desktop builds them from the server address it already has (as for share links).
- A viewer's local copy of the team space still holds everything they can read; a role is
  about writes, not secrecy. Per-project visibility stays deferred.
- An invite link is a bearer credential for a week: whoever opens it first joins. Admins
  see open invites and revoke them; a redeemed one is useless.
- `reconcile_members` now also writes roles; a role change reaches every device at its next
  pull, within seconds through `/team/events`.

## Rejected

- **Roles per token**: a person's laptop and phone with different rights is confusing and
  nobody asked for it.
- **Enforcing roles in the core** (refusing commands in `core::execute`): every device
  would need to trust every other device's idea of the roles at the time of each op, and
  merges of ops made before a role change would become ambiguous. The server checks at push
  time, against the current role, and is the only writer of roles.
- **E-mailed invites**: the server sends no mail and should not start for this.
- **A `task-master://` deep link** that opens the app on the invite: it needs
  `tauri-plugin-deep-link` (a new dependency, a registered scheme on three OSes) and the
  paste flow covers it. Worth a later ADR if pasting proves annoying.
- **Invites that create a user on first use with the name they type**: the admin names
  people, so the team never sees an unexpected name.

## As built (2026-12-23)

The three open questions took the proposal's own defaults, none of which closes a door:

1. **Only admins invite**, viewers included.
2. **Members keep making edit links** to team boards, as before.
3. **On upgrade every existing user becomes an admin.** On a new team server the first user
   is made an admin whatever role is asked, so a team never starts without one.

What changed on the way:

- **Schema 31** (`0031_member_role.sql`), not 29: other migrations took the numbers between.
- **The core does check roles**, against the proposal. `Spaces` refuses a viewer's team edits
  on their own device ("you are a viewer in this team: you can read everything and comment")
  before anything is written. Without it, one refused op would sit in the local log and block
  every later push, comments included. It is a guard for this device only: merging never
  looks at roles, so the reason the proposal gave against it (ops judged by another
  device's idea of the roles) does not arise. The server stays the authority.
- **Refusals are 400, not 403.** A desktop reads 401 and 403 as "this device is no longer in
  the team" and deletes its copy of the team. A role refusal must not do that.
- **Made a viewer with unsent edits**: the push is refused, so the desktop backs the team
  copy up, takes the team's state again and carries on, instead of failing at every sync.
- **Viewers resolve only their own board threads.**
- **Edit links made by someone who is now a viewer stop writing**; they still show the board.
- **No rate limit** on `GET /team/invite` and `POST /team/join`: a token has 256 random bits
  and works once, so there is nothing to guess.
- **Remote MCP**: nothing to do. Members' tokens never reached the team space there.
- **IPC names**: `preview_invite`, `join_team`, `team_people`, `change_team_person`,
  `remove_team_person`, `revoke_team_device`, `team_invites`, `create_team_invite`,
  `invite_own_device`, `revoke_team_invite`, `leave_team`.
- **What the desktop hides from viewers**: editing on tasks, notes, boards, projects, epics,
  the sidebar, board and list views, the team page and the capture pickers. The Lineage and
  Roadmap screens still let a viewer start a drag on a team row; the core refuses it, the
  row goes back and the reason shows.
- **One server per device**, as before (ADR 055, accepted, will allow one's own server and a team's
  together): someone whose app syncs with their own server
  disconnects from it before pasting an invite. Settings → Team offers it and the `/join/` page
  says so.
- **Everything of the team is in Settings → Team**, not Settings → Sync: the invite link, the
  team server's address and sign-in, one's picture (ADR 047), this device, leaving. Settings →
  Sync is for a server of one's own, and points to Team when a team's server does the syncing.
  `SyncStatus.server_team` (the team's name from `/info`, before signing in and after being
  removed) decides which page has the connection.
- **Leaving** (not in the proposal, which only let admins remove people): `DELETE
  /team/members/me` for any role, `leave_team` in the app. It signs out all the person's devices
  and disconnects this one; their own tasks stay on it. The only admin is refused.
- **Joining takes one step less**: when the server holds nothing of theirs, the app starts
  syncing right after Join.
- **The time limit is the link's**, never the membership's; the invite form says so.
- **Phones** follow roles through the same core (an edit is refused with the reason) but show
  no roles and cannot open an invite link: a phone still signs in with a token.

## Milestones

1. **M1 Server**: `users.role`, `invites`, admin routes, `/team/join`, push and live
   checks, CLI; end-to-end tests in `crates/server` (viewer refused, last admin kept,
   invite redeemed once, expired invite refused).
2. **M2 Core**: migration 29 (`members.role`), `reconcile_members` writes it; tests on
   in-memory SQLite; bindings regenerated.
3. **M3 Desktop**: Settings → Team (people, invites, add a device), Settings → Sync "Join
   with an invite link", read-only team UI for viewers; Vitest component tests.
4. **M4 `/join/` page** in the guest build, served by the server image.
