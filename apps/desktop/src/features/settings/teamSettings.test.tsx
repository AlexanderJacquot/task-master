// @vitest-environment jsdom
// Settings → Team (ADR 048) over a small fake server.
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api, TeamAdminApi } from "../../lib/api";
import type { MemberRole, SyncStatus, TeamInvite, TeamPerson } from "../../lib/types";
import { createAppRouter } from "../../router";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, snapshot } from "../../test/fixtures";

const NOW = Date.now();
const device = (name: string, this_device = false) => ({
  name,
  created_at: NOW,
  last_used_at: NOW,
  this_device,
});

function fakeTeam() {
  let people: TeamPerson[] = [
    { id: "a", name: "Ada", role: "admin", created_at: 1, devices: [device("Ada@Mac", true)] },
    { id: "b", name: "Bob", role: "member", created_at: 2, devices: [device("Bob@PC")] },
  ];
  let invites: TeamInvite[] = [];
  const calls: string[] = [];
  const never = async (): Promise<never> => {
    throw new Error("not used");
  };
  const api: TeamAdminApi = {
    previewInvite: never,
    joinTeam: never,
    leaveTeam: never,
    inviteOwnDevice: async () => ({
      invite: {} as TeamInvite,
      token: "tmi_dev",
      url: "https://t.example/join/#tmi_dev",
    }),
    people: async () => people,
    changePerson: async (id, change) => {
      calls.push(`change ${id} ${JSON.stringify(change)}`);
      people = people.map((p) => (p.id === id ? ({ ...p, ...change } as TeamPerson) : p));
      return people.find((p) => p.id === id) as TeamPerson;
    },
    removePerson: async (id) => {
      calls.push(`remove ${id}`);
      people = people.filter((p) => p.id !== id);
      return null;
    },
    revokeDevice: async (id, name) => {
      calls.push(`sign out ${id} ${name}`);
      people = people.map((p) => ({ ...p, devices: p.devices.filter((d) => d.name !== name) }));
      return null;
    },
    invites: async () => invites,
    createInvite: async (input) => {
      if (people.some((p) => p.name === input.name)) {
        throw new Error(`there is already someone named "${input.name}"`);
      }
      calls.push(`invite ${input.name} ${input.role}`);
      const { name, role, expires_at } = input;
      const invite = {
        id: "i1",
        name,
        role,
        expires_at,
        invited_by: "Ada",
        created_at: NOW,
        user_id: null,
      };
      invites = [...invites, invite];
      return { invite, token: "tmi_1", url: "https://t.example/join/#tmi_1" };
    },
    revokeInvite: async (id) => {
      calls.push(`revoke ${id}`);
      invites = invites.filter((i) => i.id !== id);
      return null;
    },
  };
  return { api, calls };
}

const NOWHERE: SyncStatus = {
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
/** Signed in to the team's server with an invite: its first round is about to start. */
const INVITED: SyncStatus = {
  ...NOWHERE,
  configured: true,
  url: "https://t.example",
  device_name: "Laptop",
  auth: "token",
  signed_in: true,
  joined: true,
  server_team: "Platform",
};

interface Setup {
  /** The team's connection before anything is done. */
  start?: SyncStatus;
  /** The one of their own tasks; none by default. */
  own?: Partial<SyncStatus>;
  tab?: "team" | "sync";
  team?: Partial<TeamAdminApi>;
  /** Bob's role. */
  bob?: MemberRole;
}

async function renderAs(role: MemberRole | null, { start, own, tab, team: more, bob }: Setup = {}) {
  const { api: fake, calls } = fakeTeam();
  const team = { ...fake, ...more };
  let status: SyncStatus = start ?? {
    ...NOWHERE,
    ...(role && {
      ...INVITED,
      last_sync_at: NOW,
      team: { name: "Platform", me: { id: "a", name: "Ada", role } },
    }),
  };
  const person = (id: string, name: string, r: MemberRole) => ({
    id,
    name,
    role: r,
    color: null,
    picture: null,
    created_at: 0,
    updated_at: 0,
    deleted_at: null,
  });
  const api = {
    snapshot: async () => snapshot(),
    teamSnapshot: async () =>
      role &&
      snapshot({ members: [person("a", "Ada", role), person("b", "Bob", bob ?? "member")] }),
    teamNotices: async () => [],
    execute: async () => {
      throw new Error("not used");
    },
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text: string) => fakeParse(text),
    onChanged: async () => () => {},
    sync: {
      status: async (space: string) => (space === "team" ? status : { ...NOWHERE, ...own }),
      connect: async (space: string, url: string) => {
        calls.push(`connect ${space} ${url}`);
        status = { ...INVITED, url, signed_in: false, joined: false };
        return status;
      },
      disconnect: async (space: string) => {
        calls.push(`disconnect ${space}`);
        status = NOWHERE;
        return status;
      },
      shareLinks: async () => ({ links: [], errors: [] }),
      setMemberPicture: async () => person("a", "Ada", role ?? "member"),
      onChanged: async () => () => {},
      team,
    },
  } as unknown as Api;
  const store = createTaskStore(api);
  await store.getState().hydrate();
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [`/settings#${tab ?? "team"}`] }),
  );
  render(
    <StoreProvider store={store} api={api}>
      <RouterProvider router={router} />
    </StoreProvider>,
  );
  const heading = tab === "sync" ? "Sync" : role ? "Platform" : "Team";
  await screen.findByRole("heading", { name: heading });
  return calls;
}

