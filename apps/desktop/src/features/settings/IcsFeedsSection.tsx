// Additive iCalendar (.ics) subsections in Settings → Calendar:
// 1. Subscribed read-only .ics / webcal:// feeds (always available, with or without a 2-way account)
// 2. Outbound private .ics subscription links hosted by the personal sync server

import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { AskButton } from "../../components/AskButton";
import { OneTimeLink } from "../../components/OneTimeLink";
import { Button, cx, Dot, FOCUS, INPUT } from "../../components/ui";
import { formatAgo } from "../../lib/dates";
import type {
  CalendarFeedLink,
  CalendarStatus,
  IcsFeedStatus,
  IssuedCalendarFeedLink,
} from "../../lib/types";
import { useApi } from "../../store/context";

const FEED_COLORS = ["#2f9e44", "#1971c2", "#e8590c", "#9c36b5", "#c92a2a", "#0c8599", "#e67700"];

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function IcsFeedsSection({
  status,
  onStatus,
}: {
  status: CalendarStatus;
  onStatus(next: CalendarStatus): void;
}) {
  return (
    <div className="mt-2 flex flex-col gap-5 border-t border-line pt-4">
      <InboundIcsFeeds status={status} onStatus={onStatus} />
      {status.server_host && <OutboundIcsFeeds serverHost={status.server_host} />}
    </div>
  );
}

