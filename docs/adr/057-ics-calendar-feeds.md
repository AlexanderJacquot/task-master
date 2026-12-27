# ADR 057: Read-only iCalendar (`.ics`) subscriptions and outbound private feeds

- Status: Accepted
- Date: 2026-12-27

## Context

Task Master supports 2-way calendar sync with Google Calendar (ADR 014), CalDAV (iCloud,
Fastmail, Nextcloud), and classic Outlook on Windows (ADR 030). Two common calendar
needs remain outside 2-way sync:

1. **Inbound read-only calendars** from providers that expose an `.ics` / `webcal://`
   subscription URL rather than OAuth or CalDAV — Proton Calendar private links, public
   holiday feeds, school/sports schedules, or a locked-down work Outlook view-only ICS
   link. Users want these alongside (or instead of) a 2-way calendar account.
2. **Outbound read-only publishing** of Task Master's own schedule (time blocks, day
   plans, due dates, milestones, and meetings) so external calendar apps (Proton
   Calendar, Apple Calendar, Thunderbird, or a work Outlook that blocks 3rd-party OAuth
   apps) can subscribe to Task Master over standard RFC 5545 `.ics`.

## Decisions

### 1. Inbound `.ics` / `webcal://` feed subscriptions

- **Additive to 2-way sync**: feeds are stored independently of Google/CalDAV/Outlook
  (`AppConfig.ics_feeds` locally; `ics_feeds` in `/data/calendar.json` on the sync
  server) and survive 2-way provider disconnect and runner handoff (`this_device` ↔
  `server`).
- **No database schema change**: subscribed feeds reuse `calendar_sources` and
  `calendar_events` with deterministic source IDs prefixed `ics:<feed-id>`. Two-way
  provider source synchronization (`save_sources`) and `clear` explicitly skip `ics:%`
  rows.
- **URL normalization & privacy**: `webcal://` and `webcals://` are normalized to
  `https://`. Stored feed URLs often contain secret tokens, so status responses return a
  redacted `url_display` (host + masked path/query) and never echo raw feed URLs to logs
  or status payloads.
- **Polite polling**: feeds are fetched on startup, on the 5-minute background tick, and
  on explicit **Sync now** (never on every task edit). Requests send `If-None-Match` and
  `If-Modified-Since`, honour `304 Not Modified`, cap response bodies at 16 MiB, and
  auto-populate the feed name from `X-WR-CALNAME` when the user leaves it blank.
- **iCalendar parsing**: reuses `crates/client/src/ical` (expanding `RRULE`/`EXDATE`
  over the sync window, reading `TRANSP`/`STATUS`/`CLASS` into `show_as`/`private`, and
  reading `URL` into `event.link`).

### 2. Outbound private `.ics` feed links on the sync server

- **Capability tokens in `server.sqlite`**: `calendar_feeds` mirrors `share_links`
  (ADR 046) — random 32-byte base64url tokens prefixed `tmc_`, stored only as SHA-256
  digests, shown once at creation, with label, `private_titles`, `created_by`,
  `created_at`, `last_used_at`, and `revoked_at`.
- **URL shape**: `GET /calendar/feed/{token}.ics`. Unlike browser board share links
  (which put the token in a `#fragment`), calendar apps make plain HTTP `GET` requests
  without JavaScript or custom headers, so the secret token must travel in the URL path.
  The endpoint returns `Cache-Control: private, no-store`, computes a weak `ETag` over
  the rendered payload, and answers `304 Not Modified` when `If-None-Match` matches.
- **Scope & team isolation**: management routes (`GET/POST /calendar/feeds`,
  `DELETE /calendar/feeds/{id}`) require `Scope::Sync` and `own_space_only` (on a team
  server, members cannot manage or read the server owner's outbound feed). A CLI
  (`task-master-server calendar-feed add|list|revoke`) mirrors the API for headless
  setups.
- **Rendered events**: `taskmaster_core::calendar::feed_events` exports timed blocks,
  all-day plans, due dates / milestones (`◆ ` prefix), and meetings from 60 days ago
  forward, honouring per-item `skip_calendar` / `plan_skip_calendar` /
  `due_skip_calendar` flags (ADR 044). When `private_titles` is enabled on a link, titles
  are redacted to `"Focus block"` (blocks), `"Planned task"` / `"Task due"` /
  `"Milestone"` (all-day items), and `"Busy"` (meetings), with descriptions stripped and
  `CLASS:PRIVATE` set.
- **Deterministic UIDs**: each item gets `<kind>-<id>@task-master` (`block-`, `plan-`,
  `due-`, `meeting-`) so calendar apps update events cleanly across polls without
  duplicates.
- **Reverse proxy**: just like `/b/` and `/share/`, reverse proxies with forward-auth
  must bypass forward-auth for `/calendar/feed/` so external calendar clients can fetch
  the feed using its secret token.

## Consequences

- Zero SQLite schema migration is required for either desktop or server.
- Users can combine any 2-way calendar (or none at all) with any number of read-only
  `.ics` feeds, and can publish their Task Master schedule to any standards-compliant
  calendar app without OAuth.
- Because outbound feed tokens are in the URL path, anyone with access to reverse-proxy
  access logs or a leaked URL can read the feed until revoked; `private_titles` reduces
  exposure for work calendars, and per-link revocation takes effect immediately.
