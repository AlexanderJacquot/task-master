//! Calendar sync in the desktop shell (M10, ADR 014): the Google account in settings,
//! classic Outlook on this PC (ADR 030), or a CalDAV account (ADR 037; its password in the
//! OS keychain), a background thread running
//! `taskmaster_core::calendar::sync`, and the commands and event the UI uses.
//!
//! A sync runs every 5 minutes, a few seconds after tasks, time blocks or meetings change
//! (several quick edits make one sync), and on "Sync now".

use std::collections::HashMap;
use std::fs;
use std::io::Write as _;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use taskmaster_client::Client;
use taskmaster_client::caldav::{self, CaldavCalendar};
use taskmaster_client::ical::feed::{self as ics_feed, FeedFetch};
use taskmaster_core::calendar::{
    CaldavAccount, CaldavCredentials, CalendarEvent, CalendarFeedLink, CalendarProvider,
    CalendarRunner, CalendarSource, EVENTS_AHEAD_MS, EVENTS_PAST_MS, EventRange, GoogleCredentials,
    IcsFeedConfig, IcsFeedInput, IcsFeedStatus, IcsFeedUpdate, IssuedCalendarFeedLink,
    NewCalendarFeedLink, ProviderError, ProviderResult, RunnerRequest, RunnerStatus, SyncReport,
};
use taskmaster_core::{EntityKind, new_id, now_ms, utc_date};
use taskmaster_outlook::OutlookCalendar;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tauri_specta::Event;

use crate::config::{AppConfig, CaldavConfig, GoogleAccount, OutlookAccount};
use crate::google::{self, GoogleCalendar};
use crate::{AppState, CommandResult, internal, invalid, keychain, with_store};

const CYCLE: Duration = Duration::from_secs(5 * 60);
/// Edits within this pause make one sync.
const SETTLE: Duration = Duration::from_secs(4);
/// The first sync after start, once the window is up.
const FIRST: Duration = Duration::from_secs(10);
/// One line per sync, in the data folder (`log_sync`).
const LOG_FILE: &str = "calendar.log";
const LOG_MAX: u64 = 512 * 1024;

/// Which calendar provider is currently connected (or `None`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum CalendarKind {
    #[default]
    None,
    Google,
    OutlookCom,
    Caldav,
}

/// Where calendar sync runs, explicitly distinguishing all 5 UI states.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum CalendarRunnerState {
    #[default]
    ThisDevice,
    Server,
    OtherDevice,
    PausedNoServer,
    LocalOnly,
}

/// What settings and the calendar page show.
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
pub struct CalendarStatus {
    /// An OAuth client or account is saved.
    pub configured: bool,
    pub provider: CalendarKind,
    /// Google primary email, Outlook mailbox, or CalDAV user name.
    pub account_label: Option<String>,
    pub runner: CalendarRunner,
    pub runner_state: CalendarRunnerState,
    /// Host of the joined personal sync server (e.g. `tasks.solarnexus.space`).
    pub server_host: Option<String>,
    /// Whether this build ships built-in Google Desktop OAuth credentials.
    pub google_builtin: bool,
    pub can_set_runner: bool,
    pub client_id: String,
    /// Signed in (a refresh token, CalDAV account, or Outlook profile is saved).
    pub connected: bool,
    pub syncing: bool,
    pub last_sync_at: Option<i64>,
    pub last_error: Option<String>,
    pub last_report: Option<SyncReport>,
    pub sources: Vec<CalendarSource>,
    /// Classic Outlook can be connected on this device (Windows).
    pub outlook_available: bool,
    /// The connected Outlook mailbox (ADR 030); Google is then not connected.
    pub outlook: Option<String>,
    /// The connected CalDAV account (ADR 037); Google and Outlook are then not connected.
    pub caldav: Option<CaldavAccount>,
    /// Additive read-only iCalendar (`.ics` / `webcal://`) feed subscriptions.
    pub ics_feeds: Vec<IcsFeedStatus>,
}

/// Sent when a sync starts and ends, so views re-read events and status.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, Event)]
pub struct CalendarSynced(pub CalendarStatus);

#[derive(Default)]
struct Run {
    syncing: bool,
    last_sync_at: Option<i64>,
    last_error: Option<String>,
    last_report: Option<SyncReport>,
}

/// Sync state kept in `AppState`.
pub struct CalendarRuntime {
    run: Mutex<Run>,
    pub(crate) gate: Mutex<()>,
    kick: Sender<()>,
    /// The next sync may start Outlook (connecting, "Sync now"); others wait for it.
    start_outlook: AtomicBool,
    /// Explicit "Sync now" or feed toggle requests an immediate `.ics` feed refresh.
    sync_ics_now: AtomicBool,
    /// Per-feed error messages for locally synced `.ics` feeds.
    ics_errors: Mutex<HashMap<String, String>>,
    /// Last known state of whether the joined personal sync server is running Calendar.
    /// Avoids polling `GET /calendar/status` on every task edit when no calendar is connected.
    server_running: AtomicBool,
    /// True while `set_calendar_runner` is moving ownership, preventing status reads from
    /// treating the in-flight local `runner: Server` pause as stale.
    handoff_in_progress: AtomicBool,
}

impl CalendarRuntime {
    pub fn new() -> (Self, Receiver<()>) {
        let (kick, kicks) = std::sync::mpsc::channel();
        (
            Self {
                run: Mutex::new(Run::default()),
                gate: Mutex::new(()),
                kick,
                start_outlook: AtomicBool::new(false),
                sync_ics_now: AtomicBool::new(false),
                ics_errors: Mutex::new(HashMap::new()),
                server_running: AtomicBool::new(false),
                handoff_in_progress: AtomicBool::new(false),
            },
            kicks,
        )
    }

    /// Asks for a sync soon.
    pub fn kick(&self) {
        let _ = self.kick.send(());
    }

    pub fn is_server_running(&self) -> bool {
        self.server_running.load(Ordering::Relaxed)
    }

    pub fn set_server_running(&self, running: bool) {
        self.server_running.store(running, Ordering::Relaxed);
    }

    fn is_handoff_in_progress(&self) -> bool {
        self.handoff_in_progress.load(Ordering::SeqCst)
    }

    fn begin_handoff(&self) -> HandoffGuard<'_> {
        self.handoff_in_progress.store(true, Ordering::SeqCst);
        HandoffGuard(self)
    }

    /// Whether a committed batch touched what is pushed (tasks, time blocks, meetings).
    pub fn wants(entities: &[taskmaster_core::EntityRef]) -> bool {
        entities.iter().any(|e| {
            matches!(
                e.kind,
                EntityKind::Task | EntityKind::TimeBlock | EntityKind::Meeting
            )
        })
    }
}

struct HandoffGuard<'a>(&'a CalendarRuntime);

impl Drop for HandoffGuard<'_> {
    fn drop(&mut self) {
        self.0.handoff_in_progress.store(false, Ordering::SeqCst);
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn builtin_google_client() -> Option<(&'static str, &'static str)> {
    resolve_builtin_client(
        option_env!("TM_GOOGLE_CLIENT_ID"),
        option_env!("TM_GOOGLE_CLIENT_SECRET"),
    )
}

fn resolve_builtin_client<'a>(
    id: Option<&'a str>,
    secret: Option<&'a str>,
) -> Option<(&'a str, &'a str)> {
    let id = id?.trim();
    let secret = secret?.trim();
    (!id.is_empty() && !secret.is_empty()).then_some((id, secret))
}

fn effective_google_credentials(account: &GoogleAccount) -> Option<GoogleCredentials> {
    effective_google_credentials_with(account, builtin_google_client())
}

fn effective_google_credentials_with(
    account: &GoogleAccount,
    builtin: Option<(&str, &str)>,
) -> Option<GoogleCredentials> {
    let refresh_token = account.refresh_token.as_ref()?.trim();
    if refresh_token.is_empty() {
        return None;
    }
    let id = account.client_id.trim();
    let secret = account.client_secret.trim();
    if !id.is_empty() {
        if !secret.is_empty() {
            return Some(GoogleCredentials {
                client_id: id.to_owned(),
                client_secret: secret.to_owned(),
                refresh_token: refresh_token.to_owned(),
            });
        }
        if let Some((bid, bsecret)) = builtin
            && bid == id
        {
            return Some(GoogleCredentials {
                client_id: bid.to_owned(),
                client_secret: bsecret.to_owned(),
                refresh_token: refresh_token.to_owned(),
            });
        }
        return None;
    }
    let (bid, bsecret) = builtin?;
    Some(GoogleCredentials {
        client_id: bid.to_owned(),
        client_secret: bsecret.to_owned(),
        refresh_token: refresh_token.to_owned(),
    })
}

