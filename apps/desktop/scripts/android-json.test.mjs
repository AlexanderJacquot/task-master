import { describe, expect, it } from "vitest";
import { androidJson, versionCode } from "./android-json.mjs";

describe("versionCode", () => {
  it("counts like the Gradle build", () => {
    expect(versionCode("0.41.0")).toBe(4100);
    expect(versionCode("1.2.3")).toBe(10203);
  });

  it("refuses what Gradle cannot number", () => {
    for (const version of ["0.42.0-beta.1", "0.100.0", "0.42", "v0.42.0"]) {
      expect(() => versionCode(version)).toThrow("no Android version code");
    }
  });
});

describe("androidJson", () => {
  it("writes what the app's updater reads", () => {
    const body = "New widgets.\n\nDatabase schema 30.\n";
    expect(androidJson("v0.42.0", Buffer.from("abc"), body, "me/tasks")).toEqual({
      version: "0.42.0",
      versionCode: 4200,
      url: "https://github.com/me/tasks/releases/download/v0.42.0/task-master-0.42.0.apk",
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      notes: "New widgets.",
    });
  });
});
