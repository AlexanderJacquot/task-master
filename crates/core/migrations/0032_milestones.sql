-- Milestones (ADR 056): a task with a 1 here is drawn as a diamond on its due date.
ALTER TABLE tasks ADD COLUMN milestone INTEGER NOT NULL DEFAULT 0;
