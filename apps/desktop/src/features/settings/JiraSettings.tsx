// Settings → Jira (ADR 049): connect a Jira Cloud site with an API token, tick the projects
// whose issues come in (assigned to you, or all) and choose where each lands, map Jira's
// statuses to ours, and set how often it syncs.

import { useVirtualizer } from "@tanstack/react-virtual";
import { useMemo, useRef, useState } from "react";
import { Button, Checkbox, cx, Dot, INPUT, Select } from "../../components/ui";
import { formatAgo } from "../../lib/dates";
import { globalStatuses } from "../../lib/statuses";
import type {
  JiraProject,
  JiraProjectChoice,
  JiraScope,
  JiraStatus,
  JiraStatusMapping,
} from "../../lib/types";
import { useApi, useStoreState } from "../../store/context";
import { describeReport, intervalLabel, JIRA_INTERVALS, useJiraStatus } from "../jira/useJira";
import { Section } from "./SettingsPage";

const TOKENS = "https://id.atlassian.com/manage-profile/security/api-tokens";
const ROW_HEIGHT = 36;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const SCOPES: Array<{ value: JiraScope; label: string }> = [
  { value: "mine", label: "Assigned to me" },
  { value: "all", label: "All issues" },
];

const CATEGORY_COLOR: Record<JiraStatusMapping["category"], string> = {
  new: "#94a3b8",
  indeterminate: "#3b82f6",
  done: "#22c55e",
};

