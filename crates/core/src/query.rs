//! Reads: entity loading, the hydration snapshot and full-text search.

use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension, Row, params_from_iter, types::ToSql};

use crate::error::{Error, Result};
use crate::model::{
    AgentNote, AgentProvider, AgentRuntime, AgentSession, Attachment, BlockOutcome, Epic,
    EpicState, Id, Meeting, MeetingState, MemberRole, Priority, Project, ProjectFolder,
    SessionState, ShowAs, Snapshot, Status, StatusCategory, Tag, Task, TaskOwner, TerminalSession,
    TimeBlock, TranscriptSegment, View,
};

const TASK_COLS: &str = "id, project_id, epic_id, parent_id, status_id, title, description, \
    priority, due_date, today_on, estimate_min, rank, created_at, updated_at, completed_at, deleted_at, dependency_ids, \
    owner, assignee_id, reporter_id, plan_skip_calendar, due_skip_calendar, jira_key,
    milestone";
const PROJECT_COLS: &str =
    "id, parent_id, name, color, icon, rank, archived_at, created_at, updated_at, deleted_at";
const EPIC_COLS: &str = "id, project_id, name, description, target_date, state, rank, \
    created_at, updated_at, deleted_at, color, icon";
const TAG_COLS: &str = "id, name, color, created_at, updated_at, deleted_at";
const STATUS_COLS: &str =
    "id, name, category, color, rank, wip_limit, created_at, updated_at, deleted_at, project_id";
const VIEW_COLS: &str = "id, name, spec, rank, created_at, updated_at, deleted_at";
const ATTACHMENT_COLS: &str = "id, task_id, hash, name, mime, size, created_at, updated_at, deleted_at, meeting_id, note_id, \
    board_id";

const MEETING_COLS: &str = "id, title, started_at, ended_at, project_id, epic_id, task_id, \
    state, participants, notes, summary, transcribed_at, validated_at, created_at, updated_at, \
    deleted_at, speakers, show_as, private";

const SEGMENT_COLS: &str =
    "id, meeting_id, start_ms, end_ms, speaker, text, edited, created_at, updated_at, deleted_at";

const TIME_BLOCK_COLS: &str =
    "id, task_id, start_at, end_at, outcome, created_at, updated_at, deleted_at, skip_calendar";

const SESSION_COLS: &str = "s.id, s.task_id, s.device_id, s.claude_session_id, s.folder, \
    s.runtime, s.permission_mode, s.prompt, s.state, s.started_at, s.ended_at, s.summary, \
    s.cost_usd_micros, s.turns, s.error, s.created_at, s.updated_at, s.deleted_at, s.model, \
    s.duration_ms, s.provider";

const NOTE_COLS: &str =
    "n.id, n.session_id, n.task_id, n.body, n.created_at, n.updated_at, n.deleted_at";

fn bad_value(col: usize, value: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(
        col,
        rusqlite::types::Type::Text,
        format!("unexpected value '{value}'").into(),
    )
}

fn task_row(r: &Row<'_>) -> rusqlite::Result<Task> {
    let priority: i64 = r.get(7)?;
    let dependencies: String = r.get(16)?;
    let owner: String = r.get(17)?;
    Ok(Task {
        owner: TaskOwner::parse(&owner).ok_or_else(|| bad_value(17, owner))?,
        dependency_ids: serde_json::from_str(&dependencies).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(16, rusqlite::types::Type::Text, Box::new(e))
        })?,
        id: r.get(0)?,
        project_id: r.get(1)?,
        epic_id: r.get(2)?,
        parent_id: r.get(3)?,
        status_id: r.get(4)?,
        title: r.get(5)?,
        description: r.get(6)?,
        priority: Priority::from_db(priority).ok_or_else(|| bad_value(7, priority.to_string()))?,
        due_date: r.get(8)?,
        today_on: r.get(9)?,
        estimate_min: r.get(10)?,
        rank: r.get(11)?,
        tag_ids: Vec::new(),
        created_at: r.get(12)?,
        updated_at: r.get(13)?,
        completed_at: r.get(14)?,
        deleted_at: r.get(15)?,
        assignee_id: r.get(18)?,
        reporter_id: r.get(19)?,
        plan_skip_calendar: r.get(20)?,
        due_skip_calendar: r.get(21)?,
        jira_key: r.get(22)?,
        milestone: r.get(23)?,
    })
}

fn project_row(r: &Row<'_>) -> rusqlite::Result<Project> {
    Ok(Project {
        id: r.get(0)?,
        parent_id: r.get(1)?,
        name: r.get(2)?,
        color: r.get(3)?,
        icon: r.get(4)?,
        rank: r.get(5)?,
        archived_at: r.get(6)?,
        created_at: r.get(7)?,
        updated_at: r.get(8)?,
        deleted_at: r.get(9)?,
    })
}

fn epic_row(r: &Row<'_>) -> rusqlite::Result<Epic> {
    let state: String = r.get(5)?;
    Ok(Epic {
        color: r.get(10)?,
        icon: r.get(11)?,
        id: r.get(0)?,
        project_id: r.get(1)?,
        name: r.get(2)?,
        description: r.get(3)?,
        target_date: r.get(4)?,
        state: EpicState::parse(&state).ok_or_else(|| bad_value(5, state))?,
        rank: r.get(6)?,
        created_at: r.get(7)?,
        updated_at: r.get(8)?,
        deleted_at: r.get(9)?,
    })
}

fn view_row(r: &Row<'_>) -> rusqlite::Result<View> {
    let spec: String = r.get(2)?;
    let spec = serde_json::from_str(&spec).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(2, rusqlite::types::Type::Text, Box::new(e))
    })?;
    Ok(View {
        id: r.get(0)?,
        name: r.get(1)?,
        spec,
        rank: r.get(3)?,
        created_at: r.get(4)?,
        updated_at: r.get(5)?,
        deleted_at: r.get(6)?,
    })
}

