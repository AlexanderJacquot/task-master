# Progress

Running log for task-master. Read at the start of every session; update at the end.

## Current milestone

**Release 0.44.0** (2026-12-27, on `main`, tag `v0.44.0`; notes `docs/releases/0.44.0.md`): PRs #46
to #49 (Google 1-click connect, Settings → Calendar, `.ics` feeds, calendar right-click, the site on
its own domain). Schema 32, unchanged; the sync server needs the update for its new routes. First
build with the built-in Google client: try the sign-in by hand. Next: Google's branding and scope
verification (`docs/github-pages.md`).

**Website on `task-master.solarnexus.space`** (2026-12-27, branch `docs/custom-domain`, stacked
on `feat/ics-feeds-and-calendar-ux`). Pages and docs only, no app code.
- GitHub Pages stays the host: the homelab's public routes are geoblocked. The homelab
  repository only gets the CNAME (branch `feat/task-master-site-dns`).
- Canonical URLs, README and docs use the new address. `site/privacy.html`: one-step disconnect
  (also on the server), what the server keeps, private `.ics` links, new effective date.
- **To do by hand**, in the order of `docs/github-pages.md`: the custom domain in GitHub, the
  CNAME, then Search Console, Branding and the scope review. Merge this branch once the domain
  answers, with the release that contains the one-step disconnect.

**Read-only `.ics` subscriptions, outbound private `.ics` feeds & calendar right-click UX**
(2026-12-27, branch `feat/ics-feeds-and-calendar-ux`, stacked off `feat/calendar-revamp`;
ADR 057; tasks `01a207b6-ad53`, `01a2b452-7618`, `01a2b72a-d223`). No SQLite schema
migration; sync server adds `calendar_feeds` table in `server.sqlite`, `/calendar/ics` +
`/calendar/feeds` + public `GET /calendar/feed/{token}.ics` routes, and `calendar-feed` CLI.
- **Inbound `.ics` / `webcal://` feeds**: additive to any 2-way account (or standalone),
  reusing `calendar_sources`/`calendar_events` under `ics:<id>` IDs, with `webcal://` →
  `https://` normalization, redacted display URLs, conditional `ETag`/`Last-Modified`
  fetches (16 MiB cap), `X-WR-CALNAME` auto-naming, `URL` parsing, runner handoff, and
  Settings → Calendar management UI (add, color swatch, show/hide, inline rename, remove).
- **Outbound private `.ics` feeds**: SHA-256 hashed `tmc_…` capability links on the sync
  server exporting blocks, day plans, due dates/milestones (`◆ `), and meetings (60 days
  back forward, honouring ADR 044 skip flags) with optional `private_titles` redaction,
  weak `ETag`/`304 Not Modified`, deterministic UIDs, team-member isolation (`403`),
  `task-master-server calendar-feed add|list|revoke`, and Settings → Calendar UI with
  one-time `https://` + `webcal://` copy and gated revoke.
- **Calendar right-click & all-day task creation**: right-clicking a day header, all-day
  lane, empty time column slot, or month cell opens a `DayMenu` to add an all-day task
  (`today_on = iso`), add a timed task at that slot (in day/week time columns), or open
  day view; `ItemMenu` stops `contextmenu` propagation so item menus stay distinct.

**Calendar fixes, Google 1-click connect & Settings → Calendar revamp** (2026-12-27, branch
`feat/calendar-revamp`, off `main` at `be2f8ca`; tasks `01a2b44c-58a4`..`58eb`, `01a29d3c`).
No database schema change; sync server adds `POST /calendar/disconnect` and `active_device_id`
on `GET /calendar/status`.
- **7 calendar bugs fixed**:
  1. Sync-server disconnect (`server_sync::disconnect`) now pauses both Google (when signed in)
     and CalDAV identically so a detached desktop never runs unleased, and `CalendarStatus`
     surfaces the explicit `paused_no_server` state with working **Resume on this device** and
     **Disconnect** actions (plus 1-step **Disconnect** directly from `Server` via
     `POST /calendar/disconnect`).
  2. Multi-desktop handoff (`set_calendar_runner`) clears the opposite provider (`google` vs
     `caldav`), demotes stale local `runner: Server` config when the server reports
     `runner != Server`, and exposes live desktop leases via `RunnerStatus.active_device_id`
     (`other_device` state).
  3. Server worker (`crates/server/src/calendar.rs`) caches `GoogleCalendar` and
     `CaldavCalendar` instances across sync cycles while credentials are unchanged (preserving
     Google access tokens and CalDAV ETags/UIDs/clock).
  4. Desktop background loop (`calendar_sync::run`) tracks `server_running` and stops polling
     `GET /calendar/status` on every task edit when neither this device nor the server runs
     Calendar.
  5. CalDAV (`crates/client/src/ical/mod.rs`, `caldav.rs`) reads `TRANSP`, `STATUS`, `CLASS`
     and self `ATTENDEE` `PARTSTAT` into `show_as` / `private` on both meetings and shown
     calendars, and omits `CLASS` when `EventBody.private` is `None`.
  6. Planner (`CalendarPage.tsx`) excludes `show_as === "free"` timed events and meetings from
     `busyEvents`.
  7. `EventDetails` labels external links by destination/provider (`Open in Google Calendar`,
     `Open in Outlook`, or `Open event link`), and Settings surfaces the connected Google email
     from the primary `calendarList` entry.
- **Google 1-click connect & Settings → Calendar UI revamp**:
  - `build.rs` and `.github/workflows/release.yml` inject optional `TM_GOOGLE_CLIENT_ID` and
    `TM_GOOGLE_CLIENT_SECRET` at CI build time (ADR 014 amendment). Built-in connections keep
    empty `client_id`/`client_secret` locally, resolve full credentials for sync and server
    handoff, and normalize back on return.
  - Revamped `CalendarSettings.tsx` and `CaldavConnect.tsx` with 3 provider cards, 1-click
    Google connect with collapsed **Advanced: use your own Google Cloud OAuth client**, 5
    explicit connection/runner states, named `Sync server (<host>)` switch with 1-step
    Disconnect, and split write-target vs read-only calendar lists.

**Release 0.43.1** (2026-12-23, on `main`, tag `v0.43.1`; notes `docs/releases/0.43.1.md`): PR #45
(Android widget previews and Settings → Widgets). Schema 32, unchanged; no server change.

**Android widgets: previews in the picker, settings in the app** (2026-12-23, branch
`feat/android-widget-previews`, off `main` at `8890c89`; task `01a2a2a0-1818`). Android only, no
core change.
- **Previews**: the picker showed only the app's icon, since no widget declared a preview. Each
  has one now with sample data: a layout (Android 12 on, follows light and dark) and a picture
  of it (Android 10 and 11). How to redo them: docs/android.md.
- **Settings → Widgets** lists the placed Calendar and Tasks widgets with what they show; a tap
  opens the same screen as the launcher's pencil (`Widgets.placed`).
- Checked: clippy, `cargo test --workspace`, Biome, `pnpm test`, Android build and unit tests.
  Tried on the emulator (API 36): the picker in light and dark; the calendar changed from
  Settings and from the pencil, each seen by the other.
- Not tried: Android 10 and 11 (the pictures), other launchers, Settings with no widget placed,
  a real phone.
- There is no week view: Day, 3 days and Month are the choices on both phones.

**Release 0.43.0** (2026-12-23, on `main`, tag `v0.43.0`; notes `docs/releases/0.43.0.md`):
PRs #35 to #44 merged. **Schema 32** (`0031_member_role.sql`, then `0032_milestones.sql`): update
the sync server together with the desktops and phones; everyone already on a team becomes an admin.
- **Settled while merging**: the milestones migration went from 0031 to 0032. The sidebar's pills
  (#38) and a viewer's hidden buttons (#39) are both kept, and the milestone switch in a task's
  details is off for a viewer. The ideas demo (#42) now uses the real milestones.
- First release whose workflow builds the Android APK and `android.json` itself (#35).
- Checked on the merged tree: fmt, clippy, `cargo test --workspace`, bindings, Biome, tsc,
  `pnpm test`, both web bundles, the iPhone kit tests and app build, the Android build and unit
  tests. The merged app was not tried by hand.

**No hint in an empty Notes section** (2026-12-23, branch `fix/notes-empty-hint`, off `main` at
`85aa523`; task `01a2a031-da29`): the sidebar's Notes and Team notes no longer show "Markdown
pages that can link your tasks..." when empty, as Boards already did. Desktop only.

**Sidebar: which tasks the project numbers count, numbers in a pill** (2026-12-23, branch
`feat/sidebar-counts`, off `main` at `85aa523`; task `01a2a00f-17cc`). Desktop UI only.
- **Settings → Sidebar → Project numbers**: all tasks (cancelled left out, as in an epic's
  progress), open (the default, as before), to do only (the status category, so a project's own
  columns count too), or no number. Kept with the sidebar's layout on this computer
  (`projectCount`, `countsInProject` in `lib/sidebarLayout.ts`). Projects only: Inbox, Today and
  tags keep their open counts.
- **Look**: every number in the sidebar is one component, `features/sidebar/SidebarCount.tsx`
  (soft pill; outline and accent tint were compared in the showcase). Page links have the same
  right padding as project rows, so the pills line up.
- Checked: clippy, `cargo test --workspace`, Biome, tsc, `pnpm test`; the showcase in light, dark
  and parchment. Not tried in the desktop app itself, nor with a team.

**macOS two-finger swipe goes back and forward, at once** (2026-12-22, branch
`fix/macos-swipe-navigation`, off `main` at 0.42.0; `01a29622`). 0.42.0 turned on WebKit's own
gesture, which never started (`overscroll-behavior: none` on `html` blocks it). Made to work, its
sliding pages were distracting and cannot be turned off, so it is gone
(`enable_swipe_navigation`, and `wry` on `taskmaster-macos-panel`). Instead `lib/swipe.ts` reads
swipes from wheel events and `useSwipeNavigation` (`Layout`, macOS only) calls
`history.back()` / `forward()`, as wry does for a mouse's back and forward buttons.
- One page per swipe, 100 px into the stroke. Wheel events carry no touch or momentum phase, so
  a second swipe is told by a pause, a turn, or a speed that faded and grew again.
- A pane that can scroll that way when the gesture starts keeps all of it (board, roadmap: at
  the edge it navigates), so do canvases that take the wheel (whiteboard, Lineage). Dialogs and
  menus ignore it. The rest of the stroke is swallowed: it scrolled the next page's roadmap.
- The system's "Swipe between pages" setting no longer matters. A mouse's sideways wheel may
  count as a swipe (WebKit does not say which device it is).
- Tests: `swipe.test.ts`, `useSwipeNavigation.test.tsx`. Checked with synthetic trackpad events
  in a debug build and, on the showcase in a WKWebView, on lists, a project board, the roadmap,
  a whiteboard and Lineage; clippy, `cargo test --workspace`, Biome, tsc, `pnpm test`.

**The phones: one's own server and a team's** (2026-12-23, branch `feat/phone-team-connection`, on
top of `feat/own-and-team-server`; ADR 055 M4). No schema change, no server change.
- **Core for phones**: `crates/mobile/src/accounts.rs` (`account.json`, `team-account.json`, the
  split on update) and `sync.rs` (the two hosts, `SyncSpace` on every sync function, joining,
  leaving, `team_membership`, `sync_health`). Only `Core::start` writes the split; widgets follow
  the app onto a team and off it when they redraw. `engine::leave_team` is shared with the
  desktop; `Engine::account_changed` is gone.
- **iPhone** `SyncView.swift`, `TeamView.swift`, `SyncHub` and `TeamModel` in the kit; Settings has
  Sync and Team rows. **Android** `ConnectionScreens.kt`; the sign-in comes back to the page that
  started it. `docs/phone-features.md` has the rows.
- Checked: `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace` (809
  passed, 12 ignored), `pnpm biome check`, `tsc`, `pnpm test` (1241 passed, 2 skipped), the iPhone
  kit's tests (28) and app build, `gradle assembleDebug testDebugUnitTest` (22). The bindings come
  from the scripts.
- Tried on the iPhone simulator and the Android emulator with two local servers
  (`scripts/team-sim`): joining by invite link beside one's own server (iPhone) and without one
  (Android), a team task written while its server was down and the other space going on, "Use your
  team's server" and Merge, leaving with one's own tasks on the same server (Android), being
  removed with an unsent edit (iPhone), and an update from one `account.json` for a member and for
  someone with their own server.
- Not tried on screen: leaving on the iPhone (only its dialog), signing in to a team with OpenID, a
  token typed for a team, "Open the team here", a server on another database version, a widget
  after joining (Rust test), real devices. The desktop's Leave now goes through the shared
  `engine::leave_team` and was compiled, not tried again.

**Your own server and a team's at the same time** (2026-12-23, branch `feat/own-and-team-server`,
on top of `feat/team-management`; task `01a2a040`, ADR 055 M1 to M3). No schema change, no server
change. M4, the phones, is above.
- **Engine** (`crates/client/src/engine.rs`): one `Engine` per connection, told its space by
  `Host::space`. It now opens, closes and restarts the team space itself; the shells only supply
  `open_team` and `close_team`. The phones run two engines on their one account, and
  `SyncStatus` merges them for their screens.
- **Desktop**: `AppState.sync` and `team_sync`; `config.team_sync` with its token in the keychain
  (`team.token`); `AppConfig::split_accounts` gives a member's one account to both, once.
  `sync_*` and `revoke_share_link` take a `space`, `SyncChanged` names it.
- **Unsent team edits** are saved to `backups/team-unsent-<ms>.sqlite` with their attachments
  before the copy goes (`Store::backup_unsent`), phones too. `SyncStatus.notice` says where.
- **Found on the way**: `/info` names no member when no token is sent, so with the team's round on
  its own, a locked keychain would have deleted the team's copy. A missing token, or a refusal
  `/info` does not confirm, now keeps it. `sync_status` no longer waits on the network: the
  app's first screen did.
- `scripts/team-sim/run.sh own` runs a server of Carol's own.
- Checked: fmt, clippy, `cargo test --workspace`, Biome, tsc, `pnpm test`. Tried in the sim apps:
  the split on first start (tokens in the keychain); Carol joining by link while syncing with her
  own server, with no space of hers made on the team's; the team's server stopped while Sync
  went on; disconnecting with an unsent edit; Alice disconnecting her own tasks, then "Use your
  team's server" and Merge.
- Also tried: leaving a team whose server had one's own tasks too (both accounts and the team's
  copy go, the tasks stay). Fixed after the last build of the sim apps, so checked by tests
  only: the token field in Settings → Team when the sign-in is missing, a notice that outlives
  "Disconnect from it", and some wording.
- Not tried on screen: being removed and "Open the team here" (automated tests); a share link
  with two servers (tests cover the merged list, not making one); signing in to a team with
  OpenID and a server on another database version (no test for the team's connection).
- The phone apps were not built; no exported type of `crates/mobile` changed.

**Team management: roles and invites** (2026-12-23, branch `feat/team-management`, on top of
`feat/capture-in-project`; task `01a24131`, ADR 048). **Schema 31** (migration
`0031_member_role.sql`, `members.role`): update the sync server together with the desktops.
On that update every existing user becomes an admin.
- **Roles** admin, member, viewer, kept by the server (`users.role`), written to the team's
  `members`, checked at every team push, live frame, attachment upload and share link. The core
  (`spaces.rs` `check_role`) refuses a viewer's team edits on their own device first, so
  nothing unsendable gets in the log. Refusals are 400: 401/403 make a desktop drop the team.
- **Invites**: `crates/server/src/team.rs` (admin routes, `/team/invite`, `/team/join`), CLI
  `user role`, `invite add|list|revoke`; the page at `/join/` (`apps/desktop/join.html`, second
  entry of `vite.guest.config.ts`).
- **Desktop**: Settings → Team (people, roles, devices, invites, add a device; joining by link or
  by the server's address, one's picture, leaving), Settings → Sync for one's own server only (the
  shared steps are in `settings/syncConnection.tsx`), a viewer's read-only screens (`store/readOnly.tsx`, `readOnly` on the
  board's controller), "Viewer" beside the team's name.
- **Leaving**: `DELETE /team/members/me`, IPC `leave_team`, any role but the only admin.
- `scripts/team-sim/run.sh`: Alice is an admin, Bob a member, and a third app, Carol, is on no
  team until invited; `TEAM_SIM_ID` gives a second set of apps.
- **Fixed on the way**: Backspace on a whiteboard with nothing selected left the page (macOS's
  web view takes it as "go back").
- Checked: fmt, clippy, `cargo test --workspace`, Biome, tsc, `pnpm test`, the guest build; a
  team database from schema 26 opened by the new server. Tried in the three sim apps: an
  invite made and revoked in Settings → Team; Carol joining with a link made by the CLI, her
  own task kept; Bob made a viewer while his app was open; as Bob, a task and a whiteboard read
  and commented on, a card and a sticky that do not move, a refused task. The `/join/` page
  with an open and a revoked invite.
- After moving the connection and picture to Settings → Team, tried again in the sim: both pages
  as admin and as member, finishing a join, leaving, and rejoining in one go with a new link.
- A rebuilt sim app waits on a macOS keychain prompt at start, with no window, until it is answered.
- Not tried on screen: "Add a device" on a second device, removing someone and signing a device
  out, a member demoted with unsent edits, live cursors of a viewer (automated tests only).
  The phone apps were not built: no exported type of `crates/mobile` changed.

**Calendar widget: day, three days or month** (2026-12-23, branch `feat/capture-in-project`,
task `01a29fea-b9dc`). No schema change, no new command. **Update the sync server** for the
start of the month to show events (below).
- **Core for phones**: `Core::agenda(days, now)` (`crates/mobile/src/agenda.rs`) lists what is on
  each day, as the desktop's calendar draws it: events, meetings, time blocks, planned tasks,
  due tasks. Both widgets draw from it, with the same small rules (`Agenda`, `CalendarSpan` in
  Swift and Kotlin, both tested).
- **iPhone**: `Widgets/CalendarWidget.swift`; same widget kind, so placed ones stay and show Day.
  **Android**: `CalendarWidgets.kt`, `CalendarWidgetSetup.kt`. `taskmaster://day?date=` opens the
  plan on that day on both.
- **Events further back**: other calendars were read from 14 days back, so a month lost its
  first weeks from the 15th on. `EVENTS_PAST_MS` is now 40 days (ADR 014 updated); the phones
  keep 38 days back and 45 ahead.
- **Fixed on the way**: the iPhone widget's process read `calendar.json` only once, so its
  events could be old or missing (`resume()` reads it again now).
- The phones have no page for a meeting or an event, and their Plan screen still shows only
  blocks and events: a meeting in the widget opens its day, where it is not listed.
- Checked: fmt, clippy, `cargo test --workspace` (the mobile crate again after its last fix),
  Biome, tsc, `pnpm test`, Android build and unit tests (20), iPhone kit tests (27) and app
  build. Tried on the iPhone simulator and the Android emulator (API 36) with test data: the
  three views in several sizes, a widget placed by the old build, change of view, midnight,
  six-week months, a tap on a day; on the iPhone a meeting being recorded (Rust test and Day
  view); on Android dark mode, and larger text on the small month only.
- Not tried: larger text on the other views and on the iPhone, Android below 12 (its icons
  are tinted another way), the lock screen, real devices, events and meetings from a real
  server.

**New tasks go to the project on screen; phone lists hide completed tasks** (2026-12-22, branch
`feat/capture-in-project`, off `main` at `85aa523`; tasks `01a2187d-a137`, `01a2187c-982e`).
No schema change, no new command.
- **Phones, composer**: `Core::capture_place(trail)` (`crates/mobile/src/capture.rs`) takes the
  screens open, front first, and says which project, epic and Today a new task starts with. A
  task or note without a project leaves it to the screen behind; the first list decides. An
  epic brings its home project. `capture_to` looks tags up among the team's when the picked
  project is the team's. Android's + button now also shows on lists opened from Browse; its New
  task shortcut still goes to the Inbox.
- **Phones, lists**: `Core::list_open` leaves out done and cancelled tasks (an open subtask of a
  done parent stays, a saved view of completed tasks is unchanged). The choice is one setting per
  phone (`list.showClosed`, off by default).
- **Desktop**: `lib/newTaskPlace.ts` replaces the two rules in `Layout.tsx` and `ViewPage.tsx`:
  project, epic, tag, Today, task, note, board, meeting and saved view pages. With no project on
  screen, the default project setting still applies. Scribes: Plan and Start meeting use the
  project the list is filtered to.
- A project typed in the line (`@Other`) wins over the one on screen, and the page's epic is
  dropped when it belongs to another project: already so on the phones, now on the desktop too
  (`epicBesideTyped`).
- **Fixed on the way**: iPhone's Undo button stayed grey after an edit in a list; Android's
  composer kept the old project's epic after changing project.
- Checked: fmt, clippy, `cargo test --workspace`, Biome, tsc, `pnpm test`, Android build and unit
  tests, iPhone kit tests (26) and app build. Tried on the iPhone simulator and the Android
  emulator: composer from a project, add, show/hide, relaunch, empty list; on the iPhone also
  from a task page. Not tried on screen: epic, note and team project pages on the phones (Rust
  tests only), and the desktop app itself (jsdom tests only).

**Milestones on the roadmap** (2026-12-23, branch `feat/milestones`, off `main` at `85aa523`;
ADR 056). **Schema 32** (migration `0032_milestones.sql`, `tasks.milestone`; 0031 on
the branch, renumbered after team roles): servers, desktops and phones must be updated together. A
dev database opened by a build of the branch must not be opened by `main`.
- **Core**: `Task.milestone`, `NewTask.milestone`, `TaskChange::Milestone`; `SharePlan` copies it;
  the agent brief and MCP (`create_task`, `update_task`, listings) say it.
- **Roadmap**: a "Milestones and events" line under the scale (milestones, and the connected
  calendar's all-day events), diamonds on epic rows and in place of a milestone's bar, all of
  which slide (drag, ←/→, Shift for a week) to change the due date; **Add milestone** in the
  header; "Make it a milestone" in a row's menu. `features/roadmap/landmarks.ts` and
  `LandmarkLane.tsx`. The rules are twice, in TypeScript and in `roadmap.rs`: the shared vectors
  have cases for them.
- **Task**: a yes/no in the panel and on the page; a diamond before the title in lists and on cards.
- **Exported image** (page and server): the line and the diamonds, never calendar events.
- **Phones**: the diamond in lists, the yes/no on the task page.
- Tried in a browser on sample data (`showcase.html`): dragging on the line, on an epic's row and
  on its timeline, opening, the form. That found a name shown on hover covering the next diamond
  (fixed) and the epic's name cut to "L…" by the new button (the buttons now wrap below).
- Checked: fmt, clippy, `cargo test --workspace`, bindings, Biome, tsc, `pnpm test`; iPhone kit
  tests (24), and the iPhone app run on a simulator (switch and diamond); the Android debug app
  builds. Not tried: the desktop app itself (only its page in a browser), the medieval look,
  the Android app on a device.

**UI ideas from Arcfolio Planner: playable prototypes** (2026-12-23, branch
`feat/arcfolio-ideas`, off `main` at `85aa523`; task `01a2961a-d322`). An exploration: nothing
changes in the app. No schema change, no new command, no Rust.
- **`ideas.html`** (development only, like `showcase.html`): the real UI on sample data with a
  switch per idea. `pnpm -C apps/desktop dev --port 1430`, then
  http://localhost:1430/ideas.html.
- The prototypes are in `src/ideas/`, behind `useIdea()`; only that page turns them on. Hooks in
  `ViewPage`, `BoardView`, `BoardCard`, `TaskRow`, `RoadmapPage`, `RoadmapChart`,
  `TaskDetail`, `PropertyPills`.
- Richer roadmap, Overview panel beside Today, epics as phases, milestones (a yes/no on a task,
  with an Add milestone button on the roadmap; in memory only). The tag strip was tried and
  dropped. Verdicts, costs and open questions: `docs/arcfolio-ideas.md`.
- **When merged for 0.43.0**: the real milestones (ADR 056, below) replaced the demo's in-memory
  ones and its line of events, whose files are gone. The demo keeps three switches: richer
  roadmap (today band, labels beside short bars, due flags), Overview, phases.
- Checked: Biome, tsc, `pnpm test`; tried in a browser in light and dark, at 1440 and 1024 px,
  with everything on and off. Not run: cargo checks (no Rust changed), the Tauri app, the
  medieval look, the phones.

**Release 0.42.0** (2026-12-22, on `main`, tag `v0.42.0`; notes `docs/releases/0.42.0.md`):
PRs #28 to #34 merged. **Schema 30** (migration `0030_project_statuses.sql`): update the sync
server together with the desktops. The epics ADR became 054, since the Android app has 053.
Checked on the merged tree: fmt, clippy, `cargo test --workspace`, bindings, Biome, tsc,
`pnpm test`; iPhone kit tests (24) and app build on the simulator. Not tried in a running
desktop app: the Epics page, the full-screen Escape and swipe gestures, board drag ordering.

**Android APK in the release** (2026-12-22, branch `feat/android-release-apk`, off `main` at
0.42.0): `release.yml` runs `android.yml` (now also `workflow_call`), then its `apk` job checks
the signed APK (`scripts/android/check-release-apk.sh`: the release key's certificate, version,
not a debug build), writes `android.json` (`apps/desktop/scripts/android-json.mjs`, tested) and
uploads both to the draft. `updater-json` publishes only when they are there. Tried by
hand on the APK CI built from the 0.42.0 commit, which is now in that release with its
`android.json`; the workflow itself first runs with the next tag.
desktop app: the Epics page, the full-screen Escape, board drag ordering (the swipe gestures
did not work: see above).
The release does not publish the Android APK or `android.json`: see "Later".

**Board view, settings & UX batch** (2026-12-21, branch `feat/board-view-settings-ux`, off `main`
at `d567269`). **Schema 30** (migration `0030_project_statuses.sql`, `statuses.project_id`):
the sync server must be updated together with the desktops.
- **Project-based board steps** (`01a29616`): `statuses.project_id` (NULL = global default).
  Core scopes name uniqueness, workflow guards (`todo`/`done`), `default_status`, and rank to
  each workflow; adds `Command::ResetProjectWorkflow` (moves tasks back to matching global
  statuses and soft-deletes custom columns atomically); `delete_project` soft-deletes custom
  statuses; `spaces.rs` follows the project's space; `jira.rs` and `sync.rs` stranded-task
  recovery use global statuses. `apps/desktop/src/bindings.ts` regenerated. Frontend adds
  `lib/statuses.ts`, `customizeProjectWorkflow` / `resetProjectWorkflow`, cross-project status
  remapping on `updateTask`, Settings → Workflow scope picker (`Global (default)` | each project
  with `Customize steps` / `Use global workflow`), `ProjectPage` `⋯ → Board steps…` link
  (`/settings?project=<id>#workflow`), and per-project status lists across `ViewPage`, `TaskRow`,
  `TaskDetail`, `PropertyPills`, `BulkBar`, and `FilterBar`. Tests in `store.rs` and
  `statuses.test.ts`.
- **Every writer keeps to a project's steps** (2026-12-22, merging #29): only the desktop's
  pickers knew about them, so a phone, an agent, Jira or a project change left tasks in
  another workflow's column. The rule is now in the core, `workflow.rs` (`workflow_of`,
  `status_in_workflow`): a status of another workflow stands for the project's column of the
  same name, else of the same category; a cancelled task with no such column stays as it is.
  Task create, update, move, set parent (and the subtasks that follow), the sync repair, agent
  moves, MCP status names and Jira's two directions go through it; `lib/statuses.ts` mirrors
  it for optimistic edits. Also fixed: going back to the global columns reset the completion
  date of done tasks; a team project's own columns were gone after a reload; sharing a project
  to the team dropped its columns (they go along under the same ids), and editing a team
  project's column went to the personal space. Phones: the board and the status picker
  (`TaskDetail.statuses`) use the project's steps, and other boards bring along the column of
  a task that would otherwise be hidden. Tests: `board_steps.rs`, and one each in `spaces.rs`,
  `jira_sync.rs`, mobile `plumbing.rs`, MCP `tools.rs`; `boardSteps.test.ts`.
- **Roadmap view in project view** (`01a29615`): `ViewPage` accepts a `roadmap` prop next to
  `List` and `Board` (remembered per scope in `localStorage`). `RoadmapPage` gains `projectId`
  and `embedded` mode (compact toolbar without duplicate title, locked to the project's epics).
- **Collapsible project top row** (`01a2961c`): `ProjectTopRow` wraps `BoardsSection`,
  `ProjectNotes`, and `MeetingsSection` with a persisted per-project toggle showing counts
  when collapsed (`task-master.project-top-collapsed.<id>`).
- **Unselect all in roadmap selection pickers** (`01a29306`): `MultiPick` shows an
  `Unselect all` footer button whenever items are selected (covers Roadmap Projects & Tags and
  every other `MultiPick`). Tests in `FilterBar.test.tsx`.
- **Filter button on by default & active white style** (`01a2961d-0da8`): `ViewPage` starts
  with `showFilters` true (also kept true on `Reset view`) and renders the `Filter` button with
  `bg-white text-ink shadow-sm dark:bg-selected` when open.
- **Create project, epic, and tag from dropdowns** (`01a2961d-af06`): added optional `create`
  footer + inline input to `Select` / `SelectRoot`, `SelectPill`, `BulkBar` `PickMenu` (and Tags
  menu), and `MultiPick` (type to filter or create). Wired across `TaskDetail`, `PropertyPills`,
  `CapturePickers` (Project), `EpicPage`, `ProjectPage`, `BulkBar`, `FilterBar`, `RoadmapPage`,
  `LineagePage`, `PlanBar`, `MeetingPage`, `MakeTasksDialog`, `ScribePage`, `MetricsPage`,
  `AgentsPage`, and `SettingsPage` (Default project). Added `createTag` / `createTagOnTasks` in
  `store/actions.ts`.
- **Already on `main`** (`01a22d16`): immediate typing in `MultiPick` filter popovers shipped
  in `c9db9c4` (v0.41.0).
- **macOS Escape in full-screen** (`01a29623`): `useShortcuts` now calls `e.preventDefault()` on
  unhandled `Escape` so WKWebView consumes it (closing the task panel / going back / blurring an
  input) instead of forwarding it to `NSWindow` to exit native full-screen.
- **macOS swipe navigation gestures** (`01a29622`): added
  `taskmaster_macos_panel::enable_swipe_navigation` (enables `allowsBackForwardNavigationGestures`
  on the main window's `WKWebView` via `with_webview`, requiring `wry` feature on
  `taskmaster-macos-panel`), called from Tauri `setup`; added `overscroll-x-contain` on
  `BoardView` and `RoadmapChart` horizontal scroll containers.
- **Flaky sync server tests** (`01a23dff`): reproduced live on macOS as
  `Io(Os { code: 22, kind: InvalidInput, message: "Invalid argument" })` in `ureq 3.4.3`
  (`mcp_without_a_token_points_claude_to_the_sign_in`, line 959) — known macOS XNU `EINVAL` on
  `SO_RCVTIMEO` after TCP `RST`. Upgraded `ureq` to `3.5.2` (`ureq-proto` `0.6.5` → `0.7.2`,
  without pulling in `aws-lc-sys`). Passed **20/20** consecutive parallel runs of
  `cargo test -p taskmaster-server --test server` (600/600 test executions).
- Checked: `cargo test -p taskmaster-desktop --lib export_bindings`,
  `cargo clippy -p taskmaster-core -p taskmaster-mcp -p taskmaster-client -p taskmaster-server -p taskmaster-macos-panel --all-targets -- -D warnings`,
  `cargo test -p taskmaster-core -p taskmaster-mcp -p taskmaster-client -p taskmaster-server` (plus
  20/20 parallel runs of `server`),
  `pnpm biome check`, `tsc --noEmit`, `pnpm test` (128 passed / 1 skipped, 1,113 passed; affected
  14 files / 108 tests re-run after macOS edits).
- Not checked: the full-screen Escape in a running Tauri macOS window. The swipe gestures did not
  work (replaced on `fix/macos-swipe-navigation`).

**Jira: flaky "sends a task to a Jira project" test fixed** (2026-12-21, branch
`fix/jira-send-status-race`): a real race in `JiraLink.tsx`. `SendToJira` loaded the Jira
status a second time with its own `useJiraStatus`. A click on "Send to Jira" before that load
finished opened the picker with no project chosen. That is why CI failed now and then with
`expected '' to contain 'DATA · Data platform'`, and why the app left Send disabled. `JiraLink`
now passes its loaded status down, so there is one fetch. Regression test "chooses the first
project even when a later status call is slow" fails on the old component. The test file passed
50 runs in a row, and 60 more in 4 parallel loops under load.

**Stress test and audit** (2026-12-21, branch `fix/stress-audit` from `main`; task "Deep stress
test and audit" `01a2960b`). Five parallel code audits (core mutations, sync and server,
parsing and dates, shell security, frontend store), a randomized stress test of the core, a
walk through every page of the showcase. Every fix ships with a test that failed before it.
- Stress test `crates/core/tests/stress.rs`: seeded random sequences of valid and invalid
  commands (single and batched); after each, the store is coherent and a refusal changed
  nothing; then undo and redo walk every state back and forth exactly. 300 seeds × 500 steps
  pass (`STRESS_SEEDS`/`STRESS_STEPS`, in `--release`).
- Crash: `^+é` in capture panicked the parser (byte `split_at`), and the panic poisoned the
  desktop store lock: every later command failed until restart. Parser is char-safe (a test
  parses every prefix of odd input); the shell now recovers a poisoned space lock (`lock()` in
  `lib.rs`), as the sync modules already did. `^02-29` finds the next leap year.
- Undo, redo and revert replayed inverses without any check: after related rows changed (an
  agent, another process, sync) they could leave parent or project cycles, subtasks of deleted
  parents, tasks in deleted projects or statuses, `completed_at` out of step. `history::replay`
  now runs the sync repair pass after the inverse, and refuses a dependency circle (the entry
  is dropped so the stack does not jam). 3.5 ms per undo on 10k tasks (perf test added).
- Core: two `StatusId` changes in one update left `completed_at`; blocks and sessions on team
  tasks could not be moved or ended, and one running session on a team task made the start-up
  interrupt fail for all; `split_segment` overflow; the HLC counter past 99 999 grew a digit
  and broke ordering (now rolls into the next ms), unpadded remote clocks (`5-0-x`) beat every
  real one (now refused); note folders in a cycle or a deleted folder after sync (repaired);
  estimates capped at 1,000,000 min (bigger broke the roadmap image).
- Security: an agent session may attach files by path only from its own folder (a plan-mode
  agent could attach `~/.ssh` keys, and the copy synced out); deleting an agent task no longer
  takes the user's own subtasks with editing off; importing attachments hashes before storing
  (a wrong-named copy of an existing file deleted it); an export missing a table is refused
  (it emptied it); `open_attachment` refuses programs and scripts; a `config.json` that does
  not parse keeps every section that does and is copied aside (it reset the data folder and
  sync account, then was overwritten), and is written 0600 from creation.
- Follow-ups (2026-12-22): secrets (S3 secret key, Google client secret and refresh token,
  sync token) moved from `config.json` to the OS keychain, with the file as fallback where
  there is none (ADR 007 amendment); the server's remote MCP refuses team members' tokens;
  OIDC sign-in on a team server makes the person a member (a removed one stays out); a
  refused part of an action over both spaces puts back the parts done and keeps the rest
  undoable; a device notices a restored server even after it caught up past its cursor
  (`at_cursor` in pull pages), and ops the server cannot place yet wait without failing the
  round (ADR 015 amendment). After a restore, a teammate's lost ops are taken in from any
  member's device (they were dropped: a member's edits waited for that teammate for good);
  deletes stick, tested (ADR 033); the Windows console fallback starts the agent itself, not
  through `cmd /c start` (a folder named `R&D` ran `D`).
- Frontend: capture Enter twice made two tasks and wiped text typed meanwhile or refused; the
  detail title and estimate remounted on every `updated_at` and lost what was typed; a failed
  background re-read replaced the whole app with the load error; a re-read started before an
  edit could overwrite it; overlapping edits to one task (two failures, an earlier answer, a
  delete during an update) now use the per-entity `unconfirmed` guard boards had; board drag
  under a priority/due sort rewrote the whole cell's ranks; Plan my day digits fired inside
  menus; calendar blocks crossing a DST change drew an hour off, and `atMinute` was an hour late
  where DST skips midnight; list rows lost their titles with the panel open at 1024 px.
- Sync server: any team member could fetch the stored calendar password or Google token
  (`POST /calendar/runner`) and read the server's own calendar and roadmap: those routes now
  serve tokens of no user only. A member could rewrite another's comment or post as them:
  refused (400, never 403, which makes the desktop close the team space). After a server
  restore a member was refused for good (resent member and teammates' ops): those are now
  dropped, not fatal. A removed member's share links kept working, a deleted board stayed
  readable by link: both stop. Clocks more than a day ahead of the server's time (or of
  its newest stored clock, so an old future clock does not lock devices out) are refused;
  a replica pulling an old malformed clock skips that op instead of stalling at it.
- Checked clean: FTS search escaping, rank agreement Rust/TS (16k cases), markdown (no raw
  HTML, `javascript:` and `file:` links neutralised, checked in the showcase), `open_url`
  schemes, the `tm:` protocol, CSP, shell quoting of agent launches, every route with a
  missing id.

**Android app: iPhone parity, widgets on both phones** (2026-12-21, branch `feat/android-app`,
draft PR #31; task "Make widgets for phone apps" `01a29325`).
- Ledger: docs/phone-features.md lists what a person can do on a phone and where each app
  stands; CLAUDE.md asks every phone change to update it. All rows ✅ on both except: About
  (iPhone ❌), in-app updates (iPhone —, the App Store does it), Spotlight (Android —),
  shortcuts (Android 🟡: launcher shortcuts New task and Today; completing is the widgets'
  check).
- Phase 2 (commit 2fd6fe4): dock and its editor, Notes (folders, checklists, live links,
  embeds, autosave, `[[`), Plan timeline (week strip, drag, ±15 min), board (WIP warning,
  drag to reorder), capture (project/epic/photo/"More fields"), search sort and filter,
  pull to refresh, Undo/Redo, links, haptics.
- This round (Android 9cb3d4a, iPhone a164295): Android background sync (`SyncJob`,
  JobScheduler), widgets Today / Tasks / Calendar (RemoteViews, fixed rows, complete by
  broadcast, list picker `ListWidgetSetup`), launcher shortcuts, share sheet for text,
  links and up to 5 images; iPhone Tasks widget (`TaskListConfiguration` over `ListEntity`)
  and Calendar widget (timeline entry at each start and end); `taskmaster://list/<key>` on
  both. No new dependency (ADR 053 updated). The Calendar widget's content (today's plan
  from now on: all-day, then blocks and events) was my choice: the task had no description.
- Fixed (CI): a teammate's edit announced by the team stream never reached a phone unless a
  whole round happened to follow. `crates/mobile` had no `team_only_round` (the default did
  nothing) and no `team_cursor`. Both now do what the desktop's do. The team test waits for
  sync to go quiet before Bob's edit, so it fails every time without the fix (it failed now and
  then on CI, "the team edit never arrived"). The Android workflow retries Gradle once: with
  no cache from main, a network blip failed plugin resolution.
- Checked: on the API 36 emulator every widget placed and drawn, a task completed from the
  Today widget, the list picker, the Calendar widget following a new block, the sync job
  forced with `cmd jobscheduler`, shortcuts in `dumpsys shortcut`, a link and a photo shared
  from Photos; on the iPhone 18 Pro simulator all three widgets placed, the Tasks widget set
  to a project, its title opening the list, the Calendar widget following a new block.
  Android unit tests 17, kit tests 24.

**Android app, phase 1: sideloaded APK** (2026-12-21, branch `feat/android-app`;
ADR 053, docs/android.md; task "Make android application" `01a29307`, plan note `01a295fc`).
Kotlin + Jetpack Compose in `apps/android` over `crates/mobile` (UniFFI Kotlin bindings, JNA),
arm64 only, minSdk 29, targetSdk 36, compileSdk 37.2.
- Tooling in devenv: `android-nixpkgs` input (nixpkgs' androidenv had stale hashes),
  `allowUnfree` for the SDK license, SDK + NDK 29 + emulator + API 36 arm64 image, JDK 21,
  Gradle 9.9.1, Rust target `aarch64-linux-android`. `scripts/android/build-rust.sh` builds the
  `.so` with NDK clang and generates the bindings; Gradle's `buildRust` runs it before `preBuild`.
- Rust: `AppError` is `#[uniffi(flat_error)]` (field `message` clashed with
  `Throwable.message` in Kotlin; Swift keeps `.Invalid(message:)`); `crates/client`
  `http_config()` uses the bundled webpki roots on Android.
- Screens: Today (now/next block), Inbox, Plan (day switcher, blocks, outcomes), Browse
  (projects, epics, views, tags, team) → list or board (status pager, long-press Move to),
  Notes (folders, markdown view, edit), task detail (all fields, subtasks, waiting-on, blocks,
  files, history, delete), capture sheet with live preview, search, Settings (sync: address,
  token or OIDC via Custom Tab, merge/replace join; updates; about). Undo snackbars, swipe to
  complete, share-to-capture, reminders through AlarmManager (re-armed at boot), in-app
  updater (`android.json` on the latest GitHub release, SHA-256 checked, PackageInstaller).
- Release key made outside the repo: `~/.config/task-master/android-release.jks` +
  `android-signing.properties` (mode 600). **Back them up.** Signed `assembleRelease` checked
  with apksigner.
- CI: `.github/workflows/android.yml` on pull requests and pushes to `main` touching the app
  or the Rust (debug build + unit tests; signed release when the four `ANDROID_*` secrets
  exist; set on 2026-12-21, and CI run 50900252626 signed with the release certificate). Release build shrunk by R8 with JNA/UniFFI keep rules: 58 MB → 11.5 MB, sync and
  capture checked on the emulator.
- Checked on the API 36 emulator against a local server (`TM_AUTH=none`, `adb reverse`):
  merge join, two-way sync (capture reached the server), status edit + undo, board + move,
  plan a block, notes create/edit/markdown, search, swipe complete + undo, release build
  launch, update check (no manifest yet → "the latest release has no Android build yet").
- Checks: `cargo fmt --check`, `cargo clippy --workspace --all-targets -D warnings`,
  `cargo test --workspace` (691 passed), `pnpm biome check`, `pnpm test` (1157 passed),
  Android `testDebugUnitTest` (MarkdownTest, 3), iOS `scripts/ios/test-kit.sh` on the
  simulator (22 passed, after `flat_error`), HTTPS from the release build (github.com → 404,
  so the webpki roots work).
- Later (Android): quick settings tile; textured themes; the iPhone's About row; x86-64 emulator slice; OIDC sign-in and reminders firing not yet tried on a device;
  register the key for Google's developer verification (a manual step); phase 2 Play Store (AAB,
  closed test with 12 testers for 14 days).

**Epics across projects or in one, ADR 054** (2026-12-21, branch `feat/epic-management`, off
`main`; task `01a2961d`). UI only, no schema change. New `/epics` page (Cmd+K → Epics, the
sidebar's "All epics"): active epics across projects first, then by home project, with
progress, where their tasks are, target date, home project and state editable in the row;
done and dropped fold away; New epic picks a name and a home. The project page lists its
epics and the cross-project epics with tasks in it (`ProjectEpics`). Sidebar Epics: "All
epics" link, an "Across projects" label, done/dropped folded into "Done & dropped (n)". The
Home project pickers say "Across projects" (was "No home project") and explain what a home
does; one shared `HomeProjectSelect`. Helpers `epicStats`, `isLate`, `placesLabel`,
`epicRows` in `lib/epics.ts`, with tests; component tests in `epicsPage.test.tsx`.
**Not tried** in the Tauri app (only Vitest/jsdom).

**iPhone app WIP merged to `main`** (2026-12-21, merged `p2-ios-ui` + the 3 patch worktrees
`ios-capture-close`, `ios-notification-open`, `ios-task-epic`):
Merged the iOS app (`apps/ios/`, `crates/mobile/`, `crates/core/src/views.rs`,
`crates/client/src/engine.rs`, `crates/client/src/oidc.rs`, ADR 040) into `main` so future iOS
work builds directly on `main` once an Apple Developer account is available.
- Reconciled `crates/core/src/views.rs` with `SortBy::{CreatedAsc, DueDesc, Title}` and
  `Swimlane::Assignee`, and `crates/mobile` with `NewAttachment.board_id` and
  `NewNoteFolder.parent_id`.
- Moved `main`'s fast team board sync (`Kick`, `gather`, `BOARD_SETTLE`, `TEAM_ERROR`,
  reconnect flush, silent team-only rounds) into `crates/client/src/engine.rs` and kept
  `apps/desktop/src-tauri/src/server_sync.rs` on `Engine` alongside ADR 046 share links and
  ADR 047 member pictures.
- Routed `crates/client/src/oidc.rs` through `crate::http_config()` (ADR 050).
- Applied `ios-capture-close.patch`, `ios-notification-open.patch`, and `ios-task-epic.patch`.
- Changed `.github/workflows/ios.yml` to `workflow_dispatch` only (no automatic iOS CI or
  release CI for now).

**Release 0.41.0** (2026-12-20, on `main`, tag `v0.41.0`; notes `docs/releases/0.41.0.md`):
PR #25 (quick capture centred on the screen in use), PR #26 (Google Antigravity agent support,
ADR 052), PR #27 (bump `vite` 8.3.5 → 8.3.7 with lockfile updated), and board filter immediate
typing (`MultiPick` auto-focused search input, task `01a22d16`).
**Schema 29** (migration `0029_agent_provider.sql`): update the sync server together with the
desktops. Merged leftover worktrees (`chore/drop-intel-mac`, `fix/capture-compact`,
`feat/cmdk-jump-to-apps`, `feat/member-pictures`, `fix/capture-center`) were removed. Held back
untouched: the three iOS patch worktrees (`ios-capture-close`, `ios-notification-open`,
`ios-task-epic`), which contain patches for the separate `p2-ios-ui` branch rather than `main`.

**Filter buttons: immediate typing to filter** (2026-12-20, task `01a22d16`, on `main`).
Opening any `MultiPick` filter popover (Status, Priority, Project, Epic, Tags) now auto-focuses
a search input at the top of the popover so typing immediately filters the list
case-insensitively; pressing Enter toggles the first matching option, and closing clears the
query. Component tests in `FilterBar.test.tsx`.

**Antigravity agent sessions, ADR 052** (2026-12-16):
Added Google Antigravity (`agy` CLI and Antigravity desktop app) alongside Claude Code as a
global agent provider in Settings → Agents.
**Schema 29** (migration `0029_agent_provider.sql`, `agent_sessions.provider`, default `'claude'`):
the sync server must be updated with the desktops.
- Core: `AgentProvider` (`claude` | `antigravity`), `AgentSession.provider`, `NewAgentSession.provider`,
  synced via `ops`; model validation allows spaces (rejects leading `-` and control chars) for
  Antigravity display names.
- MCP (`crates/mcp`): unattached stdio servers accept explicit `session_id` on active Antigravity
  sessions (`running`, `terminal`, `desktop`) in addition to Claude `desktop` sessions, and record
  `ANTIGRAVITY_CONVERSATION_ID` when present.
- Desktop shell (`apps/desktop/src-tauri`): `AgentSettings` gains `provider`, `antigravity_path`
  (default `"agy"`), and `antigravity_model`; headless runs invoke `agy -p --output-format stream-json`
  with per-mode `--mode` / `--dangerously-skip-permissions` / `--settings` (`agents/scope.rs`),
  record Antigravity's `conversation_id` from `init`/`result` stream events for follow-ups and
  Open in terminal (`agy --resume`, `-i` when taking over a live turn); `agents/stream.rs` parses
  both Claude and Antigravity NDJSON streams; `agents/plan.rs` reads `agy usage --json` for
  Antigravity quota on the Agents page; `antigravity://open?prompt=…` opens sessions in the
  Antigravity desktop app (Linux, macOS, Windows native); parent Antigravity env vars are stripped
  on spawn.
- UI & docs: Settings → Agents provider switch + per-provider path/model + `Check`; Settings → MCP
  adds Antigravity and Antigravity in WSL (`agy mcp add` + `~/.gemini/config/mcp_config.json` +
  `mcp(task-master/*)` permission hint); Send to agent dialog, Sessions panel, Agents page quota
  section, and MeetingSummary adapt to the active provider. `bindings.ts`, `docs/agents.md`,
  `docs/mcp.md`, `CLAUDE.md`, and `docs/adr/052-antigravity-agent.md` updated.
- Checked: `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`,
  `cargo test --workspace`, `pnpm biome check`, `tsc --noEmit`, `pnpm test` (126 files, 1,104 passed).
- **Not tried** live against a running Tauri desktop window, real `agy -p` / `agy usage --json`
  invocation, or `antigravity://` protocol launch.

**Release 0.40.0** (2026-12-12, on `main`, tag `v0.40.0`; notes `docs/releases/0.40.0.md`):
PR #21 (no Intel Mac build, ADR 051), PR #22 (Cmd+K jumps to every part of the app), PR #23
(Jira descriptions normalized to valid ADF) and PR #24 (member pictures, ADR 047).
**Schema 28** (migration `0028_member_picture.sql`): the sync server must be updated with
the desktops. First release without `darwin-x86_64`: Intel Macs stay on 0.39.1, and the
notes say so. Left out, not in any PR: `p2-ios-ui` (iPhone app), and uncommitted WIP in the
worktrees `capture-windows-frame` (Windows system frame for quick capture) and
`today-from-calendar` (two helpers in `lib/calendar.ts`, unused).

**Fix: quick capture sat high on the screen** (2026-12-15, branch `fix/capture-center`, off `main`).
`show_capture` used tauri's `window.center()`, which on macOS is `NSWindow.center`: slightly above
the middle by definition, and on the screen the window was last on. It now places the window with
`center_capture` (`src-tauri/src/lib.rs`): exact centre of the work area of the screen under the
pointer, falling back to `center()`. Maths in `centered_in`, with a test. Not checked by eye on
a real macOS/Windows/Linux desktop (only `cargo test`/`clippy` of the desktop crate).

**No Intel Mac build, ADR 051** (2026-12-11, branch `chore/drop-intel-mac`, off `main` at
0.39.1; PR #21, released in 0.40.0). The release builds macOS for Apple silicon only: the `x86_64-apple-darwin` matrix
entry, CI's Intel `cargo check` and target, devenv's Intel target and the `darwin-x86_64`
updater keys are gone (`updater-json.mjs` no longer requires it; a stray `_x64` bundle is
ignored, test added). README and docs/release.md updated. **The next release's notes must
say 0.39.1 is the last version for Intel Macs**: their update check will report an error,
since `latest.json` has no entry for them.

**Member pictures, ADR 047 accepted and built** (2026-12-11, branch `feat/member-pictures`,
worktree `.claude/worktrees/member-pictures`, off `main` at 0.39.1; task `01a24122`; PR #24,
released in 0.40.0).
**Schema 28** (migration `0028_member_picture.sql`, `members.picture`, a file hash): the sync
server must be updated with the desktops. ADR 048's `members.role` moves to migration 29.
Started by an agent session on the task, so ADR 047 was taken as approved; its open questions
were answered in the ADR (only the member sets their picture; 64 KB). Core: `Member.picture`,
`MemberChange::Picture` (a hash or none); a live member's picture counts as in use (never
purged) and as wanted by sync (`missing_files`); `Store::member_picture_path` serves only a
hash a live member names; `image_mime` reads WebP/PNG/JPEG magic bytes. Server:
`PUT /team/members/me/picture` takes the image (at most 64 KB), stores it with the team's
files and writes the member; `DELETE` removes it (`crates/server/src/pictures.rs`). Client
`set_member_picture` / `remove_member_picture`. Desktop: IPC `set_member_picture` (sends,
keeps the file here, then runs a team round), `tm://localhost/member-picture/<hash>`;
`MemberAvatar` draws the picture over the initials and falls back to them (retry after 5 s,
15 s, 1 min, 5 min while the file has not arrived); Settings → Sync, under the team line:
add, change, remove (`MemberPicture.tsx`, the image's middle square at 128 px, WebP or JPEG
where WebKit cannot encode WebP, `lib/picture.ts`). Not done: whiteboard canvas cards keep
initials (`boards/engine/card.ts`). Settings → Files names a picture's file "Picture of <name>" and does not count it as unused. Checked: fmt, clippy on the workspace, cargo test (42
suites, 645 passed; 5 core and 2 server tests for pictures), biome, tsc, Vitest (1,098).
**Not tried** in the Tauri app, against a real server, or with WebKit's canvas encoding
(the picture pipeline is only covered up to the canvas in jsdom).

**Cmd+K jumps to every part of the app** (2026-12-11, branch `feat/cmdk-jump-to-apps`,
PR #22, released in 0.40.0).
The palette's Views now also list Lineage, Scribe, Agents, Team overview (with a team),
Notes and Boards. Notes and Boards have no page of their own, so they open the note / board
edited last (omitted when there is none). Note and board items match "notes" / "boards";
"New note" no longer does, so "notes" + Enter jumps instead of writing a note. Checked:
biome, tsc, Vitest (1,092). No Rust changed.

**Jira refusing descriptions, fixed in the converter** (2026-12-10, branch `fix/jira-adf-normalize`, off `main` at 0.39.1; PR #23, released in 0.40.0).
Jira refused a whole description when the markdown nested what ADF does not allow, mostly
dashed lines: a rule in a list item or quote (`- item\n\n  ---`, `1. ---`, `> ---`), a
heading there (`- # x`, an underlined `Title\n---` in an item), a quote in a quote, a list
item opening on a nested list (`- - x`, `- ` then `  - sub`), a task list in a quote, and
`**`code`**` (ADF's `code` mark takes only `link`). `adf::from_markdown` now ends with a
`normalize` pass that rewrites the tree into what ADF allows where each block sits, keeping
the text: a nested rule becomes the text `———` (`---` would read back as a rule), a nested
heading bold text, a nested quote its content, a quoted task list bullets with `[ ]`/`[x]`.
It also adds a paragraph before a list item's nested list, gives each mark once (`code` keeps
only `link`), drops empty text and control characters, and makes every `localId` unique.
Parser fixes: `Title\n---` / `Title\n===` are headings, as the editor preview shows them;
`- - -` inside a list is a rule; `- [ ] ---` keeps its text. Summaries are sent on one line,
at most 255 characters. Tests: 42 awkward inputs checked against a validator written from the
ADF schema and for a stable round trip. The same outputs were also checked against Atlassian's
published JSON schema (`@atlaskit/adf-schema` full.json, outside the repo): all valid; the old
outputs fail it. **Not tried** against a real Jira site. A description Jira refused before is
not sent again until the task's description is edited (a field refused by name is taken as sent).
Checked: fmt, clippy on the workspace, cargo test (41 suites, 642 passed); no frontend change.

**Release 0.39.1** (2026-12-10, on `main`, tag `v0.39.1`; notes `docs/releases/0.39.1.md`):
the system trust store for HTTPS (ADR 050), merged from `feat/jira-sync`. Schema 27,
unchanged; no server change since 0.39.0.

**System trust store for HTTPS, ADR 050** (2026-12-10, branch `feat/jira-sync`, released
in 0.39.1). On a company Windows machine Jira refused to connect
(`invalid peer certificate: UnknownIssuer`): a TLS-inspecting proxy re-signs traffic with
a company root that sits in the Windows store, which `ureq`'s built-in Mozilla roots never
read. `taskmaster_client::http_config()`
(ureq feature `platform-verifier`, `RootCerts::PlatformVerifier`) is now where every agent
on the device starts: sync client, Jira, CalDAV, Google, backups, server sign-in discovery,
plan usage, model downloads. The sync server keeps the built-in roots. Checked: clippy,
cargo test, biome, Vitest (1,091); on macOS a public site connects and self-signed and
untrusted-root certificates are still refused. **Not tried** on Windows behind the proxy.

**Release 0.39.0** (2026-12-09, on `main`, tag `v0.39.0`; notes `docs/releases/0.39.0.md`):
PR #19 (Jira Cloud sync, ADR 049) and PR #20 (roadmap bars showing through the selected
epic's name). **Schema 27** (migration `0027_jira.sql`): the sync server must be updated
with the desktops. ADR 048 (team management, proposed, not built) now takes migration 28.

**Jira Cloud sync, ADR 049 proposed and built** (2026-12-09, branch `feat/jira-sync`, off
`main` at 0.38.1; merged as PR #19, released in 0.39.0). Decided with the user: Jira Cloud
with an API token; per Jira project, issues assigned to me or all; tasks go to Jira only
through "Send to Jira" on a task; field-by-field merge where Jira wins a tie; a sync interval.
The link is the task's own `jira_key` (migration 27, synced and undoable), so where a task
sits here never moves its issue and no device imports an issue twice; each ticked Jira
project names where its new issues land. Mirror tables (`jira_projects`, `jira_statuses`,
`jira_links` with each side's base, `jira_state`) stay outside `ops`. Engine
`crates/core/src/jira.rs`, REST v3 client and ADF ↔ markdown in `crates/client/src/jira/`,
thread and 10 commands in `src-tauri/src/jira_sync.rs`, token in the keychain. UI: Settings →
Jira (connect, interval, projects with scope and destination, status mapping, warnings), and
on the task header a key chip (open in Jira, copy, unlink) or "Send to Jira".
After review: the new base is the task as Jira's changes left it, under the same lock (an
edit made mid-sync is sent next time); Send to Jira links before moving the status
(best-effort, else the next sync sends it); a refused field no longer holds back the others
(refused by name: reported once, taken as sent; refused for the issue, e.g. no permission:
tried again); per-issue failures are warnings, `id in (…)` falls back to
reading each issue, an issue gone from Jira unlinks its task; a scope change re-imports; a
description holding what markdown cannot carry back is never sent; only edits to linked
tasks call for a sync, and the interval keeps a fixed deadline (the loop itself is checked by
reading only: no test harness); the Send to Jira project picker filters and lists at most 100. Settings → Jira ends with a
"What syncs" table (field ↔ field, direction, notes). Tried by the user against a real Jira
Cloud site in a dev profile: conclusive (a token from id.atlassian.com, not an organization
API key from admin.atlassian.com, which Jira answers with 401). Debug builds read
`TASK_MASTER_CONFIG` as well as `TASK_MASTER_DB`, so a test profile never touches the
installed app's settings.
Checked: clippy on the workspace, cargo test (41 suites; 23 engine tests against
a fake Jira, 9 ADF/client tests), biome, tsc, Vitest (1,090, 9 Jira). **Not tried** against
a real Jira site (the REST paths and shapes follow Atlassian's v3 docs as known; neither the
docs nor the OpenAPI spec could be read to double-check), nor in the Tauri app. Migration 27 collides with ADR 048's plan for
`members.role`: the one merged second takes 28. Schema 27: update the sync server with the
desktops.

**Release 0.38.1** (2026-12-07, on `main`, tag `v0.38.1`; notes `docs/releases/0.38.1.md`):
PR #18 (quick capture no longer revives stopped timers), which was open on GitHub and
missed v0.38.0. Schema 26, unchanged; no server change since 0.38.0.

**Release 0.38.0** (2026-12-07, on `main`, tag `v0.38.0`; notes `docs/releases/0.38.0.md`):
`fix/capture-compact`, the release workflow's single draft, `feat/guest-frames` and
`docs/adr-048-team-management`. **Schema 26, unchanged**; 0.37 and 0.38 work together. Held
back again: `p2-ios-ui` and the three iOS patches in `.claude/worktrees/ios-*` (user's
choice). Task `01a24123` (lanes by assignee) was already in 0.37.0 and is marked done.

**Shared boards: Frames panel** (2026-12-07, branch `feat/guest-frames`; task `01a23b06`; no
core, server or schema change). The guest page (ADR 046) shows the board page's
`FramesPanel` at its top right once the board is read, with view and edit links; ← and →
step through frames with a view link too; the wheel over the panel scrolls its list.
`FramesPanel` gained `closeOnPick`, set on a coarse pointer so the list folds after a pick
on a phone. Checked: biome, tsc, Vitest (`guest/guestBoard.test.tsx`: the list, a pick, the
arrow keys with a view link, no panel without frames; it fails without the key change), the
guest build; in Chromium at 1280 and 375 px against a stand-in server (Python, serving
`dist-guest` and a fake `/share/board`). **Not tried** against a real sync server or on a
real phone.

**Team management, ADR 048 proposed** (2026-12-07, branch `docs/adr-048-team-management`,
task `01a24131`). The earlier draft was lost with its worktree (no file, branch or transcript
left), so it was written again from the user's choices: admin, member and viewer roles, and
single-use invite links made in the desktop (`/join/#tmi_…`, redeemed in Settings → Sync).
Roles live on the server's users and, for display, on `members.role` (migration 27);
the server enforces them on team pushes, the live relay, the remote MCP and share links.
Existing users become admins on upgrade. Three open questions at the end of the ADR.
**Waiting for the user's review; nothing built.**

**Fix: roadmap bars showed through the selected epic's name** (2026-12-09, branch
`fix/roadmap-sticky-selected`, PR #20, released in 0.39.0). The sticky name cell of the selected row swapped its opaque
`bg-raised` for `bg-selected`, which is translucent in every theme, so bars and the grid
scrolling under it showed through (reported on Windows). The tint is now a background image
over the opaque fill. Checked: biome, tsc, roadmap Vitest, the generated CSS rule. **Not
looked at** in the running app.

**Fix: quick-capture timer revived stopped timers** (2026-12-07, PR #18, branch `fix/capture-timer-revives-stopped`).
The capture window lives hidden all session and nothing in it subscribes to the timers, so
its cached list never refreshed; Alt+Enter wrote that stale list back plus the new timer,
restarting every timer stopped since with its old start. `lib/timer.ts`: the cache is
dropped on any other window's storage change (module-level listener), and `putTimer` /
`dropTimer` start from what is stored. Test `lib/timerWindows.test.ts` (jsdom). Checked:
biome, tsc, 1,078 JS tests. **Not tried in the Tauri app.**

**Quick capture window down to 220 px** (2026-12-06, branch `fix/capture-compact`, off `main`
at 0.37.0). At 270 px about 50 px stayed blank under the marker hint. In the `window` variant
of `CaptureBox` the hint, or the live preview (one line, scrolling sideways), now sits beside
the project and epic pills. The error or the "Create …?" question takes the footer's line in
place of the key hints, at most two lines, full text in `title`. The `dialog` variant is
unchanged. Measured in Chromium at 660 px wide with Inter, which is bundled: 214 px for idle,
a long preview, the question with long names, and an error. The pickers' lists open beside
their pills and get about five rows. **Not tried in the Tauri app.**

**Release 0.37.0** (2026-12-05): PRs #7–#16 plus `feat/roadmap-row-height`,
`feat/board-realtime` and `feat/assignee-lanes` (committed from its worktree), merged on
`main`; notes in `docs/releases/0.37.0.md`. **Schema 26, unchanged**, but 0.36 cannot read a
view saved with lanes by assignee (`Swimlane` is a strict enum), so desktops and server are
updated together. Held back: `p2-ios-ui` (iPhone app) and `feat/team-management` (only a
proposed ADR 048, uncommitted in its worktree). The board-realtime protocol (element contents
on the live relay) and ADR 047 (member pictures) still await the user's review.
Published 2026-12-05 after a repair: the build jobs made two drafts for the tag (tauri-action's
tag lookup skips drafts), Windows and Intel macOS landed in the second, and `updater-json`
failed. Their 7 files were copied into the first draft, the second deleted, and
`updater-json` re-run; `latest.json` lists all 11 platform keys. `release.yml` now has a
`draft` job that makes or reuses the one draft and passes `releaseId` to every build.

**Roadmap: taller rows** (2026-12-04, branch `feat/roadmap-row-height`, off `main` after the
merge of #7–#16; ADR 031 "Row height"; no core or schema change; task `01a238ac`). Two
buttons beside "Fit view" make rows shorter or taller (28/36/48/64/88 px). Taller rows wrap
long names onto up to 3 lines and bar labels onto up to 4; bars under 96 px stay on one
line, so they don't split words. The row at the top of the view stays in place on a change.
Kept in localStorage (`task-master.roadmap-row-height`), shared by the roadmap and every epic's
timeline, one per saved view. Checked: biome, tsc, 1,052 JS tests; seen in the showcase in
Chromium (36→48→64 px, narrow bars truncated). Not seen: a wide bar wrapping (the demo has
only one-day bars; covered by a test). **Not tried in the Tauri app.**

**Assignee swimlanes and avatars** (2026-12-04, branch `feat/assignee-lanes`, worktree
`.claude/worktrees/assignee-lanes`, off `main` after the merge of #7–#16; ADR 033 note,
ADR 047 proposed). Core: `Swimlane::Assignee` (a view-spec value, no migration), bindings
regenerated. Boards offer "Lanes by assignee" with a team: you first, people by name,
former members, Unassigned last; dropping a team card in a lane assigns it, a personal card
only moves (the core refuses an assignee on it). `MemberAvatar` (initials on the member's
color, else a hue from the id) on board cards, list rows, the Assignee pill and the Team
page. Checked: clippy, 605 Rust tests, biome, tsc, 1,051 JS tests. **Not seen in a UI**:
the showcase has no team. Photos: ADR 047 proposes uploaded pictures stored as team blobs,
set through the server; waiting for review.

**Boards: arrows dragged out of an image's dots** (2026-12-03, branch `feat/board-image-anchors`,
off `main` at 0.36.1; no schema, core or IPC change). A picture selected alone shows its four
side anchor dots with the select tool; dragging one draws a connector from that side, without
taking the connector tool (`BoardController.dots`, drawn in `overlay.ts`). Not on pictures under
48 screen px either way, nor while a gesture changes them; locked pictures offer them too. The
guest page gets them with the engine. Checked: biome, tsc, Vitest, clippy, cargo test; in the
showcase in Chromium a drag from a placeholder picture's dot to a shape. **Not tried**: the
Tauri app, a real picture, touch on the guest page. Asked, the user chose this over pinning an
arrow's end to a spot inside a picture (an end dropped there still attaches to the whole
picture and stops at its edge).

**The epic page's Home project picker keeps to the epic's space** (2026-12-03, branch
`fix/epic-home-picker-space`, off `main` at 0.36.1; UI only). It offered team projects to a
personal epic and personal ones to a team epic; the core refuses those ("project not found",
now covered in `tests/spaces.rs`). It offers open projects of the epic's own space, and the
home it has. The other places that give an epic a home create it from a project (sidebar,
project page, quick entry), so it follows that project. Checked: fmt, clippy, `cargo test` (602 passed, 11 ignored), biome, tsc, Vitest
(1012 passed, 2 skipped; a first run timed out in 32 tests with other builds loading the
machine). Not tried in the
app with a team. Branch `feat/epic-drag-home` lists this under "Later": drop that item when
both are merged (its `canBeHome` applies the same rule to drops).

**Right-click menus across the sidebar** (2026-12-03, branch `feat/sidebar-context-menu`, off
`main` at 0.36.1; frontend only). New menus: epics (open, new task, rename in place, color and
shape, timeline, done / drop / reactivate, delete), epic folders, saved views (open, rename,
duplicate, delete), page links and section headers (new item, fold, move up / down, hide,
Customize sidebar), the collapsed rail's projects and pages, running timers, and empty space.
Tags gain New task and Rename (`renameTag`), notes Rename, projects New task; project, tag,
note and board rows now open their menu anywhere on the row. Name fields keep the webview's
own menu. `features/sidebar/SidebarMenu.tsx` holds the shared pieces; rows with a ⋯ button
keep that menu, the rest use a Radix context menu at the pointer (right-click or the menu key
only, no ⋯ button). Checked: biome, tsc, Vitest (1021 passed, 2 skipped, with the timeout raised to 60 s: at a load
average around 60 the default 5 s failed unrelated tests), clippy, cargo test. In the showcase in the app's Chromium pane: the epic,
tag, project, page, epic-folder and empty-space menus, focus after Rename and New task, and
dragging a page link. **Not tried in the Tauri app** (WKWebView).
Startup JavaScript: +2.3 KB gzipped against 0.36.1, mostly Radix's context menu, now loaded at
launch (not part of the boards budget).

**Roadmap: the timeline zooms itself** (2026-12-03, branch `feat/roadmap-zoom`, off
`origin/main` at 0.36.1; ADR 031 "Zoom"; no core or schema change). Ctrl+scroll over the
roadmap used to zoom the whole interface, and the timescale was a header dropdown that jumped
back to today. Now Ctrl/⌘+scroll or a pinch zooms the timeline around the date under the
pointer (1 to 80 px a day), the timescale following; −/+, Days/Weeks/Months/Quarters and
"Fit view" sit at the chart's bottom right (+, −, 0 on the keyboard). The exact width is per
machine (`task-master.roadmap-day-width`); saved views and exported images keep the
timescale. Checked: biome, tsc, Vitest, clippy, cargo test; the showcase in the built-in
Chromium (anchor kept at 100% and 125% interface zoom, Fit, Today, with synthetic wheel and
pinch events). **Not tried**: the Tauri app, a real trackpad or mouse wheel, WKWebView's pinch
(handled through `gesture*` events), WebKitGTK, WebView2.

**A shorter quick capture window** (2026-12-03, branch `fix/capture-window-size`, off
`main` after 0.36.1). It had grown from 230 to 330 with the project and epic pickers
(0.34.0), leaving a 90px blank band over the buttons: the extra height was only for the
pickers' lists. Now 660×270 (the four `tauri*.conf.json` and `CAPTURE_SIZE`), which holds
a preview plus the "Create …?" question; in the window the lists open beside their pills
(`ContainerPicker` `beside`) and slide up to use its height, the pills are narrower
(11rem), and a preview of two or more rows scrolls. Checked in a temporary Chromium page
at 660×270 (idle, confirm, error, many tags, both lists with long names); fmt, clippy, 601
Rust tests, biome, typecheck, 1,011 JS tests. One server test (`mcp_takes_server_tokens…`,
a socket "Invalid argument") and one board test (a `findByRole` timeout) each failed once
and passed on the rerun. **Not tried in the Tauri app** nor any native webview.

**A project's board offers only that project's tasks** (2026-12-03, branch
`fix/board-add-task-project`, off `main` at 0.36.1). The board's "Task or note" panel
(`CardPanel`) listed every task. On a board attached to a project it now lists that project's
tasks and, for an area, those of the projects inside it (`isInProject` in `lib/views.ts`, the
project page's rule), and its search field names the project. Notes, "New task", and boards
attached to an epic, a task or nothing are as before. Checked: biome, tsc, Vitest, clippy,
cargo test (no Rust change; `crates/server/tests/server.rs` is flaky when run in parallel: 3
runs of 5 each failed one test, a different one each time; all 30 passed on one thread).
**Not tried in the Tauri app.**

**Roadmap: middle-button drag pans** (2026-12-03, branch `feat/roadmap-middle-pan`, off
`origin/main` at 0.36.1). The roadmap chart takes the board's `useMiddleDragPan` as its scroll
ref, so both axes drag; a middle press on a row's track no longer selects the row. Checked:
Vitest (a new roadmap test), biome, tsc, clippy, cargo test (no Rust changed; three server
tests failed once in full runs and passed on rerun); in the showcase in Chromium with synthetic pointer
events (scroll followed the drag, grabbing cursor). **Not tried** with a real mouse, in the
Tauri app or any WebKit.

**Dragging an epic onto its home project** (2026-12-03, branch `feat/epic-drag-home`, off `main`
at 0.36.1; UI only, no schema, IPC or dependency change). In the sidebar, any epic can be
dragged onto a project row (Projects or the team's) or onto a project's folder under Epics:
the drop sets its home project (`update_epic`, undoable); its tasks stay where they are.
No drop onto the home it has, an archived project or the other space (personal/team).
`features/sidebar/EpicDnd.tsx`, `epicDrag.ts` (hit-tested like `taskDrop.ts`), `canBeHome` in
`lib/epics.ts`; the click guard after a drag is now `components/dropClickGuard.ts`, shared
with `ProjectTree` and `SortableList`. Checked: biome, tsc, Vitest, clippy, `cargo test` (601 passed, 11 ignored); the showcase in
the browser pane (drop on a row and on a folder, highlight, Escape, the sidebar scrolling up
when the drag nears its top edge). **Not tried in the Tauri app** (WKWebView), nor with a
team or a zoomed sidebar.

**Boards: a new background shows at once** (2026-12-03, branch `fix/board-grid-type`, off
`main` at 0.36.1; not merged or released). Picking Dots, Grid or Plain only showed after a pan
or an edit: `BoardView.render` redrew the background layer for a moved camera or a changed
scene, theme or editor, never for a changed background. It now compares the background too and
redraws that layer only; the guest page uses the same view. Checked: a Vitest that fails
without the fix, biome, tsc, clippy, Rust tests, and Dots → Grid → Plain → Dots in a browser
against a fake API. Full `pnpm test` runs had timeouts while the machine was busy with other
builds (1, then 33 of 1,013 failing); the files from the second run all passed when rerun with
one worker. **Not tried** in the Tauri app.

**Board cells really hide their scrollbar now** (2026-12-03, uncommitted on `main`). The fix in
0.35.0 (`b402257`) never took effect: the global `* { scrollbar-width: thin }` in `index.css` was
unlayered, which beats every Tailwind 4 utility, so the cells' `[scrollbar-width:none]` lost.
The global rule is now in `@layer base`. Checked: biome, tsc, Vitest; in the showcase in
Chromium the cells compute `none` (the old rule put back gives `thin`) and other panes keep
`thin`. **Not tried in the Tauri app** (WKWebView's overlay scrollbar while scrolling).

**Boards: team writes are instant** (2026-12-04, branch `feat/board-realtime`, off `main` at
0.36.1; ADR 043 "As built, writes told live"; no schema, server or IPC change). On a team
board a new sticky, shape, text, connector, a colour or style change, a deletion and the text
being typed now reach the others on the live relay at once and are shown until the sync
round brings the change (before: only drags, strokes, cursors and selections were live; the
rest waited 300 ms plus a round of about five round trips each side). Engine:
`engine/live.ts` (`put`, `patch`, `drop` frames, `text` on `editing`, `readElement`, held
writes, byte-sized batches), `live.ts` (`removed`, `typing`), `BoardPage.tsx` (the writer's
`remove` is told), `TextEditor.tsx` (`onDraft`). Not told: cards, pictures and frames when
added, undo/redo (they come with the change). Fixed on the way: batches were counted in
UTF-16 units against the server's 8 KB of bytes, and one frame too large for any batch was
sent alone, refused and retried every second. Checked: tsc, Vitest (19 new tests: writes
both ways, validation of what others send and of every element the app makes, byte limits), biome, clippy, cargo test. **Not
tried** in the Tauri app between two desktops and a server: the protocol choice (element
contents now travel on the relay) is the user's to review.

**Release 0.36.1** (2026-12-02): replaces v0.36.0, whose tag pointed at 0.35.0
source, so the updater refused the signature's version. All app/workspace/lockfile
versions now match 0.36.1; notes in `docs/releases/0.36.1.md` cover board share links
and the server update. Desktop and server release workflows check the tag against
source versions before building; updater metadata rejects missing or mismatched signed
versions. Builds stay in a draft release until every platform and updater validation
pass. The broken run was cancelled, v0.36.0 marked as a prerelease, and v0.35.0 restored
as latest while the replacement builds.
Published v0.36.1 as latest after all eight version, CI and installer jobs passed;
the matching server image also passed. The tag run's finalization hit a 404 because
GitHub's release-by-tag endpoint excludes drafts. Fixed discovery on `main` to list
releases (including drafts, with pagination), tested it, then finalized the existing
draft with the fixed script; the original run still shows that failure and AUR was
skipped. Verified the public endpoint's 11 platform entries and cryptographically
verified all seven update files and their signed version against the app's public
key: all 0.36.1. Local checks: fmt, clippy, cargo check, 603 Rust tests, biome,
typecheck, 1,007 JS tests; the final draft-lookup fix passed all 13 release tests.

**Boards: share links** (2026-12-02, branch `feat/board-share-links`, off `main` at 0.35.0,
ADR 046; no schema change in `tasks.sqlite`, a `share_links` table in `server.sqlite`). A view
or edit link opens one board in a browser, a phone's too, with no account: `/b/#tms_…`.
Server: `share.rs` (owner routes `/share/links` with a device token; guest routes
`/share/board…` with the link's token; the page from `TM_WEB_DIR`); core: `boards/guest.rs`
(guests write plain elements only). Guest page: `guest.html`, `src/guest/`, `pnpm build:guest`;
the server image builds it into `/web` (`TM_WEB_DIR=/web`). Desktop: "Share by link…" in a
board's menu (`ShareLinkDialog`, lazy), Settings → Sync → Shared links (`SharedLinks`, lazy),
IPC `share_links`, `create_share_link` (syncs and retries when the board is not on the server
yet), `revoke_share_link`, on the injected `SyncApi` (importing `settingsApi` from a lazy chunk
made Rolldown split the startup bundle, +3 KB). The server and guest page were written on the
homelab box, whose `/tmp` was lost in a restart; both commits were rebuilt here from its
transcript (all 37 steps matched). Checked: fmt, clippy, Rust tests (7 server end to end, core
guest rules, the desktop's link address and old-server error), Vitest (dialog, Settings, link
text), biome, tsc, the guest build, `docker build` of the server image and its `/b/` answering
the page. On the box only: the guest page in a phone-sized and a desktop Chromium (edit,
view, follow, pinch, revoke). **Not tried**: the desktop dialog in the Tauri app against a
real server, and a phone on `tasks.solarnexus.space` (needs a release; the homelab runs
v0.34.0 and needs no config change: `TM_PUBLIC_URL` is set, no forward-auth, FR-only geo
filter). Startup JavaScript: +9.0 KB gzipped since before boards (budget 10).
**For the release notes**: update the sync server with the app to share boards by link (an
older one makes the desktop say so); the image now serves the page at `/b/`; a reverse proxy
must let `/b/` and `/share/` through without its own sign-in. The homelab needs only the
version bump.

**Release 0.35.0** (2026-12-02, on `main`, tag `v0.35.0`; notes
`docs/releases/0.35.0.md`): the entries below for the window scroll fix (PR 5), agent
permission scopes (ADR 045), list and board sorts, naming frames and Scribe echo, plus Scribe
voice detection on one thread and the `cookie` 0.18.3 bump. **Schema 26, unchanged**, but
0.34 cannot read a view saved with the new sorts (`SortBy` is a strict enum, `view_row`
fails the snapshot), so desktops and server are updated together.
Frames and echo were written without running anything; they pass every check on `main`
now, but were not tried in the app. Held back: `p2-ios-ui` and the three iOS patches in
`.claude/worktrees/ios-*`, which apply on top of it.

**The window no longer scrolls as a whole** (2026-12-01, branch `worktree-fix-ui-scroll`).
`Framed` (`Layout.tsx`) was `overflow-hidden`, which focus and scrollIntoView still scroll, and
`html`/`body` had no overflow or overscroll rule (the macOS webview can rubber-band the page).
Now `html` is hidden without overscroll, `body` and `Framed` are clipped. Panes that overflowed
the window, so would be cut: the calendar's week grid (`TimeGrid`, `min-w-0`; Sunday was cut at
1280px), Settings' category list in a short window and the epic page's Notes layout (both
scroll now). Checked: biome, tsc, Vitest, clippy, cargo test; the showcase in Chromium, where a
forced focus below the fold scrolled the frame with the old rules and nothing with the new,
and no page overflows at 800×500. **Not tried in the Tauri app nor any WebKit**: the
rubber-band cause is unconfirmed.

**What each agent permission mode allows** (2026-12-01, branch `feat/agent-permissions`, off
`main`, ADR 045 proposed; no schema change). 81 of 96 finished headless "Edit files"
sessions had lost tools, nearly all Bash. `agents/scope.rs` writes the mode's Claude Code
rules to `agents/<id>/settings.json`, passed with `--settings` to runs, follow-ups and
terminals: edit mode (now "Edit and run commands") runs any command, reads anywhere and
browses, except sudo, forced pushes and `gh repo delete`; plan and ask-first get read-only
git, gh and web search rules; plan also sets `useAutoModeDuringPlan: false`, without which a
plan-only run could commit. The prompt tells the session what it may do; the error names
what was refused ("Bash (`git push -f origin`)"). Every mode also sets `advisorModel: ""`: the
user's Opus advisor was 27% of what 8 runs sent together on 2026-12-01 used (3% on desktop);
sessions sent together, all running at once, are the other reason background runs reach the
5-hour limit (a queue or a cap is under Later). **For the release notes**: the default
mode now runs commands. Checked: clippy,
fmt, Rust tests, Vitest, tsc, biome, the ignored `real_claude` run, and the edit, plan and
ask-first rules with real Claude Code 2.1.329 on macOS. Not tried: the dialog in the Tauri
app, WSL, Windows.

**Boards: naming a frame** (2026-12-01, branch `worktree-fix-frame-title`, on `main` in 0.35.0). The
name editor only opened from a frame's 5 px border. Now a new frame asks for its name, its
name (or the space above its left corner when unnamed) selects it and opens the editor on a double
click (`hitsTitle`; connectors and the eraser are unaffected), and the selection's bar has
"Rename frame". Tests are written (`controller.test.ts`, `boards.test.tsx`). All checks pass
on `main` (0.35.0); not tried in the Tauri app.

**Scribe: the others' voices under "Me" on a Mac's speakers** (2026-12-01, branch
`worktree-fix-scribe-echo`). Echo is now removed word by word (`scribe/merge.rs`
`without_echo`, ADR 026 "Echo, word by word"), with tests. Compiled, linted and tested on
`main` (0.35.0). Not tried on a real recording: transcribe the meeting of
2026-11-27 again and compare. What else it showed is under Later.

**Release 0.34.0** (2026-11-30, on `main`, tag `v0.34.0`; notes
`docs/releases/0.34.0.md`): the entries below for the feedback items (PR 3) and boards, W1 to
W9 (PR 4), now on `main`. **Schema 26**: the sync server must be updated with the app. Left
over: PDF export (waits for a decision on `svg2pdf`) and what each boards milestone lists as
not checked, first of all pictures in exports on Windows and macOS, a real pen, the laptop's
benchmark, and two machines over a network.

**Feedback Robin: capture, epics, timers, calendar** (2026-11-30, branch
`feat/feedback-robin`, PR 3, ADR 044, on `main`). **Schema 26** (`0026_calendar_skip`): the sync server
must be updated with the app. Merged with boards, which keep ADR 043 and migration 25.
- Markdown cheatsheet beside the description editor (`task-detail/MarkdownHelp.tsx`).
- Epics: "New epic" on the project page and in a project's sidebar menu
  (`organize/NewEpic.tsx`); an epic missing from the list is created from quick entry, with
  the task's project as its home.
- Quick entry: project and epic pickers under the line (`capture/CapturePickers.tsx`); the
  quick capture window is 660×330 (the height is in `tauri.conf.json`, the three OS configs
  and `CAPTURE_SIZE`).
- Running timers can sit at the top of the sidebar, under New task (Settings, Sidebar).
- Calendar: a Show menu (events, meetings, tasks), right-click "Grey out" on task items
  (per machine, `lib/calendarView.ts`), and right-click "Keep out of Outlook" / "Send to
  Outlook" per block, day plan or due date (synced fields, ADR 044). CalDAV accounts are now
  named in the calendar header instead of "Google Calendar".
  Checked: clippy, fmt, 476 Rust tests, Vitest, tsc, biome; the showcase for everything
  except the Outlook choice (component and core tests only). **Not tried in the Tauri app**:
  the capture window at its new height, macOS/Windows WebViews, a real Outlook account.

**Boards (whiteboard), W9: templates and MCP** (2026-11-30, branch `w9-board-templates-mcp`, on
`w8-board-export`): the last milestone of `docs/whiteboard-plan.md`. Core: `boards/templates.rs`
and `templates/*.json`, `CreateBoardFromTemplate`. Page: `NewBoardHost` and `NewBoardDialog` (the
picker), `templates.ts`, "Save as template". MCP: `boards.rs`, `board_layout.rs` (seven tools;
docs/mcp.md, "Boards"). What was settled is in ADR 043, "As built, W9". No schema change; no new
dependency.
Checked in the real app (`scripts/team-sim`, two debug builds, isolated folders, WebKitWebDriver, and
the real `task-master-mcp` on one app's database): the picker, a board from a template, an agent's
frame with stickies, a card and a connector in the open app, stickies made tasks, saving as a template
and undo, a team template made by one member and used by the other.
Not checked by hand: the remote MCP of the sync server, "Make it a board" (tested), a template with
pictures (tested in the core), parchment, macOS and Windows.
Startup JavaScript: +8.7 KB gzipped since before boards (budget 10).
W1 to W9 are on `main` (PR 4); what is left is under Release 0.34.0.

**Boards (whiteboard), W8: export, done but for PDF** (2026-11-30, branch `w8-board-export`, on
`w7-board-comments`). Engine: `svg.ts` (the SVG `Painter`), `export.ts` (what is shown, drawing it);
page: `ExportDialog.tsx`, `exportBoard.ts` (pictures), `exportFonts.ts`; `lib/imageFile.ts` shared
with the Roadmap. Shell: the `tm:` protocol lets the app's page read images back (`is_app` in
`lib.rs`). What was settled is in ADR 043, "As built, W8". No schema change; no new dependency.
**PDF waits for a decision** on `svg2pdf` (the facts are in the same section).
Checked in the real app (debug build, isolated folders, WebKitWebDriver; the save dialog answered by
the script): PNG at 1 and 4 times, SVG, a frame, no background, copy, PNG and SVG compared.
Not checked by hand: **pictures on Windows and macOS** (other origins), the native save dialog, what
the clipboard holds, an SVG in Inkscape or Illustrator, ink (in the snapshot), a board of
thousands of elements.
Startup JavaScript: +8.3 KB gzipped since before boards (budget 10).

**Boards (whiteboard), W7: comments** (2026-11-30, branch `w7-board-comments`, on
`w6-board-live`). Core: `boards/comments.rs` (create, update, delete; threads freed from elements
that go; repair), notices of mentions and replies on boards, comments going along with a shared
board. Store: `board_comments` of the open board, beside its elements. Engine: `pins.ts`, the
Comment tool (K). Page: `Comments.tsx` (thread card, panel), `threads.ts`, `shades.ts`;
`components/CommentBody.tsx` shared with task comments; "For you" leads to the thread. What was
settled is in ADR 043, "As built, W7". No schema change; no new dependency.
Found and fixed at the end: a thread deleted, then brought back by undo on a board opened in
between, had lost its replies; editing a comment began at its start and left the focus nowhere (the
next keys were the board's tools); the tick of a resolved pin could not be seen.
Checked in the real app (`scripts/team-sim`, two debug builds, isolated folders, WebKitWebDriver):
the mention picker, "For you" and its count, opening the thread from it, replies, pins during a drag
on both sides, resolving and showing resolved ones, deleting a thread and undo on both sides, a
deleted sticky, drafts, editing, a personal board, sharing it, dark.
Not checked by hand: two machines over a network, macOS and Windows, parchment, touch, a board
with hundreds of threads (the panel is virtualized; pins are not measured in the benchmark).
Startup JavaScript: +8.1 KB gzipped since before boards (budget 10).

**Boards (whiteboard), W6: the live layer** (2026-11-30, branch `w6-board-live`, on
`w5-board-team`). Server: `live.rs` (`POST /team/live/{board}`, `GET …/events`;
in memory, members only, rate and size limits, roster). Wire types in `core/live.rs`,
`Client::live_send` and `watch_live`. Shell: `live.rs` (`live_join`, `live_send`, `live_leave`,
event `live-update`; joins again after losses, pings). Engine: `live.ts` (frames, `Others`,
`Outbox`), `liveOverlay.ts`, `laser.ts`; page: `live.ts` (loaded by team boards only), `People.tsx`
(avatars, Follow). Cursors, selections, drags, strokes, "is editing", the laser (X), following.
What was settled is in ADR 043, "As built, W6". No schema change; no new dependency.
Also: the server sets `TCP_NODELAY`, and writes a token's last use once a minute at most.
Checked in the real app (`scripts/team-sim`, two debug builds, isolated folders, WebKitWebDriver):
presence, a drag and its landing (no jump back), live ink, editing, laser, follow and letting go,
cursor latency (median 12 ms on one machine), the server stopped (only the live layer goes;
a sticky made meanwhile arrives) and back, one app asleep 30 s (gone after 22 s, back in 0.6 s)
and killed (gone at once), a reload, leaving and coming back.
Benchmark: `board.sh live:0.5`, 17 ms a frame (docs/rendering-performance.md).
Not checked by hand: two machines over a network or behind a proxy, more than two people (five in
the server's test), macOS and Windows, pen pressure live, dark and parchment, an AppImage or the
laptop in the benchmark. In a Nix shell `board.sh` needs its harness built without
`NIX_CFLAGS_COMPILE` ("argument list too long").
Startup JavaScript: +7.7 KB gzipped since before boards (budget 10).

**Boards (whiteboard), W5: team boards** (2026-11-29, branch `w5-board-team`, on
`w4-board-links`). Core: `share_board`, boards going along with
`share_project`, sharing again after an undo, `unknown_refs`. Desktop: urgent and team-only sync
rounds (`Kick`, `gather` in `server_sync.rs`). UI: `ShareDialog` (one host in the layout, lazy),
"Share to team" in a board's menus, "Private" cards, catching up without the snapshot. What was
settled is in ADR 043, "As built, W5".
Found and fixed on the way: undo of an added element did nothing on a team board (W1); sharing a
project again after an undo failed. From reading the code, not reproduced: sharing a project with
a board open hung the store's write queue (the re-read waited for itself); a round whose team part
kept failing repeated without a pause.
Checked in the real app (`scripts/team-sim`, two debug builds on a local server, isolated folders,
WebKitWebDriver): a team board made and opened, a sticky, landing times (0.36 s), a move and a
recolour at once, undo, sharing with and without a project, an image, undo and sharing again, the
server killed and back. Once, early on, Alice's WebDriver session stopped answering; the app's
threads were idle and five later runs of that scenario passed: not explained.
Not checked by hand: two machines over a network, macOS and Windows, the note card and "Private"
placeholders (tested), how many reads a teammate's edits cost (tested).
Startup JavaScript: +7.6 KB gzipped since before boards (budget 10).
Left out: Restore on a deleted card (ADR 043).

**Boards (whiteboard), W4: tasks and notes on the board** (2026-11-29, branch `w4-board-links`,
on `w3-board-ink`). Task and note cards (`engine/card.ts`, `cards.ts`), the
search panel (`CardPanel`: click, drag, "New task"), status and assignee of cards from the
selection bar, opening a card (double click, Enter), stickies to tasks (`MakeTasksDialog`,
`makeTasks`), the owner chip in the header (`OwnerChip`), the Boards sections of project, epic,
task and note pages (`BoardsSection`), tasks dropped on a sidebar board, `board:` links (chips,
`[[`, "Copy link"). Core: `boards_showing` (store, spaces, IPC). What was settled is in ADR 043,
"As built, W4".
Checked in the real app (isolated folders): cards from the panel (Enter, drag, new task), making
tasks with undo and redo, status from the bar, the task panel beside the board, the owner, the
sections, a `board:` chip opening its element, a task edited and deleted elsewhere.
Not checked by hand: a team board (assignee, team tasks; tested), dropping a task on a sidebar
board (tested), what "Copy link" leaves on the clipboard.
Startup JavaScript: +7.2 KB gzipped since before boards. The budget is now 10 KB for all of W1
to W9 (2026-11-29, ADR 043 "As built, W4"), so W5 to W9 have under 3 KB left.

**Boards (whiteboard), W3: ink, connectors and images, done but for other machines** (2026-11-29,
branch `w3-board-ink`, on `w2-board-canvas`). Engine: `points.ts` (the core's
codec, shared vectors), `ink.ts` (smoothing, simplifying, outline, cache), `connector.ts` (ends,
straight, elbow and curved routes, heads), `style.ts`; `Scene` routes connectors and finds strokes
for the eraser; `BoardController` gained pen, highlighter, eraser (also a pen's other end),
connector, dragging a connector's ends, images. Page: pen bar (colours and widths, remembered),
shapes in one menu, connector and dash menus, images pasted, dropped or picked (`pictures.ts`
decodes and caches them), one pointer per gesture. Core side: none; shell: `image_size.rs`,
`StoredUpload` has `width` and `height`. Settings → Files counts board images. What was settled is
in ADR 043, "As built, W3".
Checked in the real app (as W2): pen, highlighter, eraser, connectors (following, freed by a
delete, labels, elbow, curve, dashed), undo and redo of each, an image dropped and pasted, a
duplicated board, Settings → Files, a pen with pressure (synthetic events), dark.
Left before W3 closes: a real pen on Windows and macOS, the laptop's numbers (`board.sh`), the
Image button's file dialog, copying an image to another board by hand (tested, not tried).
Startup JavaScript: +4.99 KB gzipped since before boards, at the 5 KB budget of the
time (10 KB since W4, above).

**Boards (whiteboard), W2: the canvas, done but for other machines** (2026-11-29, branch
`w2-board-canvas`, on `w1-board-core`). The engine in `apps/desktop/src/features/boards/engine/`
(plain TypeScript: biome refuses React, Tauri and store imports there): geometry, camera, spatial
index, scene, palette, text layout, `Painter` with its canvas backend, drawing with level of
detail, `BoardView` (layers, panning by moving pixels), `BoardController` (tools, selection,
gestures, keys). The app around it: the store's `board` slice and actions, the lazy
`/board/$boardId` (`BoardPage`), bars, text editor, clipboard, off-screen list, the sidebar
section with nested folders and Team boards, palette entries, search, a demo board in the
showcase. Second part: the selection bar with fill and line colours, line width, text size, bold
(Ctrl+B), text alignment, z-order, aligning and spacing evenly; frames panel and ←/→ from frame
to frame (nothing selected); "Snap to grid" (board ⋯ menu, per machine; guides win, Ctrl turns
both off); Duplicate (sidebar and board menus, one undo step); lines edited by their ends, texts
as high as their lines; nudging and aligning keep frames up to date; the camera remembered as it
settles (it was lost when the window closed); layouts measured again when the font loads late;
`scripts/paint-bench/board.sh`.
Checked in the real app (debug build, WebKitGTK 2.54.2, isolated folders, driven through
WebKitWebDriver): create, type, move, style, align, duplicate, delete, undo and redo of each,
restart and reopening, search to an element, a zoomed page, dark and parchment, 5,000 elements.
Numbers in docs/rendering-performance.md, "Boards": every budget met on WSL.
Left before W2 closes, on other machines: the Linux laptop's numbers (`board.sh` with the release
AppImage), macOS and Windows. Not checked by hand: touch and pinch.
Moved: "Save as template" goes with the templates (W9), where templates also leave the sidebar.
The startup JavaScript grew by 4.5 KB gzipped (18.9 KB raw; the
budget of 5 KB is gzipped, settled 2026-11-29); the board's chunk is 66 KB. A router hook imported by `BoardPage`
splits the startup chunk (+4 KB gzip): pass such things in from the route.
**A database opened by this branch moves to schema 25** and then no longer syncs with a
schema 24 server: try it with `XDG_DATA_HOME` and `XDG_CONFIG_HOME` set to empty folders.

**Boards (whiteboard), W1: the core** (2026-11-29, branch `w1-board-core`, off `main` until
W3: schema 25). Plan `docs/whiteboard-plan.md`, ADR 043 (accepted 2026-11-27; what W1 changed
or settled is in its "As built, W1"). Built: migration 25 (`0025_boards`: folders, boards,
elements, comments, search, `attachments.board_id`; folders nest like those of notes), `crates/core/src/boards/` (folder, board
and element commands, reads, search, points codec, connector geometry, repairs), spaces
routing and reference rules, export/import, undo, `Changes` and `Snapshot` (boards and
folders only), IPC reads `board_elements`, `board_changes`, `search_boards`, bindings. No UI
yet. `Command` and `Changes` are no longer `Eq` (they hold floats). Tests:
`crates/core/tests/boards.rs` (35: commands, undo of gestures, validation, merges, each
repair, convergence of random edits), spaces (5), migration, shared point vectors, perf
budgets (`tests/perf.rs`, ignored). Left for later milestones:
- W2: `store` slice, actions and the pages; nothing in the UI reads boards yet.
- W3: the TS points codec against `test-vectors/board-points.json`; Settings → Files
  (`lib/files.ts`) must count board images as used (the core already refuses to purge them).
- W5: sharing a project must take its boards along; until then it releases them (their owner
  is cleared). Do not ship W4's owners to a team without it.
- Size: 5,000 elements take about 13 MB (rows, ops, field clocks). Op compaction (ADR 015)
  does not cover the clocks; look at both before boards are used heavily.

The PDF dependency (`svg2pdf`) is still to be proposed with W8.

**Release 0.33.0** (2026-11-28, on `main`, tag `v0.33.0`; notes
`docs/releases/0.33.0.md`): the entries below for the interface zoom and sidebar (PR 1) and
for meeting reports and nested note folders (PR 2), now on `main`. **Schema 24**: the sync
server must be updated with the app. Left over: the width of a dragged card's or row's
preview when zoomed (`BoardView`, `TaskList`: divide by the zoom), and the zoom tests
dropped in PR 1's `d4ab86c`, to restore (they pass).

**Meeting reports in nested Notes folders; notes link epics and meetings** (2026-11-27,
branch `feat/meeting-notes`, ADR 042, on `main` since 2026-11-28, PR 2). Schema 24 (`0024_nested_note_folders`):
`note_folders.parent_id`; `CreateNoteFolder` takes a parent, `UpdateNoteFolder` gains
`ParentId` (no move into itself or a subfolder, at most 8 levels), deleting a folder moves
its notes and subfolders up one level; the sidebar draws the tree, a folder's menu has
"New folder inside" and "Move to", note menus and the note page list folders by path. Note
bodies take `[text](epic:<id>)` and `[text](meeting:<id>)`, drawn as chips; `[[` searches
tasks, projects, epics and meetings (`task-detail/LinkPicker.tsx`). The epic page lists its
notes and has a Notes layout beside List and Board (`ViewPage` `notes`); the project page
also lists notes linking one of its epics or meetings; a meeting page lists the notes
linking it. The meeting's follow-up session (ADR 040) is now asked to file the meeting under a project and
epic when it has none (new MCP tool `link_meeting`, never replaces a link) and to write
the report with `create_note` in `Project / Epic / Meeting notes` (MCP folder paths, missing
levels created), attached to the meeting's task. Scribe shows "Up next" (the meeting in
progress or starting within 15 minutes, not yet recorded) with Record. MCP: folders by
path in listings and `get_note`. Checked: clippy, core and MCP tests, Vitest (3 fr-FR
DatePicker failures, unrelated), the showcase for links and notes on the epic page. Not
tried yet in the Tauri app: Up next with Record, the nested tree, a real follow-up session.
Review fixes (2026-11-28): MCP writes take folder paths from the top, so "Meeting notes" for
an unfiled meeting no longer lands in the only nested folder of that name (`list_notes`
still finds it); `link_meeting` refuses a project that is not the home of the epic already
set. Tests added: nesting, moves, depth, delete, a move loop made by sync, export/import,
migration 24, spaces, MCP paths and `link_meeting`, the notes and meetings helpers, the
sidebar tree. Merged with `main` (zoom). Numbers settled: this
keeps ADR 042 and migration 24; boards (`w1-board-core`) take ADR 043 and migration 25.

**Interface zoom per region, and full epic names on cards** (2026-11-27, branch
`feat/ui-zoom`, on `main` since 2026-11-28, PR 1). Ctrl+wheel zooms the region under the pointer on its own:
the sidebar, or the page with its task panel (`useUiZoom`, `lib/zoom.ts`); steps from 30% to 200%,
5% apart around 100%, Ctrl+0 over a region resets it, remembered per machine in
localStorage (`task-master.zoom.sidebar` / `.main`). It is CSS `zoom` on the two region
wrappers in `Layout`; the title bar's sidebar strip follows the sidebar's zoom. Inside a
zoomed box layout px stay unscaled but rects, pointer coordinates and position: fixed are
screen px (checked in Chromium 156), so pointer math divides by `zoomOf(el)` (board
column resize and middle-drag pan, sidebar and tray resize, calendar `minuteAt`,
roadmap drags, lineage canvas), sortable transforms go through `unzoomTransform`, and
drag overlays use `ZoomDragOverlay` (portaled to the body, content zoomed). The lineage
canvas keeps its own Ctrl+wheel. Portaled menus and dialogs stay at 100%. Board cards:
the project and epic labels no longer have fixed caps; they take the room they need and
the tags give way first. Ctrl+0 joins the reserved keys. Checked in the showcase
(Chromium), page 80% and sidebar 110%: board card drag between columns, sidebar project
reorder, drawing a calendar block, drawing a roadmap bar and moving a lineage card all
follow the pointer. Not tried zoomed: list row drag, notes tree drag, calendar block
move/resize. Checks: tsc, biome on the changed files (the full run fails on this CRLF
Windows checkout, line endings only), `pnpm test` 714 passed; no Rust touched, cargo
not run. **Not tried in
the Tauri app, nor on macOS/Linux WebKit**, whose `zoom` coordinate behaviour may differ.
`DatePicker.test.tsx` fails 3 tests on a fr-FR machine (month names), unrelated.

**Sidebar order and visibility** (2026-11-27, branch `feat/ui-zoom`, on `main` since 2026-11-28, PR 1). The
pages at the top of the sidebar (Inbox ... Metrics, Notes included) reorder by dragging
them in the sidebar (whole row, pointer only; the notes tree inside Notes keeps its own
drags through `NO_ROW_DRAG`). Settings → Sidebar lists the pages and the sections below
them (Projects, Team, Epics, Saved views, Tags): a grip to drag (or Space and the arrow
keys), a checkbox to show or hide, and "Back to the default sidebar". Kept per machine
in localStorage (`task-master.sidebar-layout`, `lib/sidebarLayout.ts`, a small zustand
store); a saved layout is cleaned on load and entries added later slot in after their
default neighbour. The collapsed rail follows the same order and hidden pages. A hidden
page stays reachable from its shortcut and from Jump to. `components/SortableList.tsx`
is the shared sortable list. Checked in the showcase: dragging a page in the sidebar,
hiding Inbox and Today, moving Tags first with the keyboard, the reset. Not tried in the
Tauri app.

**Release 0.32.0** (2026-11-27, on `main`, tag `v0.32.0`; notes
`docs/releases/0.32.0.md`): the Scribe entry below (voices from participants, deduction,
Send to Claude, MCP transcript and summary), now on `main`. Schema 23, unchanged. First
release from the restarted repository: check that installed 0.31.1 apps see it (same
updater URL and signing key) and that `server-image.yml` can push to GHCR from the new
repository.

**Repository restart (2026-11-27, ADR 041).** The repository restarts from one commit on
GitHub `AlexanderJacquot/task-master` (same name: installed apps update from its
releases). Full history stays private in GitHub `task-master-legacy` and Forgejo
`KnowledgeSystem/task-master-archive`. Forgejo now only pull-mirrors GitHub
(`alex/task-master`); push branches and tags to GitHub. `.forgejo/workflows/claude.yml` is
gone (a mirror has no PRs).

**Scribe: names from the participants, deduction, Send to Claude** (2026-11-26, branch
`worktree-scribe-overhaul-fixes`, on `main`; ADR 040; task "Scribe overhaul fixes"). A
voice's name is now a picklist of the participants (plus its current name, "Someone
else…" to type one, which then joins the participants; a meeting with nobody listed keeps
the text field); picking a name another voice has merges the two. Deduction by
elimination (`deduceSpeaker` in `lib/transcript.ts`): one unnamed voice besides "Me" and
one unused participant → that name, applied in the same command when naming and offered
as a "Bob?" button otherwise (1:1 meetings need no tag). The meeting page has a Summary
section (the `summary` field was never shown) with "Send to Claude": the Send to agent
dialog with editable instructions (read with transcript, `set_meeting_summary`, create the
user's tasks in the project, `complete_session`), on a "Follow up: <title>" task created
only on Start (under the meeting's task, or becoming it). The dialog gained
`initialPrompt` and `prepare`; `createTask` takes a description. MCP: `get_meeting`
`transcript: true` and new `set_meeting_summary`, both allowed only under the meeting's
task or with editing the user's tasks on. Deduction ignores names left on merged voices.
Pressing Send to Claude again nests a new follow-up under the previous one. Checks: fmt,
clippy `-D warnings`, `cargo test --workspace --locked`, biome, `pnpm test` (709 passed, 2
skipped). ADR 040 was recorded without proposing first: confirm it on review. **Not tried in the running app**,
and no agent run of the prompt end to end yet.

**Release 0.31.1** (2026-11-26, on `main`, tag `v0.31.1`; notes
`docs/releases/0.31.1.md`): the three entries below (Windows whisper optimization,
meeting audio path decoding, updater manifest written once after every build) and the
`scribe.log` machine and window lines. Schema 23, unchanged. First release run of the
`updater-json` job: check that it passes and `latest.json` lists all four platforms.

**Scribe: voice detection on one thread** (2026-11-26, branch `scribe-windows-speed`,
on `main` in 0.35.0). A `scribe.log` from Windows 11, Intel Core Ultra 7 165U (2 P-cores, 8 E-cores,
2 low-power E-cores, 14 threads), plugged in, balanced plan, model small, 13 min recorded:
done in 528 s. Voice detection 34.7 s on the mic track and 31.4 s on the computer-sound
track (2 s of speech on it), with 7 threads; the mic's words 442 s (about 1.8× real time);
the window was in the background through every chunk. `engine.rs` now runs Silero on one
thread (a tiny network per 32 ms window: thread sync costs more than the work). Not
measured yet on Windows: the next log's "voice detection" line shows it. Clippy and
`cargo test` pass; no frontend change. Open, needs measuring on that PC before code:
- Thread count for whisper on hybrid Intel: `logical / 2` gives 7 there. ggml hands out
  matrix work in chunks (`current_chunk`), so slow cores hurt less than a fixed split
  would; compare `TM_SCRIBE_THREADS` 2, 4, 7 and 10 on the same meeting, window in front
  (a meeting with a transcript is transcribed again from scratch, so timings are real).
- Windows background throttling (EcoQoS on hybrid CPUs): re-run once with the window in
  front. If it helps, opting out needs `SetProcessInformation` (unsafe), so a small crate
  of its own with an ADR, as `macos-panel` (ADR 027) and `outlook` (ADR 030).

**Scribe on Windows: whisper was compiled without optimization** (2026-11-26, on `main`, not
released; contributed by samuelld85-blip, GitHub issue #1, cherry-picked from their fork's
`fix/windows-whisper-optimized-build`). The answer to the entry below: not
power throttling, the build. With the Visual Studio generator the `cmake` crate (0.1.58,
`lib.rs`, "communicate /MD vs /MT") passes `CMAKE_C_FLAGS_RELEASE` and
`CMAKE_CXX_FLAGS_RELEASE` itself, made of the `cc` crate's flags with every /O flag left
out. That replaces CMake's `/O2 /Ob2 /DNDEBUG`, and MSVC's default is /Od: whisper.cpp
and ggml shipped unoptimized, with assert() on. Seen three ways: v0.31.0's
`taskmaster-desktop.exe` holds whisper.cpp's assert() texts (`ne00 % 32 == 0`, …), which
NDEBUG removes; the generated `ggml-cpu.vcxproj` has an empty `<Optimization>`; and
timing. Fix: `.cargo/whisper-msvc.cmake` appends CMake's defaults back for Release and
RelWithDebInfo under `if(MSVC)`, and `.cargo/config.toml` hands it to whisper-rs-sys as
`CMAKE_PROJECT_INCLUDE` (it passes every `CMAKE_*` variable on; `relative = true` makes
the path absolute). Nothing changes on macOS and Linux. Measured on Windows 11, Ryzen 5
5500 (6 cores), MSVC 2022, CMake 3.31, whisper.cpp from whisper-rs-sys 0.15.0 configured
with the cmake crate's arguments, large-v3-turbo, 6 threads: encoder pass at
`audio_ctx` 300, 41.6 s before and 2.7 s after (15×); a full 30 s window takes 19.6 s
after. The vcxproj now has `MaxSpeed`, `AnySuitable` and `NDEBUG`. Then the whole app,
`tauri build --no-bundle` on Windows (LLVM 23 for libclang, the Build Tools' CMake): the
real `whisper-rs-sys` vcxproj files have `MaxSpeed` and `NDEBUG`, and the new
`taskmaster-desktop.exe` no longer holds the assert() texts. In that app, `scribe.log`:
recordings of 5 s and 9 s finished in 36 s and 38 s (whisper's one window 29.9 s and
32.7 s, the window minimized or in the background); with v0.31.0 a 6 s recording had not
finished after several minutes. On `main` (macOS): clippy, cargo test, biome and pnpm
test pass; whisper-rs-sys is the only crate built with cmake, so the include reaches nothing
else. Not yet checked on the Windows release runner. A recording of a few seconds still costs one full encoder pass (about 20 s on this CPU): see "Later".
The power-throttling work below is not needed for this.

**Scribe on Windows: why whisper is slow** (2026-11-25, on `main`, not released). The
first Windows `scribe.log`: large-v3-turbo took 847 s for 33 s of speech (0.04× real
time) with AVX2/FMA on, 7 threads; voice detection (11×) and speakers (3×) were at
plausible speeds, so it is whisper itself. whisper-rs-sys always builds it Release. Suspects:
Windows power throttling (window in the background or minimized, on battery, "best power
efficiency" put the threads on slow cores), a hybrid CPU with few P-cores (14 logical),
MSVC. Every 30 s window costs a full encoder pass, however little speech it holds.
`scribe.log` now says more: a `machine:` line after `start` (CPU name, cores and threads,
battery or plugged in, Windows power mode and plan; `scribe/machine.rs`, read with
PowerShell on Windows and `sysctl`/`pmset` on macOS, tests on the parsers), `window: …`
whenever the main window changes between in front, in the background, minimized and
hidden (looked at most every 5 s, on each log line and progress report), recordings under
2 minutes in seconds (`32 s recorded`, was `1 min`), and voice detection counts speech
without the inserted gaps. Not run on Windows yet. Next, from that log: if the window
state or power mode explains it, opt out of power throttling while transcribing
(`SetProcessInformation`, needs a Windows API crate and unsafe code: propose + ADR);
try `TM_SCRIBE_THREADS` = 2 and 4.

**Scribe playback, second cause** (2026-11-25, on `main`, not released). With 0.31.0's
`media-src`, Windows now says "the file was refused or its format is not supported"
(MediaError 4). The player's URL comes from `convertFileSrc`, which percent-encodes the
path (`meeting-audio%2F<id>%2Fmic`); wry hands the path on encoded (Tauri's own asset
protocol decodes it itself), so `serve_attachment` never matched `meeting-audio/`, looked
it up as an attachment id and answered 404. It now decodes the path first
(`percent_decode` in `lib.rs`, test `protocol_paths_are_percent_decoded`). This hits every
OS, not only Windows. Found by reading Tauri 2.12.5's `core.js` and `protocol/asset.rs`;
**not tried in the running app yet**. Checks: fmt, clippy `-D warnings`, `cargo test
--workspace --locked`, biome, `pnpm test` (702 passed, 2 skipped).

**Updater manifest race** (2026-11-25, on `main`, not released). v0.31.0's `latest.json`
listed only `darwin-x86_64` and Windows, so Apple Silicon Macs reported "None of the
fallback platforms `["darwin-aarch64-app", "darwin-aarch64"]` were found" and Linux saw no
update. All four build jobs had succeeded: each tauri-action reads `latest.json`, adds its
platforms and uploads it again, and jobs finishing close together overwrite each other. The
new `updater-json` job in `release.yml` runs after every build, writes the whole file
again from the release's signed update files (`apps/desktop/scripts/updater-json.mjs`,
tests in `updater-json.test.mjs`; vitest now also picks up `scripts/**/*.test.mjs`)
and fails if an OS is still missing. Checked against v0.30.1: the script writes the same
platforms, URLs and notes as tauri-action did. ADR 009 and `docs/release.md` updated. The
new job has not run in CI yet; the first tag after this commit tests it.

**Release 0.31.0** (2026-11-25, on `main`, tag `v0.31.0`; notes
`docs/releases/0.31.0.md`): the Scribe fixes below (`media-src` for playback, live
transcription progress, `scribe.log`, fewer threads) and `sidebar-project-separators`
(merged; conflict only in `progress.md`). The iPhone branches (`p1-ios-mac`,
`p2-ios-plumbing`, `p2-ios-ui`) stay out. No worktree had uncommitted work. Checks on the
merged tree: `cargo fmt --check`, clippy `-D warnings`, `cargo test --workspace --locked`
(454 passed), `pnpm biome ci .`, typecheck, `pnpm test` (700 passed, 2 skipped).
**Schema 23**, unchanged. Next: a `scribe.log` from Windows, then the speed options
(flash attention, no temperature fallback, a quantized turbo model, speaker separation on
speech only and alongside whisper, then a Vulkan spike with an ADR).

**Scribe on Windows: playback and slow transcription** (2026-11-25, on `main`). Playing a recording did nothing: the CSP had no `media-src`, so `default-src
'self'` refused `http://tm.localhost/meeting-audio/…` (and `tm:`), and `TrackPlayer`
swallowed `play()`'s rejection. `media-src 'self' tm: http://tm.localhost` added; the
player now says why it cannot play (`playbackError`, test in `transcript.test.tsx`).
Transcription looked stuck: the bar only moved when a 5-minute chunk of speech finished,
which on a CPU with large-v3-turbo is minutes. whisper's progress callback now drives it
after each 30 s window, and the row shows elapsed time and time left at the pace so far
(`timeLeft`, `formatDuration` in `lib/scribe.ts`). Measuring: each run appends to
`scribe.log` in the data folder (rolled to `.1` past 512 KB): model, threads, whisper's
system info (AVX2/FMA/Metal flags), then each stage (read, model load, voice detection,
each chunk, speakers) with its time and × real time, then the outcome. Threads are now
about one per physical core (logical / 2, max 8; was logical − 1), `TM_SCRIBE_THREADS`
overrides; the ignored `real_models_transcribe_a_recording` test is the benchmark
(`TM_SCRIBE_WHISPER` picks the model). Cause of the playback failure found by reading the
CSP and Tauri 2.12.5 (it adds no `media-src`); **not tried on a Windows machine yet**.

**Sidebar project separators** (2026-11-24, branch `sidebar-project-separators`): a light
rule (`bg-line/60`, no margin, so the rows stay close) between the top-level entries of `ProjectTree` (personal and team
projects; an area's own projects stay grouped under it). Every fold chevron in the
sidebar (Notes, note folders, Projects, Archived, Epics, epic folders, Saved views, Tags,
Team) is now `FoldChevron` (`sidebar/FoldChevron.tsx`): hung in the gutter left of its row
(absolute, inside the toggle button so it takes the click), so the row's icon lines up
with the nav icons. Unfolded sections show their children with the note folders' guide
line (`FOLD_CHILDREN_CLASS`: `ml-3 border-l pl-1.5`), which indents them 11px more than
the old `pl-2`.
Checks: `pnpm biome check`, `tsc`, `pnpm test` (694 passed); no Rust changed. Seen in the
showcase, light and dark.
**iPhone app** (plan agreed 2026-11-10; `docs/ios-plan.md`, ADR 040): a SwiftUI app over
the Rust core through UniFFI (`crates/mobile`), the phone as one more sync replica, iOS 26
and later. Milestones P0 (core preparation) to P8 (App Store). P0 (`p0-phone-core`) and P1
(`p1-ios-walking-skeleton`) were built on Linux and green on CI. **Now on this Mac**:
branch `p1-ios-mac` = P1 with `main` (0.25.0, schema 17) merged in; the app builds with
Xcode 27.2 and runs in the iOS 27.2 simulator, and its UI test passes there (2026-11-19,
see Done). Not merged into `main` and not pushed. Before it merges: the hands-on desktop
sync check (P0 moved the desktop's sync loop into `crates/client`), and a CI run of
`ios.yml` on the mirror. No Apple developer account yet, so no real iPhone. P2 is under
way on `p2-ios-ui` (the mockups built in SwiftUI, entry below).

**iPhone: Settings and a dock of your choice** (2026-11-25, branch `p2-ios-ui`):
- Settings (the gear in Browse) chooses the tab bar's buttons, "the dock": Today, Inbox,
  Plan, Browse, Notes, All tasks, or any project (personal or team), in the user's order
  (drag), removed with the edit control, added from the lists below. `DockModel`
  (TaskMasterKit) keeps them in UserDefaults as JSON. Search stays the round button
  beside them.
- At most 4 beside Search: with a fifth, iOS 26 turns Search into a plain tab behind
  "More" (seen in the simulator). A saved dock that does not fit is trimmed on load.
  Browse cannot leave the dock: projects, tags, views, notes folders and Settings open
  from it. A pinned project that was deleted is not shown (it comes back if the project
  does); a button removed while open moves the app to the first one.
- A screen not in the dock opens on the current tab (`Route.screen`): links from
  notifications and widgets (Inbox, Today, day plan) and Today's Now card. `DockActions`
  in the environment gives the screens sync, settings and "open". Under UI tests the dock
  is the standard one (a fresh UserDefaults suite each launch): the tests tap Inbox and
  Today.
- Fixed in the simulator: the add rows and the dock rows shared ids, so a screen added to
  the dock kept its add row's look (no remove button or handle); the add rows have their
  own ids.
- Checks: TaskMasterKit 22 tests (new: the dock's order, limit, Browse, saved, trimmed); in
  the simulator, Settings → removed Inbox, added task-master; the tab bar followed at
  once; the Notes and project tabs open; Plan out of the dock opens on Today. Not run: the
  UI tests (they need the sync test server CI starts), the device.

**iPhone: detach a note's task, task picker rows, search order and filter** (2026-11-25,
branch `p2-ios-ui`):
- A note's task chip has a long-press menu (open the task, attach to another, detach), while
  reading and while writing; detaching was only in the ⋯ menu, while reading. VoiceOver gets
  a "Detach from the task" action. The detach icon was `link.badge.minus`, which does not
  exist; now `xmark.circle`.
- The note's task picker lists the Search tab's rows (status chip, project › epic, due date,
  estimate, tags, subtasks), picked as a whole: `TaskRowView`'s check is display-only when
  it has no toggle (`CheckMark`). Search shows the status chip too.
- Search order and filter (`SearchModel.order`, `hideClosed`): best match, status (in
  progress, to do, backlog, done, cancelled), due date (undated last), priority, newest;
  "Hide completed" leaves out done and cancelled. Ties keep the best match first. Kept in
  UserDefaults, shared by the Search tab and the task picker. A bar above the results
  (the search field covers the navigation bar while it is active, so a toolbar button was
  out of reach); with no open match, "Show completed".
- The core returns the 50 best matches and the phone sorts and filters those: with more than
  50 matches, open tasks past the 50th do not show when completed ones are hidden.
- Checks: TaskMasterKit 21 tests (new: order and filter, settings shared); in the simulator,
  Search sorted by due date with completed hidden, the picker with the same rows and
  settings, attach then long-press → detach while writing. Not run: UI tests, the device.

**iPhone: on a real iPhone, Xcode 27 settings, Enhanced Security** (2026-11-25, branch
`p2-ios-ui`):
- First run on a device: an iPhone 13 (iOS 26), signed with a free Apple ID (Personal
  Team). `TEAM=<team id> scripts/ios/device.sh [--free]` builds the XCFramework,
  generates the project, signs, installs and opens the app on the first connected iPhone
  with Developer Mode on. A Personal Team can have neither the App Group nor Enhanced
  Security ("Personal development teams … do not support the Enhanced Security
  capability"), so `--free` signs with no entitlements: data in Application Support
  (SharedStore's fallback), widgets and share extension without data, protections off,
  installs expire after 7 days. The team ID stays out of the repo.
- XcodeGen's presets were missing from every project generated on this Mac: started
  through the Nix profile symlink, XcodeGen looks for `../share/xcodegen` next to the
  symlink and only warns (`No "release config" settings found`). The project had 8
  project-level settings instead of 65: Debug built with `-O` and no `DEBUG`, and Xcode
  listed its "recommended settings" warnings. `scripts/ios/generate-project.sh` runs the
  real binary and fails if the presets are still missing; `ios.yml` uses it too (CI's
  Homebrew xcodegen was not affected).
- `project.yml`: `xcodeVersion: "27.2"` and what a new Xcode 27.2 project has beyond the
  presets (script sandboxing, string catalogs, asset symbols, C/C++ standards), found by
  comparing with a fresh Xcode template. Not taken over: the template's Swift language
  defaults (`SWIFT_DEFAULT_ACTOR_ISOLATION: MainActor`, approachable concurrency, member
  import visibility), which change semantics.
- Enhanced Security (security audit): `ENABLE_ENHANCED_SECURITY: YES` for the project,
  the hardened-process entitlements v2 on the app (hardened heap, read-only dyld,
  platform restrictions). Pointer authentication stays off (`ENABLE_POINTER_AUTHENTICATION:
  NO`): the XCFramework and TaskMasterKit are arm64 only. Hardware memory tagging not on
  (A19 and later). Pure Swift, so the C warning and analyzer settings do not apply.
- Swift warnings fixed: `PushAction` (Routes.swift) replaces the closure in the `push`
  environment value, equal per tab, so screens reading it are no longer redrawn whenever
  RootView makes a new closure; CaptureView's photo picker label reads a copy of
  `photoData` (it is a Sendable closure).
- App icon: the device showed a blank icon (the app had no asset catalog). `apps/ios/AppIcon.svg`
  is `assets/brand/logo.svg` with the tile filling the square (iOS masks the corners);
  `scripts/ios/generate-app-icon.sh` renders it with the Tauri CLI into
  `Assets.xcassets/AppIcon.appiconset` as one 1024 px PNG without alpha.
- `device.sh --free` signs with an empty entitlements file of its own
  (`apps/ios/build/Free.entitlements`). It first emptied the generated entitlements files,
  and the next simulator build, installed without the App Group, made the simulator delete
  the App Group container and the app's data with it. An empty `CODE_SIGN_ENTITLEMENTS`
  does not work: provisioning still reads the target's file.
- Checks: simulator and device builds with no Swift warnings; TaskMasterKit 20 tests on
  the iOS 27.2 simulator; the hardened app opens in the simulator, Browse → New note
  pushes and an untouched note is discarded on back; the icon on the simulator home screen; the app installed and opened on the iPhone 13 (free team, no entitlements).
  Not run: the UI tests, CI, Rust and desktop checks (no Rust or desktop change).
- Left: Xcode warns "All interface orientations must be supported unless the app requires
  full screen" (portrait only); decide between supporting landscape and resizing or
  `UIRequiresFullScreen`. A paid developer account is needed to run the App Group,
  widgets, share extension and Enhanced Security on a device.

**iPhone: the mockups built** (2026-11-24, branch `p2-ios-ui`, from `p2-ios-plumbing`):
the six screens of the mockups artifact (Today, Inbox, Project, Task detail, Capture, Day
plan; light and dark) in SwiftUI, in the clean look (ADR 039).
- Navigation: a `TabView` with Today, Inbox, Plan, Browse and a search tab; one
  `NavigationStack` per tab; capture is a bar over the tab bar
  (`tabViewBottomAccessory`) that opens the composer. The tab bar shrinks on scroll.
- `crates/mobile`: `TaskRow` gained `epic_id`/`epic_name`, `estimate_min`, `tags` and
  `created_at`; `preview_capture` reads a quick-capture line without adding it (tags,
  project and epic, each with whether it exists; priority; due date; warnings) and
  `capture_to(.., today)` adds it, optionally picked for today. Tests in `plumbing.rs`.
- `crates/mobile/examples/demo.rs`: fills a phone data folder with the mockups' data
  (three projects, two epics, a Today list with subtasks, two time blocks, five Inbox
  captures) for looking at the app in the simulator.
- TaskMasterKit: `CaptureModel` (the composer: live preview, Inbox or Today, add);
  `TaskListModel.setToday` and `setProject`; the board opens on its first column with cards.
- App views: `Theme.swift` (the ADR 039 colours, light and dark, plus chips, flow layout,
  date words), `TaskRowView` (one detail line, swipe Done / Today / Project, context
  menu), `TodayView` (overdue, today, the next block card, sync, undo), `InboxView`
  (filing), `BrowseView` and search, `ScopeView` (list with epic progress, or board one
  column at a time), `TaskDetailView` (field chips, markdown notes, subtasks, planned
  blocks, attachments, activity), `CaptureView` (marker chips as you type, photo, "More
  fields" opens the new task), `DayPlanView` (week strip, all-day row, timeline with
  overlap columns and the now line, drag a block by quarter hours, "N to plan").
  `TaskListView.swift` is gone.
- The composer files a task into any project: a project chip (Inbox or a personal
  project, indented by depth) next to the Today switch, from any tab. `capture_to` takes a
  `project_id` used only when the line names no `@Project` or `+epic:` (a typed one wins
  and the chip strikes through). The pick stays for the next line. "Added to <place>"
  names the project, or Today or Inbox.
- Notes on the phone (ADR 032; mockups: the Browse, Notes, Note, NoteEdit rows of the
  artifact). `crates/mobile/src/notes.rs`: `notes()` (folders, then notes by folder and
  rank, each with a plain-text snippet), `note(id)` (body, folder, attached task, the
  task and project links in the text with their current titles and stage, attachments),
  `task_notes` (attached first, then the ones linking to it), `search_notes`,
  `create_note`/`edit_note`/`delete_note`, folders (create, rename, delete) and
  `attach_note_file`. Kit: `NotesModel` (groups, search, writes) and `NoteModel` (typing
  saves after 0.7 s, one undo step per save; `[[` matches; checklist ticks; photos;
  `isUntouched`), `NoteText` (link and checklist edits, tested). App: Browse → Notes (All
  notes, each folder, New note), `NotesView` (folders with a ⋯ menu, swipe delete, Move
  to, search), `NoteView` (reader: headings, lists, ticking checklists, quotes, code,
  embedded photos, links shown as ○/✓ chips that open the task or project; editor: title,
  markdown text, a keyboard bar with heading, bold, list, checklist, `[[` link, photo;
  task matches float above the bar). A new note left as it was made is thrown away. The
  task page gained a Notes section (its notes and New note, titled like the task and
  attached to it); its description is now called "Description".
- New projects: `create_project` (name, colour, optionally inside a top-level project;
  goes at the end; one level deep, as on the desktop). `NewProjectView` (name, the
  desktop's ten colours, "Inside"), from Browse → Projects → New project (opens the new
  project) and from the composer's project menu → "New project…" (files the line into it).
- Looked at in the iPhone 18 Pro simulator with the demo data, light and dark: every
  screen, swipe filing, the priority menu, capture with markers, search, planning a task
  from "To plan". Fixed on the way: the timeline opened at midnight, the now line ran off
  the screen, "To plan" rows could not be tapped (and the editor opened under the closing
  sheet), the board opened on an empty Backlog, the composer said "Added to Inbox" for a
  task with a project, search did not focus its field, Browse was black in dark mode.
  Notes and projects, looked at the same way: a folder, a note typed and saved, a `[[`
  link picked (the matches were under the keyboard bar at first), Done, a checklist
  ticked, the link opening the task, the task's Notes and New note, a project made from
  Browse (inside Home) and from the composer. Fixed: the notes list was black in dark
  mode; an untouched note made from a task was kept. The simulator's typed text comes
  out through the French layout (`[` becomes `^`), so `[[` went in by the bar's link button.
  Checks after notes and projects: fmt, clippy (`-D warnings`, all targets), `cargo test
  --workspace` (485 passed, 8 ignored), TaskMasterKit (20 on the iOS 27.2 simulator), the
  three UI tests against the seeded server. No desktop code changed, so biome and `pnpm
  test` were not rerun. Not done: a photo added to a note in the simulator, CI.
- UI test: `WalkingSkeletonTests` goes through the Inbox tab and the composer now; it
  passes locally against a seeded server on :8787 (the `ios.yml` steps), as do the two
  intents tests.
- Checks: fmt, clippy (`-D warnings`, all targets), `cargo test --workspace` (481
  passed, 8 ignored), biome, `pnpm test` (746 passed, 2 skipped), TaskMasterKit on the
  iOS 27.2 simulator, the UI tests above. Not done: a CI run, a real iPhone, VoiceOver and Dynamic Type passes.
  In the simulator a first tap on the tab bar after a sheet or a scroll is sometimes
  dropped; not seen to be the app's.

**iPhone: `main` 0.30.1 merged** (2026-11-24, branch `p2-ios-plumbing`): CalDAV (ADR 037),
meeting show-as (ADR 038), the clean look (ADR 039), Settings → MCP and the team
assignee/@mention work came in. `main` had taken ADR 036 for Windows code signing, so the
iPhone ADR is now **ADR 040** (`docs/adr/040-ios-app.md`, every reference renamed).
Conflicts: `crates/client` modules and dependencies (both sides kept), the desktop's
`config.rs` (`CaldavConfig` kept, `SyncAccount` from the engine). The phone's calendar
tests gained `caldav`, `show_as` and `private`; the phone does not show an event's
show-as or privacy yet. Checks: fmt, clippy (`-D warnings`, all targets), `cargo test
--workspace` (479 passed, 8 ignored), biome, typecheck, `pnpm test` (746 passed, 2
skipped), Swift bindings, XCFramework, TaskMasterKit (16 on the iOS 27.2 simulator), the
app with its extensions built for the simulator. Not run: the UI tests, CI. Next: the UI.

**iPhone: `main` 0.28.2 merged, devenv fixed** (2026-11-22, branch `p2-ios-plumbing`):
- Merge: team spaces (ADR 033) came in on top of the shared sync engine. The desktop's
  team round now runs through new engine hooks with defaults the phone ignores:
  `Host::after_round` (the desktop syncs the team space there), `Host::pending_elsewhere`
  (the team outbox in `pending`), `Engine::set_team` (the status's `team`) and
  `Engine::watch_team` (the team's event stream; an announcement during a round makes the
  round go again, as for the personal space). A failure opening the team space now shows
  as the round's error (on `main` the next line cleared it). `sync_with`, `download` and
  `fetch_file` lock a `Replica`. `crates/mobile` gained `note_id`, `show_closed_lanes`,
  `roadmap` and `ServerInfo.team` where it builds those.
- The iPhone ADR was ADR 036 then; it is **ADR 040** since `main` took 036 (Windows signing) to 039.
- devenv on macOS: no Nix C compiler left in the shell. `languages.c` is off, the stdenv
  is `stdenvNoCC`, and `enterShell` drops the clang wrapper and cctools (propagated by the
  rust-overlay toolchain) from PATH, so `cc`, `clang`, `ld` and `ar` are Xcode's and
  `NIX_CFLAGS_COMPILE`/`NIX_LDFLAGS` are gone. `xcodebuild` now works in the shell as is
  (test-kit.sh's `env -i` is no longer needed, kept as harmless). A new worktree needs
  `direnv allow` once; agent sessions get the main checkout's shell via the SessionStart hook.
- Checks, all in this worktree's devenv shell with no overrides: fmt, clippy
  (`-D warnings`, all targets), `cargo test --workspace` (435 passed, 8 ignored; whisper.cpp
  and the other C code rebuilt with Xcode's clang), bindings unchanged, biome, typecheck,
  `pnpm test` (712 passed, 2 skipped), Swift bindings, simulator XCFramework, TaskMasterKit
  (14 on the iOS 27.2 simulator), the app with both extensions built for the simulator.
  Not run: the UI tests (they need a seeded server), CI.
- **Still to check by hand before merging into `main`**: desktop sync in the real app (now
  including the team space, which moved onto the engine in this merge).
- Backlog tasks in task-master under "Native Iphone App port": more widgets, Action button
  and Control Center actions, OIDC against the real provider.

**iPhone: team spaces on the phone** (2026-11-22, branch `p2-ios-plumbing`; ADR 040
addendum): a member's phone syncs the team space beside its own.
- `crates/mobile/src/team.rs`: the team `Store` in `team/` (database, attachments,
  `member.json`), opened from `/info` after each personal round (`Host::after_round`),
  reopened offline at start, closed and deleted when the token is no longer a member's (or
  the member was removed: a refused team round). `Engine::watch_team` follows its stream.
- Reads and writes go through `Spaces` (`Inner::with_spaces`, `data`, `execute`): one
  merged snapshot as the desktop's store makes it, writes routed by the rows they name,
  one undo history. `create_tag` takes `for_task_id` (a team task gets a team tag);
  `TaskEdit::Assignee`; team tasks take the team's statuses in `set_done` and on team
  boards. Rows, projects, epics and tags carry `team`; rows the assignee's name;
  `Navigation.team` (`TeamNav`: name, members, statuses); `SyncStatus.team_name` and
  `team_member`. Team attachments: the team's folder, fetched from `/team/blobs`.
- Core: `ViewOptions::team_tasks` keeps team tasks out of the Inbox (test
  `team_tasks_stay_out_of_the_inbox`). Client: `Replica for Mutex<Option<Store>>` (a
  space that may close mid-round), now also the desktop's team round.
- Reminders: a team task's due date reminds its assignee only; blocks always remind.
- Swift: `NavigationModel.team`, `projects/tags/epics/statuses(team:)`, `createTag(_:for:)`,
  `TaskDetailModel.setAssignee`; stand-in UI: a Team section in Browse, an Assignee picker
  and space-limited pickers in the detail, `@name` on rows, the team on the sync screen.
- Tests: `crates/mobile/tests/team.rs` against a real team server (Ada's phone, Bob's
  desktop copy): both spaces listed, the Inbox without team tasks, navigation and board,
  reminders, done/today/tag/new task landing in the team space (Today pick stays
  personal), undo across spaces, reassignment both ways, the event stream with the
  background loops, offline reopen, a no-member token closing and deleting the copy.
  Kit: `withoutATeamEveryPickerIsPersonal`.
- Not done: capture's `@project` names resolve in the personal space only (as on the
  desktop); no team notes, comments or the Team overview page on the phone; sharing a
  personal project to the team stays a desktop action.

**iPhone: calendar events in the day plan** (2026-11-22, branch `p2-ios-plumbing`):
- `crates/mobile/src/calendar.rs`. Events are not ops (ADR 014): when the server runs the
  calendar sync, the phone fetches two days back to fifteen ahead from `/calendar/status`
  and `/calendar/events` after a round (`after_round`, at most every 5 minutes) or on
  `refresh_calendar` (the day plan opening, pull to refresh), and keeps them in
  `calendar.json` beside the database: the day plan reads them offline and never waits on
  the network. A failed fetch keeps the last good events and shows in
  `CalendarInfo.last_error`, not as the round's error.
- `day_events(date, day)`: events on the phone's local day (timed ones overlapping it,
  all-day ones with the exclusive end), all-day first, with the calendar's name and
  color. `CalendarInfo.availability`: `Available`, `NotConnected` (server runner without an
  account), `OnDesktop` (a desktop runs it), `Unsupported` (older server), `Unknown`.
  Disconnecting forgets the copy. `serde` (derive) added to `crates/mobile`, as every
  other crate has it.
- Swift: `DayPlanModel.events`, `.calendar`, `refreshCalendar()`; the day plan lists the
  events above the blocks (time, location, calendar, a link) and says why there are none.
- Tests: `crates/mobile/tests/calendar.rs` (a server running the sync against the fake
  Google of the core's tests: fetched by a round, the right days, kept after a restart,
  gone when a desktop takes the sync back, forgotten on disconnect); unit tests for the
  dates, the window and local days; kit `withoutAServerTheDayPlanHasNoEvents`.

Plumbing left on the phone (no design work in it):
- Notes (ADR 032): read and edit pages and folders, notes linked to a task, note search.
- Meetings (Scribe, ADR 025): read meetings and their notes and transcripts (recording on
  the phone is a separate decision).
- Calendar events when a desktop runs the calendar sync (always for classic Outlook): they
  stay on that desktop. Getting them to the phone needs the desktop to upload its
  `calendar_events` to the server (a new route): an architecture change, to propose first.
- The token in the Keychain (shared through the App Group), not `account.json`.
- Camera capture (only the photo picker today), shake to undo.
- CI: `ios.yml` on `macos-26`/Xcode 26 has never built the widget and share extensions;
  the kit's Linux build with `SharedStore`.
- Checks by hand: reminders firing, background refresh (simulate from the debugger),
  the capture field losing a first word.

**iPhone: P4 finished and P5's system parts** (2026-11-20, branch `p2-ios-plumbing`, `main`
merged in first, with the devenv fix): stand-in looks, as below.
- Background app refresh (`BGAppRefreshTask` `space.solarnexus.taskmaster.sync`, scheduled
  15 min out on going to the background; `Session.refreshInBackground` syncs then
  checkpoints, and the reminders are rescheduled); a tapped reminder opens its task (app
  delegate set before launch ends; reminders also show while the app is open).
- `taskmaster://` links (`AppLink`: `task/<id>`, `inbox`, `today`, `day`; the sign-in
  callback is not a place) routed by a `Router` the root view follows.
- The data folder moved into the App Group `group.space.solarnexus.taskmaster`
  (`SharedStore`: one `Core` per process; Application Support data moves in once; an
  unsigned build without the group stays in Application Support). Entitlements on the app
  and both extensions; a device build needs the group registered with the developer
  account.
- App Intents in `apps/ios/Shared` (compiled into the app and the widgets): `AddTaskIntent`
  (capture line), `CompleteTaskIntent` over `TaskEntity` (string query: search; suggested:
  Today), `ShowTodayIntent` (opens `taskmaster://today`); `TaskMasterShortcuts` phrases.
  Intent type names, the entity and phrases are a public contract for saved shortcuts.
- Widget extension `TaskMasterWidgets`: Today's open tasks (small, medium, large, lock
  screen) with a checkbox per task that runs `CompleteTaskIntent` in the widget's process;
  reloads after midnight and whenever the app's data changes.
- Share extension `TaskMasterShare`: a link, text or images into the Inbox (title editable,
  link in the description, images attached).
- Spotlight: open tasks indexed (title, project, due date), rebuilt 3 s after changes; a
  result opens its task.

Tests: TaskMasterKit `SystemTests` (links, the one-time move, a background round; 14 kit
tests pass on the simulator); UI test `IntentsTests` with AppIntentsTesting (iOS 27, out of
process: add, find, complete; Show Today), compiled only where the SDK has it; the P1 UI
test still passes against a seeded local server. By hand in the simulator: the data moved
into the group container, both links, the share sheet from Safari (the app showed the task
on return), the widget (added from the gallery; its checkbox completed a task without
opening the app), Spotlight (found a task and opened it). Rust unchanged here: clippy and
`cargo test --workspace` (354) pass after the merge with no workaround (one
`cargo clean -p whisper-rs-sys` for the stale folder). Not checked: the kit's Linux build
in CI (`SharedStore.groupContainer` is nil there), CI's `macos-26` Xcode with the
extensions, notifications actually firing, background refresh being granted (simulate
from Xcode's debugger with `_simulateLaunchForTaskWithIdentifier`), camera capture.

**iPhone plumbing, P2–P6 without the design** (2026-11-20, branch `p2-ios-plumbing` on top
of `p1-ios-mac`; not merged, docs/ios-plan.md): the user asked for every function now and
form and UI later, so the plan's "mockups before SwiftUI" step is postponed, not dropped.
Rust (`crates/mobile`, new modules `browse`, `edit`, `plan`, `account`):
- reads: `navigation` (counts for Inbox, Today and overdue; projects in tree order with
  their epics; tags; saved views; statuses), `Scope::View` (a saved view's own spec),
  `board` (one column per status, cancelled left out, lanes merged), `task` (detail:
  fields, parent, subtasks, tags, waits-on, attachments with `on_device`, time blocks),
  `activity`, `search`;
- edits, each one undo: `edit_task` (`TaskEdit`: title, description, priority, due date,
  today, estimate, project, epic, status), `set_tags` (the set, diffed), `create_tag`
  (finds a same-named one), `add_task` (`NewTaskInput`; a subtask takes its parent's
  project and epic), `move_task` (`Placement`: between neighbours, into a status),
  `set_parent`, `delete_task`, `redo`, `undo_state`;
- the day: `day_blocks` (a local day from `Day.utc_offset_min`), `schedule`, `move_block`,
  `set_block_outcome`, `unschedule`; `reminders(from, to, due_minute)` for local
  notifications (open own tasks' due dates, planned blocks; stable keys);
- `attach_file`, `attachment`, `fetch_attachment` (on demand), `remove_attachment`;
  `sign_in` → `SignIn` (`page`, `finish(redirect_url)`) for OIDC with the system sheet;
  `suspend` (new `Store::checkpoint`, WAL truncated) and `resume`
  (`refresh_external_changes` + a sync kick);
- `SyncStatus.update` (`App` or `Server`): the client's `Error::Schema` now carries the
  server's version and the engine keeps it (`server_schema`, not sent to the desktop UI).

Swift: `TaskMasterKit` gains `NavigationModel`, `BoardModel` (and `placement(of:at:in:)` for
`onMove`), `TaskDetailModel`, `SearchModel`, `DayPlanModel`, `ReminderPlanner`, sign-in and
`updateMessage` on `SyncModel`, `suspend`/`resume` on `Session`. App: stand-in screens
(Browse with search, a scope as list or one-column board, task detail with every field,
subtasks, photos and files with Quick Look, the day plan), reminders scheduled through
`UNUserNotificationCenter` as a diff, suspend/resume on scene phase, sign-in through
`webAuthenticationSession` (scheme `taskmaster`). The P1 home screen and its UI test are
unchanged. Tests: core `checkpoint_empties_the_write_ahead_log`; mobile `tests/plumbing.rs`
(6), `app.rs` `attachments_come_down_when_opened`,
`a_newer_server_asks_for_an_app_update_and_the_phone_keeps_working` (a real server behind
a stand-in `/info`), unit tests for dates and the update side; Swift `PlumbingTests` (7,
all 11 kit tests pass on the iOS 27.2 simulator). Tried in the simulator: capture, detail
edits, subtask, plan an hour, Browse counts and tag, day plan, the notification prompt.
Checks: fmt, clippy (`-D warnings`, all targets), `cargo test --workspace` (354 passed, 8
ignored), biome, typecheck, `pnpm test` (600 passed, 2 skipped), TaskMasterKit (11) on the
simulator, and the P1 UI test against a local seeded server (the server then had the
phone's task). `cargo test` needed the desktop workaround from "devenv on macOS, a clean build
of the desktop fails" under Done (`CC=/usr/bin/clang CXX=/usr/bin/clang++ CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER=/usr/bin/clang`)
and a stale whisper-rs-sys build folder removed (its CMakeCache had
`WHISPER_BUILD_TESTS=ON`, so CMake looked for a `tests` folder the crate does not ship).
Not done: OIDC sign-in against a real provider (needs the redirect registered in
Authelia), notifications firing, the camera, App Group and extensions (P5). Seen in the
simulator: the first word of a second capture typed right after submitting can be lost
(the field takes focus again a moment later); check by hand on a device.

**Release 0.30.1** (2026-11-24, on `main`, tag `v0.30.1`; notes
`docs/releases/0.30.1.md`): the quick-capture Shift+Enter fix for Windows (below) and the
notes tree's typed drag handlers (`pnpm typecheck` had failed with TS7006 on `main`).
**Schema 23**, unchanged. 0.30.0's release run published everything; only its `aur` job
failed, at the publish step, as designed.

**Quick capture Shift+Enter on Windows** (2026-11-24, branch `settings-mcp`, merged to
`main`): Shift+Enter saved the task but the window closed instead of growing into the
editor (since 0.26.0). On Windows Tauri reports the WebView2 control's focus changes as the
window's blur, and since 2cd79a0 (macOS cursor fix) the editor opens only after the window
has grown, so a blur during `expand` (resize, `webview.setFocus` → `MoveFocus`) took the
not-editing path and hid the window. `CaptureWindow` now ignores blur while growing
(`growing` ref, cleared on hide and on the next opening). Tests in `captureWindow.test.tsx`
(the new one fails without the fix). Cause found by reading tauri-runtime-wry 2.12.3 and
wry 0.57.1, not reproduced on a Windows machine.

**Release 0.30.0** (2026-11-24, on `main`, tag `v0.30.0`; notes
`docs/releases/0.30.0.md`). Merged on a detached worktree off `origin/main`: `settings-mcp`
(committed from the main checkout) and `team-page-new-task` (which holds `team-local-sim`).
The iPhone branches stay out. Conflicts: `progress.md`; `MarkdownView.tsx` (both added a
remark plugin: now gfm, breaks, then mentions). `cargo fmt` reformatted the team branch's `crates/core/src/query.rs` (its notice query). `remarkBreaks.test.tsx` renders inside a
`StoreProvider`, since `MarkdownView` now reads the team's members. Checks on the merged tree: `cargo fmt --check`, clippy `-D warnings`, `cargo test --workspace --locked` (451 passed), bindings unchanged, `pnpm biome ci .`, typecheck, `pnpm test` (694 passed, 2 skipped). **Schema 23**, unchanged.

**Line returns in markdown** (2026-11-24, branch `settings-mcp`): a single
line return in a note, task description or agent summary now renders as a line break.
`MarkdownView` runs a small in-house remark plugin (`task-detail/remarkBreaks.ts`, no new
dependency) that turns the newlines in text nodes into `break` nodes; code blocks and
inline code keep theirs. Tests in `remarkBreaks.test.tsx`.

**Settings → MCP** (2026-11-24, branch `settings-mcp`). A new settings category walks
through adding `task-master-mcp` to the user's own Claude (docs/mcp.md): `mcp_setup` (agents/mod.rs, pure `mcp_setup_for`
tested) reports the OS, the binary next to the app's executable, its `/mnt/c/…` form on
Windows and whether the app is an AppImage (path only lives while it runs). The page
(`McpSettings.tsx`, builders in `mcpSetup.ts`) offers Claude Code, Claude Code in WSL
(Windows), Claude Desktop (macOS, Windows) and claude.ai (sync server URL + `/mcp`), with
the path quoted per shell, `--scope user` and `--no-edit-user-tasks` as switches; it
starts from Settings → Agents (WSL runtime, edit switch). Docs fix: the standalone server
never read "Let agents edit my tasks", only `--no-edit-user-tasks`. Not tried in the
running app yet.

**Release 0.29.0** (2026-11-24, on `main`, tag `v0.29.0`; notes
`docs/releases/0.29.0.md`). Releases are tags only, named `vX.Y.Z`, with no release
branch (the merges were made on a short-lived `release-0.29.0`, since deleted). Merged:
`clean-look` (ADR 039, renumbered from 037),
`caldav-calendar` (ADR 037), `calendar-meeting-types` (ADR 038), `outlook-duplicate-events`,
`windows-code-signing` (ADR 036, committed from the main checkout) and `epics-by-project`
(already on `main`). The iPhone branches stay out; `homepage-infra-tile-order` is stale
(its fixes reached `main` in other commits). Conflicts: `progress.md`; two new tests at the
end of `crates/core/tests/calendar_sync.rs`; the desktop's Google sync (CalDAV's
`lease_guard` with the account name `sync_once` now takes; CalDAV logs as "CalDAV").
Integration: CalDAV's `RemoteEvent`s report no show-as or privacy (`None`: a meeting is
left as it is), and its ICS writer follows `EventBody.show_as` (TRANSP, `STATUS:TENTATIVE`)
and `private` (`CLASS:PUBLIC` only when a meeting is visible); test
`writes_a_meetings_show_as_and_privacy`. `site/code-signing.html` takes the new logo and
theme colors. Checks on the merged tree: `cargo fmt --check`, clippy `-D warnings`,
`cargo test --workspace --locked` (449 passed), bindings unchanged, `pnpm biome ci .`,
typecheck, `pnpm test` (674 passed, 2 skipped). **Schema 23**. Later: read TRANSP, STATUS
and CLASS back from CalDAV so a meeting follows edits made there.

**Assignee in the side panel, @mention picker, mentions everywhere** (2026-11-24, branch
`team-page-new-task`). The task side panel now has an Assignee field on team tasks (only the
full page had the pill) and offers only projects of the task's own space. Typing `@` in a
comment, a task description, a note or meeting notes lists the team's members
(`components/MentionMenu.tsx`: arrows, Enter/Tab picks, Esc closes; CodeMirror through a
highest-precedence keymap and an update listener; `lib/mentions.ts` holds the pure parts).
Rendered markdown sets `@Name` apart (`remarkMentions`, `.tm-mention`). Core: notices now
cover mentions newly written in a team task's description, a team note's body and an edited
comment (not just new comments): only when the op's inverse did not mention them already;
`Notice.task_id` is optional and `note_id` is new; the Team page's "For you" opens notes.
Mentions in personal tasks and notes are only highlighted (teammates cannot see them).
Tests: core `comments.rs` (+1), `lib/mentions.test.ts` (new), `team.test.tsx` (+2, and note
notices). Checks: clippy, cargo test, biome ci, typecheck, `pnpm test` (682 passed, 2
skipped). The CodeMirror picker has no automated test; **not clicked through live**.

**New task from the Team page** (2026-11-24, branch `team-page-new-task`, on top of
`team-local-sim`). Each member column on the Team page has a "+" (New task for Ada / for
you, New unassigned task): a title field and a Team project picker (Team inbox or a team
project, kept across columns while the page is open). Enter creates the task in the team
space, assigned to that member (`createTask` takes `assignee_id` and `space`, and picks the
team's statuses for a team task; reporter is the current member); Escape or leaving it
empty closes it. `mutate` with space `team` now marks the optimistic rows as the team's at
once, so a new team-inbox task or team project no longer shows as personal until the core
answers. Test: `team.test.tsx` (+1). Checks: biome ci, typecheck, `pnpm test` (675 passed,
2 skipped); no Rust changed. Rebuilt into the sim apps; **not yet clicked through live**.

**Team simulation on one machine** (2026-11-24, branch `team-local-sim`). Collaboration
(ADR 033, team spaces T1–T5) has been on `main` since 0.28.0; this adds a way to try it
without a second machine. `scripts/team-sim/run.sh`: `server` runs a `TM_TEAM=on` server on
`127.0.0.1:8787` (data in `target/team-sim`) with users Alice and Bob and a sync token each;
`apps` builds two debug bundles with identifiers `space.solarnexus.taskmaster.teamsim.alice`
and `.bob` (their own config and database) and writes each a `config.json` already joined to
that server; `open` starts both (the binaries: `open -n` on the fresh ad-hoc bundle returned
0 without starting it); `status`, `cli …` (the server CLI on the sim data) and `reset`.
docs/server.md section 7a describes it. Tried on macOS: the 8 server team tests pass;
both apps start, read `/info.team`, open their team copy (`team/member.json` names Alice
and Bob) and pull the two members. **Not yet tried by clicking**: a team project made by
Alice showing at Bob, assignees, comments and mentions, Share to team, `cli user remove Bob`.

**Meeting show-as and privacy** (2026-11-24, branch `calendar-meeting-types`; ADR 038).
A meeting now has Outlook's "Show as" (busy, tentative, free) and private/visible,
picked on the meeting page ("Shows as" row under the links). Migration 23 adds
`meetings.show_as` (default busy) and `meetings.private` (default 1: what the Outlook
push already forced), plus the same two columns on `calendar_events`. The push sends them
(Google: transparency, `status: tentative`, visibility private/default; Outlook:
BusyStatus, Sensitivity), edits made in the calendar follow back to the meeting like
moves, and every linked meeting is pushed once after the upgrade (new fingerprint).
Blocks, plans and deadlines are unchanged (busy/free, provider's privacy). Shown events
carry theirs (Google reads the user's own "maybe"/"declined" first); the calendar draws
tentative items with a broken edge, free ones lighter, private ones with a padlock (new
`lock` glyph). MCP: `list_meetings`/`get_calendar` mark tentative and free items,
`get_meeting` has "Shows as". **Schema 23**: update the sync server with the desktops.
**Not tried**: the Outlook COM half (`outlook.rs` builds on Windows only; CI's Windows
job is its compile check) and the real Google API round trip. CalDAV (ADR 037, unmerged
`caldav-calendar`) will need the new `EventBody`/`RemoteEvent` fields when it lands.

**Clean by default** (2026-11-24, branch `clean-look`; ADR 039). The app now opens in the
clean light theme. Settings → Appearance: Light, Dark, Follow the system, and an
"Illuminated manuscript" checkbox for the medieval look (Parchment in light mode, the
candlelit dark theme in dark mode; weathering and paper sounds show only with it).
`lib/theme.ts` keeps the mode (`task-master.appearance`) and the look
(`task-master.medieval`) apart and reads the old `task-master.theme` (`light`, i.e.
Parchment, keeps the medieval look; `dark` becomes clean dark). New clean dark palette
(`:root.clean.dark`: `#191919` canvas, `#e8e7e4` ink, accent `#3b91ea`), dark menu shadow.
Roadmap images: `ImageTheme::CleanDark` (`clean_dark`, also on the server), bindings
regenerated. New logo `assets/brand/logo.svg` (the zen-stone stack as three pills, the top
one ticked in blue), native icons regenerated from it, `logo-clean.svg` removed. README:
logo and plain title, clean screenshots (`docs/images/*.png`, the old WebPs removed). Site
(`site/`): clean palette, system sans, light/dark by the visitor's setting, a board
screenshot, the new icon. Showcase: `?theme=dark`, `&medieval`. Checked in the browser
showcase (clean light and dark: Today, board, Calendar, Roadmap, Lineage, Settings and the
medieval toggle) and the site in both schemes. Not tried in the Tauri app or on Windows;
the quick-capture window follows the same classes. The GitHub repository's description and
social preview are set on GitHub, not here.

**Epics by project** (2026-11-24, branch `epics-by-project`): an epic with a home
project is offered only for that project's tasks (and its area's: an area's epic goes to
the projects inside it, a project's epic to its area); loose epics go anywhere, and Inbox
tasks see every epic. Applied in the task detail (pills and side panel), the meeting's
links, the bulk bar (when the picked tasks share a project) and the view's Epic filter
(the picked projects, else the view's project). The task's or meeting's own epic stays
listed. The sidebar's Epics section lists loose epics first, then a folder per home
project (sidebar order, archived projects last), folded per machine
(`task-master.sidebar-sections`, `epics:<project id>`), with New epic in that project on
hover (`createEpic` takes a project). Helpers and tests in `lib/epics.ts`. Capture's
`+epic:Name` still matches across projects. Checks: `tsc`, `pnpm biome check`, `pnpm test`
(667 passed); no Rust changed, so clippy and `cargo test` were not run. Seen in the
showcase: the folder folds and stays folded; a Home task's Epic menu offers only None.

**Outlook: blocks came back as events** (2026-11-23, branch `outlook-duplicate-events`):
reported from the Windows PC: a task dragged onto the calendar reached Outlook as a block,
then showed a second time as an Outlook event. With the main calendar as the target, the
engine leaves out the events pushed from here by their key, but the Outlook provider's
`events_between` took the key from the EntryIDs listed by `changes` and `save` (an exact
string match; Outlook may spell one item's EntryID differently, and the token saved before
the push leaves new blocks to the DASL listing). Now `read` gets the key on each item
(`PropertyAccessor`), the listed EntryIDs only standing in when that fails, and the
engine also leaves out events linked in `calendar_links`. `SyncReport.hidden` counts
them; every sync appends one line (counts and errors, no titles) to `calendar.log` in the
data folder (512 KB, then `calendar.log.1`), since stderr is lost in a Windows release
build. Tests: core `a_pushed_event_listed_without_its_key_does_not_come_back_as_an_event`
(fails without the link check), desktop log line and rollover. Checks: `cargo fmt
--check`, clippy `-D warnings`, `cargo test --workspace --locked` (416 passed, 8 ignored),
bindings regenerated (`SyncReport` splits in two: `hidden` defaults when an older sync
server sends a report), `pnpm biome ci .`, typecheck, `pnpm test` (662 passed, 2
skipped). The COM change compiles
only on Windows (CI's `native` job); **not yet tried against Outlook**: drag a task onto
the calendar, wait for two syncs, no second copy; `calendar.log` shows "N pushed events
hidden".

**CalDAV calendar: iCloud, Fastmail, Nextcloud** (2026-11-24, branch `caldav-calendar`;
ADR 037, docs/caldav.md). A third calendar account beside Google and Outlook, one at a
time. `crates/client/src/ical/`: an iCalendar reader (unfolding, parameters, escapes,
components), recurrence expansion (`rrule` 0.14 for RRULE; UNTIL, RDATE, EXDATE,
RECURRENCE-ID overrides, cancelled instances, all-day, DURATION in our code), time zones
by IANA name, Windows name (CLDR table), vendor prefix, `X-LIC-LOCATION`, else the
VTIMEZONE's standard offset; a writer for the pushed VEVENT (`X-TASKMASTER-KEY`).
`crates/client/src/caldav.rs`: discovery (URL or `/.well-known/caldav` → principal →
home), calendars (VTODO lists out, read-only ones not owned, first writable one primary),
`sync-collection` with an `etags:` fallback token for servers without it, multiget,
`calendar-query` + local expansion, PUT with `If-None-Match`/`If-Match` (a 412 re-reads
the ETag and retries once), redirects followed by the provider, the password sent only
to the configured domain. `updated` comes from a strictly increasing clock (CalDAV has no
reliable change time; a same-millisecond pull was skipped, found by a flaky test). Desktop:
`caldav_connect`/`caldav_disconnect`, `config.json` `caldav` (URL, user, home, runner),
password in the OS keychain (`keyring` 4.2, `src-tauri/src/keychain.rs`; pure Rust on
Linux). Server: `RunnerRequest`/`RunnerTransfer`/`RunnerStatus` carry an optional `caldav`;
the worker runs a CalDAV account like Google and saves a home found again. UI: Settings →
Calendar → "iCloud & CalDAV" (presets, app-password steps, `CaldavConnect.tsx`). Tests:
`crates/client/tests/caldav.rs` (8, against an in-memory CalDAV server, alone and under
the engine), ICS unit and snapshot tests (iCloud/Google/Outlook-shaped fixtures), server
`a_caldav_account_moves_to_the_server_and_back_with_its_password`, settings component
tests (2). Checks: `cargo clippy --workspace --all-targets -D warnings`, `cargo test
--workspace` (437 passed), `cargo fmt --check`, `pnpm biome ci .`, `pnpm test` (664
passed). **Not tried against a real server**: connect iCloud from the app (and from the
server runner), check that an edit on the iPhone comes back. The .ics feed task can now
reuse `ical::parse/events/expand`.

**Windows code signing** (2026-11-22, branch `windows-code-signing`; ADR 036). On a
managed Windows PC, Defender can block and remove the unsigned setup `.exe`, then the app's
own `taskmaster-desktop.exe` copied over by hand. The release's Windows job now builds in
steps (`tauri build --no-bundle`, SignPath signs both executables, `tauri bundle`,
SignPath signs the setup and the MSI, `tauri signer sign --app-version` redoes the update
signatures, `Get-AuthenticodeSignature` checks them). tauri-action only uploads them
(`tauriScript: node scripts/windows-prebuilt.mjs`). It stays off, and builds unsigned,
until the `SIGNPATH_*` variables exist: **the project still has to apply to SignPath
Foundation** (docs/release.md, setup step 5). `task-master-mcp.exe` now carries a version
resource (`crates/mcp/build.rs`, `tauri-winres` 0.3.7, already in the tree), and CI's
Windows job builds it. Artifact configurations in `packaging/signpath/`, policy page
`site/code-signing.html` (footer and README link). Checks: actionlint, `cargo fmt
--check`, clippy `-D warnings`, `cargo test --workspace` (413 passed), `pnpm biome ci .`,
`pnpm test` (661 passed; `LineagePage.test.tsx` failed once under load, passes alone).
**Not run on Windows yet**: the split build, `tauri bundle` and the MCP resource are only
proven by CI's Windows job and the first release run. The MSI's `subject`/`author`
restriction in `installers.xml` assumes WiX's defaults (product name, manufacturer
`solarnexus`); if SignPath rejects the MSI, fix it there.

**Release 0.28.2** (2026-11-22, on `main`; notes `docs/releases/0.28.2.md`): 0.28.1's fix
was not enough and its release failed the same way. rust-cache's cleanup
(`cleanTargetDir`, v2.9.2) deletes every _file_ under `target/sherpa-onnx-prebuilt` but
keeps the folders, so the folder 0.28.1's step tested survived, and sherpa-onnx-sys's
build script, which only checks that `…-static-lib/lib/` is a directory, never downloads
again. The step now looks for the library file (`*sherpa-onnx-c-api*`) and, without it,
removes the folder as well as the crate's `build/` and `.fingerprint/` entries.
Reproduced locally (files deleted, folders kept, build script re-run: the exact CI error),
then the new step fixed it and was a no-op with the library present. Tested on CI before
tagging: `fix-release-sherpa-cache-2` passed check (Rust tests, Tauri build) and both
native jobs. Server images `v0.28.0` and `v0.28.1` were published from the unbuilt tags
(same code).

**Release 0.28.1** (2026-11-22, on `main`; notes `docs/releases/0.28.1.md`): 0.28.0 was
tagged but never built: the release's Linux check job (and `roadmap-server-image`'s CI
the day before) failed in `cargo test` with "could not find native static library
`sherpa-onnx-c-api`". rust-cache restores sherpa-onnx-sys's build-script output, a link
path into `target/sherpa-onnx-prebuilt`, but not the libraries downloaded there; when the
crate recompiles without re-running the script (here after this release's dependency changes), the
link fails. The native jobs had dodged it with a new cache key (`native-v2`). Now every
job with rust-cache (ci `check` and `native`, release `build`) removes sherpa-onnx-sys's
`build/` and `.fingerprint/` entries when that folder is missing, so the script downloads
again. Tried locally: folder moved away, step run, `cargo check -p taskmaster-desktop`
re-ran the script and restored `libsherpa-onnx-c-api.a`. The `v0.28.0` server image was
published anyway (same code). Otherwise the same release as 0.28.0.

**Release 0.28.0** (2026-11-22, on `main`; notes `docs/releases/0.28.0.md`): team spaces
T1–T5 (`t5-comments`, with `team-spaces-adr`), roadmap images (`roadmap-server-image`, with
`roadmap-export-image`), `worktree-roadmap-dblclick-epic`, `gantt-remove-item`,
`notes-sidebar-order` and `macos-display-name`, integrated on `release-0.28.0`. The iPhone
branches (`p1-ios-mac`, `p2-ios-plumbing`) stay out. Conflicts: imports and exports in
core, desktop and server (`authorize_any` now returns the token's `Grant` like
`authorize`); `RoadmapChart.tsx` (gantt-remove-item's context-menu rows, with the
double-click counting put back and the bar's title naming both); `NotesTree` takes an
optional `addingFolder`/`onAddingFolder` (the personal Notes header owns New folder; the
team's notes tree keeps its own New folder button), and the Notes count leaves out team
notes; `progress.md`. Checks on the merged tree: `cargo fmt --check`, clippy `-D
warnings`, `cargo test --workspace --locked` (413 passed, 8 ignored), bindings unchanged,
`pnpm biome ci .`, `pnpm test` (662 passed, 2 skipped); `pnpm typecheck` only the two
`NotesTree.tsx` dnd-kit errors of this local install (CI passes it). **Schema 22**: update
the sync server with the desktops. Team spaces still not tried in the running app.

**Team spaces: T1–T5** (2026-11-21, stacked branches `t1-spaces-core` → `t2-identity` →
`t3-server-team` → `t4-team-ui` → `t5-comments`, on top of `team-spaces-adr`; ADR 033
"Implementation notes"). T1: `Spaces` over a personal and an optional team `Store`
(routing, merged reads, one undo history, Today picks on team tasks as personal
`task_marks`, personal rows pointing at team rows, `share_project`); migration 20 rebuilds
the personal tables without task keys (migrations now run with foreign keys off). T2:
migration 21, `ops.author_id`, assignee/reporter, `members`. T3: `TM_TEAM`, users and
user-bound tokens (`user add|list|rename|remove`, `token add --user`), `/team/*` routes,
push checks, per-member personal spaces, backups of every space, guarded team undo; client
`/team` prefix and `Replica` trait; the desktop opens, syncs, watches and deletes its team
copy from `/info.team`. T4: UI store with the team snapshot, `teamIds`, members; sidebar
Team section, lazy `/team` page, assignee pill, Share to team, Settings → Sync names the
team. T5: migration 22 comments, notices (mentions, assignments), "For you". **Schema 22**:
update the sync server with the app. Checks on `t5-comments`: `cargo fmt`, clippy,
`cargo test --workspace` (390 passed), biome ci, `pnpm test` (634 passed, 2 skipped),
typecheck (only the two `NotesTree.tsx` dnd-kit errors that `main` also shows here). **Not
tried in the running app** or against a real team server (end-to-end only in the server
tests). Without `TM_TEAM` nothing changes for a personal instance beyond the migrations.

**Team spaces: design** (2026-11-21, on `main`, docs only; ADR 033, proposed): a
collaborative mode to replace Jira for the user's team. A space is a replica (one SQLite
file, its own ops log and cursors): today's database is the personal space, the team space
is a second one; sync, merge and repairs stay per space. Behind `TM_TEAM` on the server
(off by default): the desktop follows `/info.team`, so a personal instance (homelab
server, or no server) shows and loads nothing of it. Agreed: one team, no roles, tokens
bound to users (no OIDC yet), team notes, work and personal on separate machines.
Milestones T1–T5 in the ADR and under "Later". Nothing implemented.

**Roadmap images from the sync server** (2026-11-21, branch `roadmap-server-image`, on
top of `roadmap-export-image`; ADR 035, proposed; backlog task `01a1f9b6-…`). The
roadmap's model is ported to the core (`crates/core/src/roadmap.rs`: `roadmap_image(data,
spec, options)`, `default_roadmap_spec(epic)`, `Store::roadmap_image`): projects,
completion, grouping and folds for epics; tags, completion (ready too) and subtasks for an
epic's tasks; agents' tasks out; starts from the spec, else ADR 031's rules. The page's
logic moved into pure functions (`features/roadmap/model.ts`) and both sides read one
fixture, `crates/core/test-vectors/roadmap.json` (11 cases plus the page's defaults;
expected values generated by the TS, checked by hand, matched by Rust). Two TS fixes so
they agree: the Roadmap sorted ranks/ids with `localeCompare` (now `compareStrings`, byte
order, as the rest of the app), and "Ready" counted a done agent prerequisite as open.
Server: `GET /roadmap.svg` (`crates/server/src/roadmap.rs`) with `view=<id>` or `epic`,
`projects`, `group`, `tags`, `subtasks`, `completion`, plus `zoom`, `theme`, `today`;
`api:read`/`api:write` or `sync` token; `400`/`404` as JSON; `private, no-store`. Starts of
the plain roadmap live in the desktop's localStorage, so only saved views carry them
(docs/server.md "Roadmap images"). **`GET /roadmap.png`** (agreed after the SVG):
`resvg` 0.50 (`text` feature only) in the server crate, Inter 4.1 Regular/Medium/SemiBold
embedded (`crates/server/fonts/`, OFL, 1.25 MB) as the only fonts; `scale` 1–3 (default
2), capped at 8,192 px a side and 16 Mpx, two rasterizations at a time
(`crates/server/src/raster.rs`). Looked at: the fixture's epics and task-timeline cases as
PNGs (Inter in all three weights, links, today, target date). **Proposal awaiting a yes**
(ADR 035): per-view share tokens for `<img>` embeds. Tests: core `roadmap` (6, incl. the
shared vectors), server `raster` (3), server end to end (+3), `model.test.ts` (13).
Checks: `cargo fmt --check`, clippy `-D warnings`, `cargo test --workspace` (380 passed,
8 ignored), `pnpm biome ci .`, `pnpm test` (644 passed, 2 skipped). `pnpm typecheck`
fails on two implicit-any errors in `features/notes/NotesTree.tsx` (lines 465, 470),
identical on `roadmap-export-image` with this install: not from this branch. Not tried:
the endpoint against a real deployed server.

**Roadmap images** (2026-11-21, branch `roadmap-export-image`; ADR 034, proposed): "Export
image" in the Roadmap's header (epics, an epic's timeline, saved roadmap views): Copy as
PNG, Save as PNG…, Save as SVG…; off while nothing is scheduled. The core draws it
(`crates/core/src/roadmap_image.rs`, `render_roadmap`: a `RoadmapImage` of the page's
rows → SVG, no dependency), so the sync server endpoint (backlog) can call the same code.
Only bars: unscheduled epics or tasks and groups left empty stay out (the page builds the
image's rows from its scheduled items, `features/roadmap/exportImage.ts`). The range is the
bars and the target date (16 px of room, snapped to the week, month or quarter when close),
not stretched to today; today is drawn when inside. Labels too long for a bar go beside it
(the range grows to hold them; arrows start past them). Themes: the app's light, dark and
clean. PNG is rasterized in the webview (2x, capped at 16,384 px a side and 64 Mpx), copied
with `navigator.clipboard.write` (a promise in `ClipboardItem`, so WebKit keeps the click),
saved through the dialog and `save_image`. New IPC: `roadmap_svg`, `save_image`. Tests:
core `roadmap_image` (11, one SVG snapshot), `exportImage.test.ts`, two in
`RoadmapPage.test.tsx`. Checks: `cargo fmt --check`, clippy, `cargo test --workspace` (368
passed, 8 ignored), `pnpm biome ci .`, typecheck, `pnpm test` (631 passed, 2 skipped).
**Tried in the Tauri app** (a debug bundle with identifier
`space.solarnexus.taskmaster.roadmapimage`, on a copy of the database, no sync): Save as
PNG on the roadmap of epics (31 epics, the 16 scheduled ones drawn), Copy as PNG on an epic's
timeline (2 of 7 tasks scheduled; the clipboard held the PNG), Save as SVG on the roadmap
(valid XML; arrows start past a label beside its bar), the button dimmed and off on an epic
with nothing scheduled. Not tried: Windows and Linux (WebKitGTK may refuse images on the
clipboard: Copy then says so).

**Roadmap: double-click a bar to open it** (2026-11-21, branch
`worktree-roadmap-dblclick-epic`): double-clicking an epic's bar opens its timeline (a
task's bar opens the task), as its name in the left column does. The bar had an
`onDoubleClick` that never fired: pressing a bar captures the pointer on the chart for
dragging, so the browser sends the clicks there. `RoadmapChart` now counts two presses on
the same bar within 500 ms that do not move it (`DOUBLE_CLICK_MS`). Settings → General →
Roadmap turns it off (on by default, kept on this computer, `lib/roadmapPrefs.ts`). Test in
`RoadmapPage.test.tsx`. Tried in the browser showcase (Chromium): a double-click opens the
epic, with the setting off it only selects the bar. Not tried in the Tauri app (WebKit).

**Remove a bar from the roadmap** (2026-11-21, branch `gantt-remove-item`; ADR 031): an epic
or task put on the roadmap by mistake comes off it by right-clicking its row ("Remove from
the roadmap"; an unscheduled row's menu offers "Schedule from today"), Delete/Backspace on
its focused bar, or the × beside its name on hover. It clears the epic's target date or
the task's due date (undoable) and the roadmap's start for it; the row stays as an empty
row while unscheduled items are shown. Ctrl+click (a right-click on macOS) no longer starts
a drag or draws a bar. Menus are radix `ContextMenu` (already in `radix-ui`). Tests:
`RoadmapPage.test.tsx` (+3). Checks: clippy, `cargo test --workspace`, `pnpm biome ci .`,
typecheck, `pnpm test` (626 passed, 2 skipped). Tried in the browser showcase (menu at the
pointer, schedule then remove, hover ×); not yet in the Tauri app.

**Notes sidebar fixes** (2026-11-21, branch `notes-sidebar-order`): Notes moved into the top
nav list, between Lineage and Roadmap (`NotesSection` in `Sidebar.tsx`; same remembered open
state); New folder sits next to New note in its header, both shown on hover (the button
under the tree is gone; `NotesTree` takes `addingFolder`). Separators above Projects and
between Projects and Epics. Markdown headings: the editor now sizes `#`…`######` lines like
the rendered view (`markdownHeadings.ts`: line decorations from the markdown syntax tree,
`.cm-md-h1`… in index.css; no new dependency), and the clean theme sets headings semibold in
both, as weight 400 Inter headings barely stood out. Tests: `notes.test.tsx` (+1),
`markdownHeadings.test.ts`. Checks: `pnpm biome ci .`, typecheck, `pnpm test` (626 passed, 2
skipped); no Rust changes. Tried in the showcase page (dark and clean).

**macOS: "Task Master" in the Dock after an update; the second Dock icon** (2026-11-21,
branch `macos-display-name`): after updating to 0.27.1 the Dock still said `task-master`
and showed the app twice. **Name**: the updater installs into the folder it replaces, so
updated Macs keep `/Applications/task-master.app`, and macOS shows the folder's name, not
`CFBundleName`. Renaming the bundle on update was rejected: users registered
`/Applications/task-master.app/Contents/MacOS/task-master-mcp` with Claude (this Mac's
`~/.claude.json` does). Instead `Info.plist` sets the non-localized `CFBundleDisplayName`
to `task-master` (+ `LSHasLocalizedDisplayName`) and `macos/en.lproj/InfoPlist.strings`
(bundled through `bundle.macOS.files`) gives "Task Master": macOS shows the localized name
when the folder is named like the non-localized one. Checked with test bundles and
LaunchServices on this Mac: `task-master.app` shows "Task Master" (0.27.1's plist shows
`task-master`), `Task Master.app` shows "Task Master", a renamed `My TM.app` keeps its
name; `lsappinfo` names the running app "Task Master". **Second icon**: no code change. The
0.27.1 update was restarted by the old version's code (`open -n`), as noted for the Dock
fix below; and this Mac's Dock has **two pinned entries** for
`/Applications/task-master.app` (`defaults read com.apple.dock persistent-apps`), which no
restart can merge: remove one from the Dock by hand. The Dock keeps a pinned tile's label
(`file-label`) from when it was pinned, so a pinned tile may still say `task-master` until
it is pinned again.

**Release 0.27.1** (2026-11-21, on `main`; notes `docs/releases/0.27.1.md`): 0.27.0 was
tagged but never built: the release workflow's `pnpm biome ci .` failed on a format error in
`progress.md` (`*after*`, from the Dock-fix branch); the merge was checked with `biome check
apps/desktop/src` only. The `v0.27.0` server image was published anyway (same code). 0.27.1
is the same release; docs/release.md now names `pnpm biome ci .`. Checks: every step of
`ci.yml`'s check job, run locally as written.

**Release 0.27.0** (2026-11-21, tagged, never published; notes `docs/releases/0.27.0.md`): Notes (ADR
032: sidebar pages in folders, `[[` task links, notes on task and project pages, images and
files, drag and drop, palette search, MCP tools), the day planner's lunch break, the macOS
app named Task Master, and one Dock icon after an update on macOS. Integrated on
`release-0.27.0` from `notes-integrations` (with `notes-page`), `fix-macos-relaunch-dock`,
`plan-lunch-toggle` and `worktree-mac-name-task-master`; the iPhone branches (`p0-…`,
`p1-…`, `p2-…`) stay out, and so does `homepage-infra-tile-order` (older than 0.26.0, never
merged). Only `progress.md` conflicted. Checks on the merged tree: `cargo fmt --check`,
clippy, `cargo test --workspace` (357 passed, 8 ignored), biome, typecheck, `pnpm test`
(623 passed, 2 skipped). A local debug macOS bundle builds as `Task Master.app` (name Task
Master, same identifier, valid ad-hoc signature). The updater installs into the existing
bundle path (tauri-plugin-updater drops the archive's top folder), so updated Macs keep
`task-master.app`; only new .dmg installs are `Task Master.app`. **Schema 19**: the sync
server must be updated with the desktops.

**Notes integrations** (2026-11-21, branch `notes-integrations`, on top of `notes-page`;
ADR 032 "Follow-ups"): migration 19 adds `notes_fts` (title, body; triggers like
`tasks_fts`) and `attachments.note_id` (exactly one of task, meeting, note; table rebuilt).
**Search**: `Store::search_notes` + IPC read `search_notes`; the command palette lists
notes (titles; bodies through search, with a plain snippet, `noteSnippet`) and a New note
action. **Files**: a note page takes pasted/dropped files (`useNoteFiles`) and lists them
under the body; Settings → Files names the note. **Drag and drop**: sidebar note rows drag
onto a folder (end), next to a note (before/after, a line shows where) or onto a "Drop here
for no folder" strip (`notePlacement`, `placeNote`). **Project page**: notes linking the
project, attached to or linking its tasks (an area's include its projects'), "New note"
(also in the ⋯ menu) writes one starting with a project link. **MCP**: `list_notes`,
`get_note`, `create_note`, `update_note`, `delete_note`; `attach_file` and the attachment
tools take notes; `search` lists matching notes. Writing a note is always allowed,
changing the user's follows Settings → Agents (own notes stay editable); docs/mcp.md.
The palette and `[[` picker inputs turn off macOS inline text prediction
(`NO_TEXT_PREDICTION`): its bubble covered the first result. Tests: core `notes.rs` (+3),
MCP `tools.rs` (+2, tool list), `lib/notes.test.ts`, `notes.test.tsx` (+6), attachments,
files. Checks: `cargo fmt --check`, clippy, `cargo test --workspace` (353 passed, 8
ignored), biome, typecheck, `pnpm test` (618 passed, 2 skipped). **Tried in the Tauri app**
(a debug bundle with identifier `space.solarnexus.taskmaster.notescheck`, so its own
config and database, no sync): the `[[` picker in a note (finds the task, inserts a chip),
palette New note and body search, the project page's notes, dragging a note into a folder
and out again. Not tried live: pasting or dropping a file into a note (tests only).
Schema 19: update the sync server with the app.

**Notes in the sidebar** (2026-11-20, branch `notes-page`; ADR 032): markdown pages in
simple folders (one level), in a Notes section of the sidebar (open by default, above
Epics). Migration 18: `note_folders`, `notes` (title, body, folder, attached task, rank),
ordinary entities (ops, undo, sync, export/import), core in `crates/core/src/notes.rs`.
`/note/<id>`: a large title on top (saved after a 500 ms pause, so the sidebar follows),
then the markdown body (`DescriptionEditor`); the bar moves it to a folder, attaches it to
a task, deletes it. Links: `[text](task:<id>)` / `[text](project:<id>)` render as chips;
typing `[[` in any markdown editor (notes, task descriptions, meeting notes) opens a task
search that inserts one. A task's panel and page list its notes (attached, then "links
here") with "New note" (attached, titled like the task). Deleting a folder moves its notes
to the top level. Showcase has two sample notes. Tests: core `tests/notes.rs` (8),
`lib/notes.test.ts` (6), `features/notes/notes.test.tsx` (4). Checks: `cargo fmt --check`,
clippy, `cargo test --workspace`, biome, typecheck, `pnpm test` (605 passed, 2 skipped).
Tried in the browser showcase (sidebar, new note, title following, `[[` picker, task
panel). Not yet tried in the Tauri app. Schema 18: update the sync server with the app.

**macOS app named "Task Master"** (2026-11-20, branch `worktree-mac-name-task-master`): the Dock
and Finder showed `task-master`. `tauri.macos.conf.json` now sets `productName` to `Task
Master` (macOS only; Linux and Windows artifacts keep `task-master`, so the AUR PKGBUILD is
untouched). The bundle is `Task Master.app`: updated the signature check in `release.yml` and
the paths in docs/mcp.md and docs/release.md. App data keeps the same identifier. Not built
or run here; check the next macOS build (Dock name, in-app update from 0.26.0, the MCP
sidecar path `/Applications/Task Master.app/Contents/MacOS/task-master-mcp`).

**Release 0.26.0** (2026-11-20, on `main`; notes `docs/releases/0.26.0.md`): the Roadmap
(epics across projects, a timeline per epic, saved roadmap views; ADR 031), Outlook
calendar sync on Windows (ADR 030), a Today panel on All tasks with list rows that drag,
board lanes with no open tasks hidden, a task closes when marked done and its timer stops,
quick capture starts a timer (Alt+Enter) and keeps the cursor on macOS, Cmd/Ctrl+Enter in
Send to agent, Linux builds without libclang. Integrated on `release-0.26.0` from those 9
branches (the iPhone branches stay out); the merge fixed the Roadmap's ADR number (031),
the close-on-done timer tests (they had never run: the storage listener now skips without
a window) and formatting. Checks on the merged tree: `cargo fmt --check`, clippy, `cargo
test --workspace` (339 passed, 8 ignored), biome, typecheck, `pnpm test` (595 passed, 2
skipped). Schema 17, unchanged.

**macOS: no second Dock icon after an update** (2026-11-20, branch
`fix-macos-relaunch-dock`): after an in-app update the app showed twice in the Dock (the
pinned icon, and a running one beside it). Cause: Tauri 2.12's restart runs `open -n` on
the bundle while the old instance is still running, so LaunchServices gives the new one its
own Dock tile, kept after the old one quits. Now `relaunch.rs` handles a restart at
`RunEvent::Exit` on macOS: a detached `/bin/sh` waits (up to 30 s) for this pid to exit and
then runs a plain `open` on the bundle; the app exits before Tauri's own relaunch. Changing
the data folder (`set_data_dir`) now restarts through `request_restart`, so it takes the
same path and the scribe/agent shutdown runs too. ADR 009 notes it. Tests: 4 in
`relaunch.rs` (one runs the script against a real process). Checks: clippy, `cargo test
--workspace` (343 passed, 8 ignored), biome, `pnpm test` (595 passed, 2 skipped). **Not yet
tried with a real update**: the fix takes effect from the update _after_ the one that
installs it (the relaunch runs the old app's code).

**Day planner: lunch break toggle** (2026-11-20, branch `plan-lunch-toggle`): Plan mode's
bar has a Lunch checkbox next to the working hours; when on, a start time (half hours,
10:00 to 15:00) and a length (30, 45, 60, 90 min) appear. `PlanHours` gains `lunch`,
`lunchStartMin` (12:00) and `lunchMin` (60), off by default; `freeSlots` treats each planned
day's lunch as busy time, so Suggest, the free-time summary, "Later today" and "Tomorrow"
all keep it free. Saved hours are read by the new `readHours` (older saves get the
defaults). Tests: planner (free slots, no block over lunch, `readHours`), replan (later
today skips lunch), calendar page (toggle, summary 8 h → 7 h, remembered). Checks: biome,
typecheck, `pnpm test` (600 passed, 2 skipped); no Rust change. Not yet tried in the
running app (the bar may wrap with the two extra pickers on a narrow window). The lunch
break is not drawn on the grid.

**Send to agent: Cmd/Ctrl+Enter starts it** (2026-11-19, branch
`worktree-send-to-agent-cmd-enter`): in the Send to agent dialog, Cmd+Enter (Ctrl+Enter on
Windows/Linux) from any field starts the session, same as Start / Open in Claude, and does
nothing while Start is disabled. The button's tooltip names the shortcut. Test in
`agents.test.tsx`. Tests and biome not run in the session (installing deps was not allowed).

**Linux/WSL desktop build without libclang** (2026-11-19, branch
`worktree-fix-linux-whisper-bindings`): since 9a84fec, whisper-rs-sys's bindgen panicked
("Unable to find libclang") on Linux without libclang; its fallback to the shipped bindings
only covers a failed parse. `devenv.nix` sets `WHISPER_DONT_GENERATE_BINDINGS=1` on Linux
only (macOS and Windows keep generating theirs). The Linux CI and release jobs pass because
ubuntu-22.04 ships libclang; they keep generating bindings (comment in `ci.yml`). Outside
devenv: `WHISPER_DONT_GENERATE_BINDINGS=1 cargo …` or install libclang-dev. Not run here
(macOS session, devenv evaluation not permitted): check `devenv shell` + `cargo test -p
taskmaster-desktop` in WSL.

**Start the timer from quick capture** (2026-11-20, branch `capture-start-timer`): the small
quick-capture window saves a task and starts its timer with Alt+Enter or its Start timer
button (`CaptureBox` `withTimer`, `onCaptured` gets `how.timer`; `startTimer` as from the
task's own button, so a to-do task moves to in progress). The footer says "Saved, timer
running ✓" and the window hides; the main window's sidebar picks the timer up through
localStorage. Alt+Enter is in the shortcut list and reserved. Tests: three in
`captureWindow.test.tsx` (plain Enter starts none; Alt+Enter; the button). Checks: biome,
typecheck, `pnpm test` (553 passed, 2 skipped); no Rust change, so clippy and `cargo test`
were not run. Not yet tried in the running app (the footer may wrap to two lines at the
window's 660 px).

**Quick capture: cursor in the field on macOS** (2026-11-20, branch
`quick-capture-focus-mac`): opening capture on macOS left no cursor in the input, and
Shift+Enter opened the editor without one in the description. Cause: tao gives the
keyboard to its own view under the page on every style-mask change (`set_resizable`), and
the capture panel never activates the app to take it back (ADR 027). Opening calls
`set_resizable(false)`; Shift+Enter calls `setResizable(true)`, which blurred the
description editor, and it closes on blur. Now `show_capture` focuses the webview after
showing it (`Webview::set_focus`, wry's `makeFirstResponder`: no app activation), the
`expand` control does the same from the page (`core:webview:allow-set-webview-focus`),
and the editor mounts only once the window has grown. Tests for the order; checked
clippy, biome, `pnpm test`. Not yet tried in the real macOS app.

**Outlook calendar through classic Outlook** (2026-11-20, branch `outlook-calendar`; ADR
030): for a work Microsoft 365 account (no admin rights, Windows). New crate
`crates/outlook` (`taskmaster-outlook`): classic Outlook's calendar over COM (late-bound
`IDispatch`, the `windows` crate already in the tree), a `CalendarProvider` that pushes
blocks, plans and deadlines into the main calendar (private; blocks busy, all-day items
free; no reminders) and reads the user's meetings without touching them. Engine:
`CalendarProvider::target_is_primary` (main calendar as target; its unkeyed events read
like a shown calendar's). Shell: `config.json` `outlook`, commands `outlook_connect`,
`outlook_disconnect`, `outlook_open_event`, status fields `outlook_available`/`outlook`;
background syncs only while Outlook is open, Connect and Sync now may start it; one
account at a time; this device only. UI: Connect Outlook in Settings → Calendar (Windows),
Open in Outlook on events. Tests: core `the_main_calendar_can_be_the_target_…`, outlook
`model` (4), settings (2), calendar page (1), config roundtrip. Checks: clippy, `cargo
test --workspace` (337 passed, 8 ignored), biome, typecheck, `pnpm test` (553 passed, 2
skipped); the outlook crate also passes clippy for `x86_64-pc-windows-msvc` (from macOS:
a scratch rustup toolchain with that target and a stand-in C compiler for SQLite's build
script). **Not run against Outlook**: to check on a Windows PC with classic Outlook (ADR 030 lists what),
also with the New Outlook toggle on. Later: Microsoft Graph for macOS (an organization's
consent policy may block it); write the event body if the object model guard allows it.

**Roadmap** (2026-11-20, branch `roadmap`; ADR 031, proposed): a Roadmap page (Gantt) under
Lineage in the sidebar, the rail and the palette (`features/roadmap/`), on two levels.
`/roadmap`: the epics across projects, grouped by home project (projects multi-filter;
epics without one show with their tasks' projects), each bar ending on the epic's target
date and filled with its share of done tasks; arrows between epics derived from their
tasks' prerequisites. `/roadmap?epic=<id>` (an epic's row, or "Timeline" on the epic page):
its tasks, subtasks under their parent, bars ending on due dates, the epic's target date as
a dashed line with a draggable handle; tasks past it are flagged. Bars move, resize and
nudge (←/→, Alt/Ctrl), or are drawn across an empty row; ends edit the real dates through
`execute`, starts belong to the roadmap (`task-master.roadmap-layout` on this machine, or
the saved view), defaulting to the estimate in working days (an epic: its first task, else
two working weeks). Late links are flagged. Saved roadmap views at both levels:
`ViewSpec.roadmap` (boxed `RoadmapSpec`: epic, completion, group, zoom, starts, collapsed,
hide_unscheduled), validated in core (scope All, live epic, not with `lineage`, dates);
bindings regenerated; new `roadmap` glyph (`paths.json`, lucide `ChartGantt` in clean).
Tests: core `roadmap_views_keep_their_starts_and_are_validated`,
`roadmap_specs_parse_with_defaults`; `timeline.test.ts`, `saved.test.ts`,
`RoadmapPage.test.tsx`. Checks: clippy, `cargo test --workspace` (334 passed, 8 ignored),
biome, typecheck, `pnpm test` (574 passed, 2 skipped). Tried in the browser showcase
(`showcase.html#/roadmap`): scheduling and drawing epics, derived epic links, an epic's
timeline with its target date, Days zoom, dark and light. Not yet tried in the Tauri app.
Backlog (the user's tasks): export roadmap images; a server endpoint rendering one.

**Board: hide lanes with no open tasks** (2026-11-20, branch `hide-empty-epic-lanes`): with
swimlanes on, a lane whose cards are all done or cancelled (a finished epic, also project
and priority lanes) is hidden; Display → "Show lanes with no open tasks" brings it back,
collapsed as before. New `ViewSpec.show_closed_lanes` (serde default false, so saved views
hide them too; no schema change). Column counts leave hidden lanes out. When only closed
columns are shown (a Done-only status filter) nothing is hidden. `buildBoard` in
`lib/board.ts`; tests in `board.test.ts`, `app.test.tsx`, `store.rs`.

**Today panel on All tasks** (2026-11-20, branch `today-side-panel`): a "Today" toggle in
the All tasks header opens a panel on the right (`features/today/TodayPanel.tsx`, open state
remembered per machine as `task-master.today-panel`). It lists the Today view's tasks flat
(`todayTasks` in `lib/views.ts`: open ones in the default order, then done; no cancelled or
agent tasks), each with a check, a click to open, and "remove from today" for picked ones
(due-only ones show their due date). The panel is a `taskDrop` target `{ kind: "today" }`,
so board cards dropped on it get `today_on` = today. List rows are now draggable too
(`TaskList`: dnd-kit, a 5 px start; a multi-selection drags together, `listDragGroup`):
they drop on every `taskDrop` target (this panel, the sidebar's Today, projects and epics,
the open task's panel), never inside the list. Inputs and portalled menus in a row do not
start a drag. Tests: `todayTasks`, `listDragGroup`, app "the Today panel on All tasks"
(toggle, remove, a real pointer drag of a row onto the panel). Checks: biome, typecheck,
`pnpm test` (555 passed, 2 skipped); no Rust changes, so no cargo run. Tried in the
showcase page (drag and click). To check: with the task panel open too, a narrow window
leaves the list little room.

**Close a task when it is marked done** (2026-11-19, branch `close-on-done`): marking a
task done in its side panel or full page (the check, the Status menu or the status pill)
closes it: the panel closes, the full page goes back to its project or the Inbox.
Reopening never closes. Settings → General → Finishing tasks turns it off, remembered on
this computer (`lib/detailPrefs.ts`, on by default). The quick-capture window is
unchanged. Test: `task-detail/closeOnDone.test.tsx` (3). Checks: biome, typecheck,
`pnpm test` (551 passed; the 2 `DatePicker.test.tsx` failures also fail on `main` today,
likely date-dependent). No Rust changes. Not yet tried in the running app.
Same branch: a running work timer stops (and logs its run) when its task moves to a done
or cancelled status, from anywhere (panel, board, list, agent, sync): `stopTimersOnFinish`
in `store/actions.ts`, mounted in the main window next to `followAgentTimer`. Only the
move stops it, so a timer started on a task already finished keeps running; undoing the
move does not restart the timer. Tests: 3 in `store/timer.test.ts`, written but NOT RUN
yet (the session could not get approval to run pnpm); run `pnpm biome check`,
typecheck and `pnpm test` before merging.

**Release 0.25.0** (2026-11-19, on `main`; notes `docs/releases/0.25.0.md`): open the
desktop app's conversation from "In desktop app", fold the sidebar's Projects, agent
folders only from this device's sessions, devenv for agents. Schema 17, unchanged.

**Release 0.24.0** (2026-11-19, on `main`; notes `docs/releases/0.24.0.md`): M21 terminal
sessions, M22 sessions in the Claude desktop app, and the fixes from the macOS run.
Schema 17: update the sync server with the app.

**devenv: clean desktop builds on macOS** (2026-11-20, on `main`): the entry below was
checked on a warm `target/`. A clean build of the desktop crate failed in whisper-rs-sys:
the Nix clang wrapper (still on its own macOS 14.4 SDK) compiled whisper.cpp against
Xcode's macOS headers, which its CMake picks, and clang 21 rejected them
(`-Welaborated-enum-base` in `vDSP.h`, `CFBase.h`); the link would also miss macOS 15 Metal
symbols. Found by the iPhone session (`p1-ios-mac` notes). `devenv.nix` now gives every
Apple target (`aarch64-apple-darwin`, `x86_64-apple-darwin`, `aarch64-apple-ios`,
`aarch64-apple-ios-sim`) Xcode's toolchain per target (`CC_`, `CXX_`, `AR_<target>`,
`CARGO_TARGET_<TARGET>_LINKER` = `/usr/bin/clang`, `clang++`, `ar`), the toolchain CI's
macOS runners use; nothing else in the shell changes, Linux is untouched. Checked from an
empty target folder in a fresh devenv shell: clippy, `cargo test --workspace` (332 passed,
8 ignored, the desktop crate linked with whisper.cpp and Metal), `taskmaster-core` for the
iOS simulator, biome, typecheck, `pnpm test` (550 passed, 2 skipped). A stale whisper-rs-sys
build folder from a failed configure keeps failing (its CMakeCache says
`WHISPER_BUILD_TESTS=ON`): `cargo clean -p whisper-rs-sys` once.

**devenv builds with Xcode, and for iOS** (2026-11-19, on `main`): this Mac now has Xcode
27.2 and the iOS 27.2 simulators (from the App Store, in the nix-darwin config with
xcodegen, xcbeautify, swiftlint and XcodeBuildMCP; Claude Code has the `xcode` and
`XcodeBuildMCP` MCP servers and Xcode's agent skills in `~/.claude/skills`). `devenv.nix`:
`apple.sdk = null` on macOS, so the shell no longer sets `DEVELOPER_DIR`/`SDKROOT` to a Nix
macOS 14.4 SDK or puts xcbuild's stand-in `xcrun` first (they hid Xcode and the iOS SDKs);
Rust targets `aarch64-apple-ios` and `aarch64-apple-ios-sim`; for those two targets cc-rs
and cargo use `/usr/bin/clang` and `/usr/bin/ar` (the Nix clang wrapper adds
`-mmacos-version-min`, which clang rejects next to an iOS target). Checks in a fresh devenv
shell without the Nix SDK: clippy, `cargo test --workspace` (332 passed, 8 ignored), biome,
typecheck, `pnpm test` (550 passed, 2 skipped); `taskmaster-core` builds for both iOS
targets. A shell entered before this change keeps the old variables: reload it. Later:
`scripts/ios/build-xcframework.sh` on `p1-ios-walking-skeleton` calls `rustup target add`,
and devenv's Rust has no rustup (the targets come from `devenv.nix`).
**Back to the desktop app's conversation** (2026-11-19, on `main` from branch `desktop-open-session`;
ADR 029 second amendment): the "In desktop app" state (session card, Agents page) is a
button. `agent_open_desktop` (shell `agents/desktop.rs`) finds the desktop app's session
record (`<app data>/Claude/claude-code-sessions/*/*/local_*.json`, `cliSessionId` or
`lastAssistantCliSessionId`) for the recorded conversation id, else for the transcript
since the session's start whose first lines name the session id, and opens
`claude://code/continue?session=local_<id>`. Refused (reason on the card/row) on Linux,
for another device's session, when not found, or when archived there. Tests: shell
`desktop::tests` (4), `agents.test.tsx` (click on the card; the error on the Agents page).
Found by reading the desktop app 6.6395's link handler. Later: offer the same on ended
sessions that ran in the desktop app (no marker of that once they are done).

**Agent folder from another device** (2026-11-19, on `main`, ADR 017 amended): Send to
Claude prefilled the task's last session folder (and recent folders) from sessions synced
from another computer, so a macOS start got `/home/alex/...` and failed with "the folder
... does not exist". The picker now takes folders only from this device's sessions: shell
command `agent_device` (this device's id; bindings regenerated), `defaultFolder` and
`recentFolders` take it. Test: `ignores folders of sessions that ran on another device`.
Checks: biome, typecheck, `pnpm test` (549 passed, 2 skipped), clippy, `cargo test
--workspace` (328 passed, 8 ignored). Not yet tried in the running app.

**devenv for agents** (2026-11-19, on `main`): `.envrc` loads `devenv direnvrc` before
`use devenv` (direnv's own library had no `use_devenv` on this Mac); devenv provides `cmake`
on every platform (whisper-rs-sys), so `nix shell nixpkgs#cmake` is no longer needed; a
SessionStart hook in `.claude/settings.json` appends `direnv export bash` to
`$CLAUDE_ENV_FILE`, so Claude Code's shell has cargo, cmake and pnpm. Checked by running
the hook's command by hand; it takes effect in the next session.

**Fold the sidebar's projects** (2026-11-19, on `main`): the Projects header
is a fold toggle like Epics (open by default, remembered per machine as `projects` in
`task-master.sidebar-sections`; `useOpenSection` is shared with `Collapsible`); New
project unfolds it. Test: app `folds the sidebar's projects, remembers it, and unfolds
them for New project`. Checks: biome, typecheck, `pnpm test` (548 passed, 2 skipped),
clippy and `cargo test` without `taskmaster-desktop` (239 passed, 2 ignored): with
`nix shell nixpkgs#cmake`, whisper-rs-sys's CMake setup failed here (`add_subdirectory
given source "tests"`), so the shell crate was not built. Not yet seen in the running app.

**Fixes from the macOS run** (2026-11-19, branch `macos-agent-fixes`; ADR 029 amendment,
ADR 028 amended): (1) terminal watcher: `launcher_exit_closes_window` (never on macOS,
where the child is `osascript`) and `probe_now` (claude's pid is checked on the tick a
window looks closed), so a launcher that exits late never ends a session whose claude
runs. (2) Desktop sessions: `fill_own_run` takes a transcript's turns and time without
a cost; the reader's third time measure is each prompt's span (`is_prompt`, per
`promptId`); the scan cache carries `READER` (2) so finished transcripts are read again.
(3) Open in terminal on a session that was in the desktop app makes its `agents/<id>/`
folder and MCP config, so its pid is recorded and Mark done stops claude. Tests: shell
`a_late_launcher_never_ends_a_session_whose_claude_runs`,
`a_desktop_transcript_without_totals_gets_the_time_of_its_turns`; core
`a_desktop_transcript_without_a_cost_still_gives_its_turns_and_time`. Tried live on a
debug bundle: Open in terminal with Terminal.app not running stays In terminal and Mark
done stops claude (also for a desktop session); the desktop session got its time (57 s,
no cost). docs/agents.md: time and turns, cost when written, the trust question. All
checks pass: fmt, clippy, `cargo test --workspace` (328 passed, 8 ignored), biome,
typecheck, `pnpm test` (547 passed, 2 skipped).

**M21/M22 tried on macOS** (2026-11-19, on `main` at 1ee6a11, pulled from the GitHub
mirror: the Forgejo host did not resolve). Checks: biome, typecheck, `pnpm test` (547
passed, 2 skipped), clippy, `cargo test --workspace` (325 passed, 8 ignored; cmake from
`nix shell nixpkgs#cmake`, devenv has none on macOS), `real_claude` and `real_transcripts`
pass. Live, on a debug bundle with identifier `space.solarnexus.taskmaster.dev` (its own
database): Check finds `~/.local/bin/claude` through the login shell; a background run,
a follow-up, Open in terminal and Mark done (claude stopped) work; Run → In the Claude
desktop app opens the link, the agent's note and summary arrive through the local server
with `session_id`, and the conversation id is recorded. ADR 029's open questions: the
desktop app writes transcripts to `~/.claude/projects` and gives `CLAUDE_CODE_SESSION_ID`
(and `CLAUDE_CODE_ENTRYPOINT=claude-desktop`) to stdio MCP servers (a probe server). Found:
(1) Open in terminal while Terminal.app is not running: `osascript` exits after
`TERMINAL_LAUNCHER` (3 s), `run_watch` takes it for a closed window before probing the
pid, marks the session done at once and stops watching, so that claude is never stopped.
(2) The desktop app writes `cost-state` only now and then (none in the test session,
none in 3 of 6 desktop transcripts here, one 85 min stale in another), and
`fill_own_run` (core `terminal.rs`) skips a transcript without a cost, turns and time
too: desktop sessions show no cost, time or turns. (3) The Folder field gets macOS Smart
Dashes (`--` typed becomes an em dash); the bad path is kept in the recent folders. (4) The
first Send in the desktop app for a folder it does not trust yet only asks for trust; the
prompt had to be sent again. (5) A debug bundle opened from Finder panics (bindings
export to `../src` from cwd `/`); run its binary from `apps/desktop/src-tauri`.

**M22 Sessions in the Claude desktop app** (2026-11-19, branch `m22-desktop-app`; ADR
029): "Send to agent" can open the task in the Claude desktop app
(`claude://code/new?q=&folder=`) instead of running headless. Core: session state `desktop`
(active; any device may record it while open), `AgentSessionChange::ClaudeSessionId`; the
transcript import fills a desktop session's (or an ended costless session's) cost, time
and requests, never a running headless one. MCP: `add_note`/`complete_session` take
`session_id` when the server has none (desktop sessions only); the stdio server records
`CLAUDE_CODE_SESSION_ID`; `remove_agent_session` uses `is_active`. Shell: `AgentSurface`
on `AgentStart`, `desktop_prompt` (rules with the session id, then directive, brief and
instructions; a short form with get_task past 2,000 characters on Windows, 16,000
elsewhere), `desktop_link`, `desktop_unavailable` (Linux and WSL refused); follow-ups
and Open in terminal refused while open there. UI: Run choice in Send to agent
(remembered; permissions and model hidden), "In desktop app" with Mark done, sidebar
count via `isActive`. Docs: agents.md, mcp.md. Tests: core (2), MCP (1), shell (3),
`agents.test.tsx` and `sessions.test.ts`. Not tried with the real desktop app (needs
macOS or Windows): whether it writes transcripts to `~/.claude/projects` and gives
`CLAUDE_CODE_SESSION_ID` to MCP servers. No migration (ships with schema 17).
`cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test
--workspace --locked` (with `WHISPER_DONT_GENERATE_BINDINGS=1`), `pnpm biome ci .`,
`pnpm typecheck`, `pnpm test` (547 passed, 2 skipped) pass.

**M21 Terminal sessions** (2026-11-18, branch `m21-terminal-usage`; ADR 028): Claude Code
sessions run in a terminal, outside the app, now count on the Agents page with the app's
own agent sessions. Core: migration 17 (`terminal_sessions`, synced and exported),
`RecordTerminalSessions` (upsert by Claude session id; the app's own runs and removed
rows skipped; project from this device's project folders, filled in later for a folder
that gains one unless set by hand), `UpdateTerminalSession` (project, task),
`DeleteTerminalSession`; `folder_project`. Shell `agents/terminal.rs`: reads
`<config>/projects/*/*.jsonl` where agents run (WSL through `wslpath -w`), only changed
files (`terminal-sessions.json` in the data folder), 15 s after start and every 5 min, or
on demand (IPC `scan_terminal_sessions`). Setting `import_terminal_sessions` (on). Cost is
Claude Code's own `cost-state` total, time the sum of `turn_duration`. UI: `usage.ts`
counts both kinds through `Counted`; Agents page "Sessions" filter (all / sent from tasks
/ run in a terminal), terminal rows in Recent sessions with a project picker and remove,
"read them now"; spend limits count terminal spend too (Send to agent included); "Inbox"
is "No project" in the filter and breakdown. Settings → Agents → Terminal. Tests: core
`tests/terminal_sessions.rs` (7) and `folder_project`; shell `agents::terminal` (5, plus
an ignored `real_transcripts` that reads this machine's: 219 sessions, $513.53, the same
as summing `cost-state` directly, 3.7 s in debug); `usage.test.ts`, `agents.test.tsx`
(terminal sessions). Not tried in the running app nor with WSL from Windows. Schema 17:
update the sync server with the app. `cargo fmt`, `cargo clippy --workspace
--all-targets -- -D warnings`, `cargo test --workspace --locked` (with
`WHISPER_DONT_GENERATE_BINDINGS=1`, see Later), `pnpm biome ci .`, typecheck, `pnpm test`
(545 passed, 2 skipped) pass.

**Release 0.23.2** (2026-11-18, on `main`; notes `docs/releases/0.23.2.md`): 0.23.1's
macOS builds failed: tauri-cli builds for macOS 10.13 by default (MACOSX_DEPLOYMENT_TARGET)
and whisper.cpp needs `std::filesystem` (10.15). `tauri.macos.conf.json` sets
`minimumSystemVersion` 10.15. The `native` CI job cannot catch this (plain cargo, no
deployment target). 0.23.1 shipped to Windows and Linux only.

**Release 0.23.1** (2026-11-18, on `main`; notes `docs/releases/0.23.1.md`): 0.23.0 was
tagged but never published: its `native` Windows check failed compiling whisper-rs-sys,
whose shipped bindings are Linux-shaped. The `native` job had never run on Windows (M19
was not pushed), and three more things surfaced: (1) `.cargo/config.toml` no longer forces
the shipped bindings (bindgen with libclang on the Windows/macOS runners, fallback to them
elsewhere); (2) whisper.cpp is built with the static C runtime like sherpa-onnx
(`CMAKE_POLICY_DEFAULT_CMP0091=NEW`, `CMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded`, else
LNK2038); (3) `build.rs` embeds the Common Controls 6 manifest dependency in every
executable through the linker instead of tauri-build's app-only resource (test
executables died with STATUS_ENTRYPOINT_NOT_FOUND); (4) the busy-port test runs on Linux
only (ADR 027). Otherwise the same as 0.23.0:

**Release 0.23.0**: M19
(recording) and M20 (transcription) merged with 0.22.2's macOS ad-hoc signing. Since that
signs with the hardened runtime, `src-tauri/entitlements.plist` adds
`com.apple.security.device.audio-input` (else macOS denies the microphone without asking),
and `release.yml` checks it is signed in. Schema 16: update the sync server with the app.

**M20 Scribe: transcription and speakers** (2026-11-18, branch `m20-scribe-transcribe`,
released in 0.23.0 with M19; ADR 025 and ADR 026 "M20 notes"): recordings are transcribed
on the device and checked by hand. Core: migration 16 (`transcript_segments` + FTS,
`meetings.speakers`), commands `SetTranscript` (one batch, state `review`),
`UpdateSegment`, `SplitSegment`, `DeleteSegment`, `ReassignSpeaker`, `UpdateMeeting
speaker_name`; reads `meeting_transcript`, `search_transcripts`; sync and export carry
them. Shell `src-tauri/src/scribe/`: `models.rs` (pinned downloads, resume, SHA-256),
`engine.rs` (whisper-rs 0.16 with our own Silero VAD: whisper.cpp ignores its VAD option
under `whisper_full_with_state`; sherpa-onnx 2.0.1 static diarization), `merge.rs` (words +
turns → segments, echo removal, speaker changes snapped to sentence ends), `pipeline.rs`
(cached steps), `transcribe.rs` (IPC, queue worker, resume, hourly expiry),
`retention.rs`. UI: transcription row and audio expiry notice under the player,
`features/scribe/TranscriptPanel.tsx` (virtualized lines, play from a line, follow
playback, speaker menu, name / "Same voice as…", correct, split, delete, Validate / Check
again), Settings → Scribe → Transcription (models, language, auto-transcribe, days kept),
Ctrl+K meetings and transcript lines (`/meeting/$id?line=`). Tests: core
`tests/transcripts.rs` (7); scribe `merge` (6), `engine` (2), `models` (5), `retention`;
`lib/transcript.test.ts` (6), `features/scribe/transcript.test.tsx` (6), palette.
Tried for real in WSL with the `tiny` model on synthesized speech (two voices + mic): right
speaker on every line, starts within 0.2 s. Not tried on Windows/macOS hardware (the
`native` CI job builds and tests there), nor in the running app. Schema 16: update the sync
server with the app. `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D
warnings`, `cargo test --workspace --locked`, `pnpm biome ci .`, `pnpm typecheck`,
`pnpm test` (539 passed, 2 skipped) pass.

**M19 Scribe: recording** (2026-11-15, branch `m19-scribe-capture`; ADR 025 "M19 notes",
ADR 026 "M19 spike"): the meeting page records the microphone and the computer's sound
(Windows WASAPI loopback, macOS 14.6+ CoreAudio process tap, both through cpal 0.18.2;
Linux says recording is unsupported). `src-tauri/src/scribe/`: `capture.rs` (cpal, streams
on their own thread; stub off Windows/macOS), `audio.rs` (mixdown, windowed-sinc resampler
to 16 kHz, levels), `recorder.rs` (two aligned tracks, silence across gaps, first chunk at
its time), `wav.rs` (header rewritten every second, `repair` after a crash), `opus.rs` (Ogg
Opus via opus-rs =0.1.42 + ogg 0.9.2, 24 kb/s), `files.rs` (folder layout,
`recording.json`, byte ranges), `mod.rs` (IPC: `scribe_status/devices/settings/
set_scribe_settings/start/stop/audio/recover/purge_audio/audio_usage`, events
`ScribeLevels`, `ScribeChanged`; `tm://localhost/meeting-audio/<id>/<track>` with ranges;
resume on start, clean stop on quit). UI: `lib/scribe.ts` (own store and `ScribeApi`),
`features/scribe/Recording.tsx` (recording bar on every page, meeting page panel: Record,
live levels and consent reminder, Keep/Discard after an interruption, a two-track player,
Delete audio), Settings → Scribe (microphone, computer's sound, reminder, audio list) and
the audio list in Settings → Files; quitting while recording asks. `Info.plist` usage
strings for macOS. CI: new `native` job lints and tests the desktop crate on Windows and
macOS. Tests: scribe `audio` (5), `wav` (3), `opus` (2), `recorder` (3), `files` (3),
config roundtrip; `lib/scribe.test.ts` (3), `features/scribe/recording.test.tsx` (4).
The capture code was checked with clippy for `x86_64-pc-windows-msvc` and
`aarch64-apple-darwin` from WSL (a scratch crate including the real files); never run on a
real device: WSL has no audio. `cargo fmt --check`, `cargo clippy --workspace --all-targets
-- -D warnings`, `cargo test --workspace --locked`, `pnpm biome ci .`, `pnpm typecheck`,
`pnpm test` (526 passed, 2 skipped) pass.
**Release 0.22.2** (2026-11-18, on `main`; notes `docs/releases/0.22.2.md`): the macOS
work below (ad-hoc signing, capture panel, file drops, flush title bar) and devenv. No
migration. `release.yml`'s release body was still 0.21.0's text; now 0.22.2's.

**macOS: ad-hoc signing, capture over full-screen apps, devenv** (2026-11-18, on `main`,
uncommitted; ADR 027). (1) `src-tauri/tauri.macos.conf.json` ad-hoc signs the bundle
(`signingIdentity: "-"`, sidecar included), so downloads are no longer "damaged";
Gatekeeper still asks once (Privacy & Security → Open Anyway). `release.yml` checks the
signature after each macOS build. Developer ID + notarization: backlog task in task-master
(project Task Master, epic Development). (2) Quick capture on macOS is a non-activating
`NSPanel` (status level, all Spaces, full-screen auxiliary), shown with `show()` only (no
`set_focus`, which activated the app and switched Spaces). The class swap needs unsafe
code, so it lives in the new workspace crate `crates/macos-panel`
(`taskmaster-macos-panel`, own lints: unsafe allowed, undocumented unsafe denied; deps
`objc2` 0.6 / `objc2-app-kit` 0.3, already in the tree). (3) `devenv.nix` / `devenv.yaml` /
`.envrc`: Rust 1.99.1, Node 24, pnpm via corepack, caches in `.devenv/state` (README).
Checks run on macOS through devenv: `cargo fmt --check`, `cargo clippy --workspace
--all-targets -D warnings`, `pnpm biome check`, `pnpm typecheck`, `pnpm test` (519 passed)
pass; `cargo test --workspace` passes except
`server_sync::tests::a_busy_port_nobody_answers_on_is_skipped_at_once`, which fails on
macOS only (port reuse; untouched, CI is Linux). Tried here: a local `--bundles app`
build is ad-hoc signed with the sidecar and passes the CI signature check (it does not
launch: built in devenv it links Nix's libiconv, refused under the hardened runtime);
`pnpm tauri dev` starts with the panel in place (the first version panicked on objc2's
equal-size assertion; the panel class now mirrors tao's one ivar). Tried by hand
(dev build): capture shows over a full-screen app and takes the keyboard without leaving
its Space; the file picker from the capture editor works. (4) Files dragged from the OS:
the capture window never mounted `useFileDrop` (drops there did nothing on any OS), and on
macOS wry reports drag positions in points while Tauri calls them physical, so dividing by
the Retina ratio put every drop at half its place (main window too). `CaptureWindow` now
mounts the hook; `dropPointToCss` keeps macOS points as they are
(`useFileDrop.test.ts`). Drag and drop into the capture editor tried by hand: works. (5) macOS title bar flush like
Windows and Linux (ADR 012 amendment): overlay title bar in `tauri.macos.conf.json`
(window list repeated, shell test `macos_config_only_overlays_the_main_title_bar`),
`TitleBar` variant `macos` (no buttons, all canvas over the folded sidebar, hidden in full
screen). Screenshotted on a debug bundle (computer use): flush, lights centred, sidebar open
and folded. Full screen not tried live. Tip: a dev binary from `tauri dev` has no bundle, so
computer use cannot see it; `pnpm tauri build --debug --bundles app` with
`hardenedRuntime: false` (devenv libiconv) gives one it can drive.

**Docs for the public** (2026-11-17, on `main`, uncommitted): user-facing docs made
general instead of homelab-specific. `docs/server.md` rewritten (quick start, Compose,
reverse proxy, generic OIDC with an Authelia example, updating); `docs/mcp.md` remote
setup generic (`tasks.example.com`); `docs/backups.md` any S3 provider;
`docs/release.md` and `docs/github-pages.md` treat the Forgejo mirror as the maintainer's
setup; `docs/google-calendar.md` says the client is the user's own; README drops the
Forgejo `@claude` review line and gains a Contributing section; `docs/plan.md` examples
neutral. Settings → Remote backup no longer defaults to the maintainer's endpoint
(empty, placeholder `https://s3.example.com`, region `us-east-1`) or says "homelab".
ADRs, release notes and this log left as history. Not run here: `pnpm biome check`,
`pnpm test` (needed approval in a background session).

**Release 0.22.1** (2026-11-16, on `release/0.22.1`, then `main`; notes
`docs/releases/0.22.1.md`): fixes from `homepage-infra-tile-order` (based on 840216c, the
rest of that branch was already on `main`): `host_env` strips path entries under any
sibling `<tmp>/.mount_*` (kitty crashed after an in-app update), the command palette skips
done tasks (status lookup by id; the first version passed the statuses array and failed
tsc), board tag chips truncate, sidebar groups indent. No migration.

**MCP: everything the user can do** (2026-11-14, branch `mcp-full-parity`, not released;
ADR 017 amended): audit of agents saying they "can't" create, delete or move tasks.
(1) This device's `task-master-mcp.exe` was the 2026-11-12 build next to a 0.21.0 app:
the passive NSIS update cannot replace the exe while Claude Code sessions run it. Fix:
`src-tauri/windows/installer-hooks.nsh` (`NSIS_HOOK_PREINSTALL`, taskkill), wired in
`tauri.sidecar.conf.json`; `task-master-mcp --version`. Until it ships: close Claude
Code sessions and run the 0.21.0 setup again. (2) New tools and fields: `update_task`
project/epic/parent/due/today/estimate/owner/tags/position; `create_task` owner me,
dates, estimate, tags; `delete_task`, `update_/delete_project`, `update_/delete_epic`,
`list_tags`, `update_/delete_tag`, attachments (`list_/attach_/read_/rename_/
remove_attachment`; `path` stdio only), `remove_agent_session`, `undo` (by the
`change_id` every write now reports; core `Store::revert_batch`, refused when the rows
changed since). `edit_user_tasks` now also opens `schedule_block`, `update_block`,
`link_tasks` on any task; deletes stay behind it; the session's task is never closed,
cancelled or deleted by its agent. `list_projects` takes `include_archived`, shows each
epic's project. New MCP dependency `base64` 0.23 (already in the workspace). Board
columns and saved views left out on purpose. Tests: core
`reverting_a_batch_restores_it_unless_its_rows_changed_since`; MCP (crates/mcp/tests/
tools.rs) `the_users_tasks_move_between_projects_epics_and_parents`,
`deletes_and_undo_follow_the_setting_and_spare_the_session_task`,
`projects_epics_and_tags_are_edited_and_deleted`,
`the_users_calendar_and_links_are_editable_by_default`,
`attachments_are_added_read_renamed_and_removed`, `ended_agent_sessions_can_be_removed`;
the calendar and lineage scope tests now run with editing off. Not tried in the app; the
NSIS hook is untested (needs a Windows installer build).

**M18 Scribe: meetings without audio** (2026-11-14, branch `worktree-m18-meetings`, ADR 025
amended with "M18 notes"; plan docs/meetings-plan.md): migration 15 adds `meetings` and
rebuilds `attachments` (`task_id` nullable, `meeting_id`, CHECK exactly one). Commands
`CreateMeeting` / `UpdateMeeting` / `DeleteMeeting` with undo, sync, export/import;
snapshot and `Changes` carry `meetings`. Calendar sync pushes `meeting:<id>` events and
follows moves back; a deletion in Google does not delete the meeting. MCP `list_meetings`,
`get_meeting`, meetings in `get_calendar`. UI: sidebar tab **Scribe** (`/scribe`,
virtualized list, search, project filter, Start meeting / Plan a meeting), meeting page
(`/meeting/$id`: title, date and times, project / epic / task links, participant chips with
suggestions from earlier meetings, markdown notes, attachments, End now / Start now,
delete), meetings drawn on the calendar (week/day/month) and used as busy time by the
planner, "Make it a meeting" on Google events, Meetings sections on task, project and epic
pages, meeting attachments in Settings → Files. New icon `scribe` (quill on a page;
`NotebookPen` in the clean look). Not in M18 (deferred to M20): transcript and speaker
tables. Tests: `crates/core/tests/meetings.rs` (7), `db.rs`
`meetings_migration_keeps_task_attachments`, `calendar_sync.rs`
`meetings_are_pushed_followed_and_come_back_when_deleted_there`, `crates/mcp/tests/tools.rs`
`meetings_are_listed_read_in_full_and_on_the_calendar`, `lib/meetings.test.ts`,
`features/scribe/scribe.test.tsx`, `lib/files.test.ts`, `store/attachments.test.ts`.
`cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`,
`cargo test --workspace --locked`, `pnpm biome ci .`, `pnpm typecheck`, `pnpm test`
(519 passed, 2 skipped) pass. Not tried in the app; Google push not tried against Google.
Schema 15: the sync server must be updated with the app.

**Release 0.21.0** (2026-11-14, on `main`; notes `docs/releases/0.21.0.md`): agents may
edit the user's tasks. Its `the_users_tasks_are_mostly_off_limits` test still expected the
old rule (another task of the user's left unchanged); updated and renamed
`the_users_tasks_can_be_edited_within_limits`.

**MCP: agents edit the user's tasks** (2026-11-14, branch `worktree-mcp-edit-personal-tasks`,
released in 0.21.0; ADR 017 amended): `update_task` now changes the user's own tasks too
(title, description, priority, prerequisites, any status), anywhere. Kept: the session's
task is never marked done by the agent, and the session's subtree is never cancelled.
Settings → Agents → _Let agents edit my tasks_ (`AgentSettings::edit_user_tasks`, default
on) turns it off: the app passes `--no-edit-user-tasks` and the old rule applies. The
remote MCP on the sync server has no setting and allows edits. The work was left
uncommitted by another session and taken over for the release. Tests:
`with_editing_turned_off_the_users_tasks_keep_to_their_status` (crates/mcp), config
default, the settings checkbox (`agentSettings.test.tsx`). Not tried in the app.

**Release 0.20.1** (2026-11-13, branch `zen-stones-icon`, then `main`; notes
`docs/releases/0.20.1.md`): new app icon, a eucalyptus zen stone stack, as the native icon
(`src-tauri/icons`, `app-icon.png`, via `scripts/generate-app-icons.mjs` from a 1024 px
source with ~6% margin) and the in-app logo (`app-icons/app-zen-stones`, the `logo`
slot's `initial`, in RELEASE_FILES). Its trimmed source is
`scripts/asset-pack/extra/app-icons/app-zen-stones.png`; `import.sh` now includes that
folder so re-importing the zip keeps it. ADR 019 amended. Not tried in the app.

**Release 0.20.0** (2026-11-13, on `release/0.20.0`, then `main`; notes
`docs/releases/0.20.0.md`): M17 remote MCP and safe public sync (PR #5) and the
`create_project` / `create_epic` MCP tools. The iPhone branches (`p0-phone-core`,
`p1-ios-walking-skeleton`) stay out. No schema change (14). The release body in
`release.yml` still carried the 0.18.0 text (0.19.0 shipped with it); rewritten.

**MCP: create projects and epics** (2026-11-13, branch `mcp-create-project-epic` from
`main`, released in 0.20.0; ADR 017 amended): new tools `create_project` (name, `area_id`,
color) and `create_epic` (name, `project_id` defaulting to the session task's unless
`no_project`, description, target date) over the existing core commands. What they create
is the user's (no owner field); a same-named one in the same place is returned instead of
a duplicate. An earlier agent session reported this done but its work was never committed
(task `01a1d524…`). Tests: `creates_projects_in_areas_without_duplicates`,
`creates_epics_in_the_session_project_by_default` in `crates/mcp/tests/tools.rs`.

**M17 remote MCP** (2026-11-13, branch `m17-remote-mcp`, ADR 024): the sync server serves
the MCP tools at `POST /mcp` (rmcp Streamable HTTP, stateless, JSON) when `TM_MCP=on`, for
claude.ai and the mobile apps. `TaskServer::shared` runs on the server's own store
(`AppState::store` is now `Arc<Mutex<Store>>`); a write hook announces the new head on
`/events` and kicks the calendar runner. Auth: the server is an OAuth resource server for
Authelia: 401 + `WWW-Authenticate: Bearer resource_metadata=…`, RFC 9728 metadata at
`/.well-known/oauth-protected-resource[/mcp]`, `Oidc::verify_access` checks RFC 9068 access
tokens (`typ: at+jwt`, issuer, audience `<public>/mcp`, expiry, `client_id` in
`TM_MCP_OAUTH_CLIENTS`, allowed groups); server tokens need `api:write`. Setup:
docs/mcp.md section 5 (Authelia client, public Traefik router for `/mcp` only). Tests:
5 end-to-end in `crates/server/tests/server.rs` (challenge and metadata, a tool write that
syncs to a device and is announced, nine refused tokens, server token scopes, off by
default), config tests. Not yet tried against real Authelia and claude.ai: check whether
Claude sends `resource` and Authelia accepts it, the access token's `aud`, refresh token
lifetime (Authelia default 1 h 30 min idle) and rotation. Homelab changes not made yet.
Public sync: sync routes now check the token in a `route_layer` before the body is read
(an anonymous 64 MB push was buffered before); test
`an_anonymous_upload_is_refused_before_its_body_is_read`.

**Release 0.18.0** (2026-11-12, on `release/0.18.0`, then `main`; notes
`docs/releases/0.18.0.md`): integrates the uncommitted worktree work: several timers at once
(`worktree-multi-timers`), project folder git detection (`worktree-git-folder-detection`),
quick capture Ctrl+Enter (`worktree-capture-ctrl-enter`), Copy task id
(`worktree-task-copy-id`), Files page thumbnails (`worktree-files-preview`), tighter Lineage
header (`worktree-lineage-canvas-space`), and busy spinners on Sync now / Back up now. The
sync settings test now queries the status line ("Syncing…" also labels the button). No
schema change (14). `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets
-- -D warnings`, `cargo test --workspace --locked`, `pnpm biome check .`, `pnpm typecheck`,
`pnpm test` (500 passed, 2 skipped) pass on the integrated branch. Not tried in the app.

**Project folder: git repository detection** (2026-11-12, worktree branch
`worktree-git-folder-detection`, ADR 017 amended): shell command `project_git` reads the
project folder with the system's git where agents run (native or WSL): repository root,
branch, short commit, latest tag (the release) and commits since it, uncommitted changes;
`null` when there is no folder, no repository or no git. The project page shows
"v0.16.1 +2 · main" beside the folder button (details in its tooltip and menu), and
nothing when the folder is not a repository. Read on open, on folder change, on window
focus. Tests: `agents/git.rs` (parsing, native/WSL commands), `agents/mod.rs` (a real
temporary repository), `features/agents/repo.test.ts`, `agents.test.tsx` ("shows the
release and branch…"). `cargo clippy --workspace --all-targets -- -D warnings`,
`cargo test --workspace --locked`, `cargo fmt --check`, `pnpm biome check .`,
`pnpm typecheck`, `pnpm test` (496 passed, 2 skipped) pass. Not tried in the app, nor on
Windows/WSL.

**Pending-work integration** (2026-11-12): the Files page, Agents page updates,
board selection/drag and reset work below were checked together before committing.
`cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace --locked`,
`cargo fmt --check`, `pnpm biome check .`, `pnpm typecheck` and `pnpm test` pass
(492 frontend tests passed, 2 skipped). Earlier "not run yet" notes below describe
the individual work sessions and are superseded by this integration check.

**Release 0.17.1** (2026-11-12, on `main`; notes `docs/releases/0.17.1.md`): 0.17.0 was
tagged but its release build stopped at `pnpm biome ci .` (progress.md, edited after the
local biome run), so it was never published; 0.17.1 is the same release. Run the checks
after the last edit, `biome ci` included.

**Release 0.17.0** (2026-11-12, tagged, never published; notes `docs/releases/0.17.0.md`): Files page,
Claude plan usage and sessions by day on the Agents page, MCP session filters, 3-day calendar,
calendar filter picklists, Reset view, multi-selection drag, Lineage lanes for epics in view.
No migration (schema 14). Checks before tagging: `cargo fmt --check`, clippy (`-D warnings`,
all targets), `cargo test --workspace --locked`, `pnpm biome check .`, `pnpm typecheck`,
`pnpm test`.

**Agent runs stopped by the plan limit, finished** (2026-11-12, uncommitted on `main`): three
agent sessions failed at 15:03–15:07 on Claude's 5-hour limit. The 3-day view was already
done (below). The other two:
- Calendar tray filter (the plan focus) takes several projects, epics and statuses: `MultiPick`
  checklists like the list/board filter bar, with "Inbox" and "No epic". `PlanFocus` is now
  `projectIds`/`epicIds`/`statusIds`; `readFocus` reads the single values saved before.
  Tests: `planner.test.ts` (lists, `readFocus`), `calendar.test.tsx` ("picks several statuses").
- Lineage lanes by epic: a lane shows only when it holds cards in view; an empty epic (or
  "No epic") lane only when picked in the Epic filter, to drop cards into. Before, every
  active epic of the scope had a lane. Same for "No project" in lanes by project.
  Test: `LineagePage.test.tsx` ("shows an empty epic lane only when…").
  `pnpm biome check .`, `pnpm typecheck` and `pnpm test` (495 passed, 2 skipped) pass; no Rust
  changed, so cargo was not run. Not tried in the app.

**Three-day calendar view** (2026-11-12): the calendar range selector now
has **3 days**, initially today plus two days. Previous/next moves by three days;
Today returns to the current range. The view shares the timed grid, day lanes,
planning and event loading with the existing day/week views. Date math and UI tests
cover month boundaries, event range, navigation and mode persistence.

**MCP agent run filtering and pagination** (2026-11-12):
`list_agent_sessions` reads live session history newest first, with `state`, `task_id`,
`project_id` and `latest_only` filters. The latest filter selects each task's newest
session before checking its state, so `state: "failed", latest_only: true` finds tasks
whose latest run failed. JSON rows include task title/status, session state and times,
and compact summary/error; `next_cursor` pages through results. `list_tasks` now returns
a `next_cursor` when its 200-row limit leaves more tasks. MCP integration tests cover
the filters and both cursors; `docs/mcp.md` explains usage. `cargo test --workspace
--locked`, `cargo clippy -p taskmaster-mcp --all-targets -- -D warnings`,
`cargo fmt --check`, `pnpm biome check .`, `pnpm typecheck` and `pnpm test` pass.
A live stdio MCP call returned paginated failed sessions.

**Settings → Files** (2026-11-12, on `files-page`; ADR 023): lists content
on this device and the sync server, with storage totals, unused cleanup, age and size
filters, sorting, task links, description warnings, multiselect and a permanent-delete
confirmation. Deleting removes the file's attachments in one undoable batch, purges its
local content and propagates a tombstone through the server on sync; other devices drop
unused copies after pulling. Live attachments protect content; backups retain copies.
The page stays usable with an older server, but its server files are unavailable until
that server updates. Tests cover core, server, sync, pure frontend logic and page deletion.
Integrated-tree checks pass: `cargo clippy -- -D warnings`, `cargo test`, `cargo fmt --check`,
`pnpm biome check .`, `pnpm typecheck` and `pnpm test` (490 passed, 2 skipped). Tauri dev compiled
and opened the app; a temporary development navigation requested the Files route without
logged runtime errors, then was removed. The shared desktop capture did not show the Files
window, so visual and pointer interaction remain unverified.

**Agents page: recent sessions by day** (2026-11-12, uncommitted on `main`): Recent
sessions are split under day dividers ("Today", "Yesterday", "Monday, Nov 9", with the
year when not this one), each with the day's session count and cost; rows under a divider
show the start time instead of "3 h ago". Every session row (Active too) shows its task's
project (mark + name, "Inbox" without one) and epic (shape + name, in its color); the
project is left out when the page is focused on one project. Days are the local day a
session started (`sessionsByDay`, `formatDayHeading` in `features/agents/sessions.ts`).
Tests: `sessions.test.ts` ("days"), `agents.test.tsx` ("groups recent sessions by day…").
**Not run yet**: the agent session could not run pnpm or vitest (approval needed).

**Agents page: Claude plan usage** (2026-11-12, uncommitted on `main`): a "Claude plan"
section shows the 5-hour window and the weekly windows (all models; Opus/Sonnet once used)
as meters with "% left" and when each resets, like Claude Code's `/usage`. The shell command
`claude_plan_usage` (`agents/plan.rs`) reads Claude Code's OAuth sign-in where agents run
and asks `api.anthropic.com/api/oauth/usage` (undocumented; read leniently); it never
refreshes or writes the token. Read on open, every 5 minutes, and with Refresh. ADR 017
amended. Rust tests (credentials, answer parsing, RFC 3339) and an ignored live test
(`cargo test -p taskmaster-desktop live_plan -- --ignored --nocapture`, which worked against
a real Pro sign-in); `cargo test`, clippy and fmt pass. **Not run yet**: pnpm (tsc, biome,
vitest) needed approval; new tests in `usage.test.ts` and `agents.test.tsx`.

**Reset view** (2026-11-12, uncommitted on `main`): Display popover → "Reset view" in list
and board (built-in and saved views). It brings back the default display (filters, group,
sort, swimlanes, show toggles) but keeps the layout and a saved view's lineage. It also
clears the search, folded groups and subtasks, and the selection. On the board it forgets
the widths and collapsed state of the board's columns (`clearColumnPrefs`), so they open
and share the width equally again, and the hand-made lane choices (`clearLaneChoices`),
then remounts `BoardView` (`key`) so it reads them. Column prefs are per status and shared
by every board, so resetting one board resets the columns everywhere. For a saved view the
reset is a draft (Revert/Save view). Tests: app tests "resets the view…" (board) and
"reset view" (list), unit tests in `useBoardColumns.test.ts` and `useCollapsedLanes.test.ts`.
**Not run yet**: the agent session could not run pnpm or vitest (approval needed).

**Drag a multi-selection on the board** (2026-11-12, uncommitted on `main`): dragging a
card that is part of the multi-selection drags every picked card. The others leave their
cells during the drag; the overlay shows a stack and the count. On a drop they land
together around the dropped card, in board order (lane by lane, column by column), each
taking the column and lane: `moveCards` in `store/actions.ts`, one batch (`moveCard` now
calls it), ranks from `ranksForDrop`, which takes several adjacent cards. Dropped on the
sidebar (project, epic, Today) or the side panel's "subtask" zone, it applies to every
dragged task that can take it, in one batch (`applyTaskDrop` with ids, `updateTasks`, new
`setParents`; a picked subtask of a picked task stays under it). "Parent of" takes one
task only, so that zone is off for a group (`droppable`). `startTaskDrag(id, along)`
carries the group. Tests: `lib/board.test.ts`, `store/board.test.ts` ("moveCards"),
`features/shell/taskDrop.test.ts`, `features/board/BoardView.test.ts`. The list view has no
drag at all, so this is board only. **Not run yet**: no pnpm/tsc/vitest/biome in the agent
session (approval needed); not tried in the app.

**Quick capture: Ctrl+Enter saves and closes the expanded editor** (2026-11-12, branch
`worktree-capture-ctrl-enter`): in the editor Shift+Enter opens, Ctrl+Enter (or Cmd+Enter)
blurs the focused field (fields save on blur, so the text being typed is committed) and
hides the window. The listener runs in the capture phase so CodeMirror's own Mod-Enter
(insert blank line) never sees it. Header hint updated. Test in
`features/capture/captureWindow.test.tsx`. **Not run yet**: no pnpm/vitest/biome in the
agent session (approval needed); not tried in the app.

**Release 0.16.1** (2026-11-12, on `release/0.16.1`, then `main`; notes `docs/releases/0.16.1.md`): the 0.16.0 release build never ran
(its `release` workflow failed at the Rust format check, which the integration had not run),
so 0.16.0 has no installers or update. 0.16.1 formats the 0.16.0 merges and adds:
- Quick capture: the panel has rounded corners (`rounded-xl`). The capture window is
  `transparent` in `tauri.conf.json` and both platform configs (they replace the window
  list, see the `*_config_only_drops_the_main_frame` tests); `main.tsx` puts
  `capture-window` on `<html>` so `index.css` clears the page background there. macOS
  needs `macOSPrivateApi` for transparent windows (not enabled), so its corners stay square.
- Calendar: replanning and a daily review (ADR 013 amended). New block outcome `missed`
  (not worked on; logs nothing; the task is back to be planned) in the core, with
  migration **0014** (no data change; bumps the schema to 14 so 0.16.0 servers refuse the
  sync instead of failing on `missed`). The block menu has Done, Cancelled, "Worked,
  replan", "Not done, replan" and Planned; the replan choices ask for later today, the
  next working day, a picked time, or not now (`features/calendar/BlockOutcome.tsx`,
  slots in `lib/replan.ts`). **Review** in the calendar header goes through the blocks of
  the last 7 days that ended still planned (`DayReview.tsx`). Tests: `lib/replan.test.ts`,
  `calendar.test.tsx`, core `time_blocks.rs` and `calendar_sync.rs` (missed takes the
  Google event away). Limits: replanning sees calendar events of the shown range only
  (a day view does not know tomorrow's events); the new block keeps the old length.

**Release 0.16.0** (2026-11-12, on `release/0.16.0`, then `main`): integrates the seven feature
branches that were not in main or had uncommitted work (agent timer, Agents page usage and
spend limits, multi-select, saved Lineage views, drag a card onto the side panel, property
order, paper sounds). Each uncommitted worktree was committed on its own `worktree-*` branch
first; the agent sessions had not run cargo or pnpm, so this release ran the checks:
clippy (`-D warnings`, all targets), `cargo test --workspace`, `pnpm biome check`,
`pnpm test` and `tsc --noEmit`. Fixes made on the way: `ViewChange::Spec` boxed (clippy
large variant after `ViewSpec` grew), biome formatting, and a Resume test that now expects
the timer's move to in progress. Schema **13** (migration 0013, agent session duration):
desktops and sync servers sync only with each other. Notes: `docs/releases/0.16.0.md`.
Not in this release: the iPhone work on `p0-phone-core` and `p1-ios-walking-skeleton`
(their ADR 022 would clash with the saved-views ADR 022 when merged; renumber it then).
The "not run yet" notes in the entries below are superseded: the checks ran at 0.16.0.

**Paper sounds** (2026-11-11, released in 0.16.0): on the parchment
theme a sheet crumples when a task opens (side panel or full page; not for a task just
created), a quill scribbles when a task is created (`createTask`, so capture too) and the
sheet burns when one is deleted (`deleteTask`). Synthesized with the Web Audio API from
filtered noise (`lib/sounds.ts`): no audio files, no dependency. Settings → Appearance
"Paper sounds" toggle, on by default, per machine (`task-master.sounds`); silent on dark
and clean. Unit tests `lib/sounds.test.ts`. Not listened to yet: needs a by-ear check
in the app (`pnpm dev`, Parchment theme) and tuning of the sounds in `lib/sounds.ts`.
**Agent runs time the task** (2026-11-11, branch `worktree-agent-timer`): sending a task to an
agent (Send to agent, a follow-up reply, Resume) starts the work timer on it, tied to the
session (`RunningTimer.session_id`). When that session is done, failed, stopped or interrupted
the timer stops and logs the run up to the session's `ended_at` (`agentTimerEnd`,
`followAgentTimer` in `store/actions.ts`, run by the main window only). Continuing in a
terminal keeps it running. Like a hand-started timer, it stops the timer on another task; a
timer the user starts by hand afterwards is not stopped by the session. If the task's timer
was already running, it keeps its start and now follows the session. Store tests in
`store/timer.test.ts`. pnpm checks could not run in the agent session (approval needed).
**Lineage: drag a card onto the side panel** (2026-11-11, released in 0.16.0): with a card selected, dragging another card from the canvas over the side panel
turns the panel into four drop zones: its parent, a subtask, a prerequisite, a dependent
(zones that would duplicate a link or make a loop are dimmed and ignore the drop). Dropping
on the panel never moves the card: it goes back where the drag started. Nothing selected,
or the selected card itself dragged: the overlay says so. `LineageCanvas` gains
`onCardDrag`/`onCardDrop` (client coordinates); `LineagePage` hit-tests with
`document.elementFromPoint` (`[data-lineage-panel]`, `[data-drop-zone]`). Test in
`LineagePage.test.tsx`. **Not run yet**: the agent session could not run pnpm (approval), so
`pnpm biome check` and `pnpm test` are still to do.
**Multi-select in list and board** (2026-11-11, released in 0.16.0):
Ctrl/Cmd+click on a list row's title or a board card adds it to a selection, Shift+click
picks the range from the last one (list: row order; board: lane by lane, column by
column), Ctrl+A selects every task in the view, Esc clears (the side panel stays open). The
task open in the panel is where the first Ctrl/Shift+click starts. A plain click still opens
a task and drops the selection. While tasks are picked a bar at the bottom of the view sets
status, priority, project, epic, due date or tags (add to all / take off all) on all of
them, or deletes them; each is one `execute` batch, so one Ctrl+Z (`updateTasks`,
`setTaggedMany`, `deleteTasks` in `store/actions.ts`; a picked subtask of a picked parent
goes with it). Tasks that leave the view leave the selection; folding a group does not.
`lib/selection.ts` (unit tests), `features/shell/BulkBar.tsx`, `listedIds` in
`lib/views.ts`; store tests `store/bulk.test.ts`, app tests "multi-select". **Not yet
run**: the agent session could not install node_modules in the worktree (pnpm needed
approval), so `pnpm biome check` and `pnpm test` still have to run; no Rust changes.
**Saved Lineage views** (2026-11-11, released in 0.16.0): the
Lineage page header has "Save as view": it names and saves the page's filters, focus task
and card layout (positions, lane positions, pinned cards, folded lanes; no camera) as a
saved view (ADR 022, `ViewSpec.lineage`). It is listed under Saved views with the Lineage
icon and opens on the Lineage page; edits are a draft (Revert / Save view), the title
renames, "Delete view" removes it. Cards follow the filters; only visible cards keep a
place. `features/lineage/saved.ts` (unit tests), `LineageCanvas` takes `layout`,
`onPersist`, `onEdit`; core validation and tests in `crates/core/tests/store.rs`, page test
in `LineagePage.test.tsx`. **Not compiled or tested yet** (the agent session could not run
cargo or pnpm): regenerate `bindings.ts` (`cargo test -p taskmaster-desktop export_bindings`,
or the full `cargo test`), then clippy, `pnpm biome check`, `pnpm test`.
**Agents page: cost, time and spend limits** (2026-11-11, released in 0.16.0): the Agents page filters by project and period (Today, This week, This month,
All time; kept in localStorage) and shows tiles for spend, agent time, sessions and turns,
a by-project table (click a project to focus it), and a meter per spend limit with what is
left. Sessions record how long the agent worked (`agent_sessions.duration_ms`, migration
0013, summed from Claude Code's per-run `duration_ms` like cost). Settings → Agents has
spend limits per day/week/month (`AgentSettings.limits`, config.json); Send to agent asks
"Start anyway" once one is spent. ADR 017 amended. Helpers in `features/agents/usage.ts`
(unit tests), app tests in `agents.test.tsx` and `agentSettings.test.tsx`, Rust tests in
core `tests/agents.rs`, `agents/mod.rs`, `agents/stream.rs`, `config.rs`.
**Not run yet**: the session could not run cargo or pnpm, so `bindings.ts` is not
regenerated (`cargo test` does it) and no check has run (clippy, cargo test, biome, pnpm test).

**task-master in your own Claude** (2026-11-11, on `main`, released in 0.15.0): `task-master-mcp`
needs no `--db` any more: it opens `$TASK_MASTER_DB`, else the app's database on this
device (config.json `data_dir`, else the OS app-data folder; `crates/mcp/src/locate.rs`,
unit tests). `--show-db` prints that path. Without a session the server's instructions
describe standalone use (read everything, agent tasks only, the user's tasks read-only).
`docs/mcp.md`: adding it to Claude Code / Claude Desktop per OS, how tools get picked,
versions, other computers; ADR 017 amended. Live check: stdio handshake and
`list_projects` against the WSL database. The Windows `.exe` with this change is not
built yet (next release); under WSL interop it sees `%APPDATA%` (checked).

**Fold the description** (2026-11-11, on `main`, released in 0.15.0): the Description section of
the side panel and the full task page has a chevron header that folds it; folded, the
header shows the description's first line of text. The choice is kept apart for the panel
and the page and remembered on this machine (`task-master.description.folded`); a task
just created (cursor in its description) opens it without changing the choice. The page
now shows a "Description" header too. `features/task-detail/useDescriptionFolded.ts`,
unit tests beside it. Checks run at the 0.15.0 release.

**Agent directive** (2026-11-11, on `main`, released in 0.15.0): Settings → Agents has a
"Directive" text box, standing instructions for every agent this device starts. It is
kept in `config.json` (`AgentSettings.directive`, per device like the other agent
settings, blank saved as none) and `session_rules` appends it to the app's rules under
"# The user's standing instructions", so it goes into `--append-system-prompt-file` of
each new session (resumed runs keep the system prompt they started with). Unit tests in
`agents/mod.rs`, `config.rs` and `agentSettings.test.tsx`. Checks run at the 0.15.0 release.

**Lineage side panel readable** (2026-11-11, on `main`, released in 0.15.0): with a card selected,
each search/browse row in the 320px panel put four link chips (Prereq, Dependent, Parent,
Subtask) beside the title, squeezing the title to a few pixels. Rows now show the title on
its own line (up to two lines, full title in the tooltip) and the chips wrapped below; the
panel is 384px (at most 45% of the page); the result lists no longer scroll inside the
scrolling panel. `SearchResult` in `features/lineage/LineagePage.tsx`. Checks run at the 0.15.0 release.

**Subtasks all the way down** (2026-11-11, on `main`, released in 0.15.0): the list nests
subtasks at any depth (it used to stop at two levels and drop grandchildren). Every row
with subtasks in the view has a chevron to unroll or fold it; top-level rows start
unrolled, deeper ones folded. "Show subtasks" in Display (shared with the board, where it
already showed every level as cards) now also shows in list mode and unrolls every level;
toggling it drops the hand choices. Indentation is capped at 8 levels. `buildRows` and
`isRowExpanded` in `lib/views.ts`, unit tests in `views.test.ts`. Checks run at the 0.15.0 release.

**MCP: calendar and lineage tools** (2026-11-11, on `main`, released in 0.15.0): the agent MCP
server gains `get_calendar`, `schedule_block`, `update_block` (`crates/mcp/src/calendar.rs`)
and `get_lineage`, `link_tasks` (`crates/mcp/src/lineage.rs`); see ADR 017 "Calendar and
Lineage tools". Writes keep the session scope rule. Unit tests in `calendar.rs`, end-to-end
tests in `crates/mcp/tests/tools.rs`. Checks run at the 0.15.0 release.

**Default project picker** (2026-11-11, on `main`, released in 0.15.0): Settings → Adding tasks
used a native `<select>` (OS-styled dropdown); it now uses the app's `Select` with project
color dots, like the other settings. Checks run at the 0.15.0 release.

**Quick-capture window follows the theme** (2026-11-11, on `main`, released in 0.15.0): the capture
window is created hidden at app start and read theme/weathering only then, so after
switching away from parchment in Settings it kept the parchment look. `lib/appearance.ts`
(`followAppearance`) re-applies on `storage` events, and `main.tsx` re-applies on each
`captureOpened`. Unit test `appearance.test.ts`. Checks run at the 0.15.0 release.

**Work timer** (2026-11-11, on `main`, released in 0.15.0): "Start timer" on the task page and
side panel (Time row) runs one timer per machine (localStorage, `lib/timer.ts`, synced to
the capture window through `storage` events); a to-do or backlog task moves to the first
in-progress status. Stop logs the run as `worked` time blocks (ADR 013; under a minute is
dropped, over 24 h is split; one undoable batch), so it shows on the calendar. The task
shows "N logged (of estimate)"; a pill at the bottom of the sidebar (and the rail) shows
the running task and clock, opens the task and stops it. Starting on another task stops
and logs the running one. Actions `startTimer`/`stopTimer`/`logWork` in `store/actions.ts`;
unit, store and app tests. Checks run at the 0.15.0 release.

**Add a task from a swimlane** (2026-11-10, on `main`, released in 0.15.0): a small "+" by each
swimlane's name on the board opens a title field; Enter adds a task to that lane (its
epic, project or priority, on top of the view's capture defaults; an epic lane outside a
project uses the epic's home project) and keeps the field for the next one. A collapsed
lane opens. `laneFields` in `lib/board.ts`, unit and app tests. Checks run at the 0.15.0 release.

**Subtask click on the full task page** (2026-11-10, on `main`, released in 0.15.0): clicking a
subtask (or a dependency, or a palette result) on `/task/:id` only set `?task=`, and that
page renders no side panel, so nothing happened. `useOpenTask` now navigates to the
clicked task's full page when on `/task/`. Regression test in `app.test.tsx`. Checks run at the
0.15.0 release.

**Calendar tray filter and width** (2026-11-10, on `main`, released in 0.14.0): the plan's focus
selects (project, epic, open status) moved from the Plan bar into the calendar's task tray
as a collapsible "Filter" with a "Clear filter" button, and now narrow the tray in every
mode, not only in Plan mode; the plan still draws from the same focus (one remembered
setting, `task-master.calendar-plan`). The tray's right edge drags to resize it (200 to
640 px, remembered in `task-master.calendar-tray-width`, double-click resets). Tests in
`calendar.test.tsx` written but not run in that session (no permission to run pnpm).

**Clean theme** (2026-11-10, on `main`, released in 0.14.0; ADR 021): a fourth theme in Settings →
Appearance, a plain Notion-like light look: white pages, grey sidebar, charcoal ink, blue
accent, Inter (bundled, `@fontsource-variable/inter` 5.3.0), lucide line icons in place of
the medieval glyphs (project engravings too), no textures, ornaments or drop caps, a plain
logo, plain Metrics wording.
"Follow the system" can pair Dark with Clean or Parchment. Checked with headless screenshots
of the showcase (`showcase.html?theme=clean`); not yet seen in the real app or on Windows.

**Update pill fix** (2026-11-10, on `main`, released in 0.14.0): the sidebar "Update to X" pill only
linked to `/settings` (the General category), so clicking it seemed to do nothing. It now
starts the download (or restarts when ready) and opens Settings → About, and stays visible
with the progress while downloading. Test in `app.test.tsx`.

**WSL agent fix** (2026-11-09, on `main`, uncommitted): runs and "Open in terminal" with the
WSL runtime failed with `execvpe(claude) failed` because `wsl.exe --exec` runs no shell, so
the profile's PATH (`~/.local/bin`) is missing, and the native NotFound retry never fired
(wsl.exe itself started). A bare `claude_path` is now resolved once per distro through the
login shell (`$SHELL`, else the passwd shell) before a WSL launch. Not yet verified on Windows.

**M16 Agent sessions** (ADR 017) is merged into `main` (from `m16-agent-sessions`):
"Send to Claude" from a task, headless Claude Code runs with a live status, an MCP server
for agents to track their work, and agent-owned tasks hidden from the user's views. Steps
1 to 5 done and checked by hand on Linux. Not yet verified: the WSL runtime and Windows
Terminal on Windows (unit-tested command lines only), and the Windows/macOS installers
with the sidecar, which only release.yml builds. Migration 0010 bumps the schema, so the
sync server must be upgraded with the desktops (replicas sync only at one version).

**v0.7.0** is prepared on `main`: agent sessions and the bundled MCP server, Review
workflow (schema 11), freeform Lineage canvas, settings categories, medieval icons,
sidebar and board polish, calendar popup fixes and public OAuth project pages. The
client and sync server share the release tag and must be upgraded together. Google
Calendar setup and enabling GitHub Pages remain user configuration steps.

**M10 Google Calendar sync**, branch `m10-google-calendar`: merged to `main` with M9 and
released as **v0.4.0** (2026-11-05). Next: the user creates their OAuth client
(`docs/google-calendar.md`) and tries it in the real app; see "Not yet verified".

**M9 Calendar**: merged to `main` (`c9dc9b6`, not pushed). Plan Phase 4 started early at
the user's request (it skips the plan's gate: two weeks of daily use, Phases 2 and 3).

**M8 Attachments**, branch `m8-attachments` (from `main`): markdown preview, pasted
images and file attachments, the Windows title bar and the parchment rubric colors.
Merged to `main` and released as **v0.3.0** (2026-11-05). Next: install the update on
Windows (Settings → About and updates) and run the hands-on checks below.

**Windows title bar** (same working tree, ADR 012): the main window is frameless on
Windows and the app draws its own title bar. Done, pending a check on Windows.

**M7 Redesign**: done, including in-app updates (version 0.2.0). Left: install 0.2.0 by
hand once on Windows, then check the redesign in both themes and that 0.2.1 arrives
through the update button.

### Previous

**M6 Hardening**, branch `m6-hardening` (stacked on `m5-speed`): done, pending review, the
GitHub mirror setup and hands-on checks. The MVP milestones are complete; next is using
the app daily for two weeks before Phase 2 (plan section 10).

## Done

### P1 on the Mac: walking skeleton brought up to `main` and run in the simulator (2026-11-19, branch `p1-ios-mac`)

- Branch `p1-ios-mac` from `origin/p1-ios-walking-skeleton` (on `p0-phone-core`), `main`
  merged in. The iPhone ADR was ADR 030 (`main`'s ADR 022 is saved Lineage views), then ADR 036, now **ADR 040** (`main`'s 030 is Outlook);
  references renamed.
- Merge: the sync round keeps `main`'s purges (sent after the push, dropped after the
  pull) and downloads content only with `Files::All` (the phone fetches on demand);
  Settings → Files on the desktop (`files_overview`) reads the account through the
  engine's `Host`. The desktop keeps `main`'s behaviour otherwise; the desktop sync loop
  is still the moved one from P0, **not yet checked by hand**.
- Views in the core caught up with 0.15.0's nested subtasks: rows at any depth,
  `expanded` per row, `ViewOptions::expanded_tasks`, `show_subtasks`. The shared vectors
  encode `expanded`, have three new nesting cases and the snapshot's new `meetings` and
  `terminal_sessions`; desktop and core agree (50 vector tests each side).
- Sync engine fix (`crates/client/src/engine.rs`): the watcher drops announcements while
  a round runs, so a push that landed after the round's pull waited for the next cycle.
  A round now notes the heads announced while it ran and goes again when one is newer
  than what it pulled. Found by `crates/mobile`'s two-phones test, which failed on macOS
  every time (two loops' rounds overlapped); applies to the desktop too.
- `scripts/ios/build-xcframework.sh` calls `rustup` only where it exists (CI); in
  devenv it checks the target's std is installed. `scripts/ios/test-kit.sh` also runs on
  macOS: the package tests on the booted simulator, with a clean PATH (devenv's Nix `ld`
  breaks `xcodebuild`: `-objc_abi_version '-Xlinker' not supported`).
- `apps/ios/project.yml` for Xcode 27: `EXCLUDED_ARCHS[sdk=iphonesimulator*] = x86_64`
  (the Rust slice is arm64; a generic simulator build failed to find `TaskMasterKit`),
  `PRODUCT_NAME` on the UI test target (Xcode 27 left it empty:
  `-Runner.app/PlugIns/.xctest`), `ALWAYS_SEARCH_USER_PATHS = NO`.
- Run here: `scripts/ios/generate-bindings.sh`, `scripts/ios/build-xcframework.sh sim`,
  `xcodegen` in `apps/ios`, the app on the iPhone 18 Pro simulator (XcodeBuildMCP)
  against a local server seeded by `crates/mobile/examples/replica.rs` like CI: the
  Inbox shows the seeded tasks, sync reads "up to date". UI test
  `testSyncsWithTheServerAndAddsATask` passes and the server has the phone's task;
  TaskMasterKit tests pass on the simulator (4). The SwiftUI code compiled unchanged.
- **devenv on macOS, a clean build of the desktop fails** (affects `main` too, where the
  checks probably passed on a warm `target/`): the Nix clang wrapper still compiles and
  links with its macOS 14.4 SDK, whisper.cpp's CMake picks Xcode's SDK, clang 21 rejects
  those headers, and with Xcode's clang the link misses `MTLResidencySetDescriptor`
  (macOS 15 Metal). Workaround used for every check here:
  `CC=/usr/bin/clang CXX=/usr/bin/clang++ CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER=/usr/bin/clang`.
  The fix belongs in `devenv.nix` on `main` (see Later).
- Checks pass (with that workaround): fmt, clippy, `cargo test --workspace` (342 passed,
  8 ignored), biome, typecheck, `pnpm test` (600 passed, 2 skipped), TaskMasterKit (4 on
  the simulator), the UI test. Under the cargo build's load many frontend tests time out
  at 5 s; run them on an idle machine.

### Task detail: property order (2026-11-11, released in 0.16.0)

- Side panel and task page now list properties in one fixed order: status, project, epic,
  priority, due, today, estimate, time, tags (the task page keeps the timer on its own
  row). The task page no longer moves set pills ahead of unset ones, so pills stay put.
  Checks not run yet: the background session could not install deps or run biome/vitest.

### Release 0.15.0 (2026-11-11)

- Work timer, folding descriptions, nested subtasks at any depth, add from a swimlane,
  agent directive, MCP for your own Claude plus calendar and lineage tools, and fixes
  (capture window theme, subtask clicks on the task page, Lineage panel, project picker).
  Merged with origin's 0.14.0. The iPhone branches (`p0-phone-core`,
  `p1-ios-walking-skeleton`) stay unmerged: P0 replaces the desktop sync client and needs
  a hands-on sync check first. Schema unchanged (12). Checks pass locally (fmt, clippy,
  cargo test, biome, typecheck, 409 frontend tests). Notes in `docs/releases/0.15.0.md`;
  tagged `v0.15.0`.

### P1 iOS walking skeleton, step 1: `crates/mobile` (2026-11-10, branch `p1-ios-walking-skeleton`, stacked on `p0-phone-core`)

- `crates/mobile` (new workspace member, `uniffi` 0.32.2 pinned; ADR 040): one `App`
  object for Swift. `open(dir, device_name)` (database, attachments and `account.json`
  in `dir`), `list(scope, day)` returning rows ready to draw, `capture` (the desktop's
  quick-capture syntax, new tags created in the same batch), `set_done`, `undo`, the sync
  account flow (`sync_connect`, `sync_set_token`, `sync_join`, `sync_now`, `sync_kick`,
  `sync_disconnect`, `sync_status`, `sync_refresh`), `start()` for the background loops,
  and a `Listener` implemented in Swift (`data_changed`, `sync_changed`). Attachments are
  fetched on demand. The crate does not use the workspace lints (generated FFI code is
  `unsafe`).
- UniFFI builds with the workspace toolchain (edition 2024, Rust 1.99.1) and
  `scripts/ios/generate-bindings.sh` writes the Swift bindings on Linux.
- Tests (`crates/mobile/tests/app.rs`): capture, list, done, undo and reopening from
  disk; two phones syncing through a token server by their own loops, the account
  surviving a restart. Checks pass: clippy, cargo test.
- **Swift on this machine**: Swift 6.4.2 through swiftly in `~/.local/share/swiftly`
  (`. ~/.local/share/swiftly/env.sh`; the shell profile was not changed). Arch lacks two
  libraries its build tool wants: `~/.local/share/swiftly/compat-lib` holds a link
  `libncurses.so.6` → the system's `libncursesw.so.6` and a copy of `libxml2.so.2` from
  the official `libxml2-legacy` package, both linked into the toolchain's
  `usr/lib/swift/linux`. `sudo pacman -S libxml2-legacy` would replace the copy.
- `apps/ios/TaskMasterKit` (Swift package, no SwiftUI): `Session` (the core, the day,
  change observers on the main actor), `TaskListModel`, `SyncModel`. Tests run on Linux
  against `target/debug`: `scripts/ios/test-kit.sh` (4 pass).
- The exported Rust object is `Core` (not `App`, which SwiftUI owns).
- `apps/ios/App` (SwiftUI): one list with an Inbox/Today/All switch, a capture field,
  done by tap or swipe, pull to sync, and a sync screen (address, token, merge or
  replace, status). `apps/ios/project.yml` (XcodeGen), `scripts/ios/build-xcframework.sh`,
  `apps/ios/UITests`, `crates/mobile/examples/replica.rs` (seeds a test server and checks
  what the phone sent).
- `.github/workflows/ios.yml`: `kit` (Linux) and `app` (macOS 26: simulator build, UI
  test against a server started in the job, screenshots and a video as artifacts).
- **Green on CI** (run 42837497708 on the GitHub mirror, commit `327f58c`): `kit`
  passes on Linux; `app` builds for the simulator with Xcode 26.6, and the UI test
  connects to the job's server, sees the tasks another replica seeded, adds a task,
  filters Today and reads "Up to date" on the sync screen; the job then finds the
  phone's task on the server. Artifact `ios-ui` holds the four screenshots, a video of
  the run and the logs. It took four pushes: missing folders for the generated bindings,
  the server binary not built, and a UI test lookup were the three fixes; the SwiftUI
  code compiled unchanged. The macOS job takes about 15 minutes.
- P1's goal is met. Still open from the plan's P1 list: the screenshot gallery in light,
  dark and two text sizes (today: four screenshots, light only), and the TestFlight job
  (waits for the developer account). `actions/upload-artifact@v4` warns about Node 20.
  OIDC sign-in and the token in the Keychain are P4.

### P0 phone core, step 2: sync engine, OIDC flow, attachments on demand (2026-11-10, branch `p0-phone-core`)

- `taskmaster_client::engine`: the sync schedule and account flow that lived in
  `src-tauri/src/server_sync.rs` (`Engine`: run and watch loops, `sync_now`, status,
  connect, token, join, disconnect, `finish_sign_in`), with a `Host` trait for what a
  shell supplies (store, saved account, period, status events, the backup before a
  replace, device name). `SyncAccount`, `SyncStatus` and `JoinMode` moved there (the
  client crate has an optional `specta` feature, same pinned version as the core).
- The desktop's `server_sync.rs` is now the `Host` implementation, the commands (same
  names and types; `bindings.ts` changed in doc comments only), and the loopback redirect.
- `taskmaster_client::oidc`: `begin(issuer, client_id, redirect)` → open `auth_url` →
  `finish(code)`; `code_from_redirect` reads a custom-scheme callback URL (the phone).
  The server needed no change: it only checks the ID token.
- `sync_with(.., Files::OnDemand)` skips attachment downloads; `fetch_file` (and
  `Engine::fetch_file`) gets one when it is opened. The desktop keeps downloading all.
- Tests: engine against a real test server in `crates/server/tests/server.rs` (two
  devices, replace, token, OIDC, the two loops carrying an edit), on-demand files, the
  custom-scheme redirect. Checks pass: clippy, cargo test, biome, typecheck, 430 frontend tests.
- **Not yet verified by hand**: desktop sync in the real app after the move (edit on one
  desktop arrives on the other, Sync now, sign out and OIDC sign in, Settings → Sync
  status while a round runs). The logic was moved, not rewritten, but only the tests ran.
- P0 is complete. Next: P1 (`crates/mobile` with UniFFI, `TaskMasterKit`, `ios.yml`).

### P0 phone core, step 1: views in the core (2026-11-10, branch `p0-phone-core`, uncommitted)

- `crates/core/src/views.rs`: `list_rows` and `board` as pure functions of a `Snapshot`, a
  `ViewSpec` and `ViewOptions` (today, UTC offset, collapsed groups and tasks), ported from
  `lib/views.ts` and `lib/board.ts`; `Store::list_rows` and `Store::board` on top. The
  desktop still evaluates views in TypeScript.
- Shared vectors `crates/core/test-vectors/views.json` (30 tasks, 35 list cases, 12 board
  cases). The expected rows are written by the desktop
  (`VITE_UPDATE_VECTORS=1 pnpm vitest run src/lib/views.vectors.test.ts`, then biome
  format) and checked by both sides (`views.vectors.test.ts`, `views::tests`).
- Differences from the desktop: a board lane has one cell per column (empty ones included)
  instead of a map; "closed today" uses the UTC offset passed in, not the machine's zone;
  lanes with equal rank and name are ordered by key.
- Checks pass: clippy, cargo test, biome, typecheck, 430 frontend tests.
- The core takes every path from its caller already (no home or environment lookups
  in `crates/core` or `crates/client`).

### Release 0.14.0 (2026-11-10)

- Clean theme (ADR 021, Inter bundled), calendar tray filter in every mode and resizable
  tray, the sidebar Update pill installs then restarts. Schema unchanged (12). Checks pass
  locally (clippy, cargo test, biome, typecheck, 383 frontend tests). Notes in
  `docs/releases/0.14.0.md`; tagged `v0.14.0`.

### Release 0.13.0 (2026-11-09)

- Calendar planner (Plan mode: focus, Suggest/Reshuffle/Approve), board cards dropped on
  the sidebar and the detail panel, idle swimlanes collapsed by default, Lineage "Show
  subtasks", dropdown typeahead, six more epic shapes. Schema unchanged (12). Checks pass
  locally (clippy, cargo test, biome, typecheck, 376 frontend tests). Notes in
  `docs/releases/0.13.0.md`; tagged `v0.13.0`.

### Board: idle swimlanes start collapsed (2026-11-09, on `main`, uncommitted)

- A swimlane whose cards are all done or cancelled starts collapsed. The lane's default
  follows its cards (a card moved in or reopened opens it); a lane opened or collapsed by
  hand keeps that choice. `task-master.board.lanes` is now `{laneKey: boolean}`; the
  earlier list of collapsed keys still loads (each as collapsed).
- Tests: `useCollapsedLanes.test.ts`, a new board test in `app.test.tsx`.

### Calendar: plan a day or a week (2026-11-09, branch `calendar-planner`, uncommitted)

- A **Plan** button in the Calendar header (day and week views) opens a planning bar: a
  focus (project or Inbox, epic, open status), working hours (9 AM to 5 PM by default) and
  a Weekends switch in the week view. The tray lists only the focus's tasks. Remembered on
  this machine (`task-master.calendar-plan`).
- **Suggest** draws a plan as dashed ghost blocks; **Reshuffle** draws another, × on a
  ghost leaves it out, **Approve** writes all of them as one batch of `create_time_block`
  commands (`scheduleBlocks`, one undo), **Clear** drops it. A plan belongs to the days it
  was made for; changing the focus, hours or range drops it.
- `lib/planner.ts` (pure, seeded random in tests): candidates are the user's open tasks
  in the focus, not on the calendar from now on, without open subtasks. Free time is the
  working hours from the next quarter hour, minus live blocks and timed Google events.
  Order is weighted random (priority; ×3 in progress, ×3 planned for the range, ×4
  overdue, ×3 due in range, ×1.5 due within a week after; ×0.25 waiting on open work
  outside the plan), then prerequisites first. Each task goes in the earliest slot of a day
  still under its equal share of the demand (so a light week is spread over its days), on
  or before its due date when shown; a long task is split into pieces of 30 min or more
  when no slot holds it. Tasks that don't fit are counted in the bar.
- Tests: `planner.test.ts` (11), two page tests in `calendar.test.tsx`. Checked in the
  showcase (`/showcase.html#/calendar`). No core change, no new dependency.

### Lineage: show or hide subtasks (2026-11-09, branch `card-drag-to-sidebar`, uncommitted)

- A "Show subtasks" checkbox in the Lineage filter bar (on by default) hides tasks with a
  parent from the canvas and from the panel's "Not on the canvas" list. Saved with the other
  Lineage filters (`subtasks` in `task-master.lineage-filter`); a task whose lineage is open
  stays visible even if it is a subtask. Their links to visible cards are hidden with them.
- Tests: `graph.test.ts` (filter), `LineagePage.test.tsx` (toggle and persistence).

### Board: drag cards to the sidebar and the detail panel (2026-11-09, branch `card-drag-to-sidebar`)

- A board card dropped on a sidebar project moves the task to that project, on an epic
  sets its epic, on Today puts it on today's list. Dropped on the open task's detail panel,
  it becomes a subtask (lower zone) or the parent (top strip) of that task. Each is one
  undoable write (`updateTask` / `setParent`); drops that change nothing or would make a
  cycle are not offered.
- Each view has its own `DndContext`, so these targets are not dnd-kit droppables:
  `features/shell/taskDrop.ts` marks them with `data-task-drop` and hit-tests the pointer
  (`elementsFromPoint`) during a drag; the board's collision detection yields while a
  target is under the pointer. Pointer drags only (keyboard drags stay on the board).
- Tests: `taskDrop.test.ts` (keys, `canDrop`, the writes). The drag itself is not tested
  (dnd-kit drags need layout) and has not been tried by hand yet.

### Release 0.12.0 (2026-11-09)

- Collapsible board swimlanes (hold-to-open while dragging), calendar blocks resizable
  from both edges with Shift+↑/↓, the epic color and shape picker. Schema unchanged (12).
  Checks pass locally (clippy, cargo test, biome, typecheck, 349 frontend tests). Notes in
  `docs/releases/0.12.0.md`; tagged `v0.12.0`.

### Board: collapsible swimlanes (2026-11-09)

- With swimlanes on, a lane's title is a toggle: collapsed, the lane shows its card count
  and a row of low strips, one per column, aligned with the columns. Cards dropped on a strip
  go on top of that cell. Collapsed lanes are remembered on this machine by lane key
  (`task-master.board.lanes`, e.g. `epic:<id>`), so an epic stays collapsed on every board.
- While dragging, holding a card over a collapsed lane for 1 s (`SPRING_OPEN_MS`) opens it
  until the drop, so the card can be placed among the lane's cards. The lane closes again
  after the drop.
- Tests: a collapse/persist/reopen test in `app.test.tsx`, `useCollapsedLanes.test.ts`.
  The hold-to-open drag is not covered by tests (dnd-kit drags need layout).

### Calendar: resize time blocks from both edges (2026-11-09)

- Blocks in the day/week grid resize from their top edge (start) as well as their bottom
  edge (end), on quarter hours, never shorter than 15 min. The handles are 8 px strips with
  a grip that shows on hover; while dragging, the block shows the new range and length.
  Blocks under ~28 px keep only the bottom handle, so they can still be moved.
- Releasing a resize no longer opens the block's menu. Shift+↑/↓ on a focused block
  shortens or lengthens it by 15 min.
- Three new tests in `calendar.test.tsx`.

### Epic page: color and shape picker (2026-11-09)

- The epic's mark beside its name opens a popover with the colors and shapes, like a
  project's icon, replacing the two Select menus in the details row.

### Release 0.11.0 (2026-11-09)

- Lineage lanes, pins, epic on cards, link removal, browsing and multi-value filters; the
  WSL agent fix; sync frequency in Sync settings; app icons in Settings; AGPL-3.0 license;
  new README. Schema unchanged (12). All CI checks pass locally (fmt, clippy, 212 Rust
  tests, bindings, biome, typecheck, 342 frontend tests). Notes in
  `docs/releases/0.11.0.md`; tagged `v0.11.0`.

### README with branding, screenshots and a quickstart (2026-11-09)

- README rewritten: banner and wordmark header, badges, features with three screenshots
  (board dark, Lineage lanes dark, Today light), quickstart (install table, first steps,
  optional setup), build from source, license. Images in `docs/images/` (WebP, ~240 KB).
- Screenshots come from `apps/desktop/showcase.html` (`src/showcase/`): the real UI on
  sample data with Tauri calls stubbed, development only (the release build has only
  index.html). `pnpm -C apps/desktop dev`, then `/showcase.html#/<route>`, `?theme=light`.
- Fixed on the way: list rows without a due date showed a sliver of the hidden "Due…"
  button (zero width but padded); the padding now applies only when it shows.
- `.playwright-mcp/` is gitignored.

### License: AGPL-3.0-or-later (2026-11-09, ADR 020)

- `LICENSE` (unmodified text from gnu.org), SPDX `AGPL-3.0-or-later` in the Cargo
  workspace (all crates and the Tauri bundles), both `package.json`, and the AUR
  `PKGBUILD` / `.SRCINFO`. README "License" section; Settings → About states the license
  and links to the source (`useOptionalApi`, so About still renders without a store).
- Checked: every Rust and JS dependency has an AGPL-compatible license.
- Lineage arrows: hovering a card or arrow shows a × to remove the link; settings
  categories use the app's icons (lucide kept for Shortcuts, Data, About until glyphs
  exist); the site's app icon is the purple one.

### Lineage as the main working view: lanes, pins, epic on cards, browsing (2026-11-09)

- "Arrange" select: Freeform, Lanes by epic, Lanes by project (`lanes.ts`, saved with the
  filters). Lanes stack top to bottom in rank order, with "No epic" / "No project" last;
  active epics in view get an empty lane to drop into. New cards go in their dependency
  column, so links still read left to right across lanes. Inside a lane cards move
  freely (positions are relative to the lane, saved per arrangement); dropping a card in
  another lane sets its epic or project (`update_task`, undoable). Lane headers stay at
  the left edge of the view and collapse (hidden cards and their arrows).
- Pins: the grip on each card becomes a pin on hover. A pinned card doesn't drag or
  nudge, and "Auto arrange" (both modes) leaves it in place, moving other cards off it.
- Cards show their epic (EpicMark in the epic color, title on one line then); hidden in
  epic lanes, as the project is in project lanes.
- Browsing without typing: with a card selected, the side panel lists its epic's tasks
  then its project's, with the link chips; with none selected, the tasks the filters
  match but the canvas leaves out ("Connected tasks only", a task's lineage). The plus
  popover suggests open tasks of the same epic, then project, before you type.
- Removing a link: hovering a card (or an arrow, or selecting a card) shows a × in the
  middle of its arrows; clicking it removes the dependency.
- Layout (positions, pins, lanes, collapsed) stays in the webview's local storage, per
  machine, on purpose: links sync through the core, the arrangement does not.
- Tests: `lanes.test.ts`, and `LineagePage.test.tsx` (epic lanes and dropping into
  another, project lanes, collapse, pins, suggestions, the "not on the canvas" list).
  Biome, typecheck and 341 frontend tests pass. Not checked in the real app (no browser
  mode without Tauri): look at lanes, dragging between them and the pin button on Linux
  and Windows.

### Lineage: filter by several epics and tags, "No epic", "No tag" (2026-11-09)

- Bug: with a project picked, the Epic select listed only epics whose home project was that
  project, so epics without a project disappeared (often leaving just "All epics").
- The Epic and Tag selects are now the FilterBar chips (`MultiPick`, exported with an
  `ariaLabel`): several values, "any of", with "No epic" / "No tag" (`FILTER_NONE`). Under
  a project filter the Epic chip lists that project's epics plus epics without a project;
  changing project drops picked epics of another project. Saved filters with the old
  single `epic` / `tag` strings are read as one-item lists.
- A card created from a plus button keeps its source's epic and tags, moved inside the
  filters only when the source itself doesn't match (a focused card).
- Tests: `graph.test.ts` (none sentinels, any-of) and `LineagePage.test.tsx` (chip
  options under a project, filtering, old saved filter). Biome, typecheck and the 333
  frontend tests pass.

### Release 0.10.0 (2026-11-09)

- Integrated the uncommitted work since 0.9.0 (Lineage side panel and linking, subtask
  picker, "No epic"/"No tag" filters, Metrics burn-down and focus, sharp Lineage cards)
  with the asset pack already on `main`. Fixed on the way: strict-null type errors in
  `actions.ts`, `hierarchy.ts` and `TaskPicker.tsx`; test fixtures made invalid fractional
  ranks past 9 (`a10`), now `fixtureRank()`; the subtask picker test raced the panel's
  re-render after opening. All CI checks pass locally (fmt, clippy, cargo test, bindings,
  biome, typecheck, 331 frontend tests). Schema unchanged (12).
- Notes in `docs/releases/0.10.0.md`; tagged `v0.10.0`.

### Metrics: medieval figures, burn-down, project focus (2026-11-09)

- Each figure card has a medieval title with the plain measure under it ("Quests fulfilled"
  / Completed, "Still afield" / Open now, ...), a medieval icon, and display-font numbers.
  The header uses the title crest and flourish ornaments, and every section gets a themed
  title plus a plain caption. Table columns stay plain.
- Burn-down (`burnDown` in `metrics/metrics.ts`): open tasks at the end of each day of the
  period, rebuilt from `created_at` and `completed_at`. Cancelled tasks have no
  completion time, so they count as closed at their last update. The chart shows the open
  count at the start and now, the net burn rate (open tasks removed per day) and a
  projected clear date, with a hover crosshair. The daily values table has a new "Open at
  day end" column.
- Project focus: `/metrics?project=<id|inbox>` (route search). The Project picker, a
  click on a "By project" row and the sidebar project ⋯ → Metrics all set it. A focused
  banner offers "Show all projects". "By tag" rows focus a tag the same way.
- Tests: `metrics.test.ts` (burn-down) and `MetricsPage.test.tsx` (focus from the URL,
  the banner and a row). Not run in the session (no permission to run pnpm, vitest, tsc
  or biome): `pnpm biome check`, `pnpm test`, typecheck, and a look at the page.

### Filter by "No epic" and "No tag" (2026-11-09)

- The Epic and Tags chips of the filter bar list "No epic" / "No tag" first. They store the
  sentinel `"none"` (`FILTER_NONE` in core `model.rs` and `lib/views.ts`) in
  `epic_ids` / `tag_ids`, so it combines with real ids as "any of" and saved views keep it
  with no schema change. Core view validation skips the sentinel.
- Tests: `views.test.ts` (matching) and `view_specs_are_validated` (a saved view with the
  sentinel). Clippy, rustfmt, cargo test and the bindings export pass (bindings changed
  only in doc comments). Not run in the session (no permission for pnpm):
  `pnpm biome check`, `pnpm test`, typecheck.

### Lineage canvas: blurry cards on Linux (2026-11-09)

- The cards were zoomed with `transform: translate(x, y) scale(zoom)` at fractional
  offsets. WebKitGTK rasterizes such a layer once and stretches the bitmap, so the card
  text looked out of focus and changed sharpness with the zoom level.
- `LineageCanvas.tsx` now pans with a whole-pixel `translate` on a wrapper and zooms the
  cards with CSS `zoom` on an inner layer, which lays text out at its real size. The SVG
  arrows use the same rounded offset so they stay aligned with the cards.
- Not run in the session (no permission to run commands): `pnpm biome check`,
  `pnpm test`, and a look at the canvas in the AppImage at a few zoom levels.

### Make a task a subtask of another, or adopt one as a subtask (2026-11-09)

- The core already had `set_parent`; the UI could only detach ("Promote"). Now:
  task details have "Make it a subtask of…" (or "Move under another task…") and the
  subtask list has "Add an existing task…", both a searchable task picker
  (`task-detail/TaskPicker.tsx`). Candidates exclude cycles, the current parent or
  children, and agent tasks (`task-detail/hierarchy.ts`).
- Lineage side panel: search results get "+ Parent" and "+ Subtask" next to Prereq and
  Dependent; the selected task shows "Subtask of …" with a button to make it top-level.
- `setParent` now also moves the subtasks' project/epic optimistically, as the core does.
- Tests in `hierarchy.test.ts`, `app.test.tsx` and `LineagePage.test.tsx`; not run in
  the session (no permission to run commands): run `pnpm test` and `pnpm biome check`.

### Lineage: side panel, dependents follow their prerequisite, popover closing (2026-11-09)

- The side panel is always there (hide/show remembered in `task-master.lineage-panel`):
  "Search tasks" finds any task; a result selects it and centers its card, or opens its
  lineage when the filters hide it. With a task selected, each result has "+ Prereq" and
  "+ Dependent" (disabled when already linked or circular), and the query can be created as
  a new prerequisite or dependent, placed beside the card. Replaces the old "Connection
  type" select and "Include other projects" box: search covers every project.
- "Dependents follow this task": copies the selected task's project, epic and tags onto its
  dependents (or the whole chain downstream) in one undoable batch (`copyBelonging` in
  `store/actions.ts`). Tags are added, never removed. Tasks created from a card's plus
  buttons now also take the card's tags (they already took its project and epic).
- The plus button's popover closes on any pointer down elsewhere on the canvas, cards
  included, even with text typed.
- Tests in `LineagePage.test.tsx` and `graph.test.ts`; not run in the session (no
  permission to run commands): run `pnpm test` and `pnpm biome check`.

### Lineage: empty canvas when opening a task's lineage (2026-11-09)

- The canvas restored the camera saved by whatever view was open last, so a task's
  lineage could open on an empty area. It now frames the cards when opened on a task, and
  refits on open whenever the saved camera shows none of the cards.
- Saved filters (project, "Connected tasks only", ...) could hide the focused task itself
  (e.g. an Inbox task with no links); the focused task now always shows.
- Tests added in `graph.test.ts` and `LineagePage.test.tsx`; not run in the session (no
  permission to run commands), run `pnpm test` and `pnpm biome check`.

### Asset pack and development asset lab (2026-11-09, ADR 019)

- Painted PNG asset pack imported as WebP by `scripts/asset-pack/import.sh <zip>` into
  `apps/desktop/src/assets/pack` (~930 KB; the 1024 px icon sources are gitignored).
- Native app icon regenerated from `app-linux-purple`; in-app logo is `app-banner` (`scripts/asset-pack/set-app-icon.sh`;
  `generate-app-icons.mjs` now takes an optional source path).
- `src/lib/ornaments.ts` defines switchable slots (logo, wordmark, title flourish/crest,
  done stamp, priority ribbon, empty page, corners, background, gold sidebar icons, About
  banner); `features/ornaments/AssetLab.tsx` is the live picker (Ctrl+Alt+A or Settings →
  Appearance), development builds only. Shipped: purple native icon, banner logo, divider
  under page titles, full wax seal on empty pages. A release build bundles only those.

### Release 0.9.0 (2026-11-08)

- Integrated the uncommitted work since 0.8.0: backup and sync frequency, default project
  for new tasks, live view search, Lineage epic filter and same-project connections,
  sidebar project indent. Fixed on the way: the config round-trip test (missing
  `schedule`), the Lineage filter test (missing `epic`), two a11y labels in Settings,
  biome formatting. `bindings.ts` regenerated. All CI checks pass locally (fmt, clippy,
  cargo test, bindings, biome, typecheck, pnpm test). Schema unchanged (12).
- Notes in `docs/releases/0.9.0.md`; tagged `v0.9.0`.
- Throwaway Obsidian import (`crates/core/examples/obsidian_import.rs`) was used once and
  deleted; the real database was backed up first to
  `backups/before-obsidian-import.sqlite` in the data folder.

### Backup and sync frequency (2026-11-08)

- Settings → Data and backups → Frequency: backup check (5 min to 24 h) and sync round
  (1 min to 1 h, or only on changes), saved per device in `config.json` (`schedule`).
  `set_schedule` command; the sync loop re-reads it on a kick, the backup thread every 30 s.
- Built and checked in the 0.9.0 release. Frontend tests for the new selects are still to
  write.

### Release 0.8.0 integration (2026-11-08)

- Integrated the new Lineage planning tools, board column fitting and agent subtask
  completion rules with the work already on `main`. Prepared release notes and the
  desktop/server version bump to 0.8.0; migration 0012 makes the schema 12.
- Updated the board resize integration test for columns that fit the viewport.
- Before tagging: frozen pnpm install, Biome, TypeScript, 312 frontend tests, Rust fmt,
  clippy, the full Rust suite, generated bindings check and the Linux `.deb` build pass.

### Agents keep subtasks up to date (2026-11-08)

- Agents finished tasks but left their subtasks open (they could not close the user's
  subtasks at all). `update_task` now lets them mark the user's subtasks of the session's
  task done (not cancelled; the session's task itself still goes to Review).
- Software rule: `complete_session` refuses while any subtask (user's or agent's, any
  depth) is open, listing them, unless named in its new `left_open` parameter. Server
  instructions and session rules say so. ADR 017 amended.
- Tests: MCP `tools.rs` (subtask done/cancel rules, the completion check), session rules.
  Not run in that session: cargo needed approval in the background run; run
  `cargo test -p taskmaster-mcp`, clippy and fmt before committing.

### Lineage view improvements (2026-11-08)

- Filters: tag, and completion ("Open and done", "Open only", "Ready (not blocked)": open
  tasks with no open prerequisite), next to project and connected-only. Filters are kept on
  this machine (`task-master.lineage-filter`).
- Done and cancelled cards are faded, colorless and struck through; links from a done
  prerequisite are dashed and faded. Open cards waiting on open prerequisites show
  "Blocked · N"; the inspector says Blocked / Ready.
- Plus buttons on a card's top corners (left: prerequisite, right: dependent) open a small
  popover: type a title to create a linked task (one batch, one undo; it keeps the current
  project/tag filter), or pick a matching existing task to link. The new card is placed one
  column to the side in the first free row.
- `/lineage?around=<id>` shows only that task's ancestors and descendants ("Lineage of …"
  chip to go back to all). Reached from the inspector ("Show only its lineage") and from
  the new Lineage section of the task panel and page ("Plan in Lineage"), which lists what
  blocks the task and what waits on it.
- Tests: graph filters, free slot placement, page interactions, task page section, and a
  core test that a create + link batch works and undoes as one. 309 frontend tests, Rust
  suite, clippy, fmt, Biome and TypeScript pass. Not checked by hand in the running app.

### Main integration and relaunch (2026-11-08)

- Integrated the terminal takeover updates and sidebar resize hit area into `main`.
- Verified `pnpm lint`, `pnpm typecheck`, `pnpm test` (302 passed),
  `cargo test --workspace --locked`, `cargo clippy --workspace --all-targets --locked -- -D warnings`,
  and `cargo fmt --all -- --check` before rebuilding the desktop app.

### Taken-over terminal: in color, and it keeps working (2026-11-08)

- Open in terminal on a running session stopped the run mid-turn and started a bare
  `claude --resume`, which then sat at the interrupted conversation (you had to type
  "continue"). It also asked for permissions the run never needed, and used the default
  model. Now the terminal gets the session's `--permission-mode` and `--model` (the
  settings' model when the session has none). When it stopped a turn in progress, it also
  gets a first message (`launch::CONTINUE_PROMPT`), so claude carries on by itself. The
  prompt goes after the single-value options, because `--mcp-config` and `--allowedTools`
  take several values and would eat it; when there is no such option it goes after `--`.
- No color: the app inherited `NO_COLOR=1` from the agent shell that started it (here, a
  release build started by Codex). The terminal's process now drops `NO_COLOR`. Headless
  runs keep it.
- Checks: clippy and `cargo test -p taskmaster-desktop` pass (new test in `launch.rs`).
  Not tested by hand in the running app.

### Main integration and local verification (2026-11-08)

- All branch tips are contained in `main`; committed the remaining desktop, agent workflow,
  project icon, title bar and task detail changes from the main worktree together.
- Fixed the sidebar resizer's semantic element and event types so lint and TypeScript pass.
  Made the Google Calendar event test check the next week when today is Sunday.
- Verified `pnpm lint`, `pnpm typecheck`, `pnpm test` (302 passed),
  `cargo test --workspace --locked`, `cargo clippy --workspace --all-targets --locked -- -D warnings`,
  and `cargo fmt --all -- --check`.

### New task keeps the cursor when expanded to the full page (2026-11-07)

A task added from a view's top row opens in the side panel with the cursor in its
description; its **Open** button went to the full page without the focus flag, so the
page opened with no cursor. The button now forwards `focus: "description"` when the panel
has it (a task just created), and stays plain otherwise, matching Shift+Enter on a list
row. Tests in `app.test.tsx` cover both cases.

### Running sessions continue in a real terminal (2026-11-07)

The terminal button on a running session opened a read-only window tailing `run.log`
("Watch in terminal"), not an interactive Claude. Now it is **Continue in terminal**:
`agent_open_terminal` stops the headless run (`stop_for_terminal`: kill, then wait up to
5 s until `finish` recorded its end, so it cannot overwrite `terminal`), then resumes it
with `claude --resume` like any ended session. The command is `#[tauri::command(async)]`
so the wait is off the UI thread. `launch::watch_script` / `shell_terminal` and their
tests are removed; `run.log` is still written as a record. ADR 017 and docs/agents.md
amended. The turn in progress is cut short (its work so far stays in the conversation).
- Also fixed the agents page test's expectation for the new `model: null` start field.
- Not run by hand yet: start a session, click the terminal button while it runs, check
  kitty opens an interactive Claude on the conversation and the card shows "In terminal".

### Terminal button on a running session opens a real terminal (2026-11-07)

The terminal button on a running session opened "Watch in terminal", a read-only window
following `run.log`, not Claude. It is now **Continue in terminal (stops the background
run)**: `agent_open_terminal` stops the headless run (as Stop), waits up to 5 s for its
end to be recorded (`stop_for_terminal`, so the `cancelled` write cannot land after
`terminal`), then runs `claude --resume` interactively like any ended session. The command
is `#[tauri::command(async)]` so the wait is off the UI thread. `launch::watch_script`,
`shell_terminal` and their tests are removed; `run.log` is still written as a record.
ADR 017 and docs/agents.md amended. Not run by hand: click it on a running session in the
real app and check that the terminal is interactive and the session shows "In terminal".

### Engraved project icons (2026-11-07)

Projects can pick one of 36 engravings from the GPT sheets (`assets/project-icons/*.png`,
96px, cut by `scripts/slice-project-icons.py`) besides an emoji. Stored as
`icon = "img:<name>"` (no schema change); `ProjectMark` renders it, the picker on the
project page has a new grid. Vitest +1. Looks fine on parchment and dark in a montage;
judge it in the real app at sidebar size (~16px), where the stipple may turn to mush.
Not run: cargo / full pnpm test (only organize tests and tsc).

### Linux title bar, no more black Wayland strip (2026-11-07)

ADR 012 amended. GTK drew its own dark title bar on Wayland above the app.
- `tauri.linux.conf.json`: main window `decorations: false` (shell test against drift,
  like the Windows file). Resize edges come from Tauri's frameless handling on GTK.
- `TitleBar` gets a `linux` variant (round SVG-icon buttons, red close disc);
  `titleBarStyleFor(userAgent)` / `customTitleBarStyle()` pick windows / linux / none.
- Tests: Vitest +2 (style detection, Linux buttons), Rust +1 (Linux config drift).
- Not run by hand yet: check drag, snap, double-click maximize and edge resizing on KDE
  Wayland. No compositor shadow or rounded corners on a frameless window.

### Task view no longer doubles the weathering (2026-11-07)

The full-page task view wrapped its content in its own `tex-canvas`, which painted a second
copy of the weathering layers (burnt edges etc.) inside the window-wide ones from `Framed`.
Removed the class in `TaskDetail.tsx`. Not verified by hand or by tests in that session.

### Agent terminals open from the AppImage (2026-11-07)

"Open in terminal" did nothing in the release AppImage and left the session "In terminal"
for good. The AppImage runtime exports `PYTHONHOME`, `PYTHONPATH`, `LD_LIBRARY_PATH`, `PATH`,
`QT_PLUGIN_PATH`, GTK/GStreamer variables into its mount; the terminal inherited them and
kitty (embedded Python) died at start-up ("Fatal Python error"), before its shell recorded
claude's pid, so the watcher waited forever.

- `launch::host_env`: every program the agents code starts (`process()`) gets the user's
  environment back: the image's entries are removed from path lists, AppImage-only
  variables are dropped. No-op outside an AppImage.
- A terminal that exits with an error within 3 s and before recording a pid sets the
  session back (stuck "In terminal" sessions become done) with an error that quotes its
  stderr (`terminal.log` in the session folder).
- `mcp.json` is rewritten when a terminal opens: it named the MCP server inside the old
  AppImage mount, gone after a restart.
- Not yet verified in a built AppImage: unit tests, plus kitty reproduced by hand with the
  AppImage's environment.

### Parchment background as WebP, with optional weathering (2026-11-06)

Branch `worktree-parchment-background` (on top of `worktree-perf-texture-tiles`), merged to
`main` with the lag fix and released as **v0.7.1** (no schema change; notes in
`docs/releases/0.7.1.md`).

- Generated candidate textures with `scripts/parchment/generate.py` (numpy + Pillow, FFT
  noise, seamless tiles) and reviewed them on a mock of the app: vellum, laid paper,
  calfskin, aged folio; then weathering layers over calfskin. The user picked calfskin as
  the base, with weathering as settings.
- `.tex-canvas`, `.tex-sidebar`, `.tex-sheet` now use `assets/parchment/
  parchment-calfskin.webp` (282 KB) under the existing vignettes, in place of the SVG
  fibre tile. Each WebP is a translucent overlay, so the colour tokens are unchanged.
- Settings → Appearance → "Parchment weathering": burnt edges, coffee rings, water
  damage, folded in four, any combination, per machine (`lib/weathering.ts`, localStorage
  like the theme, `wx-*` classes on <html>). Off by default; a layer that is off is a
  `none` variable, so its image is never loaded.
- Paint bench, 0.7.0 AppImage: calfskin and all layers run at 17 ms on the normal path;
  with painting forced onto the CPU, calfskin costs +5.5 ms on the AppImage and nothing
  on system WebKit, all four layers +6 ms (AppImage) and +10 ms (system). Recorded in
  docs/rendering-performance.md.
- Biome, tsc, Vite build (bundles all five WebPs) and 292 Vitest tests pass.
- Not yet verified: the look in the real app (the review used a mock), and on Windows
  and macOS. Possible tweak: the window-sized layers stretch on unusual aspect ratios.

### Lag on Linux: parchment texture repaints (2026-11-06)

- Profiled the running 0.7.0 AppImage on the Arch laptop (Iris Xe, KWin Wayland, 15 GB
  RAM). Not the machine and not the data: 27 tasks, 6.6 GB free, 0% CPU at idle. Of the
  web process's CPU time, ~75% was `SkiaCPUWorker` threads (software rasterization) and
  ~11% the JS/layout thread. Typing saves on blur, so keystrokes never reach the core.
- A/B in a WebKitGTK window (same page, 6 s of dragging a card and typing): the
  light-theme `repeating-linear-gradient` fibre (1px stripes) costs 276 ms per frame on
  the AppImage's bundled WebKitGTK 2.50.4 (Ubuntu 22.04 runner) whenever the background
  under a moving element repaints; 17 ms on Arch's WebKitGTK 2.54.2. The common
  `WEBKIT_DISABLE_DMABUF_RENDERER` / `WEBKIT_DISABLE_COMPOSITING_MODE` workarounds make
  it ~4x worse (1.1 s per frame).
- Fix: the fibre in `.tex-canvas`, `.tex-sidebar` and `.tex-sheet` is now a tiny SVG
  tile (same periods and opacities; 35 px = lcm(5, 7)); dropped the no-op
  `background-attachment: fixed`. Bundled WebKit 2.50.4: 276 → 17 ms per frame, CPU
  raster 18.6 s → 0 per 6 s run. Biome, 290 frontend tests and the Vite build pass.
- Not yet verified: the look side by side in the real app, and the feel in a rebuilt
  AppImage. The CI-built AppImage stays slower than Arch's own WebKit in general (flat
  background: 39 ms vs 17 ms per frame); on Arch, a native build is the faster runtime.
- Guidelines for backgrounds and effects in `docs/rendering-performance.md` (pointer in
  CLAUDE.md), from a second round of measurements: PNG/WebP textures (full window,
  fixed or tiled), radial vignettes, blur and shadows on the CPU path. Benchmark tool in
  `scripts/paint-bench/run.sh` (system WebKit and an extracted AppImage).
- Packaging decided in ADR 018: AUR `task-master-bin` repackages the release .deb (its
  binary links only system libraries; checked against Arch with ldd). `packaging/aur/
  PKGBUILD` built locally with makepkg from the 0.7.0 .deb. The `aur` job in release.yml
  sets the version and checksum, builds, installs and ldd-checks the package in an Arch
  container, and pushes to the AUR when `AUR_SSH_PRIVATE_KEY` is set. The package installs
  `/usr/share/task-master/managed-by`; `ConfigView.managed_by` carries it and the update
  store then stays off ("managed" status in Settings → About). Rust test for the marker,
  two updater store tests.
- Not yet verified: the `aur` job on GitHub (no Docker daemon here to run its container).
- **Pending: AUR registration is closed** (2026-11-06). The job lives in `aur.yml`
  (called by release.yml, also `workflow_dispatch` with a tag) and fails on purpose at
  "Publish to the AUR" while `AUR_SSH_PRIVATE_KEY` is missing; release runs show red
  until then, with the release itself unaffected. When registration reopens: account, key,
  secret, then `gh workflow run aur.yml -f tag=v<latest>` and restore the AUR mention in
  the release body (docs/release.md, setup step 4). First AUR version: 0.7.1 or later
  (0.7.0 binaries do not read the marker).

### Agent status moves as a software rule (2026-11-07)

- Settings → Agents: "When sent" and "When done" status pickers (defaults In progress and
  Review), stored per device in the agent settings. `core::AgentWorkflow` holds the rule;
  ADR 017 amended.
- The app moves the task to the "sent" status when a session or follow-up starts, and to
  the "done" status when a headless run ends `done` (even without `complete_session`).
  `complete_session` in the MCP server uses the picked status (`--done-status`).
- Tests: `crates/core/tests/agent_workflow.rs`, an MCP test for a picked status, an
  `mcp_config` args check, a Settings test. Clippy, cargo test, Biome on the changed files
  pass. `pnpm test` has 1 failure from the parallel Model-selector work
  (`agents.test.tsx` expects no `model` field); Biome flags `Sidebar.tsx` (also not
  part of this change).
- Not yet verified in the real app. A terminal session keeps the `mcp.json` written when
  it started, so a status picked later applies from its next headless run.

### Full task title visible on Linux (2026-11-07)

- The task title textarea relied on `field-sizing: content`, which WebKitGTK ignores, so
  long titles were cut off at 1 row (page) or 2 rows (panel). `TitleField` now sets its
  height from `scrollHeight` on mount, input, width change and font load.
- Not run in this session (no approval for commands): Biome, TypeScript, `pnpm test`.

### Release 0.7.0 integration (2026-11-06)

- Kept the M16 merge already on `main` and integrated the subsequent agent/session,
  Review status, settings, board, sidebar and icon changes for the client and server.
- Updated the Settings integration tests to navigate to Shortcuts and Workflow after
  the categories redesign; fixed the outstanding frontend formatting issues.
- Bumped workspace crates, desktop metadata and lockfile to 0.7.0; added release notes
  and updated the release workflow body with the schema 11 coordinated-upgrade notice.
- Passed rustfmt, Clippy with warnings denied, all 196 Rust tests (3 opt-in tests
  ignored), Biome, TypeScript, and all 290 frontend tests (2 skipped). The Rust network
  tests run outside the sandbox because they bind loopback listeners.
- Built the Linux 0.7.0 DEB with the release MCP sidecar via the same Tauri configuration
  as CI. Cross-platform installers and signed updater metadata are built by the tag
  workflow; the same tag publishes the versioned server container and `latest`.

### Watch a running session in a terminal (2026-11-06)

- Open in terminal on a running follow-up showed only the user's message: `claude
  --resume` loads the saved conversation and cannot join a run in progress. Each run now
  writes `agents/<id>/run.log` (readable: Claude's text, tool uses, denials, the end), and
  the button reads **Watch in terminal** while running: a read-only window following the
  log, closing 15 s after `=== Run ended`. Native Windows: refused (no POSIX shell).
- Tests: the log rendering of the recorded run, the watch script run by `sh` on a growing
  log, the terminal commands (Linux, WSL, none on native Windows), the button label.
- Note: the agent sessions sent from the dev app edited this working tree (app icons,
  TaskRow, BoardView, CaptureBox, SettingsPage, …); two `app.test.tsx` tests fail on its
  SettingsPage changes and Biome flags its formatting. Not part of this change.

### Spawned sessions are not sub-sessions (2026-11-06)

- An app started from inside a Claude Code session (the dev build run by an agent, or a
  terminal running Claude Code) inherited its `CLAUDECODE`/`CLAUDE_CODE_*` markers, so
  spawned `claude` ran as that session's child: transcript saving off (breaking
  `--resume`) and its id and messaging socket passed to our agents. `agents::process`
  now removes those markers (`INHERITED_SESSION_VARS`) from every child; the user's own
  configuration passes through. Unit test on the spawned command's environment.

### Review status for finished agent work (2026-11-06)

- Migration 0011 seeds **Review** (fixed id `…0007`, `in_progress`, between Waiting and
  Done) unless a live status named Review exists; `core::review_status` finds it.
- `complete_session` moves the user's session task to Review (not when it is closed or
  already there). `update_task` refuses done/cancelled for the user's tasks. The agent's
  rules, server instructions and tool description say so.
- Tests: the seed and the skip next to a user's own Review (db), the move and the
  closed-task case, the refusal (MCP); store tests renamed their "Review" status to QA.
- Verified: Clippy, rustfmt, 192 Rust tests, bindings unchanged, TypeScript, Biome and
  287 frontend tests. Schema version 11: the sync server must be upgraded with desktops.

### No loose terminal sessions (2026-11-06)

- A terminal opened on a session writes claude's pid (`agents/<id>/terminal.pid`, by the
  shell before `exec`; WSL through `sh -c`). A watcher thread per session ends it when
  claude goes away, and once the session is done (agent summary, Mark done) or removed,
  stops claude after an 8 s grace (SIGTERM, then SIGKILL), which closes the terminal.
  The pid must still run a command line with the Claude session id. Start-up re-watches
  `terminal` sessions; a second terminal on a session still open is refused. Native
  Windows (no shell around claude) records no pid and is not closed.
- Tests: the watcher's decision table, the pid-recording scripts and probe/kill commands
  (native, WSL, Windows console), and a real process on Unix started through the
  terminal script, recognised by its id and stopped by `close_terminal`.
- Verified: Clippy, rustfmt, 189 Rust tests, Biome, the agent UI tests. Hand check in
  the app pending.

### Medieval icon set (2026-11-06)

- `assets/icons/paths.json` now holds 22 medieval icons in the style of the cross `add`:
  letter (inbox), castle (projects), hourglass (due), anvil (settings), lantern (search),
  brazier (delete), great helm (agents), almanac (calendar), scroll (all tasks),
  chest / open chest (archive / unarchive), pennant (priority), gonfalon (saved views),
  quill (edit), scales (metrics), oak (lineage), arrow (send), candle (estimate),
  wax seal (done), crown and shield (new epic marks). `components/TaskIcons.tsx` exports
  each; call sites import them under the lucide name they replaced. Labelled icons get
  a `<title>` and `role="img"`.
- `scripts/generate-ui-icons.mjs` lays out the proof sheet for any number of icons.
  Chevrons, close, check, grip and more stay lucide for legibility.

### Medieval icons, batch 1: shell and agents (2026-11-07)

- New in `paths.json`: `play` (bow), `terminal` (grimoire), `more` (rivets), `list` (ledger),
  `columns` (banners), `filter` (sieve), `options` (lever), `update` (raven), `folder-open` /
  `folder-clear` (chests); `Hash` now uses the `tag` icon. Call sites import them under the
  lucide name they replaced. Still lucide on purpose: sidebar panel toggle, chevrons, grip.
- Later batches: attachments and task detail (paperclip, download, file, external link,
  rename, expand, undo/refresh/spinner), calendar and board, lineage tools, arrows,
  epic marks, X and check.

### Medieval icons, batch 2: everything else (2026-11-07)

- 30 more glyphs in `paths.json` (see the README table): attach/download/file/file-text,
  external (cog), rename, expand, undo (used for reset and restart too), refresh (mill wheel)
  and spinner (six-spoke wheel, rotation-symmetric for `animate-spin`), calendar-plus,
  map-pin, list-checks, child, branch, grid, pointer, minus, fletched arrows, double
  spearheads, six heraldic epic marks, close (crossed swords) and check (a plain tick).
- The parent link in the task header used `ArrowUpRight` rotated -90deg; it now uses the
  right arrow rotated to point up.
- Still lucide on purpose: chevrons, sidebar panel toggle, drag grip, and `Square` (stop
  buttons) and `ImageOff` (broken image), which were not in the review.

### M16 fixes from the first hand check (2026-11-06)

- Open in terminal on Linux: detects an installed terminal (`x-terminal-emulator`, kitty,
  alacritty, wezterm, ghostty, foot, konsole, gnome-terminal, xfce4-terminal, xterm),
  each with its "run" flag; `$TERMINAL` uses the same table. Arch has no
  `x-terminal-emulator`.
- New session state `terminal` ("In terminal"): an ended session opened in a terminal.
  The terminal gets the session's MCP config. It ends when the agent calls
  `complete_session`, when a followable terminal (≥ 3 s) exits, or with **Mark done**.
  `running` and `terminal` are "active" (`SessionState::is_active`) for `ended_at`,
  removal, the brief and the activity feed. No migration (`state` has no CHECK).
- `complete_session` marks a non-running session done: a run that outlived the app (dev
  restart) had left "Interrupted" with a "Done" summary.
- **Resume** on interrupted sessions sends a pick-up-where-you-left-off follow-up.
- Tests: core (terminal lifecycle), MCP (ending non-running sessions), launch (resume
  args with MCP config, terminal detection), UI (Resume, In terminal, Mark done).

### M16 step 5: sidecar packaging and docs (2026-11-06)

- `src-tauri/tauri.sidecar.conf.json`: `externalBin: binaries/task-master-mcp`, and a
  `beforeBuildCommand` that also runs `scripts/sidecar.mjs` (builds `taskmaster-mcp` for
  `TAURI_ENV_TARGET_TRIPLE`, release unless `TAURI_ENV_DEBUG`, copies it to
  `binaries/task-master-mcp-<triple>`, gitignored). Kept out of `tauri.conf.json`:
  tauri-build fails any desktop build whose `externalBin` file is missing, which would
  break plain `cargo clippy`/`test` and `tauri dev`. CI's deb build and release.yml pass
  it with a second `--config`.
- `docs/agents.md`: setup, sending, permission modes, follow-ups, agent tasks, how it
  works, troubleshooting, development. ADR 017 records the packaging.
- Verified: a local `tauri build --bundles deb` with the config installs
  `/usr/bin/task-master-mcp` next to `/usr/bin/taskmaster-desktop` (where the app looks);
  the bundled binary runs. Clippy passes without the sidecar file present. Windows
  (`.exe` suffix, WSL interop path) and the macOS cross targets are only exercised by
  release.yml.

### M16 step 4: the UI (2026-11-06)

- `features/agents/`: Send to Claude dialog (folder prefilled from the task's last
  session, the project's or area's folder on this device, then the latest; picker and
  recents; permission mode with a confirmation for "Everything"; instructions; brief
  preview), session chip on board cards and list rows, Sessions panel on the task (state,
  duration, cost, turns, summary, notes, error; Open in terminal, Stop, follow-up, remove),
  `/agents` page (running, recent, agent tasks grouped under the user's task they serve,
  "Make it mine"), project folder button on the project page, Settings → Agents.
- Views: `show_agent_tasks` (default off) in the view options; agent subtasks count under
  their parent and carry a bot mark in the subtask list; sidebar counts skip agent tasks.
- Store: `agent_sessions` entities, `agentActivity` from the `AgentActivity` event and
  `agent_live` on connect, `record()` for sessions the shell wrote. Quitting with running
  sessions asks first.
- The Agents page caps its lists (50 ended sessions, 100 agent tasks) with a note when
  more exist, instead of virtualizing (ADR updated).
- Tests: `sessions.test.ts` (helpers), `store/agents.test.ts`, `agents.test.tsx` (start
  flow, bypass confirmation, follow-up and terminal, row chip, Agents page and adopt),
  `agentSettings.test.tsx`, a views test for the owner filter; `test/fakeAgents.ts` and an
  `agentSession` fixture. The BoardCard test now renders inside a `StoreProvider`.
- Verified: workspace Clippy (`-D warnings`), rustfmt, all Rust tests, TypeScript, Biome
  and 275 frontend tests. Not yet run by hand in the app.

### M16 step 3: spawning sessions from the desktop shell (2026-11-05)

- `src-tauri/src/agents/`: `launch.rs` (claude command for native and WSL through
  `wsl.exe --exec`, Windows → WSL paths, resume-in-terminal for Windows Terminal / cmd,
  macOS Terminal and Linux, `wsl -l -q` UTF-16 parsing, login-shell lookup of `claude`),
  `stream.rs` (stream-json → activity, denials, result; tested on a recorded 2.1.318
  run), `mod.rs` (runs, threads, outcome, IPC). Settings → `config.json` `agents`.
- IPC: `agent_start`, `agent_send`, `agent_cancel`, `agent_open_terminal`, `agent_live`,
  `agent_brief`, `agent_notes`, `agent_settings`, `set_agent_settings`, `detect_claude`,
  `list_wsl_distros`, `project_folders`, `set_project_folder`; event `AgentActivity`.
  Start-up marks old running sessions interrupted; exit marks live ones interrupted and
  kills them. CLAUDE.md's IPC list updated.
- Checked by hand with the installed Claude Code: `--append-system-prompt-file` works on a
  new session, `-p --resume <id>` continues it (and keeps its first system prompt).
- Tests: 14 unit tests, plus an opt-in real run (`cargo build -p taskmaster-mcp && cargo
  test -p taskmaster-desktop real_claude -- --ignored`): Claude Code (Haiku) added a note,
  created and finished an agent subtask and recorded its summary through our MCP, live
  activity read "Noting: …", "Planning: Step one", and the outcome was recorded as done.
- Verified: workspace Clippy, rustfmt, 184 Rust tests (3 opt-in ignored), TypeScript,
  Biome and 259 frontend tests. Bindings regenerated (new commands, event and types).

### M16 step 2: MCP server (2026-11-05)

- New crate `crates/mcp` (`task-master-mcp --db <path> [--session <id>]`, rmcp 3.9, stdio)
  with `get_task`, `list_tasks`, `list_projects`, `search`, `create_task`, `update_task`,
  `add_note`, `complete_session`. Agent tasks are editable; the user's tasks only change
  status, and only within the session's task and its subtasks.
- Core: outside writes keep the undo history unless they touch a field undo would write
  back; write transactions are `BEGIN IMMEDIATE` so the desktop and an agent writing at
  the same moment wait instead of failing.
- Tests: 7 end-to-end MCP tests (rmcp client over an in-memory pipe), one core test with
  two stores on one file. Smoke: the real binary over stdio on a seeded database, and the
  installed Claude Code (2.1.318, Haiku, `--mcp-config`) connected and called
  `list_projects` with the right count.
- Verified: workspace Clippy (`-D warnings`), rustfmt, 170 Rust tests. No frontend changes.

### M16 step 1: agent sessions in the core (2026-11-05)

- Migration 0010: `tasks.owner` (`me | agent`), `agent_sessions`, `agent_notes`, and the
  device-local `project_folders`. Commands `CreateAgentSession`, `UpdateAgentSession`,
  `DeleteAgentSession`, `AddAgentNote`, `TaskChange::Owner`, `NewTask.owner`; only the
  session's own device may change it. `Store::execute_without_undo` keeps session
  bookkeeping out of Ctrl+Z; `interrupt_running_sessions` for start-up.
- Sessions in the snapshot and `Changes`; notes read per task; activity entries
  `agent_start`, `agent_end`, `agent_note`; export/import carry both tables.
- `Store::agent_brief(task)`: markdown context (task facts, project/area, epic, subtasks,
  prerequisites, dependents, attachments, earlier sessions, notes), two insta snapshots.
- Tests: `crates/core/tests/agents.rs` (13). Bindings regenerated; TS fixtures and test
  `Changes` literals gained the new fields, optimistic tasks are `owner: "me"`. The UI does
  not use sessions yet (step 4).
- Verified: full Rust suite, workspace Clippy (all targets, `-D warnings`), rustfmt,
  TypeScript, Biome and all 259 frontend tests pass.

### Source handoff checkpoint (2026-11-06)

- Included all pending main-worktree changes and integrated the remote 0.6.0 release
  commit. Other registered worktrees are clean, and their commits are already on remotes.
- Validation: 269 frontend tests, frontend production build, Biome, full workspace Rust
  tests and all-target Clippy passed. Native desktop interaction checks remain manual.

### Public Google OAuth pages (2026-11-06)

- Added static `site/` homepage, privacy policy and terms, shared responsive light/dark
  styling and the existing 128px app icon. Privacy disclosures match the current
  Calendar scopes, local storage, optional server credentials/cache, backups, revocation
  and retained copies; contact uses the maintainer's GitHub profile and project issues.
- Added a GitHub Pages workflow that uploads only `site/` from the public mirror's
  main branch. Documented enabling Pages, exact Branding URLs/domain and formal
  domain-verification limitations in `docs/github-pages.md`; corrected Calendar setup.
- Verified 3 pages and 38 local links/assets/anchors, workflow YAML/permissions/artifact
  path, icon size, desktop/mobile Chrome rendering, Biome and diff checks. Publication
  uses the new Pages workflow after Pages is enabled in the GitHub repository.

### Freeform Lineage canvas (2026-11-05)

- Tasks now move freely on a dotted canvas, with background dragging/scrolling to pan,
  cursor-centered Ctrl/Command + scroll zoom, Fit view and Auto arrange. Local card
  positions and the view are remembered on this machine; links follow moved cards.
- Drag from either connector to another task to create a dependency. Live curves snap
  to targets with valid/invalid highlights. Circular/self/duplicate links are rejected;
  empty drops, pointer cancellation and Escape leave task data untouched. Connections
  use the existing optimistic command path and failed saves roll back.
- The dependency inspector opens on selection; click-to-connect and searchable lists
  remain available for keyboard users. Alt + arrow keys nudge cards. Filters clear
  hidden selections/connections and fit the visible graph; offscreen cards/edges are culled.
- Checked real mouse selection, card dragging, persisted positions, creating/rejecting
  connections, pan/zoom, both themes and smaller windows in headless Chrome. Native
  desktop pointer feel remains a manual check.
- Verified: 269 frontend tests passed; TypeScript, Biome, the production build and
  diff checks passed. No new dependencies or backend changes.

### Responsive sidebar shortcuts (2026-11-05)

- Inbox, Today, Calendar and All tasks form a square 2×2 grid of tiles in the wide
  sidebar, with icons, counts and active states. They switch to a single-column list
  when its content is narrower than 216px. Lineage and Metrics stay below the group.
- The expanded sidebar adapts between 208px and 264px with the window width; the
  Windows title bar uses the same width. Manual collapse keeps the existing 60px rail.
- Visually checked both themes at 1440px and 1000px window widths, navigation and
  the collapsed rail in headless Chrome.
- Verified: 260 frontend tests, TypeScript, Biome and the production build passed.

### Calendar picker and menu consistency (2026-11-05)

- Replaced native date popups with a shared themed calendar on task pages, side
  panels, list rows and epic target dates. Includes quick choices, clearing, validated
  typed dates and keyboard navigation. Constrains height to the available window space.
- Matched the tag picker to shared menu/input colors, spacing, selected states and
  focus styling; migrated Lineage's two native dropdowns to the shared Select. Select
  menus now bound their height, offer scroll controls and mark the current choice.
- Escape dismisses an open calendar/menu before the app closes the task side panel.
- Checked calendar, priority and tag popups in headless Chrome in light/dark themes
  and calendar placement in a narrow window. Native WebView rendering remains manual.
- Verified: 260 frontend tests passed; TypeScript, Biome, the production build,
  the full Rust test suite and Clippy passed.

### Sync sign-in callback ports (2026-11-05)

- Sign-in failed on Windows with "port 47823 is used by another program" although nothing
  listened: WSL mirrored networking reserves its port range (here 44620-48715) on Windows.
  The desktop now tries ports 47823, 38823, 28823 and skips a busy port nobody answers on
  at once; a waiting sign-in on a port is still taken over. The provider must register all
  three redirect URIs (docs/server.md; homelab Authelia config needs the two new ones).
- Rust test covers skipping a reserved port.

### Release 0.6.0 (2026-11-05)

- Version 0.6.0 for the desktop and the sync server (one workspace version, one tag).
  Notes: docs/releases/0.6.0.md. Since 0.5.0: Lineage and task dependencies (migration
  0009), epic appearance (0008), Google Calendar deadlines as all-day "Due:" events
  (two-way), shared DatePicker, redesigned tag picker, All tasks search, delete from
  quick capture, sync sign-in takeover, and the GHCR server image (ADR 016).
- Homelab: bump `task-master` to v0.6.0 together with the desktops (schema 9).

### Sync sign-in retry (2026-11-05)

- A sign-in that finds the callback port 47823 busy now asks the waiting attempt (in this
  instance or another one) to stop, then takes over the port within 3 seconds. Another
  program holding the port gets a clear error. The browser wait no longer holds the sync
  round and Calendar locks, so syncing continues meanwhile. Settings → Sync shows
  **Start over** while waiting and ignores the replaced attempt's result.
- Rust tests cover the takeover and a foreign port holder. A UI test covers Start over.

### Server image on GHCR and homelab deploy (2026-11-05)

- Homelab PR #146 deployed the sync server stack. The first deploy failed: hosts pull
  anonymously and the KnowledgeSystem org is private. ADR 016 moves the image to
  `ghcr.io/alexanderjacquot/task-master-server`, built by
  `.github/workflows/server-image.yml`. The Forgejo workflow and `REGISTRY_TOKEN` are no
  longer used. server.md now documents the Authelia claims policy as well.

### Delete from expanded quick capture (2026-11-05)

- Added a visible Delete task button beside Done in the expanded global capture
  popup. It uses the existing soft-delete command and closes after deletion succeeds;
  a failed deletion keeps the editor open with an error and allows retrying.
- Done and Close keep the saved task. Regression tests cover deletion, failure/retry
  and both ways of closing without deletion.
- Verified: 251 frontend tests passed; TypeScript, Biome, the full Rust test suite
  and Clippy passed. Native popup appearance remains a manual check.

### Task dependency lineage (2026-11-05)

- Added Lineage to the expanded sidebar and collapsed rail. The graph shows task
  prerequisites flowing left to right through chains, branches and joins, with project
  and connected-task filters, zoom, scroll, selection and task-detail access.
- Select a task to add/search/remove prerequisites or dependents, or use “Connect on
  graph” and choose its dependent. Edits use the existing optimistic command path and
  undo/redo. Visible graph nodes and long relationship lists are virtualized.
- Migration 0009 adds dependency IDs to tasks; updates validate live endpoints and
  reject self-links and cycles atomically in core. Dependencies persist through
  export/import and sync; deleting a prerequisite preserves its link for undo/restore.
- Covered graph layout, editing, branches/joins, cycle prevention, failed-save rollback,
  core undo/redo, export/import and sync with automated tests. Full Rust suite, Clippy,
  TypeScript, Biome, all 247 frontend tests and the Vite production build pass. Native
  desktop visual and pointer checks remain manual.

### All tasks search row (2026-11-05)

- Split the All tasks creation row equally with a title/description search field and
  Search button on wide windows; stack the controls on smaller windows. Search filters
  list and board results through the existing core search, respects view filters, and
  clears back to all tasks. Added loading, empty and error states and stale-response guards.
- Interaction tests cover submission, clearing, board filtering, failures and stale responses.
- Verified: 243 frontend tests passed; TypeScript, Biome and diff checks passed.

### Sidebar description drop caps (2026-11-05)

- Applied the full task page’s rubric drop caps to rendered descriptions in the right
  sidebar, scaled to its existing text size. Editing still uses the plain markdown editor.

### Board resize handle visibility (2026-11-05)

- Gave column resize handles a persistent subtle rubric red accent, stronger on hover
  and keyboard focus, so the drag target is visible before interacting.

### Calendar date typography (2026-11-05)

- Slightly enlarged weekday labels and date numbers in day/week and month views;
  used the existing rubric red for weekdays and regular dates. Today keeps its filled
  accent highlight and dates outside the current month remain muted.

### Epic appearance (2026-11-05)

- Added persistent epic color and shape choices on the epic page, shown in the sidebar,
  page title, board cards and task epic selector. Default remains the violet diamond.
- Added migration 0008 and command fields with undo/redo and sync support; regenerated
  bindings. UI interaction and core roundtrip tests cover appearance updates.
- Verified: 240 frontend tests passed, full Rust test suite passed, TypeScript,
  Biome and Clippy passed.

### Complete v0.5.0 and server Calendar (2026-11-05)

- Merged `worktree-capture-expand` (three commits); every local and fetched remote
  branch is now an ancestor of main. All other registered worktrees were clean.
- Committed application artwork, asset generators and illustrated UI icons; fixed SVG
  titles in both source and generators. Ignore nested tooling worktrees in Git/Biome.
- Shared Google provider in `crates/client::google`; server worker, authenticated runner
  and cache endpoints, durable credentials/ownership, exclusive renewed device leases.
- Settings → Calendar switches This device / Server, transfers credentials, waits for
  in-flight rounds, relinks existing events and shows the server's status/calendars.
- Account changes serialize with Calendar; disconnecting task sync pauses Google locally.
- Regression tests: handoff in both directions without duplicate events; Google edits
  reaching a second desktop; shown server events; persistence/0600; authorization and
  secret-free status; denied lease blocks token requests; active round blocks handoff.
- Validation: 141 Rust tests and 239 UI tests; all-target Clippy, formatting, typecheck,
  Biome, frontend production build, server release build and Linux debug `.deb` pass.
- Configured Forgejo `REGISTRY_TOKEN` with a new package-write-only token; GitHub
  update signing secrets are present. v0.5.0 tagging and remote publication follow.
- Live Google sign-in still needs the user's OAuth account; regression tests use the
  real sync HTTP server and a deterministic fake Calendar provider.

### M13 desktop sync and v0.5.0 review (2026-11-05)

- Integrated M12/M13 with main, preserving the metrics dashboard changes.
- Desktop worker, Settings → Sync, merge/replace, OIDC sign-in, token auth, attachments.
- Fixed recovery when only a replica with received ops survives; account changes racing
  network rounds; silently skipped operations; local workflow columns surviving replace;
  missing auth/join information after restart; SSE subscription race.
- Added outside-writer detection with `PRAGMA data_version` and full UI reload events.
- Bumped workspace, desktop package and Tauri versions to 0.5.0; release notes in
  `docs/releases/0.5.0.md`. Server Calendar handoff remains unimplemented and is documented.
- Validation: 137 Rust tests and 231 UI tests pass (2 opt-in perf tests skipped in
  each suite); Clippy for all workspace targets, Rust format, Biome, TypeScript,
  frontend production build, server release build, and Linux debug `.deb` build pass.
  Generated bindings match M13. Docker image and Windows/macOS installers were not
  exercised locally; Docker Desktop is not connected to this WSL distro.
- Release workflow now requires the reusable CI checks before publishing installers.
  Pending release scope: whether to ship device sync now with Calendar on one desktop,
  or implement the server Calendar runner before tagging.

### M12 Sync server (2026-11-05)

ADR 015 (implementation notes); setup `docs/server.md` (now matches the code).
- `crates/server` (`task-master-server`): axum. Routes `/health`, `/info`, `/sync/push`
  (schema check, 409 on mismatch), `/sync/pull` (pages of up to 1000), `/events` (SSE
  heads, keep-alive, ends on shutdown), `/blobs/{hash}` (HEAD/GET/PUT, hash checked, 50 MB),
  `/auth/oidc`. Auth modes none/token/oidc; scopes sync, api:read, api:write. Config from
  `TM_*`. Hourly backup thread: daily copy in `/data/backups`, upload of the copy and
  attachment content to S3 once each (`uploaded.txt`). CLI `serve`, `health`,
  `token add|list|revoke`, `version`. Graceful stop on SIGTERM.
- `crates/client` (`taskmaster_client`): `Client` and `sync()` (see the ADR).
- Core: wire types; `Store::last_seq`, `schema_version`, `clear_for_replace` (M13 join),
  `restart_sync`.
- `crates/server/Dockerfile` (distroless), `.dockerignore` additions,
  `.forgejo/workflows/server-image.yml` (homelab runner, `REGISTRY_TOKEN`).
- Tests: server 13 integration (two devices through the server, paging, attachments,
  tokens and scopes, schema refusal, events, clock offset, OIDC against a fake provider
  with refusals for audience/expiry/group/issuer/signature, lost-server refill, backups
  with a fake S3) + 5 unit; core +1 (replace). Found and fixed while testing: a fake S3
  that answered before reading the body broke the upload pipe (test fake only).
  Smoke run of the binary: token add/list, `/info`, 401 without a token, `health`, exit 0
  on SIGTERM. The Docker build itself is not run here (no Docker in this WSL); the locked
  release build of the package is (10 MB).
- New dependencies (server only, agreed in ADR 015): axum 0.8.9, tokio 1.54,
  jsonwebtoken 11.1 (rust_crypto), futures-util (already in the tree).
### Quick capture grows into the editor (2026-11-05)

Branch `worktree-capture-expand` (from `main`). In the `Ctrl+Shift+Space` window,
Shift+Enter saves the task and grows the window (900x720, within 90% of the screen,
resizable) into the full task editor (`TaskEditor`, page layout): title, properties,
description, subtasks, files, activity. Opening a subtask switches the editor to it
(`OpenTaskContext` replaces navigation where there is no router). While editing, the
window stays open on blur (so file pickers work); Esc leaves the current field, then
closes; Done and X close. The shell resets the window to 660x230 on every hotkey
opening. Window permissions added: `set-size`, `set-resizable`, `center`. Tests:
`captureWindow.test.tsx` (+3, injected `CaptureControls` like the title bar's). No new
dependencies.
- A task just created with Shift+Enter opens with the cursor in its description, from
  the capture window, a view's capture row or the New task dialog (`?focus=description`
  on the task page; `DescriptionEditor` `autoFocus`). Opening an existing task does not.
  Starting an edit now puts the cursor at the end of the text (was the start). Tests:
  app.test +2, the capture window test checks it, and the row test checks it does not.
- A task added from a view's top row (plain Enter) opens in the side panel with the
  cursor in its description. Settings → Adding tasks turns it off (per machine,
  `lib/capturePrefs.ts`, on by default). `useOpenTask` drops `focus` so the next task
  opened does not take the cursor. Tests: app.test +2.

### M11 Sync core (2026-11-05)

ADR `docs/adr/015-sync-server.md`. Agreed first with the user: one server that is a core
replica and the API; the desktop stays local-first and syncs asynchronously; CLI on the
local DB; MCP local by default, remote API optional; calendar sync on the desktop by
default, movable to the server; auth optional (base URL only, tokens, or OIDC);
**latest edit wins, per field, never a conflict prompt; a delete wins over a later edit;
multi-field rules repaired automatically**.
- Migration `0007_sync.sql`: `field_clocks` (HLC of the last write per field, tag links
  per task-tag pair; backfilled from `ops`), `ops.received`, index `ops_hlc`,
  `sync_state` (pushed seq, pull cursor).
- Op engine records field clocks on every local write. HLC receive rule
  (`Hlc::observe`); every write transaction first observes `MAX(ops.hlc)` (the CLI and a
  local MCP will share the database and device id). `Store::set_clock_offset` for clock
  skew (fed from the server time in M13).
- `sync` module: `SyncOp`, `OpsPage`, `Merged`; `Store::outbox` / `mark_pushed`,
  `ops_after` (server side), `sync_cursor`, `apply_remote` (one transaction, deferred
  foreign keys, dedupe by `op_id`, only newer fields written, inverse computed locally,
  change event). Repairs as local ops, deterministic: subtree of a deleted task, parent
  cycles (latest move kept), projects nested two levels, things in deleted projects or
  epics moved out, tasks on deleted statuses, `completed_at` follows status, same-name
  tags merged into the first-created one with their links.
- Import rebuilds field clocks, marks every op for a new push and clears `sync_state`.
- Tests: Rust +19 (18 in `tests/sync.rs` incl. a seeded random test of 3 devices with
  skewed clocks converging over 25 seeds, and the rules checked afterwards; 1 HLC unit).
  Mutation checks: making incoming ops always win fails 8 sync tests, disabling repairs
  fails 6. Perf budgets (10k tasks) still pass. Vitest unchanged (190).
- No new dependencies.

### Create tasks on the calendar (2026-11-05)

Branch `calendar-create` (stacked on `task-history`). Day and week views: press on an
empty spot of the time grid and drag to draw the time (quarter-hour snap; a plain click
makes a one-hour block), then type the task in the box beside it (capture markers work:
#tag !high +Project, with the same confirm before creating a project or epic). Task and
block are one batch (`createTask`'s new `schedule`, passed through `captureTask`), so one
undo removes both. `features/calendar/NewBlock.tsx`. Tests: calendar.test "creating a task
on the grid". Drawing stays within one day.

### Task history: undo, diffs, restore (2026-11-05)

Branch `task-history` (stacked on `remappable-shortcuts`). In a task's Activity: a quiet
"Undo last change" link, "Restore" on hover for any entry (puts the task back as it was
right after it), and description edits expand into a line diff. UI only: `lib/history.ts`
works out the old values from the activity's before/after and `restoreTask` sends one
ordinary batch (update_task + tag_task/untag_task), so the restore shows in the activity
and Ctrl+Z undoes it. Not put back (and said so): files, calendar blocks, the parent,
values pointing at deleted statuses/projects/epics/tags. Only the last 50 changes are
listed. Tests: `lib/history.test.ts`, attachments.test "task history".

### Remappable keyboard shortcuts (2026-11-05)

Branch `remappable-shortcuts` (stacked on `delete-tags`). `lib/keymap.ts`: the
remappable actions, their defaults, chord names ("Ctrl+K", "G I"), sequence matching and
checks (keys kept for typing are refused; a key used elsewhere moves). Saved per machine
in localStorage like the theme (only what differs from the defaults). `useShortcuts`
resolves through it; Esc, Ctrl+1–9, board/plan keys and Quick capture stay fixed.
Settings → Keyboard shortcuts records, removes and resets keys; the `?` overlay shows the
current keys with a "Change shortcuts" link. The sidebar's "G S" hint became a `?` box
(also on the rail). New default: Ctrl+, opens Settings. Tests: `lib/keymap.test.ts`,
app.test "keyboard shortcuts".

### Delete tags (2026-11-05)

Branch `delete-tags` (stacked on `menus-ui`). `TagMenu` (features/organize) offers "Delete
tag" with the number of tasks using it: hover ⋯ or right-click on a sidebar tag, ⋯ in the
tag page header (leaves for the Inbox first). `deleteTag` action: optimistic removal and
untagging; the core's `delete_tag` already untags and is one undoable batch. UI only.
Tests: `features/organize/tagDelete.test.tsx`. Renaming tags is still open (see Later).

### Dropdowns and menus restyled (2026-11-05)

Branch `menus-ui` (stacked on `project-icons`). Native `<select>` popups (gray OS list on
Windows) are gone: `Select` in `components/ui.tsx` is now Radix Select with an `options`
list and `onValueChange`; property pills open the same list (`SelectRoot`). One look for
every floating list: `MENU`, `MENU_ITEM`, `MENU_DANGER`, `MENU_SEPARATOR`, `MENU_LABEL`
plus `.tm-menu` in index.css (paper texture, layered shadow, scale-in, accent-tinted
highlight, check on the chosen option). Used by the sidebar, project, attachment and
filter menus. Tests pick options with `test/select.ts` `pickOption`. Not yet checked in
the real app on Windows.

### Project icons (2026-11-05)

Branch `project-icons`. The project page's color popover (now "Color and icon") offers 15
emoji, a field for any other one (kept to its first grapheme) and "No icon". A project
with an icon shows it instead of its color dot (`ProjectMark`): sidebar row and rail,
project title, task page breadcrumb and project pill, Today. UI only; the core already
had `ProjectChange::Icon`. Tests: `features/organize/projectIcon.test.tsx`.

### Board: collapsible and resizable columns (2026-11-05)

Branch `worktree-board-columns` (from `main`). ADR 004 addendum.
- `features/board/useBoardColumns.ts`: collapsed flag and width per status in
  `localStorage`, shared by every board; `lanesFor` (2 lanes from 512 px, 3 from 768 px).
- `BoardView`: collapse button and resize handle (drag, keyboard, double-click reset) in
  each header; collapsed columns become strips that still take drops (card goes on top);
  cells place cards side by side in wide columns; the drag overlay keeps the card's width.
- Tests: Vitest 196 (+6: prefs helpers; collapse/expand, Alt+→ into a collapsed column,
  resize and lanes). Checked in a browser with a fake core: drag-resize to 536 px gives
  two lanes, a drag onto the Waiting strip lands on top.

### Drop caps under headings (2026-11-05)

Branch `worktree-dropcap-headings`. On the task page the first paragraph after each
heading now gets a drop cap too: full size at the start and under `h1`, smaller (2.4em)
under `h2`–`h6`; headings clear the previous cap. CSS only (`index.css`).

### M10 Google Calendar sync (2026-11-05)

ADR `docs/adr/014-google-calendar-sync.md`; setup guide `docs/google-calendar.md`. Agreed
first: token in `config.json`, day plans pushed as all-day events. Free (no billing).
- Core `calendar` module: `CalendarProvider` trait, `sync()` (calendars → pull edits from
  the target calendar → push → shown calendars), `StoreAccess`; migration
  `0006_calendar_sync.sql` (sources, links, cached events; outside `ops`, not exported;
  import forgets links); app wins on conflicts; relink by stored key; RFC 3339 helpers;
  `Error::Remote`.
- Shell: `google.rs` (loopback OAuth with PKCE, least-privilege scopes, token refresh,
  Calendar v3 calls, JSON mapping, revoke), `calendar_sync.rs` (sync thread: 10 s after
  start, every 5 min, 4 s after task/block changes, Sync now; status; commands
  `calendar_status`, `google_connect`, `google_disconnect`, `set_calendar_shown`,
  `calendar_sync_now`, `calendar_events`; event `CalendarSynced`). `config.json` gains
  `google`. Direct deps `sha2`, `getrandom` (already in the tree).
- UI: `Api.calendar` (optional); Settings → Calendar (setup steps, client ID/secret,
  connect, calendars with checkboxes, last sync and report, errors, Sync now,
  Disconnect); calendar view shows events read-only (timed ones beside blocks, all-day
  ones in the lane and month cells, details popover with "Open in Google Calendar") and
  the sync state in the header.
- Tests: Rust 90 (+13: 7 sync engine against a fake server, 1 RFC 3339, 6 Google client
  incl. a real loopback listener with a preconnect socket; one mutation check of the
  conflict rule); Vitest 187 (+4: events on the calendar, settings connect/toggle/
  disconnect). Browser preview (fake core) checked both themes.
- Found while testing: Chrome's idle preconnect sockets would have aborted the sign-in;
  now ignored.

### M9 Calendar views and time blocks (2026-11-05)

ADR `docs/adr/013-calendar.md`. Agreed first: Google first (CalDAV later, provider trait),
dedicated calendar for pushed blocks, custom grid on dnd-kit, local M9 then sync M10.
- Core: migration `0005_time_blocks.sql`; `TimeBlock` + `BlockOutcome` in the snapshot
  and `Changes`; `create_time_block` / `update_time_block` (start, end, outcome) /
  `delete_time_block` with ops, undo, task `updated_at`; 24 h limit; activity entries
  `schedule` / `unschedule` / `reschedule` / `block_outcome`; export/import
  (`ImportSummary.time_blocks`).
- UI: `lib/calendar.ts` (dates, month grid, overlap layout, `resolveDrop`, next slot);
  actions `scheduleTask`, `moveBlock`, `setBlockOutcome` (done completes the task, one
  batch), `deleteBlock`; `/calendar` page (sidebar, `g c`, palette) with a task tray
  (Today + searchable other tasks, Schedule button), day/week grid (all-day lane of
  planned/due tasks, blocks side by side, drag to move, resize from the bottom edge,
  block menu: outcome, open task, remove; Delete key; now line; drop preview), month
  grid (blocks, planned and due tasks, "+N more", day number opens the day). Range
  remembered in `localStorage`.
- Tests: Rust +6 (`tests/time_blocks.rs`); Vitest 183 (+30: calendar model, block
  actions, calendar page). Checked in a browser with a fake core (Playwright): drags from
  the tray and between days land on the pointer's quarter hour, both themes, month view.
  Fix found there: drop position now tracks the real pointer (dnd-kit's delta counts
  scrolling).
- No new dependencies.
### Task page matched to the mockup (2026-11-05)

User, with a screenshot of 0.3.0 next to the mockup: the full task page still did not
look like the design. Branch `worktree-mockup-parity` (from `main`), merged to `main` and
released as **v0.3.1** (2026-11-05).
- Canvas and sidebar texture: vertical fibre only. The crossing near-horizontal grain
  read as graph paper on Windows.
- `PropertyPills` (page only): set properties as tinted pills without icons, the status
  tinted by its color, due as "Due Fri, Nov 6" (red when overdue), tags inline as pills;
  unset ones (Priority, Due date, Add to Today, Epic, Estimate, + Tag) as quiet labels
  after them. Native select/date inputs lie invisibly over the pills (date opens the
  picker); the estimate edits in place.
- Description: drop cap in the rendered view (`.tm-dropcap`), "Keep writing… Markdown
  works." under the text, no tall empty block.
- Subtasks (page): "Subtasks · 2 of 4" with a green progress bar, square boxes filled
  with the new `--tm-done` green; they now come right after the description, attachments
  after them (one quiet "Attach file" line when there are none).
- Bigger title ring is 2 px.
- Tests: Vitest 156 (+3: due label, page pills, subtask progress). Checked visually in
  both themes with a throwaway Vite harness (fake API, mockup's task). Rust unchanged.

### Parchment rubric red restored (2026-11-05)

User: the red accents from the mockup were missing on tasks. The app used one neutral ink
for headings in both themes and Tailwind's stock red/orange for priorities.
- New theme variables `--tm-rubric` (headings: #8b2e1f on parchment, #d4d4da in the dark,
  as in the mockups), `--tm-urgent`, `--tm-high` (mockup tones per theme); Tailwind colors
  `rubric`, `urgent`, `high`.
- Rubric on list group headers, board column and lane headers, the sidebar's Projects
  label, the full page's Subtasks and Attachments labels, and description headings.
  Priority text and pills use the urgent/high tones.

### Windows title bar (2026-11-05)

ADR `docs/adr/012-windows-title-bar.md`. The user's choice over recoloring the system bar.
- `tauri.windows.conf.json`: main window `decorations: false`, `shadow: true` (a shell
  test keeps its window list equal to `tauri.conf.json` otherwise).
- `TitleBar` (32 px): sidebar-colored part as wide as the sidebar (open or rail), canvas
  elsewhere, deep drag region (Aero Snap, double-click maximizes), Windows-style
  minimize / maximize-restore / close (Segoe glyphs, red close, dims unfocused); also on
  the loading and error screens. `SIDEBAR_WIDTH` shared with the sidebar.
- Window permissions for dragging, minimize, maximize, close.
- Fix: closing the main window quits (the hidden capture window kept the process alive).
- Tests: Vitest 153 (+4 title bar), Rust +1 (config drift). Linux smoke run unchanged.

### M8 Markdown preview and attachments (2026-11-05)

ADR `docs/adr/011-attachments-and-markdown.md`. Agreed first: rendered by default, click
to edit; 50 MB per file.
- Core: migration `0004_attachments.sql`; `Attachment` in the snapshot and `Changes`;
  `create_attachment` / `update_attachment` (rename) / `delete_attachment` with ops, undo
  and task `updated_at`; activity entries `attach` / `detach` / `rename_attachment`.
  `FileStore` (`files.rs`): content by SHA-256 in `attachments/` beside the DB, streamed
  writes, size limit, mirror to backups, checked import; `clean_file_name`, `mime_for`.
  Daily backups mirror files; export/import carry them (`ImportSummary.missing_files`).
- Shell: `store_file`, `store_data` (base64), `open_attachment`, `save_attachment`,
  `open_url`; `tm:` protocol (async) serving files by attachment id; CSP `img-src`;
  remote backup uploads files once (`attachments-uploaded.txt`); export writes
  `<name>-attachments/`. `tauri-plugin-opener` (Rust only).
- UI: `MarkdownView` (GFM, attachment images and file links, external links via
  `open_url`, clickable checklists, no raw HTML, no remote images), `DescriptionEditor`
  rendered by default (click / pencil to edit, Esc or blur saves), paste and drop of files
  into the editor, `AttachmentList` (thumbnails, open, save a copy, insert in
  description, rename, remove, Attach file, drop target), `useFileDrop` (OS drops via
  Tauri, routed to `[data-file-drop]`), `.tm-prose` styles for both themes. `Api.files`
  is optional, so existing test fakes are unchanged.
- Tests: Rust +13 (8 attachment integration tests, 5 file store); Vitest 149 (+17:
  helpers, attachment actions, task page: rendering, checklist, click to edit, paste,
  OS drop on list and description, dialog pick, activity).
- Smoke run of the debug app on a fresh DB: starts, migrates to v4, no errors.
- New dependencies: `sha2` 0.11.1, `base64` 0.23.1, `tauri-plugin-opener` 2.7.2,
  `react-markdown` 10.1.0, `remark-gfm` 4.0.1.

### M0 Scaffold (2026-11-04)

- Cargo workspace (`crates/core`, `apps/desktop/src-tauri`) and pnpm workspace (`apps/*`).
- Toolchains pinned: Rust 1.99.1 (`rust-toolchain.toml`), pnpm 12.17.0 (`packageManager`), Node >= 24.
- Tauri 2.12 + React 19 + TypeScript 7 + Vite 8 app in `apps/desktop`.
- `taskmaster-core` crate with a `ping()` function and a test.
- `ping` wired core → Tauri command → UI through `tauri-specta`; `bindings.ts` is generated by
  the debug app and by the `export_bindings` test, and CI fails if it is stale.
- Biome (recommended rules), Vitest, clippy (`-D warnings`), rustfmt.
- Forgejo CI (`.forgejo/workflows/ci.yml`): fmt, clippy, cargo test, bindings check,
  Biome, typecheck, Vitest, Tauri `.deb` build. Linux only.
- `docs/plan.md`, `docs/adr/001-stack.md`, `CLAUDE.md`.
- Placeholder app icon (`apps/desktop/src-tauri/app-icon.png`, regenerate the set with
  `pnpm --filter desktop tauri icon src-tauri/app-icon.png`).

Verified locally on Linux: all checks pass; release build produces a 2.9 MiB `.deb`.

### M7 CI on GitHub (2026-11-05)

ADR `docs/adr/010-ci-on-github.md`. The Forgejo checks moved to `.github/workflows/ci.yml`
(every branch push and PR, tags left to release.yml); `.forgejo/workflows/ci.yml` is a
manual-only stub that must stay (otherwise Forgejo runs the GitHub workflows). GitHub repo
made public for updates; v0.2.0 tagged and released from `main`.

### M7 In-app updates and build info (2026-11-05)

ADR `docs/adr/009-in-app-updates.md`; release steps in `docs/release.md`.
- `tauri-plugin-updater` 2.14.0 + `tauri-plugin-process` 2.4.0 (Rust and JS), capabilities
  `updater:default`, `process:allow-restart`. Endpoint: GitHub `releases/latest/download/
  latest.json`; Windows passive install.
- Signing key in `~/.tauri/task-master.key*` (back it up); public key in `tauri.conf.json`;
  secrets `TAURI_SIGNING_PRIVATE_KEY(_PASSWORD)` set on the GitHub repo.
- Update bundles only in releases (`tauri.updater.conf.json` via the release workflow),
  so Forgejo CI and local builds need no key. Releases now publish automatically.
- UI: `lib/updater.ts` (UpdateSource + zustand state machine), Settings → About and
  updates (version, build commit and date, check / download with progress / restart /
  retry), sidebar "Update to x.y.z" pill; quiet check 10 s after start and every 6 h.
- Version 0.2.0 (tauri.conf.json, Cargo workspace, package.json).
- Verified locally: signed release build (`.deb.sig`, `.AppImage.sig`) with the key, and
  the unsigned CI-style build without it. Tests: 132 Vitest (+8: update store, About UI).

### M7 Redesign (2026-11-05)

From user feedback after the first Windows build; mockup agreed first (claude.ai canvas
"task-master redesign"). Decisions: `docs/adr/008-redesign.md`.
- Themes: every color a `--tm-*` variable; semantic Tailwind colors (`canvas`, `ink`,
  `accent`...); `neutral-*` and `blue-*` remapped per theme. Dark (default, gold accent) and
  Parchment (light: vellum, brown ink, rubric red, CSS grain). Settings: Dark / Parchment /
  Follow the system.
- Type: MedievalSharp (display) + Source Serif 4 (body), bundled. Icons: lucide-react.
- Sidebar: New task + Jump to, smart lists with icons, projects with hover + and ⋯ menu
  (rename, color, archive, delete; right-click; double-click renames), foldable Epics /
  Saved views / Tags, collapsible to a rail. Ctrl+1–9 jump to projects.
- New task dialog (sidebar, Ctrl+N; takes the current project/epic/tag/Today);
  Shift+Enter adds and opens. CaptureBox variants: inline, dialog, window.
- Full task page `/task/$taskId` (panel's Open, Shift+Enter on a row; Esc goes back).
- View header: big title, List/Board switch, Display and Filter menus. Restyled rows (round
  status-colored checkbox, selects on hover), board, palette, settings, Plan my day.
- Capture window 660x230 for the new layout.
- Tests: 124 Vitest (+6: full page from panel and Shift+Enter, New task dialog with project
  default, Ctrl+N / Ctrl+2, sidebar rename, dialog defaults); tests updated for the
  Display/Filter menus and folded sidebar sections. Rust unchanged.
- New dependencies: `lucide-react` 1.61.0, `@fontsource/medievalsharp` 5.3.0,
  `@fontsource-variable/source-serif-4` 5.3.0.

### M6 feedback: discoverability (2026-11-05)

Branch `m6-ux-feedback`. From the first Windows test: "no task creation button", "can't
rename projects" (both existed, but could only be found through Enter or a double-click).
- `CaptureBox`: an "Add task" button (becomes "Create" when confirming a new project or
  epic); a failed parse or a markers-only line now shows an inline error instead of doing
  nothing.
- `EditableTitle` (project, epic and saved view pages): a single click or the ✎ Rename
  button edits the title; the input now gets focus with its text selected (`InlineInput`
  `autoFocus`).
- Tests: 118 Vitest (+3: Add task button, parse failure, rename from the project page).

### M6 Hardening (2026-11-04)

- Core: migration `0003_statuses.sql`; status commands (create, update incl. WIP limit,
  delete) with workflow guards; `daily_backup` (VACUUM INTO, keep 14), `backup_to`,
  `export` / `import` (versioned JSON of every user table; replace-all, FK-checked, clears
  history); `utc_date`.
- Shell: `config.json` (data folder, remote backup; 0600), backup thread (20 s after start,
  then every 15 min), remote upload to Garage S3 (presigned PUT, retry, status), commands
  `get_config`, `set_remote_backup`, `test_remote_backup`, `backup_status`, `backup_now`,
  `export_to`, `import_from` (backup first), `set_data_dir` (copy + restart);
  `tauri-plugin-dialog`.
- UI: Settings (`/settings`, sidebar, palette, `g s`): workflow editor (order, name,
  color, category, WIP limit, add, delete), theme (system/light/dark), data folder,
  backups, export/import with confirmation, remote backup form with test. Store handles
  statuses as an ordered kind (optimistic + rollback).
- Perf: `cargo test --release -p taskmaster-core --test perf -- --ignored` (10k hydrate
  ~23 ms vs 300 ms; write ~75 µs); `PERF=1 pnpm --filter desktop exec vitest run
  src/perf.test.ts` (board ~1 ms, list ~4 ms vs 16 ms).
- Release: `.github/workflows/release.yml` (tauri-action, Linux/Windows/macOS draft
  release on `v*` tags); `docs/release.md`, `docs/backups.md`.
- Tests: 57 Rust (+ status rules, export/import, backups rotation, config, upload errors;
  2 perf ignored) and 115 Vitest (+ status actions, theme, settings UI; 2 perf opt-in).
- Decisions: `docs/adr/007-hardening.md`. New dependencies: `tauri-plugin-dialog` 2.8.3
  (+ JS), `rusty-s3` 0.10.2, `ureq` 3.4.3, `url` 2.5, `serde_json` in the shell.

### M5 Speed (2026-11-04)

- Core `parse` module: capture syntax (`#tag @Project +epic:X !high ^fri`, quoting,
  relative dates) as a pure function with an `insta` snapshot; `resolve` matches names
  (tags exact; projects and epics exact, unique prefix, unique word). `Store::parse_capture`.
- Shell: read-only `parse_capture` IPC; `tauri-plugin-global-shortcut` with
  `Ctrl+Shift+Space` showing a hidden, undecorated, always-on-top `capture` window
  (`capture-opened` event); registration failure is logged, not fatal.
- UI: `CaptureBox` everywhere (live preview chips, warnings, confirm an unknown
  project/epic with a second Enter; markers beat view defaults); `CaptureWindow`;
  `captureTask` builds one batch (new tags/project/epic + task).
- Command palette (`Ctrl+K`): actions, views, projects, epics, tags, and tasks via FTS
  search over titles and descriptions; arrows/Enter/Esc.
- Shortcuts: `g i / g t / g a`, `?` overlay; Plan my day on Today (`?plan=1`, `1`–`9`).
- Tests: 48 Rust (+4: parser snapshot, matching rules, capture resolution against live
  entities; date math) and 109 Vitest (palette ranking, plan candidates, capture batches,
  UI: preview/confirm, palette search, g-navigation, help, plan my day).
- Decisions: `docs/adr/006-capture-and-palette.md`. New dependencies:
  `tauri-plugin-global-shortcut` 2.4.1, `insta` 1.49 (dev).

### M4 Organization (2026-11-04)

- Core: migration `0002_views.sql` (timestamps + soft delete on `views`); typed, versioned
  `ViewSpec` (scope, filter, group_by, sort, layout, swimlane, toggles) exported to TS;
  `create_view` / `update_view` / `delete_view` with ops and undo; views in `Changes`.
- `lib/views.ts`: one spec-driven path for every view: tag scope, filters (status,
  priority, project, epic, tags, due), list grouping (status, project, epic, priority, due
  buckets), sorts (smart, manual, due, priority, newest, recently updated). `buildBoard`
  takes the same spec; a status filter limits the columns.
- Saved views: `/view/:id`, sidebar section, "Save as view" from any page, filter bar,
  draft edits with Save/Revert, rename (double-click), delete. Built-in views keep their
  display choices per machine (`useViewPrefs`, reads M3 keys).
- Tag views: `/tag/:id` from the sidebar; capture in a project/epic/tag/Today view sets it.
- Projects: page header with rename, color, area move, archive/unarchive, delete; sidebar
  archived section and drag to reorder siblings (post-drop link navigation cancelled).
- Epics: page with state, target date, home project, description and progress; done and
  dropped epics collapsed in the sidebar.
- Tests: 44 Rust (+5: view roundtrips, ordering, validation, UI JSON with defaults,
  migrating a v1 DB) and 97 Vitest (filters, grouping, sorting, board filters, project and
  epic actions, saved view and tag view UI flows).
- Decisions: `docs/adr/005-saved-views.md`. No new dependencies.

### M3 Kanban (2026-11-04)

- Dev machine setup (desktop, WSL2 Debian 12): rustup with the pinned toolchain, Node 24 via
  nvm (default), pnpm 12.17.0 via `npm i -g` (corepack under nvm failed to resolve pnpm 12),
  Tauri apt packages (`libwebkit2gtk-4.1-dev`, `libxdo-dev`, `libssl-dev`,
  `libayatana-appindicator3-dev`, `librsvg2-dev`, `file`).
- Core: rank rebalancing. A task rank over `MAX_RANK_LEN` (32) rewrites its status column with
  short keys in the same batch (one undo); rebalance ops carry only `rank` and are left out
  of `task_activity`.
- Board (`lib/board.ts`, `features/board/`): columns per status with counts and WIP warning,
  cards (title, priority, project color, epic, tags, subtask progress, due), manual rank
  order, swimlanes by project/epic/priority (a drop into a lane sets that field), subtask
  and cancelled toggles, virtualized cells, dnd-kit drag within/between cells with overlay,
  `Alt+←/→` keyboard moves, Space for keyboard drag, Enter/click to open.
  Inbox and Today boards keep tasks closed today, so the Done column is not always empty.
- `ListView` became `features/shell/ViewPage.tsx`: list/board toggle and board options per
  view, remembered in `localStorage` (`useViewPrefs`).
- `moveCard` action: one `move_task` (or one `update_task` with the lane change); renumbers
  the cell when the drop neighbours share a rank.
- Perf tooling: `cargo run --release -p taskmaster-core --example seed -- <db> <n>`; debug
  builds open `TASK_MASTER_DB` when set. `buildBoard` on 10k tasks: ~2.3 ms (no lanes),
  ~3.5 ms (lanes), model only.
- Tests: 83 Vitest (board model, drop ranks, 50 random drags through the store, board UI:
  layout toggle, Alt+→, open, lanes) and 39 Rust (rebalance + undo, 50 random drags against
  a reference model with undo of each).
- Decisions: `docs/adr/004-board.md`. New dependencies: `@dnd-kit/core` 6.3.1,
  `@dnd-kit/sortable` 10.0.0, `@dnd-kit/utilities` 3.2.2.

### M2 List and detail (2026-11-04)

- Store (`src/store`): normalized Zustand store over an injected `Api`, hydrated from
  `snapshot`; serialized optimistic writes with per-entity rollback; own-vs-foreign change
  event matching; undo/redo.
- Actions: create (with client UUIDv7 + rank), update, toggle done, delete with subtasks,
  set parent/promote, reorder subtasks, tag/untag, create tag on a task, create project/epic.
- Views (`src/lib/views.ts`): Inbox, Today (picked today, or due today/overdue and open),
  All, project (areas include their projects), epic; default sort (today, overdue,
  priority, due, rank); status groups with a two-level subtask tree.
- UI: sidebar (counts, projects tree with inline add, epics with progress, tags), list view
  (virtualized, inline title/status/priority/due, collapsible groups and subtasks, capture
  input), detail panel (all fields, CodeMirror markdown description, tag picker,
  subtask checklist, activity feed from `ops`), error toast, shortcuts.
- Core: `task_activity` query + Tauri command.
- Tests: 66 Vitest (rank vectors shared with Rust, views, store, API wrapper, full-app UI
  in jsdom) and 37 Rust. Release `.deb` builds (4.7 MiB) and starts.
- Decisions: `docs/adr/003-frontend-state.md`.

### M1 Data core (2026-11-04)

- Schema `0001_init.sql` (plan section 4) with indexes, FTS5 triggers and the six default
  statuses (fixed ids). Migrations run at startup; an existing DB is copied to `backups/` first.
- `Store` API: `open`, `execute`/`execute_all` (atomic batch), `undo`, `redo`, `snapshot`,
  `search`, `subscribe`. Modules: `model`, `db`, `ops`, `commands`, `history`, `query`,
  `events`, `rank`, `clock`.
- 16 commands: create/update/move/set-parent/delete task, tag/untag, and create/update/delete
  for projects, epics and tags. Every write appends `ops` (patch + inverse, batch id, HLC).
- Fractional ranks ported from `fractional-indexing`; shared vectors in
  `crates/core/test-vectors/rank.json`.
- Tauri commands `snapshot`, `execute`, `undo`, `redo`, `search` (+ `ping`) and a
  `storeChanged` event; DB at `<app data>/task-master.sqlite`.
- 36 Rust tests: every command with undo and redo back to the exact snapshot, validation
  rules, atomic batches, events, search, the ops log, migration of a fresh and an existing
  file, and the UI's JSON wire format.
- Design choices and deviations: `docs/adr/002-data-core.md`.

Verified locally: all checks pass; the app creates and migrates its DB on first launch.

### M0 deviations from the plan

- CI is Forgejo, Linux only; the 3-OS matrix moves to M6 (ADR 001).
- Biome pinned to 2.6.4: pnpm 12's minimum release age rejected 2.6.5 (released the same day).
  Bump it in a later session rather than adding a release-age exclusion.
- `vite.config.ts` is not in the app's `tsc` project (it would need `@types/node`); Vite
  still type-strips it on load.
- Packages implied by the stack but not named in the plan: `tauri-build`, `@tauri-apps/api`,
  `@tauri-apps/cli`, `@vitejs/plugin-react`, `typescript`, `specta`, `specta-typescript`.

## Not yet verified

- M10 against the real Google API (needs the user's OAuth client): sign-in in the
  browser on Windows and in WSL (where it depends on xdg-open finding a browser), the
  task-master calendar created once, blocks and plans appearing, a move / resize /
  delete in Google coming back, 410 handling, shown calendars, Disconnect revoking.
- M9 in the real window (WebKitGTK / WebView2): drag feel, resize, `color-mix` block
  fills, scroll position on open, migration of an existing DB to v5.
- Windows title bar on Windows: drag, double-click, Aero Snap, resize from every edge,
  shadow, maximized size (taskbar not covered), buttons in both themes, unfocused dimming,
  the strip lining up with the sidebar (open and rail), close quits the process.
- M8 by hand in the real window: paste a screenshot (Windows Snipping Tool, Linux), drop
  a PDF from the file manager onto the description and onto Attachments (drop position
  on HiDPI screens), images through `tm:` on Windows (`http://tm.localhost`), open and
  save a copy, links open in the browser, prose styles in both themes, a backup folder
  with `attachments/`, the remote upload of files, export + import on another machine.
- M2 UI by hand in the real window (`pnpm dev`): layout, dark mode, CodeMirror, popover.
- M6 by hand: Settings in the real window; dialogs (export, import, data folder + restart);
  a remote upload to Garage after creating the bucket/key (docs/backups.md); dark/light
  toggle; board scrolling with the 10k seed; first GitHub release after the mirror is set
  up (docs/release.md); fresh install on Linux and Windows (M6 "done when").
- Quick capture on macOS (0.25.x fix): the cursor is in the input on every opening, also
  after an expanded one, over a full-screen app; Shift+Enter leaves it in the
  description; capture still does not bring the main window forward.
- M5 by hand: `Ctrl+Shift+Space` in a native X11 session or on Windows (WSLg only sees it
  while a WSLg window has focus), the capture window (appears centered, focused, hides on
  blur/Esc/save), the 3 s capture goal, palette feel. Shift+Enter there: the window
  grows and re-centers (WebKitGTK and WebView2, HiDPI), stays put while a file picker is
  open, and opens small again next time.
- M4 by hand: saved view save/revert/reopen, filter bar popovers, project drag in the
  sidebar, archive/delete flows, epic fields, dark mode.
- M3 board by hand: pointer drag feel (jsdom cannot test it), shaking a card between columns
  (the update-depth loop fix, ADR 004), drag between lanes, dark mode,
  and scrolling on WebKitGTK with a seeded DB:
  `cargo run --release -p taskmaster-core --example seed -- /tmp/seed.sqlite 10000`, then
  `TASK_MASTER_DB=/tmp/seed.sqlite pnpm dev`.

- Window opens on **Windows** and **macOS** (M0 "done when" asks for Windows). No CI for them yet.

## Next

1. Done 2026-11-04: Garage bucket + key configured; GitHub push mirror (SSH); `main`
   fast-forwarded to M6; Forgejo CI green; `v0.1.0` tagged and its draft release built for
   Linux, Windows and macOS (9 assets). Left: install it fresh on Linux and Windows, then
   publish the draft.
2. Use the app daily for two weeks; collect issues in the app itself.
3. Then Phase 2 (folder workspaces and the `tk` CLI on the same core and parser).

## Later

- ADR 055 (accepted 2026-12-23, not started): one's own server and a team's at the same time, as
  two connections. Its milestones are M1 engine, M2 accounts, M3 desktop, M4 phones.
- Teams (ADR 048): the phones cannot open an invite link, show no roles, and still offer a viewer
  edits the core refuses; Lineage and Roadmap on the desktop do too. Members inviting viewers,
  and edit links for admins only, stay as the ADR's open choices.

- Audit 2026-12: on a team server, "run Calendar on the server" now answers 403 to every
  `--user` token, the operator's included (it never synced their space, ADR 033): a
  per-member runner, or admins through now that roles exist (ADR 048).
- Audit 2026-12 (open, kept as they are by decision 2026-12-22): "Plan only"/"Ask first"
  agent sessions keep every MCP write and delete tool; sessions opened from the Claude
  desktop app use the global server without `--session`; `reporter_id`/`assignee_id` are not
  checked against the pushing member; personal undo overwrites a later edit synced from
  another device. Still open: opened attachments are copied to the shared `/tmp` on Linux
  and never cleaned (minor); Rust `views` title sort is byte order while the desktop's is
  locale and numeric; a due date of 9999-12-31 makes an all-day event end in year 10000;
  a member's device can now write an edit under a teammate's name (the price of restores
  repairing from any device; comments and authors in the row stay checked).

- Jira (ADR 049, Later): Jira epics as epics here; comments; running the sync on the server
  like the calendar; a mark on linked tasks in lists and boards; Server/Data Center.

- The epic page's "Home project" picker also offers projects of the other space
  (personal/team), which the core should refuse (read from `spaces.rs` `route` and
  `live_project`, not reproduced). `canBeHome` in `lib/epics.ts` has the rule.

- Agents: a cap on background sessions running at once (the rest wait), so a batch sent
  together does not use a plan's 5-hour window in minutes.
- Agents: Claude Code 2.1.329's `--help` lists `manual` and `dontAsk`, no longer `default`,
  as permission modes; "Ask first" still passes `default`, which works.

- Scribe, from the meeting of 2026-11-27: (1) propose echo cancellation on the microphone's
  audio before transcription; (2) the same words are up to 3 s later on the microphone:
  whisper's timing or the recorder's alignment, not known which; (3) one remote person came
  out as 15 voices.
- Startup JavaScript: load Calendar, Roadmap, Metrics, Scribe and Settings on demand in
  `router.tsx` (about 590 KB gzipped loads at launch without boards). Measure before and after.
- Scribe: recognise a voice across meetings (name Ada once, find her next week). Needs the
  speaker embeddings diarization computes and drops today: storing them per named voice is
  a schema and privacy change; propose it first (ADR 040).
- Scribe: a recording shorter than 30 s still costs one full encoder pass, because whisper
  pads every window to 30 s (about 20 s on a 6-core Ryzen 5 5500 with large-v3-turbo). A
  smaller `audio_ctx` for a short last chunk would make it proportional; measure what it
  does to accuracy first.

- iOS: the `ios.yml` macOS job still uses `macos-26`/Xcode 26; this Mac has Xcode 27.2.
  Check the project.yml changes (PRODUCT_NAME, EXCLUDED_ARCHS) on CI.
- `GET /roadmap.svg|png` on a team server reads the server's own space, like the remote
  MCP: a member's token should draw their personal space, or the team's (a `space`
  parameter).
- Team spaces (ADR 033) left out of T1–T5: watchers; OS notifications (notification
  plugin, a new dependency to propose); a mention picker; assignee avatars on cards and
  rows; MCP tools for the team space (the remote MCP serves the server's own space);
  Google Calendar sync of blocks on team tasks; dependencies between spaces; roles, OIDC
  for team users, invite links. Try first: two desktops against a `TM_TEAM=on` server.

- Roadmap images (ADR 034, 035): per-view share tokens (proposed); an MCP tool returning the image; a light/dark choice in
  the menu instead of the app's theme. The Lineage page still sorts ranks with
  `localeCompare` (`LineagePage.tsx`), unlike the rest of the app.
- Notes (ADR 032): reorder folders by drag; a Notes page listing all notes; backlinks
  between notes (`note:<id>` links). (The first follow-ups landed on
  `notes-integrations`.)
- Roadmap (ADR 031): an MCP tool to read a roadmap (bars, late links); "push dependents"
  when a bar moves past them; moving an epic's bar could offer to shift its tasks; a
  `start_date` on epics and tasks if starts matter outside the roadmap.
- From the macOS run (2026-11-19, see Current milestone): `spellcheck`/autocorrect off
  and no smart punctuation on path inputs; add `cmake` to `devenv.nix` (whisper.cpp,
  sherpa-onnx); a session with both the claude.ai connector and the local server has two
  task-master tool sets (only the local one records the conversation id).
- Terminal sessions (ADR 028): show them in the MCP (`list_agent_sessions` or their own
  tool), and on the task page when one is filed under a task.
- The `.cargo/config.toml` comment still says whisper-rs-sys falls back to its shipped
  bindings where libclang is missing; it doesn't (bindgen panics first). Correct it (the
  agent could not edit that file). The first whisper.cpp cmake build in a fresh target
  profile sometimes fails and passes on retry (seen in WSL; not investigated).
- Milestone numbers: the Scribe plan's next step was also called M21 (summary, action
  items); it becomes M23 (M21 and M22 went to terminal and desktop app sessions).
- Scribe (meetings, docs/meetings-plan.md, ADR 025/026): M18–M20 built; M21 (summary,
  action items, MCP transcript search) to do. After it: a synced contacts list replacing
  free-text participant names (task `01a1d747…`), live captions, Linux capture, voice
  profiles, recurring meetings. Check on real Windows/macOS hardware: transcription speed
  with `large-v3-turbo`, Metal, the release builds of whisper.cpp and sherpa-onnx (x86_64
  macOS is cross-built on an arm64 runner).
- Git, on top of `project_git` (ADR 017): record the release (tag + commits, commit,
  branch) an agent session started and ended on, as new `agent_sessions` columns (a
  migration, synced); stamp a task with the release it was finished on; a "create PR"
  link built from the repository's remote (`git remote get-url origin`, Forgejo/GitHub
  URL forms). Each feature hides when `project_git` returns null.

- Agents page: Claude subscription usage (5-hour and weekly windows) from Claude Code's
  `rate_limit_event` stream lines (capture a real one first; the shape is not in the
  fixture); a daily spend chart; split a long session's cost across the days it ran.

- MCP for your own Claude (docs/mcp.md, Later): an opt-in flag so Claude creates tasks
  owned by the user (ADR 017 rule change, decide first); the `claude mcp add` line to
  copy in Settings → Agents; a Claude Code plugin marketplace. (The remote endpoint for
  claude.ai and mobile is M17, ADR 024.)

- Task drop targets (`features/shell/taskDrop.ts`): let the calendar tray and blocks use
  them too; open the collapsed Epics section on hover while dragging; targets in the
  collapsed sidebar rail; drop on the Lineage nav item to open Lineage focused on the
  dragged task and the open one.

- Lineage: drag a task from the side panel onto the canvas (left/right half of a card =
  prerequisite/dependent). Left out for now: HTML5 drag and drop is unreliable in the
  Windows webview while Tauri's file drop is on; the panel's link chips cover it.

- Lineage: a "Ready (not blocked)" filter for list and board views needs a new
  `ViewFilter` field in core (spec, bindings); only the Lineage canvas has it so far.
- Sync: op compaction together with the 30-day purge. Device sync, outside-writer
  reload, server Calendar and its runner handoff are implemented.

- Calendar sync: Google's refresh token in the OS keychain too (CalDAV's password is,
  ADR 037); a push right after each change instead of the 4 s pause; show which blocks
  are synced (a small cloud mark); pick another calendar as the target.
- CalDAV: a VTIMEZONE whose name maps to nothing is read at its standard offset (no DST);
  evaluate its observances instead if such feeds turn up.
- Quick capture editor: an "Open in Task Master" button (show the main window on the
  task page; needs an event to the main window); Ctrl+Z inside the capture window.
- Calendar: drag on empty grid to block out an _existing_ task (new tasks done); keyboard moves of blocks;
  week start and working hours in Settings; Today view counting tasks with a block today;
  block list and logged time on the task page; multi-day blocks shown across days in the
  month view.
- Drop cap on the full task page's description (needs care with CodeMirror measuring).
- Optional sans body font (one variable, `--font-sans`).
- Board: Shift+Enter on a card to open the full page.
- Board: column widths and collapsed columns per saved view (today: per machine, all boards).

- Multi-select (done in list and board, group drag on the board): pick with the keyboard
  (e.g. Shift+↑/↓ between rows); a bulk "Today" toggle and "move under a parent"; drag
  in the list view (it has none yet: no reorder, no drag to the sidebar or side panel).

- Core: writer thread + reader pool if the M6 perf test needs it (ADR 002).
- Core: status commands (M6), undo across restarts.
- Core: compile `ViewSpec` to SQL for the CLI and MCP adapters (plan section 5).
- Sidebar: drag a project into another area (today: the project page's Area menu); keyboard
  reordering of projects; reorder saved views.
- Bump `rusqlite` to 0.41 once `rusqlite_migration` supports it.
- Purge soft-deleted rows after 30 days (plan section 3), designed with sync (ops expiry);
  also delete attachment files no row uses any more (and their backup mirror copies).
- Windows title bar: snap layout flyout on the maximize button (WM_NCHITTEST); macOS
  overlay title bar.
- Attachments: preview a PDF or image in the app (lightbox) instead of the default app;
  attach from the capture window; resize pasted images.
- Secret key in the OS keychain instead of `config.json`; signed installers.
- Board: WIP limits are now editable (M6); quick in-board column add/rename could follow.
- CSP in `tauri.conf.json` is a strict baseline; revisit when adding the markdown editor.
- Replace the placeholder icon.
- Capture: a tray icon and a `--capture` flag (needs the single-instance plugin) for
  desktops that refuse global hotkeys; configurable hotkey in settings.
- Palette: run per-view actions (toggle board/list, group by) and task actions (done,
  move, tag) on the selected task.
- Board: `Alt+↑/↓` to reorder within a column;
  scroll a keyboard-moved card into view when it lands below the fold.

- Send to agent: a Model selector (Default/Opus/Sonnet/Haiku). Stored per session
  (`agent_sessions.model`, migration 0012) so follow-ups reuse it. Not yet run: cargo/pnpm checks.

- Release 0.19.0: merged the files-side-preview, lineage-arrange-crossings and sync-mode-toggle worktrees (phone branches left out).
