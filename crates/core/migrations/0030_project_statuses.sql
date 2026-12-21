-- Per-project workflow columns (board steps). NULL means the global default workflow.
ALTER TABLE statuses ADD COLUMN project_id TEXT REFERENCES projects(id);
CREATE INDEX IF NOT EXISTS idx_statuses_project ON statuses(project_id) WHERE deleted_at IS NULL;
