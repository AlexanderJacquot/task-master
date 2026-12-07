// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BoardElement } from "../lib/types";
import type { GuestBoard as Board, ShareMode } from "./api";
import { GuestBoard } from "./GuestBoard";

function frame(id: string, x: number, text: string | null): BoardElement {
  return {
    id,
    board_id: "b",
    kind: "frame",
    rank: `a${x}`,
    frame_id: null,
    x,
    y: 0,
    w: 400,
    h: 300,
    rotation: 0,
    shape: null,
    stroke_color: null,
    fill_color: null,
    stroke_width: null,
    font_size: null,
    text_align: null,
    style: null,
    text,
    points: null,
    ref_id: null,
    from_id: null,
    from_anchor: null,
    to_id: null,
    to_anchor: null,
    locked: false,
    author_id: null,
    created_at: 1,
    updated_at: 1,
    deleted_at: null,
  };
}

let elements: BoardElement[] = [];
let mode: ShareMode = "view";

/** The server: the board on `/share/board`; an events stream that never says anything. */
function fakeFetch(url: string | URL | Request): Promise<Response> {
  const path = String(url);
  if (path.startsWith("/share/board/events")) {
    return Promise.resolve(new Response(new ReadableStream({ start() {} }), { status: 200 }));
  }
  const board: Board = {
    board_id: "b",
    title: "Plan",
    background: "dots",
    mode,
    elements,
    cards: [],
    head: 1,
  };
  return Promise.resolve(Response.json(board));
}

beforeEach(() => {
  HTMLCanvasElement.prototype.getContext = () => null;
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList;
  globalThis.fetch = fakeFetch as typeof fetch;
});

afterEach(() => {
  cleanup();
  elements = [];
  mode = "view";
});

describe("a shared board's frames", () => {
  it("lists them with a view link and goes from one to the next", async () => {
    elements = [frame("f1", 0, "Intro"), frame("f2", 1000, null)];
    render(<GuestBoard token="tms_test" />);
    fireEvent.click(await screen.findByRole("button", { name: /Frames\s*2/ }));
    const intro = screen.getByRole("button", { name: /Intro/ });
    expect(screen.getByRole("button", { name: /Untitled frame/ })).toBeTruthy();

    // Redrawn on the next animation frame.
    const current = (name: RegExp) =>
      screen.getByRole("button", { name }).getAttribute("aria-current");
    fireEvent.click(intro);
    await waitFor(() => expect(current(/Intro/)).toBe("true"));

    // The arrow keys work without an edit link.
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => expect(current(/Untitled frame/)).toBe("true"));
    expect(current(/Intro/)).toBeNull();
  });

  it("shows no panel on a board without frames", async () => {
    render(<GuestBoard token="tms_test" />);
    await screen.findByText("View only");
    expect(screen.queryByRole("button", { name: /Frames/ })).toBeNull();
  });
});