fn primary_google_email(sources: &[CalendarSource]) -> Option<String> {
    sources
        .iter()
        .find(|s| s.primary)
        .map(|s| s.id.trim().to_owned())
        .filter(|id| !id.is_empty())
}

fn extract_host(url: &str) -> Option<String> {
    if let Ok(parsed) = url::Url::parse(url.trim())
        && let Some(host) = parsed.host_str()
        && !host.is_empty()
    {
        return Some(host.to_owned());
    }
    let stripped = url
        .trim()
        .split_once("://")
        .map_or(url.trim(), |(_, rest)| rest)
        .split('/')
        .next()
        .unwrap_or("")
        .trim();
    (!stripped.is_empty()).then(|| stripped.to_owned())
}

fn server_host(state: &AppState) -> Option<String> {
    lock(&state.config)
        .sync
        .as_ref()
        .filter(|a| a.joined)
        .and_then(|a| extract_host(&a.url))
}

/// Pauses any connected local Google or CalDAV calendar when disconnecting the personal
/// sync server so the detached desktop cannot keep syncing without a server lease.
pub fn pause_on_sync_disconnect(config: &mut AppConfig) -> bool {
    let mut changed = false;
    if let Some(google) = &mut config.google
        && google.refresh_token.is_some()
        && google.runner != CalendarRunner::Server
    {
        google.runner = CalendarRunner::Server;
        changed = true;
    }
    if let Some(caldav) = &mut config.caldav
        && caldav.runner != CalendarRunner::Server
    {
        caldav.runner = CalendarRunner::Server;
        changed = true;
    }
    changed
}

fn demote_stale_server_runner(
    config: &mut AppConfig,
    removed_caldav: &mut Option<(String, String)>,
) -> bool {
    let mut changed = false;
    if config
        .caldav
        .as_ref()
        .is_some_and(|c| c.runner == CalendarRunner::Server)
        && let Some(old) = config.caldav.take()
    {
        *removed_caldav = Some((old.server_url, old.username));
        changed = true;
    }
    if let Some(google) = &mut config.google
        && google.runner == CalendarRunner::Server
    {
        google.refresh_token = None;
        google.runner = CalendarRunner::ThisDevice;
        if google.client_id.trim().is_empty() {
            config.google = None;
        }
        changed = true;
    }
    changed
}

fn clear_stale_server_runner(state: &AppState) -> CommandResult<()> {
    let mut removed_caldav = None;
    let changed = {
        let mut config = lock(&state.config);
        let changed = demote_stale_server_runner(&mut config, &mut removed_caldav);
        if changed {
            config
                .save(&state.config_path)
                .map_err(|e| internal(format!("cannot save settings: {e}")))?;
        }
        changed
    };
    if let Some((server_url, username)) = removed_caldav {
        let _ = keychain::delete(&keychain::caldav_entry(&server_url, &username));
    }
    if changed {
        with_store(state, |s| s.clear_calendar_sync())?;
        *lock(&state.calendar.run) = Run::default();
    }
    Ok(())
}

fn apply_caldav_handoff(config: &mut AppConfig, c: CaldavCredentials, runner: CalendarRunner) {
    config.caldav = Some(CaldavConfig {
        server_url: c.server_url,
        username: c.username,
        home_url: c.home_url,
        runner,
    });
    // Clear any leftover Google connection so one account stays active at a time.
    if let Some(google) = &mut config.google {
        google.refresh_token = None;
        google.runner = CalendarRunner::ThisDevice;
        if google.client_id.trim().is_empty() {
            config.google = None;
        }
    }
}

fn apply_google_handoff(
    config: &mut AppConfig,
    c: GoogleCredentials,
    runner: CalendarRunner,
    builtin: Option<(&str, &str)>,
) -> Option<(String, String)> {
    let uses_builtin = builtin.is_some_and(|(bid, _)| bid == c.client_id.trim());
    let (client_id, client_secret) = if uses_builtin {
        (String::new(), String::new())
    } else {
        (c.client_id, c.client_secret)
    };
    config.google = Some(GoogleAccount {
        client_id,
        client_secret,
        refresh_token: Some(c.refresh_token),
        runner,
    });
    // Clear any leftover CalDAV connection (which takes priority in `run` if kept).
    config
        .caldav
        .take()
        .map(|old| (old.server_url, old.username))
}

fn should_poll_server_when_disconnected(kicked: bool, server_running: bool) -> bool {
    !kicked || server_running
}

#[allow(clippy::too_many_arguments)]
fn build_local_status(
    account: Option<GoogleAccount>,
    outlook: Option<OutlookAccount>,
    caldav: Option<CaldavConfig>,
    sources: Vec<CalendarSource>,
    ics_feeds: Vec<IcsFeedStatus>,
    run: &Run,
    has_server: bool,
    server_host: Option<String>,
    other_device_active: bool,
    google_builtin: bool,
    outlook_available: bool,
) -> CalendarStatus {
    let client_id = account
        .as_ref()
        .map(|a| a.client_id.clone())
        .unwrap_or_default();
    if let Some(outlook) = outlook {
        return CalendarStatus {
            configured: true,
            provider: CalendarKind::OutlookCom,
            account_label: Some(outlook.mailbox.clone()),
            runner: CalendarRunner::ThisDevice,
            runner_state: CalendarRunnerState::LocalOnly,
            server_host,
            google_builtin,
            can_set_runner: false,
            client_id,
            connected: true,
            syncing: run.syncing,
            last_sync_at: run.last_sync_at,
            last_error: run.last_error.clone(),
            last_report: run.last_report.clone(),
            sources,
            outlook_available,
            outlook: Some(outlook.mailbox),
            caldav: None,
            ics_feeds,
        };
    }
    if let Some(caldav) = caldav {
        let runner_state = if caldav.runner == CalendarRunner::Server {
            if has_server {
                CalendarRunnerState::Server
            } else {
                CalendarRunnerState::PausedNoServer
            }
        } else if has_server {
            CalendarRunnerState::ThisDevice
        } else {
            CalendarRunnerState::LocalOnly
        };
        return CalendarStatus {
            configured: true,
            provider: CalendarKind::Caldav,
            account_label: Some(caldav.username.clone()),
            runner: caldav.runner,
            runner_state,
            server_host,
            google_builtin,
            can_set_runner: has_server,
            client_id,
            connected: true,
            syncing: run.syncing,
            last_sync_at: run.last_sync_at,
            last_error: run.last_error.clone(),
            last_report: run.last_report.clone(),
            sources,
            outlook_available,
            outlook: None,
            caldav: Some(CaldavAccount {
                server_url: caldav.server_url,
                username: caldav.username,
            }),
            ics_feeds,
        };
    }
    if let Some(google) = account.as_ref().filter(|a| a.refresh_token.is_some()) {
        let runner_state = if google.runner == CalendarRunner::Server {
            if has_server {
                CalendarRunnerState::Server
            } else {
                CalendarRunnerState::PausedNoServer
            }
        } else if has_server {
            CalendarRunnerState::ThisDevice
        } else {
            CalendarRunnerState::LocalOnly
        };
        return CalendarStatus {
            configured: true,
            provider: CalendarKind::Google,
            account_label: primary_google_email(&sources),
            runner: google.runner,
            runner_state,
            server_host,
            google_builtin,
            can_set_runner: has_server,
            client_id,
            connected: true,
            syncing: run.syncing,
            last_sync_at: run.last_sync_at,
            last_error: run.last_error.clone(),
            last_report: run.last_report.clone(),
            sources,
            outlook_available,
            outlook: None,
            caldav: None,
            ics_feeds,
        };
    }
    let runner_state = if other_device_active {
        CalendarRunnerState::OtherDevice
    } else if has_server {
        CalendarRunnerState::ThisDevice
    } else {
        CalendarRunnerState::LocalOnly
    };
    CalendarStatus {
        configured: account.is_some(),
        provider: CalendarKind::None,
        account_label: None,
        runner: CalendarRunner::ThisDevice,
        runner_state,
        server_host,
        google_builtin,
        can_set_runner: false,
        client_id,
        connected: false,
        syncing: run.syncing,
        last_sync_at: run.last_sync_at,
        last_error: run.last_error.clone(),
        last_report: run.last_report.clone(),
        sources,
        outlook_available,
        outlook: None,
        caldav: None,
        ics_feeds,
    }
}

pub fn status(state: &AppState) -> CommandResult<CalendarStatus> {
    status_with_lease(state, false)
}

