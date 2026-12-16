# ADR 052: Antigravity agent sessions

Date: 2026-12-16 · Status: accepted. Amends ADR 017 and ADR 029.

## Context

"Send to agent" (ADR 017, ADR 029) and Settings → MCP are tightly wired to Claude Code
(`claude`) and the Claude desktop app (`claude://`). Users who work in Google Antigravity
(`agy` CLI and the Antigravity desktop app) want to send tasks to Antigravity with the same
workflow: background headless runs with live activity, follow-ups, opening in a terminal,
opening in the Antigravity desktop app, quota visibility on the Agents page, and MCP setup
instructions in Settings → MCP.

## Decisions

### 1. Provider on sessions (`crates/core`, migration 0029)

- New enum `AgentProvider` (`claude` | `antigravity`, default `claude`).
- Migration `0029_agent_provider.sql` adds `provider TEXT NOT NULL DEFAULT 'claude'` to
  `agent_sessions`. Synced through `ops` like the other session columns.
- Existing sessions default to `claude`. Follow-ups, Resume, and Open in terminal read
  `session.provider` so Claude sessions always resume with `claude` and Antigravity sessions
  always resume with `agy`, regardless of which provider is currently active in Settings.
- Model names in `CreateAgentSession` allow spaces (rejecting leading `-` and control
  characters) so Antigravity model display names (e.g. `Gemini 4 Neon (High)`) work
  alongside tier aliases (`pro`, `flash`, `flash_lite`) and slugs (`gemini-4-neon`).

### 2. Global provider switch (`config.json`, Settings → Agents)

- `AgentSettings` gains `provider: AgentProvider` (default `claude`),
  `antigravity_path: String` (default `"agy"`), and `antigravity_model: Option<String>`.
- Keeping separate path and model fields for Claude and Antigravity ensures switching
  providers in Settings → Agents never breaks existing sessions or clobbers the other
  provider's configuration.

### 3. Headless runs, permissions, and terminal handoff (`agy` CLI)

- Headless runs spawn `agy -p --output-format stream-json` with the prompt on stdin
  (supporting both native and WSL runtimes, with login-shell `PATH` lookup when bare `agy`
  is not on the GUI `PATH`).
- Because `agy` creates its own conversation ID rather than accepting `--session-id`, the
  stream parser reads `conversation_id` from the `init` (or `result`) event and records it
  with `AgentSessionChange::ClaudeSessionId`. Follow-ups (`agent_send`) and Open in
  terminal (`agent_open_terminal`) resume with `agy --resume <conversation_id>`.
- When taking over a live Antigravity background run in a terminal, `-i <CONTINUE_PROMPT>`
  (`--prompt-interactive`) picks up the interrupted turn interactively.
- Permission modes map to `agy` flags plus a per-session `--settings` file
  (`agents/<session id>/settings.json`):
  - `acceptEdits`: `--mode accept-edits`, allowing `mcp(task-master/*)`, `command(*)`,
    `read_file(*)`, `read_url(*)` and denying `sudo`, `gh repo delete`, and forced git
    pushes.
  - `plan`: `--mode plan`, allowing `mcp(task-master/*)` and read-only `git`/`gh` commands.
  - `default`: default Review mode with the same read-only allow rules.
  - `bypassPermissions`: `--dangerously-skip-permissions`.
- Stream parsing (`agents/stream.rs`) supports both Claude Code's `stream-json` lines and
  Antigravity's NDJSON events (`init`, `step_update`, `result`), producing the same
  `Event` values and readable `run.log` output.
- Spawned child processes strip inherited Antigravity parent-session markers
  (`ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`,
  `ANTIGRAVITY_PROJECT_ID`) alongside Claude's markers.

### 4. MCP integration (`crates/mcp`, Settings → MCP)

- `agy` loads MCP servers from `~/.gemini/config/mcp_config.json` (or workspace
  `.agents/mcp_config.json`) rather than a per-run `--mcp-config` flag, and does not take
  `--append-system-prompt-file`.
- Antigravity sessions therefore put the task-master rules, `session_id`, and user standing
  directive at the top of the opening prompt (like ADR 029's `desktop_prompt`), instructing
  the agent to pass `session_id` to `add_note` and `complete_session`.
- `crates/mcp` accepts an explicit `session_id` on an unattached server when the session is
  `Desktop` **or** an active `Antigravity` session (`Running`, `Terminal`, `Desktop`), and
  records `ANTIGRAVITY_CONVERSATION_ID` when present on desktop sessions.
- Settings → MCP adds **Antigravity** (and **Antigravity in WSL** on Windows) with the
  `agy mcp add task-master -- <server>` command, `~/.gemini/config/mcp_config.json`
  snippet, and permission allow hint.

### 5. Antigravity desktop app (`antigravity://`)

- "Run → In the Antigravity app" opens `antigravity://open?prompt=<prompt>` (available on
  Linux, macOS, and Windows when running natively, not in WSL), including the working
  folder in the prompt text since the URI scheme does not take a `folder` parameter.
- Because `antigravity://` has no documented continue-by-session-id link, Antigravity
  desktop badges are informational until the agent calls `complete_session` or the user
  clicks **Mark done**.

### 6. Quota on the Agents page (`agy usage --json`)

- When the active provider is Antigravity, `plan::fetch` runs `agy usage --json` (native or
  WSL) and parses `command.data.groups[].buckets[]` into `PlanWindow` entries (`FIVE_HOUR`
  and `WEEKLY` windows per model group, converting `remaining_fraction` to percent used).

## Consequences

- Schema version bumps from 28 to 29 (`agent_sessions.provider`). Update syncing devices
  together, as with earlier column migrations (0012, 0013).
- No new Rust or frontend dependencies.
- Antigravity runs without per-run USD cost (quota-based); `cost_usd_micros` stays `None`
  unless reported, while `duration_ms` and `turns` are recorded.
- Antigravity transcript scanning (like Claude Code's `terminal_sessions` in ADR 028) is
  out of scope and left for a follow-up if needed.
