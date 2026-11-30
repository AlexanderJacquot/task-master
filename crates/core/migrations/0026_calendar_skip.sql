-- Items kept out of the connected calendar (ADR 044): a block, a task's day plan or its due
-- date with a 1 here is not pushed to Outlook, Google or CalDAV. Everything existing stays
-- pushed.
ALTER TABLE time_blocks ADD COLUMN skip_calendar INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN plan_skip_calendar INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN due_skip_calendar INTEGER NOT NULL DEFAULT 0;
