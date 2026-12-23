//! The op engine: applies one change to a row and appends its `ops` entry (patch + inverse).
//!
//! Commands compile to [`Change`]s; undo and redo replay stored inverses through the same
//! path, so every write in the system is recorded the same way.

use std::collections::{BTreeSet, HashSet};

use rusqlite::types::{ToSql, ToSqlOutput, ValueRef};
use rusqlite::{OptionalExtension, Transaction, params_from_iter};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::clock::{Hlc, new_id};
use crate::error::{Error, Result};
use crate::model::{Id, Timestamp};

/// JSON object of column -> value.
pub(crate) type Patch = Map<String, Value>;

/// Binds a JSON patch value as a plain SQL value. (rusqlite's own impl stores strings
/// JSON-encoded, quotes included, which would break equality and foreign keys.)
pub(crate) struct Sql<'a>(pub &'a Value);

impl ToSql for Sql<'_> {
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        Ok(match self.0 {
            Value::Null => ToSqlOutput::Borrowed(ValueRef::Null),
            Value::Bool(b) => ToSqlOutput::from(i64::from(*b)),
            Value::Number(n) => match n.as_i64() {
                Some(i) => ToSqlOutput::from(i),
                None => ToSqlOutput::from(n.as_f64().unwrap_or(f64::NAN)),
            },
            Value::String(s) => ToSqlOutput::Borrowed(ValueRef::Text(s.as_bytes())),
            other => ToSqlOutput::from(other.to_string()),
        })
    }
}

/// Kinds of entity front ends get back in [`crate::Changes`] and events.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum EntityKind {
    Task,
    Project,
    Epic,
    Tag,
    View,
    Status,
    Attachment,
    TimeBlock,
    AgentSession,
    AgentNote,
    Meeting,
    TranscriptSegment,
    TerminalSession,
    NoteFolder,
    Note,
    TaskMark,
    Member,
    Comment,
    BoardFolder,
    Board,
    BoardElement,
    BoardComment,
}

/// What an op targets. `TaskTag` rows are links: `entity_id` is the task, the patch holds
/// `tag_id`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Entity {
    Task,
    Project,
    Epic,
    Tag,
    View,
    Status,
    TaskTag,
    Attachment,
    TimeBlock,
    AgentSession,
    AgentNote,
    Meeting,
    TranscriptSegment,
    TerminalSession,
    NoteFolder,
    Note,
    TaskMark,
    Member,
    Comment,
    BoardFolder,
    Board,
    BoardElement,
    BoardComment,
}

