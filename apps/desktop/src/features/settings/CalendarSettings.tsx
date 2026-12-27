// Settings → Calendar (M10, ADR 014, ADR 030, ADR 037): provider cards, 1-click Google
// Quick Connect (with collapsed custom OAuth client override), Apple iCloud & CalDAV,
// classic Outlook on Windows, explicit 5-state runner controls, 1-step Server disconnect,
// and split 2-way target vs read-only shown calendar lists.

import { useEffect, useState } from "react";
import { AskButton } from "../../components/AskButton";
import { Button, cx, Dot, FOCUS, INPUT } from "../../components/ui";
import { formatAgo } from "../../lib/dates";
import type { CalendarStatus } from "../../lib/types";
import { useApi } from "../../store/context";
import { CaldavConnect, caldavName } from "./CaldavConnect";
import { IcsFeedsSection } from "./IcsFeedsSection";
import { Section } from "./SettingsPage";

const CONSOLE = "https://console.cloud.google.com/apis/credentials";

type ProviderTab = "google" | "outlook" | "caldav";

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function providerTitle(status: CalendarStatus): string {
  if (status.provider === "outlook_com" || status.outlook) return "Outlook";
  if (status.provider === "caldav" || status.caldav) {
    return status.caldav ? caldavName(status.caldav.server_url) : "CalDAV";
  }
  return "Google Calendar";
}

function providerShort(status: CalendarStatus): string {
  if (status.provider === "outlook_com" || status.outlook) return "Outlook";
  if (status.provider === "caldav" || status.caldav) {
    return status.caldav ? caldavName(status.caldav.server_url) : "CalDAV";
  }
  return "Google";
}

function providerGlyph(kind: ProviderTab | CalendarStatus["provider"]): {
  glyph: string;
  tone: string;
} {
  switch (kind) {
    case "google":
      return { glyph: "G", tone: "bg-accent/15 text-accent border-accent/30" };
    case "outlook":
    case "outlook_com":
      return {
        glyph: "O",
        tone: "bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/30",
      };
    case "caldav":
      return {
        glyph: "C",
        tone: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30",
      };
    default:
      return { glyph: "·", tone: "bg-hover text-ink-2 border-line" };
  }
}

function ProviderBadge({ kind }: { kind: ProviderTab | CalendarStatus["provider"] }) {
  const { glyph, tone } = providerGlyph(kind);
  return (
    <span
      aria-hidden
      className={cx(
        "inline-flex size-7 shrink-0 items-center justify-center rounded-md border text-xs font-semibold",
        tone,
      )}
    >
      {glyph}
    </span>
  );
}

