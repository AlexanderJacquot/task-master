# The Android app

Kotlin and Jetpack Compose over `crates/mobile` (ADR 053, after ADR 040's iPhone app).
The code is in `apps/android`. Logic goes in Rust first; the app only draws and calls `Core`.

## Build and run

Everything comes from the devenv shell: the SDK, NDK, emulator, JDK 21 and Gradle 9.

```bash
devenv shell
cd apps/android
gradle assembleDebug          # runs scripts/android/build-rust.sh first
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n space.solarnexus.taskmaster.debug/space.solarnexus.taskmaster.MainActivity
```

`gradle assembleDebug -PskipRust` reuses the last Rust build. The Kotlin bindings
(`app/src/main/java/uniffi/`) and the library (`app/src/main/jniLibs/`) are generated, so
they are not checked in.

The emulator: `avdmanager create avd -n tm-api36 -k "system-images;android-36;google_apis;arm64-v8a" -d pixel_8`
once, then `emulator -avd tm-api36`. Its devices are kept in `.android/` in the checkout.
From the emulator, the Mac is `10.0.2.2`; a local sync server is also reachable after
`adb reverse tcp:8787 tcp:8787` as `http://127.0.0.1:8787`.

The debug build is `space.solarnexus.taskmaster.debug`, installed beside the release
build with its own data, and it never checks for updates.

The release build is shrunk by R8 (`app/proguard-rules.pro` keeps JNA and the UniFFI
bindings, which are reached by reflection): about 11.5 MB. Anything new that JNA or the
bindings reach by name needs a keep rule; try `assembleRelease` on a device after such a
change.

## Installing a release

Download `task-master-<version>.apk` from the
[latest release](https://github.com/AlexanderJacquot/task-master/releases/latest) on the
phone, allow installing from the browser, and open it. Later versions come through the
app's own updater. Update the phone with the desktops and the sync server when a release
changes the database schema: they sync only at the same one.

## Testing on a phone

The pull request's `android` workflow keeps the APKs as the `task-master-android`
artifact. On the phone: allow installing from the browser or file manager, open the APK
and install. Without the release key's secrets, CI builds only the debug APK, signed with
a throwaway key that changes every run, so uninstall the previous one first. With the
secrets set, the signed release APK installs over itself and keeps its data.

## The release key

One key signs every release, for the app's whole life: Android refuses an update signed
with another key, and reinstalling loses the phone's data. **Back up both files below**
(password manager).

- `~/.config/task-master/android-release.jks`: the keystore.
- `~/.config/task-master/android-signing.properties`: `storeFile`, `storePassword`,
  `keyAlias`, `keyPassword`. Gradle reads it (or the file named by `TM_ANDROID_SIGNING`);
  without it, `gradle assembleRelease` leaves the APK unsigned.

The key was made on 2026-12-21 with `keytool -genkeypair -storetype PKCS12 -alias
task-master -keyalg RSA -keysize 4096 -validity 10950` (valid until 2056). Its certificate
SHA-256, which Google's verification asks for:
`68:03:06:30:34:D5:23:AB:20:00:8E:AE:19:95:62:FE:49:CC:8D:E8:4F:9C:3D:31:14:F6:F4:88:45:61:86:31`.
`apksigner verify --print-certs <apk>` shows the same digest for a release APK.

For CI (`.github/workflows/android.yml`), the same values as secrets:
`ANDROID_KEYSTORE_BASE64` (`base64 < android-release.jks`), `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.

Google's developer verification (from 2027): register the free limited distribution
account and this key's certificate, so installs and updates go through without warnings.

## Updates

A release build reads
`https://github.com/AlexanderJacquot/task-master/releases/latest/download/android.json`:

```json
{
  "version": "0.42.0",
  "versionCode": 4200,
  "url": "https://github.com/AlexanderJacquot/task-master/releases/download/v0.42.0/task-master-0.42.0.apk",
  "sha256": "…",
  "notes": "One line for the update card."
}
```

When `versionCode` is above its own it offers the update, downloads the APK, checks the
hash and hands it to Android's installer. `versionCode` is `major * 10000 + minor * 100 +
patch` of the workspace version. A `v*` tag publishes both
files: `release.yml` runs `android.yml`, checks the APK's certificate, version and build type
(`scripts/android/check-release-apk.sh`), writes the manifest
(`apps/desktop/scripts/android-json.mjs`; `notes` is the first paragraph of the release
body) and publishes the release only once they are in it. A pre-release tag (`v1.0.0-beta`)
has no APK: Android numbers versions with digits only.

## System parts

- **Background sync:** `SyncJob` (JobScheduler), about every 15 minutes with a network.
  Run it now with `adb shell cmd jobscheduler run -f space.solarnexus.taskmaster.debug 1`.
- **Widgets:** Today and Tasks (a list picked when it is placed) in `Widgets.kt`, Calendar
  (a day, three days or the month, picked when it is placed) in `CalendarWidgets.kt`. Hold
  the home screen, Widgets, Task Master. To change what a placed one shows: hold it and tap
  the pencil (Android 12 on; before, and which icon, depends on the launcher), or the app's Settings →
  Widgets. `adb shell dumpsys appwidget` lists the placed ones.
- **Widget previews:** what the picker shows is `layout/widget_preview_*.xml` with sample
  data (`previewLayout`, Android 12 on) and a picture of it in `drawable-xxhdpi`
  (`previewImage`, Android 10 and 11). When a widget's look changes, change its preview
  layout and `values/widget_previews.xml`, then redo the picture (the layout drawn at 3x
  in the light theme, 236 x 154 dp or 300 x 150 dp).
- **Launcher shortcuts:** New task (`taskmaster://capture`) and Today; hold the app's icon.
- **Share:** text, a link or up to 5 images from another app's share sheet.

What each phone does is in docs/phone-features.md.

## Not there yet

A quick settings tile, the textured themes, x86-64 emulators, and certificates from the
phone's own trust store (ADR 053).
