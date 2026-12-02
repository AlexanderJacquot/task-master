import { describe, expect, it } from "vitest";
import { describeLink, expired, expiresAt, type LinkFacts } from "./shareLinks";

const NOW = Date.UTC(2026, 11, 2, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function link(over: Partial<LinkFacts> = {}): LinkFacts {
  return {
    mode: "view",
    created_by: "laptop",
    created_at: NOW - 3 * HOUR,
    expires_at: null,
    last_used_at: null,
    ...over,
  };
}

describe("share links", () => {
  it("expires after the chosen days, or never", () => {
    expect(expiresAt("never", NOW)).toBeNull();
    expect(expiresAt("1", NOW)).toBe(NOW + DAY);
    expect(expiresAt("30", NOW)).toBe(NOW + 30 * DAY);
  });

  it("says who made it, how long it lasts and when it was last opened", () => {
    expect(describeLink(link(), NOW)).toBe(
      "made by laptop 3 h ago · until revoked · not opened yet",
    );
    expect(
      describeLink(link({ expires_at: NOW + 6 * DAY, last_used_at: NOW - 5 * 60_000 }), NOW),
    ).toBe("made by laptop 3 h ago · expires in 6 days · opened 5 min ago");
    expect(describeLink(link({ expires_at: NOW + 20 * HOUR }), NOW)).toContain("expires in 20 h");
    expect(describeLink(link({ expires_at: NOW + 10 * 60_000 }), NOW)).toContain(
      "expires in 10 min",
    );
  });

  it("knows an expired link", () => {
    const old = link({ expires_at: NOW - 1 });
    expect(expired(old, NOW)).toBe(true);
    expect(describeLink(old, NOW)).toContain("· expired ·");
    expect(expired(link(), NOW)).toBe(false);
  });
});
