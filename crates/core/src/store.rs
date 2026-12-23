//! The public entry point: one `Store` per database, owned by an adapter.

use std::collections::{BTreeSet, HashSet};
use std::path::Path;
use std::sync::mpsc::Receiver;

use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

use crate::boards::{BoardCard, BoardContent, BoardHit};
use crate::clock::{Hlc, now_ms};
use crate::commands::{self, Command};
use crate::error::{Error, Result};
use crate::events::{Changed, EntityRef, EventBus};
use crate::files::FileStore;
use crate::history::{self, History};
use crate::model::{
    AgentNote, AgentRuntime, AgentSession, Attachment, Epic, Id, Meeting, Member, MemberRole, Note,
    NoteFolder, Project, ProjectFolder, SessionState, Snapshot, Status, Tag, Task, TaskMark,
    TerminalSession, TimeBlock, TranscriptSegment, View,
};
use crate::ops::{Batch, EntityKind};
use crate::sync::{self, Merged, OpsPage, SyncOp};
use crate::{db, query};

/// Entities changed by one batch, as they are after it (deleted ones have `deleted_at` set),
/// so a front end can reconcile its optimistic state.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Changes {
    /// `None` when nothing changed (no op was written).
    pub batch_id: Option<Id>,
    pub op_seq: Option<i64>,
    pub tasks: Vec<Task>,
    pub projects: Vec<Project>,
    pub epics: Vec<Epic>,
    pub tags: Vec<Tag>,
    pub views: Vec<View>,
    pub statuses: Vec<Status>,
    pub attachments: Vec<Attachment>,
    pub time_blocks: Vec<TimeBlock>,
    pub agent_sessions: Vec<AgentSession>,
    pub agent_notes: Vec<AgentNote>,
    pub meetings: Vec<Meeting>,
    /// Transcript segments written (Scribe): not in the snapshot, read per meeting.
    #[serde(default)]
    pub transcript_segments: Vec<TranscriptSegment>,
    #[serde(default)]
    pub terminal_sessions: Vec<TerminalSession>,
    #[serde(default)]
    pub note_folders: Vec<NoteFolder>,
    #[serde(default)]
    pub notes: Vec<Note>,
    /// Marks on team tasks (ADR 033). Not sent to front ends: [`crate::Spaces`] shows
    /// them as the tasks' `today_on`.
    #[serde(skip)]
    pub task_marks: Vec<TaskMark>,
    /// Members of a team space written (ADR 033).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub members: Vec<Member>,
    /// Comments written (ADR 033).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub comments: Vec<crate::model::Comment>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub board_folders: Vec<crate::boards::BoardFolder>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub boards: Vec<crate::boards::Board>,
    /// Elements and comments of boards written (ADR 043): not in the snapshot, read per
    /// board.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub board_elements: Vec<crate::boards::BoardElement>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub board_comments: Vec<crate::boards::BoardComment>,
    /// Ids of the entities above that live in the team space (ADR 033), so a front end
    /// knows where each row is. Empty without a team. Board elements and comments are not
    /// listed: they live where their board does.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub team_ids: Vec<Id>,
}

impl Changes {
    pub fn is_empty(&self) -> bool {
        self.batch_id.is_none()
    }
}

/// A file in this replica's attachment folder (Settings → Files, ADR 023).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct StoredFileInfo {
    pub hash: String,
    pub size: i64,
    pub stored_at: i64,
    /// A live attachment of a live task uses it.
    pub in_use: bool,
}

/// What [`Store::purge_files`] did.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct PurgeReport {
    /// Files deleted from this folder.
    pub removed: u32,
    pub freed_bytes: i64,
    /// Files left because a live attachment still uses them.
    pub in_use: u32,
}

/// Owns the database connection. Not thread-safe by itself: adapters wrap it in a mutex.
pub struct Store {
    conn: Connection,
    device_id: String,
    clock: Hlc,
    history: History,
    events: EventBus,
    /// Attachment content; `attachments/` next to the database file.
    files: Option<FileStore>,
    /// Added to the system clock (see [`Store::set_clock_offset`]).
    clock_offset_ms: i64,
    data_version: i64,
    /// The newest op `seq` already checked for outside writes.
    seen_seq: i64,
    /// Batches this store wrote since that check, so they are not taken for outside ones.
    own_batches: HashSet<String>,
    /// Team rows the next write may point at ([`Store::execute_linked`]).
    linked: HashSet<Id>,
    /// Whether the next write may bring back deleted rows ([`Store::execute_sharing`]).
    revive: bool,
    /// The user this store writes as (ADR 033): the team member, in a team space.
    author: Option<Id>,
    /// Whether applying remote ops repairs the merged state here (ADR 015). A device's
    /// copy of a team space leaves it to the server (ADR 033).
    repairs: bool,
}

/// Name of the attachment folder, next to the database and inside backup folders.
pub const ATTACHMENTS_DIR: &str = "attachments";