fn tag_row(r: &Row<'_>) -> rusqlite::Result<Tag> {
    Ok(Tag {
        id: r.get(0)?,
        name: r.get(1)?,
        color: r.get(2)?,
        created_at: r.get(3)?,
        updated_at: r.get(4)?,
        deleted_at: r.get(5)?,
    })
}

fn attachment_row(r: &Row<'_>) -> rusqlite::Result<Attachment> {
    Ok(Attachment {
        id: r.get(0)?,
        task_id: r.get(1)?,
        hash: r.get(2)?,
        name: r.get(3)?,
        mime: r.get(4)?,
        size: r.get(5)?,
        created_at: r.get(6)?,
        updated_at: r.get(7)?,
        deleted_at: r.get(8)?,
        meeting_id: r.get(9)?,
        note_id: r.get(10)?,
        board_id: r.get(11)?,
    })
}

fn meeting_row(r: &Row<'_>) -> rusqlite::Result<Meeting> {
    let state: String = r.get(7)?;
    let participants: String = r.get(8)?;
    Ok(Meeting {
        id: r.get(0)?,
        title: r.get(1)?,
        started_at: r.get(2)?,
        ended_at: r.get(3)?,
        project_id: r.get(4)?,
        epic_id: r.get(5)?,
        task_id: r.get(6)?,
        state: MeetingState::parse(&state).ok_or_else(|| bad_value(7, state))?,
        participants: serde_json::from_str(&participants)
            .map_err(|_| bad_value(8, participants))?,
        notes: r.get(9)?,
        summary: r.get(10)?,
        transcribed_at: r.get(11)?,
        validated_at: r.get(12)?,
        created_at: r.get(13)?,
        updated_at: r.get(14)?,
        deleted_at: r.get(15)?,
        speakers: {
            let speakers: String = r.get(16)?;
            serde_json::from_str(&speakers).map_err(|_| bad_value(16, speakers))?
        },
        show_as: {
            let show_as: String = r.get(17)?;
            ShowAs::parse(&show_as).ok_or_else(|| bad_value(17, show_as))?
        },
        private: r.get(18)?,
    })
}

fn segment_row(r: &Row<'_>) -> rusqlite::Result<TranscriptSegment> {
    Ok(TranscriptSegment {
        id: r.get(0)?,
        meeting_id: r.get(1)?,
        start_ms: r.get(2)?,
        end_ms: r.get(3)?,
        speaker: r.get(4)?,
        text: r.get(5)?,
        edited: r.get(6)?,
        created_at: r.get(7)?,
        updated_at: r.get(8)?,
        deleted_at: r.get(9)?,
    })
}

/// One transcript segment, deleted ones included.
pub(crate) fn segment(conn: &Connection, id: &str) -> Result<TranscriptSegment> {
    conn.query_row(
        &format!("SELECT {SEGMENT_COLS} FROM transcript_segments WHERE id = ?1"),
        [id],
        segment_row,
    )
    .optional()?
    .ok_or_else(|| Error::not_found("transcript segment", id))
}

/// A meeting's live transcript, in time order.
pub(crate) fn transcript(conn: &Connection, meeting_id: &str) -> Result<Vec<TranscriptSegment>> {
    query(
        conn,
        &format!(
            "SELECT {SEGMENT_COLS} FROM transcript_segments
             WHERE meeting_id = ?1 AND deleted_at IS NULL
             ORDER BY start_ms, id"
        ),
        &[&meeting_id],
        segment_row,
    )
}

/// A transcript line matching a search.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct TranscriptHit {
    pub meeting_id: Id,
    pub segment_id: Id,
    pub start_ms: i64,
    pub speaker: String,
    /// The segment's text with the matches between `[` and `]`, shortened around them.
    pub snippet: String,
}

/// Transcript lines of live meetings matching every word of `text`, best first.
pub(crate) fn search_transcripts(
    conn: &Connection,
    text: &str,
    limit: u32,
) -> Result<Vec<TranscriptHit>> {
    let terms: Vec<String> = text
        .split_whitespace()
        .map(|word| format!("\"{}\"*", word.replace('"', "\"\"")))
        .collect();
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let fts_query = terms.join(" ");
    query(
        conn,
        "SELECT s.meeting_id, s.id, s.start_ms, s.speaker,
                snippet(transcript_fts, 0, '[', ']', '…', 16)
         FROM transcript_fts
         JOIN transcript_segments s ON s.rowid = transcript_fts.rowid
         JOIN meetings m ON m.id = s.meeting_id
         WHERE transcript_fts MATCH ?1 AND s.deleted_at IS NULL AND m.deleted_at IS NULL
         ORDER BY bm25(transcript_fts), m.started_at DESC, s.start_ms
         LIMIT ?2",
        &[&fts_query, &limit],
        |r| {
            Ok(TranscriptHit {
                meeting_id: r.get(0)?,
                segment_id: r.get(1)?,
                start_ms: r.get(2)?,
                speaker: r.get(3)?,
                snippet: r.get(4)?,
            })
        },
    )
}

fn time_block_row(r: &Row<'_>) -> rusqlite::Result<TimeBlock> {
    let outcome: String = r.get(4)?;
    Ok(TimeBlock {
        id: r.get(0)?,
        task_id: r.get(1)?,
        start_at: r.get(2)?,
        end_at: r.get(3)?,
        outcome: BlockOutcome::parse(&outcome).ok_or_else(|| bad_value(4, outcome))?,
        created_at: r.get(5)?,
        updated_at: r.get(6)?,
        deleted_at: r.get(7)?,
        skip_calendar: r.get(8)?,
    })
}

