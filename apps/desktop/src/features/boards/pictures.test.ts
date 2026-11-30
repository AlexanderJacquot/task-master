// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Pictures } from "./pictures";

describe("an image whose file is still on its way", () => {
  const made: Array<{ onload?: () => void; onerror?: () => void; naturalWidth: number }> = [];

  beforeEach(() => {
    vi.useFakeTimers();
    made.length = 0;
    class FakeImage {
      naturalWidth = 10;
      naturalHeight = 10;
      src = "";
      constructor() {
        made.push(this);
      }
    }
    vi.stubGlobal("Image", FakeImage);
    HTMLCanvasElement.prototype.getContext = () => null;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("is tried again soon, then only when drawn", () => {
    let draws = 0;
    const pictures = new Pictures(
      (id) => `tm://${id}`,
      () => {
        draws++;
        pictures.get("a", 10);
      },
    );
    pictures.get("a", 10);
    for (const wait of [500, 1000, 2000, 4000, 8000]) {
      made.at(-1)?.onerror?.();
      const before = made.length;
      vi.advanceTimersByTime(wait - 1);
      expect(made.length).toBe(before);
      vi.advanceTimersByTime(1);
      expect(made.length).toBe(before + 1);
    }
    made.at(-1)?.onerror?.();
    const tries = made.length;
    vi.advanceTimersByTime(60_000);
    expect(made.length).toBe(tries);
    pictures.get("a", 10);
    expect(made.length).toBe(tries + 1);
    made.at(-1)?.onload?.();
    expect(pictures.get("a", 10)).not.toBeNull();
    expect(draws).toBe(6);
  });
});
