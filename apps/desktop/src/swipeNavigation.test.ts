import { expect, it, vi } from "vitest";

// The two-finger swipe back and forward on macOS is WebKit's own (`enable_swipe_navigation` in
// crates/macos-panel). WebKit never starts it when `html` has a horizontal
// `overscroll-behavior` other than `auto`. On a pane that scrolls sideways such a value blocks
// it too, unless the page has a non-passive wheel listener (useUiZoom has one today). jsdom has
// no such gesture, so this reads the sources.

// Read from disk: Vitest blanks CSS imports, `?raw` ones too. Typed here, as the app's types
// leave Node's out.
const { readFileSync } = await vi.importActual<{
  readFileSync(path: URL, encoding: string): string;
}>("node:fs");
const css = readFileSync(new URL("./index.css", import.meta.url), "utf8");
const components = import.meta.glob<string>(["./**/*.tsx", "!./**/*.test.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
});

it("the page keeps its vertical overscroll rule and leaves the horizontal one alone", () => {
  expect(css).toMatch(/overscroll-behavior-y:\s*none/);
  expect(css).not.toMatch(/overscroll-behavior(-x|-inline)?\s*:/);
});

it("no pane turns horizontal overscroll off", () => {
  expect(Object.keys(components).length).toBeGreaterThan(50);
  const offenders = Object.entries(components)
    .filter(([, text]) => /\boverscroll-(x-\w+|none)\b/.test(text))
    .map(([path]) => path);
  expect(offenders).toEqual([]);
});
