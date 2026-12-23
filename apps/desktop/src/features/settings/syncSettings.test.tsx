// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api, SyncApi } from "../../lib/api";
import type { AuthMode, ShareLink, SpaceShareLink, SyncStatus } from "../../lib/types";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, snapshot } from "../../test/fixtures";
import { SyncSettings } from "./SyncSettings";

const EMPTY: SyncStatus = {
  configured: false,
  url: "",
  device_name: "",
  auth: null,
  signed_in: false,
  server_empty: null,
  joined: false,
  syncing: false,
  last_sync_at: null,
  last_error: null,
  last_pushed: 0,
  last_pulled: 0,
  clock_offset_ms: 0,
  clock_warning: false,
  pending: 0,
};

interface Fake {
  serverEmpty?: boolean;
  /** The connection of one's own tasks before anything is done. */
  start?: Partial<SyncStatus>;
  /** The team's; none by default. */
  team?: Partial<SyncStatus>;
  links?: SpaceShareLink[];
  linkErrors?: string[];
}

/** Fake servers behind the sync API: `auth` decides what connecting needs. */
function fakeSync(auth: AuthMode, opts: Fake = {}) {
  const statuses = {
    personal: { ...EMPTY, ...opts.start } as SyncStatus,
    team: { ...EMPTY, ...opts.team } as SyncStatus,
  };
  const calls: string[] = [];
  /** The servers' share links (ADR 046), as Settings lists and revokes them. */
  let links = opts.links ?? [];
  const listeners = new Set<Parameters<SyncApi["onChanged"]>[0]>();
  const update = (space: "personal" | "team", patch: Partial<SyncStatus>) => {
    statuses[space] = { ...statuses[space], ...patch };
    return statuses[space];
  };
  const api: SyncApi = {
    status: async (space) => statuses[space],
    connect: async (space, url) => {
      calls.push(`connect ${space} ${url}`);
      // Signed in at once where the other connection is.
      const other = statuses[space === "team" ? "personal" : "team"];
      const known = other.url === url && other.signed_in;
      return update(space, {
        configured: true,
        url,
        auth,
        device_name: "Laptop",
        signed_in: known,
        server_empty: known || auth === "none" ? (opts.serverEmpty ?? false) : null,
        joined: known && space === "team",
        ...(known && { team: other.team, server_team: other.server_team }),
      });
    },
    setToken: async (space, token) => {
      calls.push(`token ${token}`);
      if (token !== "tm_good") throw new Error("not authorized: unknown or revoked token");
      return update(space, { signed_in: true, server_empty: opts.serverEmpty ?? false });
    },
    signIn: async (space) => {
      calls.push("sign-in");
      return update(space, { signed_in: true, server_empty: opts.serverEmpty ?? false });
    },
    join: async (mode) => {
      calls.push(`join ${mode}`);
      return update("personal", { joined: true });
    },
    syncNow: async (space) => {
      calls.push(`sync ${space}`);
      return statuses[space];
    },
    disconnect: async (space) => {
      calls.push(`disconnect ${space}`);
      statuses[space] = { ...EMPTY };
      return statuses[space];
    },
    onChanged: async (handler) => {
      listeners.add(handler);
      return () => void listeners.delete(handler);
    },
    shareLinks: async () => {
      calls.push("links");
      return { links, errors: opts.linkErrors ?? [] };
    },
    createShareLink: async () => {
      throw new Error("not used");
    },
    revokeShareLink: async (space, id) => {
      calls.push(`revoke ${space} ${id}`);
      links = links.filter((l) => l.link.id !== id);
      return null;
    },
  };
  const push = (patch: Partial<SyncStatus>, space: "personal" | "team" = "personal") => {
    const next = update(space, patch);
    for (const tell of listeners) tell(space, next);
  };
  return { api, calls, push };
}

/** On a team, its space syncing with its server. */
const ON_TEAM: Partial<SyncStatus> = {
  configured: true,
  url: "https://team.example.org",
  auth: "token",
  signed_in: true,
  joined: true,
  last_sync_at: Date.now(),
  server_team: "Platform",
  team: { name: "Platform", me: { id: "a", name: "Ada", role: "member" } },
};

function renderWith(sync: SyncApi) {
  const api: Api = {
    snapshot: async () => snapshot(),
    execute: async () => {
      throw new Error("not used");
    },
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text) => fakeParse(text),
    onChanged: async () => () => {},
    sync,
  };
  render(
    <StoreProvider store={createTaskStore(api)} api={api}>
      <SyncSettings />
    </StoreProvider>,
  );
}

