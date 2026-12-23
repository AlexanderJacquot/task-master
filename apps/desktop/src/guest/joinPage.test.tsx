// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JoinPage } from "./JoinPage";

const LINK = "https://t.example/join/#tmi_1";
const realFetch = globalThis.fetch;
let asked: Array<{ path: string; auth: string | undefined }> = [];
let answer: () => Response = () => new Response(null, { status: 500 });

beforeEach(() => {
  asked = [];
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    asked.push({ path, auth: (init?.headers as Record<string, string>)?.authorization });
    return answer();
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

const invite = (over: object = {}) =>
  Response.json({
    team: "Platform",
    invited_by: "Ada",
    name: "Cy",
    role: "viewer",
    expires_at: Date.now() + 86_400_000 * 6.9,
    for_device: false,
    ...over,
  });

describe("the invite page", () => {
  it("says who invites to what, and hands over the link", async () => {
    answer = () => invite();
    render(<JoinPage token="tmi_1" link={LINK} />);
    expect(
      await screen.findByRole("heading", { name: "Ada invites you to Platform" }),
    ).toBeTruthy();
    expect(screen.getByText(/reads everything and comments/)).toBeTruthy();
    expect(asked).toEqual([{ path: "/team/invite", auth: "Bearer tmi_1" }]);
    // A plain http page has no clipboard: the link shows instead.
    fireEvent.click(screen.getByRole("button", { name: "Copy the link" }));
    expect(await screen.findByText(LINK)).toBeTruthy();
  });

  it("names nobody for an invite made on the server itself", async () => {
    answer = () => invite({ invited_by: "the server" });
    render(<JoinPage token="tmi_1" link={LINK} />);
    expect(
      await screen.findByRole("heading", { name: "You are invited to Platform" }),
    ).toBeTruthy();
  });

  it("names a link for one's own device as one", async () => {
    answer = () => invite({ for_device: true });
    render(<JoinPage token="tmi_1" link={LINK} />);
    expect(await screen.findByRole("heading", { name: "Add a device to Platform" })).toBeTruthy();
  });

  it("tells a used invite from a server in trouble", async () => {
    answer = () => new Response("{}", { status: 410 });
    const { unmount } = render(<JoinPage token="tmi_1" link={LINK} />);
    expect(await screen.findByRole("heading", { name: /no longer works/ })).toBeTruthy();
    unmount();
    answer = () => new Response(null, { status: 502 });
    render(<JoinPage token="tmi_1" link={LINK} />);
    expect(await screen.findByText(/Try again/)).toBeTruthy();
  });

  it("asks nothing for a link cut short", () => {
    render(<JoinPage token="" link="https://t.example/join/" />);
    expect(screen.getByText(/incomplete/)).toBeTruthy();
    expect(asked).toEqual([]);
  });
});
