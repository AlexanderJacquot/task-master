-- Which agent CLI/app ran a session (ADR 052): 'claude' (default) or 'antigravity'.
ALTER TABLE agent_sessions ADD COLUMN provider TEXT NOT NULL DEFAULT 'claude';