fn status_with_lease(state: &AppState, other_device_active: bool) -> CommandResult<CalendarStatus> {
    let (account, outlook, caldav, ics_configs, has_server, host) = {
        let config = lock(&state.config);
        let synced = config.sync.as_ref().filter(|a| a.joined);
        (
            config.google.clone(),
            config.outlook.clone(),
            config.caldav.clone(),
            config.ics_feeds.clone(),
            synced.is_some(),
            synced.and_then(|a| extract_host(&a.url)),
        )
    };
    let sources = lock(&state.store)
        .calendar_sources()
        .map_err(crate::CommandError::from)?;
    let ics_errors = lock(&state.calendar.ics_errors).clone();
    let ics_feeds = ics_feed::feed_statuses(&ics_configs, &sources, &ics_errors);
    let run = lock(&state.calendar.run);
    Ok(build_local_status(
        account,
        outlook,
        caldav,
        sources,
        ics_feeds,
        &run,
        has_server,
        host,
        other_device_active,
        builtin_google_client().is_some(),
        taskmaster_outlook::available(),
    ))
}

fn sync_local_ics_feeds(state: &AppState) -> bool {
    let mut feeds = lock(&state.config).ics_feeds.clone();
    if feeds.is_empty() {
        return false;
    }
    let mut errors = lock(&state.calendar.ics_errors).clone();
    let changed = ics_feed::sync_feeds(&state.store, &mut feeds, &mut errors, now_ms());
    *lock(&state.calendar.ics_errors) = errors;
    if changed {
        let mut config = lock(&state.config);
        for updated in &feeds {
            if let Some(target) = config.ics_feeds.iter_mut().find(|f| f.id == updated.id) {
                target.name = updated.name.clone();
                target.etag = updated.etag.clone();
                target.last_modified = updated.last_modified.clone();
            }
        }
        if let Err(e) = config.save(&state.config_path) {
            eprintln!("cannot save updated .ics feed headers: {e}");
        }
    }
    true
}

pub(crate) fn announce(app: &AppHandle) {
    if let Ok(status) = remote_status(&app.state::<AppState>()) {
        let _ = CalendarSynced(status).emit(app);
    }
}

/// The background loop: waits for a kick or the cycle, then syncs if signed in.
pub fn run(app: AppHandle, kicks: Receiver<()>) {
    let mut client: Option<(GoogleCredentials, GoogleCalendar)> = None;
    // Made on this thread and kept on it: COM objects stay where they were made.
    let mut outlook: Option<OutlookCalendar> = None;
    let mut dav: Option<(CaldavConfig, CaldavCalendar)> = None;
    let mut wait = FIRST;
    loop {
        let kicked = match kicks.recv_timeout(wait) {
            Ok(()) => {
                while kicks.recv_timeout(SETTLE).is_ok() {}
                true
            }
            Err(RecvTimeoutError::Timeout) => false,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        wait = CYCLE;
        let state = app.state::<AppState>();
        let _gate = lock(&state.calendar.gate);
        let refresh_ics = !kicked || state.calendar.sync_ics_now.swap(false, Ordering::SeqCst);
        if lock(&state.config).outlook.is_some() {
            client = None;
            let provider = outlook.get_or_insert_with(OutlookCalendar::new);
            provider.set_may_start(state.calendar.start_outlook.swap(false, Ordering::SeqCst));
            sync_outlook(&app, provider, &kicks);
            if refresh_ics && sync_local_ics_feeds(&state) {
                announce(&app);
            }
            continue;
        }
        outlook = None;
        let caldav_config = lock(&state.config).caldav.clone();
        if let Some(config) = caldav_config {
            client = None;
            if config.runner == CalendarRunner::Server {
                dav = None;
                if server_client(&state).is_some() {
                    announce(&app);
                }
                continue;
            }
            sync_caldav(&app, config, &mut dav, &kicks);
            if refresh_ics && sync_local_ics_feeds(&state) {
                announce(&app);
            }
            continue;
        }
        dav = None;
        let account = lock(&state.config).google.clone();
        if account
            .as_ref()
            .is_some_and(|a| a.refresh_token.is_some() && a.runner == CalendarRunner::Server)
        {
            client = None;
            if server_client(&state).is_some() {
                announce(&app);
            }
            continue;
        }
        if account.as_ref().is_none_or(|a| a.refresh_token.is_none()) {
            client = None;
            let did_ics = refresh_ics && sync_local_ics_feeds(&state);
            if did_ics
                || (server_client(&state).is_some()
                    && should_poll_server_when_disconnected(
                        kicked,
                        state.calendar.is_server_running(),
                    ))
            {
                announce(&app);
            }
            continue;
        }
        let Some(account) =
            account.filter(|a| a.refresh_token.is_some() && a.runner == CalendarRunner::ThisDevice)
        else {
            client = None;
            continue;
        };
        let Some(creds) = effective_google_credentials(&account) else {
            client = None;
            lock(&state.calendar.run).last_error = Some(
                "this build has no built-in Google OAuth client: reconnect with your own client"
                    .into(),
            );
            announce(&app);
            continue;
        };
        // Reuse the client (and its access token) while the credentials are unchanged.
        if client.as_ref().is_none_or(|(c, _)| *c != creds) {
            let google =
                GoogleCalendar::new(&creds.client_id, &creds.client_secret, &creds.refresh_token);
            client = Some((creds, google));
        }
        let Some((_, google)) = client.as_mut() else {
            continue;
        };

        let server = server_client(&state);
        let device_id = lock(&state.store).device_id().to_owned();
        // A client reused after disconnect must not retain its old lease guard.
        google.set_guard(lease_guard(server.clone(), device_id.clone()));
        sync_once(&app, google, &kicks, "Google");
        if let Some(server) = server {
            let _ = server.calendar_lease(&device_id, true);
        }
        if refresh_ics && sync_local_ics_feeds(&state) {
            announce(&app);
        }
    }
}

/// Checks the server's Calendar lease before each request when a server is joined (one
/// runner at a time, ADR 015).
fn lease_guard(
    server: Option<Client>,
    device_id: String,
) -> impl Fn() -> ProviderResult<()> + Send + 'static {
    move || match &server {
        None => Ok(()),
        Some(server) => match server.calendar_lease(&device_id, false) {
            Ok(true) => Ok(()),
            Ok(false) => Err(ProviderError::Other(
                "Calendar runs on the server or another device".into(),
            )),
            Err(e) => Err(ProviderError::Other(format!(
                "cannot acquire Calendar lease: {e}"
            ))),
        },
    }
}

/// The provider for a CalDAV account, with its password from the keychain.
fn caldav_provider(config: &CaldavConfig) -> Result<CaldavCalendar, String> {
    let password = keychain::get(&keychain::caldav_entry(
        &config.server_url,
        &config.username,
    ))?
    .ok_or("the CalDAV password is not in the keychain any more: connect again")?;
    CaldavCalendar::new(
        caldav::Account {
            server_url: config.server_url.clone(),
            username: config.username.clone(),
            password,
        },
        config.home_url.as_deref(),
    )
    .map_err(|e| taskmaster_core::Error::from(e).to_string())
}

/// One sync with the CalDAV account. The provider (and the ETags it remembers) is kept
/// while the account is unchanged; a calendar home found again is saved.
fn sync_caldav(
    app: &AppHandle,
    config: CaldavConfig,
    dav: &mut Option<(CaldavConfig, CaldavCalendar)>,
    kicks: &Receiver<()>,
) {
    let state = app.state::<AppState>();
    let same =
        |a: &CaldavConfig| a.server_url == config.server_url && a.username == config.username;
    if dav.as_ref().is_none_or(|(a, _)| !same(a)) {
        match caldav_provider(&config) {
            Ok(provider) => *dav = Some((config.clone(), provider)),
            Err(error) => {
                *dav = None;
                lock(&state.calendar.run).last_error = Some(error);
                announce(app);
                return;
            }
        }
    }
    let Some((_, provider)) = dav.as_mut() else {
        return;
    };
    let server = server_client(&state);
    let device_id = lock(&state.store).device_id().to_owned();
    provider.set_guard(lease_guard(server.clone(), device_id.clone()));
    sync_once(app, provider, kicks, "CalDAV");
    if let Some(server) = server {
        let _ = server.calendar_lease(&device_id, true);
    }
    let home = provider.home_url().map(str::to_owned);
    if home.is_some() && home != config.home_url {
        let mut settings = lock(&state.config);
        if let Some(c) = settings.caldav.as_mut().filter(|c| same(c)) {
            c.home_url = home;
            if let Err(e) = settings.save(&state.config_path) {
                eprintln!("cannot save the calendar home: {e}");
            }
        }
    }
}

