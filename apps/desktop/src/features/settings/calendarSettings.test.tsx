// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeCalendar } from "../../test/fakeCalendar";
import { fakeParse, snapshot } from "../../test/fixtures";
import { CalendarSettings } from "./CalendarSettings";

function renderWith(calendar: ReturnType<typeof fakeCalendar>) {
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
    calendar: calendar.api,
  };
  render(
    <StoreProvider store={createTaskStore(api)} api={api}>
      <CalendarSettings />
    </StoreProvider>,
  );
}

afterEach(cleanup);

describe("calendar settings", () => {
  it("supports 1-click Google connect when built-in OAuth is compiled in, with Advanced collapsed", async () => {
    const calendar = fakeCalendar({ google_builtin: true });
    renderWith(calendar);
    const connect = (await screen.findByRole("button", {
      name: "Connect Google Calendar",
    })) as HTMLButtonElement;
    expect(connect.disabled).toBe(false);
    expect(screen.queryByLabelText("Client ID")).toBeNull();
    fireEvent.click(connect);
    await waitFor(() => expect(calendar.calls).toEqual(["connect  "]));
    expect(await screen.findByRole("button", { name: "Disconnect" })).toBeTruthy();
  });

  it("lets users expand Advanced to connect with their own Google OAuth client", async () => {
    const calendar = fakeCalendar({ google_builtin: true });
    renderWith(calendar);
    fireEvent.click(
      await screen.findByRole("button", {
        name: /Advanced: use your own Google Cloud OAuth client/,
      }),
    );
    const connect = screen.getByRole("button", {
      name: "Connect Google Calendar",
    }) as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Client ID"), {
      target: { value: "123.apps.googleusercontent.com" },
    });
    fireEvent.change(screen.getByLabelText("Client secret"), { target: { value: "s3cret" } });
    fireEvent.click(connect);
    await waitFor(() =>
      expect(calendar.calls).toEqual(["connect 123.apps.googleusercontent.com s3cret"]),
    );
  });

  it("falls back to custom Google OAuth inputs when built-in OAuth is absent", async () => {
    const calendar = fakeCalendar({ google_builtin: false });
    renderWith(calendar);
    const connect = (await screen.findByRole("button", {
      name: "Connect Google Calendar",
    })) as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Client ID"), {
      target: { value: "123.apps.googleusercontent.com" },
    });
    fireEvent.change(screen.getByLabelText("Client secret"), { target: { value: "s3cret" } });
    fireEvent.click(connect);
    await waitFor(() =>
      expect(calendar.calls).toEqual(["connect 123.apps.googleusercontent.com s3cret"]),
    );
    expect(await screen.findByRole("button", { name: "Disconnect" })).toBeTruthy();
  });

  it("shows Google account email, splits write target vs read-only calendars, syncs and disconnects", async () => {
    const calendar = fakeCalendar({
      configured: true,
      connected: true,
      provider: "google",
      account_label: "alex@gmail.com",
      last_sync_at: Date.now() - 60_000,
      last_report: { created: 2, updated: 0, deleted: 0, pulled: 1, events: 5, hidden: 0 },
      sources: [
        {
          id: "tm",
          name: "task-master",
          color: null,
          primary: false,
          target: true,
          shown: false,
          synced_at: 1,
        },
        {
          id: "alex@gmail.com",
          name: "Alex",
          color: "#0b8043",
          primary: true,
          target: false,
          shown: true,
          synced_at: 1,
        },
        {
          id: "work",
          name: "Work",
          color: null,
          primary: false,
          target: false,
          shown: false,
          synced_at: null,
        },
      ],
    });
    renderWith(calendar);
    expect(await screen.findByText("Google Calendar")).toBeTruthy();
    expect(screen.getByText("alex@gmail.com")).toBeTruthy();
    expect(screen.getByText(/Last synced 1 min ago/)).toBeTruthy();
    expect(screen.getByText(/2 added/)).toBeTruthy();
    expect(screen.getByText("Write target (2-way sync)")).toBeTruthy();
    expect(screen.getByText("Shown in Calendar view (read-only)")).toBeTruthy();
    expect(
      screen.getByText("receives your time blocks, day plans, due dates and meetings"),
    ).toBeTruthy();

    const work = screen.getByRole("checkbox", { name: /Work/ }) as HTMLInputElement;
    expect(work.checked).toBe(false);
    fireEvent.click(work);
    await waitFor(() => expect(calendar.calls).toContain("shown work true"));
    await waitFor(() =>
      expect((screen.getByRole("checkbox", { name: /Work/ }) as HTMLInputElement).checked).toBe(
        true,
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect(calendar.calls).toContain("sync"));
    act(() => calendar.synced({ last_error: "calendar sign-in needed: invalid_grant" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(within(screen.getByRole("alert")).getByText(/invalid_grant/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(await screen.findByRole("button", { name: "Connect Google Calendar" })).toBeTruthy();
    expect(calendar.calls).toEqual(["shown work true", "sync", "disconnect"]);
  });

  it("moves Calendar to the named Sync server, allows 1-step Disconnect from Server, and moves back", async () => {
    const calendar = fakeCalendar({
      configured: true,
      connected: true,
      provider: "google",
      account_label: "alex@gmail.com",
      can_set_runner: true,
      server_host: "tasks.solarnexus.space",
    });
    renderWith(calendar);
    fireEvent.click(
      await screen.findByRole("button", { name: "Sync server (tasks.solarnexus.space)" }),
    );
    await waitFor(() => expect(calendar.calls).toEqual(["runner server"]));

    // Move back to This device works too.
    fireEvent.click(screen.getByRole("button", { name: "This device" }));
    await waitFor(() => expect(calendar.calls).toEqual(["runner server", "runner this_device"]));

    // Move back to Server and disconnect in one gated step without moving back first.
    fireEvent.click(screen.getByRole("button", { name: "Sync server (tasks.solarnexus.space)" }));
    await waitFor(() =>
      expect(calendar.calls).toEqual(["runner server", "runner this_device", "runner server"]),
    );
    const ask = await screen.findByRole("button", { name: "Disconnect…" });
    expect((ask as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(ask);
    expect(
      screen.getByText(/Stop syncing Google Calendar on tasks\.solarnexus\.space and disconnect\?/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop & disconnect" }));
    await waitFor(() =>
      expect(calendar.calls).toEqual([
        "runner server",
        "runner this_device",
        "runner server",
        "disconnect",
      ]),
    );
    expect(await screen.findByRole("button", { name: "Connect Google Calendar" })).toBeTruthy();
  });

  it("shows the paused state after disconnecting from Sync Server with working Resume and Disconnect", async () => {
    const calendar = fakeCalendar({
      configured: true,
      connected: true,
      provider: "caldav",
      account_label: "me@icloud.com",
      caldav: { server_url: "https://caldav.icloud.com", username: "me@icloud.com" },
      runner: "server",
      runner_state: "paused_no_server",
      can_set_runner: false,
      server_host: null,
    });
    renderWith(calendar);
    expect(await screen.findByText("Calendar sync is paused")).toBeTruthy();
    expect(screen.getByText(/iCloud · me@icloud\.com/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Resume on this device" }));
    await waitFor(() => expect(calendar.calls).toEqual(["runner this_device"]));
    expect(await screen.findByText("Where sync runs")).toBeTruthy();
  });

  it("surfaces an active lease on another desktop above the provider cards", async () => {
    const calendar = fakeCalendar({
      connected: false,
      runner_state: "other_device",
      server_host: "tasks.solarnexus.space",
    });
    renderWith(calendar);
    expect(
      await screen.findByText(/Calendar sync is currently running on another device/),
    ).toBeTruthy();
  });

  it("connects classic Outlook on Windows and disconnects it", async () => {
    const calendar = fakeCalendar({ outlook_available: true });
    renderWith(calendar);
    fireEvent.click(await screen.findByRole("button", { name: /Outlook & M365/ }));
    fireEvent.click(screen.getByRole("button", { name: "Connect Outlook" }));
    await waitFor(() => expect(calendar.calls).toEqual(["connect outlook"]));
    expect(await screen.findByText("Outlook")).toBeTruthy();
    expect(screen.getByText("me@company.example")).toBeTruthy();
    expect(screen.getByText(/This Windows PC only/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(calendar.calls).toEqual(["connect outlook", "disconnect outlook"]));
    expect(await screen.findByRole("button", { name: "Connect Outlook" })).toBeTruthy();
  });

  it("offers Classic Outlook connect only where Outlook can be reached", async () => {
    renderWith(fakeCalendar());
    fireEvent.click(await screen.findByRole("button", { name: /Outlook & M365/ }));
    expect(screen.queryByRole("button", { name: "Connect Outlook" })).toBeNull();
    expect(screen.getByText(/Classic Outlook sync is available on Windows/)).toBeTruthy();
  });

  it("connects iCloud with an app password and disconnects it", async () => {
    const calendar = fakeCalendar();
    renderWith(calendar);
    fireEvent.click(await screen.findByRole("button", { name: /Apple iCloud & CalDAV/ }));
    const connect = screen.getByRole("button", { name: "Connect iCloud" }) as HTMLButtonElement;
    expect((screen.getByLabelText("Server") as HTMLInputElement).value).toBe(
      "https://caldav.icloud.com",
    );
    expect(connect.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("User name"), { target: { value: "me@icloud.com" } });
    fireEvent.change(screen.getByLabelText("App password"), {
      target: { value: "abcd-efgh-ijkl-mnop" },
    });
    fireEvent.click(connect);
    await waitFor(() =>
      expect(calendar.calls).toEqual([
        "connect caldav https://caldav.icloud.com me@icloud.com abcd-efgh-ijkl-mnop",
      ]),
    );
    expect(await screen.findByText("iCloud")).toBeTruthy();
    expect(screen.getByText("me@icloud.com")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(calendar.calls).toContain("disconnect caldav"));
    expect(await screen.findByRole("button", { name: "Connect iCloud" })).toBeTruthy();
  });

  it("fills Fastmail's server, asks for Nextcloud's, and shows a refused sign-in", async () => {
    const calendar = fakeCalendar();
    renderWith(calendar);
    fireEvent.click(await screen.findByRole("button", { name: /Apple iCloud & CalDAV/ }));
    fireEvent.click(screen.getByLabelText("Fastmail"));
    expect((screen.getByLabelText("Server") as HTMLInputElement).value).toBe(
      "https://caldav.fastmail.com",
    );
    fireEvent.click(screen.getByLabelText("Nextcloud"));
    expect((screen.getByLabelText("Server") as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("Server"), {
      target: { value: "https://cloud.example.org/remote.php/dav" },
    });
    fireEvent.change(screen.getByLabelText("User name"), { target: { value: "alice" } });
    fireEvent.change(screen.getByLabelText("App password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect Nextcloud" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/refused the user name or password/);
    expect(screen.getByRole("button", { name: "Connect Nextcloud" })).toBeTruthy();
  });

  it("subscribes to, toggles, renames and removes read-only .ics feeds without a 2-way account", async () => {
    const calendar = fakeCalendar();
    renderWith(calendar);
    expect(await screen.findByText("Subscribed iCalendar (.ics) feeds")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "+ Add .ics feed" }));
    fireEvent.change(screen.getByLabelText("Feed URL"), {
      target: { value: "https://example.org/invalid.ics" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add feed" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/not a valid calendar URL/);

    fireEvent.change(screen.getByLabelText("Feed URL"), {
      target: { value: "webcal://holidays.example.org/fr.ics" },
    });
    fireEvent.change(screen.getByLabelText("Feed name"), {
      target: { value: "Holidays" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add feed" }));

    await waitFor(() =>
      expect(calendar.calls).toContain("add ics webcal://holidays.example.org/fr.ics Holidays"),
    );
    const toggle = (await screen.findByRole("checkbox", {
      name: "Show Holidays",
    })) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(
        (screen.getByRole("checkbox", { name: "Show Holidays" }) as HTMLInputElement).checked,
      ).toBe(false),
    );

    fireEvent.click(screen.getByRole("button", { name: "Holidays" }));
    const rename = screen.getByLabelText("Rename feed");
    fireEvent.change(rename, { target: { value: "FR Holidays" } });
    fireEvent.keyDown(rename, { key: "Enter" });
    expect(await screen.findByRole("button", { name: "FR Holidays" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove FR Holidays" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "FR Holidays" })).toBeNull());
  });

  it("creates, displays once, and revokes outbound private .ics feed links on the sync server", async () => {
    const calendar = fakeCalendar({ server_host: "tasks.solarnexus.space" });
    renderWith(calendar);
    expect(await screen.findByText("Publish to other calendar apps (.ics)")).toBeTruthy();
    expect(screen.getByText("tasks.solarnexus.space")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Create private .ics link…" }));
    fireEvent.change(screen.getByLabelText("Feed link label"), {
      target: { value: "Proton Calendar" },
    });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /Hide task titles/,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Create link" }));

    await waitFor(() => expect(calendar.calls).toContain("create feed Proton Calendar true"));
    const urlInput = (await screen.findByLabelText("Private .ics feed URL")) as HTMLInputElement;
    expect(urlInput.value).toMatch(
      /^https:\/\/tasks\.solarnexus\.space\/calendar\/feed\/tmc_.*\.ics$/,
    );
    expect(screen.getByRole("button", { name: "Copy webcal:// link" })).toBeTruthy();
    expect(screen.getByText("Proton Calendar")).toBeTruthy();
    expect(screen.getByText("Titles hidden")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Revoke Proton Calendar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
    await waitFor(() =>
      expect(calendar.calls.some((c) => c.startsWith("revoke feed "))).toBe(true),
    );
    expect(screen.queryByText("Proton Calendar")).toBeNull();
  });
});
