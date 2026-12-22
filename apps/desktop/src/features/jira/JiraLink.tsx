// A task's Jira issue (ADR 049) in the task header: its key, to open it in Jira or unlink
// it; or, for one of your own tasks not in Jira yet, "Send to Jira".

import { DropdownMenu, Popover } from "radix-ui";
import { useEffect, useState } from "react";
import { Button, cx, FOCUS, INPUT, MENU, MENU_ITEM, Select } from "../../components/ui";
import { isTeamTask } from "../../lib/team";
import type { JiraIssueType, JiraStatus, Task } from "../../lib/types";
import { updateTask } from "../../store/actions";
import { useApi, useStoreState, useTaskStore } from "../../store/context";
import { issueUrl, useJiraStatus } from "./useJira";

const CHIP =
  "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] transition-colors hover:bg-hover hover:text-ink";

/** Projects in the picker's menu at most; the filter reaches the rest. */
const MAX_OPTIONS = 100;
/** Sites with more projects than this get the filter. */
const FILTER_FROM = 12;

export function JiraLink({ task }: { task: Task }) {
  const store = useTaskStore();
  const files = useApi().files;
  const { status } = useJiraStatus();
  const teamIds = useStoreState((s) => s.teamIds);
  const key = task.jira_key ?? null;

  if (key) {
    const site = status?.site ?? null;
    return (
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger
          className={cx(CHIP, "font-mono text-ink-2", FOCUS)}
          title={`Linked to Jira issue ${key}`}
        >
          <JiraMark />
          {key}
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={4} className={MENU}>
            {site && files && (
              <DropdownMenu.Item
                className={MENU_ITEM}
                onSelect={() => void files.openUrl(issueUrl(site, key))}
              >
                Open in Jira
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Item
              className={MENU_ITEM}
              onSelect={() => void navigator.clipboard?.writeText(key).catch(() => {})}
            >
              Copy {key}
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={MENU_ITEM}
              onSelect={() => void updateTask(store, task.id, [{ jira_key: null }])}
            >
              Unlink from Jira
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    );
  }

  // Only your own tasks go to Jira, once a site is connected.
  if (!status?.connected || isTeamTask(task, teamIds) || task.owner !== "me") return null;
  return <SendToJira task={task} status={status} />;
}

// Takes the status JiraLink has loaded: a second useJiraStatus here would start empty, and
// a click before it loaded opened the picker with no project chosen.
function SendToJira({ task, status }: { task: Task; status: JiraStatus }) {
  const api = useApi().jira;
  const [open, setOpen] = useState(false);
  const [projectKey, setProjectKey] = useState("");
  const [types, setTypes] = useState<JiraIssueType[] | null>(null);
  const [typeId, setTypeId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const projects = status.projects;
  // Synced projects first: the likely targets.
  const ordered = [...projects.filter((p) => p.synced), ...projects.filter((p) => !p.synced)];
  // A site can have hundreds: a filter, and never more than MAX_OPTIONS in the menu.
  const q = query.trim().toLowerCase();
  const matching = q
    ? ordered.filter((p) => p.key.toLowerCase().includes(q) || p.name.toLowerCase().includes(q))
    : ordered;
  const shown = matching.slice(0, MAX_OPTIONS);
  const chosen = ordered.find((p) => p.key === projectKey);
  if (chosen && !shown.includes(chosen)) shown.unshift(chosen);

  useEffect(() => {
    if (!open || !projectKey || !api) return;
    let live = true;
    setTypes(null);
    setError(null);
    api.issueTypes(projectKey).then(
      (list) => {
        if (!live) return;
        setTypes(list);
        setTypeId(
          (current) =>
            list.find((t) => t.id === current)?.id ??
            list.find((t) => t.name.toLowerCase() === "task")?.id ??
            list[0]?.id ??
            "",
        );
      },
      (e) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [open, projectKey, api]);

  if (!api) return null;

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.sendTask(task.id, projectKey, typeId);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next && !projectKey) setProjectKey(ordered[0]?.key ?? "");
      }}
    >
      <Popover.Trigger
        className={cx(CHIP, "text-ink-3", FOCUS)}
        title="Create a Jira issue from this task"
      >
        <JiraMark />
        Send to Jira
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          aria-label="Send to Jira"
          className={cx(MENU, "flex w-80 flex-col gap-2 p-3")}
        >
          <p className="text-xs text-ink-3">
            Creates an issue with this task's title, description, priority, due date and status, and
            keeps them in sync.
          </p>
          {ordered.length === 0 ? (
            <p className="text-xs text-ink-3">
              No Jira project found. Refresh the list in Settings → Jira.
            </p>
          ) : (
            <>
              {ordered.length > FILTER_FROM && (
                <input
                  aria-label="Filter Jira projects"
                  placeholder={`Filter ${ordered.length} projects`}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className={cx(INPUT, "py-1 text-[13px]")}
                />
              )}
              <div className="flex items-center gap-2 text-xs">
                <span className="w-16 text-ink-3">Project</span>
                <Select
                  aria-label="Jira project"
                  value={projectKey}
                  onValueChange={setProjectKey}
                  options={shown.map((p) => ({ value: p.key, label: `${p.key} · ${p.name}` }))}
                  className="min-w-0 flex-1 text-[13px]"
                />
              </div>
              <div className="flex items-center gap-2 text-xs">
                <span className="w-16 text-ink-3">Type</span>
                {types === null ? (
                  <span className="text-ink-3">Loading…</span>
                ) : (
                  <Select
                    aria-label="Issue type"
                    value={typeId}
                    onValueChange={setTypeId}
                    options={types.map((t) => ({ value: t.id, label: t.name }))}
                    className="min-w-0 flex-1 text-[13px]"
                  />
                )}
              </div>
            </>
          )}
          {error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="primary"
              busy={busy}
              disabled={!projectKey || !typeId}
              onClick={() => void send()}
            >
              Send
            </Button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** A small mark for Jira links (no brand logo). */
function JiraMark() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none">
      <path
        d="M8 1.5 14.5 8 8 14.5 1.5 8Z M8 5.2 10.8 8 8 10.8 5.2 8Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}