/// One sync with classic Outlook, under the server's Calendar lease when a server is
/// joined (one runner at a time, ADR 015).
fn sync_outlook(app: &AppHandle, provider: &mut OutlookCalendar, kicks: &Receiver<()>) {
    let state = app.state::<AppState>();
    let server = server_client(&state);
    let device_id = lock(&state.store).device_id().to_owned();
    if let Some(server) = &server {
        let refused = match server.calendar_lease(&device_id, false) {
            Ok(true) => None,
            Ok(false) => Some("Calendar runs on the server or another device".to_owned()),
            Err(e) => Some(format!("cannot acquire Calendar lease: {e}")),
        };
        if let Some(error) = refused {
            lock(&state.calendar.run).last_error = Some(error);
            announce(app);
            return;
        }
    }
    sync_once(app, provider, kicks, "Outlook");
    if let Some(server) = server {
        let _ = server.calendar_lease(&device_id, true);
    }
}

/// Runs the engine once and reports it to the UI and to `calendar.log`.
fn sync_once<P: CalendarProvider>(
    app: &AppHandle,
    provider: &mut P,
    kicks: &Receiver<()>,
    account: &str,
) {
    let state = app.state::<AppState>();
    lock(&state.calendar.run).syncing = true;
    announce(app);
    let now = now_ms();
    let result = taskmaster_core::calendar::sync(&state.store, provider, now, &utc_date(now));
    log_sync(&state.data_dir, now, account, &result);
    let pulled = result.as_ref().is_ok_and(|r| r.pulled > 0);
    {
        let mut run = lock(&state.calendar.run);
        run.syncing = false;
        match result {
            Ok(report) => {
                run.last_sync_at = Some(now);
                run.last_report = Some(report);
                run.last_error = None;
            }
            Err(err) => {
                eprintln!("calendar sync failed: {err}");
                run.last_error = Some(err.to_string());
            }
        }
    }
    // Edits pulled from the calendar committed a batch, which kicked us again: skip it.
    if pulled {
        while kicks.try_recv().is_ok() {}
    }
    announce(app);
}

/// One line per sync, in the data folder: counts only, no titles. Errors otherwise go to
/// stderr, which a Windows release build does not show. Kept under `LOG_MAX` bytes, with
/// the previous part in `calendar.log.1`.
fn log_sync(
    data_dir: &Path,
    now: i64,
    account: &str,
    result: &taskmaster_core::Result<SyncReport>,
) {
    let path = data_dir.join(LOG_FILE);
    if fs::metadata(&path).is_ok_and(|m| m.len() > LOG_MAX) {
        let _ = fs::rename(&path, data_dir.join(format!("{LOG_FILE}.1")));
    }
    let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(&path) else {
        return;
    };
    let _ = writeln!(file, "{}", log_line(now, account, result));
}

fn log_line(now: i64, account: &str, result: &taskmaster_core::Result<SyncReport>) -> String {
    let secs = now.rem_euclid(86_400_000) / 1000;
    let time = format!(
        "{}T{:02}:{:02}:{:02}Z",
        utc_date(now),
        secs / 3600,
        secs / 60 % 60,
        secs % 60
    );
    match result {
        Ok(r) => format!(
            "{time} {account}: {} created, {} updated, {} deleted, {} pulled, {} events kept, \
             {} pushed events hidden",
            r.created, r.updated, r.deleted, r.pulled, r.events, r.hidden
        ),
        Err(e) => format!("{time} {account}: failed: {e}"),
    }
}

/// The calendar connection and the account's calendars.
#[tauri::command(async)]
#[specta::specta]
pub fn calendar_status(app: AppHandle) -> CommandResult<CalendarStatus> {
    let state = app.state::<AppState>();
    remote_status(&state)
}

/// Signs in to Google in the browser, then syncs. Empty `client_id` uses the built-in
/// Desktop OAuth client (when compiled in); a non-empty `client_id` uses the user's own
/// OAuth client (an empty secret keeps the stored one). Waits for the sign-in (up to 5 min).
#[tauri::command(async)]
#[specta::specta]
pub fn google_connect(
    app: AppHandle,
    client_id: String,
    client_secret: String,
) -> CommandResult<CalendarStatus> {
    let state = app.state::<AppState>();
    let _gate = lock(&state.calendar.gate);
    if remote_status(&state)?.runner_state == CalendarRunnerState::Server {
        return Err(invalid(
            "disconnect or move Calendar to this device before reconnecting",
        ));
    }
    if lock(&state.config).outlook.is_some() {
        return Err(invalid(
            "disconnect Outlook first: one calendar account at a time",
        ));
    }
    if lock(&state.config).caldav.is_some() {
        return Err(invalid(
            "disconnect CalDAV first: one calendar account at a time",
        ));
    }
    let client_id = client_id.trim().to_owned();
    let (auth_id, auth_secret, stored_id, stored_secret) = if client_id.is_empty() {
        let (bid, bsecret) = builtin_google_client().ok_or_else(|| {
            invalid(
                "this build has no built-in Google OAuth client; open Advanced to enter your own \
                 client ID and secret",
            )
        })?;
        (
            bid.to_owned(),
            bsecret.to_owned(),
            String::new(),
            String::new(),
        )
    } else {
        let secret = match client_secret.trim() {
            "" => lock(&state.config)
                .google
                .as_ref()
                .filter(|a| a.client_id == client_id && !a.client_secret.is_empty())
                .map(|a| a.client_secret.clone())
                .ok_or_else(|| invalid("paste the client secret of your Google OAuth client"))?,
            secret => secret.to_owned(),
        };
        (client_id.clone(), secret.clone(), client_id, secret)
    };
    let opener = app.clone();
    let refresh = google::sign_in(&auth_id, &auth_secret, |url| {
        opener
            .opener()
            .open_url(url, None::<&str>)
            .map_err(|e| format!("cannot open the browser: {e}"))
    })
    .map_err(|e| internal(e.to_string()))?;
    {
        let mut config = lock(&state.config);
        config.google = Some(GoogleAccount {
            client_id: stored_id,
            client_secret: stored_secret,
            refresh_token: Some(refresh),
            runner: CalendarRunner::ThisDevice,
        });
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    }
    // Start fresh: events are matched to tasks again by their stored keys.
    with_store(&state, |s| s.clear_calendar_sync())?;
    *lock(&state.calendar.run) = Run::default();
    state.calendar.kick();
    let out = status(&state)?;
    let _ = CalendarSynced(out.clone()).emit(&app);
    Ok(out)
}

fn disconnect_server_if_running(state: &AppState) -> CommandResult<bool> {
    let Some(server) = server_client(state) else {
        return Ok(false);
    };
    let remote = server
        .calendar_status()
        .map_err(|e| internal(e.to_string()))?;
    if remote.runner != CalendarRunner::Server || !remote.connected {
        state.calendar.set_server_running(false);
        return Ok(false);
    }
    server.calendar_disconnect().map_err(|e| match e {
        taskmaster_client::Error::Http(404 | 405, _) => invalid(
            "update your sync server to disconnect directly from the server, or move Calendar to \
             this device first",
        ),
        other => internal(other.to_string()),
    })?;
    state.calendar.set_server_running(false);
    Ok(true)
}

/// Signs out: forgets the token and the synced calendars (the events stay in Google). A
/// custom OAuth client is kept for reconnecting; if running on the sync server, stops and
/// clears the server runner in one step.
#[tauri::command(async)]
#[specta::specta]
pub fn google_disconnect(app: AppHandle) -> CommandResult<CalendarStatus> {
    let state = app.state::<AppState>();
    let _gate = lock(&state.calendar.gate);
    let stopped_server = disconnect_server_if_running(&state)?;
    let mut removed_caldav = None;
    let token = {
        let mut config = lock(&state.config);
        let token = config.google.as_mut().and_then(|a| {
            a.runner = CalendarRunner::ThisDevice;
            a.refresh_token.take()
        });
        if config
            .google
            .as_ref()
            .is_some_and(|a| a.client_id.trim().is_empty())
        {
            config.google = None;
        }
        if stopped_server
            && config
                .caldav
                .as_ref()
                .is_some_and(|c| c.runner == CalendarRunner::Server)
            && let Some(old) = config.caldav.take()
        {
            removed_caldav = Some((old.server_url, old.username));
        }
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
        token
    };
    if let Some((server_url, username)) = removed_caldav {
        let _ = keychain::delete(&keychain::caldav_entry(&server_url, &username));
    }
    if let Some(token) = token {
        google::revoke(&token);
    }
    with_store(&state, |s| s.clear_calendar_sync())?;
    *lock(&state.calendar.run) = Run::default();
    let out = status(&state)?;
    let _ = CalendarSynced(out.clone()).emit(&app);
    Ok(out)
}

