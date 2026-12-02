// A Git tag does not change the version embedded in the app or its signed updates.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function checkReleaseVersion(tag, read) {
  assert.match(tag, /^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/, "release requires a version tag");
  const version = tag.slice(1);
  for (const path of ["apps/desktop/package.json", "apps/desktop/src-tauri/tauri.conf.json"]) {
    assert.equal(JSON.parse(read(path)).version, version, `${path} must match ${tag}`);
  }
  const cargo = read("Cargo.toml").match(/\[workspace\.package\][\s\S]*?version = "([^"]+)"/);
  assert.equal(cargo?.[1], version, `Cargo.toml must match ${tag}`);
  const packages = [
    ...read("Cargo.lock").matchAll(/name = "(taskmaster-[^"]+)"\nversion = "([^"]+)"/g),
  ];
  assert.ok(packages.length > 0, "Cargo.lock must contain workspace packages");
  for (const [, name, lockedVersion] of packages) {
    assert.equal(lockedVersion, version, `Cargo.lock: ${name} must match ${tag}`);
  }
  return version;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL("../../../", import.meta.url);
  const version = checkReleaseVersion(process.argv[2] ?? "", (path) =>
    readFileSync(new URL(path, root), "utf8"),
  );
  console.log(`Release versions match v${version}`);
}
