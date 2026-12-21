//! Jira Cloud sync (ADR 049): the provider-neutral engine. The HTTP client lives in
//! `taskmaster-client` (`jira.rs`); tests run this against an in-memory Jira.
//!
//! A task is linked to an issue by its `jira_key` (synced task data). Where the task sits
//! here (project, epic) is independent of the issue's Jira project: moving it never moves
//! the issue. Each Jira project the user ticks has a place where its new issues land.
//!
//! Each sync reads the issues that changed in Jira (the ticked projects, and every linked
//! issue wherever it is), then merges field by field against what both sides held after
//! the last sync (`jira_links.base`): a field changed on one side only goes across; a field
//! changed on both takes Jira's value. Title, description, status, priority and due date go
//! both ways; Jira labels come in as tags and local tags are never sent.
//!
//! Edits coming from Jira change tasks through `execute`, as one undoable batch per sync.
//! The mirror tables are written directly, like the calendar's (ADR 014). The store is
//! locked only between network calls.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::calendar::StoreAccess;
use crate::clock::new_id;
use crate::commands::{Command, NewTag, NewTask, TaskChange};
use crate::error::{Error, Result};
use crate::model::{Id, IsoDate, Priority, StatusCategory, Task, Timestamp};
use crate::query;
use crate::store::Store;

/// Linked issues read per search.
const IDS_PER_SEARCH: usize = 50;
/// Warnings kept in one report.
const MAX_WARNINGS: usize = 30;

// ---------------------------------------------------------------------------------------
// What the provider deals in

/// Jira's status category, which drives behavior whatever the status is called.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum JiraCategory {
    /// To do.
    New,
    /// In progress.
    Indeterminate,
    Done,
}

impl JiraCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::New => "new",
            Self::Indeterminate => "indeterminate",
            Self::Done => "done",
        }
    }

    /// Jira's `statusCategory.key`; anything unknown counts as to do.
    pub fn parse(key: &str) -> Self {
        match key {
            "indeterminate" => Self::Indeterminate,
            "done" => Self::Done,
            _ => Self::New,
        }
    }

    fn of_local(category: StatusCategory) -> Self {
        match category {
            StatusCategory::Backlog | StatusCategory::Todo => Self::New,
            StatusCategory::InProgress => Self::Indeterminate,
            StatusCategory::Done | StatusCategory::Cancelled => Self::Done,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JiraStatus {
    pub id: String,
    pub name: String,
    pub category: JiraCategory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct JiraIssueType {
    pub id: String,
    pub name: String,
    pub subtask: bool,
    /// 1 for epics, 0 for standard issues, -1 for subtasks.
    pub hierarchy_level: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteProject {
    pub id: String,
    pub key: String,
    pub name: String,
}

/// An issue as the engine sees it: the description already in markdown.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteIssue {
    pub id: String,
    pub key: String,
    pub project_key: String,
    /// Of its issue type: epics (1) are not imported.
    pub hierarchy_level: i32,
    pub summary: String,
    pub description: String,
    /// The description holds what markdown cannot carry back (images, mentions, panels,
    /// tables, colours…): edits made here are not sent, so they cannot erase it.
    pub description_lossy: bool,
    pub status: JiraStatus,
    pub priority: Option<String>,
    pub due_date: Option<IsoDate>,
    pub labels: Vec<String>,
    /// The parent issue's id (a subtask's parent, or its epic).
    pub parent_id: Option<String>,
    pub updated: Timestamp,
}

/// Fields to change on an issue; `None` leaves a field alone.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct IssueFields {
    pub summary: Option<String>,
    pub description: Option<String>,
    pub priority: Option<Option<String>>,
    pub due_date: Option<Option<IsoDate>>,
}

impl IssueFields {
    pub fn is_empty(&self) -> bool {
        self == &Self::default()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewIssue {
    pub project_key: String,
    pub issue_type_id: String,
    pub summary: String,
    pub description: String,
    pub priority: Option<String>,
    pub due_date: Option<IsoDate>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JiraTransition {
    pub id: String,
    pub name: String,
    pub to: JiraStatus,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JiraError {
    /// The issue or project does not exist, or the user cannot see it.
    NotFound,
    /// The token was refused: connect again.
    Auth(String),
    /// Jira refused the request (a field not on the issue's screen, a bad value, no
    /// permission). Jira's reasons joined by `; `, a field's as `field: reason`.
    Refused(String),
    Other(String),
}

impl std::fmt::Display for JiraError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound => write!(f, "not found in Jira"),
            Self::Auth(m) => write!(f, "Jira refused the token: {m}"),
            Self::Refused(m) => write!(f, "Jira refused the change: {m}"),
            Self::Other(m) => write!(f, "{m}"),
        }
    }
}

impl From<JiraError> for Error {
    fn from(err: JiraError) -> Self {
        Error::Remote(err.to_string())
    }
}

pub type JiraResult<T> = std::result::Result<T, JiraError>;

/// Network calls to one Jira site, as one user.
pub trait JiraProvider {
    fn projects(&mut self) -> JiraResult<Vec<RemoteProject>>;
    /// The statuses a project's workflows use, each once.
    fn statuses(&mut self, project_key: &str) -> JiraResult<Vec<JiraStatus>>;
    fn issue_types(&mut self, project_key: &str) -> JiraResult<Vec<JiraIssueType>>;
    /// Every page of a JQL search.
    fn search(&mut self, jql: &str) -> JiraResult<Vec<RemoteIssue>>;
    fn issue(&mut self, id: &str) -> JiraResult<RemoteIssue>;
    /// Creates the issue and reads it back.
    fn create(&mut self, issue: &NewIssue) -> JiraResult<RemoteIssue>;
    fn update(&mut self, id: &str, fields: &IssueFields) -> JiraResult<()>;
    fn transitions(&mut self, id: &str) -> JiraResult<Vec<JiraTransition>>;
    fn transition(&mut self, id: &str, transition_id: &str) -> JiraResult<()>;
}

// ---------------------------------------------------------------------------------------
// What front ends read and set

/// Which issues of a project come in.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum JiraScope {
    /// Assigned to the user.
    #[default]
    Mine,
    All,
}

impl JiraScope {
    fn as_str(self) -> &'static str {
        match self {
            Self::Mine => "mine",
            Self::All => "all",
        }
    }

    fn parse(value: &str) -> Self {
        if value == "all" {
            Self::All
        } else {
            Self::Mine
        }
    }
}

/// A project of the site and the user's choice for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct JiraProject {
    pub id: String,
    pub key: String,
    pub name: String,
    pub synced: bool,
    pub scope: JiraScope,
    /// Where its new issues land here; the Inbox when `None`.
    pub target_project_id: Option<Id>,
    pub target_epic_id: Option<Id>,
    /// Its last import; `None` until the first.
    pub pulled_at: Option<Timestamp>,
}

