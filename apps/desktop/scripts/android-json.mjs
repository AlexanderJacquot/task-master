// Writes android.json, which the Android app reads to update itself (ADR 053, release.yml).
//
//   node apps/desktop/scripts/android-json.mjs <tag> <apk> <output file> [release body file]
//
// The shape is what `Updater.parse` reads in apps/android. The hash is of the very file
// the release serves: the app refuses a download that does not match it. `notes` is the
// release body's first paragraph, so the text is written once, in release.yml.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The APK's name in the release. */
export const apkName = (version) => `task-master-${version}.apk`;

/**
 * As apps/android/app/build.gradle.kts counts it: `major * 10000 + minor * 100 + patch`.
 * A pre-release has none: it would share its number with the final version, and Android
 * would then not update to that.
 */
export function versionCode(version) {
  const match = /^(\d+)\.(\d{1,2})\.(\d{1,2})$/.exec(version);
  if (!match) throw new Error(`no Android version code for ${version}`);
  const [major, minor, patch] = match.slice(1).map(Number);
  return major * 10_000 + minor * 100 + patch;
}

export function androidJson(tag, apk, body, repo) {
  const version = tag.replace(/^v/, "");
  return {
    version,
    versionCode: versionCode(version),
    url: `https://github.com/${repo}/releases/download/${tag}/${apkName(version)}`,
    sha256: createHash("sha256").update(apk).digest("hex"),
    notes: body.trim().split(/\r?\n/)[0],
  };
}

function main([tag, apk, output, body]) {
  if (!tag || !apk || !output) {
    console.error("usage: android-json.mjs <tag> <apk> <output file> [release body file]");
    process.exit(2);
  }
  const repo = process.env.GITHUB_REPOSITORY ?? "AlexanderJacquot/task-master";
  const json = androidJson(tag, readFileSync(apk), body ? readFileSync(body, "utf8") : "", repo);
  writeFileSync(output, `${JSON.stringify(json, null, 2)}\n`);
  console.log(`android-json: ${json.version} (${json.versionCode}) ${json.sha256}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
