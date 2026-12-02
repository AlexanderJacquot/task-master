import { describe, expect, it } from "vitest";
import { checkReleaseVersion } from "./release-version.mjs";

const files = {
  "apps/desktop/package.json": '{"version":"0.36.1"}',
  "apps/desktop/src-tauri/tauri.conf.json": '{"version":"0.36.1"}',
  "Cargo.toml": '[workspace.package]\nversion = "0.36.1"\n',
  "Cargo.lock": 'name = "taskmaster-core"\nversion = "0.36.1"\n',
};

describe("checkReleaseVersion", () => {
  it("accepts a tag matching every source and lockfile version", () => {
    expect(checkReleaseVersion("v0.36.1", (path) => files[path])).toBe("0.36.1");
  });

  it.each(Object.keys(files))("rejects a stale version in %s", (stale) => {
    expect(() =>
      checkReleaseVersion("v0.36.1", (path) =>
        path === stale ? files[path].replaceAll("0.36.1", "0.35.0") : files[path],
      ),
    ).toThrow(/must match v0.36.1/);
  });

  it("rejects dispatching a release from a branch", () => {
    expect(() => checkReleaseVersion("main", (path) => files[path])).toThrow(/version tag/);
  });
});
