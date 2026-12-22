import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { atMinute, minuteOfDay, segmentsOn } from "./calendar";

// DST days need a time zone that has them. Node reads TZ again when it is set, so each
// block sets its own and checks that it took effect: a test that silently ran in UTC would
// pass for the wrong reason.
function inZone(zone: string, check: () => boolean) {
  let applied = false;
  beforeAll(() => {
    vi.stubEnv("TZ", zone);
    applied = check();
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });
  return () => applied;
}

const span = (start: number, end: number) => ({ id: "b", start_at: start, end_at: end });

describe("DST days in Europe/Paris", () => {
  const applied = inZone("Europe/Paris", () => new Date(2026, 5, 1).getTimezoneOffset() === -120);

  it("draws a block across the spring change up to its clock end", ({ skip }) => {
    if (!applied()) skip("TZ could not be set in this test runner");
    // 01:00 to 04:00 on 2026-03-29 lasts two hours: 02:00 does not exist.
    const [seg] = segmentsOn(
      [span(atMinute("2026-03-29", 60), atMinute("2026-03-29", 240))],
      "2026-03-29",
    );
    expect(seg).toMatchObject({ startMin: 60, endMin: 240 });
  });

  it("draws a block across the autumn change up to its clock end", ({ skip }) => {
    if (!applied()) skip("TZ could not be set in this test runner");
    // 01:00 to 04:00 on 2026-10-25 lasts four hours: 02:00 to 03:00 comes twice.
    const [seg] = segmentsOn(
      [span(atMinute("2026-10-25", 60), atMinute("2026-10-25", 240))],
      "2026-10-25",
    );
    expect(seg).toMatchObject({ startMin: 60, endMin: 240 });
  });

  it("fills the day for a block ending at the next midnight", ({ skip }) => {
    if (!applied()) skip("TZ could not be set in this test runner");
    const [seg] = segmentsOn(
      [span(atMinute("2026-03-29", 22 * 60), atMinute("2026-03-30", 0))],
      "2026-03-29",
    );
    expect(seg).toMatchObject({ startMin: 22 * 60, endMin: 24 * 60, continuesAfter: false });
  });
});

describe("a DST change at midnight in America/Santiago", () => {
  // Clocks go from 00:00 to 01:00 on 2026-09-06: that day has no midnight.
  const applied = inZone(
    "America/Santiago",
    () => new Date(2026, 0, 15).getTimezoneOffset() === 180,
  );

  it("puts a minute of the day at that clock time", ({ skip }) => {
    if (!applied()) skip("TZ could not be set in this test runner");
    expect(minuteOfDay(atMinute("2026-09-06", 9 * 60))).toBe(9 * 60);
    expect(minuteOfDay(atMinute("2026-09-06", 60))).toBe(60);
  });
});