/// Connects classic Outlook on this PC (ADR 030): reaches it (starting it if needed),
/// then syncs with its main calendar. Google must be disconnected first.
#[tauri::command(async)]
#[specta::specta]
pub fn outlook_connect(app: AppHandle) -> CommandResult<CalendarStatus> {
    let state = app.state::<AppState>();
    let _gate = lock(&state.calendar.gate);
    if !taskmaster_outlook::available() {
        return Err(invalid(taskmaster_outlook::UNAVAILABLE));
    }
    if remote_status(&state)?.runner_state == CalendarRunnerState::Server {
        return Err(invalid(
            "disconnect or move Calendar to this device before connecting Outlook",
        ));
    }
    if lock(&state.config)
        .google
        .as_ref()
        .is_some_and(|a| a.refresh_token.is_some())
    {
        return Err(invalid(
            "disconnect Google first: one calendar account at a time",
        ));
    }
    if lock(&state.config).caldav.is_some() {
        return Err(invalid(
            "disconnect CalDAV first: one calendar account at a time",
        ));
    }
    let mailbox = taskmaster_outlook::check().map_err(internal)?;
    {
        let mut config = lock(&state.config);
        config.outlook = Some(OutlookAccount { mailbox });
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    }
    // Start fresh: events already pushed are matched again by their stored keys.
    with_store(&state, |s| s.clear_calendar_sync())?;
    *lock(&state.calendar.run) = Run::default();
    state.calendar.start_outlook.store(true, Ordering::SeqCst);
    state.calendar.kick();
    status(&state)
}

/// Stops syncing with Outlook and forgets the synced calendars. The events stay in
/// Outlook.
#[tauri::command(async)]
#[specta::specta]
pub fn outlook_disconnect(app: AppHandle) -> CommandResult<CalendarStatus> {
    let state = app.state::<AppState>();
    let _gate = lock(&state.calendar.gate);
    {
        let mut config = lock(&state.config);
        config.outlook = None;
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    }
    with_store(&state, |s| s.clear_calendar_sync())?;
    *lock(&state.calendar.run) = Run::default();
    status(&state)
}

/// Opens an event of the Outlook calendar in Outlook.
#[tauri::command(async)]
#[specta::specta]
pub fn outlook_open_event(event_id: String) -> CommandResult<()> {
    taskmaster_outlook::open_event(event_id).map_err(internal)
}

/// Connects a CalDAV account (ADR 037): finds its calendars with the user name and
/// password (an app-specific password for iCloud), keeps the password in the OS keychain,
/// then syncs. An empty password keeps the stored one (reconnecting).
#[tauri::command(async)]
#[specta::specta]
pub fn caldav_connect(
    app: AppHandle,
    server_url: String,
    username: String,
    password: String,
) -> CommandResult<CalendarStatus> {
    let state = app.state::<AppState>();
    let _gate = lock(&state.calendar.gate);
    if remote_status(&state)?.runner_state == CalendarRunnerState::Server {
        return Err(invalid(
            "disconnect or move Calendar to this device before reconnecting",
        ));
    }
    {
        let config = lock(&state.config);
        if config.outlook.is_some() {
            return Err(invalid(
                "disconnect Outlook first: one calendar account at a time",
            ));
        }
        if config
            .google
            .as_ref()
            .is_some_and(|a| a.refresh_token.is_some())
        {
            return Err(invalid(
                "disconnect Google first: one calendar account at a time",
            ));
        }
    }
    let server_url = caldav::normalize_url(&server_url)
        .map_err(|e| invalid(taskmaster_core::Error::from(e).to_string()))?
        .to_string();
    let username = username.trim().to_owned();
    if username.is_empty() {
        return Err(invalid(
            "enter the account's user name (for iCloud, your Apple ID)",
        ));
    }
    let entry = keychain::caldav_entry(&server_url, &username);
    let password = match password.trim() {
        "" => keychain::get(&entry)
            .map_err(invalid)?
            .ok_or_else(|| invalid("enter the password (for iCloud, an app-specific password)"))?,
        // App-specific passwords are often pasted with spaces or dashes kept: as is.
        p => p.to_owned(),
    };
    let mut provider = CaldavCalendar::new(
        caldav::Account {
            server_url: server_url.clone(),
            username: username.clone(),
            password: password.clone(),
        },
        None,
    )
    .map_err(|e| invalid(taskmaster_core::Error::from(e).to_string()))?;
    let home = provider.discover().map_err(|e| match e {
        ProviderError::Auth(m) => invalid(m),
        other => internal(taskmaster_core::Error::from(other).to_string()),
    })?;
    provider
        .calendars()
        .map_err(|e| internal(taskmaster_core::Error::from(e).to_string()))?;
    keychain::set(&entry, &password).map_err(invalid)?;
    {
        let mut config = lock(&state.config);
        config.caldav = Some(CaldavConfig {
            server_url,
            username,
            home_url: Some(home),
            runner: CalendarRunner::ThisDevice,
        });
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    }
    // Start fresh: events already pushed are matched again by their stored keys.
    with_store(&state, |s| s.clear_calendar_sync())?;
    *lock(&state.calendar.run) = Run::default();
    state.calendar.kick();
    status(&state)
}

/// Stops syncing with the CalDAV account, removes its password from the keychain and
/// forgets the synced calendars. The events stay on the server. If running on the sync
/// server, stops and clears the server runner in one step.
#[tauri::command(async)]
#[specta::specta]
pub fn caldav_disconnect(app: AppHandle) -> CommandResult<CalendarStatus> {
    let state = app.state::<AppState>();
    let _gate = lock(&state.calendar.gate);
    let stopped_server = disconnect_server_if_running(&state)?;
    {
        let mut config = lock(&state.config);
        if let Some(c) = config.caldav.take() {
            keychain::delete(&keychain::caldav_entry(&c.server_url, &c.username))
                .map_err(internal)?;
        }
        if stopped_server
            && let Some(google) = &mut config.google
            && google.runner == CalendarRunner::Server
        {
            google.refresh_token = None;
            google.runner = CalendarRunner::ThisDevice;
            if google.client_id.trim().is_empty() {
                config.google = None;
            }
        }
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    }
    with_store(&state, |s| s.clear_calendar_sync())?;
    *lock(&state.calendar.run) = Run::default();
    let out = status(&state)?;
    let _ = CalendarSynced(out.clone()).emit(&app);
    Ok(out)
}

/// Shows or hides one of the account's calendars, then syncs.
#[tauri::command(async)]
#[specta::specta]
pub fn set_calendar_shown(
    state: State<'_, AppState>,
    calendar_id: String,
    shown: bool,
) -> CommandResult<CalendarStatus> {
    if let Some(server) = server_client(&state) {
        let remote = server
            .calendar_status()
            .map_err(|e| internal(e.to_string()))?;
        let on_server = remote.runner == CalendarRunner::Server && remote.connected;
        state.calendar.set_server_running(on_server);
        if on_server {
            return Ok(from_remote(
                &state,
                server
                    .calendar_shown(&calendar_id, shown)
                    .map_err(|e| internal(e.to_string()))?,
            ));
        }
    }
    with_store(&state, |s| s.set_calendar_shown(&calendar_id, shown))?;
    if shown {
        state.calendar.kick();
    }
    status(&state)
}

#[tauri::command(async)]
#[specta::specta]
pub fn calendar_sync_now(state: State<'_, AppState>) -> CommandResult<CalendarStatus> {
    if let Some(server) = server_client(&state) {
        let remote = server
            .calendar_status()
            .map_err(|e| internal(e.to_string()))?;
        let on_server = remote.runner == CalendarRunner::Server && remote.connected;
        state.calendar.set_server_running(on_server);
        if on_server {
            return Ok(from_remote(
                &state,
                server
                    .calendar_sync()
                    .map_err(|e| internal(e.to_string()))?,
            ));
        }
    }
    state.calendar.start_outlook.store(true, Ordering::SeqCst);
    state.calendar.sync_ics_now.store(true, Ordering::SeqCst);
    state.calendar.kick();
    status(&state)
}

