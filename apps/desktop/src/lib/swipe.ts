/**
 * Two-finger swipes from wheel events (macOS trackpads). WebKit has its own swipe back and
 * forward, but it slides the pages and cannot be told not to; this one only says when a
 * swipe happened, once, so that it can act at once like a mouse's back button.
 *
 * Wheel events do not say when fingers touch or lift, nor which ones are momentum (they keep
 * coming for about a second after a flick), so gestures are told apart by pauses, turns and
 * a delta that grows again after fading.
 */

/** How far the fingers move sideways, in px, before it counts as a swipe. */
export const SWIPE_DISTANCE = 100;
/** A pause this long ends a gesture. */
const IDLE_MS = 120;
/** After scrolling a pane sideways, a swipe this soon is still about the pane. */
const PANE_REST_MS = 300;
/** A second swipe during the first one's momentum: not before this, and only once the speed
 * has faded by this factor since its peak and grown again by as much. A stroke that starts
 * slowly and speeds up is still one. */
const AGAIN_MS = 200;
const AGAIN_FACTOR = 3;
const AGAIN_RISE = 10;

export type Swipe = "back" | "forward";

export interface SwipeInput {
  dx: number;
  dy: number;
  /** ms, from any fixed start. */
  at: number;
  /** Whether what is under the pointer uses a sideways move itself. Asked as one starts. */
  taken: () => boolean;
}

export interface SwipeResult {
  /** The swipe this event completes. */
  swipe: Swipe | null;
  /** The event is part of a swipe, so nothing else should scroll from it. */
  claimed: boolean;
}

const NOTHING: SwipeResult = { swipe: null, claimed: false };

/** Feed it every wheel event, in order. */
export function swipeRecognizer(): (input: SwipeInput) => SwipeResult {
  /** `moving`: may become a swipe. `done`: was one; the rest of it is swallowed. */
  let state: "idle" | "moving" | "done" | "taken" = "idle";
  let last = Number.NEGATIVE_INFINITY;
  /** How far sideways, and up or down. */
  let sum = 0;
  let drift = 0;
  let firedAt = 0;
  /** The fastest event since the swipe, and the slowest one since that. */
  let peak = 0;
  let slowest = 0;

  return ({ dx, dy, at, taken }) => {
    const pause = at - last;
    last = at;
    const speed = Math.abs(dx);

    if (state === "taken") {
      if (pause <= PANE_REST_MS) return NOTHING;
      state = "idle";
    } else if (pause > IDLE_MS) {
      state = "idle";
    }

    if (dx === 0 && dy === 0) return NOTHING;
    // Vertical scrolling. It does not end a finished swipe: a stray one within the momentum
    // would make what is left of it look like another swipe.
    if (speed <= Math.abs(dy)) {
      if (state === "moving") state = "idle";
      return NOTHING;
    }

    if (state === "done") {
      const turned = Math.sign(dx) !== Math.sign(sum);
      const again =
        at - firedAt >= AGAIN_MS &&
        slowest * AGAIN_FACTOR <= peak &&
        speed >= Math.max(slowest * AGAIN_FACTOR, slowest + AGAIN_RISE);
      if (speed > peak) {
        peak = speed;
        slowest = speed;
      }
      slowest = Math.min(slowest, speed);
      if (!turned && !again) return { swipe: null, claimed: true };
      state = "idle";
    }

    if (state === "moving" && Math.sign(dx) !== Math.sign(sum)) state = "idle";
    if (state === "idle") {
      // Too slanted to tell yet.
      if (speed <= 2 * Math.abs(dy)) return NOTHING;
      if (taken()) {
        state = "taken";
        return NOTHING;
      }
      state = "moving";
      sum = 0;
      drift = 0;
    }

    sum += dx;
    drift += dy;
    if (Math.abs(sum) < Math.max(SWIPE_DISTANCE, 2 * Math.abs(drift)))
      return { swipe: null, claimed: true };
    state = "done";
    firedAt = at;
    peak = speed;
    slowest = speed;
    return { swipe: sum < 0 ? "back" : "forward", claimed: true };
  };
}

/** Whether an element from `target` up can still scroll sideways in the direction of `dx`. */
export function scrollsSideways(target: Element | null, dx: number): boolean {
  for (let el = target; el; el = el.parentElement) {
    const room = el.scrollWidth - el.clientWidth;
    if (room <= 1) continue;
    const { overflowX } = getComputedStyle(el);
    if (overflowX !== "auto" && overflowX !== "scroll") continue;
    // Past either end while it bounces.
    if (dx < 0 ? el.scrollLeft > 0 : el.scrollLeft < room - 1) return true;
  }
  return false;
}