/// The user's choice for one project.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct JiraProjectChoice {
    pub synced: bool,
    pub scope: JiraScope,
    pub target_project_id: Option<Id>,
    pub target_epic_id: Option<Id>,
}

/// A Jira status and the status it maps to here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct JiraStatusMapping {
    pub id: String,
    pub name: String,
    pub category: JiraCategory,
    /// Chosen by the user; `None` is automatic.
    pub status_id: Option<Id>,
    /// What it maps to now (the choice, else the automatic one).
    pub effective_id: Option<Id>,
}

/// What one sync did.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct JiraSyncReport {
    /// New tasks made from issues.
    pub imported: u32,
    /// Tasks changed by edits made in Jira.
    pub pulled: u32,
    /// Issues changed by edits made here.
    pub pushed: u32,
    /// Tasks found linked by their key and followed again (another device, a reconnect).
    pub relinked: u32,
    /// What could not be done, e.g. a status with no transition to it.
    pub warnings: Vec<String>,
}

impl JiraSyncReport {
    fn warn(&mut self, message: String) {
        if self.warnings.len() < MAX_WARNINGS {
            self.warnings.push(message);
        }
    }
}

impl Store {
    /// The site's projects as last listed, in Jira's order.
    pub fn jira_projects(&self) -> Result<Vec<JiraProject>> {
        load_projects(self.conn())
    }

    pub fn set_jira_project(&self, id: &str, choice: &JiraProjectChoice) -> Result<()> {
        let conn = self.conn();
        if let Some(project) = &choice.target_project_id {
            let p = query::project(conn, project)?;
            if p.deleted_at.is_some() {
                return Err(Error::not_found("project", project));
            }
        }
        if let Some(epic) = &choice.target_epic_id {
            let e = query::epic(conn, epic)?;
            if e.deleted_at.is_some() {
                return Err(Error::not_found("epic", epic));
            }
        }
        // A new scope starts over: the next sync imports what it newly covers (the issues
        // assigned to others are not all updated since the last one).
        let changed = conn.execute(
            "UPDATE jira_projects SET synced = ?2, scope = ?3, target_project_id = ?4,
                target_epic_id = ?5,
                pulled_at = CASE WHEN scope = ?3 THEN pulled_at ELSE NULL END
             WHERE id = ?1",
            params![
                id,
                choice.synced,
                choice.scope.as_str(),
                choice.target_project_id,
                choice.target_epic_id
            ],
        )?;
        if changed == 0 {
            return Err(Error::not_found("Jira project", id));
        }
        Ok(())
    }

    /// The Jira statuses seen, by category then name, with what each maps to.
    pub fn jira_statuses(&self) -> Result<Vec<JiraStatusMapping>> {
        let conn = self.conn();
        let ctx = StatusCtx::load(conn)?;
        let mut stmt = conn.prepare(
            "SELECT id, name, category, status_id FROM jira_statuses
             ORDER BY CASE category WHEN 'new' THEN 0 WHEN 'indeterminate' THEN 1 ELSE 2 END,
                      name COLLATE NOCASE",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                JiraStatus {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    category: JiraCategory::parse(&r.get::<_, String>(2)?),
                },
                r.get::<_, Option<String>>(3)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (status, chosen) = row?;
            out.push(JiraStatusMapping {
                effective_id: ctx.local_for(&status),
                id: status.id,
                name: status.name,
                category: status.category,
                status_id: chosen,
            });
        }
        Ok(out)
    }

    /// Maps a Jira status to a status here, or back to automatic with `None`.
    pub fn set_jira_status(&self, jira_status_id: &str, status_id: Option<&str>) -> Result<()> {
        if let Some(id) = status_id {
            let s = query::status(self.conn(), id)?;
            if s.deleted_at.is_some() {
                return Err(Error::not_found("status", id));
            }
        }
        let changed = self.conn().execute(
            "UPDATE jira_statuses SET status_id = ?2 WHERE id = ?1",
            params![jira_status_id, status_id],
        )?;
        if changed == 0 {
            return Err(Error::not_found("Jira status", jira_status_id));
        }
        Ok(())
    }

    /// Whether a linked task changed here since its last sync, so a sync has something to
    /// send. Edits to other tasks, and a sync's own changes, leave it false.
    pub fn jira_has_local_changes(&self) -> Result<bool> {
        let conn = self.conn();
        for link in load_links(conn)? {
            if let Ok(task) = query::task(conn, &link.task_id)
                && is_followed(&task, &link)
                && LocalSide::of(&task) != link.base.local
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Forgets the site (disconnecting). Tasks keep their `jira_key`, so connecting again
    /// links them back instead of importing their issues twice.
    pub fn clear_jira_sync(&self) -> Result<()> {
        self.conn().execute_batch(
            "DELETE FROM jira_links; DELETE FROM jira_projects; DELETE FROM jira_statuses;
             DELETE FROM jira_state;",
        )?;
        Ok(())
    }
}

// ---------------------------------------------------------------------------------------
// Projects

/// Lists the site's projects again, keeping the user's choices.
pub fn refresh_projects<S: StoreAccess, P: JiraProvider>(
    store: &S,
    provider: &mut P,
) -> Result<Vec<JiraProject>> {
    let projects = provider.projects()?;
    store.with(|s| {
        let conn = s.conn();
        let ids: Vec<&str> = projects.iter().map(|p| p.id.as_str()).collect();
        let tx = conn.unchecked_transaction()?;
        for (rank, p) in projects.iter().enumerate() {
            tx.execute(
                "INSERT INTO jira_projects (id, key, name, rank) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(id) DO UPDATE SET key = ?2, name = ?3, rank = ?4",
                params![p.id, p.key, p.name, i64::try_from(rank).unwrap_or(i64::MAX)],
            )?;
        }
        let known: Vec<String> = {
            let mut stmt = tx.prepare("SELECT id FROM jira_projects")?;
            stmt.query_map([], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?
        };
        for id in known.iter().filter(|id| !ids.contains(&id.as_str())) {
            tx.execute("DELETE FROM jira_projects WHERE id = ?1", [id])?;
        }
        tx.commit()?;
        load_projects(conn)
    })
}

fn load_projects(conn: &Connection) -> Result<Vec<JiraProject>> {
    let mut stmt = conn.prepare(
        "SELECT id, key, name, synced, scope, target_project_id, target_epic_id, pulled_at
         FROM jira_projects ORDER BY rank, key",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(JiraProject {
            id: r.get(0)?,
            key: r.get(1)?,
            name: r.get(2)?,
            synced: r.get(3)?,
            scope: JiraScope::parse(&r.get::<_, String>(4)?),
            target_project_id: r.get(5)?,
            target_epic_id: r.get(6)?,
            pulled_at: r.get(7)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn save_statuses(conn: &Connection, statuses: &[JiraStatus]) -> Result<()> {
    for s in statuses {
        conn.execute(
            "INSERT INTO jira_statuses (id, name, category) VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET name = ?2, category = ?3",
            params![s.id, s.name, s.category.as_str()],
        )?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------
// Statuses and priorities

struct LocalStatus {
    id: Id,
    name: String,
    category: StatusCategory,
}

/// Live statuses here (in workflow order) and the user's mapping.
struct StatusCtx {
    locals: Vec<LocalStatus>,
    chosen: HashMap<String, Id>,
}

impl StatusCtx {
    fn load(conn: &Connection) -> Result<Self> {
        let mut stmt = conn.prepare(
            "SELECT id, name, category FROM statuses WHERE project_id IS NULL AND deleted_at IS NULL ORDER BY rank",
        )?;
        let locals = stmt
            .query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get(1)?, r.get::<_, String>(2)?))
            })?
            .filter_map(|row| {
                row.ok().and_then(|(id, name, category)| {
                    StatusCategory::parse(&category).map(|category| LocalStatus {
                        id,
                        name,
                        category,
                    })
                })
            })
            .collect();
        let mut stmt =
            conn.prepare("SELECT id, status_id FROM jira_statuses WHERE status_id IS NOT NULL")?;
        let chosen = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Self { locals, chosen })
    }

    fn local(&self, id: &str) -> Option<&LocalStatus> {
        self.locals.iter().find(|s| s.id == id)
    }

    /// The user's choice, else the status of the same name, else the first of the same
    /// category (to do: Todo, then Backlog).
    fn local_for(&self, status: &JiraStatus) -> Option<Id> {
        if let Some(id) = self.chosen.get(&status.id)
            && self.local(id).is_some()
        {
            return Some(id.clone());
        }
        if let Some(s) = self
            .locals
            .iter()
            .find(|s| s.name.trim().eq_ignore_ascii_case(status.name.trim()))
        {
            return Some(s.id.clone());
        }
        let first = |category| self.locals.iter().find(|s| s.category == category);
        match status.category {
            JiraCategory::New => {
                first(StatusCategory::Todo).or_else(|| first(StatusCategory::Backlog))
            }
            JiraCategory::Indeterminate => first(StatusCategory::InProgress),
            JiraCategory::Done => first(StatusCategory::Done),
        }
        .or_else(|| self.locals.first())
        .map(|s| s.id.clone())
    }

    /// The transition that takes an issue to the Jira status matching `local_id`: one the
    /// user mapped to it, else one of the same name, else one of the same category.
    fn pick<'t>(
        &self,
        local_id: &str,
        transitions: &'t [JiraTransition],
    ) -> Option<&'t JiraTransition> {
        let local = self.local(local_id)?;
        transitions
            .iter()
            .find(|t| self.chosen.get(&t.to.id).is_some_and(|id| id == local_id))
            .or_else(|| {
                transitions
                    .iter()
                    .find(|t| t.to.name.trim().eq_ignore_ascii_case(local.name.trim()))
            })
            .or_else(|| {
                let category = JiraCategory::of_local(local.category);
                transitions.iter().find(|t| t.to.category == category)
            })
    }
}