impl Store {
    /// Opens or creates the database at `path`, migrating it (after a backup) if needed.
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        let store = Self::from_connection(db::open_file(path)?)?;
        let dir = path.parent().unwrap_or_else(|| Path::new("."));
        Ok(store.with_files(dir.join(ATTACHMENTS_DIR)))
    }

    /// Keeps attachment content in `dir` (an in-memory store has none until set).
    pub fn with_files(mut self, dir: impl Into<std::path::PathBuf>) -> Self {
        self.files = Some(FileStore::new(dir));
        self
    }

    /// The attachment content folder.
    pub fn files(&self) -> Result<&FileStore> {
        self.files
            .as_ref()
            .ok_or_else(|| Error::invalid("this store has no attachment folder"))
    }

    /// A throwaway database, for tests.
    pub fn open_in_memory() -> Result<Self> {
        Self::from_connection(db::open_in_memory()?)
    }

    fn from_connection(conn: Connection) -> Result<Self> {
        let data_version = conn.query_row("PRAGMA data_version", [], |r| r.get(0))?;
        let device_id = db::device_id(&conn)?;
        let clock = Hlc::new(device_id.clone(), db::last_hlc(&conn)?.as_deref());
        let seen_seq = conn.query_row("SELECT COALESCE(MAX(seq), 0) FROM ops", [], |r| r.get(0))?;
        Ok(Self {
            seen_seq,
            own_batches: HashSet::new(),
            linked: HashSet::new(),
            revive: false,
            author: None,
            repairs: true,
            conn,
            device_id,
            clock,
            history: History::default(),
            events: EventBus::default(),
            files: None,
            clock_offset_ms: 0,
            data_version,
        })
    }

    pub(crate) fn conn(&self) -> &Connection {
        &self.conn
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    /// Writes every later op as `author` (a member id; ADR 033). A team space's store is
    /// set to the signed-in user; a personal space has none.
    pub fn set_author(&mut self, author: Option<Id>) {
        self.author = author;
    }

    pub fn author(&self) -> Option<&str> {
        self.author.as_deref()
    }

    /// Whether [`Store::apply_remote`] repairs merged states (on by default). Off for a
    /// device's copy of a team space, whose server repairs for everyone (ADR 033).
    pub fn set_repairs(&mut self, repairs: bool) {
        self.repairs = repairs;
    }

    /// What teammates did for this store's author since op `after` (ADR 033): mentions and
    /// assignments, newest first. Empty without an author or when they are not a member.
    pub fn notices(&self, after: i64, limit: u32) -> Result<Vec<query::Notice>> {
        let Some(me) = &self.author else {
            return Ok(Vec::new());
        };
        let Ok(member) = query::member(&self.conn, me) else {
            return Ok(Vec::new());
        };
        query::notices(&self.conn, me, &member.name, after, limit)
    }

    /// What this store's author may do in the team space (ADR 048), as their member row
    /// says. `None` without an author, or before their row was pulled.
    pub fn author_role(&self) -> Option<MemberRole> {
        let member = query::member(&self.conn, self.author.as_deref()?).ok()?;
        Some(member.role)
    }

    /// Whether something waits to be sent that the server takes from no viewer (ADR 048):
    /// an edit by this store's author of anything but a comment, made before their role
    /// changed. The server refuses the whole push, so sync would stop on it for good.
    pub fn unsent_edits(&self) -> Result<bool> {
        let mut after = sync::state(&self.conn, sync::PUSHED_SEQ)?;
        loop {
            let page = sync::ops_after(&self.conn, after, 1_000, true)?;
            if page
                .ops
                .iter()
                .any(|op| op.author_id == self.author && !op.is_comment())
            {
                return Ok(true);
            }
            if !page.more {
                return Ok(false);
            }
            after = page.last_seq;
        }
    }

    /// Whether the next undo (or redo) only touches comments (ADR 048).
    pub(crate) fn next_step_is_comments(&self, undo: bool) -> Result<bool> {
        let next = if undo {
            self.history.next_undo()
        } else {
            self.history.next_redo()
        };
        let Some(batch_id) = next else {
            return Ok(true);
        };
        Ok(!self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM ops WHERE batch_id = ?1
                            AND entity NOT IN ('comment', 'board_comment'))",
            [batch_id],
            |r| r.get::<_, bool>(0),
        )?)
    }

    /// Drops the next undo (or redo) step: it can never apply now.
    pub(crate) fn drop_next_step(&mut self, undo: bool) {
        if undo {
            self.history.did_undo(None);
        } else {
            self.history.did_redo(None);
        }
    }

    /// Who wrote a board comment.
    pub(crate) fn board_comment_author(&self, id: &str) -> Result<Option<Id>> {
        Ok(crate::boards::comment(&self.conn, id)?.author_id)
    }

    /// Live members of a team space, by name (ADR 033).
    pub fn members(&self) -> Result<Vec<crate::model::Member>> {
        query::members(&self.conn)
    }

    /// Where a member's picture is on disk (ADR 047): only a hash a live member names
    /// resolves, never any other file of the store.
    pub fn member_picture_path(&self, hash: &str) -> Result<std::path::PathBuf> {
        let named: bool = self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM members WHERE picture = ?1 AND deleted_at IS NULL)",
            [hash],
            |r| r.get(0),
        )?;
        if !named {
            return Err(Error::not_found("member picture", hash));
        }
        let path = self.files()?.path(hash)?;
        if !path.is_file() {
            return Err(Error::not_found("member picture file", hash));
        }
        Ok(path)
    }

    /// Runs one command as an undoable batch.
    pub fn execute(&mut self, command: Command) -> Result<Changes> {
        self.execute_all(vec![command])
    }

    /// Runs several commands atomically as one undoable batch: all apply or none do.
    pub fn execute_all(&mut self, commands: Vec<Command>) -> Result<Changes> {
        let changes = self.run_commands(commands)?;
        if let Some(batch_id) = &changes.batch_id {
            self.history.record(batch_id.clone());
        }
        Ok(changes)
    }

    /// Runs commands atomically like [`Store::execute_all`], but keeps them out of the
    /// undo history: bookkeeping such as an agent session starting or ending, which the
    /// user did not do and should not undo with their own edits.
    pub fn execute_without_undo(&mut self, commands: Vec<Command>) -> Result<Changes> {
        self.run_commands(commands)
    }

    /// Like [`Store::execute_all`], for a personal write that points at rows of the team
    /// space: `linked` holds the ids of those rows the caller found live there (ADR 033).
    pub fn execute_linked(
        &mut self,
        commands: Vec<Command>,
        linked: HashSet<Id>,
    ) -> Result<Changes> {
        self.linked = linked;
        let result = self.execute_all(commands);
        self.linked = HashSet::new();
        result
    }

    /// Like [`Store::execute_all`], for rows shared to this team space: those shared before
    /// and taken back with an undo are still here, deleted, under the same ids. Creating
    /// them again brings them back.
    pub(crate) fn execute_sharing(&mut self, commands: Vec<Command>) -> Result<Changes> {
        self.revive = true;
        let result = self.execute_all(commands);
        self.revive = false;
        result
    }

    fn run_commands(&mut self, commands: Vec<Command>) -> Result<Changes> {
        // An attachment row must name content that is actually stored.
        for command in &commands {
            if let Command::CreateAttachment { attachment } = command
                && !self.files()?.contains(&attachment.hash)
            {
                return Err(Error::invalid(format!(
                    "no stored file has hash {}; store it before attaching it",
                    attachment.hash
                )));
            }
        }
        self.write(|b| {
            commands
                .into_iter()
                .try_for_each(|command| commands::run(b, command))
        })
    }

    // -----------------------------------------------------------------------------------
    // Agent sessions (docs/adr/017-agent-sessions.md)

    /// Marks this device's `running` sessions `interrupted`: at start-up, no process of
    /// a previous run survives. Not undoable.
    pub fn interrupt_running_sessions(&mut self) -> Result<Changes> {
        let ids: Vec<Id> = {
            let mut stmt = self.conn.prepare(
                "SELECT id FROM agent_sessions
                 WHERE device_id = ?1 AND state = 'running' AND deleted_at IS NULL ORDER BY id",
            )?;
            let rows = stmt.query_map([&self.device_id], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        self.execute_without_undo(
            ids.into_iter()
                .map(|id| Command::UpdateAgentSession {
                    id,
                    changes: vec![commands::AgentSessionChange::State(
                        SessionState::Interrupted,
                    )],
                })
                .collect(),
        )
    }

    /// One session, deleted ones included.
    pub fn agent_session(&self, id: &str) -> Result<AgentSession> {
        query::agent_session(&self.conn, id)
    }

    /// The newest `limit` live notes of a task (or of one of its sessions), oldest first.
    pub fn agent_notes(
        &self,
        task_id: &str,
        session_id: Option<&str>,
        limit: u32,
    ) -> Result<Vec<AgentNote>> {
        query::agent_notes(&self.conn, task_id, session_id, limit)
    }

    /// Markdown context for an agent working on a task: the task, its containers,
    /// hierarchy, dependencies and earlier sessions (docs/adr/017).
    pub fn agent_brief(&self, task_id: &str) -> Result<String> {
        crate::brief::brief(&self.conn, task_id)
    }

    /// This device's working folders, by project.
    pub fn project_folders(&self) -> Result<Vec<ProjectFolder>> {
        query::project_folders(&self.conn)
    }

    /// Sets (or with `None`, clears) this device's folder for a project. Device
    /// configuration: written directly, not synced, exported or undoable.
    pub fn set_project_folder(
        &mut self,
        project_id: &str,
        folder: Option<(String, AgentRuntime)>,
    ) -> Result<()> {
        match folder {
            None => {
                self.conn.execute(
                    "DELETE FROM project_folders WHERE project_id = ?1",
                    [project_id],
                )?;
            }
            Some((path, runtime)) => {
                let project = query::project(&self.conn, project_id)?;
                if project.deleted_at.is_some() {
                    return Err(Error::not_found("project", project_id));
                }
                let path = path.trim();
                if path.is_empty() {
                    return Err(Error::invalid("folder cannot be empty"));
                }
                self.conn.execute(
                    "INSERT INTO project_folders (project_id, path, runtime, updated_at)
                     VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT (project_id) DO UPDATE SET path = excluded.path,
                       runtime = excluded.runtime, updated_at = excluded.updated_at",
                    rusqlite::params![project_id, path, runtime.as_str(), self.now()],
                )?;
            }
        }
        Ok(())
    }

    pub fn can_undo(&self) -> bool {
        self.history.next_undo().is_some()
    }

    pub fn can_redo(&self) -> bool {
        self.history.next_redo().is_some()
    }

    /// Undoes the last batch of this session. `None` when there is nothing to undo.
    pub fn undo(&mut self) -> Result<Option<Changes>> {
        let Some(batch_id) = self.history.next_undo().map(str::to_owned) else {
            return Ok(None);
        };
        let guarded = self.author.is_some();
        let changes = match self.write(|b| history::replay(b, &batch_id, guarded)) {
            Ok(changes) => changes,
            Err(e @ Error::Invalid(_)) => {
                // It can never apply now: drop it, or every later undo stops on it.
                self.history.did_undo(None);
                return Err(e);
            }
            Err(e) => return Err(e),
        };
        self.history.did_undo(changes.batch_id.clone());
        Ok(Some(changes))
    }

    /// Re-applies the last undone batch. `None` when there is nothing to redo.
    pub fn redo(&mut self) -> Result<Option<Changes>> {
        let Some(batch_id) = self.history.next_redo().map(str::to_owned) else {
            return Ok(None);
        };
        let guarded = self.author.is_some();
        let changes = match self.write(|b| history::replay(b, &batch_id, guarded)) {
            Ok(changes) => changes,
            Err(e @ Error::Invalid(_)) => {
                self.history.did_redo(None);
                return Err(e);
            }
            Err(e) => return Err(e),
        };
        self.history.did_redo(changes.batch_id.clone());
        Ok(Some(changes))
    }

    /// Reverts one earlier batch (a change an agent reports, by its `batch_id`) as a new
    /// batch, outside the undo history. Refused when the batch is unknown, or when a later
    /// op (from any batch or device) touched a row it changed: reverting would undo that
    /// later edit too. Revert newer changes first. A batch already reverted counts as
    /// changed since.
    pub fn revert_batch(&mut self, batch_id: &str) -> Result<Changes> {
        let (count, last): (i64, Option<i64>) = self.conn.query_row(
            "SELECT COUNT(*), MAX(seq) FROM ops WHERE batch_id = ?1",
            [batch_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let Some(last) = last.filter(|_| count > 0) else {
            return Err(Error::not_found("change", batch_id));
        };
        let changed: Vec<(String, String)> = {
            let mut stmt = self.conn.prepare(
                "SELECT DISTINCT later.entity, later.entity_id FROM ops later
                 WHERE later.seq > ?2 AND later.batch_id IS NOT ?1
                   AND EXISTS (SELECT 1 FROM ops mine WHERE mine.batch_id = ?1
                               AND mine.entity = later.entity
                               AND mine.entity_id = later.entity_id)
                 ORDER BY later.entity, later.entity_id",
            )?;
            let rows = stmt.query_map(rusqlite::params![batch_id, last], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        if !changed.is_empty() {
            let names: Vec<String> = changed
                .iter()
                .map(|(entity, id)| format!("{entity} {id}"))
                .collect();
            return Err(Error::invalid(format!(
                "cannot undo change {batch_id}: {} changed since (or it was already undone); \
                 undo the newer changes first",
                names.join(", ")
            )));
        }
        let guarded = self.author.is_some();
        self.write(|b| history::replay(b, batch_id, guarded))
    }

    /// Every live entity, for hydrating a front end.
    pub fn snapshot(&self) -> Result<Snapshot> {
        query::snapshot(&self.conn)
    }

    /// The rows of a list view (grouped, sorted, subtasks under their parent).
    pub fn list_rows(
        &self,
        spec: &crate::model::ViewSpec,
        options: &crate::views::ViewOptions,
    ) -> Result<Vec<crate::views::ViewRow>> {
        Ok(crate::views::list_rows(&self.snapshot()?, spec, options))
    }

    /// The columns, lanes and cards of a board view.
    pub fn board(
        &self,
        spec: &crate::model::ViewSpec,
        options: &crate::views::ViewOptions,
    ) -> Result<crate::views::Board> {
        Ok(crate::views::board(&self.snapshot()?, spec, options))
    }

    /// Like [`Store::snapshot`], keeping time blocks and agent sessions of tasks deleted
    /// here: the spaces layer decides, from both spaces, which to show (ADR 033).
    pub(crate) fn snapshot_keeping_task_rows(&self) -> Result<Snapshot> {
        query::snapshot_with(&self.conn, true)
    }

    /// Any task, deleted ones included.
    pub fn task(&self, id: &str) -> Result<Task> {
        query::task(&self.conn, id)
    }

    /// The column with this id, deleted ones included; `None` when there is none.
    pub fn status(&self, id: &str) -> Result<Option<Status>> {
        match query::status(&self.conn, id) {
            Ok(status) => Ok(Some(status)),
            Err(Error::NotFound { .. }) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Live marks on team tasks (ADR 033).
    pub fn task_marks(&self) -> Result<Vec<TaskMark>> {
        query::task_marks(&self.conn)
    }

    /// Ids of every live task.
    pub(crate) fn live_task_ids(&self) -> Result<HashSet<Id>> {
        let mut stmt = self
            .conn
            .prepare_cached("SELECT id FROM tasks WHERE deleted_at IS NULL")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Whether `id` is a live task, project or epic here: a row another space may point at.
    pub(crate) fn is_live_container(&self, id: &str) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM tasks WHERE id = ?1 AND deleted_at IS NULL)
                 OR EXISTS (SELECT 1 FROM projects WHERE id = ?1 AND deleted_at IS NULL)
                 OR EXISTS (SELECT 1 FROM epics WHERE id = ?1 AND deleted_at IS NULL)",
            [id],
            |r| r.get(0),
        )?)
    }

    /// Whether a row with `id` lives in this database (live or deleted). Ids are UUIDs,
    /// unique across tables and spaces, so this tells which space owns a row. A shared
    /// row's old copy stays deleted in the personal space: prefer a live owner.
    pub(crate) fn holds(&self, id: &str, live_only: bool) -> Result<bool> {
        const TABLES: &[&str] = &[
            "tasks",
            "projects",
            "epics",
            "tags",
            "statuses",
            "views",
            "attachments",
            "time_blocks",
            "agent_sessions",
            "agent_notes",
            "meetings",
            "transcript_segments",
            "terminal_sessions",
            "note_folders",
            "notes",
            "task_marks",
            "comments",
            "board_folders",
            "boards",
            "board_elements",
            "board_comments",
        ];
        let live = if live_only {
            " AND deleted_at IS NULL"
        } else {
            ""
        };
        let sql = TABLES
            .iter()
            .map(|t| format!("EXISTS (SELECT 1 FROM {t} WHERE id = ?1{live})"))
            .collect::<Vec<_>>()
            .join(" OR ");
        Ok(self
            .conn
            .prepare_cached(&format!("SELECT {sql}"))?
            .query_row([id], |r| r.get(0))?)
    }

    /// The roadmap a spec shows, ready to draw (ADR 035): see [`crate::roadmap_image`].
    pub fn roadmap_image(
        &self,
        spec: &crate::model::ViewSpec,
        options: &crate::roadmap::RoadmapOptions,
    ) -> Result<crate::roadmap_image::RoadmapImage> {
        let snapshot = self.snapshot()?;
        crate::roadmap::roadmap_image(crate::roadmap::RoadmapData::of(&snapshot), spec, options)
    }

    /// Live task ids matching all words of `text` (prefix match), best first.
    pub fn search(&self, text: &str, limit: u32) -> Result<Vec<Id>> {
        query::search(&self.conn, text, limit)
    }

    /// One meeting, deleted ones included.
    pub fn meeting(&self, id: &str) -> Result<Meeting> {
        query::meeting(&self.conn, id)
    }

    /// A meeting's transcript, in time order (Scribe; not part of the snapshot).
    pub fn transcript(&self, meeting_id: &str) -> Result<Vec<TranscriptSegment>> {
        query::meeting(&self.conn, meeting_id)?;
        query::transcript(&self.conn, meeting_id)
    }

    /// Transcript lines of live meetings matching every word of `text`, best first.
    pub fn search_transcripts(&self, text: &str, limit: u32) -> Result<Vec<query::TranscriptHit>> {
        query::search_transcripts(&self.conn, text, limit)
    }

    /// Live notes matching every word of `text` in their title or body, best first.
    pub fn search_notes(&self, text: &str, limit: u32) -> Result<Vec<crate::notes::NoteHit>> {
        crate::notes::search_notes(&self.conn, text, limit)
    }

    /// Everything live on a live board (ADR 043; not part of the snapshot).
    pub fn board_elements(&self, board_id: &str) -> Result<BoardContent> {
        crate::boards::content(&self.conn, board_id)
    }

    /// Whether there is a live board with this id.
    pub fn has_board(&self, board_id: &str) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM boards WHERE id = ?1 AND deleted_at IS NULL)",
            [board_id],
            |r| r.get(0),
        )?)
    }

    /// What ops after `after_seq` (the `head` of an earlier read) changed on a board,
    /// deleted elements and comments included.
    pub fn board_changes(&self, board_id: &str, after_seq: i64) -> Result<BoardContent> {
        crate::boards::changes(&self.conn, board_id, after_seq)
    }

    /// A board as the guest of a share link sees it (ADR 046): everything on it, or with
    /// `after` (the `head` of an earlier read) what changed since, deleted elements included.
    /// Comments are left out; task and note cards come as their faces.
    pub fn guest_board(
        &self,
        board_id: &str,
        mode: crate::boards::ShareMode,
        after: Option<i64>,
    ) -> Result<crate::boards::GuestBoard> {
        let board = crate::boards::board(&self.conn, board_id)?;
        let content = match after {
            Some(after) => crate::boards::changes(&self.conn, board_id, after)?,
            None => crate::boards::content(&self.conn, board_id)?,
        };
        let today = crate::clock::utc_date(crate::clock::now_ms());
        Ok(crate::boards::GuestBoard {
            board_id: board.id,
            title: board.title,
            background: board.background,
            mode,
            elements: content.elements,
            cards: crate::boards::guest_cards(&self.conn, board_id, &today)?,
            head: content.head,
        })
    }

    /// Whether a live image element of the board shows this attachment.
    pub fn board_shows_image(&self, board_id: &str, attachment_id: &str) -> Result<bool> {
        crate::boards::shows_image(&self.conn, board_id, attachment_id)
    }

    /// Live boards matching every word of `text`, by title, then by an element's text.
    pub fn search_boards(&self, text: &str, limit: u32) -> Result<Vec<BoardHit>> {
        crate::boards::search(&self.conn, text, limit)
    }

    /// The live boards with a card of a task or a note.
    pub fn boards_showing(&self, ref_id: &str) -> Result<Vec<BoardCard>> {
        crate::boards::showing(&self.conn, ref_id)
    }

    /// Whether `id` is a live task (`note`: a live note) here: what a card on a board of
    /// another space may show.
    pub(crate) fn is_live_card(&self, id: &str, note: bool) -> Result<bool> {
        let table = if note { "notes" } else { "tasks" };
        Ok(self.conn.query_row(
            &format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE id = ?1 AND deleted_at IS NULL)"),
            [id],
            |r| r.get(0),
        )?)
    }

    /// Live meetings by start; with `link` (`("project" | "epic" | "task", id)`), only
    /// those linked to it.
    pub fn meetings(&self, link: Option<(&str, &str)>) -> Result<Vec<Meeting>> {
        query::meetings(&self.conn, link)
    }

    /// One attachment (deleted ones included), e.g. to serve or open its file.
    pub fn attachment(&self, id: &str) -> Result<Attachment> {
        query::attachment(&self.conn, id)
    }

    /// Where an attachment's content is on disk.
    pub fn attachment_path(&self, id: &str) -> Result<std::path::PathBuf> {
        let attachment = self.attachment(id)?;
        let path = self.files()?.path(&attachment.hash)?;
        if !path.is_file() {
            return Err(Error::not_found("attachment file", attachment.hash));
        }
        Ok(path)
    }

    /// Hashes named by live attachments and live members' pictures (ADR 047) whose content
    /// is missing (e.g. after importing an export without its attachment folder).
    pub fn missing_files(&self) -> Result<Vec<String>> {
        let files = self.files()?;
        let mut stmt = self.conn.prepare(
            "SELECT hash FROM attachments WHERE deleted_at IS NULL \
             UNION SELECT picture FROM members WHERE deleted_at IS NULL AND picture IS NOT NULL \
             ORDER BY 1",
        )?;
        let hashes = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut missing = Vec::new();
        for hash in hashes {
            let hash = hash?;
            if !files.contains(&hash) {
                missing.push(hash);
            }
        }
        Ok(missing)
    }

    /// Whether a live attachment of a live task, meeting, note or board, or a live
    /// member's picture (ADR 047), uses the content with `hash`. A file only used by
    /// deleted attachments, or by attachments of deleted tasks, meetings, notes and
    /// boards, can be purged.
    pub fn file_in_use(&self, hash: &str) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM members WHERE picture = ?1 AND deleted_at IS NULL) \
             OR EXISTS (SELECT 1 FROM attachments a \
             LEFT JOIN tasks t ON t.id = a.task_id \
             LEFT JOIN meetings m ON m.id = a.meeting_id \
             LEFT JOIN notes n ON n.id = a.note_id \
             LEFT JOIN boards b ON b.id = a.board_id \
             WHERE a.hash = ?1 AND a.deleted_at IS NULL \
               AND (t.id IS NOT NULL AND t.deleted_at IS NULL \
                    OR m.id IS NOT NULL AND m.deleted_at IS NULL \
                    OR n.id IS NOT NULL AND n.deleted_at IS NULL \
                    OR b.id IS NOT NULL AND b.deleted_at IS NULL))",
            [hash],
            |r| r.get(0),
        )?)
    }

    /// The files stored here, with whether a live attachment uses each (Settings → Files).
    pub fn stored_files(&self) -> Result<Vec<StoredFileInfo>> {
        let entries = self.files()?.entries()?;
        let mut out = Vec::with_capacity(entries.len());
        for entry in entries {
            let in_use = self.file_in_use(&entry.hash)?;
            out.push(StoredFileInfo {
                hash: entry.hash,
                size: entry.size,
                stored_at: entry.stored_at,
                in_use,
            });
        }
        Ok(out)
    }

    /// Permanently deletes the content of `hashes` that nothing live uses, and marks each
    /// purged (ADR 023). Content still in use is left and counted as `in_use`.
    pub fn purge_files(&self, hashes: &[String]) -> Result<PurgeReport> {
        let files = self.files()?;
        let mut report = PurgeReport::default();
        for hash in hashes {
            if !crate::files::is_hash(hash) {
                return Err(Error::invalid(format!("'{hash}' is not a file hash")));
            }
            if self.file_in_use(hash)? {
                report.in_use += 1;
                continue;
            }
            if let Some(size) = files.remove(hash)? {
                report.removed += 1;
                report.freed_bytes += size;
            }
            files.mark_purged(hash)?;
        }
        Ok(report)
    }

    /// Drops this device's copy of content purged elsewhere (the server's list), unless a
    /// live attachment here still uses it. Returns how many files were removed.
    pub fn drop_purged(&self, hashes: &[String]) -> Result<u32> {
        let files = self.files()?;
        let mut removed = 0;
        for hash in hashes {
            if !crate::files::is_hash(hash) || self.file_in_use(hash)? {
                continue;
            }
            if files.remove(hash)?.is_some() {
                removed += 1;
            }
        }
        Ok(removed)
    }

    /// Moves everything in the write-ahead log into the database file and empties the log,
    /// so the file alone is complete. For the phone before iOS suspends the app (ADR 040):
    /// nothing is left half in the log while the app holds no lock. Returns false when
    /// another connection kept part of the log busy (it is checkpointed later).
    pub fn checkpoint(&self) -> Result<bool> {
        let busy: i64 = self
            .conn
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get(0))?;
        Ok(busy == 0)
    }

    /// Writes a consistent copy of the database to `target` (replacing it).
    pub fn backup_to(&self, target: impl AsRef<Path>) -> Result<()> {
        crate::dump::backup_to(&self.conn, target.as_ref())
    }

    /// Copies the database to `target` when it holds local ops the server never took, with
    /// the files they attach (into `attachments/` beside it), and says whether it did. For a
    /// replica about to be deleted (a team space being closed, ADR 055).
    pub fn backup_unsent(&self, target: impl AsRef<Path>) -> Result<bool> {
        let target = target.as_ref();
        let mut after = self.pushed_seq()?;
        let mut unsent = false;
        loop {
            let page = sync::ops_after(&self.conn, after, 1_000, true)?;
            unsent |= !page.ops.is_empty();
            if let Some(files) = &self.files {
                let attached = page
                    .ops
                    .iter()
                    .filter(|op| op.entity == "attachment")
                    .filter_map(|op| op.patch.get("hash")?.as_str());
                for hash in attached.filter(|hash| files.contains(hash)) {
                    let dir = target.parent().unwrap_or(Path::new(""));
                    files.copy_to(hash, dir.join(ATTACHMENTS_DIR))?;
                }
            }
            if !page.more {
                break;
            }
            after = page.last_seq;
        }
        if unsent {
            self.backup_to(target)?;
        }
        Ok(unsent)
    }

    /// Today's rotating backup in `dir` (`daily-YYYY-MM-DD.sqlite`), keeping the newest
    /// `keep`. Returns the new file, or `None` when today's already exists.
    ///
    /// Attachment content is mirrored into `dir/attachments/` on every call (only new
    /// files are copied; files never change). Mirrored files are not rotated out, so any
    /// kept database finds the files it names.
    pub fn daily_backup(
        &self,
        dir: impl AsRef<Path>,
        today: &str,
        keep: usize,
    ) -> Result<Option<std::path::PathBuf>> {
        let dir = dir.as_ref();
        let created = crate::dump::daily_backup(&self.conn, dir, today, keep)?;
        if let Some(files) = &self.files {
            files.copy_missing_to(dir.join(ATTACHMENTS_DIR))?;
        }
        Ok(created)
    }

    /// Copies every attachment file into `dir` (an export's attachment folder).
    pub fn export_files_to(&self, dir: impl AsRef<Path>) -> Result<u32> {
        self.files()?.copy_missing_to(dir)
    }

    /// Takes in the attachment files of an export folder (checked against their hashes).
    pub fn import_files_from(&self, dir: impl AsRef<Path>) -> Result<u32> {
        self.files()?.import_from(dir)
    }

    /// Every user table as JSON, versioned with the schema.
    pub fn export(&self) -> Result<crate::dump::ExportFile> {
        crate::dump::export(&self.conn, db::applied_migrations(&self.conn)?)
    }

    /// Replaces all data with an export, atomically. Not undoable: the history is cleared
    /// (take a backup first). Subscribers get a change event so they re-read everything.
    pub fn import(&mut self, file: &crate::dump::ExportFile) -> Result<crate::dump::ImportSummary> {
        let version = db::applied_migrations(&self.conn)?;
        let mut summary = crate::dump::import(&mut self.conn, file, version)?;
        // Links name the replaced rows; the next sync matches events by their keys again.
        crate::calendar::forget_links(&self.conn)?;
        if self.files.is_some() {
            summary.missing_files = u32::try_from(self.missing_files()?.len()).unwrap_or(u32::MAX);
        }
        self.history = History::default();
        self.seen_seq = self.last_seq()?;
        self.own_batches.clear();
        self.clock = Hlc::new(self.device_id.clone(), db::last_hlc(&self.conn)?.as_deref());
        let op_seq: i64 =
            self.conn
                .query_row("SELECT COALESCE(MAX(seq), 0) FROM ops", [], |r| r.get(0))?;
        self.events.publish(&Changed {
            batch_id: crate::clock::new_id(),
            op_seq,
            entities: Vec::new(),
        });
        Ok(summary)
    }

    /// Parses a quick-capture line and matches its names to live entities. `today` is the
    /// user's local date (`YYYY-MM-DD`), which relative due dates count from.
    pub fn parse_capture(&self, text: &str, today: &str) -> Result<crate::parse::Capture> {
        crate::clock::check_date("today", today)?;
        crate::parse::resolve(&self.conn, crate::parse::parse(text, today))
    }

    pub fn task_activity(&self, task_id: &str, limit: u32) -> Result<Vec<query::Activity>> {
        query::task_activity(&self.conn, task_id, limit)
    }

    /// Receives a [`Changed`] event after every committed batch.
    pub fn subscribe(&mut self) -> Receiver<Changed> {
        self.events.subscribe()
    }

    /// Notices writes committed by another connection (CLI or local MCP), and asks
    /// subscribers to reload. Writes through this connection do not change data_version.
    pub fn refresh_external_changes(&mut self) -> Result<bool> {
        let version = self
            .conn
            .query_row("PRAGMA data_version", [], |r| r.get(0))?;
        if version == self.data_version {
            return Ok(false);
        }
        self.data_version = version;
        let head = self.last_seq()?;
        if self.outside_writes_conflict()? {
            self.history = History::default();
        }
        self.seen_seq = head;
        self.own_batches.clear();
        self.events.publish(&Changed {
            batch_id: crate::clock::new_id(),
            op_seq: head,
            entities: Vec::new(),
        });
        Ok(true)
    }

    /// Whether another process wrote, since the last check, a field that undo or redo
    /// would write back (and so silently revert). An agent adding notes or its own tasks
    /// leaves the user's undo history alone; an edit to the same field of a task clears it.
    /// `updated_at` does not count: restoring it reverts nothing anyone sees.
    fn outside_writes_conflict(&self) -> Result<bool> {
        if self.history.is_empty() {
            return Ok(false);
        }
        let outside = {
            let mut stmt = self.conn.prepare(
                "SELECT entity, entity_id, patch, batch_id FROM ops
                 WHERE seq > ?1 AND received = 0",
            )?;
            let rows = stmt.query_map([self.seen_seq], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?,
                ))
            })?;
            let mut fields = HashSet::new();
            for row in rows {
                let (entity, id, patch, batch) = row?;
                if batch.is_some_and(|b| self.own_batches.contains(&b)) {
                    continue;
                }
                written_fields(&mut fields, &entity, id, &patch)?;
            }
            fields
        };
        if outside.is_empty() {
            return Ok(false);
        }
        let mut stmt = self
            .conn
            .prepare_cached("SELECT entity, entity_id, inverse FROM ops WHERE batch_id = ?1")?;
        for batch in self.history.batches() {
            let rows = stmt.query_map([batch], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?;
            // Undo writes a batch's inverses (redo: the inverses of its undo batch).
            let mut mine = HashSet::new();
            for row in rows {
                let (entity, id, inverse) = row?;
                written_fields(&mut mine, &entity, id, &inverse)?;
            }
            if !mine.is_disjoint(&outside) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    // -----------------------------------------------------------------------------------
    // Sync (docs/adr/015-sync-server.md)

    /// Corrects this device's clock by `offset_ms` (the server's time minus ours), so a
    /// wrong system clock does not decide which edit is the latest.
    pub fn set_clock_offset(&mut self, offset_ms: i64) {
        self.clock_offset_ms = offset_ms;
    }

    /// Current time as written into new rows and clocks.
    fn now(&self) -> crate::model::Timestamp {
        now_ms().saturating_add(self.clock_offset_ms)
    }

    /// Every op with `seq > after` (a server serving pulls), at most `limit`.
    pub fn ops_after(&self, after: i64, limit: u32) -> Result<OpsPage> {
        sync::ops_after(&self.conn, after, limit, false)
    }

    /// This replica's own ops the server does not have yet, at most `limit`. Push them,
    /// then call [`Store::mark_pushed`] with the page's `last_seq`.
    pub fn outbox(&self, limit: u32) -> Result<OpsPage> {
        let pushed = sync::state(&self.conn, sync::PUSHED_SEQ)?;
        sync::ops_after(&self.conn, pushed, limit, true)
    }

    /// Records that the server has every local op up to `seq`.
    pub fn mark_pushed(&mut self, seq: i64) -> Result<()> {
        let pushed = sync::state(&self.conn, sync::PUSHED_SEQ)?;
        sync::set_state(&self.conn, sync::PUSHED_SEQ, pushed.max(seq))?;
        let tried = sync::state(&self.conn, sync::TRIED_SEQ)?;
        sync::set_state(&self.conn, sync::TRIED_SEQ, tried.max(seq))
    }

    /// The last local op the server has acknowledged.
    pub fn pushed_seq(&self) -> Result<i64> {
        sync::state(&self.conn, sync::PUSHED_SEQ)
    }

    /// Sends the local ops after `seq` again next time: some the server could not place
    /// yet (rows it lacks, written by a teammate whose device has not resent them since a
    /// restore). They wait without holding back anything else.
    pub fn keep_pending_after(&mut self, seq: i64) -> Result<()> {
        let pushed = sync::state(&self.conn, sync::PUSHED_SEQ)?;
        sync::set_state(&self.conn, sync::PUSHED_SEQ, pushed.min(seq))
    }

    /// Local ops never sent yet: the outbox without those waiting (see
    /// [`Store::keep_pending_after`]). What a finished round leaves to do.
    pub fn unsent(&self, limit: u32) -> Result<OpsPage> {
        let pushed = sync::state(&self.conn, sync::PUSHED_SEQ)?;
        let tried = sync::state(&self.conn, sync::TRIED_SEQ)?;
        sync::ops_after(&self.conn, pushed.max(tried), limit, true)
    }

    /// The id of the server op at [`Store::sync_cursor`], as pulled.
    pub fn sync_cursor_op(&self) -> Result<Option<String>> {
        sync::text_state(&self.conn, sync::CURSOR_OP)
    }

    /// The id of this replica's op at `seq` (a server answers pulls with it).
    pub fn op_id_at(&self, seq: i64) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT op_id FROM ops WHERE seq = ?1", [seq], |r| r.get(0))
            .optional()?)
    }

    /// The last server op applied here: pull from after it.
    pub fn sync_cursor(&self) -> Result<i64> {
        sync::state(&self.conn, sync::CURSOR)
    }

    /// Forgets the sync position: the next round pushes every retained op again and pulls
    /// from the start. For a server that lost data (restored from a backup, or new);
    /// it ignores what it already has.
    pub fn restart_sync(&mut self) -> Result<()> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("DELETE FROM sync_state", [])?;
        // This replica may be the only surviving copy of another device's work.
        tx.execute("UPDATE ops SET received = 0", [])?;
        tx.commit()?;
        Ok(())
    }

    /// Whether this replica already holds the op `op_id`.
    pub fn has_op(&self, op_id: &str) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM ops WHERE op_id = ?1)",
            [op_id],
            |r| r.get(0),
        )?)
    }

    /// The wall time (Unix ms) of the newest clock stored, from any device: 0 when none.
    pub fn newest_clock_ms(&self) -> Result<i64> {
        Ok(db::last_hlc(&self.conn)?
            .and_then(|hlc| hlc.get(..13).and_then(|w| w.parse().ok()))
            .unwrap_or(0))
    }

    /// The newest op `seq` (0 when there is none): a server's head.
    pub fn last_seq(&self) -> Result<i64> {
        Ok(self
            .conn
            .query_row("SELECT COALESCE(MAX(seq), 0) FROM ops", [], |r| r.get(0))?)
    }

    /// Number of migrations applied. Replicas exchange ops only at the same version.
    pub fn schema_version(&self) -> Result<u32> {
        Ok(u32::try_from(db::applied_migrations(&self.conn)?).unwrap_or(u32::MAX))
    }

    /// Empties this replica before it takes the server's data ("replace with the
    /// server's tasks"): every task, project, epic, tag, view, attachment row, time block
    /// and op goes, and sync starts over. Statuses reset to the same defaults as a
    /// fresh replica, then the server's ops overwrite them. Not undoable: back up first.
    pub fn clear_for_replace(&mut self) -> Result<()> {
        // Use the same seed data as a fresh replica. Keeping local statuses would
        // retain custom columns and edits that the server never made.
        let empty = Self::open_in_memory()?.export()?;
        self.import(&empty)?;
        Ok(())
    }

    /// Applies ops from another replica (latest edit wins, per field), repairs the merged
    /// state, and moves the pull cursor to `cursor` when given, all in one transaction.
    /// Not undoable; subscribers get a change event as for a local batch.
    pub fn apply_remote(&mut self, ops: Vec<SyncOp>, cursor: Option<i64>) -> Result<Merged> {
        let now = self.now();
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Ops can arrive before the rows they reference within one page.
        tx.execute_batch("PRAGMA defer_foreign_keys = ON")?;
        observe_stored_clock(&tx, &mut self.clock)?;
        let last_op = ops.last().map(|op| op.op_id.clone());
        let applied = sync::apply(
            &tx,
            &mut self.clock,
            &self.device_id,
            ops,
            now,
            self.repairs,
        )?;
        if cursor.is_some() && applied.merged.skipped > 0 {
            return Err(Error::invalid(
                "sync received operations for missing rows; the pull was not acknowledged",
            ));
        }
        if let Some(cursor) = cursor {
            sync::set_state(&tx, sync::CURSOR, cursor)?;
            // A server page's last op sits at its `last_seq`, the cursor.
            if let Some(op_id) = &last_op {
                sync::set_text_state(&tx, sync::CURSOR_OP, op_id)?;
            }
        }
        let mut merged = applied.merged;
        if let Some(op_seq) = applied.last_seq {
            merged.changes = load_changes(&tx, &applied.touched, applied.batch_id.clone(), op_seq)?;
        }
        tx.commit()?;
        // Repairs are this store's own local ops.
        self.own_batches.insert(applied.batch_id.clone());
        if let Some(op_seq) = applied.last_seq {
            self.events.publish(&Changed {
                batch_id: applied.batch_id,
                op_seq,
                entities: applied
                    .touched
                    .into_iter()
                    .map(|(kind, id)| EntityRef { kind, id })
                    .collect(),
            });
        }
        Ok(merged)
    }

    /// Runs `f` in one transaction and batch, then reports and broadcasts what changed.
    fn write(&mut self, f: impl FnOnce(&mut Batch<'_, '_>) -> Result<()>) -> Result<Changes> {
        let now = self.now();
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        observe_stored_clock(&tx, &mut self.clock)?;
        let (batch_id, touched, last_seq) = {
            let mut batch = Batch::new(&tx, &mut self.clock, &self.device_id, now);
            batch.linked = std::mem::take(&mut self.linked);
            batch.author.clone_from(&self.author);
            // Taken, like `linked`: a panic inside `f` must not leave the next write reviving.
            batch.revive = std::mem::take(&mut self.revive);
            f(&mut batch)?;
            (batch.batch_id, batch.touched, batch.last_seq)
        };
        let Some(op_seq) = last_seq else {
            return Ok(Changes::default()); // nothing written; the transaction rolls back empty
        };
        let changes = load_changes(&tx, &touched, batch_id.clone(), op_seq)?;
        tx.commit()?;
        self.own_batches.insert(batch_id.clone());
        self.events.publish(&Changed {
            batch_id,
            op_seq,
            entities: touched
                .into_iter()
                .map(|(kind, id)| EntityRef { kind, id })
                .collect(),
        });
        Ok(changes)
    }
}