/// Subscribes to a read-only `.ics` / `webcal://` feed alongside any 2-way account (or
/// standalone). Validates and fetches immediately so invalid links report an error at once.
#[tauri::command(async)]
#[specta::specta]
pub fn ics_feed_add(app: AppHandle, input: IcsFeedInput) -> CommandResult<CalendarStatus> {
    let state = app.state::<AppState>();
    let _gate = lock(&state.calendar.gate);
    if let Some(server) = server_client(&state) {
        let remote = server
            .calendar_status()
            .map_err(|e| internal(e.to_string()))?;
        let on_server = remote.runner == CalendarRunner::Server && remote.connected;
        state.calendar.set_server_running(on_server);
        if on_server {
            let next = server.calendar_add_ics(&input).map_err(|e| match e {
                taskmaster_client::Error::Http(400, msg) => invalid(msg),
                taskmaster_client::Error::Http(404 | 405, _) => {
                    invalid("update your sync server to manage .ics feeds on the server")
                }
                other => internal(other.to_string()),
            })?;
            let out = from_remote(&state, next);
            let _ = CalendarSynced(out.clone()).emit(&app);
            return Ok(out);
        }
    }
    let url = ics_feed::normalize_feed_url(&input.url).map_err(invalid)?;
    let now = now_ms();
    let fetched = ics_feed::fetch_feed(
        &url,
        None,
        None,
        now - EVENTS_PAST_MS,
        now + EVENTS_AHEAD_MS,
    )
    .map_err(invalid)?;
    let (events, default_name, etag, last_modified) = match fetched {
        FeedFetch::Updated {
            events,
            default_name,
            etag,
            last_modified,
        } => (events, default_name, etag, last_modified),
        FeedFetch::NotModified {
            etag,
            last_modified,
        } => (Vec::new(), None, etag, last_modified),
    };
    let name = if !input.name.trim().is_empty() {
        input.name.trim().to_owned()
    } else {
        default_name.unwrap_or_else(|| ics_feed::display_url(&url))
    };
    let feed = IcsFeedConfig {
        id: new_id(),
        url,
        name,
        color: input.color.filter(|c| !c.trim().is_empty()),
        shown: true,
        etag,
        last_modified,
    };
    {
        let mut config = lock(&state.config);
        config.ics_feeds.push(feed.clone());
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    }
    with_store(&state, |s| {
        s.upsert_ics_source(&feed.id, &feed.name, feed.color.as_deref(), true)?;
        s.replace_ics_events(&feed.id, &events, now)
    })?;
    lock(&state.calendar.ics_errors).remove(&feed.id);
    let out = status(&state)?;
    let _ = CalendarSynced(out.clone()).emit(&app);
    Ok(out)
}

/// Updates a subscribed `.ics` feed's display name, color, or visibility.
#[tauri::command(async)]
#[specta::specta]
pub fn ics_feed_update(
    app: AppHandle,
    id: String,
    update: IcsFeedUpdate,
) -> CommandResult<CalendarStatus> {
    let state = app.state::<AppState>();
    let _gate = lock(&state.calendar.gate);
    if let Some(server) = server_client(&state) {
        let remote = server
            .calendar_status()
            .map_err(|e| internal(e.to_string()))?;
        let on_server = remote.runner == CalendarRunner::Server && remote.connected;
        state.calendar.set_server_running(on_server);
        if on_server {
            let next = server
                .calendar_update_ics(&id, &update)
                .map_err(|e| internal(e.to_string()))?;
            let out = from_remote(&state, next);
            let _ = CalendarSynced(out.clone()).emit(&app);
            return Ok(out);
        }
    }
    let (feed, turned_on) = {
        let mut config = lock(&state.config);
        let Some(feed) = config.ics_feeds.iter_mut().find(|f| f.id == id) else {
            return Err(invalid("no such .ics feed"));
        };
        if let Some(name) = update.name {
            let name = name.trim();
            if !name.is_empty() {
                feed.name = name.to_owned();
            }
        }
        if let Some(color) = update.color {
            feed.color = color.filter(|c| !c.trim().is_empty());
        }
        let mut turned_on = false;
        if let Some(shown) = update.shown {
            turned_on = shown && !feed.shown;
            feed.shown = shown;
            if turned_on {
                feed.etag = None;
                feed.last_modified = None;
            }
        }
        let updated = feed.clone();
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
        (updated, turned_on)
    };
    with_store(&state, |s| {
        s.upsert_ics_source(&feed.id, &feed.name, feed.color.as_deref(), feed.shown)
    })?;
    if turned_on {
        state.calendar.sync_ics_now.store(true, Ordering::SeqCst);
        state.calendar.kick();
    }
    let out = status(&state)?;
    let _ = CalendarSynced(out.clone()).emit(&app);
    Ok(out)
}

/// Removes a subscribed `.ics` feed and its cached events.
#[tauri::command(async)]
#[specta::specta]
pub fn ics_feed_remove(app: AppHandle, id: String) -> CommandResult<CalendarStatus> {
    let state = app.state::<AppState>();
    let _gate = lock(&state.calendar.gate);
    if let Some(server) = server_client(&state) {
        let remote = server
            .calendar_status()
            .map_err(|e| internal(e.to_string()))?;
        let on_server = remote.runner == CalendarRunner::Server && remote.connected;
        state.calendar.set_server_running(on_server);
        if on_server {
            let next = server
                .calendar_remove_ics(&id)
                .map_err(|e| internal(e.to_string()))?;
            let out = from_remote(&state, next);
            let _ = CalendarSynced(out.clone()).emit(&app);
            return Ok(out);
        }
    }
    {
        let mut config = lock(&state.config);
        config.ics_feeds.retain(|f| f.id != id);
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    }
    with_store(&state, |s| s.remove_ics_source(&id))?;
    lock(&state.calendar.ics_errors).remove(&id);
    let out = status(&state)?;
    let _ = CalendarSynced(out.clone()).emit(&app);
    Ok(out)
}

fn personal_server_account(state: &AppState) -> CommandResult<crate::config::SyncAccount> {
    lock(&state.config)
        .sync
        .clone()
        .filter(|a| a.joined)
        .ok_or_else(|| {
            invalid("outbound .ics feeds live on your sync server: connect to one first")
        })
}

fn feed_client_error(e: &taskmaster_client::Error) -> crate::CommandError {
    match e {
        taskmaster_client::Error::Http(404 | 405, msg) if !msg.contains("calendar feed") => {
            invalid("the sync server is older than this app: update it to publish .ics feeds")
        }
        taskmaster_client::Error::Unauthorized(_) | taskmaster_client::Error::Schema { .. } => {
            invalid(e.to_string())
        }
        _ => internal(e.to_string()),
    }
}

/// Active outbound private `.ics` feed links on the personal sync server.
#[tauri::command(async)]
#[specta::specta]
pub fn calendar_feeds(state: State<'_, AppState>) -> CommandResult<Vec<CalendarFeedLink>> {
    let account = personal_server_account(&state)?;
    Client::new(&account.url, account.token)
        .calendar_feeds()
        .map_err(|e| feed_client_error(&e))
}

/// Creates a revocable outbound private `.ics` feed link on the personal sync server.
#[tauri::command(async)]
#[specta::specta]
pub fn create_calendar_feed(
    state: State<'_, AppState>,
    label: String,
    private_titles: bool,
) -> CommandResult<IssuedCalendarFeedLink> {
    let account = personal_server_account(&state)?;
    let mut issued = Client::new(&account.url, account.token)
        .create_calendar_feed(&NewCalendarFeedLink {
            label,
            private_titles,
        })
        .map_err(|e| feed_client_error(&e))?;
    if issued.url.is_none() {
        let base = account.url.trim_end_matches('/');
        issued.url = Some(format!("{base}/calendar/feed/{}.ics", issued.token));
    }
    Ok(issued)
}

/// Revokes an outbound private `.ics` feed link on the personal sync server.
#[tauri::command(async)]
#[specta::specta]
pub fn revoke_calendar_feed(state: State<'_, AppState>, id: String) -> CommandResult<()> {
    let account = personal_server_account(&state)?;
    Client::new(&account.url, account.token)
        .revoke_calendar_feed(&id)
        .map_err(|e| feed_client_error(&e))
}

/// Events of the shown calendars in a range (read-only).
#[tauri::command(async)]
#[specta::specta]
pub fn calendar_events(
    state: State<'_, AppState>,
    range: EventRange,
) -> CommandResult<Vec<CalendarEvent>> {
    if let Some(server) = server_client(&state) {
        let remote = server
            .calendar_status()
            .map_err(|e| internal(e.to_string()))?;
        let on_server = remote.runner == CalendarRunner::Server && remote.connected;
        state.calendar.set_server_running(on_server);
        if on_server {
            return server
                .calendar_events(&range)
                .map_err(|e| internal(e.to_string()));
        }
    }
    with_store(&state, |s| s.calendar_events(&range))
}

fn server_client(state: &AppState) -> Option<Client> {
    lock(&state.config)
        .sync
        .as_ref()
        .filter(|a| a.joined)
        .map(|a| Client::new(&a.url, a.token.clone()))
}

