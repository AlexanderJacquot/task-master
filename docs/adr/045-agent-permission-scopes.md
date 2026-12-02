# ADR 045: What each agent permission mode allows

Status: proposed (2026-12-01). Amends ADR 017.

## Context

A background session has nobody to approve a tool, so a tool that would ask is refused. The
mode alone (`--permission-mode`, plus our own MCP tools) left most runs short: of 96
finished headless "Edit files" sessions, 81 had tools refused, nearly all Bash. The transcripts on
one machine show what: `git fetch`, `add`, `commit`, `switch`, `worktree`, `ls-tree`;
`pnpm`, `cargo`, vitest and biome; a `python3` heredoc; and reads of the main checkout by a
session that had moved into a worktree. Sessions then ended with "not run (no permission)".

"Plan only" had the opposite problem: where Claude Code's auto mode is available, its
classifier also approves commands during planning. With Claude Code 2.1.329, a plan-only run
asked to do so ran `touch` and `git commit`, with no refusal.

## Decision

Each mode comes with permission rules (`agents/scope.rs`), written to
`agents/<session id>/settings.json` and passed with `--settings` on every run, follow-up and
terminal. A file, so no rule is quoted through `wsl.exe`, `cmd` or `osascript`. The scope is
derived from the mode at launch: no schema change, and existing sessions get it on their
next follow-up.

- `acceptEdits` ("Edit and run commands"): allows `Bash`, `Read`, `WebFetch`, `WebSearch`.
  `Edit` and `Write` stay limited to the folder. Denies `sudo`, `gh repo delete` and forced
  pushes (`--force-with-lease` passes).
- `plan`: `useAutoModeDuringPlan: false`, and read-only rules (`WebSearch`,
  `git ls-tree`, `git worktree list`, `gh` views and lists) besides what Claude Code allows
  by itself. No `WebFetch`: an untrusted folder could have what was read sent out with it.
- `default` ("Ask first"): the same read-only rules.
- `bypassPermissions` ("Everything"): no rules.
- Every mode: `advisorModel: ""`, so no advisor. A user who set one (`advisorModel` in
  `~/.claude/settings.json`) had it in every background run: each call resends the whole
  conversation to that model, uncached (55k to 125k input tokens), and a short run calls it
  about once. In 8 runs started together on 2026-12-01 it was 27% of what they used,
  against 3% in the user's desktop sessions.

The session's system prompt says what its mode allows and to report a refusal rather than
work around it. The session's error names what was refused, cut to a few words without
assignments, because it syncs.

## Consequences

- "Edit" now runs any command, as the user, and is the default mode: sessions started with
  the default after updating can run commands they could not before. The label and hint say
  so; release notes must too.
- The deny rules match how a command is written. They guard against a slip and are not a
  boundary (`git -C x push --force` passes).
- Edits of files Claude Code protects (`.cargo/config.toml`, `.claude/settings.json`) and of
  files outside the folder are still refused in edit mode.
- The user's and the project's Claude Code settings still apply, deny rules first.

- A terminal opened on a session runs without the advisor too (same settings file).
- Not addressed: sessions started together all run at once, so a handful sent in a few
  minutes uses a plan's 5-hour window much faster than one desktop session.

## Rejected

- **A list of commands** (`Bash(git *)`, `Bash(pnpm *)`, …): real commands are pipelines,
  loops and heredocs, and each project has its own tools, so runs would still be blocked.
- **Claude Code's sandbox** (commands limited to the folder, allowed without asking): it
  limits the network, which git, gh and package managers need.
- **Auto mode** as the default: it is not available on every account.