fn session_row(r: &Row<'_>) -> rusqlite::Result<AgentSession> {
    let runtime: String = r.get(5)?;
    let state: String = r.get(8)?;
    let provider: String = r.get(20)?;
    Ok(AgentSession {
        id: r.get(0)?,
        task_id: r.get(1)?,
        device_id: r.get(2)?,
        provider: AgentProvider::parse(&provider).ok_or_else(|| bad_value(20, provider))?,
        claude_session_id: r.get(3)?,
        folder: r.get(4)?,
        runtime: AgentRuntime::parse(&runtime).ok_or_else(|| bad_value(5, runtime))?,
        permission_mode: r.get(6)?,
        prompt: r.get(7)?,
        state: SessionState::parse(&state).ok_or_else(|| bad_value(8, state))?,
        started_at: r.get(9)?,
        ended_at: r.get(10)?,
        summary: r.get(11)?,
        cost_usd_micros: r.get(12)?,
        turns: r.get(13)?,
        error: r.get(14)?,
        created_at: r.get(15)?,
        updated_at: r.get(16)?,
        deleted_at: r.get(17)?,
        model: r.get(18)?,
        duration_ms: r.get(19)?,
    })
}

fn note_row(r: &Row<'_>) -> rusqlite::Result<AgentNote> {
    Ok(AgentNote {
        id: r.get(0)?,
        session_id: r.get(1)?,
        task_id: r.get(2)?,
        body: r.get(3)?,
        created_at: r.get(4)?,
        updated_at: r.get(5)?,
        deleted_at: r.get(6)?,
    })
}

const TERMINAL_COLS: &str = "id, claude_session_id, device_id, folder, project_id, task_id, \
    title, model, started_at, ended_at, cost_usd_micros, duration_ms, turns, created_at, \
    updated_at, deleted_at";

fn terminal_row(r: &Row<'_>) -> rusqlite::Result<TerminalSession> {
    Ok(TerminalSession {
        id: r.get(0)?,
        claude_session_id: r.get(1)?,
        device_id: r.get(2)?,
        folder: r.get(3)?,
        project_id: r.get(4)?,
        task_id: r.get(5)?,
        title: r.get(6)?,
        model: r.get(7)?,
        started_at: r.get(8)?,
        ended_at: r.get(9)?,
        cost_usd_micros: r.get(10)?,
        duration_ms: r.get(11)?,
        turns: r.get(12)?,
        created_at: r.get(13)?,
        updated_at: r.get(14)?,
        deleted_at: r.get(15)?,
    })
}

/// Any terminal session, including soft-deleted ones.
pub(crate) fn terminal_session(conn: &Connection, id: &str) -> Result<TerminalSession> {
    conn.query_row(
        &format!("SELECT {TERMINAL_COLS} FROM terminal_sessions WHERE id = ?1"),
        [id],
        terminal_row,
    )
    .optional()?
    .ok_or_else(|| Error::not_found("terminal session", id))
}

/// The terminal session recorded for a Claude Code session, deleted or not (the oldest
/// row, should two devices have recorded it).
pub(crate) fn terminal_session_by_claude_id(
    conn: &Connection,
    claude_session_id: &str,
) -> Result<Option<TerminalSession>> {
    Ok(conn
        .query_row(
            &format!(
                "SELECT {TERMINAL_COLS} FROM terminal_sessions WHERE claude_session_id = ?1
                 ORDER BY created_at, id LIMIT 1"
            ),
            [claude_session_id],
            terminal_row,
        )
        .optional()?)
}

/// Live terminal sessions, by start.
pub(crate) fn terminal_sessions(conn: &Connection) -> Result<Vec<TerminalSession>> {
    query(
        conn,
        &format!(
            "SELECT {TERMINAL_COLS} FROM terminal_sessions WHERE deleted_at IS NULL
             ORDER BY started_at, id"
        ),
        &[],
        terminal_row,
    )
}

/// Any agent session, including soft-deleted ones.
pub(crate) fn agent_session(conn: &Connection, id: &str) -> Result<AgentSession> {
    conn.query_row(
        &format!("SELECT {SESSION_COLS} FROM agent_sessions s WHERE s.id = ?1"),
        [id],
        session_row,
    )
    .optional()?
    .ok_or_else(|| Error::not_found("agent session", id))
}

/// Any agent note, including soft-deleted ones.
pub(crate) fn agent_note(conn: &Connection, id: &str) -> Result<AgentNote> {
    conn.query_row(
        &format!("SELECT {NOTE_COLS} FROM agent_notes n WHERE n.id = ?1"),
        [id],
        note_row,
    )
    .optional()?
    .ok_or_else(|| Error::not_found("agent note", id))
}

/// Live sessions of a task, oldest first.
pub(crate) fn task_sessions(conn: &Connection, task_id: &str) -> Result<Vec<AgentSession>> {
    query(
        conn,
        &format!(
            "SELECT {SESSION_COLS} FROM agent_sessions s
             WHERE s.task_id = ?1 AND s.deleted_at IS NULL ORDER BY s.started_at, s.id"
        ),
        &[&task_id],
        session_row,
    )
}

/// Live notes of a task (`session_id` narrows to one session), oldest first, the newest
/// `limit`.
pub(crate) fn agent_notes(
    conn: &Connection,
    task_id: &str,
    session_id: Option<&str>,
    limit: u32,
) -> Result<Vec<AgentNote>> {
    let mut notes = query(
        conn,
        &format!(
            "SELECT {NOTE_COLS} FROM agent_notes n JOIN agent_sessions s ON s.id = n.session_id
             WHERE n.task_id = ?1 AND (?2 IS NULL OR n.session_id = ?2)
               AND n.deleted_at IS NULL AND s.deleted_at IS NULL
             ORDER BY n.created_at DESC, n.id DESC LIMIT ?3"
        ),
        &[&task_id, &session_id, &limit],
        note_row,
    )?;
    notes.reverse();
    Ok(notes)
}