fn from_remote(state: &AppState, remote: RunnerStatus) -> CalendarStatus {
    let provider = if !remote.connected {
        CalendarKind::None
    } else if remote.caldav.is_some() {
        CalendarKind::Caldav
    } else {
        CalendarKind::Google
    };
    let account_label = match &remote.caldav {
        Some(c) => Some(c.username.clone()),
        None if remote.connected => primary_google_email(&remote.sources),
        None => None,
    };
    CalendarStatus {
        configured: remote.connected,
        provider,
        account_label,
        client_id: lock(&state.config)
            .google
            .as_ref()
            .map(|a| a.client_id.clone())
            .unwrap_or_default(),
        runner: remote.runner,
        runner_state: CalendarRunnerState::Server,
        server_host: server_host(state),
        google_builtin: builtin_google_client().is_some(),
        can_set_runner: true,
        connected: remote.connected,
        syncing: remote.syncing,
        last_sync_at: remote.last_sync_at,
        last_error: remote.last_error,
        last_report: remote.last_report,
        sources: remote.sources,
        outlook_available: taskmaster_outlook::available(),
        outlook: None,
        caldav: remote.caldav,
        ics_feeds: remote.ics_feeds,
    }
}

fn remote_status(state: &AppState) -> CommandResult<CalendarStatus> {
    let mut other_device_active = false;
    if let Some(server) = server_client(state) {
        let remote = server
            .calendar_status()
            .map_err(|e| internal(e.to_string()))?;
        let on_server = remote.runner == CalendarRunner::Server && remote.connected;
        state.calendar.set_server_running(on_server);
        if on_server {
            return Ok(from_remote(state, remote));
        }
        if !state.calendar.is_handoff_in_progress() {
            clear_stale_server_runner(state)?;
        }
        let my_device_id = lock(&state.store).device_id().to_owned();
        other_device_active = remote
            .active_device_id
            .as_deref()
            .is_some_and(|id| id != my_device_id);
    } else {
        state.calendar.set_server_running(false);
    }
    status_with_lease(state, other_device_active)
}

