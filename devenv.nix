{ pkgs, lib, config, inputs, ... }:

let
  state = config.devenv.state;
  # The Android app (ADR 053, apps/android): one SDK with the NDK and an arm64 emulator,
  # read-only in the Nix store. apps/android/app/build.gradle.kts names exactly these
  # versions (compileSdk, buildToolsVersion, ndkVersion): Gradle cannot download anything
  # into the store. The Rust library is built with the NDK's clang by
  # scripts/android/build-rust.sh.
  androidSdk = inputs.android-nixpkgs.sdk.${pkgs.stdenv.hostPlatform.system} (sdk: with sdk; [
    cmdline-tools-latest
    platform-tools
    build-tools-37-0-0
    # Compiling against 37: current AndroidX libraries require it. The app targets 36.
    platforms-android-37-2
    ndk-29-0-14206865
    emulator
    system-images-android-36-google-apis-arm64-v8a
  ]);
  androidHome = "${androidSdk}/share/android-sdk";
  # cc-rs (and the cmake crate through it) and cargo read these per target, so nothing
  # else in the shell changes: CC_<target>, CXX_<target>, AR_<target>, and the linker.
  appleToolchain = targets: lib.foldl' (env: target:
    let
      under = builtins.replaceStrings [ "-" ] [ "_" ] target;
    in
    env // {
      "CC_${under}" = "/usr/bin/clang";
      "CXX_${under}" = "/usr/bin/clang++";
      "AR_${under}" = "/usr/bin/ar";
      "CARGO_TARGET_${lib.toUpper under}_LINKER" = "/usr/bin/clang";
    }) { } targets;
