-- Jira Cloud sync (ADR 049).
--
-- `tasks.jira_key` is ordinary task data (undoable, synced between devices, exported): the
-- key of the Jira issue a task is linked to, e.g. `DATA-123`. Every device then knows a task
-- is already in Jira, so none creates the issue twice.
ALTER TABLE tasks ADD COLUMN jira_key TEXT;

-- The rest mirrors the Jira site and is written by the sync engine directly, outside `ops`
-- (like the calendar tables of 0006): no undo, left out of exports, kept on this device.

-- One row: where the last pull of linked issues got to.
CREATE TABLE jira_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  pulled_at INTEGER                    -- Unix ms; NULL before the first sync
);

-- Projects of the site, and the user's choice for each: synced or not, which issues
-- (`mine`: assigned to the user; `all`), and where new issues land here.
CREATE TABLE jira_projects (
  id TEXT PRIMARY KEY,                 -- Jira project id
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  synced INTEGER NOT NULL DEFAULT 0,
  scope TEXT NOT NULL DEFAULT 'mine',
  target_project_id TEXT,              -- NULL: the Inbox
  target_epic_id TEXT,
  pulled_at INTEGER,                   -- NULL until its first import
  rank INTEGER NOT NULL DEFAULT 0      -- the order Jira lists them in
);

-- Jira statuses seen (they are site-wide), and the user's mapping to a status here.
-- `status_id` NULL: automatic (same name, else same category).
CREATE TABLE jira_statuses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,              -- new | indeterminate | done
  status_id TEXT
);

-- A task linked to an issue. `base` is what both sides held after the last sync (JSON),
-- for the field-by-field merge. A link whose task was deleted or unlinked stays, so the
-- issue is not imported again.
CREATE TABLE jira_links (
  task_id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL,
  issue_key TEXT NOT NULL,
  base TEXT NOT NULL,
  remote_updated INTEGER NOT NULL
);
CREATE UNIQUE INDEX jira_links_issue ON jira_links(issue_id);
