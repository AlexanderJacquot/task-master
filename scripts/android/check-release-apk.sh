#!/usr/bin/env bash
# Checks a release APK before it is published (release.yml, ADR 053):
#
#   scripts/android/check-release-apk.sh <apk> <version>
#
# It must carry the release key's signature (Android refuses an update signed with another
# key, and an unsigned APK does not install at all), be the release build, and have the
# version its tag names. Needs ANDROID_HOME with the build tools named below.
set -euo pipefail
apk=$1 version=$2
tools="$ANDROID_HOME/build-tools/37.0.0"

# The release key's certificate, for the app's whole life (docs/android.md). A fork that
# signs with its own key sets ANDROID_CERT_SHA256.
want=${ANDROID_CERT_SHA256:-68030630 34d523ab 20008eae 199562fe 49cc8de8 4f9c3d31 14f6f488 45618631}
want=$(tr -d ' :' <<< "$want" | tr '[:upper:]' '[:lower:]')

certs=$("$tools/apksigner" verify --print-certs "$apk")
digests=$(sed -n 's/^.*certificate SHA-256 digest: //p' <<< "$certs" | sort -u)
if [ "$digests" != "$want" ]; then
  echo "::error::$apk is signed with '$digests', not the release key" >&2
  exit 1
fi

IFS=. read -r major minor patch <<< "$version"
code=$((major * 10000 + minor * 100 + patch))
badging=$("$tools/aapt2" dump badging "$apk")
package=$(sed -n '/^package: /p' <<< "$badging")
for field in "name='space.solarnexus.taskmaster'" "versionCode='$code'" "versionName='$version'"; do
  if [[ "$package" != *" $field"* ]]; then
    echo "::error::$apk should have $field: $package" >&2
    exit 1
  fi
done
if grep -q '^application-debuggable' <<< "$badging"; then
  echo "::error::$apk is a debug build" >&2
  exit 1
fi
echo "$apk: $version ($code), signed with the release key"
