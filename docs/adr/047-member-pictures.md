# ADR 047: Member pictures

Status: accepted and built (2026-12-11, branch `feat/member-pictures`; proposed 2026-12-04).
Follows ADR 033 (team spaces), ADR 011 (files by hash) and ADR 024 (OIDC sign-in).

## Context

Team tasks show their assignee as initials in a colored circle (`MemberAvatar`, on board
cards, list rows, the Assignee pill and the Team page). The user wants the assignee's
profile picture there. A member today is `id`, `name` and `color`, written by the server
from its users (`reconcile_members`); clients may not push member ops. Nothing about a
member's face exists anywhere: the OIDC exchange reads `sub`, `preferred_username` and
`groups` only.

## Options

1. **The OIDC `picture` claim.** Read it at sign-in and keep the URL on the user. Google
   sends one; Authelia (the homelab's provider) does not by default, and a token-only
   server (no OIDC) never would. Every client would load a third-party URL: no picture
   offline, a request to Google per avatar, and a URL that expires or changes.
2. **A picture each member uploads.** Settings → Team gets "Change picture". The app crops
   and scales it to 128×128 WebP in the webview (canvas, no new dependency), stores it as a
   team blob by hash like an attachment (ADR 011), and asks the server to set it:
   `PUT /team/members/me/picture {hash}`. The server checks the blob is stored and is an
   image under 64 KB, then writes `UpdateMember { picture }`, since members stay
   server-written. Clients pull the blob with the team's other files and show it offline.
3. **Both:** option 2, seeded from the OIDC claim when there is one (the server fetches
   the URL once at sign-in and stores the bytes as the blob).

## Proposal

Option 2 now; option 3's seeding later if wanted, since it needs only the server.

- Migration: `members.picture TEXT NULL` (a blob hash). Desktop and server move together
  (ADR 015).
- Core: `Member.picture`, `UpdateMember` gains it; `execute` refuses a hash not stored.
- Server: the route above, team members only, each member only their own picture; the
  blob is checked by its magic bytes and size.
- Desktop: `MemberAvatar` shows the picture through `tm:` when the member has one and the
  file is present, else the initials it shows today. Settings → Team: change or remove.
- Removed members keep their picture hash; their blob stays, as attachments do.

## Decision

Option 2, built as proposed with these changes found while building it:

- **The route takes the image, not a hash**: `PUT /team/members/me/picture` with the bytes
  (`DELETE` removes it). The server stores them with the team's files and writes
  `UpdateMember { picture }` in one call, so there is no window where a member names a
  file the server lacks, and no second round trip. It answers the member as written.
- **`execute` checks the value is a hash, not that the file is stored.** A device applies the
  member op from the server before it downloads the file, so a "file stored" check in the
  core would refuse every pulled picture. The server is the only writer and stores the file
  first.
- **WebP, PNG or JPEG.** WebKit (the macOS webview) does not encode WebP from a canvas, so
  the app sends JPEG there. The server reads the magic bytes (`taskmaster_core::image_mime`);
  an SVG is refused.
- **Files**: a live member's picture counts as in use (`file_in_use`: never purged, never
  dropped), and `missing_files` lists it, so sync downloads it as an attachment's. A new
  device keeps the file it uploads, so its own picture shows at once.
- **Serving**: `tm://localhost/member-picture/<hash>`, from the team store, only for a hash
  a live member names. The avatar shows the initials underneath and while the file has not
  arrived, and tries the picture again after 5 s, 15 s, 1 min and 5 min.
- **Where** (since ADR 048 in Settings → Team): Settings → Sync, under the team line (there is no Settings → Team): "Add a
  picture…", "Change picture…", "Remove". The app takes the image's middle square.
- **Migration 28** (`0028_member_picture.sql`). ADR 048's `members.role` moves to 29.
- The OIDC claim (option 3) is left for later; nothing in this design stands in its way.
- **Not on whiteboard cards**: a task card drawn on a board's canvas still shows initials
  (`boards/engine/card.ts`). Board columns, list rows, the Assignee pill and the Team page
  show the picture.

## Open questions, answered

- Only its member sets or removes a picture: the route is `me`, and no roles exist yet. With
  ADR 048, an admin could remove one; that is for 048.
- 64 KB stays the ceiling: 128 px at WebP 0.85 or JPEG 0.85 is well under it, and the app
  lowers the quality before giving up.