/// This device's project folders, for projects that still exist.
pub(crate) fn project_folders(conn: &Connection) -> Result<Vec<ProjectFolder>> {
    query(
        conn,
        "SELECT f.project_id, f.path, f.runtime, f.updated_at FROM project_folders f
         JOIN projects p ON p.id = f.project_id WHERE p.deleted_at IS NULL
         ORDER BY f.project_id",
        &[],
        |r| {
            let runtime: String = r.get(2)?;
            Ok(ProjectFolder {
                project_id: r.get(0)?,
                path: r.get(1)?,
                runtime: AgentRuntime::parse(&runtime).ok_or_else(|| bad_value(2, runtime))?,
                updated_at: r.get(3)?,
            })
        },
    )
}

/// Every live column, the global ones and each project's own, by rank.
pub(crate) fn live_statuses(conn: &Connection) -> Result<Vec<Status>> {
    query(
        conn,
        &format!("SELECT {STATUS_COLS} FROM statuses WHERE deleted_at IS NULL ORDER BY rank, id"),
        &[],
        status_row,
    )
}

fn status_row(r: &Row<'_>) -> rusqlite::Result<Status> {
    let category: String = r.get(2)?;
    Ok(Status {
        id: r.get(0)?,
        project_id: r.get(9)?,
        name: r.get(1)?,
        category: StatusCategory::parse(&category).ok_or_else(|| bad_value(2, category))?,
        color: r.get(3)?,
        rank: r.get(4)?,
        wip_limit: r.get(5)?,
        created_at: r.get(6)?,
        updated_at: r.get(7)?,
        deleted_at: r.get(8)?,
    })
}