in
{
  # Caches and downloads stay in this checkout (.devenv/ is git-ignored), not in $HOME.
  # Except cargo: CARGO_HOME stays the default ~/.cargo, shared by every checkout and
  # worktree, so the crate registry is downloaded once and a compiler cache such as
  # sccache (RUSTC_WRAPPER) gets hits across them: it hashes CARGO_HOME and the
  # registry source paths, which differ when each checkout has its own.
  env = {
    COREPACK_HOME = "${state}/corepack";
    npm_config_cache = "${state}/npm-cache";
    # pnpm: content store, metadata cache and state (its defaults are under ~/Library).
    pnpm_config_store_dir = "${state}/pnpm/store";
    pnpm_config_cache_dir = "${state}/pnpm/cache";
    pnpm_config_state_dir = "${state}/pnpm/state";
    PNPM_HOME = "${state}/pnpm/home";
    XDG_CACHE_HOME = "${state}/cache";
    GRADLE_USER_HOME = "${state}/gradle";
    ANDROID_HOME = androidHome;
    ANDROID_NDK_ROOT = "${androidHome}/ndk/29.0.14206865";
    # aapt2 from the SDK, not the one Gradle downloads from Maven (which NixOS cannot run).
    GRADLE_OPTS = "-Dorg.gradle.project.android.aapt2FromMavenOverride=${androidHome}/build-tools/37.0.0/aapt2";
  } // lib.optionalAttrs pkgs.stdenv.isDarwin (appleToolchain [
    # Every Apple target builds its C and C++ (SQLite, ring, whisper.cpp) and links with
    # Xcode's toolchain (the /usr/bin shims follow xcode-select), the same one as CI's
    # macOS runners. The Nix clang wrapper keeps its own macOS 14.4 SDK: next to Xcode's
    # headers (which whisper.cpp's CMake picks) clang 21 rejects them, linking misses
    # macOS 15 Metal symbols, and for iOS it adds a macOS minimum version clang refuses.
    "aarch64-apple-darwin"
    "aarch64-apple-ios"
    "aarch64-apple-ios-sim"
  ]) // lib.optionalAttrs pkgs.stdenv.isLinux {
    # whisper-rs-sys: use its shipped bindings (laid out for Linux x86-64) instead of
    # generating them with bindgen, which panics where libclang is missing (WSL, a bare
    # Linux box) before its own fallback to those bindings can run. macOS and Windows
    # generate theirs (.cargo/config.toml).
    WHISPER_DONT_GENERATE_BINDINGS = "1";
  };

  # Same toolchain as CI: version and components from rust-toolchain.toml.
  languages.rust = {
    enable = true;
    channel = "stable";
    version = "1.99.1";
    components = [ "rustc" "cargo" "clippy" "rustfmt" "rust-analyzer" "rust-src" ];
    # macOS: Apple silicon (no Intel build after 0.39.1, ADR 051), plus iPhone and the iOS
    # simulator for crates/mobile. Everywhere: 64-bit ARM Android, phones and the emulator
    # on an Apple silicon Mac alike (ADR 053).
    targets = [ "aarch64-linux-android" ] ++ lib.optionals pkgs.stdenv.isDarwin [
      "aarch64-apple-darwin"
      "aarch64-apple-ios"
      "aarch64-apple-ios-sim"
    ];
  };

  # macOS: build against the installed Xcode (xcode-select), not a Nix copy of the macOS
  # SDK. The Nix SDK has no iOS platform, and it set DEVELOPER_DIR and SDKROOT and put
  # xcbuild's stand-in xcrun first on PATH, which hid Xcode from xcodebuild and xcrun.
  apple.sdk = null;

  # macOS: no Nix C compiler in the shell. Its clang wrapper and `ld` came first on PATH
  # (languages.c, which languages.rust turns on, and the rust-overlay toolchain, which
  # propagates the wrapper), and xcodebuild then linked with them (`-objc_abi_version
  # '-Xlinker' not supported`), so every Xcode build needed a scrubbed environment.
  # enterShell drops the wrapper from PATH: `cc`, `clang` and `ld` are Xcode's /usr/bin
  # shims, the same ones the per-target variables above name.
  stdenv = if pkgs.stdenv.isDarwin then pkgs.stdenvNoCC else pkgs.stdenv;
  languages.c.enable = lib.mkIf pkgs.stdenv.isDarwin (lib.mkForce false);

  # Node 24 (package.json `engines`); corepack provides the pnpm pinned in `packageManager`.
  languages.javascript = {
    enable = true;
    package = pkgs.nodejs_24;
    corepack.enable = true;
  };

  # JDK 21 for Gradle 9 and the Android Gradle plugin 9; Gradle from nixpkgs (no wrapper
  # jar in the repo), the same major version CI sets up.
  languages.java = {
    enable = true;
    jdk.package = pkgs.jdk21;
    gradle.enable = true;
    gradle.package = pkgs.gradle_9.override { java = pkgs.jdk21; };
    lsp.enable = false;
  };

  # whisper-rs-sys builds whisper.cpp with CMake on every platform. Tauri on Linux needs
  # WebKitGTK and friends; macOS uses the system frameworks.
  packages = [ pkgs.cmake androidSdk ] ++ lib.optionals pkgs.stdenv.isLinux (with pkgs; [
    pkg-config
    openssl
    webkitgtk_4_1
    libsoup_3
    librsvg
    libayatana-appindicator
    xdotool
  ]);

  enterShell = ''
    # adb, the emulator and avdmanager; the emulator's virtual devices live in .android/
    # in this checkout, not in ~/.android.
    export PATH="$PATH:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin"
    export ANDROID_USER_HOME="$DEVENV_ROOT/.android" ANDROID_AVD_HOME="$DEVENV_ROOT/.android/avd"
    mkdir -p "$ANDROID_AVD_HOME"
  '' + lib.optionalString pkgs.stdenv.isDarwin ''
    PATH=$(printf '%s' "$PATH" | tr ':' '\n' \
      | grep -v -E '/nix/store/[^/]*-(clang-wrapper|clang|cctools-binutils-darwin|cctools-binutils-darwin-wrapper)-[0-9]' \
      | paste -s -d: -)
    export PATH CC=/usr/bin/clang CXX=/usr/bin/clang++
    unset NIX_CC NIX_CC_FOR_BUILD NIX_CFLAGS_COMPILE NIX_CFLAGS_COMPILE_FOR_BUILD \
      NIX_LDFLAGS NIX_LDFLAGS_FOR_BUILD CC_FOR_BUILD CXX_FOR_BUILD LD
  '' + ''
    rustc --version
    node --version
  '';
}