/// Jira's priority names (the default scheme, and the older Blocker…Trivial one).
pub fn priority_from_jira(name: Option<&str>) -> Priority {
    match name.map(|n| n.trim().to_ascii_lowercase()).as_deref() {
        Some("highest" | "blocker" | "critical" | "urgent") => Priority::Urgent,
        Some("high" | "major") => Priority::High,
        Some("low" | "lowest" | "minor" | "trivial") => Priority::Low,
        _ => Priority::Normal,
    }
}

/// The name a priority is sent as (Jira's default scheme).
pub fn priority_to_jira(priority: Priority) -> &'static str {
    match priority {
        Priority::Urgent => "Highest",
        Priority::High => "High",
        Priority::Normal => "Medium",
        Priority::Low => "Low",
    }
}

// ---------------------------------------------------------------------------------------
// Links and their base

/// The task's fields as last synced.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct LocalSide {
    title: String,
    description: String,
    status_id: Id,
    priority: Priority,
    due_date: Option<IsoDate>,
}

impl LocalSide {
    fn of(task: &Task) -> Self {
        Self {
            title: task.title.clone(),
            description: task.description.clone(),
            status_id: task.status_id.clone(),
            priority: task.priority,
            due_date: task.due_date.clone(),
        }
    }
}

/// The issue's fields as last synced.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct RemoteSide {
    summary: String,
    description: String,
    #[serde(default)]
    description_lossy: bool,
    /// Empty when unknown (an issue created here and not read back): the task's status
    /// is then sent, never taken.
    status_id: String,
    priority: Option<String>,
    due_date: Option<IsoDate>,
    labels: Vec<String>,
}

impl RemoteSide {
    fn of(issue: &RemoteIssue) -> Self {
        let mut labels = issue.labels.clone();
        labels.sort();
        Self {
            summary: issue.summary.clone(),
            description: issue.description.clone(),
            description_lossy: issue.description_lossy,
            status_id: issue.status.id.clone(),
            priority: issue.priority.clone(),
            due_date: issue.due_date.clone(),
            labels,
        }
    }
}

/// What both sides held after the last sync. `remote: None` (a task linked again by its
/// key) makes every Jira field count as changed there: Jira wins.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Base {
    local: LocalSide,
    remote: Option<RemoteSide>,
}

struct Link {
    task_id: Id,
    issue_id: String,
    issue_key: String,
    base: Base,
}

fn load_links(conn: &Connection) -> Result<Vec<Link>> {
    let mut stmt = conn.prepare("SELECT task_id, issue_id, issue_key, base FROM jira_links")?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (task_id, issue_id, issue_key, base) = row?;
        // A base this version cannot read is dropped: the next sync links again, Jira wins.
        if let Ok(base) = serde_json::from_str(&base) {
            out.push(Link {
                task_id,
                issue_id,
                issue_key,
                base,
            });
        }
    }
    Ok(out)
}

fn save_link(conn: &Connection, task_id: &str, issue: &RemoteIssue, base: &Base) -> Result<()> {
    conn.execute(
        "DELETE FROM jira_links WHERE issue_id = ?1 AND task_id <> ?2",
        params![issue.id, task_id],
    )?;
    conn.execute(
        "INSERT INTO jira_links (task_id, issue_id, issue_key, base, remote_updated)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(task_id) DO UPDATE SET issue_id = ?2, issue_key = ?3, base = ?4,
             remote_updated = ?5",
        params![
            task_id,
            issue.id,
            issue.key,
            serde_json::to_string(base)?,
            issue.updated
        ],
    )?;
    Ok(())
}