/// Moves the clock past every op already stored, including ones another process (the CLI,
/// a local MCP server) wrote to this database since this store last wrote.
fn observe_stored_clock(tx: &rusqlite::Transaction<'_>, clock: &mut Hlc) -> Result<()> {
    let last: Option<String> = tx.query_row("SELECT MAX(hlc) FROM ops", [], |r| r.get(0))?;
    if let Some(last) = last {
        clock.observe(&last);
    }
    Ok(())
}

/// Adds the `(row id, field)` pairs an op wrote to `out`, `updated_at` aside. Ids are
/// UUIDs, unique across tables; a tag link counts as the field named by its tag id.
fn written_fields(
    out: &mut HashSet<(String, String)>,
    entity: &str,
    id: String,
    patch: &str,
) -> Result<()> {
    let patch: serde_json::Map<String, serde_json::Value> = serde_json::from_str(patch)?;
    let entity = crate::ops::Entity::parse(entity)?;
    for field in crate::ops::clock_fields(entity, &patch) {
        if field != "updated_at" {
            out.insert((id.clone(), field.to_owned()));
        }
    }
    Ok(())
}

fn load_changes(
    conn: &Connection,
    touched: &BTreeSet<(EntityKind, Id)>,
    batch_id: Id,
    op_seq: i64,
) -> Result<Changes> {
    let mut changes = Changes {
        batch_id: Some(batch_id),
        op_seq: Some(op_seq),
        ..Changes::default()
    };
    for (kind, id) in touched {
        match kind {
            EntityKind::Task => changes.tasks.push(query::task(conn, id)?),
            EntityKind::Project => changes.projects.push(query::project(conn, id)?),
            EntityKind::Epic => changes.epics.push(query::epic(conn, id)?),
            EntityKind::Tag => changes.tags.push(query::tag(conn, id)?),
            EntityKind::View => changes.views.push(query::view(conn, id)?),
            EntityKind::Status => changes.statuses.push(query::status(conn, id)?),
            EntityKind::Attachment => changes.attachments.push(query::attachment(conn, id)?),
            EntityKind::TimeBlock => changes.time_blocks.push(query::time_block(conn, id)?),
            EntityKind::AgentSession => {
                changes.agent_sessions.push(query::agent_session(conn, id)?);
            }
            EntityKind::AgentNote => changes.agent_notes.push(query::agent_note(conn, id)?),
            EntityKind::Meeting => changes.meetings.push(query::meeting(conn, id)?),
            EntityKind::TranscriptSegment => {
                changes.transcript_segments.push(query::segment(conn, id)?);
            }
            EntityKind::TerminalSession => {
                changes
                    .terminal_sessions
                    .push(query::terminal_session(conn, id)?);
            }
            EntityKind::NoteFolder => changes.note_folders.push(crate::notes::folder(conn, id)?),
            EntityKind::Note => changes.notes.push(crate::notes::note(conn, id)?),
            EntityKind::Member => changes.members.push(query::member(conn, id)?),
            EntityKind::Comment => changes.comments.push(query::comment(conn, id)?),
            EntityKind::BoardFolder => {
                changes.board_folders.push(crate::boards::folder(conn, id)?);
            }
            EntityKind::Board => changes.boards.push(crate::boards::board(conn, id)?),
            EntityKind::BoardElement => {
                changes
                    .board_elements
                    .push(crate::boards::element(conn, id)?);
            }
            EntityKind::BoardComment => {
                changes
                    .board_comments
                    .push(crate::boards::comment(conn, id)?);
            }
            EntityKind::TaskMark => changes.task_marks.push(
                query::task_mark(conn, id)?.ok_or_else(|| Error::not_found("task mark", id))?,
            ),
        }
    }
    Ok(changes)
}