function InboundIcsFeeds({
  status,
  onStatus,
}: {
  status: CalendarStatus;
  onStatus(next: CalendarStatus): void;
}) {
  const api = useApi().calendar;
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [color, setColor] = useState<string>(FEED_COLORS[0] ?? "#2f9e44");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");

  if (!api?.addIcsFeed) return null;
  const addIcsFeed = api.addIcsFeed;
  const updateIcsFeed = api.updateIcsFeed;
  const removeIcsFeed = api.removeIcsFeed;

  const submitAdd = async () => {
    if (!url.trim() || busy) return;
    setError(null);
    setBusy(true);
    try {
      const next = await addIcsFeed({ url: url.trim(), name: name.trim(), color });
      onStatus(next);
      setUrl("");
      setName("");
      setAdding(false);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleShown = async (feed: IcsFeedStatus, shown: boolean) => {
    if (!updateIcsFeed) return;
    setError(null);
    try {
      onStatus(await updateIcsFeed(feed.id, { name: null, color: null, shown }));
    } catch (e) {
      setError(message(e));
    }
  };

  const commitRename = async (feed: IcsFeedStatus) => {
    const trimmed = editName.trim();
    setEditingId(null);
    if (!trimmed || trimmed === feed.name || !updateIcsFeed) return;
    setError(null);
    try {
      onStatus(await updateIcsFeed(feed.id, { name: trimmed, color: null, shown: null }));
    } catch (e) {
      setError(message(e));
    }
  };

  const removeFeed = async (id: string) => {
    if (!removeIcsFeed) return;
    setError(null);
    try {
      onStatus(await removeIcsFeed(id));
    } catch (e) {
      setError(message(e));
    }
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-medium text-ink">Subscribed iCalendar (.ics) feeds</h3>
          <p className="text-xs text-ink-3">
            Read-only calendars from a <code>webcal://</code> or <code>.ics</code> link (Proton
            Calendar, public holidays, school schedules, or a view-only work Outlook link). Shown
            alongside any account above.
          </p>
        </div>
        {!adding && (
          <Button size="sm" onClick={() => setAdding(true)}>
            + Add .ics feed
          </Button>
        )}
      </div>

      {adding && (
        <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-raised/30 p-3.5">
          <label className="flex items-center gap-2 text-xs">
            <span className="w-20 shrink-0 text-ink-3">Feed URL</span>
            <input
              aria-label="Feed URL"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://… or webcal://…"
              className={cx(INPUT, "w-full max-w-md py-1 text-[13px]")}
            />
          </label>
          <label className="flex items-center gap-2 text-xs">
            <span className="w-20 shrink-0 text-ink-3">Name</span>
            <input
              aria-label="Feed name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Optional (defaults to the calendar's own name)"
              className={cx(INPUT, "w-full max-w-md py-1 text-[13px]")}
            />
          </label>
          <div className="flex items-center gap-2 text-xs">
            <span className="w-20 shrink-0 text-ink-3">Color</span>
            <div className="flex items-center gap-1.5">
              {FEED_COLORS.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  aria-label={`Color ${swatch}`}
                  aria-pressed={color === swatch}
                  onClick={() => setColor(swatch)}
                  className={cx(
                    "flex size-5 items-center justify-center rounded-full border",
                    color === swatch ? "border-ink scale-110" : "border-transparent",
                    FOCUS,
                  )}
                >
                  <span className="size-3.5 rounded-full" style={{ background: swatch }} />
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <Button
              size="sm"
              variant="primary"
              busy={busy}
              disabled={!url.trim() || busy}
              onClick={() => void submitAdd()}
            >
              {busy ? "Fetching…" : "Add feed"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setAdding(false);
                setError(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {status.ics_feeds.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {status.ics_feeds.map((feed) => (
            <li
              key={feed.id}
              className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-raised/20 px-3 py-2 text-sm"
            >
              <input
                type="checkbox"
                aria-label={`Show ${feed.name}`}
                checked={feed.shown}
                onChange={(e) => void toggleShown(feed, e.target.checked)}
                className="accent-accent"
              />
              <Dot color={feed.color} />
              {editingId === feed.id ? (
                <input
                  aria-label="Rename feed"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  onBlur={() => void commitRename(feed)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void commitRename(feed);
                    if (e.key === "Escape") setEditingId(null);
                  }}
                  className={cx(INPUT, "w-48 py-0.5 text-xs")}
                />
              ) : (
                <button
                  type="button"
                  title="Click to rename"
                  onClick={() => {
                    setEditingId(feed.id);
                    setEditName(feed.name);
                  }}
                  className="font-medium text-ink hover:underline"
                >
                  {feed.name}
                </button>
              )}
              <span className="truncate font-mono text-[11px] text-ink-3">{feed.url_display}</span>
              <span className="ml-auto text-xs text-ink-3">
                {feed.last_error ? (
                  <span role="alert" className="text-danger">
                    {feed.last_error}
                  </span>
                ) : feed.synced_at ? (
                  `Synced ${formatAgo(feed.synced_at)}`
                ) : (
                  "Pending sync"
                )}
              </span>
              {removeIcsFeed && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove ${feed.name}`}
                  onClick={() => void removeFeed(feed.id)}
                >
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

function OutboundIcsFeeds({ serverHost }: { serverHost: string }) {
  const api = useApi().calendar;
  const [links, setLinks] = useState<CalendarFeedLink[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [label, setLabel] = useState("");
  const [privateTitles, setPrivateTitles] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<IssuedCalendarFeedLink | null>(null);
  const [copiedWebcal, setCopiedWebcal] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadLinks = api?.calendarFeeds;
  useEffect(() => {
    if (!loadLinks) return;
    let live = true;
    loadLinks().then(
      (list) => live && setLinks(list),
      (e) => live && setError(message(e)),
    );
    return () => {
      live = false;
    };
  }, [loadLinks]);

  if (!api?.calendarFeeds || !api.createCalendarFeed || !api.revokeCalendarFeed) return null;
  const createFeed = api.createCalendarFeed;
  const revokeFeed = api.revokeCalendarFeed;

  const submitCreate = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const created = await createFeed(label.trim() || "Calendar feed", privateTitles);
      setIssued(created);
      setCopiedWebcal(false);
      setLinks((prev) => [created.link, ...(prev ?? [])]);
      setLabel("");
      setPrivateTitles(false);
      setCreating(false);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    setError(null);
    try {
      await revokeFeed(id);
      setLinks((prev) => (prev ?? []).filter((l) => l.id !== id));
      if (issued?.link.id === id) setIssued(null);
    } catch (e) {
      setError(message(e));
    }
  };

  const webcalUrl = issued?.url?.replace(/^https?:\/\//i, "webcal://") ?? null;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-medium text-ink">
            Publish to other calendar apps (.ics)
          </h3>
          <p className="text-xs text-ink-3">
            Hosted on <b>{serverHost}</b>. Let Proton Calendar, Apple Calendar, or a locked-down
            work Outlook subscribe to your Task Master blocks, plans, due dates and meetings
            (read-only, no OAuth needed).
          </p>
        </div>
        {!creating && (
          <Button size="sm" onClick={() => setCreating(true)}>
            Create private .ics link…
          </Button>
        )}
      </div>

      {creating && (
        <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-raised/30 p-3.5">
          <label className="flex items-center gap-2 text-xs">
            <span className="w-20 shrink-0 text-ink-3">Label</span>
            <input
              aria-label="Feed link label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Proton Calendar or Work Outlook"
              className={cx(INPUT, "w-full max-w-md py-1 text-[13px]")}
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-ink-2">
            <input
              type="checkbox"
              checked={privateTitles}
              onChange={(e) => setPrivateTitles(e.target.checked)}
              className="accent-accent"
            />
            Hide task titles (show as “Focus block” / “Busy” only)
          </label>
          <div className="flex items-center gap-2 pt-1">
            <Button size="sm" variant="primary" busy={busy} onClick={() => void submitCreate()}>
              Create link
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setCreating(false);
                setError(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {issued?.url && (
        <div className="flex flex-col gap-2">
          <OneTimeLink
            url={issued.url}
            label="Private .ics feed URL"
            note="Shown only once. Anyone with this link can read this feed until you revoke it."
          />
          {webcalUrl && (
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void navigator.clipboard.writeText(webcalUrl).then(
                    () => setCopiedWebcal(true),
                    () => {},
                  )
                }
              >
                {copiedWebcal ? <Check size={13} /> : <Copy size={13} />}
                {copiedWebcal ? "Copied webcal:// link" : "Copy webcal:// link"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setIssued(null)}>
                Dismiss
              </Button>
            </div>
          )}
        </div>
      )}

      {links && links.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {links.map((link) => (
            <li
              key={link.id}
              className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-raised/20 px-3 py-2 text-sm"
            >
              <span className="font-medium text-ink">{link.label}</span>
              {link.private_titles && (
                <span className="rounded bg-hover px-1.5 py-0.5 text-[11px] text-ink-3">
                  Titles hidden
                </span>
              )}
              <span className="ml-auto text-xs text-ink-3">
                {link.last_used_at
                  ? `Fetched ${formatAgo(link.last_used_at)}`
                  : "Never fetched yet"}
              </span>
              <AskButton
                label="Revoke"
                about={link.label}
                warning={`Revoke "${link.label}"? Calendar apps subscribed to it will stop updating immediately.`}
                onConfirm={() => revoke(link.id)}
              />
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