/// A link still followed: its task is live and still carries the issue's key. A deleted or
/// unlinked task keeps its link, so its issue is not imported again.
fn is_followed(task: &Task, link: &Link) -> bool {
    task.deleted_at.is_none() && task.jira_key.as_deref() == Some(link.issue_key.as_str())
}

// ---------------------------------------------------------------------------------------
// The merge

/// What one linked task and its issue need.
#[derive(Default)]
struct Merge {
    /// Changes to the task.
    changes: Vec<TaskChange>,
    /// Labels added in Jira (tag names) and tags of labels removed there.
    add_tags: Vec<String>,
    remove_tags: Vec<Id>,
    /// Fields to send to the issue.
    push: IssueFields,
    /// The status here to move the issue to.
    push_status: Option<Id>,
    /// The description changed here but is not sent: Jira's holds what markdown loses.
    kept_description: bool,
}

/// Field by field: changed in Jira since the base → taken (also when changed here: Jira
/// wins); changed here only → sent.
fn merge(
    task: &Task,
    tag_names: &HashMap<Id, String>,
    base: &Base,
    remote: Option<&RemoteIssue>,
    ctx: &StatusCtx,
) -> Merge {
    let mut m = Merge::default();
    let now = remote.map(RemoteSide::of);
    let differs = |pick: fn(&RemoteSide) -> String| match (&base.remote, &now) {
        (_, None) => false,
        (None, Some(_)) => true,
        (Some(b), Some(r)) => pick(b) != pick(r),
    };
    let local = &base.local;

    // Title.
    if differs(|r| r.summary.clone()) {
        let summary = &remote.expect("changed there").summary;
        if !summary.trim().is_empty() && *summary != task.title {
            m.changes.push(TaskChange::Title(summary.clone()));
        }
    } else if task.title != local.title {
        m.push.summary = Some(task.title.clone());
    }

    // Description.
    if differs(|r| r.description.clone()) {
        let description = &remote.expect("changed there").description;
        if *description != task.description {
            m.changes.push(TaskChange::Description(description.clone()));
        }
    } else if task.description != local.description {
        let lossy = match remote {
            Some(r) => r.description_lossy,
            None => base.remote.as_ref().is_some_and(|b| b.description_lossy),
        };
        if lossy {
            m.kept_description = true;
        } else {
            m.push.description = Some(task.description.clone());
        }
    }

    // Due date.
    if differs(|r| r.due_date.clone().unwrap_or_default()) {
        let due = &remote.expect("changed there").due_date;
        if *due != task.due_date {
            m.changes.push(TaskChange::DueDate(due.clone()));
        }
    } else if task.due_date != local.due_date {
        m.push.due_date = Some(task.due_date.clone());
    }

    // Priority: compared as the four levels, so "Blocker" is not renamed "Highest".
    let remote_priority = remote
        .map(|r| r.priority.clone())
        .or_else(|| base.remote.as_ref().map(|b| b.priority.clone()));
    if differs(|r| r.priority.clone().unwrap_or_default()) {
        let p = priority_from_jira(remote.and_then(|r| r.priority.as_deref()));
        if p != task.priority {
            m.changes.push(TaskChange::Priority(p));
        }
    } else if task.priority != local.priority
        && remote_priority.is_none_or(|p| priority_from_jira(p.as_deref()) != task.priority)
    {
        m.push.priority = Some(Some(priority_to_jira(task.priority).to_owned()));
    }

    // Status. Unknown in the base: the task's is sent.
    let status_known = base.remote.as_ref().is_none_or(|b| !b.status_id.is_empty());
    if status_known && differs(|r| r.status_id.clone()) {
        let status = &remote.expect("changed there").status;
        if let Some(id) = ctx.local_for(status)
            && id != task.status_id
        {
            m.changes.push(TaskChange::StatusId(id));
        }
    } else if task.status_id != local.status_id {
        let there = remote.map(|r| &r.status);
        let already = there.is_some_and(|s| ctx.local_for(s).as_deref() == Some(&task.status_id));
        if !already {
            m.push_status = Some(task.status_id.clone());
        }
    }

    // Labels come in as tags; tags are never sent.
    if let Some(r) = &now {
        let before: Vec<String> = base
            .remote
            .as_ref()
            .map(|b| b.labels.clone())
            .unwrap_or_default();
        if base.remote.is_none() || before != r.labels {
            let has = |name: &str| {
                task.tag_ids.iter().any(|id| {
                    tag_names
                        .get(id)
                        .is_some_and(|n| n.eq_ignore_ascii_case(name))
                })
            };
            for label in r.labels.iter().filter(|l| !before.contains(l)) {
                if !has(label) {
                    m.add_tags.push(label.clone());
                }
            }
            for label in before.iter().filter(|l| !r.labels.contains(l)) {
                if let Some(id) = task.tag_ids.iter().find(|id| {
                    tag_names
                        .get(*id)
                        .is_some_and(|n| n.eq_ignore_ascii_case(label))
                }) {
                    m.remove_tags.push(id.clone());
                }
            }
        }
    }
    m
}

// ---------------------------------------------------------------------------------------
// The sync

/// Minutes back from `now` to `since`, with two to spare (JQL's relative dates count in
/// whole minutes, in no time zone).
fn minutes_since(now: Timestamp, since: Timestamp) -> i64 {
    (now - since).max(0) / 60_000 + 2
}

fn project_jql(p: &JiraProject, now: Timestamp) -> String {
    let mut jql = format!("project = \"{}\"", p.key.replace('"', ""));
    if p.scope == JiraScope::Mine {
        jql.push_str(" AND assignee = currentUser()");
    }
    match p.pulled_at {
        // The first import leaves finished issues out.
        None => jql.push_str(" AND statusCategory != Done"),
        Some(at) => jql.push_str(&format!(" AND updated >= -{}m", minutes_since(now, at))),
    }
    jql.push_str(" ORDER BY updated ASC");
    jql
}

/// Tags by id, and live tags by lowercase name.
fn load_tags(conn: &Connection) -> Result<(HashMap<Id, String>, HashMap<String, Id>)> {
    let mut stmt = conn.prepare("SELECT id, name, deleted_at IS NULL FROM tags")?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, bool>(2)?,
        ))
    })?;
    let (mut names, mut live) = (HashMap::new(), HashMap::new());
    for row in rows {
        let (id, name, alive) = row?;
        if alive {
            live.insert(name.to_lowercase(), id.clone());
        }
        names.insert(id, name);
    }
    Ok((names, live))
}

/// The task carrying `key`, a live one first (deleted ones keep their key).
fn task_with_key(conn: &Connection, key: &str) -> Result<Option<Task>> {
    let id: Option<String> = conn
        .query_row(
            "SELECT id FROM tasks WHERE jira_key = ?1 ORDER BY deleted_at IS NOT NULL LIMIT 1",
            [key],
            |r| r.get(0),
        )
        .optional()?;
    id.map(|id| query::task(conn, &id)).transpose()
}

