# ADR 046: Board share links

Status: proposed (2026-12-02). Builds what ADR 043 "Designed for, not built" and
`docs/whiteboard-plan.md` §11 left for later; departs from them where noted below.

## Context

A board could be seen only in the desktop app, by its owner or by members of a team server.
The user wanted to open a board from a phone, and to hand a board to someone with no account
and no app, to look at or to draw on. The sync server already runs on a public address
(ADR 024) with OIDC sign-in, and holds a copy of every board that syncs.

Two choices were the user's (2026-12-02):

- **Where links are made**: in the desktop app, which is already signed in to the server
  (with OIDC or a token). A web console would need its own browser sign-in and a new
  redirect URI on the identity provider; it is not built.
- **What a link allows**: each link is either a **view** link or an **edit** link.

## Decision

**A share link is a token for one board**, kept in a `share_links` table of
`server.sqlite`, next to the device tokens but apart from them. Only its SHA-256 hash is kept;
the token (`tms_…`, told apart from device tokens' `tm_…`) is returned once, when the link is
made. A link names its board, the space the board is in (the server's own, the team's, or a
member's), its mode, the device token that made it (by name), when it was made, an optional
expiry and when it was last opened. Revoking deletes the row.

**Owner routes** take a device's sync token: `GET /share/links` (those of the spaces the token
reaches, optionally of one board), `POST /share/links` (the board must already be on the
server; the answer is the link, its token and, when `TM_PUBLIC_URL` is set, its URL),
`DELETE /share/links/{id}`.

**Guest routes** take the share token and nothing else, and reach that one board only:

- `GET /share/board` (the whole board, or with `after` the changes since an op `seq`): its
  elements and, for task and note cards, read-only faces (title, a note's first lines,
  project, status, priority) built on the server. Comments are not sent.
- `POST /share/board/execute` (edit links): up to 50 writes in one request (2 MB), run through
  the same board commands as everyone's (`core::execute`, one transaction with its ops), so they
  sync to every device. Writes add, change and delete **plain elements** only. A guest cannot
  add or turn an element into a task card, a note card or an image, nor name any row: those
  stand for the owner's data, which a guest could read through a card. The commands check that
  each element named is on that board. In the team space, the ops are authored by the member
  who made the link.
- `GET /share/board/events`: a server-sent event stream announcing the space's newest op
  `seq`; the page then reads the changes after its own. It checks every 30 s that the link
  still opens, and ends when it does not.
- `GET /share/board/files/{id}`: the content of an image on that board (an SVG is sent as an
  attachment, never as a page).

**The guest page** is a second Vite entry of the desktop app (`guest.html`,
`pnpm build:guest`) with the board engine and its toolbars and no store, built into static
files the server serves at `/b/` from `TM_WEB_DIR` (the server image includes it). The token
rides in the URL's fragment (`/b/#tms_…`), which browsers do not send, so it stays out of
access logs and `Referer`; the page sends it as a bearer token. The page has a strict CSP (only
its own origin), `no-referrer` and `noindex`. It follows the system's light or dark setting,
pans, zooms and pinches; an edit link adds the board's toolbars (the laser and comments
left out), without undo, comments, cards or images. A guest's own writes show at once and
go out in order.

**In the desktop app**, a board's menu has "Share by link…" whenever this device syncs: make
a view or edit link that lasts a day, a week, 30 days or until revoked; copy its address while
it shows (only then); see and revoke the board's links. Settings → Sync → "Shared links" lists
every link with its board and revokes them. Three IPC commands carry this: `share_links`,
`create_share_link`, `revoke_share_link`. A board made a moment ago may not be on the server
yet: `create_share_link` then syncs and asks again.

### Departures from the plan (whiteboard-plan §11)

- Routes are `/share/*`, not `/api/v1/boards/{id}`: the link, not the URL, names the board.
- Tokens live in their own table, not as a `board:<id>:…` scope of device tokens, so no
  device-token route can ever accept one.
- Guests follow changes through head announcements and reads of changes, not the live layer
  (`/team/live`): no presence, cursors or "guest" badge yet.
- No web operator console; links are made from the desktop.

## Consequences

- Anyone who holds a link opens the board from anywhere the server is reachable. On a public
  server that is the internet: links are for boards one means to show, and they expire or are
  revoked to stop them. Nothing else of the server is reachable with one.
- No schema change in `tasks.sqlite`; `server.sqlite` gains a table on first start. The guest
  routes need a server with this change, and the image now carries `/web`.
- Older servers answer the owner routes with an empty 404: the desktop says to update the
  server.
- The server image gains a Node 24 stage (pnpm through corepack) that builds the guest page;
  the release of the image now depends on the JavaScript build as well as Cargo.
- A link stops opening when its owner is removed from the team or its board is deleted
  (audit 2026-12), Share to team included: that deletes the personal board, so its earlier
  links answer 404.
- Guests' edits are ordinary ops: they reach every device, undo there like anyone's edits,
  and are kept in the op log.
- Later: presence and cursors for guests on the live layer; a web console; images and cards
  added by guests from what they can see.
