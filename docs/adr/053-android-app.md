# ADR 053: Android app

Date: 2026-12-21 · Status: accepted. Follows ADR 040 (iPhone app). Distribution plan: the
task-master note "Android publishing plan: sideload first, then Google Play Store" (task
"Make android application").

## Context

The user wants task-master on Android as well as on the iPhone. ADR 040 already built
everything a phone needs below its views: `crates/mobile` exports one `Core` object
(screen queries, commands, undo, capture parsing, sync engine, OpenID sign-in,
attachments, time blocks, reminders, notes) with UniFFI, and the core, view evaluation
and sync engine are shared with the desktop. Android is distributed by sideloading an APK
first, then on Google Play.

## Decisions

**A Kotlin and Jetpack Compose app over `crates/mobile`, as the iPhone app is SwiftUI over
it.** The phone is one more replica (ADR 015), offline first, with its own SQLite file in
the app's files folder. UniFFI generates Kotlin bindings from the same library that
generates the Swift ones; they call it through JNA (new dependency, `net.java.dev.jna`,
the runtime UniFFI's Kotlin bindings need). No Rust changed for the app except the TLS
roots below. Rejected again: Tauri 2 mobile with the React UI (ADR 040's reasons hold, and
every desktop-only IPC command would need gating).

**`apps/android` holds a Gradle project with no wrapper jar.** Gradle 9 and JDK 21 come
from devenv (CI sets up the same major versions). Versions of the Android Gradle plugin,
Kotlin, Compose and libraries are in `gradle/libs.versions.toml`.

**The Rust library is built by `scripts/android/build-rust.sh`**, which Gradle runs before
every build (`-PskipRust` skips it): `aarch64-linux-android` with the NDK's clang (set per
target, so the host's `CC` stays), 16 KB page alignment, copied to `jniLibs/arm64-v8a`,
then the Kotlin bindings are generated from that library. Neither is checked in.

**64-bit ARM only** (`arm64-v8a`): every current phone, and the emulator on an Apple
silicon Mac. x86-64 emulators (on Intel or Linux CI machines) are not supported for now.

**Android 10 (API 29) and later.**

**The SDK comes from devenv**, composed from `android-nixpkgs` (a new devenv input,
regenerated daily from Google's repository): command-line tools, platform-tools,
build-tools 37.0.0, platform 37.2 (current AndroidX libraries compile only against 37.1 or later; the app targets 36), NDK 29.0.14206865, the emulator and an API 36
`google_apis` arm64 image. nixpkgs' own `androidenv` was tried first and does not build:
Google keeps only the newest platform-tools archive and replaced it under the same name,
so its recorded hash no longer matches. The SDK is under Google's Android SDK License
Agreement; the user accepted it for this repository's shell (`allowUnfree` in
`devenv.yaml`). Gradle cannot install anything into the read-only store, so
`app/build.gradle.kts` names exactly these versions.

**TLS on Android checks against the built-in root list.** ADR 050 made every HTTP agent
use the platform verifier (the OS trust store). On Android that verifier needs the app's
JVM context passed to it over JNI before the first connection, which means hand-written
`unsafe` code that `crates/mobile` does not allow. `taskmaster_client::http_config()`
therefore uses `RootCerts::WebPki` when built for Android. Public certificates (Let's
Encrypt and the like) work; a private root installed on the phone (a company proxy, a
self-signed server) is not trusted. Revisit if that is needed.

**Application id `space.solarnexus.taskmaster`**, as the iPhone's bundle id. It is
permanent once installed anywhere. Debug builds add `.debug`, so a development build
installs beside the real one and keeps its own data.

**`versionName` is the workspace version and `versionCode` is derived from it**
(`major * 10000 + minor * 100 + patch`: 0.41.0 is 4100), so every release grows it and
Android updates in place. Minor and patch stay below 100.

**One release key for the app's whole life.** Android refuses an update signed with
another key, and a reinstall loses the data. The key lives outside the repository
(`~/.config/task-master/android-release.jks`) with its properties file
(`android-signing.properties`, or the path in `TM_ANDROID_SIGNING`) and must be backed
up. Without it a release build is left unsigned. Google's developer verification
(from 2027) registers the same key.

**The sideloaded app updates itself.** Every release publishes `android.json` (version,
`versionCode`, APK URL, SHA-256, notes) beside the signed APK. A release build reads it
at launch and from Settings, downloads a newer APK, checks the hash and commits it to
Android's `PackageInstaller`. Android asks the user once to allow installs from the app
(`REQUEST_INSTALL_PACKAGES`), then confirms each update. Debug builds never check.

**What the app has (iPhone parity, P2 to P6):** Today (with the current or next block),
Inbox, Plan (time blocks and the server's calendar events, outcomes), Browse (projects,
epics, tags, saved views), lists grouped by status or a board one status per page, task
detail (every field, markdown description, subtasks, waiting-on, files, planning,
history, delete), quick capture with the desktop's parser previewed as it is typed,
search, notes (read, edit, create, delete), undo, sync setup (token or OpenID sign-in in
a Custom Tab back to `taskmaster://oidc/callback`, merge or replace), reminders for due
dates and planned blocks (exact alarms, rescheduled after a reboot or an update).

**Parity with the iPhone (2026-12-21):** the two phones do the same things, tracked row
by row in docs/phone-features.md (the ledger CLAUDE.md asks every phone change to update).
The system features use Android's own APIs, so they add no dependency:
- Background sync is a periodic `JobScheduler` job (about 15 minutes, network required,
  persisted) rather than WorkManager. It syncs, then reschedules the reminders and redraws
  the widgets. Work with no screen open resumes nothing: it runs on the process's one core
  and leaves it suspended (checkpointed) again unless the app came to the front.
- The widgets (Today, Tasks of a picked list, Calendar) are `AppWidgetProvider`s drawing
  `RemoteViews` with a fixed set of rows, rather than Glance or a collection view: each
  row then carries its own two intents, a broadcast that completes the task without
  opening the app and an activity link that opens it. They redraw after every change,
  after background sync, at each block or event start and end (an alarm), and after
  midnight. The Tasks widget's list is picked in `ListWidgetSetup`; list keys
  (`inbox`, `project:<id>`, …) are the same as the iPhone widget's. Since 2026-12-23 the
  Calendar widget shows a day, three days or the month (`CalendarWidgetSetup`), so its rows
  are not fixed: `CalendarWidgets` nests small `RemoteViews`, as many as its size holds.
- Launcher shortcuts (New task, Today) are set from code with `ShortcutManagerCompat`, so
  the debug build (another package id) has them too. A launcher shortcut cannot take a
  task, so completing one from outside the app is the widgets' check.
- Text, a link or up to 5 images shared from other apps open a share sheet like the
  iPhone's share extension (title, link and text, images attached).

**Not on Android yet:** a quick settings tile, a theming pass on the textured themes, and
the system trust store. As on the iPhone, never: agent sessions, the Lineage canvas,
Metrics, backups and the calendar sync runner.

**CI:** `.github/workflows/android.yml` builds the APK on Linux for pull requests and
pushes to `main` that touch the app or the Rust under it (and on demand), keeps the APKs
as artifacts, and is run by `release.yml` for each tag.

**Size:** the release build runs R8 (code and resource shrinking). JNA binds the UniFFI
bindings by reflection, so `app/proguard-rules.pro` keeps `com.sun.jna.**` and
`uniffi.**` whole. That took the APK from 58 MB to 11.5 MB (the Material icon set was most
of it); the Rust library is 7.5 MB of what is left. Since 2026-12-22 `release.yml`
publishes the signed APK and `android.json` with each `v*` release (docs/android.md).

## Consequences

- Two phone UIs over one Rust layer: a phone feature is written in Rust first, then drawn
  twice (SwiftUI and Compose).
- The schema lockstep of ADR 015 now includes the Android app: a release with a
  migration needs the APK updated with the desktops and the server.
- The emulator image and NDK make the devenv shell several gigabytes larger.
- Google Play (the note's phase 2) needs an AAB, the developer account, identity
  verification and a 14-day closed test; the package id and key decided here carry over.
