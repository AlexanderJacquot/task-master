import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveApi } from "../../lib/api";
import type { LiveUpdateEvent, Member } from "../../lib/types";
import { BoardController } from "./engine/controller";
import { makeElement } from "./engine/make";
import { Scene } from "./engine/scene";
import { LiveBoard } from "./live";
import { memberShade } from "./shades";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function open(send: (frames: Array<{ t: string }>) => Promise<void> = async () => {}) {
  const sticky = makeElement("b", "sticky", { x: 0, y: 0, w: 100, h: 100 }, "a0");
  const scene = new Scene();
  scene.load([sticky]);
  let live: LiveBoard | undefined;
  const board = new BoardController(
    scene,
    "b",
    { add: () => {}, update: () => {}, remove: () => {} },
    () => 10,
    () => live?.touch(),
  );
  board.size = { w: 1000, h: 800 };
  const sent: Array<Array<{ t: string }>> = [];
  const api: LiveApi = {
    join: async () => {},
    leave: async () => {},
    onUpdate: async () => () => {},
    send: async (_, json) => {
      const frames = JSON.parse(json) as Array<{ t: string }>;
      sent.push(frames);
      await send(frames);
    },
  };
  const drawn = { frames: 0, people: 0 };
  live = new LiveBoard(
    board,
    "b",
    api,
    () => ({ name: "Bob", color: "#000000" }),
    () => drawn.frames++,
    () => drawn.people++,
  );
  const hear = (event: LiveUpdateEvent) => live?.receive(event);
  const roster = (...peers: string[]) =>
    hear({
      type: "roster",
      me: "pa",
      peers: ["pa", ...peers].map((peer) => ({ peer, user: peer })),
    });
  return { live, board, scene, sticky, sent, drawn, hear, roster };
}

describe("telling the others", () => {
  it("nobody there, nothing sent; whoever comes is told everything", async () => {
    const t = open();
    t.roster();
    t.live.pointAt({ x: 1, y: 1 });
    await vi.advanceTimersByTimeAsync(6000);
    expect(t.sent).toEqual([]);
    t.roster("pb");
    await vi.advanceTimersByTimeAsync(10);
    expect(t.sent[0]?.map((f) => f.t)).toEqual(["cursor", "view", "select", "editing", "ghost"]);
    t.live.stop();
  });

  it("tells what is typed, what is deleted, and what is added only to someone there", async () => {
    const t = open();
    t.live.added([makeElement("b", "sticky", { x: 0, y: 0, w: 10, h: 10 }, "a1")]);
    t.live.removed([t.sticky.id]);
    t.roster("pb");
    await vi.advanceTimersByTimeAsync(10);
    const kinds = t.sent.flat().map((f) => f.t);
    expect(kinds, "nobody was there to tell").not.toContain("put");
    expect(kinds).not.toContain("drop");

    t.board.edit(t.sticky.id);
    t.live.typing(t.sticky.id, "Hel");
    await vi.advanceTimersByTimeAsync(100);
    expect(t.sent.flat()).toContainEqual({ t: "editing", id: t.sticky.id, text: "Hel" });
    t.live.removed([t.sticky.id]);
    t.live.typing(t.sticky.id, null);
    await vi.advanceTimersByTimeAsync(100);
    expect(t.sent.flat()).toContainEqual({ t: "drop", ids: [t.sticky.id] });
    expect(t.sent.flat().at(-1), "no text once the editor closed").toEqual({
      t: "editing",
      id: t.sticky.id,
    });
    t.live.stop();
  });

  it("at most 14 batches a second, the last position for certain", async () => {
    const t = open();
    t.roster("pb");
    await vi.advanceTimersByTimeAsync(100);
    t.sent.length = 0;
    for (let x = 0; x < 100; x++) {
      t.live.pointAt({ x, y: 0 });
      await vi.advanceTimersByTimeAsync(10);
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(t.sent.length).toBeGreaterThan(10);
    expect(t.sent.length).toBeLessThanOrEqual(15);
    expect(t.sent.at(-1)).toEqual([{ t: "cursor", at: [99, 0] }]);
    t.live.stop();
  });

  it("a slow network makes fewer batches, not a queue", async () => {
    const t = open(() => new Promise((done) => setTimeout(done, 500)));
    t.roster("pb");
    for (let x = 0; x < 100; x++) {
      t.live.pointAt({ x, y: 0 });
      await vi.advanceTimersByTimeAsync(20);
    }
    expect(t.sent.length).toBeLessThanOrEqual(5);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.sent.at(-1)?.[0]).toEqual({ t: "cursor", at: [99, 0] });
    t.live.stop();
  });

  it("after a failure it waits, then tells everything", async () => {
    let failing = true;
    const t = open(() => (failing ? Promise.reject(new Error("offline")) : Promise.resolve()));
    t.roster("pb");
    await vi.advanceTimersByTimeAsync(900);
    expect(t.sent).toHaveLength(1);
    failing = false;
    await vi.advanceTimersByTimeAsync(300);
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.sent, "nothing new").toHaveLength(2);
    t.live.stop();
  });

  it("stops with the board", async () => {
    const t = open();
    t.roster("pb");
    await vi.advanceTimersByTimeAsync(100);
    t.live.stop();
    const { length } = t.sent;
    t.live.pointAt({ x: 5, y: 5 });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.sent).toHaveLength(length);
  });
});

