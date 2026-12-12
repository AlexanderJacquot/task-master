# ADR 051: No Intel Mac build

Status: accepted (2026-12-11). Asked for by the user (task "Remove intel mac builds from
task master"). Changes ADR 009 (in-app updates): `latest.json` no longer serves
`darwin-x86_64`.

## Context

Every release built macOS twice on the Apple silicon runner: `aarch64-apple-darwin`
natively and `x86_64-apple-darwin` cross-compiled, with a matching `cargo check` for the
Intel target in CI. The Intel job is a second macOS build in every release, and every
native dependency (whisper.cpp, sherpa-onnx, SQLite, ring) has to keep building for it.
The user decided to stop shipping it.

## Decision

Build macOS for Apple silicon only, for every release after 0.39.1:

- `release.yml`: the `x86_64-apple-darwin` matrix entry is gone.
- `ci.yml`: no `x86_64-apple-darwin` target and no Intel `cargo check`.
- `updater-json.mjs`: no `darwin-x86_64` / `darwin-x86_64-app` entries, and
  `darwin-x86_64` is no longer a required platform. Those keys are left out rather than
  pointed at the Apple silicon bundle: an Intel Mac cannot run it.
- `devenv.nix`: the Intel target is no longer installed.

## Consequences

- 0.39.1 is the last version for Intel Macs. Installs there keep working, but their update
  check finds no `darwin-x86_64` entry in `latest.json` and reports an error instead of
  "up to date". Nothing can change that without an Intel build. The first release without
  it must say so in its notes.
- The README lists only the Apple silicon `.dmg`.
- Bringing Intel back means restoring the matrix entry, the CI check and the two updater
  keys; a universal binary would be the other way.
