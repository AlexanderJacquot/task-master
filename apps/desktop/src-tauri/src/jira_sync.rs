//! Jira Cloud sync in the desktop shell (ADR 049): the site and email in settings, the API
//! token in the OS keychain, a background thread running `taskmaster_core::jira::sync` on
//! the personal space, and the commands and event the UI uses.
//!
//! A sync runs at the chosen interval, 30 s after tasks change (several edits make one
//! sync; not when syncing only on demand), on "Sync now" and after a settings change.

use std::sync::Mutex;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use taskmaster_client::jira::{JiraCloud, normalize_site};
use taskmaster_core::jira::{
    self, JiraError, JiraIssueType, JiraProject, JiraProjectChoice, JiraProvider,
    JiraStatusMapping, JiraSyncReport,
};
use taskmaster_core::{EntityKind, now_ms};
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;

use crate::config::{JiraConfig, default_jira_minutes};
use crate::{AppState, CommandResult, internal, invalid, keychain, with_store_ref};

/// The first sync after start, once the window is up.
const FIRST: Duration = Duration::from_secs(15);
/// Edits within this pause make one sync.
const SETTLE: Duration = Duration::from_secs(30);
/// How long the thread sleeps when syncing only on demand.
const IDLE: Duration = Duration::from_secs(3600);
/// Intervals the settings offer, in minutes (0: on demand only).
pub const INTERVALS: &[u32] = &[0, 5, 15, 30, 60, 240];

/// What settings and the task page show.
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
pub struct JiraStatus {
    pub connected: bool,
    /// e.g. `https://acme.atlassian.net`, for links to issues.
    pub site: Option<String>,
    pub email: Option<String>,
    pub display_name: Option<String>,
    pub interval_minutes: u32,
    pub syncing: bool,
    pub last_sync_at: Option<i64>,
    pub last_error: Option<String>,
    pub last_report: Option<JiraSyncReport>,
    pub projects: Vec<JiraProject>,
    pub statuses: Vec<JiraStatusMapping>,
}

/// Sent when a sync starts and ends, and after a settings change.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, Event)]
pub struct JiraSynced(pub JiraStatus);

#[derive(Default)]
struct Run {
    syncing: bool,
    last_sync_at: Option<i64>,
    last_error: Option<String>,
    last_report: Option<JiraSyncReport>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kick {
    /// Sync now ("Sync now", a settings change).
    Now,
    /// Tasks changed here: sync once the edits settle, unless syncing only on demand.
    Edit,
}

/// Sync state kept in `AppState`.
pub struct JiraRuntime {
    run: Mutex<Run>,
    /// Held by a sync, a connect and a "Send to Jira", so they never overlap.
    gate: Mutex<()>,
    kick: Sender<Kick>,
}

impl JiraRuntime {
    pub fn new() -> (Self, Receiver<Kick>) {
        let (kick, kicks) = std::sync::mpsc::channel();
        (
            Self {
                run: Mutex::new(Run::default()),
                gate: Mutex::new(()),
                kick,
            },
            kicks,
        )
    }

    pub fn kick(&self) {
        let _ = self.kick.send(Kick::Now);
    }