fn query<T>(
    conn: &Connection,
    sql: &str,
    params: &[&dyn ToSql],
    map: fn(&Row<'_>) -> rusqlite::Result<T>,
) -> Result<Vec<T>> {
    let mut stmt = conn.prepare_cached(sql)?;
    let rows = stmt.query_map(params_from_iter(params.iter()), map)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn attach_tags(conn: &Connection, tasks: &mut [Task], only_task: Option<&str>) -> Result<()> {
    let mut by_task: HashMap<String, Vec<Id>> = HashMap::new();
    let pairs: Vec<(String, String)> = match only_task {
        Some(id) => query(
            conn,
            "SELECT task_id, tag_id FROM task_tags WHERE task_id = ?1 ORDER BY tag_id",
            &[&id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?,
        None => query(
            conn,
            "SELECT task_id, tag_id FROM task_tags ORDER BY tag_id",
            &[],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?,
    };
    for (task_id, tag_id) in pairs {
        by_task.entry(task_id).or_default().push(tag_id);
    }
    for task in tasks {
        task.tag_ids = by_task.remove(&task.id).unwrap_or_default();
    }
    Ok(())
}

/// Any task, including soft-deleted ones.
pub(crate) fn task(conn: &Connection, id: &str) -> Result<Task> {
    let sql = format!("SELECT {TASK_COLS} FROM tasks WHERE id = ?1");
    let mut task = conn
        .query_row(&sql, [id], task_row)
        .optional()?
        .ok_or_else(|| Error::not_found("task", id))?;
    attach_tags(conn, std::slice::from_mut(&mut task), Some(id))?;
    Ok(task)
}

pub(crate) fn project(conn: &Connection, id: &str) -> Result<Project> {
    let sql = format!("SELECT {PROJECT_COLS} FROM projects WHERE id = ?1");
    conn.query_row(&sql, [id], project_row)
        .optional()?
        .ok_or_else(|| Error::not_found("project", id))
}

pub(crate) fn epic(conn: &Connection, id: &str) -> Result<Epic> {
    let sql = format!("SELECT {EPIC_COLS} FROM epics WHERE id = ?1");
    conn.query_row(&sql, [id], epic_row)
        .optional()?
        .ok_or_else(|| Error::not_found("epic", id))
}

pub(crate) fn tag(conn: &Connection, id: &str) -> Result<Tag> {
    let sql = format!("SELECT {TAG_COLS} FROM tags WHERE id = ?1");
    conn.query_row(&sql, [id], tag_row)
        .optional()?
        .ok_or_else(|| Error::not_found("tag", id))
}

pub(crate) fn view(conn: &Connection, id: &str) -> Result<View> {
    let sql = format!("SELECT {VIEW_COLS} FROM views WHERE id = ?1");
    conn.query_row(&sql, [id], view_row)
        .optional()?
        .ok_or_else(|| Error::not_found("view", id))
}

pub(crate) fn status(conn: &Connection, id: &str) -> Result<Status> {
    conn.query_row(
        &format!("SELECT {STATUS_COLS} FROM statuses WHERE id = ?1"),
        [id],
        status_row,
    )
    .optional()?
    .ok_or_else(|| Error::not_found("status", id))
}

/// Any attachment, including soft-deleted ones.
pub(crate) fn attachment(conn: &Connection, id: &str) -> Result<Attachment> {
    conn.query_row(
        &format!("SELECT {ATTACHMENT_COLS} FROM attachments WHERE id = ?1"),
        [id],
        attachment_row,
    )
    .optional()?
    .ok_or_else(|| Error::not_found("attachment", id))
}

/// Any time block, including soft-deleted ones.
pub(crate) fn time_block(conn: &Connection, id: &str) -> Result<TimeBlock> {
    conn.query_row(
        &format!("SELECT {TIME_BLOCK_COLS} FROM time_blocks WHERE id = ?1"),
        [id],
        time_block_row,
    )
    .optional()?
    .ok_or_else(|| Error::not_found("time block", id))
}

fn member_row(r: &Row<'_>) -> rusqlite::Result<crate::model::Member> {
    Ok(crate::model::Member {
        id: r.get(0)?,
        name: r.get(1)?,
        color: r.get(2)?,
        picture: r.get(3)?,
        // One a newer server knows and this app does not: the server decides anyway.
        role: MemberRole::parse(&r.get::<_, String>(4)?).unwrap_or_default(),
        created_at: r.get(5)?,
        updated_at: r.get(6)?,
        deleted_at: r.get(7)?,
    })
}

const MEMBER_COLS: &str = "id, name, color, picture, role, created_at, updated_at, deleted_at";
const COMMENT_COLS: &str = "c.id, c.task_id, c.body, c.author_id, c.created_at, c.updated_at, \
    c.deleted_at";

fn comment_row(r: &Row<'_>) -> rusqlite::Result<crate::model::Comment> {
    Ok(crate::model::Comment {
        id: r.get(0)?,
        task_id: r.get(1)?,
        body: r.get(2)?,
        author_id: r.get(3)?,
        created_at: r.get(4)?,
        updated_at: r.get(5)?,
        deleted_at: r.get(6)?,
    })
}

/// Any comment, deleted ones included.
pub(crate) fn comment(conn: &Connection, id: &str) -> Result<crate::model::Comment> {
    conn.query_row(
        &format!("SELECT {COMMENT_COLS} FROM comments c WHERE c.id = ?1"),
        [id],
        comment_row,
    )
    .optional()?
    .ok_or_else(|| Error::not_found("comment", id))
}

/// Live comments of live tasks, oldest first.
pub(crate) fn comments(conn: &Connection) -> Result<Vec<crate::model::Comment>> {
    query(
        conn,
        &format!(
            "SELECT {COMMENT_COLS} FROM comments c JOIN tasks t ON t.id = c.task_id
             WHERE c.deleted_at IS NULL AND t.deleted_at IS NULL ORDER BY c.created_at, c.id"
        ),
        &[],
        comment_row,
    )
}

/// Any member, including removed ones.
pub(crate) fn member(conn: &Connection, id: &str) -> Result<crate::model::Member> {
    conn.query_row(
        &format!("SELECT {MEMBER_COLS} FROM members WHERE id = ?1"),
        [id],
        member_row,
    )
    .optional()?
    .ok_or_else(|| Error::not_found("member", id))
}

/// Live members, by name.
pub(crate) fn members(conn: &Connection) -> Result<Vec<crate::model::Member>> {
    query(
        conn,
        &format!(
            "SELECT {MEMBER_COLS} FROM members WHERE deleted_at IS NULL
             ORDER BY name COLLATE NOCASE, id"
        ),
        &[],
        member_row,
    )
}

fn task_mark_row(r: &Row<'_>) -> rusqlite::Result<crate::model::TaskMark> {
    Ok(crate::model::TaskMark {
        id: r.get(0)?,
        today_on: r.get(1)?,
        created_at: r.get(2)?,
        updated_at: r.get(3)?,
        deleted_at: r.get(4)?,
    })
}

/// A task's mark (ADR 033), deleted ones included; `None` when it has none.
pub(crate) fn task_mark(conn: &Connection, id: &str) -> Result<Option<crate::model::TaskMark>> {
    Ok(conn
        .query_row(
            "SELECT id, today_on, created_at, updated_at, deleted_at FROM task_marks WHERE id = ?1",
            [id],
            task_mark_row,
        )
        .optional()?)
}

/// Every live task mark.
pub(crate) fn task_marks(conn: &Connection) -> Result<Vec<crate::model::TaskMark>> {
    query(
        conn,
        "SELECT id, today_on, created_at, updated_at, deleted_at FROM task_marks
         WHERE deleted_at IS NULL ORDER BY id",
        &[],
        task_mark_row,
    )
}

/// Any meeting, including soft-deleted ones.
pub(crate) fn meeting(conn: &Connection, id: &str) -> Result<Meeting> {
    conn.query_row(
        &format!("SELECT {MEETING_COLS} FROM meetings WHERE id = ?1"),
        [id],
        meeting_row,
    )
    .optional()?
    .ok_or_else(|| Error::not_found("meeting", id))
}

/// Live meetings by start, optionally only those linked to a project, epic or task.
pub(crate) fn meetings(conn: &Connection, link: Option<(&str, &str)>) -> Result<Vec<Meeting>> {
    match link {
        None => query(
            conn,
            &format!(
                "SELECT {MEETING_COLS} FROM meetings WHERE deleted_at IS NULL
                 ORDER BY started_at, id"
            ),
            &[],
            meeting_row,
        ),
        Some((column, id)) => {
            let column = match column {
                "project" => "project_id",
                "epic" => "epic_id",
                "task" => "task_id",
                other => return Err(Error::invalid(format!("meetings have no '{other}' link"))),
            };
            query(
                conn,
                &format!(
                    "SELECT {MEETING_COLS} FROM meetings WHERE deleted_at IS NULL AND {column} = ?1
                     ORDER BY started_at, id"
                ),
                &[&id],
                meeting_row,
            )
        }
    }
}

/// Every live entity, in display order (rank, then id).
pub(crate) fn snapshot(conn: &Connection) -> Result<Snapshot> {
    snapshot_with(conn, false)
}

/// Like [`snapshot`]; with `keep_task_rows`, time blocks and agent sessions stay even when
/// their task is deleted here, for the spaces layer to judge against both spaces (a task
/// shared to the team is deleted here and live there, under the same id).
pub(crate) fn snapshot_with(conn: &Connection, keep_task_rows: bool) -> Result<Snapshot> {
    let task_live = if keep_task_rows {
        "1"
    } else {
        "t.deleted_at IS NULL"
    };
    let mut tasks = query(
        conn,
        &format!("SELECT {TASK_COLS} FROM tasks WHERE deleted_at IS NULL ORDER BY rank, id"),
        &[],
        task_row,
    )?;
    attach_tags(conn, &mut tasks, None)?;
    Ok(Snapshot {
        tasks,
        projects: query(
            conn,
            &format!(
                "SELECT {PROJECT_COLS} FROM projects WHERE deleted_at IS NULL ORDER BY rank, id"
            ),
            &[],
            project_row,
        )?,
        epics: query(
            conn,
            &format!("SELECT {EPIC_COLS} FROM epics WHERE deleted_at IS NULL ORDER BY rank, id"),
            &[],
            epic_row,
        )?,
        statuses: live_statuses(conn)?,
        tags: query(
            conn,
            &format!("SELECT {TAG_COLS} FROM tags WHERE deleted_at IS NULL ORDER BY name, id"),
            &[],
            tag_row,
        )?,
        views: query(
            conn,
            &format!("SELECT {VIEW_COLS} FROM views WHERE deleted_at IS NULL ORDER BY rank, id"),
            &[],
            view_row,
        )?,
        // A deleted task, meeting, note or board keeps its attachment rows, so undoing the
        // delete restores them.
        attachments: query(
            conn,
            "SELECT a.id, a.task_id, a.hash, a.name, a.mime, a.size, a.created_at,
                    a.updated_at, a.deleted_at, a.meeting_id, a.note_id, a.board_id
             FROM attachments a
             LEFT JOIN tasks t ON t.id = a.task_id
             LEFT JOIN meetings m ON m.id = a.meeting_id
             LEFT JOIN notes n ON n.id = a.note_id
             LEFT JOIN boards b ON b.id = a.board_id
             WHERE a.deleted_at IS NULL
               AND (t.deleted_at IS NULL AND t.id IS NOT NULL
                    OR m.deleted_at IS NULL AND m.id IS NOT NULL
                    OR n.deleted_at IS NULL AND n.id IS NOT NULL
                    OR b.deleted_at IS NULL AND b.id IS NOT NULL)
             ORDER BY a.created_at, a.id",
            &[],
            attachment_row,
        )?,
        // Like attachments, a deleted task hides its blocks without deleting them. A block
        // on a task of the team space has no task here (ADR 033): the spaces layer drops
        // those whose task is gone from both spaces.
        time_blocks: query(
            conn,
            &format!(
                "SELECT b.id, b.task_id, b.start_at, b.end_at, b.outcome, b.created_at,
                    b.updated_at, b.deleted_at, b.skip_calendar
             FROM time_blocks b LEFT JOIN tasks t ON t.id = b.task_id
             WHERE b.deleted_at IS NULL AND {task_live}
             ORDER BY b.start_at, b.id"
            ),
            &[],
            time_block_row,
        )?,
        agent_sessions: query(
            conn,
            &format!(
                "SELECT {SESSION_COLS} FROM agent_sessions s LEFT JOIN tasks t ON t.id = s.task_id
                 WHERE s.deleted_at IS NULL AND {task_live}
                 ORDER BY s.started_at, s.id"
            ),
            &[],
            session_row,
        )?,
        meetings: meetings(conn, None)?,
        terminal_sessions: terminal_sessions(conn)?,
        note_folders: crate::notes::folders(conn)?,
        notes: crate::notes::notes(conn)?,
        members: members(conn)?,
        comments: comments(conn)?,
        board_folders: crate::boards::folders(conn)?,
        boards: crate::boards::boards(conn)?,
    })
}

/// Live task ids matching every word of `text` (prefix match on title and description),
/// best match first.
pub(crate) fn search(conn: &Connection, text: &str, limit: u32) -> Result<Vec<Id>> {
    let terms: Vec<String> = text
        .split_whitespace()
        .map(|word| format!("\"{}\"*", word.replace('"', "\"\"")))
        .collect();
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let fts_query = terms.join(" ");
    query(
        conn,
        "SELECT t.id FROM tasks_fts
         JOIN tasks t ON t.rowid = tasks_fts.rowid
         WHERE tasks_fts MATCH ?1 AND t.deleted_at IS NULL
         ORDER BY bm25(tasks_fts), t.rank
         LIMIT ?2",
        &[&fts_query, &limit],
        |r| r.get(0),
    )
}

/// Something a teammate did that concerns a member (ADR 033, T5): a mention of them in a
/// comment, a task's description, a note or on a board, a task assigned to them, or a reply in
/// a thread they started on a board.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Notice {
    /// The op's `seq`: notices after the last one seen are new.
    pub seq: i64,
    /// When it happened, Unix ms.
    pub at: crate::model::Timestamp,
    /// `mention`, `assigned` or `reply`.
    pub kind: String,
    /// The task it is about; `None` for a note or a board.
    pub task_id: Option<Id>,
    /// Set for a mention in a comment.
    pub comment_id: Option<Id>,
    /// Set for a mention in a note.
    pub note_id: Option<Id>,
    /// Set for a comment on a board, with the first comment of its thread (ADR 043).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board_id: Option<Id>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<Id>,
    /// Who did it.
    pub author_id: Id,
}

/// `@name` newly in an op's `field`: in the text it wrote, not in the text it replaced (an
/// edit elsewhere in a text that already mentions someone is no news).
fn newly_mentions(field: &str) -> String {
    format!(
        "(instr(lower(coalesce(json_extract(o.patch, '$.{field}'), '')), ?2) > 0
          AND instr(lower(coalesce(json_extract(o.inverse, '$.{field}'), '')), ?2) = 0)"
    )
}

/// Mentions of `@name` (in comments, task descriptions, notes and on boards), assignments to
/// `member` and replies in their threads on boards, by anyone else, newest first, with
/// `seq > after`. What was deleted since is left out.
pub(crate) fn notices(
    conn: &Connection,
    member: &str,
    name: &str,
    after: i64,
    limit: u32,
) -> Result<Vec<Notice>> {
    let mention = format!("@{}", name.to_lowercase());
    let sql = format!(
        "SELECT o.seq, o.hlc, o.entity, o.entity_id, o.author_id,
                CASE o.entity
                  WHEN 'comment' THEN (SELECT task_id FROM comments WHERE id = o.entity_id)
                  WHEN 'task' THEN o.entity_id END,
                o.entity = 'task' AND json_extract(o.patch, '$.assignee_id') IS ?1,
                b.board_id, coalesce(b.parent_id, b.id), {comment}
         FROM ops o
         LEFT JOIN board_comments b ON o.entity = 'board_comment' AND b.id = o.entity_id
         WHERE o.seq > ?3 AND o.author_id IS NOT NULL AND o.author_id <> ?1
           AND o.kind IN ('create', 'update')
           AND ((o.entity = 'comment' AND {comment}
                 AND EXISTS (SELECT 1 FROM comments c JOIN tasks t ON t.id = c.task_id
                             WHERE c.id = o.entity_id AND c.deleted_at IS NULL
                               AND t.deleted_at IS NULL))
             OR (o.entity = 'task'
                 AND (json_extract(o.patch, '$.assignee_id') IS ?1 OR {description})
                 AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = o.entity_id
                             AND t.deleted_at IS NULL))
             OR (o.entity = 'note' AND {note}
                 AND EXISTS (SELECT 1 FROM notes n WHERE n.id = o.entity_id
                             AND n.deleted_at IS NULL))
             OR (o.entity = 'board_comment' AND b.deleted_at IS NULL
                 AND EXISTS (SELECT 1 FROM boards d WHERE d.id = b.board_id
                             AND d.deleted_at IS NULL)
                 AND EXISTS (SELECT 1 FROM board_comments r
                             WHERE r.id = coalesce(b.parent_id, b.id) AND r.deleted_at IS NULL
                               AND ({comment} OR (o.kind = 'create' AND r.id <> b.id
                                                  AND r.author_id = ?1)))))
         ORDER BY o.seq DESC LIMIT ?4",
        comment = newly_mentions("body"),
        description = newly_mentions("description"),
        note = newly_mentions("body"),
    );
    query(conn, &sql, &[&member, &mention, &after, &limit], |r| {
        let entity: String = r.get(2)?;
        let id: String = r.get(3)?;
        let hlc: String = r.get(1)?;
        let assigned: bool = r.get(6)?;
        let mentioned: bool = r.get(9)?;
        Ok(Notice {
            seq: r.get(0)?,
            at: hlc
                .split('-')
                .next()
                .and_then(|w| w.parse().ok())
                .unwrap_or(0),
            kind: match (assigned, entity.as_str(), mentioned) {
                (true, _, _) => "assigned",
                (false, "board_comment", false) => "reply",
                _ => "mention",
            }
            .to_owned(),
            task_id: r.get(5)?,
            comment_id: (entity == "comment").then(|| id.clone()),
            note_id: (entity == "note").then_some(id),
            board_id: r.get(7)?,
            thread_id: r.get::<_, Option<Id>>(8)?,
            author_id: r.get(4)?,
        })
    })
}

/// One recorded change to a task, for its activity feed.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Activity {
    pub seq: i64,
    /// When it happened (wall-clock part of the HLC), Unix ms.
    pub at: crate::model::Timestamp,
    pub batch_id: Option<Id>,
    /// `create`, `update`, `delete`, `restore`, `link` (tag added), `unlink` (tag removed),
    /// or for attachments `attach`, `detach` and `rename_attachment` (field `name`), or for
    /// time blocks `schedule`, `unschedule`, `reschedule` (fields `start_at`, `end_at`) and
    /// `block_outcome` (field `outcome`), or for agent sessions `agent_start` (field
    /// `folder`), `agent_end` (fields `state`, `summary`) and `agent_note` (field `body`).
    pub kind: String,
    pub fields: Vec<FieldChange>,
    /// The member who made the change, in a team space (ADR 033).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_id: Option<Id>,
}

/// A field's value before and after, JSON-encoded (`null` for none).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct FieldChange {
    pub field: String,
    pub before: String,
    pub after: String,
}