export function JiraSettings() {
  const api = useApi().jira;
  const openUrl = useApi().files?.openUrl;
  const { status, setStatus, error: loadError } = useJiraStatus();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  if (!api) return null;

  const run = async (what: string, work: () => Promise<JiraStatus>) => {
    setError(null);
    setBusy(what);
    try {
      setStatus(await work());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  };

  const shownError = error ?? loadError;

  return (
    <>
      <Section
        title="Jira"
        hint="Two-way sync with Jira Cloud. Issues of the projects you tick come in as tasks, in the project you choose here; editing a linked task here updates the issue, and edits in Jira come back. Where a task sits here never moves its issue in Jira. To create an issue from one of your own tasks, use “Send to Jira” on the task."
      >
        {status?.connected ? (
          <Connected status={status} busy={busy} run={run} />
        ) : status ? (
          <ConnectForm
            busy={busy === "connect"}
            openUrl={openUrl}
            connect={(site, email, token) => run("connect", () => api.connect(site, email, token))}
          />
        ) : null}
        {shownError && (
          <p role="alert" className="text-sm text-danger">
            {shownError}
          </p>
        )}
      </Section>
      {status?.connected && (
        <>
          <Projects status={status} run={run} />
          <Statuses status={status} run={run} />
        </>
      )}
      <FieldMap />
    </>
  );
}

/** Which task field follows which issue field, and which way. Mirrors `jira::merge`. */
const FIELDS: { here: string; jira: string; way: "both" | "in"; note: string }[] = [
  { here: "Title", jira: "Summary", way: "both", note: "" },
  {
    here: "Description",
    jira: "Description",
    way: "both",
    note: "Jira's rich text as markdown. One holding images, mentions, tables or panels is not sent back, so Jira keeps them.",
  },
  {
    here: "Status",
    jira: "Status",
    way: "both",
    note: "Through the issue's workflow transitions, matched as set under Jira statuses.",
  },
  {
    here: "Priority",
    jira: "Priority",
    way: "both",
    note: "Highest, Blocker, Critical → Urgent; High, Major → High; Medium → Normal; Low, Lowest, Minor, Trivial → Low. Sent as Highest, High, Medium or Low.",
  },
  { here: "Due date", jira: "Due date", way: "both", note: "" },
  {
    here: "Tags",
    jira: "Labels",
    way: "in",
    note: "Labels added or removed in Jira; your own tags are never sent.",
  },
  {
    here: "Subtask",
    jira: "Sub-task",
    way: "in",
    note: "Lands under its parent's task when that one is linked.",
  },
  {
    here: "Jira key",
    jira: "Issue key",
    way: "in",
    note: "Shown on the task; follows the issue when it moves to another project.",
  },
];

function FieldMap() {
  return (
    <Section
      title="What syncs"
      hint="Each linked task and its issue, field by field. A field changed on both sides since the last sync takes Jira's value."
    >
      <table className="w-full max-w-3xl border-collapse text-xs">
        <thead>
          <tr className="border-b border-line text-left text-ink-3">
            <th scope="col" className="py-1.5 pr-3 font-normal">
              Here
            </th>
            <th scope="col" className="py-1.5 pr-3 font-normal">
              In Jira
            </th>
            <th scope="col" className="py-1.5 pr-3 font-normal">
              Direction
            </th>
            <th scope="col" className="py-1.5 font-normal">
              Notes
            </th>
          </tr>
        </thead>
        <tbody>
          {FIELDS.map((f) => (
            <tr key={f.here} className="border-b border-line/60 align-top">
              <td className="py-1.5 pr-3 text-ink">{f.here}</td>
              <td className="py-1.5 pr-3 text-ink">{f.jira}</td>
              <td className="whitespace-nowrap py-1.5 pr-3 text-ink-2">
                {f.way === "both" ? "⇄ both ways" : "← from Jira"}
              </td>
              <td className="py-1.5 text-ink-3">{f.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-ink-3">
        Not synced: comments, assignee and reporter, attachments, epics, sprints, time tracking and
        custom fields. Moving a task to another project or epic here never moves its issue; deleting
        or unlinking it never touches the issue.
      </p>
    </Section>
  );
}

function ConnectForm({
  busy,
  openUrl,
  connect,
}: {
  busy: boolean;
  openUrl?: (url: string) => Promise<void>;
  connect(site: string, email: string, token: string): Promise<void>;
}) {
  const [site, setSite] = useState("");
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-ink-3">
        Make an API token for your Atlassian account, then paste it here with your site and email.
        The token is kept in your system's keychain.{" "}
        {openUrl && (
          <button
            type="button"
            className="text-accent underline"
            onClick={() => void openUrl(TOKENS)}
          >
            Create a token
          </button>
        )}
      </p>
      <label className="flex items-center gap-2 text-xs">
        <span className="w-24 text-ink-3">Site</span>
        <input
          value={site}
          onChange={(e) => setSite(e.target.value)}
          placeholder="acme.atlassian.net"
          spellCheck={false}
          className={cx(INPUT, "w-96 py-1 text-[13px]")}
        />
      </label>
      <label className="flex items-center gap-2 text-xs">
        <span className="w-24 text-ink-3">Email</span>
        <input
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@company.com"
          autoComplete="username"
          spellCheck={false}
          className={cx(INPUT, "w-96 py-1 text-[13px]")}
        />
      </label>
      <label className="flex items-center gap-2 text-xs">
        <span className="w-24 text-ink-3">API token</span>
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          autoComplete="off"
          className={cx(INPUT, "w-96 py-1 text-[13px]")}
        />
      </label>
      <div className="flex items-center gap-3">
        <Button
          size="sm"
          variant="primary"
          busy={busy}
          disabled={!site.trim() || !email.trim() || !token.trim()}
          onClick={() => void connect(site, email, token).then(() => setToken(""))}
        >
          Connect Jira
        </Button>
      </div>
    </div>
  );
}

function Connected({
  status,
  busy,
  run,
}: {
  status: JiraStatus;
  busy: string | null;
  run(what: string, work: () => Promise<JiraStatus>): Promise<void>;
}) {
  const api = useApi().jira;
  if (!api) return null;
  const host = status.site?.replace(/^https:\/\//, "") ?? "";
  const who = status.display_name ? `${status.display_name} (${status.email})` : status.email;
  const report = status.last_report;
  const summary = report ? describeReport(report) : "";
  return (
    <>
      <p className="text-sm text-ink-2" role="status">
        {status.syncing
          ? "Syncing…"
          : status.last_sync_at
            ? `Connected to ${host} as ${who}. Last synced ${formatAgo(status.last_sync_at)}.`
            : `Connected to ${host} as ${who}. Tick a project below to bring its issues in.`}
        {summary && !status.syncing && <span className="text-ink-3"> ({summary})</span>}
      </p>
      {status.last_error && (
        <p role="alert" className="text-sm text-danger">
          Last sync failed: {status.last_error}
        </p>
      )}
      {report && report.warnings.length > 0 && (
        <details className="text-xs text-ink-3">
          <summary className="cursor-pointer text-warning">
            {report.warnings.length === 1
              ? "1 change could not be made"
              : `${report.warnings.length} changes could not be made`}
          </summary>
          <ul className="mt-1 list-disc pl-5">
            {report.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </details>
      )}
      <div className="flex items-center gap-2 text-xs">
        <span className="text-ink-3">Sync</span>
        <Select
          aria-label="How often to sync"
          value={String(status.interval_minutes)}
          onValueChange={(v) => void run("interval", () => api.setInterval(Number(v)))}
          options={JIRA_INTERVALS.map((m) => ({ value: String(m), label: intervalLabel(m) }))}
          className="text-[13px]"
        />
      </div>
      <p className="text-xs text-ink-3">
        Edits to linked tasks are also sent about 30 seconds after you make them, unless you sync
        only on demand.
      </p>
      <div className="flex gap-2">
        <Button
          size="sm"
          busy={busy === "sync" || status.syncing}
          onClick={() => void run("sync", () => api.syncNow())}
        >
          {status.syncing ? "Syncing…" : "Sync now"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy !== null}
          onClick={() => void run("disconnect", () => api.disconnect())}
        >
          Disconnect
        </Button>
      </div>
    </>
  );
}

/** Personal projects and epics a Jira project's issues can land in. */
function useDestinations() {
  const projects = useStoreState((s) => s.projects);
  const epics = useStoreState((s) => s.epics);
  const teamIds = useStoreState((s) => s.teamIds);
  return useMemo(() => {
    const ownProjects = Object.values(projects)
      .filter((p) => !teamIds[p.id] && !p.archived_at && !p.deleted_at)
      .sort((a, b) => a.name.localeCompare(b.name));
    const ownEpics = Object.values(epics)
      .filter((e) => !teamIds[e.id] && e.state === "active" && !e.deleted_at)
      .sort((a, b) => a.name.localeCompare(b.name));
    return { projects: ownProjects, epics: ownEpics };
  }, [projects, epics, teamIds]);
}

function choiceOf(p: JiraProject): JiraProjectChoice {
  return {
    synced: p.synced,
    scope: p.scope,
    target_project_id: p.target_project_id,
    target_epic_id: p.target_epic_id,
  };
}

function Projects({
  status,
  run,
}: {
  status: JiraStatus;
  run(what: string, work: () => Promise<JiraStatus>): Promise<void>;
}) {
  const api = useApi().jira;
  const [filter, setFilter] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const synced = status.projects.filter((p) => p.synced);
  const others = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return status.projects.filter(
      (p) =>
        !p.synced && (!q || p.key.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)),
    );
  }, [status.projects, filter]);
  const virtualizer = useVirtualizer({
    count: others.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (i) => others[i]?.id ?? i,
  });
  if (!api) return null;
  const set = (p: JiraProject, change: Partial<JiraProjectChoice>) =>
    run(`project ${p.id}`, () => api.setProject(p.id, { ...choiceOf(p), ...change }));

  return (
    <Section
      title="Jira projects"
      hint="Tick the projects to sync. For each, choose which issues come in and where they land here; you can move a task elsewhere afterwards and it stays linked. Finished issues and epics are not imported."
    >
      {synced.length > 0 ? (
        <ul className="flex flex-col gap-2" aria-label="Synced Jira projects">
          {synced.map((p) => (
            <SyncedProject key={p.id} project={p} set={(change) => void set(p, change)} />
          ))}
        </ul>
      ) : (
        <p className="text-xs text-ink-3">No project is synced yet.</p>
      )}
      <div className="mt-2 flex items-center gap-2">
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={`Find among ${status.projects.length - synced.length} other projects`}
          aria-label="Find a Jira project"
          className={cx(INPUT, "w-72 py-1 text-[13px]")}
        />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void run("refresh", () => api.refreshProjects())}
        >
          Refresh the list
        </Button>
      </div>
      <div ref={scrollRef} className="max-h-72 overflow-y-auto rounded-md border border-line">
        {others.length === 0 ? (
          <p className="px-3 py-2 text-xs text-ink-3">
            {status.projects.length === 0 ? "No project found on the site." : "No match."}
          </p>
        ) : (
          <ul
            aria-label="Other Jira projects"
            style={{ height: virtualizer.getTotalSize(), position: "relative" }}
          >
            {virtualizer.getVirtualItems().map((row) => {
              const p = others[row.index];
              if (!p) return null;
              return (
                <li
                  key={row.key}
                  className="absolute inset-x-0 hover:bg-hover"
                  style={{ top: row.start, height: ROW_HEIGHT }}
                >
                  <div className="flex h-full items-center gap-2 px-3 text-sm">
                    <Checkbox
                      checked={false}
                      onChange={() => void set(p, { synced: true })}
                      label={`Sync ${p.key}`}
                    />
                    <span className="w-20 shrink-0 font-mono text-xs text-ink-3">{p.key}</span>
                    <span className="truncate text-ink">{p.name}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Section>
  );
}

function SyncedProject({
  project,
  set,
}: {
  project: JiraProject;
  set(change: Partial<JiraProjectChoice>): void;
}) {
  const { projects, epics } = useDestinations();
  const epicOptions = epics.filter(
    (e) =>
      !project.target_project_id || !e.project_id || e.project_id === project.target_project_id,
  );
  return (
    <li className="flex flex-col gap-1.5 rounded-md border border-line px-3 py-2">
      <div className="flex items-center gap-2 text-sm">
        <Checkbox checked onChange={() => set({ synced: false })} label={`Sync ${project.key}`} />
        <span className="font-mono text-xs text-ink-3">{project.key}</span>
        <span className="text-ink">{project.name}</span>
        {!project.pulled_at && <span className="text-xs text-ink-3">first import pending</span>}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-6 text-xs text-ink-3">
        <span>Issues</span>
        <Select
          aria-label={`Which issues of ${project.key}`}
          value={project.scope}
          onValueChange={(scope) => set({ scope })}
          options={SCOPES}
          className="text-[13px]"
        />
        <span>land in</span>
        <Select
          aria-label={`Project for ${project.key}`}
          value={project.target_project_id ?? ""}
          onValueChange={(id) => set({ target_project_id: id || null, target_epic_id: null })}
          options={[
            { value: "", label: "Inbox" },
            ...projects.map((p) => ({ value: p.id, label: p.name })),
          ]}
          className="text-[13px]"
        />
        <Select
          aria-label={`Epic for ${project.key}`}
          value={project.target_epic_id ?? ""}
          onValueChange={(id) => set({ target_epic_id: id || null })}
          options={[
            { value: "", label: "No epic" },
            ...epicOptions.map((e) => ({ value: e.id, label: e.name })),
          ]}
          className="text-[13px]"
        />
      </div>
    </li>
  );
}

function Statuses({
  status,
  run,
}: {
  status: JiraStatus;
  run(what: string, work: () => Promise<JiraStatus>): Promise<void>;
}) {
  const api = useApi().jira;
  const statuses = useStoreState((s) => s.statuses);
  const teamIds = useStoreState((s) => s.teamIds);
  const own = globalStatuses(statuses).filter((s) => !teamIds[s.id]);
  if (!api || status.statuses.length === 0) return null;
  const name = (id: string | null) => own.find((s) => s.id === id)?.name ?? "—";
  return (
    <Section
      title="Jira statuses"
      hint="How Jira's statuses match yours. Automatic picks the status with the same name, else the first of the same kind (to do, in progress, done). Moving a task here moves its issue through the matching Jira transition, when its workflow has one."
    >
      <ul className="flex flex-col gap-1" aria-label="Jira statuses">
        {status.statuses.map((m) => (
          <li key={m.id} className="flex items-center gap-2 text-sm">
            <Dot color={CATEGORY_COLOR[m.category]} />
            <span className="w-44 truncate text-ink">{m.name}</span>
            <span className="text-ink-3">→</span>
            <Select
              aria-label={`Status for ${m.name}`}
              value={m.status_id ?? ""}
              onValueChange={(id) =>
                void run(`status ${m.id}`, () => api.setStatus(m.id, id || null))
              }
              options={[
                { value: "", label: `Automatic (${name(m.effective_id)})` },
                ...own.map((s) => ({ value: s.id, label: s.name })),
              ]}
              className="text-[13px]"
            />
          </li>
        ))}
      </ul>
    </Section>
  );
}