/// Commands that make tags for labels, and the tag ids to put on a task.
struct TagMaker<'a> {
    live: &'a mut HashMap<String, Id>,
}

impl TagMaker<'_> {
    fn ids(&mut self, labels: &[String], commands: &mut Vec<Command>) -> Vec<Id> {
        let mut out = Vec::new();
        for label in labels {
            let name = label.trim().trim_start_matches('#');
            if name.is_empty() || name.chars().any(char::is_whitespace) {
                continue;
            }
            let id = match self.live.get(&name.to_lowercase()) {
                Some(id) => id.clone(),
                None => {
                    let id = new_id();
                    commands.push(Command::CreateTag {
                        tag: NewTag {
                            id: Some(id.clone()),
                            name: name.to_owned(),
                            color: None,
                        },
                    });
                    self.live.insert(name.to_lowercase(), id.clone());
                    id
                }
            };
            if !out.contains(&id) {
                out.push(id);
            }
        }
        out
    }
}

/// One unit of local work: its commands, applied together or not at all when the batch of
/// a whole sync fails.
struct Step {
    commands: Vec<Command>,
    kind: StepKind,
}

enum StepKind {
    Import {
        task_id: Id,
        issue: Box<RemoteIssue>,
    },
    Merge(Box<Pending>),
}

/// A linked task to push and save after the local changes.
struct Pending {
    task_id: Id,
    issue_id: String,
    issue_key: String,
    issue: Option<RemoteIssue>,
    base: Base,
    /// The task once Jira's changes are in, read under the lock they were applied in: the
    /// new base, so an edit made while the sync runs is still to send.
    after: LocalSide,
    push: IssueFields,
    push_status: Option<Id>,
    kept_description: bool,
    relinked: bool,
}

/// One round: statuses, changes made in Jira (merged with those made here), then what
/// changed only here.
pub fn sync<S: StoreAccess, P: JiraProvider>(
    store: &S,
    provider: &mut P,
    now: Timestamp,
) -> Result<JiraSyncReport> {
    let mut report = JiraSyncReport::default();

    // 1. The statuses of the ticked projects.
    let synced: Vec<JiraProject> = store
        .with(|s| load_projects(s.conn()))?
        .into_iter()
        .filter(|p| p.synced)
        .collect();
    for p in &synced {
        match provider.statuses(&p.key) {
            Ok(statuses) => store.with(|s| save_statuses(s.conn(), &statuses))?,
            Err(JiraError::NotFound) => report.warn(format!("{}: project not found", p.key)),
            Err(JiraError::Refused(m)) => {
                report.warn(format!("{}: cannot read its statuses: {m}", p.key));
            }
            Err(e) => return Err(e.into()),
        }
    }

    // 2. What changed in Jira.
    let mut fetched: Vec<RemoteIssue> = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |issues: Vec<RemoteIssue>, fetched: &mut Vec<RemoteIssue>| {
        for i in issues {
            if seen.insert(i.id.clone()) {
                fetched.push(i);
            }
        }
    };
    let mut imported_projects = Vec::new();
    for p in &synced {
        match provider.search(&project_jql(p, now)) {
            Ok(issues) => {
                add(issues, &mut fetched);
                imported_projects.push(p.id.clone());
            }
            Err(JiraError::NotFound | JiraError::Refused(_)) => {
                report.warn(format!("{}: cannot search this project", p.key));
            }
            Err(e) => return Err(e.into()),
        }
    }
    let (links, pulled_at) = store.with(|s| -> Result<_> {
        let conn = s.conn();
        let pulled_at: Option<Timestamp> = conn
            .query_row("SELECT pulled_at FROM jira_state WHERE id = 1", [], |r| {
                r.get(0)
            })
            .optional()?
            .flatten();
        Ok((load_links(conn)?, pulled_at))
    })?;
    let followed_ids: Vec<String> = store.with(|s| {
        links
            .iter()
            .filter(|l| query::task(s.conn(), &l.task_id).is_ok_and(|t| is_followed(&t, l)))
            .map(|l| l.issue_id.clone())
            .collect()
    });
    let mut gone: Vec<String> = Vec::new();
    for chunk in followed_ids.chunks(IDS_PER_SEARCH) {
        let ids: Vec<&str> = chunk
            .iter()
            .map(String::as_str)
            .filter(|id| id.chars().all(|c| c.is_ascii_digit()))
            .collect();
        if ids.is_empty() {
            continue;
        }
        let mut jql = format!("id in ({})", ids.join(", "));
        if let Some(at) = pulled_at {
            jql.push_str(&format!(" AND updated >= -{}m", minutes_since(now, at)));
        }
        match provider.search(&jql) {
            Ok(issues) => add(issues, &mut fetched),
            // One issue gone fails the whole query: each is read on its own.
            Err(JiraError::Refused(_) | JiraError::NotFound) => {
                for id in ids {
                    match provider.issue(id) {
                        Ok(issue) => add(vec![issue], &mut fetched),
                        Err(JiraError::NotFound) => gone.push(id.to_owned()),
                        Err(JiraError::Refused(m)) => {
                            let key = links
                                .iter()
                                .find(|l| l.issue_id == id)
                                .map_or(id, |l| l.issue_key.as_str());
                            report.warn(format!("{key}: cannot be read: {m}"));
                        }
                        Err(e) => return Err(e.into()),
                    }
                }
            }
            Err(e) => return Err(e.into()),
        }
    }
    fetched.sort_by_key(|i| i.updated);

    // 3. Local work, planned and applied under one lock: what is pushed then is the task
    //    as it stands once Jira's changes are in, and an edit made later is still to send.
    let synced_keys: HashSet<&str> = synced.iter().map(|p| p.key.as_str()).collect();
    let pending = store.with(|s| -> Result<Vec<Pending>> {
        for id in &gone {
            if let Some(link) = links.iter().find(|l| &l.issue_id == id)
                && query::task(s.conn(), &link.task_id).is_ok_and(|t| is_followed(&t, link))
            {
                unlink_gone(s, &link.task_id, &link.issue_key, &mut report);
            }
        }
        let steps = {
            let conn = s.conn();
            let statuses: Vec<JiraStatus> = fetched.iter().map(|i| i.status.clone()).collect();
            save_statuses(conn, &statuses)?;
            let ctx = StatusCtx::load(conn)?;
            let (tag_names, mut live_tags) = load_tags(conn)?;
            let mut tags = TagMaker {
                live: &mut live_tags,
            };
            let by_issue: HashMap<&str, &Link> =
                links.iter().map(|l| (l.issue_id.as_str(), l)).collect();
            let targets: HashMap<&str, &JiraProject> =
                synced.iter().map(|p| (p.key.as_str(), p)).collect();
            let mut steps = Vec::new();
            let mut done_tasks = HashSet::new();

            for issue in &fetched {
                // Linked: merge, unless the task was deleted or unlinked here.
                if let Some(link) = by_issue.get(issue.id.as_str()) {
                    let task = match query::task(conn, &link.task_id) {
                        Ok(t) => t,
                        Err(_) => continue,
                    };
                    if !is_followed(&task, link) {
                        continue;
                    }
                    done_tasks.insert(task.id.clone());
                    steps.push(merge_step(
                        &task,
                        &tag_names,
                        &mut tags,
                        (&issue.id, &issue.key),
                        &link.base,
                        Some(issue),
                        &ctx,
                        false,
                    ));
                    continue;
                }
                // Not linked here but carried by a task (another device, a reconnect).
                if let Some(task) = task_with_key(conn, &issue.key)? {
                    let base = Base {
                        local: LocalSide::of(&task),
                        remote: None,
                    };
                    if task.deleted_at.is_some() {
                        save_link(conn, &task.id, issue, &base)?;
                        continue;
                    }
                    done_tasks.insert(task.id.clone());
                    steps.push(merge_step(
                        &task,
                        &tag_names,
                        &mut tags,
                        (&issue.id, &issue.key),
                        &base,
                        Some(issue),
                        &ctx,
                        true,
                    ));
                    continue;
                }
                // New: imported into the project's chosen place, unless finished or an epic.
                let Some(target) = targets.get(issue.project_key.as_str()) else {
                    continue;
                };
                if !synced_keys.contains(issue.project_key.as_str())
                    || issue.hierarchy_level >= 1
                    || issue.status.category == JiraCategory::Done
                {
                    continue;
                }
                steps.push(import_step(conn, issue, target, &ctx, &mut tags, &links)?);
            }

            // Changed here only.
            for link in &links {
                let Ok(task) = query::task(conn, &link.task_id) else {
                    continue;
                };
                if done_tasks.contains(&task.id) || !is_followed(&task, link) {
                    continue;
                }
                if LocalSide::of(&task) != link.base.local {
                    steps.push(merge_step(
                        &task,
                        &tag_names,
                        &mut tags,
                        (&link.issue_id, &link.issue_key),
                        &link.base,
                        None,
                        &ctx,
                        false,
                    ));
                }
            }
            steps
        };

        // 4. Apply the local changes: one undoable batch, else step by step.
        let applied = apply_steps(s, &steps);
        let mut pending = Vec::new();
        for (step, ok) in steps.into_iter().zip(applied) {
            if !ok {
                report.warn(match &step.kind {
                    StepKind::Import { issue, .. } => {
                        format!("{}: could not be imported", issue.key)
                    }
                    StepKind::Merge(p) => format!("{}: could not take Jira's changes", p.issue_key),
                });
                continue;
            }
            match step.kind {
                StepKind::Import { task_id, issue } => {
                    let task = query::task(s.conn(), &task_id)?;
                    let base = Base {
                        local: LocalSide::of(&task),
                        remote: Some(RemoteSide::of(&issue)),
                    };
                    save_link(s.conn(), &task_id, &issue, &base)?;
                    report.imported += 1;
                }
                StepKind::Merge(mut p) => {
                    if step.commands.iter().any(|c| {
                        matches!(
                            c,
                            Command::UpdateTask { .. }
                                | Command::TagTask { .. }
                                | Command::UntagTask { .. }
                        )
                    }) {
                        report.pulled += 1;
                    }
                    if p.relinked {
                        report.relinked += 1;
                    }
                    p.after = LocalSide::of(&query::task(s.conn(), &p.task_id)?);
                    pending.push(*p);
                }
            }
        }
        Ok(pending)
    })?;

    // 5. Send what changed here, then save each link's new base.
    for p in pending {
        push_one(store, provider, p, &mut report)?;
    }

    store.with(|s| -> Result<()> {
        let conn = s.conn();
        conn.execute(
            "INSERT INTO jira_state (id, pulled_at) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET pulled_at = ?1",
            [now],
        )?;
        for id in &imported_projects {
            conn.execute(
                "UPDATE jira_projects SET pulled_at = ?2 WHERE id = ?1",
                params![id, now],
            )?;
        }
        Ok(())
    })?;
    Ok(report)
}

