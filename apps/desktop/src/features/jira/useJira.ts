// Jira Cloud (ADR 049): the connection's status, kept current by its sync events.

import { useEffect, useState } from "react";
import type { JiraStatus, JiraSyncReport } from "../../lib/types";
import { useApi } from "../../store/context";

/** Intervals offered in settings, in minutes (0: only on "Sync now"). */
export const JIRA_INTERVALS = [0, 5, 15, 30, 60, 240] as const;

export function intervalLabel(minutes: number): string {
  if (minutes === 0) return "Only when I click Sync now";
  if (minutes < 60) return `Every ${minutes} minutes`;
  const hours = minutes / 60;
  return hours === 1 ? "Every hour" : `Every ${hours} hours`;
}

/** The issue's page on the site. */
export function issueUrl(site: string, key: string): string {
  return `${site.replace(/\/+$/, "")}/browse/${encodeURIComponent(key)}`;
}

/** "3 imported, 2 updated here, 1 sent to Jira", or "" when nothing happened. */
export function describeReport(report: JiraSyncReport): string {
  const parts: string[] = [];
  if (report.imported) parts.push(`${report.imported} imported`);
  if (report.pulled) parts.push(`${report.pulled} updated from Jira`);
  if (report.pushed) parts.push(`${report.pushed} sent to Jira`);
  if (report.relinked) parts.push(`${report.relinked} linked again`);
  return parts.join(", ");
}

/** The Jira status, `null` while loading, or `undefined` when the app has no Jira. */
export function useJiraStatus(): {
  status: JiraStatus | null | undefined;
  setStatus(status: JiraStatus): void;
  error: string | null;
} {
  const api = useApi().jira;
  const [status, setStatus] = useState<JiraStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!api) return;
    let live = true;
    api.status().then(
      (s) => live && setStatus(s),
      (e) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    const off = api.onSynced((s) => live && setStatus(s));
    return () => {
      live = false;
      void off.then((stop) => stop());
    };
  }, [api]);
  return { status: api ? status : undefined, setStatus, error };
}