afterEach(cleanup);

describe("team settings", () => {
  it("lets an admin invite someone, once the name is free, and take it back", async () => {
    const calls = await renderAs("admin");
    const name = await screen.findByLabelText("Their name");
    fireEvent.change(name, { target: { value: "Bob" } });
    fireEvent.click(screen.getByRole("button", { name: "Make invite link" }));
    expect((await screen.findByRole("alert")).textContent).toContain("already someone named");

    fireEvent.change(name, { target: { value: "Cy" } });
    fireEvent.click(screen.getByRole("button", { name: "Make invite link" }));
    const link = (await screen.findByLabelText("Invite link for Cy")) as HTMLInputElement;
    expect(link.value).toBe("https://t.example/join/#tmi_1");
    expect(screen.queryByRole("alert")).toBeNull();
    const open = screen.getByRole("list", { name: "Open invites" });
    expect(open.textContent).toContain("expires in 7 days");

    fireEvent.click(within(open).getByRole("button", { name: "Revoke the invite of Cy" }));
    expect(calls).toEqual(["invite Cy member"]);
    fireEvent.click(within(open).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(screen.queryByLabelText("Invite link for Cy")).toBeNull());
    expect(calls).toEqual(["invite Cy member", "revoke i1"]);
  });

  it("keeps the only admin, and removes others after asking", async () => {
    const calls = await renderAs("admin");
    const people = await screen.findByRole("list", { name: "People" });
    expect(within(people).getByLabelText("Role of Ada").matches(":disabled")).toBe(true);
    expect(within(people).getByLabelText("Role of Bob").matches(":disabled")).toBe(false);
    expect(within(people).queryByRole("button", { name: "Remove Ada" })).toBeNull();

    // Bob's device goes, then Bob. This device cannot sign itself out from here.
    const [mine, bobs] = within(people).getAllByRole("button", { name: /1 device/ });
    fireEvent.click(mine as HTMLElement);
    fireEvent.click(bobs as HTMLElement);
    expect(within(people).queryByRole("button", { name: "Sign out Ada@Mac" })).toBeNull();
    fireEvent.click(within(people).getByRole("button", { name: "Sign out Bob@PC" }));
    fireEvent.click(within(people).getByRole("button", { name: "Sign it out" }));
    expect(await within(people).findByText(/cannot reach the team/)).toBeTruthy();
    fireEvent.click(within(people).getByRole("button", { name: "Remove Bob" }));
    expect(calls).toEqual(["sign out b Bob@PC"]);
    fireEvent.click(within(people).getByRole("button", { name: "Remove Bob" }));
    await waitFor(() => expect(within(people).queryByText("Bob")).toBeNull());
    expect(calls).toEqual(["sign out b Bob@PC", "remove b"]);
  });

  it("shows others who is there, and lets them add a device of theirs", async () => {
    await renderAs("viewer");
    const people = screen.getByRole("list", { name: "People" });
    expect(people.textContent).toContain("Bob");
    expect(within(people).queryByRole("button")).toBeNull();
    expect(screen.queryByLabelText("Their name")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Make a device link" }));
    const link = (await screen.findByLabelText("Device link")) as HTMLInputElement;
    expect(link.value).toContain("/join/#tmi_dev");
  });

  it("joins with an invite link in one go, whatever their own tasks sync with", async () => {
    const joins: string[] = [];
    const calls = await renderAs(null, {
      own: { configured: true, url: "https://home.example", joined: true, last_sync_at: NOW },
      team: {
        previewInvite: async (link) => {
          if (!link.includes("#tmi_")) throw new Error("this is not an invite link");
          return {
            server: "https://t.example",
            device_name: "Laptop",
            invite: {
              team: "Platform",
              invited_by: "Ada",
              name: "Cy",
              role: "viewer",
              expires_at: NOW + 86_400_000,
              for_device: false,
            },
          };
        },
        joinTeam: async (link, device) => {
          joins.push(`${link} ${device}`);
          return INVITED;
        },
      },
    });
    const field = await screen.findByLabelText("Invite link");
    fireEvent.change(field, { target: { value: "https://t.example" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect((await screen.findByRole("alert")).textContent).toContain("not an invite link");

    const link = "https://t.example/join/#tmi_1";
    fireEvent.change(field, { target: { value: link } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const form = await screen.findByRole("form", { name: "Join the team" });
    expect(form.textContent).toContain("Ada invites you to Platform as Cy");
    expect(form.textContent).toContain("reads everything and comments");
    expect(form.textContent).toContain("you stay until you leave");
    expect(form.textContent).toContain("none of them go to the team or its server");
    expect(joins).toEqual([]);
    fireEvent.change(screen.getByLabelText("This device"), { target: { value: "Cy's Mac" } });
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(await screen.findByText(/first sync starts/)).toBeTruthy();
    expect(joins).toEqual([`${link} Cy's Mac`]);
    expect(calls).toEqual([]);
  });

  it("takes the team server's address, then a token", async () => {
    const calls = await renderAs(null);
    const field = await screen.findByLabelText("Or its address");
    fireEvent.change(field, { target: { value: "https://t.example" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByLabelText("Token")).toBeTruthy();
    expect(screen.getByText("Platform")).toBeTruthy();
    expect(calls).toEqual(["connect team https://t.example"]);
  });

  it("says when this device is off the team, and where unsent changes were kept", async () => {
    const notice = "You are no longer on the team: a copy is in /data/backups/team-unsent-1.sqlite";
    const calls = await renderAs(null, {
      start: { ...INVITED, last_sync_at: NOW, last_error: notice, notice },
    });
    expect(await screen.findByText(/you left it or were removed/)).toBeTruthy();
    expect(screen.getAllByText(/team-unsent-1/)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect from it" }));
    expect(await screen.findByLabelText("Invite link")).toBeTruthy();
    expect(calls).toEqual(["disconnect team"]);
  });

  it("lets this device sign in again when its token is gone", async () => {
    const team = { name: "Platform", me: { id: "a", name: "Ada", role: "member" as const } };
    await renderAs("member", { start: { ...INVITED, signed_in: false, team } });
    expect(await screen.findByLabelText("Token")).toBeTruthy();
    cleanup();
    await renderAs("member");
    expect(screen.queryByLabelText("Token")).toBeNull();
  });

  it("warns before leaving when their own tasks sync with the same server", async () => {
    const own = { configured: true, url: "https://t.example", joined: true };
    await renderAs("member", { bob: "admin", own });
    fireEvent.click(await screen.findByRole("button", { name: "Leave the team…" }));
    expect((await screen.findByRole("alert")).textContent).toContain("will no longer");
    cleanup();
    await renderAs("member", { bob: "admin", own: { ...own, url: "https://home.example" } });
    fireEvent.click(await screen.findByRole("button", { name: "Leave the team…" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("lets anyone leave, after asking, and shows their picture", async () => {
    let left = 0;
    await renderAs("viewer", {
      bob: "admin",
      team: {
        leaveTeam: async () => {
          left++;
          return NOWHERE;
        },
      },
    });
    expect(screen.getByRole("button", { name: "Add a picture…" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Leave the team…" }));
    expect(left).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Leave the team" }));
    await waitFor(() => expect(left).toBe(1));
  });

  it("keeps the only admin until there is another", async () => {
    await renderAs("admin");
    expect(screen.getByText(/only admin: to leave/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Leave the team…" })).toBeNull();
    cleanup();
    await renderAs("admin", { bob: "admin" });
    expect(screen.getByRole("button", { name: "Leave the team…" })).toBeTruthy();
  });

  it("leaves the team's address and picture out of Settings → Sync", async () => {
    const own = { configured: true, url: "https://home.example", auth: "token" as const };
    await renderAs("member", { tab: "sync", own: { ...own, signed_in: true, joined: true } });
    expect(await screen.findByText("https://home.example")).toBeTruthy();
    expect(screen.queryByText("https://t.example")).toBeNull();
    expect(screen.queryByRole("button", { name: /picture/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
  });
});
