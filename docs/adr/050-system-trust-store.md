# ADR 050: The system trust store for HTTPS

Status: accepted (2026-12-10). Built on `feat/jira-sync`. Follows ADR 049 (Jira sync).

## Context

On a company Windows machine, connecting Settings → Jira failed with
`io: invalid peer certificate: UnknownIssuer`. The same site worked from a Mac outside that
network. Every HTTP client in the app is a `ureq` 3 agent with its default TLS: rustls,
checking certificates against `webpki-roots`, Mozilla's list of public roots compiled into
the binary. Company networks often decrypt TLS at a proxy (Zscaler, Netskope and the like)
and re-sign it with a company root that IT installs in the operating system's store.
Browsers trust that root; the app never looks at it, so it rejects every site on that
network. Jira is where it showed first. The sync server, CalDAV, Google Calendar,
backups, Claude plan usage and model downloads would fail the same way there.

## Options

1. **Keep the built-in list and let the user add a certificate** in Settings. This needs a
   new setting and a file picker, and the user has to find and export the company root
   themself.
2. **`native-tls`**, the OS TLS stack (SChannel, Secure Transport, OpenSSL on Linux).
   This replaces rustls and brings OpenSSL to the Linux builds.
3. **rustls with `rustls-platform-verifier`** (ureq's `platform-verifier` feature): rustls
   still does TLS, and the operating system checks the certificate chain (the Windows
   certificate store, the macOS Keychain, the system certificates on Linux). The crate is
   already in `Cargo.lock` through another dependency.

## Decision

Option 3. `taskmaster_client::http_config()` is an agent `ConfigBuilder` with
`RootCerts::PlatformVerifier`. Every agent on the device starts from it: the sync client
(including the stream and live agents), Jira, CalDAV and Google in `crates/client`, and
in the desktop app, backups, server sign-in discovery, plan usage and Scribe model
downloads. A new agent on the device should start from it too.

The sync server (`crates/server`) keeps the built-in list: it runs in a container whose
system store may be empty, and it does not sit behind anyone's proxy.

## Consequences

- The app trusts what the machine trusts, as the browser does: company roots work, and so
  do revocations and distrust that the OS applies. A root the user or IT added is trusted
  too, which is what they intend.
- A Linux machine with no CA certificates installed can no longer connect over HTTPS. Every
  desktop distribution ships them.
- Checked on macOS: a public site connects, and self-signed and untrusted-root certificates
  are still refused. Not tried on Windows behind a TLS-inspecting proxy.
