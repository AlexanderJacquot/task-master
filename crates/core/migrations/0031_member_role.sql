-- Team roles (ADR 048): what a member may do in the team space: admin, member or viewer.
-- Written by the server only, as the rest of a member; the server decides what it takes in,
-- this copy tells every device (offline too) who may do what.
ALTER TABLE members ADD COLUMN role TEXT NOT NULL DEFAULT 'member';
