// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { type Swipe, scrollsSideways, swipeRecognizer } from "./swipe";

/** A trackpad's events come once a frame. */
const FRAME = 16;

function trackpad(taken: () => boolean = () => false) {
  const recognize = swipeRecognizer();
  let at = 1000;
  const swipes: Swipe[] = [];
  let claimed = 0;
  const send = (dx: number, dy = 0) => {
    at += FRAME;
    const result = recognize({ dx, dy, at, taken });
    if (result.swipe) swipes.push(result.swipe);
    if (result.claimed) claimed += 1;
    return result;
  };
  return {
    swipes,
    send,
    claimed: () => claimed,
    pause: (ms: number) => {
      at += ms;
    },
    /** A stroke that speeds up and slows down, then about a second of momentum. */
    flick(sign: 1 | -1, { momentum = 60, peak = 45 } = {}) {
      for (const part of [0.05, 0.3, 0.7, 1, 1, 0.9, 0.8]) send(sign * peak * part);
      for (let i = 0; i < momentum; i++) send(sign * Math.max(1, peak * 0.8 * 0.93 ** i));
    },
  };
}

describe("swipeRecognizer", () => {
  it("goes back for fingers moving right and forward for left, once per swipe", () => {
    const pad = trackpad();
    pad.flick(-1);
    pad.pause(500);
    pad.flick(1);
    expect(pad.swipes).toEqual(["back", "forward"]);
  });

  it("acts during the stroke, and once however long and hard it is", () => {
    const pad = trackpad();
    let events = 0;
    while (pad.swipes.length === 0 && events < 50) {
      pad.send(-20);
      events += 1;
    }
    expect(events).toBe(5);
    // Speeding up after a slow start, at an uneven pace.
    for (let i = 0; i < 80; i++) pad.send(-60 - (i % 7) * 9);
    for (let i = 0; i < 80; i++) pad.send(-120 * 0.94 ** i);
    expect(pad.swipes).toEqual(["back"]);
  });

  it("takes a second swipe while the first one's momentum still runs", () => {
    const pad = trackpad();
    pad.flick(-1, { momentum: 25 });
    pad.flick(-1);
    expect(pad.swipes).toEqual(["back", "back"]);
    pad.flick(1);
    expect(pad.swipes).toEqual(["back", "back", "forward"]);
  });

  it("ignores vertical scrolling, slanted or drifting", () => {
    const pad = trackpad();
    for (let i = 0; i < 100; i++) pad.send(i % 9 ? 0 : -6, 40);
    pad.pause(500);
    for (let i = 0; i < 100; i++) pad.send(-15, 12);
    pad.pause(500);
    pad.send(-10);
    for (let i = 0; i < 100; i++) pad.send(-12, 30);
    expect(pad.swipes).toEqual([]);
  });

  it("swipes right after a vertical scroll", () => {
    const pad = trackpad();
    for (let i = 0; i < 20; i++) pad.send(0, 30);
    pad.flick(-1);
    expect(pad.swipes).toEqual(["back"]);
  });

  it("is not restarted by a stray vertical or empty event in the momentum", () => {
    const pad = trackpad();
    pad.flick(-1, { momentum: 0, peak: 80 });
    pad.send(0, 2);
    pad.send(0, 0);
    for (let i = 0; i < 40; i++) pad.send(-60 * 0.95 ** i);
    expect(pad.swipes).toEqual(["back"]);
  });

  it("needs a real distance", () => {
    const pad = trackpad();
    for (let i = 0; i < 9; i++) pad.send(-10);
    expect(pad.swipes).toEqual([]);
    pad.pause(500);
    pad.send(-20);
    expect(pad.swipes).toEqual([]);
  });

  it("leaves a whole gesture to a pane that could scroll when it began", () => {
    let room = 200;
    const pad = trackpad(() => room > 0);
    for (let i = 0; i < 40; i++) {
      pad.send(-30);
      room -= 30;
    }
    // Fingers resting at the pane's edge, then moving on.
    pad.pause(200);
    pad.flick(-1);
    expect(pad.swipes).toEqual([]);
    expect(pad.claimed()).toBe(0);
    pad.pause(500);
    pad.flick(-1);
    expect(pad.swipes).toEqual(["back"]);
  });
});

describe("scrollsSideways", () => {
  afterEach(() => document.body.replaceChildren());

  function pane(overflowX: string, scrollLeft: number, width = 1000) {
    const el = document.createElement("div");
    el.style.overflowX = overflowX;
    Object.defineProperties(el, {
      scrollWidth: { value: width },
      clientWidth: { value: 400 },
      scrollLeft: { value: scrollLeft },
    });
    const child = document.createElement("span");
    el.append(child);
    document.body.append(el);
    return child;
  }

  it("says which way there is room, bouncing included", () => {
    expect(scrollsSideways(pane("auto", 0), -1)).toBe(false);
    expect(scrollsSideways(pane("auto", -20), -1)).toBe(false);
    expect(scrollsSideways(pane("auto", 0), 1)).toBe(true);
    expect(scrollsSideways(pane("auto", 300), -1)).toBe(true);
    expect(scrollsSideways(pane("scroll", 600), 1)).toBe(false);
  });

  it("skips what does not scroll", () => {
    expect(scrollsSideways(pane("hidden", 300), -1)).toBe(false);
    expect(scrollsSideways(pane("auto", 0, 400), 1)).toBe(false);
    expect(scrollsSideways(null, 1)).toBe(false);
  });
});