export function CalendarSettings() {
  const api = useApi().calendar;
  const files = useApi().files;
  const setRunner = api?.setRunner;
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [showCustomOAuth, setShowCustomOAuth] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [kind, setKind] = useState<ProviderTab>("google");
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!api) return;
    let live = true;
    api.status().then(
      (s) => {
        if (!live) return;
        setStatus(s);
        if (s.client_id) {
          setClientId((id) => id || s.client_id);
          setShowCustomOAuth(true);
        } else if (!s.google_builtin) {
          setShowCustomOAuth(true);
        }
      },
      (e) => live && setError(message(e)),
    );
    const off = api.onSynced((s) => live && setStatus(s));
    return () => {
      live = false;
      void off.then((stop) => stop());
    };
  }, [api]);

  if (!api) return null;

  const run = async (work: () => Promise<CalendarStatus>) => {
    setError(null);
    try {
      setStatus(await work());
    } catch (e) {
      setError(message(e));
    }
  };

  const connectGoogle = async (useCustom: boolean) => {
    setWaiting(true);
    await run(() => (useCustom ? api.connect(clientId, secret) : api.connect("", "")));
    setSecret("");
    setWaiting(false);
  };

  const disconnectActive = async () => {
    if (!status) return;
    setWaiting(true);
    await run(() =>
      status.outlook && api.disconnectOutlook
        ? api.disconnectOutlook()
        : status.caldav && api.disconnectCaldav
          ? api.disconnectCaldav()
          : api.disconnect(),
    );
    setWaiting(false);
  };

  const outlook = status?.outlook ?? null;
  const connectOutlook = api.connectOutlook;
  const connectCaldav = api.connectCaldav;
  const googleBuiltin = status?.google_builtin ?? false;
  const customMode = !googleBuiltin || showCustomOAuth;

  const targetSources = status?.sources.filter((s) => s.target) ?? [];
  const otherSources = status?.sources.filter((s) => !s.target && !s.id.startsWith("ics:")) ?? [];

  const providerCards: Array<{
    id: ProviderTab;
    title: string;
    subtitle: string;
    badge: string;
  }> = [
    {
      id: "google",
      title: "Google Calendar",
      subtitle: "Gmail & Google Workspace",
      badge: "2-way · Server & phone",
    },
    {
      id: "outlook",
      title: "Outlook & M365",
      subtitle: status?.outlook_available
        ? "Classic Outlook on this PC"
        : "Outlook.com, work & Windows",
      badge: status?.outlook_available ? "2-way · This PC" : "Windows · M365 planned",
    },
    {
      id: "caldav",
      title: "Apple iCloud & CalDAV",
      subtitle: "iCloud, Fastmail, Nextcloud or any CalDAV",
      badge: "2-way · Server & phone",
    },
  ];

  const isPaused = status?.connected && status.runner_state === "paused_no_server";
  const isOnServer = status?.connected && status.runner_state === "server";
  const serverLabel = status?.server_host ? `Sync server (${status.server_host})` : "Sync server";

  return (
    <Section
      title="Calendar"
      hint="Two-way sync puts your time blocks, day plans, due dates and meetings on your calendar, and brings time changes back here. Your other calendars show alongside, read-only."
    >
      {!status ? (
        !error && (
          <p role="status" className="text-xs text-ink-3">
            Loading calendar status…
          </p>
        )
      ) : isPaused ? (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4"
        >
          <div className="flex items-start gap-3">
            <ProviderBadge kind={status.provider} />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-ink">
                Calendar sync is paused
                <span className="ml-2 font-normal text-ink-2">
                  {providerTitle(status)}
                  {status.account_label ? ` · ${status.account_label}` : ""}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-ink-2">
                Calendar sync is paused because you disconnected from your sync server. Resume it on
                this device or disconnect the account.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {setRunner && (
              <Button
                size="sm"
                variant="primary"
                disabled={waiting}
                onClick={() => {
                  setWaiting(true);
                  void run(() => setRunner("this_device")).finally(() => setWaiting(false));
                }}
              >
                Resume on this device
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={waiting}
              onClick={() => void disconnectActive()}
            >
              Disconnect
            </Button>
          </div>
        </div>
      ) : status?.connected ? (
        /* States 3 & 4: Connected · Running on This Device or Sync Server */
        <div className="flex flex-col gap-4">
          <div className="overflow-hidden rounded-lg border border-line bg-raised/40">
            {/* Active Account Header */}
            <div className="flex flex-wrap items-start justify-between gap-3 p-4">
              <div className="flex min-w-0 items-start gap-3">
                <ProviderBadge kind={status.provider} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-ink">{providerTitle(status)}</span>
                    {status.account_label && (
                      <span className="truncate text-xs text-ink-2">{status.account_label}</span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-ink-2" role="status">
                    {status.syncing
                      ? "Syncing…"
                      : status.last_sync_at
                        ? `Connected · Last synced ${formatAgo(status.last_sync_at)}.`
                        : "Connected · First sync starts in a few seconds."}
                    {status.last_report && !status.syncing && (
                      <span className="text-ink-3">
                        {" "}
                        ({status.last_report.created} added, {status.last_report.updated} updated,{" "}
                        {status.last_report.deleted} removed, {status.last_report.pulled} changes
                        from {providerShort(status)})
                      </span>
                    )}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  busy={syncing}
                  disabled={waiting}
                  onClick={() => {
                    setSyncing(true);
                    void run(() => api.syncNow()).finally(() => setSyncing(false));
                  }}
                >
                  {syncing ? "Syncing…" : "Sync now"}
                </Button>
                {isOnServer ? (
                  <AskButton
                    label="Disconnect"
                    confirm="Stop & disconnect"
                    warning={`Stop syncing ${providerTitle(status)} on ${status.server_host ?? "your sync server"} and disconnect?`}
                    onConfirm={disconnectActive}
                  />
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={waiting}
                    onClick={() => void disconnectActive()}
                  >
                    Disconnect
                  </Button>
                )}
              </div>
            </div>

            {status.last_error && (
              <div className="border-t border-line bg-danger/5 px-4 py-2.5">
                <p role="alert" className="text-xs text-danger">
                  Last sync failed: {status.last_error}
                </p>
              </div>
            )}

            {/* Where sync runs */}
            <div className="flex flex-col gap-2 border-t border-line bg-hover/40 px-4 py-3">
              <div className="text-xs font-medium text-ink-2">Where sync runs</div>
              {status.can_set_runner && setRunner ? (
                <>
                  <fieldset className="flex flex-wrap items-center gap-3" disabled={waiting}>
                    <legend className="sr-only">Where sync runs</legend>
                    <div className="relative grid grid-cols-2 rounded-md border border-line-strong bg-hover p-0.5">
                      <span
                        aria-hidden
                        className={cx(
                          "absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded bg-accent shadow-sm transition-transform duration-200",
                          status.runner === "server" && "translate-x-full",
                        )}
                      />
                      {(["this_device", "server"] as const).map((runner) => (
                        <button
                          key={runner}
                          type="button"
                          aria-pressed={status.runner === runner}
                          className={cx(
                            "relative z-10 px-3 py-1 text-xs transition-colors",
                            status.runner === runner
                              ? "text-accent-ink"
                              : "text-ink-2 hover:text-ink",
                          )}
                          onClick={() => {
                            if (status.runner === runner) return;
                            setWaiting(true);
                            void run(() => setRunner(runner)).finally(() => setWaiting(false));
                          }}
                        >
                          {runner === "server" ? serverLabel : "This device"}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <p className="text-xs text-ink-3">
                    {status.runner === "server"
                      ? "Syncs in the background while this computer is closed, and delivers your calendar events to the iPhone & Android apps and home-screen widgets."
                      : `Move to ${serverLabel} to keep syncing while this computer is closed and deliver events to your phone apps and widgets. Moving transfers your ${status.caldav ? "CalDAV password" : "Google credentials"}.`}
                  </p>
                </>
              ) : status.provider === "outlook_com" ? (
                <p className="text-xs text-ink-3">
                  This Windows PC only (while Classic Outlook is open).
                </p>
              ) : (
                <p className="text-xs text-ink-3">
                  Syncs while Task Master is open on this computer. Connect a Sync Server in
                  Settings → Sync to keep syncing while closed and show events on your phone.
                </p>
              )}
            </div>
          </div>

          {/* Split Calendar Lists: Write Target vs Read-only Shown */}
          {status.sources.length === 0 ? (
            <p className="text-xs text-ink-3">Your calendars appear after the first sync.</p>
          ) : (
            <div className="flex flex-col gap-3">
              {targetSources.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <div className="text-xs font-medium text-ink-3">Write target (2-way sync)</div>
                  {targetSources.map((source) => (
                    <div key={source.id} className="flex items-center gap-2 text-sm">
                      <Dot color={source.color} />
                      <span className="font-medium text-ink">{source.name}</span>
                      <span className="text-xs text-ink-3">
                        receives your time blocks, day plans, due dates and meetings
                        {outlook && " (private; your meetings there are never changed)"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {otherSources.length > 0 && (
                <fieldset className="flex flex-col gap-1.5">
                  <legend className="mb-1 text-xs font-medium text-ink-3">
                    Shown in Calendar view (read-only)
                  </legend>
                  {otherSources.map((source) => (
                    <label key={source.id} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={source.shown}
                        onChange={(e) => void run(() => api.setShown(source.id, e.target.checked))}
                        className="accent-accent"
                      />
                      <Dot color={source.color} />
                      <span className="text-ink">{source.name}</span>
                      {source.primary && (
                        <span className="rounded bg-hover px-1.5 py-0.5 text-[11px] text-ink-3">
                          primary
                        </span>
                      )}
                    </label>
                  ))}
                </fieldset>
              )}
            </div>
          )}
        </div>
      ) : (
        /* States 1 & 2: Disconnected (or Active on Another Device) */
        <div className="flex flex-col gap-4">
          {status?.runner_state === "other_device" && (
            <div
              role="status"
              className="rounded-lg border border-accent/30 bg-accent/5 px-3.5 py-2.5 text-xs text-ink-2"
            >
              Calendar sync is currently running on another device. Move it to the Sync Server on
              that device if you want all your computers and phones to see your calendar events.
            </div>
          )}

          {/* 3 Provider Cards */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {providerCards.map((card) => {
              const selected = kind === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setKind(card.id)}
                  className={cx(
                    "flex flex-col items-start gap-1.5 rounded-lg border p-3 text-left transition-colors",
                    selected
                      ? "border-accent bg-accent/5"
                      : "border-line bg-raised/30 hover:border-line-strong hover:bg-hover/50",
                    FOCUS,
                  )}
                >
                  <div className="flex items-center gap-2">
                    <ProviderBadge kind={card.id} />
                    <span className="text-[13px] font-medium text-ink">{card.title}</span>
                  </div>
                  <span className="text-xs text-ink-2">{card.subtitle}</span>
                  <span className="mt-auto pt-1 text-[11px] text-ink-3">{card.badge}</span>
                </button>
              );
            })}
          </div>

          {/* Selected Provider Setup Panel */}
          <div className="flex flex-col gap-3 rounded-lg border border-line bg-raised/30 p-4">
            {kind === "caldav" && connectCaldav ? (
              <CaldavConnect
                busy={waiting}
                openUrl={files ? (url) => void files.openUrl(url) : undefined}
                connect={async (url, user, password) => {
                  setWaiting(true);
                  await run(() => connectCaldav(url, user, password));
                  setWaiting(false);
                }}
              />
            ) : kind === "outlook" ? (
              status?.outlook_available && connectOutlook ? (
                <div className="flex flex-col gap-3">
                  <p className="text-[13px] text-ink-2">
                    <b>Classic Outlook on this PC.</b> Uses the account Outlook is already signed in
                    to, a work account included: no sign-in and nothing for IT to approve. Blocks go
                    to your main calendar as private, busy events; day plans and due dates as free
                    all-day events. Runs on this PC while Classic Outlook is open.
                  </p>
                  <div className="flex items-center gap-3">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={waiting}
                      onClick={() => {
                        setWaiting(true);
                        void run(() => connectOutlook()).finally(() => setWaiting(false));
                      }}
                    >
                      Connect Outlook
                    </Button>
                    {waiting && (
                      <span role="status" className="text-xs text-ink-3">
                        Reaching Outlook…
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-[13px] text-ink-2">
                  Classic Outlook sync is available on Windows. Cross-platform Outlook &amp;
                  Microsoft 365 cloud sync is planned — in the meantime, connect Google Calendar or
                  Apple iCloud &amp; CalDAV.
                </p>
              )
            ) : (
              /* Google Calendar panel */
              <div className="flex flex-col gap-3">
                <p className="text-[13px] text-ink-2">
                  Creates and syncs a <b>task-master</b> calendar; reads your other calendars
                  read-only.
                </p>

                {googleBuiltin && !customMode && (
                  <div className="flex items-center gap-3">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={waiting}
                      onClick={() => void connectGoogle(false)}
                    >
                      Connect Google Calendar
                    </Button>
                    {waiting && (
                      <span role="status" className="text-xs text-ink-3">
                        Finish signing in in your browser…
                      </span>
                    )}
                  </div>
                )}

                {googleBuiltin && (
                  <div className="border-t border-line pt-2.5">
                    <button
                      type="button"
                      aria-expanded={showCustomOAuth}
                      className="text-xs text-ink-3 hover:text-ink"
                      onClick={() => setShowCustomOAuth((open) => !open)}
                    >
                      {showCustomOAuth ? "▾" : "▸"} Advanced: use your own Google Cloud OAuth client
                    </button>
                  </div>
                )}

                {customMode && (
                  <div className="flex flex-col gap-2.5">
                    <ol className="flex list-decimal flex-col gap-1 pl-5 text-xs text-ink-2">
                      <li>
                        In the{" "}
                        <button
                          type="button"
                          className="text-accent underline"
                          onClick={() => void files?.openUrl(CONSOLE)}
                        >
                          Google Cloud console
                        </button>
                        , create a project, enable the <b>Google Calendar API</b>, and set up the
                        OAuth consent screen (External, add yourself as a user).
                      </li>
                      <li>
                        Set the consent screen's publishing status to <b>In production</b>, so the
                        sign-in does not expire after 7 days. Google will say the app is unverified;
                        that is fine for your own use.
                      </li>
                      <li>
                        Create credentials: <b>OAuth client ID</b>, type <b>Desktop app</b>. Paste
                        its client ID and secret here. All of this is free.
                      </li>
                    </ol>
                    <label className="flex items-center gap-2 text-xs">
                      <span className="w-24 shrink-0 text-ink-3">Client ID</span>
                      <input
                        value={clientId}
                        onChange={(e) => setClientId(e.target.value)}
                        placeholder="….apps.googleusercontent.com"
                        className={cx(INPUT, "w-full max-w-sm py-1 text-[13px]")}
                      />
                    </label>
                    <label className="flex items-center gap-2 text-xs">
                      <span className="w-24 shrink-0 text-ink-3">Client secret</span>
                      <input
                        type="password"
                        value={secret}
                        onChange={(e) => setSecret(e.target.value)}
                        placeholder={status?.configured ? "stored (leave empty to keep)" : ""}
                        className={cx(INPUT, "w-full max-w-sm py-1 text-[13px]")}
                      />
                    </label>
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={waiting || !clientId.trim()}
                        onClick={() => void connectGoogle(true)}
                      >
                        Connect Google Calendar
                      </Button>
                      {googleBuiltin && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={waiting}
                          onClick={() => {
                            setClientId("");
                            setSecret("");
                            setShowCustomOAuth(false);
                          }}
                        >
                          Use built-in sign-in
                        </Button>
                      )}
                      {waiting && (
                        <span role="status" className="text-xs text-ink-3">
                          Finish signing in in your browser…
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {status && <IcsFeedsSection status={status} onStatus={setStatus} />}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </Section>
  );
}
