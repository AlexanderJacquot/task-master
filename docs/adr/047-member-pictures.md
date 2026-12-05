# ADR 047: Member pictures

Status: proposed (2026-12-04). Not built: written to review before any schema or server
change. Follows ADR 033 (team spaces), ADR 011 (files by hash) and ADR 024 (OIDC sign-in).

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

## Open questions

- Should a picture be removable by anyone but its member (no roles exist yet, ADR 033)?
- 128 px WebP is about 5–10 KB; is 64 KB the right ceiling?
