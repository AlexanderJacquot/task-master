// Board share links (ADR 046) as the desktop shows them: how long a new one lasts, and a
// line saying what an existing one is.

import { formatAgo } from "./dates";

export type ShareModeName = "view" | "edit";

/** What the dialog and Settings need of a link (`ShareLink` in the bindings). */
export interface LinkFacts {
  mode: ShareModeName;
  created_by: string;
  created_at: number;
  expires_at: number | null;
  last_used_at: number | null;
}

const DAY = 86_400_000;

export const EXPIRIES = [
  { value: "never", label: "Until revoked" },
  { value: "1", label: "For a day" },
  { value: "7", label: "For a week" },
  { value: "30", label: "For 30 days" },
] as const;

export type Expiry = (typeof EXPIRIES)[number]["value"];

/** When a link made `now` with this choice stops opening; null: until revoked. */
export function expiresAt(choice: Expiry, now: number = Date.now()): number | null {
  return choice === "never" ? null : now + Number(choice) * DAY;
}

export const MODE_LABEL: Record<ShareModeName, string> = {
  view: "View link",
  edit: "Edit link",
};

/** "in 3 days", "in 5 h", "in 20 min", or a date further out than a month. */
export function until(at: number, now: number): string {
  const s = Math.round((at - now) / 1000);
  if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 2 * 86_400) return `in ${Math.round(s / 3600)} h`;
  if (s < 31 * 86_400) return `in ${Math.round(s / 86_400)} days`;
  return `on ${new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

/** The link is past its expiry and no longer opens. */
export function expired(link: LinkFacts, now: number = Date.now()): boolean {
  return link.expires_at !== null && link.expires_at <= now;
}

/** "made by laptop 3 h ago · expires in 6 days · opened 5 min ago". */
export function describeLink(link: LinkFacts, now: number = Date.now()): string {
  const parts = [`made by ${link.created_by} ${formatAgo(link.created_at, now)}`];
  if (link.expires_at === null) parts.push("until revoked");
  else if (expired(link, now)) parts.push("expired");
  else parts.push(`expires ${until(link.expires_at, now)}`);
  parts.push(
    link.last_used_at === null ? "not opened yet" : `opened ${formatAgo(link.last_used_at, now)}`,
  );
  return parts.join(" · ");
}
