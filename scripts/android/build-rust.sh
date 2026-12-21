#!/usr/bin/env bash
# Builds crates/mobile for 64-bit ARM Android with the NDK's clang, puts the library where
# Gradle packages it, and generates its Kotlin bindings (ADR 053). The app's Gradle build
# runs this before every build; run it alone to check the Rust side.
#
# Needs ANDROID_NDK_ROOT (devenv sets it; Gradle passes its own NDK). The generated
# bindings and the library are not checked in: they must match each other.
set -euo pipefail
cd "$(dirname "$0")/../.."

target=aarch64-linux-android
abi=arm64-v8a
# The app's minSdk (apps/android/app/build.gradle.kts): clang links against that API level.
api=29
app=apps/android/app

ndk="${ANDROID_NDK_ROOT:-${ANDROID_NDK_HOME:-}}"
if [ -z "$ndk" ] || [ ! -d "$ndk" ]; then
  echo "ANDROID_NDK_ROOT is not set: enter the devenv shell, or install the NDK" >&2
  exit 1
fi
case "$(uname -s)" in
  # The NDK's macOS toolchain is universal, under this name on Apple silicon too.
  Darwin) host=darwin-x86_64 ;;
  Linux) host=linux-x86_64 ;;
  *) echo "Unsupported build host $(uname -s)" >&2; exit 1 ;;
esac
bin="$ndk/toolchains/llvm/prebuilt/$host/bin"

# rustup on CI; in devenv (no rustup) devenv.nix provides the Android target.
if command -v rustup > /dev/null; then
  rustup target add "$target" > /dev/null
elif [ ! -d "$(rustc --print sysroot)/lib/rustlib/$target" ]; then
  echo "The Rust standard library for $target is missing: add it to devenv.nix" >&2
  exit 1
fi

# cc-rs (SQLite, ring) and cargo read these for this target only, so the host's CC stays.
export "CC_aarch64_linux_android=$bin/$target$api-clang"
export "CXX_aarch64_linux_android=$bin/$target$api-clang++"
export "AR_aarch64_linux_android=$bin/llvm-ar"
export "RANLIB_aarch64_linux_android=$bin/llvm-ranlib"
export "CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=$bin/$target$api-clang"
# 16 KB pages (required on Android 15 devices that use them, and by Google Play).
export CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS="-C link-arg=-Wl,-z,max-page-size=16384"

cargo build --release -p taskmaster-mobile --target "$target"
lib="target/$target/release/libtaskmaster_mobile.so"

mkdir -p "$app/src/main/jniLibs/$abi"
cp "$lib" "$app/src/main/jniLibs/$abi/"

# The bindings come from the Android library itself (UniFFI's library mode reads the
# metadata it carries), with the generator built for this machine.
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
cargo run -q -p taskmaster-mobile --features cli --bin uniffi-bindgen -- \
  generate --library "$lib" --language kotlin --no-format --out-dir "$out"
rm -rf "$app/src/main/java/uniffi"
mkdir -p "$app/src/main/java"
cp -R "$out/uniffi" "$app/src/main/java/"
echo "Built $lib and its Kotlin bindings into $app"