#[allow(clippy::too_many_arguments)]
fn merge_step(
    task: &Task,
    tag_names: &HashMap<Id, String>,
    tags: &mut TagMaker<'_>,
    (issue_id, issue_key): (&str, &str),
    base: &Base,
    issue: Option<&RemoteIssue>,
    ctx: &StatusCtx,
    relinked: bool,
) -> Step {
    let m = merge(task, tag_names, base, issue, ctx);
    let mut commands = Vec::new();
    let mut changes = m.changes;
    if let Some(issue) = issue
        && task.jira_key.as_deref() != Some(issue.key.as_str())
    {
        // Moved to another Jira project: a new key.
        changes.push(TaskChange::JiraKey(Some(issue.key.clone())));
    }
    if !changes.is_empty() {
        commands.push(Command::UpdateTask {
            id: task.id.clone(),
            changes,
        });
    }
    for tag_id in tags.ids(&m.add_tags, &mut commands) {
        if !task.tag_ids.contains(&tag_id) {
            commands.push(Command::TagTask {
                task_id: task.id.clone(),
                tag_id,
            });
        }
    }
    for tag_id in m.remove_tags {
        commands.push(Command::UntagTask {
            task_id: task.id.clone(),
            tag_id,
        });
    }
    Step {
        commands,
        kind: StepKind::Merge(Box::new(Pending {
            task_id: task.id.clone(),
            issue_id: issue_id.to_owned(),
            issue_key: issue.map_or(issue_key, |i| i.key.as_str()).to_owned(),
            issue: issue.cloned(),
            base: base.clone(),
            after: LocalSide::of(task),
            push: m.push,
            push_status: m.push_status,
            kept_description: m.kept_description,
            relinked,
        })),
    }
}