/// Moves runner ownership while both workers are stopped. Credentials never enter ops.
/// Also resumes a paused local account on `ThisDevice` after disconnecting the sync server.
#[tauri::command(async)]
#[specta::specta]
pub fn set_calendar_runner(
    app: AppHandle,
    runner: CalendarRunner,
) -> CommandResult<CalendarStatus> {
    let state = app.state::<AppState>();
    let _gate = lock(&state.calendar.gate);
    let _handoff = state.calendar.begin_handoff();
    if lock(&state.config).outlook.is_some() {
        return Err(invalid("Outlook syncs only on the PC it runs on"));
    }
    let Some(server) = server_client(&state) else {
        if runner == CalendarRunner::ThisDevice {
            let resumed = {
                let mut config = lock(&state.config);
                let mut changed = false;
                if let Some(caldav) = &mut config.caldav
                    && caldav.runner == CalendarRunner::Server
                {
                    caldav.runner = CalendarRunner::ThisDevice;
                    changed = true;
                }
                if let Some(google) = &mut config.google
                    && google.refresh_token.is_some()
                    && google.runner == CalendarRunner::Server
                {
                    google.runner = CalendarRunner::ThisDevice;
                    changed = true;
                }
                if changed {
                    config
                        .save(&state.config_path)
                        .map_err(|e| internal(e.to_string()))?;
                }
                changed
            };
            if resumed {
                lock(&state.calendar.run).last_error = None;
                state.calendar.kick();
                let out = status(&state)?;
                let _ = CalendarSynced(out.clone()).emit(&app);
                return Ok(out);
            }
        }
        return Err(invalid("join a sync server first"));
    };
    let device_id = lock(&state.store).device_id().to_owned();
    let dav_config = lock(&state.config).caldav.clone();
    let caldav_credentials = match &dav_config {
        Some(c) if runner == CalendarRunner::Server => Some(CaldavCredentials {
            server_url: c.server_url.clone(),
            username: c.username.clone(),
            password: keychain::get(&keychain::caldav_entry(&c.server_url, &c.username))
                .map_err(internal)?
                .ok_or_else(|| {
                    invalid("the CalDAV password is not in the keychain: connect again")
                })?,
            home_url: c.home_url.clone(),
        }),
        _ => None,
    };
    let account = lock(&state.config)
        .google
        .clone()
        .filter(|_| dav_config.is_none());
    let credentials = if runner == CalendarRunner::Server {
        account.as_ref().and_then(effective_google_credentials)
    } else {
        None
    };
    if runner == CalendarRunner::Server {
        // Persist the pause before sending credentials, even if the HTTP answer is lost.
        let mut config = lock(&state.config);
        if let Some(account) = &mut config.caldav {
            account.runner = CalendarRunner::Server;
        } else if let Some(account) = &mut config.google {
            account.runner = CalendarRunner::Server;
        }
        config
            .save(&state.config_path)
            .map_err(|e| internal(e.to_string()))?;
        drop(config);
        crate::server_sync::sync_before_calendar(&state)?;
    }
    let ics_feeds = if runner == CalendarRunner::Server {
        lock(&state.config).ics_feeds.clone()
    } else {
        Vec::new()
    };
    let transfer = server
        .calendar_runner(&RunnerRequest {
            runner,
            device_id,
            credentials,
            caldav: caldav_credentials,
            ics_feeds,
        })
        .map_err(|e| internal(e.to_string()))?;
    state
        .calendar
        .set_server_running(runner == CalendarRunner::Server);
    if runner == CalendarRunner::Server {
        let mut config = lock(&state.config);
        if !config.ics_feeds.is_empty() {
            config.ics_feeds.clear();
            config
                .save(&state.config_path)
                .map_err(|e| internal(e.to_string()))?;
        }
        drop(config);
        with_store(&state, |s| s.prune_ics_sources(&[]))?;
    } else if runner == CalendarRunner::ThisDevice
        && let Some(c) = transfer.caldav
    {
        keychain::set(
            &keychain::caldav_entry(&c.server_url, &c.username),
            &c.password,
        )
        .map_err(internal)?;
        let mut config = lock(&state.config);
        apply_caldav_handoff(&mut config, c, runner);
        for feed in transfer.ics_feeds {
            if !config
                .ics_feeds
                .iter()
                .any(|existing| existing.id == feed.id)
            {
                config.ics_feeds.push(feed);
            }
        }
        config
            .save(&state.config_path)
            .map_err(|e| internal(e.to_string()))?;
        drop(config);
        with_store(&state, |s| s.clear_calendar_sync())?;
        state.calendar.sync_ics_now.store(true, Ordering::SeqCst);
        state.calendar.kick();
    } else if runner == CalendarRunner::ThisDevice {
        let c = transfer
            .credentials
            .ok_or_else(|| internal("the server returned no Calendar credentials"))?;
        let removed_caldav = {
            let mut config = lock(&state.config);
            let old = apply_google_handoff(&mut config, c, runner, builtin_google_client());
            for feed in transfer.ics_feeds {
                if !config
                    .ics_feeds
                    .iter()
                    .any(|existing| existing.id == feed.id)
                {
                    config.ics_feeds.push(feed);
                }
            }
            config
                .save(&state.config_path)
                .map_err(|e| internal(e.to_string()))?;
            old
        };
        if let Some((server_url, username)) = removed_caldav {
            let _ = keychain::delete(&keychain::caldav_entry(&server_url, &username));
        }
        with_store(&state, |s| s.clear_calendar_sync())?;
        state.calendar.sync_ics_now.store(true, Ordering::SeqCst);
        state.calendar.kick();
    }
    drop(_handoff);
    let status = remote_status(&state)?;
    let _ = CalendarSynced(status.clone()).emit(&app);
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2026-11-23 14:05:09 UTC.
    const AT: i64 = 1_795_442_709_000;

    #[test]
    fn the_log_names_counts_and_errors_but_no_titles() {
        let report = SyncReport {
            created: 1,
            events: 4,
            hidden: 2,
            ..SyncReport::default()
        };
        assert_eq!(
            log_line(AT, "Outlook", &Ok(report)),
            "2026-11-23T14:05:09Z Outlook: 1 created, 0 updated, 0 deleted, 0 pulled, \
             4 events kept, 2 pushed events hidden"
        );
        let failed = Err(taskmaster_core::Error::Remote("Outlook: busy".into()));
        assert_eq!(
            log_line(AT, "Outlook", &failed),
            "2026-11-23T14:05:09Z Outlook: failed: Outlook: busy"
        );
    }

    #[test]
    fn the_log_starts_a_new_part_when_full() {
        let dir = std::env::temp_dir().join(format!("tm-calendar-log-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(LOG_FILE);
        fs::write(&path, vec![b'x'; LOG_MAX as usize + 1]).unwrap();
        log_sync(&dir, AT, "Outlook", &Ok(SyncReport::default()));
        assert_eq!(
            fs::metadata(dir.join(format!("{LOG_FILE}.1")))
                .unwrap()
                .len(),
            LOG_MAX + 1
        );
        let fresh = fs::read_to_string(&path).unwrap();
        assert!(
            fresh.starts_with("2026-11-23T14:05:09Z Outlook: 0 created"),
            "{fresh}"
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn builtin_and_custom_google_credentials_resolve_and_normalize_on_handoff() {
        let builtin = Some(("builtin-id.apps.googleusercontent.com", "builtin-secret"));
        assert_eq!(resolve_builtin_client(Some(" "), Some("s")), None);
        assert_eq!(resolve_builtin_client(Some("id"), Some("")), None);
        assert_eq!(
            resolve_builtin_client(Some(" id "), Some(" sec ")),
            Some(("id", "sec"))
        );

        let built = GoogleAccount {
            client_id: String::new(),
            client_secret: String::new(),
            refresh_token: Some("rt-1".into()),
            runner: CalendarRunner::ThisDevice,
        };
        let resolved = effective_google_credentials_with(&built, builtin).unwrap();
        assert_eq!(resolved.client_id, "builtin-id.apps.googleusercontent.com");
        assert_eq!(resolved.client_secret, "builtin-secret");
        assert_eq!(resolved.refresh_token, "rt-1");
        assert!(effective_google_credentials_with(&built, None).is_none());

        let custom = GoogleAccount {
            client_id: "custom-id".into(),
            client_secret: "custom-secret".into(),
            refresh_token: Some("rt-2".into()),
            runner: CalendarRunner::ThisDevice,
        };
        let resolved_custom = effective_google_credentials_with(&custom, builtin).unwrap();
        assert_eq!(resolved_custom.client_id, "custom-id");
        assert_eq!(resolved_custom.client_secret, "custom-secret");

        let mut cfg = AppConfig::default();
        apply_google_handoff(&mut cfg, resolved, CalendarRunner::ThisDevice, builtin);
        let stored = cfg.google.as_ref().unwrap();
        assert_eq!(stored.client_id, "");
        assert_eq!(stored.client_secret, "");
        assert_eq!(stored.refresh_token.as_deref(), Some("rt-1"));

        apply_google_handoff(
            &mut cfg,
            resolved_custom,
            CalendarRunner::ThisDevice,
            builtin,
        );
        let stored = cfg.google.as_ref().unwrap();
        assert_eq!(stored.client_id, "custom-id");
        assert_eq!(stored.client_secret, "custom-secret");
    }

    #[test]
    fn sync_disconnect_pauses_both_google_and_caldav_and_skips_disconnected_google() {
        let mut disconnected_google = AppConfig {
            google: Some(GoogleAccount {
                client_id: "cid".into(),
                client_secret: "sec".into(),
                refresh_token: None,
                runner: CalendarRunner::ThisDevice,
            }),
            ..AppConfig::default()
        };
        assert!(!pause_on_sync_disconnect(&mut disconnected_google));
        assert_eq!(
            disconnected_google.google.unwrap().runner,
            CalendarRunner::ThisDevice
        );

        let mut google_cfg = AppConfig {
            google: Some(GoogleAccount {
                client_id: String::new(),
                client_secret: String::new(),
                refresh_token: Some("rt".into()),
                runner: CalendarRunner::ThisDevice,
            }),
            ..AppConfig::default()
        };
        assert!(pause_on_sync_disconnect(&mut google_cfg));
        assert_eq!(google_cfg.google.unwrap().runner, CalendarRunner::Server);

        let mut caldav_cfg = AppConfig {
            caldav: Some(CaldavConfig {
                server_url: "https://caldav.icloud.com".into(),
                username: "me@icloud.com".into(),
                home_url: None,
                runner: CalendarRunner::ThisDevice,
            }),
            ..AppConfig::default()
        };
        assert!(pause_on_sync_disconnect(&mut caldav_cfg));
        assert_eq!(caldav_cfg.caldav.unwrap().runner, CalendarRunner::Server);
    }

    #[test]
    fn handoff_clears_opposite_provider_and_demotes_stale_server_runner() {
        let mut cfg = AppConfig {
            google: Some(GoogleAccount {
                client_id: String::new(),
                client_secret: String::new(),
                refresh_token: Some("old-rt".into()),
                runner: CalendarRunner::Server,
            }),
            ..AppConfig::default()
        };
        apply_caldav_handoff(
            &mut cfg,
            CaldavCredentials {
                server_url: "https://caldav.icloud.com".into(),
                username: "me@icloud.com".into(),
                password: "pw".into(),
                home_url: None,
            },
            CalendarRunner::ThisDevice,
        );
        assert!(cfg.caldav.is_some());
        assert!(cfg.google.is_none());

        let removed = apply_google_handoff(
            &mut cfg,
            GoogleCredentials {
                client_id: "cid".into(),
                client_secret: "sec".into(),
                refresh_token: "rt".into(),
            },
            CalendarRunner::ThisDevice,
            None,
        );
        assert_eq!(
            removed,
            Some(("https://caldav.icloud.com".into(), "me@icloud.com".into()))
        );
        assert!(cfg.caldav.is_none());
        assert!(cfg.google.as_ref().unwrap().refresh_token.is_some());

        cfg.google.as_mut().unwrap().runner = CalendarRunner::Server;
        let mut removed_dav = None;
        assert!(demote_stale_server_runner(&mut cfg, &mut removed_dav));
        assert!(cfg.google.as_ref().unwrap().refresh_token.is_none());
        assert_eq!(
            cfg.google.as_ref().unwrap().runner,
            CalendarRunner::ThisDevice
        );
    }

    #[test]
    fn status_covers_all_five_runner_states_and_google_primary_email() {
        let run = Run::default();
        let sources = vec![
            CalendarSource {
                id: "tm".into(),
                name: "task-master".into(),
                color: None,
                primary: false,
                target: true,
                shown: false,
                synced_at: Some(1),
            },
            CalendarSource {
                id: "alex@gmail.com".into(),
                name: "Alex".into(),
                color: Some("#0b8043".into()),
                primary: true,
                target: false,
                shown: true,
                synced_at: Some(1),
            },
        ];

        let s = build_local_status(
            None,
            None,
            None,
            vec![],
            vec![],
            &run,
            false,
            None,
            false,
            true,
            false,
        );
        assert_eq!(s.provider, CalendarKind::None);
        assert_eq!(s.runner_state, CalendarRunnerState::LocalOnly);
        assert!(s.google_builtin);

        let s = build_local_status(
            None,
            None,
            None,
            vec![],
            vec![],
            &run,
            true,
            Some("tasks.solarnexus.space".into()),
            true,
            true,
            false,
        );
        assert_eq!(s.runner_state, CalendarRunnerState::OtherDevice);
        assert_eq!(s.server_host.as_deref(), Some("tasks.solarnexus.space"));

        let g = GoogleAccount {
            client_id: String::new(),
            client_secret: String::new(),
            refresh_token: Some("rt".into()),
            runner: CalendarRunner::ThisDevice,
        };
        let s = build_local_status(
            Some(g.clone()),
            None,
            None,
            sources.clone(),
            vec![],
            &run,
            true,
            Some("tasks.solarnexus.space".into()),
            false,
            true,
            false,
        );
        assert_eq!(s.provider, CalendarKind::Google);
        assert_eq!(s.account_label.as_deref(), Some("alex@gmail.com"));
        assert_eq!(s.runner_state, CalendarRunnerState::ThisDevice);
        assert!(s.can_set_runner);

        let paused_g = GoogleAccount {
            runner: CalendarRunner::Server,
            ..g
        };
        let s = build_local_status(
            Some(paused_g),
            None,
            None,
            sources,
            vec![],
            &run,
            false,
            None,
            false,
            true,
            false,
        );
        assert!(s.connected);
        assert_eq!(s.runner_state, CalendarRunnerState::PausedNoServer);
        assert!(!s.can_set_runner);

        let s = build_local_status(
            None,
            Some(OutlookAccount {
                mailbox: "work@corp.example".into(),
            }),
            None,
            vec![],
            vec![],
            &run,
            true,
            Some("tasks.solarnexus.space".into()),
            false,
            true,
            true,
        );
        assert_eq!(s.provider, CalendarKind::OutlookCom);
        assert_eq!(s.account_label.as_deref(), Some("work@corp.example"));
        assert_eq!(s.runner_state, CalendarRunnerState::LocalOnly);
        assert!(!s.can_set_runner);
    }

    #[test]
    fn disconnected_desktop_stops_polling_server_on_task_edits_unless_server_runs_calendar() {
        assert!(should_poll_server_when_disconnected(false, false));
        assert!(should_poll_server_when_disconnected(false, true));
        assert!(!should_poll_server_when_disconnected(true, false));
        assert!(should_poll_server_when_disconnected(true, true));
    }
}
