// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NewShareLink_Deserialize as NewShareLink } from "../../bindings";
import type { Api, SyncApi } from "../../lib/api";
import type { ShareLink, Space, SyncStatus } from "../../lib/types";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, snapshot } from "../../test/fixtures";
import { pickOption } from "../../test/select";
import ShareLinkDialog from "./ShareLinkDialog";

const DAY = 86_400_000;
/** The server's links, what was asked of it, and the links it was asked to make. */
let links: ShareLink[] = [];
let calls: string[] = [];
let sent: NewShareLink[] = [];

function status(joined: boolean): SyncStatus {
  return {
    configured: joined,
    url: "https://tasks.example.org",
    device_name: "laptop",
    auth: "oidc",
    signed_in: joined,
    server_empty: false,
    joined,
    syncing: false,
    last_sync_at: null,
    last_error: null,
    last_pushed: 0,
    last_pulled: 0,
    clock_offset_ms: 0,
    clock_warning: false,
    pending: 0,
  };
}

/** `on`: the space the board is in. The other space's connection is the opposite. */
function renderDialog(joined: boolean, on: Space = "personal") {
  const notUsed = async (): Promise<never> => {
    throw new Error("not used");
  };
  const sync: SyncApi = {
    status: async (space) => status(space === on ? joined : !joined),
    connect: notUsed,
    setToken: notUsed,
    signIn: notUsed,
    join: notUsed,
    syncNow: notUsed,
    disconnect: notUsed,
    onChanged: async () => () => {},
    shareLinks: async (boardId) => {
      calls.push(`links ${boardId}`);
      const mine = links.filter((l) => l.board_id === boardId);
      return { links: mine.map((link) => ({ space: on, link })), errors: [] };
    },
    createShareLink: async (link) => {
      sent.push(link);
      const n = sent.length;
      const row: ShareLink = {
        id: `l${n}`,
        board_id: link.board_id,
        mode: link.mode,
        created_by: "laptop",
        created_at: Date.now(),
        expires_at: link.expires_at ?? null,
        last_used_at: null,
      };
      links = [row, ...links];
      return { link: row, token: `tms_${n}`, url: `https://tasks.example.org/b/#tms_${n}` };
    },
    revokeShareLink: async (space, id) => {
      calls.push(`revoke ${space} ${id}`);
      links = links.filter((l) => l.id !== id);
      return null;
    },
  };
  const api: Api = {
    snapshot: async () => snapshot(),
    execute: notUsed,
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text) => fakeParse(text),
    onChanged: async () => () => {},
    sync,
  };
  const onClose = vi.fn();
  const store = createTaskStore(api);
  if (on === "team") store.setState({ teamIds: { b1: true } });
  render(
    <StoreProvider store={store} api={api}>
      <ShareLinkDialog boardId="b1" title="Plan" onClose={onClose} />
    </StoreProvider>,
  );
  return onClose;
}

beforeEach(() => {
  links = [];
  calls = [];
  sent = [];
});

afterEach(cleanup);

describe("share by link", () => {
  it("makes an edit link for a day, shows its address once and lists it", async () => {
    renderDialog(true);
    expect(await screen.findByText("None yet.")).toBeTruthy();
    await pickOption("Link", "Can edit");
    await pickOption("Lasts", "For a day");
    const before = Date.now();
    fireEvent.click(screen.getByRole("button", { name: "Make link" }));

    const field = (await screen.findByLabelText("New edit link")) as HTMLInputElement;
    expect(field.value).toBe("https://tasks.example.org/b/#tms_1");
    expect(screen.getByText(/shown only this once/)).toBeTruthy();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.board_id).toBe("b1");
    expect(sent[0]?.mode).toBe("edit");
    expect(sent[0]?.expires_at).toBeGreaterThanOrEqual(before + DAY);
    expect(await screen.findByText(/expires in 24 h/)).toBeTruthy();
  });

  it("uses the team's server for a team board, whatever one's own tasks do", async () => {
    renderDialog(true, "team");
    expect(await screen.findByText("None yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Make link" }));
    await screen.findByText(/expires in/);
    fireEvent.click(screen.getByRole("button", { name: "Revoke…" }));
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(calls).toContain("revoke team l1"));
    cleanup();
    renderDialog(false, "team");
    expect(await screen.findByText(/made on the team's server/)).toBeTruthy();
  });

  it("revokes one of the board's links after asking", async () => {
    links = [
      {
        id: "old",
        board_id: "b1",
        mode: "view",
        created_by: "phone",
        created_at: Date.now() - 60_000,
        expires_at: null,
        last_used_at: null,
      },
    ];
    renderDialog(true);
    expect(await screen.findByText("View link")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Revoke…" }));
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    expect(await screen.findByText("None yet.")).toBeTruthy();
    expect(calls).toContain("revoke personal old");
  });

  it("asks to connect a sync server first", async () => {
    renderDialog(false);
    expect(await screen.findByText(/Connect to one in Settings → Sync first/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Make link" })).toBeNull();
    expect(calls).toEqual([]);
  });
});