fn import_step(
    conn: &Connection,
    issue: &RemoteIssue,
    target: &JiraProject,
    ctx: &StatusCtx,
    tags: &mut TagMaker<'_>,
    links: &[Link],
) -> Result<Step> {
    let live = |table: &str, id: &Option<Id>| -> Result<Option<Id>> {
        let Some(id) = id else { return Ok(None) };
        let alive: bool = conn
            .query_row(
                &format!("SELECT deleted_at IS NULL FROM {table} WHERE id = ?1"),
                [id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(false);
        Ok(alive.then(|| id.clone()))
    };
    // A subtask goes under its parent's task when that one is here, and takes its place.
    let parent = issue
        .parent_id
        .as_ref()
        .and_then(|pid| links.iter().find(|l| &l.issue_id == pid))
        .and_then(|l| query::task(conn, &l.task_id).ok())
        .filter(|t| t.deleted_at.is_none() && issue.hierarchy_level < 0)
        .map(|t| t.id);
    let (project_id, epic_id) = if parent.is_some() {
        (None, None)
    } else {
        (
            live("projects", &target.target_project_id)?,
            live("epics", &target.target_epic_id)?,
        )
    };
    let mut commands = Vec::new();
    let tag_ids = tags.ids(&issue.labels, &mut commands);
    let task_id = new_id();
    commands.push(Command::CreateTask {
        task: NewTask {
            id: Some(task_id.clone()),
            title: if issue.summary.trim().is_empty() {
                issue.key.clone()
            } else {
                issue.summary.clone()
            },
            description: issue.description.clone(),
            project_id,
            epic_id,
            parent_id: parent,
            status_id: ctx.local_for(&issue.status),
            priority: priority_from_jira(issue.priority.as_deref()),
            due_date: issue.due_date.clone(),
            tag_ids,
            jira_key: Some(issue.key.clone()),
            ..NewTask::default()
        },
    });
    Ok(Step {
        commands,
        kind: StepKind::Import {
            task_id,
            issue: Box::new(issue.clone()),
        },
    })
}

/// Which steps applied. All in one batch when possible; otherwise each step on its own,
/// so one bad edit does not hold back the rest.
fn apply_steps(store: &mut Store, steps: &[Step]) -> Vec<bool> {
    let all: Vec<Command> = steps.iter().flat_map(|s| s.commands.clone()).collect();
    if all.is_empty() || store.execute_all(all).is_ok() {
        return vec![true; steps.len()];
    }
    steps
        .iter()
        .map(|s| s.commands.is_empty() || store.execute_all(s.commands.clone()).is_ok())
        .collect()
}

/// An issue gone from Jira (deleted, or hidden from this user): its task is unlinked, an
/// undoable change. The link stays, so the issue is not imported again should it return.
fn unlink_gone(store: &mut Store, task_id: &str, key: &str, report: &mut JiraSyncReport) {
    let unlinked = store
        .execute(Command::UpdateTask {
            id: task_id.to_owned(),
            changes: vec![TaskChange::JiraKey(None)],
        })
        .is_ok();
    report.warn(if unlinked {
        format!("{key}: gone from Jira or hidden from you; its task is unlinked")
    } else {
        format!("{key}: gone from Jira or hidden from you")
    });
}

/// The single fields set in `fields`, each on its own with its Jira field id.
fn each_field(fields: &IssueFields) -> Vec<(&'static str, IssueFields)> {
    let mut out = Vec::new();
    if fields.summary.is_some() {
        out.push((
            "summary",
            IssueFields {
                summary: fields.summary.clone(),
                ..IssueFields::default()
            },
        ));
    }
    if fields.description.is_some() {
        out.push((
            "description",
            IssueFields {
                description: fields.description.clone(),
                ..IssueFields::default()
            },
        ));
    }
    if fields.priority.is_some() {
        out.push((
            "priority",
            IssueFields {
                priority: fields.priority.clone(),
                ..IssueFields::default()
            },
        ));
    }
    if fields.due_date.is_some() {
        out.push((
            "duedate",
            IssueFields {
                due_date: fields.due_date.clone(),
                ..IssueFields::default()
            },
        ));
    }
    out
}

/// Whether Jira's refusal names the field itself (`field: reason`, as the client writes
/// Jira's `errors`): the field cannot be set on this issue. A refusal that names no field
/// (no permission to edit, a closed issue) is about the issue, and may pass later.
fn refuses_field(message: &str, field: &str) -> bool {
    message.split("; ").any(|part| {
        part.strip_prefix(field)
            .is_some_and(|r| r.starts_with(": "))
    })
}

/// What became of the fields sent.
#[derive(Default)]
struct FieldsSent {
    any: bool,
    /// Fields Jira will not take on this issue, with its reason: taken as sent.
    refused: Vec<String>,
    /// Fields to send again next time, with the reason.
    retry: IssueFields,
    retry_reasons: Vec<String>,
}

impl FieldsSent {
    fn retry(&mut self, single: &IssueFields, reason: String) {
        let r = &mut self.retry;
        r.summary = r.summary.take().or_else(|| single.summary.clone());
        r.description = r.description.take().or_else(|| single.description.clone());
        r.priority = r.priority.take().or_else(|| single.priority.clone());
        r.due_date = r.due_date.take().or_else(|| single.due_date.clone());
        if !self.retry_reasons.contains(&reason) {
            self.retry_reasons.push(reason);
        }
    }
}

/// Sends the fields; when Jira refuses them together, each on its own, so one field it
/// will not take (not on the issue's screen) does not hold back the others.
fn send_fields<P: JiraProvider>(
    provider: &mut P,
    issue_id: &str,
    fields: &IssueFields,
) -> JiraResult<FieldsSent> {
    let mut out = FieldsSent::default();
    match provider.update(issue_id, fields) {
        Ok(()) => out.any = true,
        Err(JiraError::Refused(m)) => {
            for (field, single) in each_field(fields) {
                let result = if each_field(fields).len() == 1 {
                    Err(JiraError::Refused(m.clone()))
                } else {
                    provider.update(issue_id, &single)
                };
                match result {
                    Ok(()) => out.any = true,
                    Err(JiraError::Refused(m)) if refuses_field(&m, field) => out.refused.push(m),
                    Err(JiraError::Refused(m) | JiraError::Other(m)) => out.retry(&single, m),
                    Err(e) => return Err(e),
                }
            }
        }
        Err(e) => return Err(e),
    }
    Ok(out)
}

/// Sends one task's own changes, then saves the link's new base: the task as it stood once
/// Jira's changes were in. A field Jira refuses by name (it cannot be set on this issue) is
/// taken as sent, reported once rather than at every sync; any other refusal (no permission,
/// a closed issue), a status it cannot reach, or a failed call is tried again next time.
/// Only a refused token stops the sync.
fn push_one<S: StoreAccess, P: JiraProvider>(
    store: &S,
    provider: &mut P,
    p: Pending,
    report: &mut JiraSyncReport,
) -> Result<()> {
    let issue_id = p.issue_id.clone();
    let key = p.issue_key.clone();
    let ctx = store.with(|s| StatusCtx::load(s.conn()))?;
    // Fields to send again next time.
    let mut retry = IssueFields::default();
    let mut status_ok = true;
    let mut sent = false;
    if p.kept_description {
        report.warn(format!(
            "{key}: description not sent: Jira's holds what task-master cannot write back \
             (images, mentions, tables…); edit it in Jira"
        ));
    }
    if !p.push.is_empty() {
        match send_fields(provider, &issue_id, &p.push) {
            Ok(out) => {
                sent |= out.any;
                for m in out.refused {
                    report.warn(format!("{key}: Jira will not take this field: {m}"));
                }
                for m in out.retry_reasons {
                    report.warn(format!("{key}: not sent, tried again next time: {m}"));
                }
                retry = out.retry;
            }
            Err(JiraError::NotFound) => {
                store.with(|s| unlink_gone(s, &p.task_id, &key, report));
                return Ok(());
            }
            Err(JiraError::Auth(m)) => return Err(JiraError::Auth(m).into()),
            Err(e) => {
                retry = p.push.clone();
                report.warn(format!("{key}: not sent, tried again next time: {e}"));
            }
        }
    }
    if let Some(local) = &p.push_status {
        status_ok = false;
        match provider.transitions(&issue_id) {
            Ok(transitions) => match ctx.pick(local, &transitions) {
                Some(t) => match provider.transition(&issue_id, &t.id) {
                    Ok(()) => {
                        sent = true;
                        status_ok = true;
                    }
                    Err(JiraError::Auth(m)) => return Err(JiraError::Auth(m).into()),
                    Err(e) => report.warn(format!("{key}: cannot move to {}: {e}", t.to.name)),
                },
                None => {
                    let name = ctx.local(local).map_or("that status", |s| s.name.as_str());
                    report.warn(format!("{key}: no transition in Jira leads to {name}"));
                }
            },
            Err(JiraError::Auth(m)) => return Err(JiraError::Auth(m).into()),
            Err(e) => report.warn(format!("{key}: cannot read its transitions: {e}")),
        }
    }
    let remote = if sent {
        report.pushed += 1;
        match provider.issue(&issue_id) {
            Ok(issue) => Some(issue),
            Err(JiraError::Auth(m)) => return Err(JiraError::Auth(m).into()),
            // Read again next time: what was sent then comes back as Jira's change, equal
            // to the task's.
            Err(_) => p.issue.clone(),
        }
    } else {
        p.issue.clone()
    };
    store.with(|s| -> Result<()> {
        let conn = s.conn();
        let mut local = p.after.clone();
        // What a failed call did not send is tried again next time.
        if retry.summary.is_some() {
            local.title = p.base.local.title.clone();
        }
        if retry.description.is_some() {
            local.description = p.base.local.description.clone();
        }
        if retry.priority.is_some() {
            local.priority = p.base.local.priority;
        }
        if retry.due_date.is_some() {
            local.due_date = p.base.local.due_date.clone();
        }
        if !status_ok {
            local.status_id = p.base.local.status_id.clone();
        }
        let base = Base {
            local,
            remote: remote
                .as_ref()
                .map(RemoteSide::of)
                .or(p.base.remote.clone()),
        };
        match &remote {
            Some(issue) => save_link(conn, &p.task_id, issue, &base)?,
            None => {
                conn.execute(
                    "UPDATE jira_links SET base = ?2 WHERE task_id = ?1",
                    params![p.task_id, serde_json::to_string(&base)?],
                )?;
            }
        }
        Ok(())
    })
}

// ---------------------------------------------------------------------------------------
// Send to Jira

/// Creates an issue from a task in `project_key` with the given issue type, links the
/// task to it and returns its key. The issue then follows the task like an imported one.
///
/// The task is linked as soon as the issue exists, so nothing after that can leave an
/// issue the task does not know (and a second send make another). Moving the issue to the
/// task's status is best-effort: when it does not happen here, the next sync sends it.
pub fn send_task<S: StoreAccess, P: JiraProvider>(
    store: &S,
    provider: &mut P,
    task_id: &str,
    project_key: &str,
    issue_type_id: &str,
) -> Result<String> {
    let task = store.with(|s| query::task(s.conn(), task_id))?;
    if task.deleted_at.is_some() {
        return Err(Error::not_found("task", task_id));
    }
    if let Some(key) = &task.jira_key {
        return Err(Error::invalid(format!(
            "this task is already linked to {key}"
        )));
    }
    let issue = provider.create(&NewIssue {
        project_key: project_key.to_owned(),
        issue_type_id: issue_type_id.to_owned(),
        summary: task.title.clone(),
        description: task.description.clone(),
        priority: Some(priority_to_jira(task.priority).to_owned()),
        due_date: task.due_date.clone(),
    })?;
    // An empty status: created but not read back.
    let known = !issue.status.id.is_empty();
    let (ctx, mut local) = store.with(|s| -> Result<(StatusCtx, LocalSide)> {
        s.execute(Command::UpdateTask {
            id: task.id.clone(),
            changes: vec![TaskChange::JiraKey(Some(issue.key.clone()))],
        })?;
        let conn = s.conn();
        if known {
            save_statuses(conn, std::slice::from_ref(&issue.status))?;
        }
        let ctx = StatusCtx::load(conn)?;
        let mut local = LocalSide::of(&query::task(conn, &task.id)?);
        let in_place =
            known && ctx.local_for(&issue.status).as_deref() == Some(task.status_id.as_str());
        if !in_place {
            // Unknown in the base: the next sync sends the task's status.
            local.status_id = String::new();
        }
        let base = Base {
            local: local.clone(),
            remote: Some(RemoteSide::of(&issue)),
        };
        save_link(conn, &task.id, &issue, &base)?;
        Ok((ctx, local))
    })?;
    // A new issue starts in its workflow's first status: move it to the task's.
    if known
        && local.status_id.is_empty()
        && let Ok(transitions) = provider.transitions(&issue.id)
        && let Some(t) = ctx.pick(&task.status_id, &transitions)
        && provider.transition(&issue.id, &t.id).is_ok()
    {
        let mut moved = issue.clone();
        moved.status = t.to.clone();
        local.status_id = task.status_id.clone();
        store.with(|s| {
            let base = Base {
                local,
                remote: Some(RemoteSide::of(&moved)),
            };
            save_link(s.conn(), &task.id, &moved, &base)
        })?;
    }
    Ok(issue.key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn priorities_map_both_ways() {
        for p in [
            Priority::Urgent,
            Priority::High,
            Priority::Normal,
            Priority::Low,
        ] {
            assert_eq!(priority_from_jira(Some(priority_to_jira(p))), p);
        }
        assert_eq!(priority_from_jira(Some("Blocker")), Priority::Urgent);
        assert_eq!(priority_from_jira(None), Priority::Normal);
    }

    #[test]
    fn project_queries() {
        let mut p = JiraProject {
            id: "1".into(),
            key: "DATA".into(),
            name: "Data".into(),
            synced: true,
            scope: JiraScope::Mine,
            target_project_id: None,
            target_epic_id: None,
            pulled_at: None,
        };
        assert_eq!(
            project_jql(&p, 0),
            "project = \"DATA\" AND assignee = currentUser() AND statusCategory != Done \
             ORDER BY updated ASC"
        );
        p.scope = JiraScope::All;
        p.pulled_at = Some(0);
        assert_eq!(
            project_jql(&p, 10 * 60_000),
            "project = \"DATA\" AND updated >= -12m ORDER BY updated ASC"
        );
    }
}
