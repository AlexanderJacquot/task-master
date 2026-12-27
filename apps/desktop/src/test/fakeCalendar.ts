import type { CalendarApi } from "../lib/api";
import type { CalendarEvent, CalendarFeedLink, CalendarStatus, EventRange } from "../lib/types";

/** A calendar connection for component tests: records calls, serves fixed events. */
export function fakeCalendar(initial: Partial<CalendarStatus> = {}, events: CalendarEvent[] = []) {
  const calls: string[] = [];
  const ranges: EventRange[] = [];
  const inferProvider = (s: Partial<CalendarStatus>): CalendarStatus["provider"] => {
    if (s.provider) return s.provider;
    if (s.outlook) return "outlook_com";
    if (s.caldav) return "caldav";
    if (s.connected) return "google";
    return "none";
  };
  const inferAccount = (s: Partial<CalendarStatus>): string | null => {
    if (s.account_label !== undefined) return s.account_label;
    if (s.outlook) return s.outlook;
    if (s.caldav) return s.caldav.username;
    if (s.connected) return s.sources?.find((src) => src.primary)?.id ?? null;
    return null;
  };
  const inferRunnerState = (s: Partial<CalendarStatus>): CalendarStatus["runner_state"] => {
    if (s.runner_state) return s.runner_state;
    if (s.runner === "server") return s.can_set_runner === false ? "paused_no_server" : "server";
    if (s.outlook) return "local_only";
    if (s.can_set_runner) return "this_device";
    return "local_only";
  };
  let status: CalendarStatus = {
    configured: false,
    provider: inferProvider(initial),
    account_label: inferAccount(initial),
    runner: "this_device",
    runner_state: inferRunnerState(initial),
    server_host: initial.can_set_runner ? "tasks.example.org" : null,
    google_builtin: false,
    can_set_runner: false,
    client_id: "",
    connected: false,
    syncing: false,
    last_sync_at: null,
    last_error: null,
    last_report: null,
    sources: [],
    outlook_available: false,
    outlook: null,
    caldav: null,
    ics_feeds: [],
    ...initial,
  };
  let outboundFeeds: CalendarFeedLink[] = [];
  let feedCounter = 0;
  let listener: ((s: CalendarStatus) => void) | null = null;
  const api: CalendarApi = {
    status: async () => status,
    setRunner: async (runner) => {
      calls.push(`runner ${runner}`);
      const runner_state =
        runner === "server" ? "server" : status.server_host ? "this_device" : "local_only";
      status = { ...status, runner, runner_state };
      return status;
    },
    connect: async (clientId, secret) => {
      calls.push(`connect ${clientId} ${secret}`);
      status = {
        ...status,
        configured: true,
        provider: "google",
        account_label: status.sources.find((s) => s.primary)?.id ?? null,
        client_id: clientId,
        connected: true,
        runner: "this_device",
        runner_state: status.server_host ? "this_device" : "local_only",
        can_set_runner: Boolean(status.server_host),
      };
      return status;
    },
    disconnect: async () => {
      calls.push("disconnect");
      status = {
        ...status,
        provider: "none",
        account_label: null,
        connected: false,
        runner: "this_device",
        runner_state: status.server_host ? "this_device" : "local_only",
        can_set_runner: false,
        sources: [],
      };
      return status;
    },
    connectOutlook: async () => {
      calls.push("connect outlook");
      status = {
        ...status,
        configured: true,
        provider: "outlook_com",
        account_label: "me@company.example",
        connected: true,
        runner: "this_device",
        runner_state: "local_only",
        can_set_runner: false,
        outlook: "me@company.example",
      };
      return status;
    },
    disconnectOutlook: async () => {
      calls.push("disconnect outlook");
      status = {
        ...status,
        configured: false,
        provider: "none",
        account_label: null,
        connected: false,
        outlook: null,
        sources: [],
      };
      return status;
    },
    connectCaldav: async (serverUrl, username, password) => {
      calls.push(`connect caldav ${serverUrl} ${username} ${password}`);
      if (password === "wrong")
        throw new Error("the calendar server refused the user name or password");
      status = {
        ...status,
        configured: true,
        provider: "caldav",
        account_label: username,
        connected: true,
        runner: "this_device",
        runner_state: status.server_host ? "this_device" : "local_only",
        can_set_runner: Boolean(status.server_host),
        caldav: { server_url: serverUrl, username },
      };
      return status;
    },
    disconnectCaldav: async () => {
      calls.push("disconnect caldav");
      status = {
        ...status,
        configured: false,
        provider: "none",
        account_label: null,
        connected: false,
        runner: "this_device",
        runner_state: status.server_host ? "this_device" : "local_only",
        can_set_runner: false,
        caldav: null,
        sources: [],
      };
      return status;
    },
    addIcsFeed: async (input) => {
      calls.push(`add ics ${input.url} ${input.name ?? ""}`);
      if (input.url.includes("invalid")) {
        throw new Error("not a valid calendar URL");
      }
      feedCounter += 1;
      const id = `ics-${feedCounter}`;
      const normalized = input.url.replace(/^webcals?:\/\//i, "https://");
      let host = normalized;
      try {
        const u = new URL(normalized);
        host = `${u.protocol}//${u.host}/…`;
      } catch {
        // keep as is
      }
      status = {
        ...status,
        ics_feeds: [
          ...status.ics_feeds,
          {
            id,
            name: input.name?.trim() || "French Holidays",
            url_display: host,
            color: input.color ?? null,
            shown: true,
            synced_at: Date.now(),
            last_error: null,
          },
        ],
      };
      return status;
    },
    updateIcsFeed: async (id, update) => {
      calls.push(`update ics ${id} ${JSON.stringify(update)}`);
      status = {
        ...status,
        ics_feeds: status.ics_feeds.map((f) =>
          f.id === id
            ? {
                ...f,
                name: update.name ?? f.name,
                color: update.color !== undefined ? update.color : f.color,
                shown: update.shown ?? f.shown,
              }
            : f,
        ),
      };
      return status;
    },
    removeIcsFeed: async (id) => {
      calls.push(`remove ics ${id}`);
      status = {
        ...status,
        ics_feeds: status.ics_feeds.filter((f) => f.id !== id),
      };
      return status;
    },
    calendarFeeds: async () => outboundFeeds,
    createCalendarFeed: async (label, privateTitles) => {
      calls.push(`create feed ${label} ${privateTitles}`);
      feedCounter += 1;
      const token = `tmc_testtoken${feedCounter}`;
      const link: CalendarFeedLink = {
        id: `feed-${feedCounter}`,
        label: label.trim() || "Calendar feed",
        private_titles: privateTitles,
        created_by: "laptop",
        created_at: Date.now(),
        last_used_at: null,
      };
      outboundFeeds = [link, ...outboundFeeds];
      return {
        link,
        token,
        url: `https://${status.server_host ?? "tasks.example.org"}/calendar/feed/${token}.ics`,
      };
    },
    revokeCalendarFeed: async (id) => {
      calls.push(`revoke feed ${id}`);
      outboundFeeds = outboundFeeds.filter((f) => f.id !== id);
    },
    openInOutlook: async (eventId) => {
      calls.push(`open ${eventId}`);
    },
    setShown: async (id, shown) => {
      calls.push(`shown ${id} ${shown}`);
      status = {
        ...status,
        sources: status.sources.map((s) => (s.id === id ? { ...s, shown } : s)),
      };
      return status;
    },
    syncNow: async () => {
      calls.push("sync");
      return status;
    },
    events: async (range) => {
      ranges.push(range);
      return events;
    },
    onSynced: async (handler) => {
      listener = handler;
      return () => {
        listener = null;
      };
    },
  };
  return {
    api,
    calls,
    ranges,
    /** Simulates the shell's "calendar synced" event. */
    synced(next: Partial<CalendarStatus>) {
      status = { ...status, ...next };
      listener?.(status);
    },
  };
}