    /// A committed batch changed tasks.
    pub fn local_change(&self, entities: &[taskmaster_core::EntityRef]) {
        if entities.iter().any(|e| e.kind == EntityKind::Task) {
            let _ = self.kick.send(Kick::Edit);
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn config(state: &AppState) -> Option<JiraConfig> {
    lock(&state.config).jira.clone()
}

pub fn status(state: &AppState) -> CommandResult<JiraStatus> {
    let config = config(state);
    let (projects, statuses) =
        with_store_ref(state, |s| Ok((s.jira_projects()?, s.jira_statuses()?)))?;
    let run = lock(&state.jira.run);
    Ok(JiraStatus {
        connected: config.is_some(),
        site: config.as_ref().map(|c| c.site.clone()),
        email: config.as_ref().map(|c| c.email.clone()),
        display_name: config
            .as_ref()
            .map(|c| c.display_name.clone())
            .filter(|n| !n.is_empty()),
        interval_minutes: config
            .as_ref()
            .map_or_else(default_jira_minutes, |c| c.interval_minutes),
        syncing: run.syncing,
        last_sync_at: run.last_sync_at,
        last_error: run.last_error.clone(),
        last_report: run.last_report.clone(),
        projects,
        statuses,
    })
}

fn announce(app: &AppHandle) {
    if let Ok(status) = status(&app.state::<AppState>()) {
        let _ = JiraSynced(status).emit(app);
    }
}

/// A client for the configured site, its token read from the keychain.
fn provider(config: &JiraConfig) -> Result<JiraCloud, String> {
    let token =
        keychain::get(&keychain::jira_entry(&config.site, &config.email))?.ok_or_else(|| {
            "the Jira API token is missing from the keychain: connect again".to_owned()
        })?;
    Ok(JiraCloud::new(&config.site, &config.email, &token))
}

fn remote_error(e: JiraError) -> crate::CommandError {
    match e {
        JiraError::Auth(m) | JiraError::Refused(m) => invalid(m),
        JiraError::NotFound => invalid("not found in Jira"),
        JiraError::Other(m) => internal(m),
    }
}

/// The background loop: waits for the interval or a kick, then syncs if connected. The
/// clock keeps its time through kicks that end in no sync (edits to unlinked tasks), so
/// steady editing never holds back pulling Jira's changes.
pub fn run(app: AppHandle, kicks: Receiver<Kick>) {
    // When the clock next calls for a sync.
    let mut deadline = Instant::now() + FIRST;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let demanded = match kicks.recv_timeout(left) {
            Ok(Kick::Now) => {
                while kicks.recv_timeout(Duration::from_millis(500)).is_ok() {}
                true
            }
            Ok(Kick::Edit) => {
                // Let the edits settle, not past the clock; a "Sync now" meanwhile goes at
                // once.
                let mut now = false;
                loop {
                    let wait = SETTLE.min(deadline.saturating_duration_since(Instant::now()));
                    if wait.is_zero() {
                        break;
                    }
                    match kicks.recv_timeout(wait) {
                        Ok(Kick::Now) => {
                            now = true;
                            break;
                        }
                        Ok(Kick::Edit) => {}
                        Err(RecvTimeoutError::Timeout) => break,
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
                let clock = Instant::now() >= deadline;
                if !now && !clock {
                    let manual =
                        config(&app.state::<AppState>()).is_none_or(|c| c.interval_minutes == 0);
                    // Only edits a sync would send: not those to unlinked tasks, nor its own.
                    let state = app.state::<AppState>();
                    if manual || !lock(&state.store).jira_has_local_changes().unwrap_or(true) {
                        continue;
                    }
                }
                now || !clock
            }
            Err(RecvTimeoutError::Timeout) => false,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        let state = app.state::<AppState>();
        let Some(cfg) = config(&state) else {
            deadline = Instant::now() + IDLE;
            continue;
        };
        deadline = Instant::now()
            + match cfg.interval_minutes {
                0 => IDLE,
                m => Duration::from_secs(60 * u64::from(m)),
            };
        // Syncing only on demand: the clock is not a demand.
        if cfg.interval_minutes == 0 && !demanded {
            continue;
        }
        sync_once(&app, &cfg);
    }
}

fn sync_once(app: &AppHandle, cfg: &JiraConfig) {
    let state = app.state::<AppState>();
    let _gate = lock(&state.jira.gate);
    lock(&state.jira.run).syncing = true;
    announce(app);
    let result = provider(cfg).and_then(|mut jira| {
        jira::sync(&state.store, &mut jira, now_ms()).map_err(|e| e.to_string())
    });
    {
        let mut run = lock(&state.jira.run);
        run.syncing = false;
        match result {
            Ok(report) => {
                run.last_sync_at = Some(now_ms());
                run.last_error = None;
                run.last_report = Some(report);
            }
            Err(e) => {
                eprintln!("Jira sync failed: {e}");
                run.last_error = Some(e);
            }
        }
    }
    announce(app);
}

#[tauri::command(async)]
#[specta::specta]
pub fn jira_status(state: State<'_, AppState>) -> CommandResult<JiraStatus> {
    status(&state)
}

/// Connects a Jira Cloud site with an API token (made at
/// id.atlassian.com/manage-profile/security/api-tokens): checks it, keeps it in the OS
/// keychain, lists the site's projects. An empty token keeps the stored one.
#[tauri::command(async)]
#[specta::specta]
pub fn jira_connect(
    app: AppHandle,
    site: String,
    email: String,
    token: String,
) -> CommandResult<JiraStatus> {
    let state = app.state::<AppState>();
    let _gate = lock(&state.jira.gate);
    let site = normalize_site(&site).map_err(invalid)?;
    let email = email.trim().to_owned();
    if !email.contains('@') {
        return Err(invalid("enter the email of your Atlassian account"));
    }
    let entry = keychain::jira_entry(&site, &email);
    let token = match token.trim() {
        "" => keychain::get(&entry)
            .map_err(invalid)?
            .ok_or_else(|| invalid("paste an API token"))?,
        t => t.to_owned(),
    };
    let mut jira = JiraCloud::new(&site, &email, &token);
    let me = jira.myself().map_err(remote_error)?;
    keychain::set(&entry, &token).map_err(invalid)?;
    let previous = config(&state);
    {
        let mut config = lock(&state.config);
        if let Some(old) = &previous
            && keychain::jira_entry(&old.site, &old.email) != entry
        {
            let _ = keychain::delete(&keychain::jira_entry(&old.site, &old.email));
        }
        config.jira = Some(JiraConfig {
            site: site.clone(),
            email,
            display_name: me.display_name,
            interval_minutes: previous
                .as_ref()
                .map_or_else(default_jira_minutes, |c| c.interval_minutes),
        });
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    }
    // Another site: its projects and statuses replace the old ones. Tasks keep their keys.
    if previous.is_some_and(|p| p.site != site) {
        crate::with_store(&state, |s| s.clear_jira_sync())?;
    }
    jira::refresh_projects(&state.store, &mut jira).map_err(crate::CommandError::from)?;
    *lock(&state.jira.run) = Run::default();
    status(&state)
}

/// Stops syncing: removes the token from the keychain and forgets the site's projects and
/// links. Issues stay in Jira; tasks keep their keys, so connecting again links them back.
#[tauri::command(async)]
#[specta::specta]
pub fn jira_disconnect(app: AppHandle) -> CommandResult<JiraStatus> {
    let state = app.state::<AppState>();
    let _gate = lock(&state.jira.gate);
    {
        let mut config = lock(&state.config);
        if let Some(c) = config.jira.take() {
            keychain::delete(&keychain::jira_entry(&c.site, &c.email)).map_err(internal)?;
        }
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    }
    crate::with_store(&state, |s| s.clear_jira_sync())?;
    *lock(&state.jira.run) = Run::default();
    let status = status(&state)?;
    let _ = JiraSynced(status.clone()).emit(&app);
    Ok(status)
}

/// Lists the site's projects again (new ones appear unticked).
#[tauri::command(async)]
#[specta::specta]
pub fn jira_refresh_projects(state: State<'_, AppState>) -> CommandResult<JiraStatus> {
    let cfg = config(&state).ok_or_else(|| invalid("connect Jira first"))?;
    let mut jira = provider(&cfg).map_err(invalid)?;
    {
        let _gate = lock(&state.jira.gate);
        jira::refresh_projects(&state.store, &mut jira).map_err(crate::CommandError::from)?;
    }
    status(&state)
}

/// Ticks or unticks a project, and chooses which of its issues come in and where.
#[tauri::command(async)]
#[specta::specta]
pub fn jira_set_project(
    app: AppHandle,
    id: String,
    choice: JiraProjectChoice,
) -> CommandResult<JiraStatus> {
    let state = app.state::<AppState>();
    with_store_ref(&state, |s| s.set_jira_project(&id, &choice))?;
    if choice.synced {
        state.jira.kick();
    }
    status(&state)
}

/// Maps a Jira status to a status here (`None`: automatic).
#[tauri::command(async)]
#[specta::specta]
pub fn jira_set_status(
    state: State<'_, AppState>,
    jira_status_id: String,
    status_id: Option<String>,
) -> CommandResult<JiraStatus> {
    with_store_ref(&state, |s| {
        s.set_jira_status(&jira_status_id, status_id.as_deref())
    })?;
    status(&state)
}

/// Minutes between syncs, one of [`INTERVALS`] (0: on demand only).
#[tauri::command(async)]
#[specta::specta]
pub fn jira_set_interval(state: State<'_, AppState>, minutes: u32) -> CommandResult<JiraStatus> {
    if !INTERVALS.contains(&minutes) {
        return Err(invalid(format!(
            "{minutes} minutes is not an interval on offer"
        )));
    }
    {
        let mut config = lock(&state.config);
        let jira = config
            .jira
            .as_mut()
            .ok_or_else(|| invalid("connect Jira first"))?;
        jira.interval_minutes = minutes;
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    }
    // The thread picks the new interval up at once.
    state.jira.kick();
    status(&state)
}

#[tauri::command(async)]
#[specta::specta]
pub fn jira_sync_now(state: State<'_, AppState>) -> CommandResult<JiraStatus> {
    if config(&state).is_none() {
        return Err(invalid("connect Jira first"));
    }
    state.jira.kick();
    status(&state)
}

/// The issue types a project can create, for "Send to Jira" (epics and subtasks left out).
#[tauri::command(async)]
#[specta::specta]
pub fn jira_issue_types(
    state: State<'_, AppState>,
    project_key: String,
) -> CommandResult<Vec<JiraIssueType>> {
    let cfg = config(&state).ok_or_else(|| invalid("connect Jira first"))?;
    let mut jira = provider(&cfg).map_err(invalid)?;
    let types = jira.issue_types(&project_key).map_err(remote_error)?;
    Ok(types
        .into_iter()
        .filter(|t| !t.subtask && t.hierarchy_level == 0)
        .collect())
}

/// Creates a Jira issue from a personal task and links them; returns the issue's key.
#[tauri::command(async)]
#[specta::specta]
pub fn jira_send_task(
    app: AppHandle,
    task_id: String,
    project_key: String,
    issue_type_id: String,
) -> CommandResult<String> {
    let state = app.state::<AppState>();
    let cfg = config(&state).ok_or_else(|| invalid("connect Jira first"))?;
    let mut jira = provider(&cfg).map_err(invalid)?;
    let key = {
        let _gate = lock(&state.jira.gate);
        jira::send_task(
            &state.store,
            &mut jira,
            &task_id,
            &project_key,
            &issue_type_id,
        )
        .map_err(crate::CommandError::from)?
    };
    announce(&app);
    Ok(key)
}