impl Entity {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::AgentSession => "agent_session",
            Self::AgentNote => "agent_note",
            Self::Task => "task",
            Self::Project => "project",
            Self::Epic => "epic",
            Self::Tag => "tag",
            Self::View => "view",
            Self::Status => "status",
            Self::TaskTag => "task_tag",
            Self::Attachment => "attachment",
            Self::TimeBlock => "time_block",
            Self::Meeting => "meeting",
            Self::TranscriptSegment => "transcript_segment",
            Self::TerminalSession => "terminal_session",
            Self::NoteFolder => "note_folder",
            Self::Note => "note",
            Self::TaskMark => "task_mark",
            Self::Member => "member",
            Self::Comment => "comment",
            Self::BoardFolder => "board_folder",
            Self::Board => "board",
            Self::BoardElement => "board_element",
            Self::BoardComment => "board_comment",
        }
    }

    pub(crate) fn parse(value: &str) -> Result<Self> {
        Ok(match value {
            "task" => Self::Task,
            "project" => Self::Project,
            "epic" => Self::Epic,
            "tag" => Self::Tag,
            "view" => Self::View,
            "status" => Self::Status,
            "task_tag" => Self::TaskTag,
            "attachment" => Self::Attachment,
            "time_block" => Self::TimeBlock,
            "agent_session" => Self::AgentSession,
            "agent_note" => Self::AgentNote,
            "meeting" => Self::Meeting,
            "transcript_segment" => Self::TranscriptSegment,
            "terminal_session" => Self::TerminalSession,
            "note_folder" => Self::NoteFolder,
            "note" => Self::Note,
            "task_mark" => Self::TaskMark,
            "member" => Self::Member,
            "comment" => Self::Comment,
            "board_folder" => Self::BoardFolder,
            "board" => Self::Board,
            "board_element" => Self::BoardElement,
            "board_comment" => Self::BoardComment,
            other => return Err(Error::invalid(format!("unknown op entity '{other}'"))),
        })
    }

    pub(crate) fn table(self) -> &'static str {
        match self {
            Self::Task => "tasks",
            Self::Project => "projects",
            Self::Epic => "epics",
            Self::Tag => "tags",
            Self::View => "views",
            Self::Status => "statuses",
            Self::TaskTag => "task_tags",
            Self::Attachment => "attachments",
            Self::TimeBlock => "time_blocks",
            Self::AgentSession => "agent_sessions",
            Self::AgentNote => "agent_notes",
            Self::Meeting => "meetings",
            Self::TranscriptSegment => "transcript_segments",
            Self::TerminalSession => "terminal_sessions",
            Self::NoteFolder => "note_folders",
            Self::Note => "notes",
            Self::TaskMark => "task_marks",
            Self::Member => "members",
            Self::Comment => "comments",
            Self::BoardFolder => "board_folders",
            Self::Board => "boards",
            Self::BoardElement => "board_elements",
            Self::BoardComment => "board_comments",
        }
    }

    /// Columns an op may write. Patch keys are checked against this before building SQL.
    pub(crate) fn columns(self) -> &'static [&'static str] {
        match self {
            Self::Task => &[
                "dependency_ids",
                "owner",
                "assignee_id",
                "reporter_id",
                "plan_skip_calendar",
                "due_skip_calendar",
                "milestone",
                "jira_key",
                "id",
                "project_id",
                "epic_id",
                "parent_id",
                "status_id",
                "title",
                "description",
                "priority",
                "due_date",
                "today_on",
                "estimate_min",
                "rank",
                "created_at",
                "updated_at",
                "completed_at",
                "deleted_at",
            ],
            Self::Project => &[
                "id",
                "parent_id",
                "name",
                "color",
                "icon",
                "rank",
                "archived_at",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::Epic => &[
                "color",
                "icon",
                "id",
                "project_id",
                "name",
                "description",
                "target_date",
                "state",
                "rank",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::Tag => &[
                "id",
                "name",
                "color",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::View => &[
                "id",
                "name",
                "spec",
                "rank",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::Status => &[
                "id",
                "project_id",
                "name",
                "category",
                "color",
                "rank",
                "wip_limit",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::TaskTag => &["tag_id"],
            Self::Attachment => &[
                "id",
                "task_id",
                "meeting_id",
                "note_id",
                "board_id",
                "hash",
                "name",
                "mime",
                "size",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::TimeBlock => &[
                "id",
                "task_id",
                "start_at",
                "end_at",
                "outcome",
                "skip_calendar",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::AgentSession => &[
                "id",
                "task_id",
                "device_id",
                "provider",
                "claude_session_id",
                "folder",
                "runtime",
                "permission_mode",
                "model",
                "prompt",
                "state",
                "started_at",
                "ended_at",
                "summary",
                "cost_usd_micros",
                "turns",
                "duration_ms",
                "error",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::AgentNote => &[
                "id",
                "session_id",
                "task_id",
                "body",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::Meeting => &[
                "id",
                "title",
                "started_at",
                "ended_at",
                "project_id",
                "epic_id",
                "task_id",
                "state",
                "participants",
                "notes",
                "summary",
                "transcribed_at",
                "validated_at",
                "speakers",
                "show_as",
                "private",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::TranscriptSegment => &[
                "id",
                "meeting_id",
                "start_ms",
                "end_ms",
                "speaker",
                "text",
                "edited",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::TerminalSession => &[
                "id",
                "claude_session_id",
                "device_id",
                "folder",
                "project_id",
                "task_id",
                "title",
                "model",
                "started_at",
                "ended_at",
                "cost_usd_micros",
                "duration_ms",
                "turns",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::NoteFolder => &[
                "id",
                "name",
                "parent_id",
                "rank",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::Note => &[
                "id",
                "title",
                "body",
                "folder_id",
                "task_id",
                "rank",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::TaskMark => &["id", "today_on", "created_at", "updated_at", "deleted_at"],
            Self::Member => &[
                "id",
                "name",
                "color",
                "picture",
                "role",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::Comment => &[
                "id",
                "task_id",
                "body",
                "author_id",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::BoardFolder => &[
                "id",
                "name",
                "parent_id",
                "rank",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::Board => &[
                "id",
                "title",
                "folder_id",
                "project_id",
                "epic_id",
                "task_id",
                "background",
                "is_template",
                "rank",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::BoardElement => &[
                "id",
                "board_id",
                "kind",
                "rank",
                "frame_id",
                "x",
                "y",
                "w",
                "h",
                "rotation",
                "shape",
                "stroke_color",
                "fill_color",
                "stroke_width",
                "font_size",
                "text_align",
                "style",
                "text",
                "points",
                "ref_id",
                "from_id",
                "from_anchor",
                "to_id",
                "to_anchor",
                "locked",
                "author_id",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
            Self::BoardComment => &[
                "id",
                "board_id",
                "element_id",
                "x",
                "y",
                "parent_id",
                "body",
                "author_id",
                "resolved_at",
                "created_at",
                "updated_at",
                "deleted_at",
            ],
        }
    }

    pub(crate) fn kind(self) -> EntityKind {
        match self {
            Self::Task | Self::TaskTag => EntityKind::Task,
            Self::Project => EntityKind::Project,
            Self::Epic => EntityKind::Epic,
            Self::Tag => EntityKind::Tag,
            Self::View => EntityKind::View,
            Self::Status => EntityKind::Status,
            Self::Attachment => EntityKind::Attachment,
            Self::TimeBlock => EntityKind::TimeBlock,
            Self::AgentSession => EntityKind::AgentSession,
            Self::AgentNote => EntityKind::AgentNote,
            Self::Meeting => EntityKind::Meeting,
            Self::TranscriptSegment => EntityKind::TranscriptSegment,
            Self::TerminalSession => EntityKind::TerminalSession,
            Self::NoteFolder => EntityKind::NoteFolder,
            Self::Note => EntityKind::Note,
            Self::TaskMark => EntityKind::TaskMark,
            Self::Member => EntityKind::Member,
            Self::Comment => EntityKind::Comment,
            Self::BoardFolder => EntityKind::BoardFolder,
            Self::Board => EntityKind::Board,
            Self::BoardElement => EntityKind::BoardElement,
            Self::BoardComment => EntityKind::BoardComment,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OpKind {
    Create,
    Update,
    Delete,
    Restore,
    Link,
    Unlink,
}

impl OpKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Create => "create",
            Self::Update => "update",
            Self::Delete => "delete",
            Self::Restore => "restore",
            Self::Link => "link",
            Self::Unlink => "unlink",
        }
    }

    pub(crate) fn parse(value: &str) -> Result<Self> {
        Ok(match value {
            "create" => Self::Create,
            "update" => Self::Update,
            "delete" => Self::Delete,
            "restore" => Self::Restore,
            "link" => Self::Link,
            "unlink" => Self::Unlink,
            other => return Err(Error::invalid(format!("unknown op kind '{other}'"))),
        })
    }

    /// The kind of op that undoes this one.
    pub(crate) fn inverse(self) -> Self {
        match self {
            Self::Create | Self::Restore => Self::Delete,
            Self::Delete => Self::Restore,
            Self::Update => Self::Update,
            Self::Link => Self::Unlink,
            Self::Unlink => Self::Link,
        }
    }
}

/// One row-level change to apply.
#[derive(Debug, Clone)]
pub(crate) struct Change {
    pub entity: Entity,
    pub entity_id: Id,
    pub kind: OpKind,
    pub patch: Patch,
}

impl Change {
    pub(crate) fn new(entity: Entity, id: &str, kind: OpKind, patch: Value) -> Self {
        let Value::Object(patch) = patch else {
            unreachable!("patches are built with json!({{...}})")
        };
        Self {
            entity,
            entity_id: id.to_owned(),
            kind,
            patch,
        }
    }
}

/// A write batch in progress: every change applied through it shares one `batch_id` and
/// lands in the caller's transaction.
pub(crate) struct Batch<'t, 'c> {
    pub tx: &'t Transaction<'c>,
    pub now: Timestamp,
    pub batch_id: String,
    clock: &'t mut Hlc,
    device_id: &'t str,
    pub touched: BTreeSet<(EntityKind, Id)>,
    pub last_seq: Option<i64>,
    /// Live rows of the team space this personal write may point at (ADR 033): checked by
    /// the caller against the team's database, which this transaction cannot see.
    pub linked: HashSet<Id>,
    /// The user writing this batch (ADR 033): recorded on every op. `None` in a personal
    /// space.
    pub author: Option<Id>,
    /// A create whose row is here, deleted, brings it back as the create describes it
    /// (ADR 043): what was shared to the team, taken back with an undo, and shared again.
    pub revive: bool,
}

impl<'t, 'c> Batch<'t, 'c> {
    pub(crate) fn new(
        tx: &'t Transaction<'c>,
        clock: &'t mut Hlc,
        device_id: &'t str,
        now: Timestamp,
    ) -> Self {
        Self {
            tx,
            now,
            batch_id: new_id(),
            clock,
            device_id,
            touched: BTreeSet::new(),
            last_seq: None,
            linked: HashSet::new(),
            author: None,
            revive: false,
        }
    }

    /// The device writing this batch.
    pub(crate) fn device_id(&self) -> &str {
        self.device_id
    }

    /// Applies a change and records it. Links that already exist (or unlinks of missing
    /// links) are no-ops and write no op.
    pub(crate) fn apply(&mut self, change: Change) -> Result<()> {
        let Change {
            entity,
            entity_id,
            mut kind,
            mut patch,
        } = change;
        if self.revive && kind == OpKind::Create && self.comes_back(entity, &entity_id)? {
            kind = OpKind::Restore;
            patch = self.whole_row(entity, &entity_id, patch)?;
        }
        let allowed = entity.columns();
        if let Some(bad) = patch.keys().find(|k| !allowed.contains(&k.as_str())) {
            return Err(Error::invalid(format!(
                "column '{bad}' cannot be written on {}",
                entity.as_str()
            )));
        }
        let table = entity.table();

        let inverse = match (entity, kind) {
            (Entity::TaskTag, OpKind::Link | OpKind::Unlink) => {
                let tag_id = patch
                    .get("tag_id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| Error::invalid("link needs a tag_id"))?;
                let sql = if kind == OpKind::Link {
                    "INSERT OR IGNORE INTO task_tags (task_id, tag_id) VALUES (?1, ?2)"
                } else {
                    "DELETE FROM task_tags WHERE task_id = ?1 AND tag_id = ?2"
                };
                if self.tx.execute(sql, [&entity_id, tag_id])? == 0 {
                    return Ok(());
                }
                patch.clone()
            }
            (Entity::TaskTag, _) | (_, OpKind::Link | OpKind::Unlink) => {
                return Err(Error::invalid(format!(
                    "op '{}' does not apply to {}",
                    kind.as_str(),
                    entity.as_str()
                )));
            }
            (_, OpKind::Create) => {
                let mut row = patch.clone();
                row.insert("id".into(), Value::String(entity_id.clone()));
                let cols: Vec<&str> = row.keys().map(String::as_str).collect();
                let marks = vec!["?"; cols.len()].join(", ");
                let sql = format!("INSERT INTO {table} ({}) VALUES ({marks})", cols.join(", "));
                self.tx
                    .execute(&sql, params_from_iter(row.values().map(Sql)))
                    .map_err(|e| match e {
                        rusqlite::Error::SqliteFailure(f, _)
                            if f.code == rusqlite::ErrorCode::ConstraintViolation =>
                        {
                            Error::invalid(format!(
                                "cannot create {} {entity_id}: {e}",
                                entity.as_str()
                            ))
                        }
                        other => other.into(),
                    })?;
                let mut inv = Patch::new();
                inv.insert("deleted_at".into(), json!(self.now));
                inv
            }
            (_, OpKind::Update | OpKind::Delete | OpKind::Restore) => {
                if patch.is_empty() {
                    return Ok(());
                }
                let previous = self.read_fields(entity, &entity_id, &patch)?;
                let sets: Vec<String> = patch.keys().map(|k| format!("{k} = ?")).collect();
                let sql = format!("UPDATE {table} SET {} WHERE id = ?", sets.join(", "));
                let id_value = Value::String(entity_id.clone());
                let values = patch.values().chain(std::iter::once(&id_value)).map(Sql);
                self.tx.execute(&sql, params_from_iter(values))?;
                previous
            }
        };

        let hlc = self.clock.tick(self.now);
        for field in clock_fields(entity, &patch) {
            bump_clock(self.tx, entity, &entity_id, field, &hlc)?;
        }
        self.tx.execute(
            "INSERT INTO ops (op_id, device_id, hlc, entity, entity_id, kind, patch, inverse, batch_id,
                              author_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            rusqlite::params![
                new_id(),
                self.device_id,
                hlc,
                entity.as_str(),
                entity_id,
                kind.as_str(),
                Value::Object(patch).to_string(),
                Value::Object(inverse).to_string(),
                self.batch_id,
                self.author,
            ],
        )?;
        self.last_seq = Some(self.tx.last_insert_rowid());
        self.touched.insert((entity.kind(), entity_id));
        Ok(())
    }

    /// Whether a row is here to bring back: deleted, or an element an undo left alone on a
    /// deleted board, as a teammate had deleted and restored it.
    fn comes_back(&self, entity: Entity, id: &str) -> Result<bool> {
        if entity == Entity::TaskTag || !entity.columns().contains(&"deleted_at") {
            return Ok(false);
        }
        let row = read_row(self.tx, entity, id, &["deleted_at"])?;
        Ok(row
            .is_some_and(|row| entity == Entity::BoardElement || row["deleted_at"] != Value::Null))
    }

    /// A create's patch with the columns it leaves out at their defaults, where the row
    /// holds something else: the row as the create alone would have made it.
    fn whole_row(&self, entity: Entity, id: &str, mut patch: Patch) -> Result<Patch> {
        let mut stmt = self
            .tx
            .prepare_cached("SELECT name, dflt_value, \"notnull\" FROM pragma_table_info(?1)")?;
        let defaults = stmt
            .query_map([entity.table()], |r| {
                Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?))
            })?
            .collect::<rusqlite::Result<Vec<(String, Option<String>, bool)>>>()?;
        let columns = entity.columns();
        let current = read_row(self.tx, entity, id, columns)?.unwrap_or_default();
        for (name, default, required) in defaults {
            if name == "id" || patch.contains_key(&name) || !columns.contains(&name.as_str()) {
                continue;
            }
            let value = match default {
                None if required => continue,
                None => Value::Null,
                Some(literal) => match literal.strip_prefix('\'') {
                    Some(text) => Value::String(text.trim_end_matches('\'').replace("''", "'")),
                    None => serde_json::from_str(&literal.to_lowercase()).unwrap_or(Value::Null),
                },
            };
            let same = match (current.get(&name).and_then(Value::as_f64), value.as_f64()) {
                (Some(a), Some(b)) => a == b,
                _ => current.get(&name) == Some(&value),
            };
            if !same {
                patch.insert(name, value);
            }
        }
        Ok(patch)
    }

    /// Current values of the patched columns: the op's inverse.
    fn read_fields(&self, entity: Entity, id: &str, patch: &Patch) -> Result<Patch> {
        let cols: Vec<&str> = patch.keys().map(String::as_str).collect();
        read_row(self.tx, entity, id, &cols)?.ok_or_else(|| Error::not_found(entity.as_str(), id))
    }
}

/// Values of `cols` in a row (an empty patch when `cols` is empty), or `None` when the row
/// does not exist.
pub(crate) fn read_row(
    tx: &Transaction<'_>,
    entity: Entity,
    id: &str,
    cols: &[&str],
) -> Result<Option<Patch>> {
    let list = if cols.is_empty() {
        "1".to_owned()
    } else {
        cols.join(", ")
    };
    let sql = format!("SELECT {list} FROM {} WHERE id = ?1", entity.table());
    let row = tx
        .query_row(&sql, [id], |r| {
            let mut out = Patch::new();
            for (i, col) in cols.iter().enumerate() {
                let value = match r.get_ref(i)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(n) => json!(n),
                    ValueRef::Real(f) => json!(f),
                    ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into()),
                    ValueRef::Blob(_) => Value::Null,
                };
                out.insert((*col).to_owned(), value);
            }
            Ok(out)
        })
        .optional()?;
    Ok(row)
}

/// The fields an op writes, as `field_clocks` names them: the patch keys, or the tag id
/// for a tag link (each task-tag pair is one field).
pub(crate) fn clock_fields(entity: Entity, patch: &Patch) -> Vec<&str> {
    if entity == Entity::TaskTag {
        patch
            .get("tag_id")
            .and_then(Value::as_str)
            .into_iter()
            .collect()
    } else {
        patch.keys().map(String::as_str).collect()
    }
}

/// HLC of the latest write to a field, if any.
pub(crate) fn field_clock(
    tx: &Transaction<'_>,
    entity: Entity,
    id: &str,
    field: &str,
) -> Result<Option<String>> {
    Ok(tx
        .prepare_cached(
            "SELECT hlc FROM field_clocks WHERE entity = ?1 AND entity_id = ?2 AND field = ?3",
        )?
        .query_row([entity.as_str(), id, field], |r| r.get(0))
        .optional()?)
}

/// Records a write to a field, keeping the newest HLC.
pub(crate) fn bump_clock(
    tx: &Transaction<'_>,
    entity: Entity,
    id: &str,
    field: &str,
    hlc: &str,
) -> Result<()> {
    tx.prepare_cached(
        "INSERT INTO field_clocks (entity, entity_id, field, hlc) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (entity, entity_id, field) DO UPDATE SET hlc = excluded.hlc
         WHERE excluded.hlc > field_clocks.hlc",
    )?
    .execute([entity.as_str(), id, field, hlc])?;
    Ok(())
}

/// A stored op, read back for undo and redo.
pub(crate) struct StoredOp {
    pub entity: Entity,
    pub entity_id: Id,
    pub kind: OpKind,
    pub inverse: Patch,
    pub hlc: String,
}

/// Ops of a batch, newest first (the order to undo them in).
pub(crate) fn batch_ops(tx: &Transaction<'_>, batch_id: &str) -> Result<Vec<StoredOp>> {
    let mut stmt = tx.prepare(
        "SELECT entity, entity_id, kind, inverse, hlc FROM ops WHERE batch_id = ?1
         ORDER BY seq DESC",
    )?;
    let rows = stmt.query_map([batch_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
        ))
    })?;
    let mut ops = Vec::new();
    for row in rows {
        let (entity, entity_id, kind, inverse, hlc) = row?;
        ops.push(StoredOp {
            entity: Entity::parse(&entity)?,
            entity_id,
            kind: OpKind::parse(&kind)?,
            inverse: serde_json::from_str(&inverse)?,
            hlc,
        });
    }
    Ok(ops)
}