/// A task's history, newest first, including its attachments. Bookkeeping-only updates
/// (`updated_at`, rank rebalances) are skipped.
pub(crate) fn task_activity(conn: &Connection, task_id: &str, limit: u32) -> Result<Vec<Activity>> {
    type Row = (
        i64,
        String,
        Option<String>,
        String,
        String,
        String,
        String,
        String,
        Option<String>,
    );
    let rows: Vec<Row> = query(
        conn,
        "SELECT seq, hlc, batch_id, entity, entity_id, kind, patch, inverse, author_id FROM ops
         WHERE (entity IN ('task', 'task_tag') AND entity_id = ?1)
            OR (entity = 'attachment'
                AND entity_id IN (SELECT id FROM attachments WHERE task_id = ?1))
            OR (entity = 'time_block'
                AND entity_id IN (SELECT id FROM time_blocks WHERE task_id = ?1))
            OR (entity = 'agent_session'
                AND entity_id IN (SELECT id FROM agent_sessions WHERE task_id = ?1))
            OR (entity = 'agent_note'
                AND entity_id IN (SELECT id FROM agent_notes WHERE task_id = ?1))
         ORDER BY seq DESC LIMIT ?2",
        &[&task_id, &(limit * 2)],
        |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
            ))
        },
    )?;
    let mut out = Vec::new();
    for (seq, hlc, batch_id, entity, entity_id, kind, patch, inverse, author_id) in rows {
        let patch: serde_json::Map<String, serde_json::Value> = serde_json::from_str(&patch)?;
        let inverse: serde_json::Map<String, serde_json::Value> = serde_json::from_str(&inverse)?;
        let (kind, fields) = if entity == "attachment" {
            match attachment_entry(conn, &entity_id, &kind, &patch, &inverse)? {
                Some(entry) => entry,
                None => continue,
            }
        } else if entity == "time_block" {
            match time_block_entry(conn, &entity_id, &kind, &patch, &inverse)? {
                Some(entry) => entry,
                None => continue,
            }
        } else if entity == "agent_session" || entity == "agent_note" {
            match agent_entry(&entity, &kind, &patch) {
                Some(entry) => entry,
                None => continue,
            }
        } else {
            // A rank-only update without `updated_at` is a column rebalance, not a user edit.
            if kind == "update" && patch.len() == 1 && patch.contains_key("rank") {
                continue;
            }
            let fields: Vec<FieldChange> = patch
                .iter()
                .filter(|(k, _)| k.as_str() != "updated_at")
                .filter(|_| kind != "create" || entity == "task_tag")
                .map(|(k, after)| FieldChange {
                    field: k.clone(),
                    before: if entity == "task_tag" {
                        "null".to_owned()
                    } else {
                        inverse
                            .get(k)
                            .unwrap_or(&serde_json::Value::Null)
                            .to_string()
                    },
                    after: after.to_string(),
                })
                .collect();
            if fields.is_empty() && kind == "update" {
                continue;
            }
            (kind, fields)
        };
        out.push(Activity {
            seq,
            at: hlc
                .split('-')
                .next()
                .and_then(|w| w.parse().ok())
                .unwrap_or(0),
            batch_id,
            kind,
            fields,
            author_id,
        });
        if out.len() == limit as usize {
            break;
        }
    }
    Ok(out)
}

