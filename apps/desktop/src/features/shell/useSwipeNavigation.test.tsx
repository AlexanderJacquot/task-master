// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSwipeNavigation } from "./useSwipeNavigation";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131.0";

const back = vi.fn();
const forward = vi.fn();

function Page({ onWheel }: { onWheel?: (e: Event) => void }) {
  useSwipeNavigation();
  return (
    <div id="root">
      <p ref={(el) => (onWheel ? el?.addEventListener("wheel", onWheel) : undefined)}>page</p>
    </div>
  );
}

function swipe(target: Element, deltaX: number, init: WheelEventInit = {}) {
  let last = new WheelEvent("wheel");
  for (let i = 0; i < 10; i++) {
    last = new WheelEvent("wheel", { deltaX, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(last);
  }
  return last;
}

beforeEach(() => {
  vi.spyOn(window.history, "back").mockImplementation(back);
  vi.spyOn(window.history, "forward").mockImplementation(forward);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  back.mockClear();
  forward.mockClear();
});

it("goes through the history on macOS and swallows the rest of the swipe", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC);
  const { getByText } = render(<Page />);
  expect(swipe(getByText("page"), -40).defaultPrevented).toBe(true);
  expect(back).toHaveBeenCalledTimes(1);
  swipe(getByText("page"), 40);
  expect(forward).toHaveBeenCalledTimes(1);
});

it("leaves zooming, sideways wheels, canvases and dialogs alone", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC);
  const { getByText, unmount } = render(<Page />);
  swipe(getByText("page"), -40, { ctrlKey: true });
  swipe(getByText("page"), -40, { shiftKey: true });
  swipe(document.body, -40);
  unmount();
  const canvas = render(<Page onWheel={(e) => e.preventDefault()} />);
  swipe(canvas.getByText("page"), -40);
  expect(back).not.toHaveBeenCalled();
});

it("does nothing on other systems", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WINDOWS);
  const { getByText } = render(<Page />);
  expect(swipe(getByText("page"), -40).defaultPrevented).toBe(false);
  expect(back).not.toHaveBeenCalled();
});