async function connect(url: string) {
  fireEvent.change(await screen.findByLabelText("Server address"), { target: { value: url } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
}

afterEach(cleanup);

describe("sync settings", () => {
  it("signs in with OIDC, then replaces this device's tasks only after confirming", async () => {
    const sync = fakeSync("oidc");
    renderWith(sync.api);
    await connect("tasks.example.org");
    expect(await screen.findByText("(sign-in)")).toBeTruthy();
    expect(screen.getByText(/this device: Laptop/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText(/already has tasks/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Replace with the server's tasks" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Replace this device's tasks" });
    expect(confirm.textContent).toMatch(/backed up/);
    expect(sync.calls).not.toContain("join replace");
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));

    expect(await screen.findByText(/first sync starts/)).toBeTruthy();
    expect(sync.calls).toEqual(["connect personal tasks.example.org", "sign-in", "join replace"]);
  });

  it("starts a waiting sign-in over and ignores the replaced attempt", async () => {
    const sync = fakeSync("oidc");
    // Each sign-in waits for the browser until the test settles it.
    const attempts: { resolve: () => void; reject: (e: Error) => void }[] = [];
    const finish = sync.api.signIn;
    sync.api.signIn = (space) =>
      new Promise<SyncStatus>((resolve, reject) => {
        attempts.push({
          resolve: () => void finish(space).then(resolve),
          reject: (e) => reject(e),
        });
      });
    renderWith(sync.api);
    await connect("tasks.example.org");

    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(await screen.findByText(/Finish signing in in your browser/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    await waitFor(() => expect(attempts).toHaveLength(2));

    // The backend fails the replaced attempt; the newer one is still waiting.
    await act(async () => attempts[0]?.reject(new Error("replaced by a newer sign-in")));
    expect(screen.queryByText(/replaced/)).toBeNull();
    expect(screen.getByText(/Finish signing in in your browser/)).toBeTruthy();

    await act(async () => attempts[1]?.resolve());
    expect(await screen.findByText(/already has tasks/)).toBeTruthy();
    expect(screen.queryByText(/Finish signing in/)).toBeNull();
  });

  it("asks for a token, shows a refused one, and uploads to an empty server", async () => {
    const sync = fakeSync("token", { serverEmpty: true });
    renderWith(sync.api);
    await connect("http://nas:8080");
    const field = await screen.findByLabelText("Token");
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();

    fireEvent.change(field, { target: { value: "tm_bad" } });
    fireEvent.click(screen.getByRole("button", { name: "Save token" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/revoked/);

    fireEvent.change(screen.getByLabelText("Token"), { target: { value: "tm_good" } });
    fireEvent.click(screen.getByRole("button", { name: "Save token" }));
    expect(await screen.findByText(/The server is empty/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Upload this device's tasks" }));
    await waitFor(() => expect(sync.calls).toContain("join merge"));
  });

  it("goes straight to the start choice on a server without sign-in", async () => {
    const sync = fakeSync("none");
    renderWith(sync.api);
    await connect("http://192.168.1.5:8080");
    expect(await screen.findByText("(no sign-in)")).toBeTruthy();
    expect(screen.queryByLabelText("Token")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Merge: keep this device's tasks too" }));
    await waitFor(() => expect(sync.calls).toContain("join merge"));
  });

  it("shows the sync status, errors and the clock warning, and disconnects", async () => {
    const sync = fakeSync("none", {
      start: {
        configured: true,
        url: "https://tasks.example.org",
        auth: "none",
        joined: true,
        last_sync_at: Date.now() - 120_000,
        last_pushed: 3,
        last_pulled: 7,
        pending: 2,
      },
    });
    renderWith(sync.api);
    expect(await screen.findByText(/Synced 2 min ago/)).toBeTruthy();
    expect(screen.getByText(/3 sent, 7 received/)).toBeTruthy();
    expect(screen.getByText(/2 changes waiting/)).toBeTruthy();

    act(() => sync.push({ syncing: true }));
    expect(await screen.findByText("Syncing…", { selector: "[role=status]" })).toBeTruthy();
    act(() =>
      sync.push({
        syncing: false,
        last_error: "server unreachable: tasks.example.org",
        clock_warning: true,
        clock_offset_ms: -95_000,
      }),
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(/unreachable/);
    expect(screen.getByText(/clock is off by 95 seconds/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect(sync.calls).toContain("sync personal"));
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(await screen.findByLabelText("Server address")).toBeTruthy();
  });

  it("lists the server's share links and revokes one after asking", async () => {
    const link: ShareLink = {
      id: "l1",
      board_id: "gone",
      mode: "edit",
      created_by: "laptop",
      created_at: Date.now() - 3_600_000,
      expires_at: null,
      last_used_at: null,
    };
    const sync = fakeSync("none", {
      start: { configured: true, url: "https://tasks.example.org", auth: "none", joined: true },
      links: [{ space: "team", link }],
      linkErrors: ["https://home.example.org: server unreachable"],
    });
    renderWith(sync.api);
    // The list is loaded lazily: the first import is slow in a test run.
    expect(
      await screen.findByText("A board not on this device · edit link", {}, { timeout: 5000 }),
    ).toBeTruthy();
    expect(
      screen.getByText(/made by laptop 1 h ago · until revoked · not opened yet/),
    ).toBeTruthy();

    // The other server did not answer: said, beside what this one has.
    expect(screen.getByRole("alert").textContent).toContain("home.example.org");

    fireEvent.click(screen.getByRole("button", { name: "Revoke…" }));
    expect(sync.calls).not.toContain("revoke team l1");
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(screen.queryByText(/A board not on this device/)).toBeNull());
    expect(sync.calls).toContain("revoke team l1");
    // An unknown server may still have some.
    expect(screen.queryByText("No board is shared by link.")).toBeNull();
  });

  it("shows no share links before this device joins", async () => {
    const sync = fakeSync("none");
    renderWith(sync.api);
    await screen.findByLabelText("Server address");
    expect(screen.queryByText("Shared links")).toBeNull();
    expect(sync.calls).not.toContain("links");
  });

  it("syncs one's own tasks with the team's server only when asked, and says who reads them", async () => {
    const sync = fakeSync("token", { team: ON_TEAM, serverEmpty: true });
    renderWith(sync.api);
    expect(await screen.findByText(/on this device only/)).toBeTruthy();
    expect(sync.calls.filter((c) => c !== "links")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Use your team's server" }));
    // Signed in already; how to start is still theirs to say.
    expect(await screen.findByText(/whoever runs the server can read them/)).toBeTruthy();
    expect(screen.queryByLabelText("Token")).toBeNull();
    expect(sync.calls).not.toContain("join merge");
    fireEvent.click(screen.getByRole("button", { name: "Start syncing" }));
    await waitFor(() => expect(sync.calls).toContain("join merge"));
    expect(await screen.findByText(/To move them to a server of your own/)).toBeTruthy();
  });

  it("moves one's own tasks home without touching the team", async () => {
    const sync = fakeSync("token", { start: ON_TEAM, team: ON_TEAM });
    renderWith(sync.api);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    await connect("https://home.example.org");
    fireEvent.change(await screen.findByLabelText("Token"), { target: { value: "tm_good" } });
    fireEvent.click(screen.getByRole("button", { name: "Save token" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Merge: keep this device's tasks too" }),
    );
    await waitFor(() => expect(sync.calls).toContain("join merge"));
    expect(sync.calls).toContain("disconnect personal");
    expect(sync.calls).not.toContain("disconnect team");
    expect((await sync.api.status("team")).joined).toBe(true);
    expect(screen.queryByText(/your team's server/)).toBeNull();
  });

  it("offers to open the team its server runs", async () => {
    const sync = fakeSync("token", { start: ON_TEAM });
    renderWith(sync.api);
    fireEvent.click(await screen.findByRole("button", { name: "Open the team here" }));
    await waitFor(() => expect(sync.calls).toContain("connect team https://team.example.org"));
    expect((await sync.api.status("team")).joined).toBe(true);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Open the team here" })).toBeNull(),
    );
  });

  it("keeps the team's news out of this page", async () => {
    const sync = fakeSync("none", {
      start: { ...ON_TEAM, url: "https://home.example.org", team: undefined },
      team: ON_TEAM,
    });
    renderWith(sync.api);
    expect(await screen.findByText(/Synced/)).toBeTruthy();
    act(() => sync.push({ last_error: "server unreachable: team.example.org" }, "team"));
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => sync.push({ last_error: "server unreachable: home.example.org" }));
    expect((await screen.findByRole("alert")).textContent).toContain("home.example.org");
  });

  it("waits for the server before asking for a token", async () => {
    // After a restart, half set up: what the server asks for is not known yet.
    const sync = fakeSync("token", {
      start: { configured: true, url: "https://home.example.org" },
    });
    renderWith(sync.api);
    expect(await screen.findByText(/Contacting the server/)).toBeTruthy();
    expect(screen.queryByLabelText("Token")).toBeNull();
    act(() => sync.push({ auth: "token" }));
    expect(await screen.findByLabelText("Token")).toBeTruthy();
  });
});
