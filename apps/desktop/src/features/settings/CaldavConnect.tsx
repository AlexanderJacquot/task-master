// Settings → Calendar → CalDAV (ADR 037): iCloud, Fastmail, Nextcloud or any CalDAV server,
// with a user name and an app password (kept in the OS keychain by the shell).

import { useState } from "react";
import { Button, cx, FOCUS, INPUT } from "../../components/ui";

type Preset = "icloud" | "fastmail" | "nextcloud" | "other";

type PresetInfo = {
  label: string;
  buttonLabel: string;
  url: string;
  user: string;
  fixedServer: boolean;
  help: { text: string; link?: string; linkLabel?: string };
};

const ORDER: Preset[] = ["icloud", "fastmail", "nextcloud", "other"];

const PRESETS: Record<Preset, PresetInfo> = {
  icloud: {
    label: "iCloud (Apple Calendar)",
    buttonLabel: "iCloud",
    url: "https://caldav.icloud.com",
    user: "Apple ID (name@icloud.com)",
    fixedServer: true,
    help: {
      text: "At appleid.apple.com, open Sign-In and Security → App-Specific Passwords and create one for task-master. Your Apple ID password does not work here.",
      link: "https://appleid.apple.com",
      linkLabel: "Open Apple Account",
    },
  },
  fastmail: {
    label: "Fastmail",
    buttonLabel: "Fastmail",
    url: "https://caldav.fastmail.com",
    user: "Fastmail address",
    fixedServer: true,
    help: {
      text: "In Fastmail, open Settings → Privacy & Security and create an app password with access to Calendars (CalDAV).",
    },
  },
  nextcloud: {
    label: "Nextcloud",
    buttonLabel: "Nextcloud",
    url: "",
    user: "Nextcloud user name",
    fixedServer: false,
    help: {
      text: "Enter https://<your server>/remote.php/dav. In Nextcloud, open Personal settings → Security and create an app password.",
    },
  },
  other: {
    label: "Other CalDAV",
    buttonLabel: "CalDAV",
    url: "",
    user: "User name",
    fixedServer: false,
    help: {
      text: "Enter your CalDAV server's address; it is found from there (/.well-known/caldav).",
    },
  },
};

/** A readable name for a connected server. */
export function caldavName(serverUrl: string): string {
  const host = (() => {
    try {
      return new URL(serverUrl).host;
    } catch {
      return serverUrl;
    }
  })();
  if (host.endsWith("icloud.com")) return "iCloud";
  if (host.endsWith("fastmail.com")) return "Fastmail";
  return host;
}

export function CaldavConnect({
  busy,
  connect,
  openUrl,
}: {
  busy: boolean;
  connect: (serverUrl: string, username: string, password: string) => Promise<void>;
  openUrl?: (url: string) => void;
}) {
  const [preset, setPreset] = useState<Preset>("icloud");
  const [url, setUrl] = useState(PRESETS.icloud.url);
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const current = PRESETS[preset];

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13px] text-ink-2">
        Creates and syncs a <b>task-master</b> calendar in your account (syncs straight to Apple
        Calendar on iPhone and Mac), and shows your other calendars read-only.
      </p>
      <fieldset className="flex flex-wrap items-center gap-1.5">
        <legend className="sr-only">CalDAV provider</legend>
        {ORDER.map((id) => {
          const p = PRESETS[id];
          const active = preset === id;
          return (
            <label
              key={id}
              className={cx(
                "cursor-pointer rounded-full border px-2.5 py-1 text-xs transition-colors",
                active
                  ? "border-accent bg-accent/10 font-medium text-accent"
                  : "border-line text-ink-2 hover:border-line-strong hover:text-ink",
                FOCUS,
              )}
            >
              <input
                type="radio"
                name="caldav-preset"
                checked={active}
                onChange={() => {
                  setPreset(id);
                  setUrl(p.url);
                }}
                className="sr-only"
              />
              {p.label}
            </label>
          );
        })}
      </fieldset>
      <p className="text-xs text-ink-3">
        {current.help.text}{" "}
        {current.help.link && openUrl && (
          <button
            type="button"
            className="text-accent underline"
            onClick={() => current.help.link && openUrl(current.help.link)}
          >
            {current.help.linkLabel ?? "Open"}
          </button>
        )}
      </p>
      <div className="flex flex-col gap-2">
        <label className="flex items-center gap-2 text-xs">
          <span className="w-24 shrink-0 text-ink-3">Server</span>
          <input
            value={url}
            readOnly={current.fixedServer}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://cloud.example.org/remote.php/dav"
            className={cx(
              INPUT,
              "w-full max-w-sm py-1 text-[13px]",
              current.fixedServer && "opacity-75",
            )}
          />
        </label>
        <label className="flex items-center gap-2 text-xs">
          <span className="w-24 shrink-0 text-ink-3">User name</span>
          <input
            value={user}
            onChange={(e) => setUser(e.target.value)}
            placeholder={current.user}
            autoComplete="username"
            className={cx(INPUT, "w-full max-w-sm py-1 text-[13px]")}
          />
        </label>
        <label className="flex items-center gap-2 text-xs">
          <span className="w-24 shrink-0 text-ink-3">App password</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="xxxx-xxxx-xxxx-xxxx"
            autoComplete="off"
            className={cx(INPUT, "w-full max-w-sm py-1 text-[13px]")}
          />
        </label>
      </div>
      <p className="text-xs text-ink-3">
        Your password is stored in the OS keychain, never in config files.
      </p>
      <div className="flex items-center gap-3">
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !url.trim() || !user.trim() || !password}
          onClick={() => void connect(url, user, password).then(() => setPassword(""))}
        >
          Connect {current.buttonLabel}
        </Button>
        {busy && (
          <span role="status" className="text-xs text-ink-3">
            Finding your calendars…
          </span>
        )}
      </div>
    </div>
  );
}
