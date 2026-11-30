-- Boards (ADR 043, docs/whiteboard-plan.md): an infinite whiteboard with its elements and
-- comments, in folders that nest like those of notes. Ordinary entities (ops, sync, soft delete, undo). This is
-- the schema of the whole plan: columns of later milestones stay unused until then.
CREATE TABLE board_folders (
  id TEXT PRIMARY KEY,                       -- UUIDv7
  name TEXT NOT NULL,
  parent_id TEXT REFERENCES board_folders(id),-- NULL: at the top level
  rank TEXT NOT NULL,                        -- fractional rank among its siblings
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX board_folders_parent ON board_folders(parent_id);

-- The owner (a project, an epic or a task; at most one) has no foreign key: a personal
-- board may be owned by a row of the team space (ADR 033).
CREATE TABLE boards (
  id TEXT PRIMARY KEY,                       -- UUIDv7
  title TEXT NOT NULL DEFAULT '',            -- may be blank ("Untitled board")
  folder_id TEXT REFERENCES board_folders(id),-- NULL: at the top level
  project_id TEXT,
  epic_id TEXT,
  task_id TEXT,
  background TEXT NOT NULL DEFAULT 'dots',   -- dots | grid | none
  is_template INTEGER NOT NULL DEFAULT 0,
  rank TEXT NOT NULL,                        -- fractional rank within its folder
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  CHECK ((project_id IS NOT NULL) + (epic_id IS NOT NULL) + (task_id IS NOT NULL) <= 1)
);
CREATE INDEX boards_folder ON boards(folder_id);

-- One row per element, one column per independently edited property: concurrent edits of
-- different properties both survive (ADR 015 merges per field). `text` and `points` come
-- last so reads of the other columns skip them.
CREATE TABLE board_elements (
  id TEXT PRIMARY KEY,                       -- client-generated UUIDv7
  board_id TEXT NOT NULL REFERENCES boards(id),
  kind TEXT NOT NULL,                        -- stroke | shape | sticky | text | frame
                                             -- | image | connector | task | note
  rank TEXT NOT NULL,                        -- z-order (ties by id)
  frame_id TEXT,                             -- the frame it sits in (frames do not nest)
  x REAL NOT NULL,                           -- world units; top-left of the unrotated box
  y REAL NOT NULL,
  w REAL NOT NULL,
  h REAL NOT NULL,
  rotation REAL NOT NULL DEFAULT 0,          -- radians, around the box's centre
  shape TEXT,                                -- rect | round | ellipse | diamond | triangle
                                             -- | line
  stroke_color TEXT,                         -- palette key, or #rrggbb
  fill_color TEXT,
  stroke_width REAL,
  font_size REAL,
  text_align TEXT,                           -- left | center | right
  style TEXT,                                -- JSON object: rarely edited extras
  ref_id TEXT,                               -- task, note or attachment id
  from_id TEXT,                              -- connector ends: an element and an anchor, or
  from_anchor TEXT,                          -- NULL for a free point kept in `points`
  to_id TEXT,
  to_anchor TEXT,
  locked INTEGER NOT NULL DEFAULT 0,
  author_id TEXT,                            -- who created it (team spaces)
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  text TEXT,                                 -- sticky, text, shape label, frame name, ...
  points TEXT                                -- strokes and free connector ends, encoded
);
CREATE INDEX board_elements_board ON board_elements(board_id);
CREATE INDEX board_elements_ref ON board_elements(ref_id) WHERE ref_id IS NOT NULL;

CREATE TABLE board_comments (
  id TEXT PRIMARY KEY,                       -- UUIDv7
  board_id TEXT NOT NULL REFERENCES boards(id),
  element_id TEXT,                           -- pinned to an element, or to the point (x, y)
  x REAL,
  y REAL,
  parent_id TEXT,                            -- NULL: a thread's root; replies name the root
  body TEXT NOT NULL,
  author_id TEXT,
  resolved_at INTEGER,                       -- on the root only
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX board_comments_board ON board_comments(board_id);

-- Search over board titles and element text, kept up to date by triggers like notes_fts.
-- Two external-content tables looked up by rowid: one table keyed by unindexed ids would be
-- scanned whole on every text edit. Elements without text (strokes, images) are not indexed.
CREATE VIRTUAL TABLE boards_fts USING fts5(title, content='boards', content_rowid='rowid');

CREATE TRIGGER boards_fts_insert AFTER INSERT ON boards BEGIN
  INSERT INTO boards_fts(rowid, title) VALUES (new.rowid, new.title);
END;

CREATE TRIGGER boards_fts_delete AFTER DELETE ON boards BEGIN
  INSERT INTO boards_fts(boards_fts, rowid, title) VALUES ('delete', old.rowid, old.title);
END;

CREATE TRIGGER boards_fts_update AFTER UPDATE OF title ON boards BEGIN
  INSERT INTO boards_fts(boards_fts, rowid, title) VALUES ('delete', old.rowid, old.title);
  INSERT INTO boards_fts(rowid, title) VALUES (new.rowid, new.title);
END;

CREATE VIRTUAL TABLE board_elements_fts
  USING fts5(text, content='board_elements', content_rowid='rowid');

CREATE TRIGGER board_elements_fts_insert AFTER INSERT ON board_elements
WHEN new.text IS NOT NULL BEGIN
  INSERT INTO board_elements_fts(rowid, text) VALUES (new.rowid, new.text);
END;

CREATE TRIGGER board_elements_fts_delete AFTER DELETE ON board_elements
WHEN old.text IS NOT NULL BEGIN
  INSERT INTO board_elements_fts(board_elements_fts, rowid, text)
    VALUES ('delete', old.rowid, old.text);
END;

-- One trigger: SQLite does not define the order of two triggers on the same update, and the
-- old text must leave the index before the new one enters.
CREATE TRIGGER board_elements_fts_update AFTER UPDATE OF text ON board_elements BEGIN
  INSERT INTO board_elements_fts(board_elements_fts, rowid, text)
    SELECT 'delete', old.rowid, old.text WHERE old.text IS NOT NULL;
  INSERT INTO board_elements_fts(rowid, text)
    SELECT new.rowid, new.text WHERE new.text IS NOT NULL;
END;

-- Images on boards are attachments: one belongs to exactly one task, meeting, note or
-- board. The CHECK cannot change in place, so the table is rebuilt (nothing references
-- it), as in 0015 and 0019.
CREATE TABLE attachments_new (
  id TEXT PRIMARY KEY,
  task_id TEXT REFERENCES tasks(id),
  meeting_id TEXT REFERENCES meetings(id),
  note_id TEXT REFERENCES notes(id),
  board_id TEXT REFERENCES boards(id),
  hash TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  CHECK ((task_id IS NOT NULL) + (meeting_id IS NOT NULL) + (note_id IS NOT NULL)
         + (board_id IS NOT NULL) = 1)
);
INSERT INTO attachments_new
    (id, task_id, meeting_id, note_id, hash, name, mime, size, created_at, updated_at,
     deleted_at)
  SELECT id, task_id, meeting_id, note_id, hash, name, mime, size, created_at, updated_at,
         deleted_at
  FROM attachments;
DROP TABLE attachments;
ALTER TABLE attachments_new RENAME TO attachments;
CREATE INDEX attachments_task ON attachments(task_id);
CREATE INDEX attachments_meeting ON attachments(meeting_id);
CREATE INDEX attachments_note ON attachments(note_id);
CREATE INDEX attachments_board ON attachments(board_id);
CREATE INDEX attachments_hash ON attachments(hash);
