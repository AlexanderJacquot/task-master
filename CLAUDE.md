# task-master: conventions

The full plan is in docs/plan.md. Architecture decisions are in docs/adr/.

## Architecture

- All logic and data live in crates/core. The Tauri shell and the UI are thin adapters.
- Every mutation is a `Command` executed by `core::execute`, which writes rows AND
  an `ops` entry (patch + inverse) in ONE transaction. Never write tables directly.
- IDs are UUIDv7. Ordering uses fractional rank strings. Deletes are soft.
- Timestamps: Unix ms UTC. Calendar dates: ISO YYYY-MM-DD strings.
- IPC surface stays small: data edits only through execute; reads (snapshot, search,
  task_activity, parse_capture), settings/backup/export/import commands (ADR 007), and
  attachment content in/out (store_file, store_data, open/save_attachment, open_url,
  files_overview, purge_files; the `tm:` protocol serves files by attachment id; ADR 011,
  ADR 023), team member pictures (`set_member_picture` asks the server to set or remove
  one; `tm://localhost/member-picture/<hash>` serves it; ADR 047), and agent sessions, which run a
  process the core cannot own (agent_start/send/cancel/open_terminal/open_desktop/live, agent_brief,
  agent_notes, agent settings, Claude/Antigravity plan and quota usage, project folders and
  their git state; ADR 017, ADR 052; scan_terminal_sessions reads Claude Code's transcripts,
  ADR 028),
  and meeting recording and transcription on the device (scribe_*: status, devices,
  settings, start/stop, audio, recover, purge, usage, models, download/delete model,
  process/cancel; `tm://localhost/meeting-audio/…` plays it; ADR 025, ADR 026), plus the
  transcript reads `meeting_transcript` and `search_transcripts`, roadmap images
  (`roadmap_svg` draws one in the core, `save_image` writes a PNG or SVG; ADR 034), and the
  board reads `board_elements`, `board_changes`, `boards_showing` and `search_boards` (ADR 043),
  the moves to the team `share_project` and `share_board` (ADR 033, ADR 043), board share
  links on the sync server (`share_links`, `create_share_link`, `revoke_share_link`;
  ADR 046), Jira Cloud sync (`jira_status`, `jira_connect`, `jira_disconnect`,
  `jira_refresh_projects`, `jira_set_project`, `jira_set_status`, `jira_set_interval`,
  `jira_sync_now`, `jira_issue_types`, `jira_send_task`, event `JiraSynced`; ADR 049), and the live
  layer of the open team board (`live_join`, `live_send`, `live_leave`, event `live-update`;
  nothing of it is stored; ADR 043).
- apps/desktop/src/bindings.ts is generated. Never edit it by hand.

## Frontend

- Normalized store; views are pure functions of store + view spec (`src/lib/views.ts`).
- Writes are optimistic and reconciled with the entities returned by execute. New writes go
  in `src/store/actions.ts`: build the command and the optimistic entity together; send
  client-generated ids and ranks.
- Virtualize any list that can exceed 100 rows.
- Backgrounds, textures and effects follow docs/rendering-performance.md: no fine
  repeating gradients on large surfaces (use an image tile); measure new ones with
  `scripts/paint-bench/run.sh` against the release AppImage.
- Tests: plain functions (not `vi.fn`) for mocks that return rejected promises; component
  tests opt into jsdom with `// @vitest-environment jsdom` (stubs in `src/test/setup.ts`).

## Workflow

- Read progress.md at the start of every session; update it at the end.
- Core changes ship with tests (in-memory SQLite). Parser changes ship with snapshot tests.
- Run `cargo clippy -- -D warnings`, `cargo test`, `pnpm biome check`, `pnpm test`
  before declaring a task done.
- New dependency or architecture change: propose it first, then record an ADR.
- Stay inside the current milestone. Note ideas for later in progress.md under "Later".
- One milestone per branch (`m0-scaffold`, `m1-data-core`, ...).

## CI

- The repo lives on GitHub (public), where all workflows run; Forgejo only pull-mirrors it
  read-only (ADR 041, superseding the push mirror of ADR 010). Push branches and tags to
  GitHub: `.github/workflows/ci.yml` (lint, tests, Linux Tauri build on every push) and
  `release.yml` (installers for 3 OSes and signed in-app updates on `v*` tags; docs/release.md,
  ADR 009; then `aur.yml`, the AUR package `task-master-bin` from `packaging/aur/PKGBUILD`,
  ADR 018: it fails at its publish step by design until the AUR account exists). Keep
  `.forgejo/workflows/ci.yml` as the manual-only stub: without it, a Forgejo mirror with
  Actions on would run the GitHub workflows.
