import { describe, expect, it } from "vitest";
import { findRelease, missingPlatforms, updaterJson } from "./updater-json.mjs";

const NAMES = [
  "latest.json",
  "task-master-0.31.0-1.x86_64.rpm",
  "task-master_0.31.0_amd64.AppImage",
  "task-master_0.31.0_amd64.deb",
  "task-master_0.31.0_x64-setup.exe",
  "task-master_0.31.0_x64_en-US.msi",
  "Task.Master_0.31.0_aarch64.app.tar.gz",
  "Task.Master_0.31.0_aarch64.dmg",
  "Task.Master_0.31.0_x64.app.tar.gz",
  "Task.Master_0.31.0_x64.dmg",
];

const release = {
  tag_name: "v0.31.0",
  body: "Notes",
  assets: NAMES.map((name, i) => ({ name, url: `https://api.github.com/assets/${i}` })),
};

const signature = (name, version = "0.31.0") =>
  Buffer.from(
    `untrusted comment: test\nsignature\ntrusted comment: timestamp:1\tfile:${name}\tversion:${version}\nglobal-signature`,
  ).toString("base64");
const signed = (names) => new Map(names.map((name) => [name, `${signature(name)}\n`]));
const UPDATE_FILES = NAMES.filter((n) => !n.endsWith(".dmg") && n !== "latest.json");

describe("findRelease", () => {
  it("finds draft releases through the list endpoint", async () => {
    const draft = { ...release, draft: true };
    const found = await findRelease("owner/repo", release.tag_name, async (url) => {
      expect(url).toBe("https://api.github.com/repos/owner/repo/releases?per_page=100&page=1");
      return { json: async () => [draft] };
    });
    expect(found).toEqual(draft);
  });

  it("looks beyond the first page", async () => {
    const found = await findRelease("owner/repo", release.tag_name, async (url) => ({
      json: async () =>
        url.endsWith("page=1")
          ? Array.from({ length: 100 }, () => ({ tag_name: "other" }))
          : [release],
    }));
    expect(found).toEqual(release);
  });

  it("reports a release that does not exist", async () => {
    await expect(
      findRelease("owner/repo", "v9.9.9", async () => ({ json: async () => [] })),
    ).rejects.toThrow("release v9.9.9 not found (including drafts)");
  });
});

describe("updaterJson", () => {
  it("lists every platform from the release's signed update files", () => {
    const json = updaterJson(release, signed(UPDATE_FILES), "2026-11-25T14:00:00.000Z");
    expect(json.version).toBe("0.31.0");
    expect(json.notes).toBe("Notes");
    expect(json.pub_date).toBe("2026-11-25T14:00:00.000Z");
    expect(Object.keys(json.platforms).sort()).toEqual([
      "darwin-aarch64",
      "darwin-aarch64-app",
      "linux-x86_64",
      "linux-x86_64-appimage",
      "linux-x86_64-deb",
      "linux-x86_64-rpm",
      "windows-x86_64",
      "windows-x86_64-msi",
      "windows-x86_64-nsis",
    ]);
    expect(json.platforms["darwin-aarch64"]).toEqual({
      signature: signature("Task.Master_0.31.0_aarch64.app.tar.gz"),
      url: "https://api.github.com/assets/6",
    });
    expect(json.platforms["windows-x86_64"].url).toBe("https://api.github.com/assets/4");
    expect(json.platforms["linux-x86_64"].url).toBe("https://api.github.com/assets/2");
    expect(missingPlatforms(json)).toEqual([]);
  });

  it("serves no Intel Mac entry, even when an x64 bundle is in the release", () => {
    const json = updaterJson(release, signed(UPDATE_FILES), "now");
    expect(json.platforms["darwin-x86_64"]).toBeUndefined();
    expect(json.platforms["darwin-x86_64-app"]).toBeUndefined();
  });

  it("leaves out update files without a signature and reports the OS as missing", () => {
    const files = UPDATE_FILES.filter((n) => !n.includes("aarch64"));
    const json = updaterJson(release, signed(files), "2026-11-25T14:00:00.000Z");
    expect(json.platforms["darwin-aarch64"]).toBeUndefined();
    expect(missingPlatforms(json)).toEqual(["darwin-aarch64"]);
  });

  it("refuses to announce a tag newer than the signed builds", () => {
    expect(() =>
      updaterJson({ ...release, tag_name: "v0.32.0" }, signed(UPDATE_FILES), "now"),
    ).toThrow(/signed version 0.31.0 does not match 0.32.0/);
  });

  it("refuses a signature without a version", () => {
    const signatures = signed(UPDATE_FILES);
    signatures.set(
      UPDATE_FILES[0],
      Buffer.from(
        "untrusted comment: test\nsignature\ntrusted comment: timestamp:1\nglobal",
      ).toString("base64"),
    );
    expect(() => updaterJson(release, signatures, "now")).toThrow(/signed version missing/);
  });
});