describe("hearing the others", () => {
  it("draws what they send and nothing that is not JSON", () => {
    const t = open();
    t.roster("pb");
    const before = t.drawn.frames;
    const frames = JSON.stringify([{ t: "cursor", at: [3, 4] }]);
    t.hear({ type: "frames", peer: "pb", user: "pb", frames });
    expect(t.live.others.peers.get("pb")?.cursor).toEqual({ x: 3, y: 4 });
    expect(t.drawn.frames).toBe(before + 1);
    t.hear({ type: "frames", peer: "pb", user: "pb", frames: "{" });
    t.hear({ type: "frames", peer: "pb", user: "pb", frames: "7" });
    t.hear({ type: "down" });
    expect(t.live.others.peers.size).toBe(0);
    t.live.stop();
  });

  it("hides what both change, as the same set while neither does", () => {
    const t = open();
    t.roster("pb");
    const own = new Set(["x"]);
    expect(t.live.hidden(own)).toBe(own);
    const els = [[t.sticky.id, 50, 0, 100, 100, 0]];
    const frames = JSON.stringify([{ t: "ghost", els, box: null }]);
    t.hear({ type: "frames", peer: "pb", user: "pb", frames });
    t.live.step(16);
    const both = t.live.hidden(own);
    expect([...both].sort()).toEqual([t.sticky.id, "x"].sort());
    t.live.step(32);
    expect(t.live.hidden(own)).toBe(both);
    t.live.stop();
  });
});

describe("following", () => {
  const view = (x: number) => JSON.stringify([{ t: "view", box: [x, 0, 500, 400] }]);

  it("goes where they look until the view is moved by hand", () => {
    const t = open();
    t.roster("pb");
    t.hear({ type: "frames", peer: "pb", user: "pb", frames: view(1000) });
    t.live.follow("pb");
    let now = 0;
    const steps = (count: number) => {
      for (let i = 0; i < count; i++) {
        now += 16;
        t.live.step(now);
      }
    };
    steps(200);
    expect(t.board.camera.zoom).toBeCloseTo(2, 1);
    expect(t.board.camera.x).toBeCloseTo(1000, 0);
    t.hear({ type: "frames", peer: "pb", user: "pb", frames: view(2000) });
    steps(200);
    expect(t.board.camera.x).toBeCloseTo(2000, 0);
    expect(t.live.following).toBe("pb");
    t.board.wheel({ x: 0, y: 0 }, 300, 0, false);
    steps(1);
    expect(t.live.following).toBeNull();
    t.live.stop();
  });

  it("ends when they leave", () => {
    const t = open();
    t.roster("pb");
    t.live.follow("pb");
    t.roster();
    expect(t.live.following).toBeNull();
    t.live.stop();
  });

  it("shows their view once", () => {
    const t = open();
    t.roster("pb");
    t.hear({ type: "frames", peer: "pb", user: "pb", frames: view(1000) });
    t.live.goTo("pb");
    expect(t.board.camera).toEqual({ x: 1000, y: 0, zoom: 2 });
    expect(t.live.following).toBeNull();
    t.live.stop();
  });
});

describe("colours", () => {
  it("are the same on every device, and differ among the first members", () => {
    const member = (id: string, color: string | null = null) => ({ id, color }) as Member;
    const members = { c: member("c"), a: member("a"), b: member("b", "#123456") };
    expect(memberShade(members, "a")).not.toBe(memberShade(members, "c"));
    expect(memberShade({ a: member("a"), c: member("c"), b: member("b") }, "c")).toBe(
      memberShade(members, "c"),
    );
    expect(memberShade(members, "b")).toBe("#123456");
    expect(memberShade(members, "gone")).toMatch(/^#/);
  });
});
