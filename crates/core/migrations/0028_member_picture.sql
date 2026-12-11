-- Member pictures (ADR 047): the hash of the picture a member uploaded, a file of the team
-- space stored by hash like an attachment's (ADR 011). NULL: initials on their color.
-- Written by the server only, as the rest of a member.
ALTER TABLE members ADD COLUMN picture TEXT;