/// An agent op as an activity entry: `agent_start` (field `folder`), `agent_end` (when a
/// session leaves `running`; fields `state` and `summary`) or `agent_note` (field `body`).
fn agent_entry(
    entity: &str,
    kind: &str,
    patch: &serde_json::Map<String, serde_json::Value>,
) -> Option<(String, Vec<FieldChange>)> {
    let field = |name: &str| {
        patch.get(name).map(|after| FieldChange {
            field: name.to_owned(),
            before: "null".to_owned(),
            after: after.to_string(),
        })
    };
    match (entity, kind) {
        ("agent_session", "create") => Some((
            "agent_start".to_owned(),
            field("folder").into_iter().collect(),
        )),
        ("agent_session", "update") => {
            let state = patch.get("state")?.as_str()?;
            // Only an end is news; starting again or moving to a terminal is not.
            if SessionState::parse(state).is_none_or(SessionState::is_active) {
                return None;
            }
            Some((
                "agent_end".to_owned(),
                [field("state"), field("summary")]
                    .into_iter()
                    .flatten()
                    .collect(),
            ))
        }
        ("agent_note", "create") => {
            Some(("agent_note".to_owned(), field("body").into_iter().collect()))
        }
        _ => None,
    }
}

/// An attachment op as an activity entry: `attach` (created or restored), `detach`, or
/// `rename_attachment`, with a `name` field.
fn attachment_entry(
    conn: &Connection,
    id: &str,
    kind: &str,
    patch: &serde_json::Map<String, serde_json::Value>,
    inverse: &serde_json::Map<String, serde_json::Value>,
) -> Result<Option<(String, Vec<FieldChange>)>> {
    let name = serde_json::Value::String(attachment(conn, id)?.name);
    let null = serde_json::Value::Null;
    let (kind, before, after) = match kind {
        "create" | "restore" => ("attach", &null, patch.get("name").unwrap_or(&name)),
        "delete" => ("detach", &null, &name),
        "update" => match patch.get("name") {
            Some(after) => (
                "rename_attachment",
                inverse.get("name").unwrap_or(&null),
                after,
            ),
            None => return Ok(None),
        },
        _ => return Ok(None),
    };
    Ok(Some((
        kind.to_owned(),
        vec![FieldChange {
            field: "name".to_owned(),
            before: before.to_string(),
            after: after.to_string(),
        }],
    )))
}

/// A time block op as an activity entry: `schedule` (created or restored), `unschedule`,
/// `reschedule` (moved or resized) or `block_outcome`. Times are the block's after the op.
fn time_block_entry(
    conn: &Connection,
    id: &str,
    kind: &str,
    patch: &serde_json::Map<String, serde_json::Value>,
    inverse: &serde_json::Map<String, serde_json::Value>,
) -> Result<Option<(String, Vec<FieldChange>)>> {
    let block = time_block(conn, id)?;
    let null = serde_json::Value::Null;
    let times = |before: bool| -> Vec<FieldChange> {
        ["start_at", "end_at"]
            .into_iter()
            .map(|field| {
                let current = serde_json::json!(if field == "start_at" {
                    block.start_at
                } else {
                    block.end_at
                });
                let after = patch.get(field).unwrap_or(&current);
                FieldChange {
                    field: field.to_owned(),
                    before: if before {
                        inverse.get(field).unwrap_or(after).to_string()
                    } else {
                        null.to_string()
                    },
                    after: after.to_string(),
                }
            })
            .collect()
    };
    let entry = match kind {
        "create" | "restore" => ("schedule", times(false)),
        "delete" => ("unschedule", times(false)),
        "update" if patch.contains_key("start_at") || patch.contains_key("end_at") => {
            ("reschedule", times(true))
        }
        "update" => match patch.get("outcome") {
            Some(after) => (
                "block_outcome",
                vec![FieldChange {
                    field: "outcome".to_owned(),
                    before: inverse.get("outcome").unwrap_or(&null).to_string(),
                    after: after.to_string(),
                }],
            ),
            None => return Ok(None),
        },
        _ => return Ok(None),
    };
    Ok(Some((entry.0.to_owned(), entry.1)))
}
