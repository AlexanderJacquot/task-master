//! Sync with a task-master server (M13, ADR 015, docs/server.md): the account in
//! settings, a background worker running `taskmaster_client::sync`, a watcher on the
//! server's event stream, and the commands the UI uses.
//!
//! A round runs about 2 seconds after local edits (several quick edits make one round),
//! when the server announces new ops, when the window gets focus, at start and every
//! N minutes (Settings; 5 by default, 0 turns the periodic round off). Edits of a team board
//! go after 300 ms and what the team's server announces is pulled at once, in a round of the
//! team space only (ADR 043). The app never waits on it: edits always land in the local
//! database first.

use std::io::{ErrorKind, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::ops::{Deref, DerefMut};
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use taskmaster_client::{Client, Replica, SyncReport};
use taskmaster_core::{AuthMode, Changed, EntityKind, Store, TeamInfo, now_ms};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tauri_specta::Event;

use crate::config::SyncAccount;
use crate::google;
use crate::{AppState, CommandError, CommandResult, StoreChanged, internal, invalid, with_store};

/// Folder of the team space's database, next to the personal one (ADR 033).
const TEAM_DIR: &str = "team";
const TEAM_DB: &str = "task-master.sqlite";
/// Who this copy of the team space writes as, so it opens offline at the next start.
const TEAM_MEMBER: &str = "member.json";

/// What errors of the team space's part of a round start with.
const TEAM_ERROR: &str = "team: ";

/// Edits within this pause make one round.
const SETTLE: Duration = Duration::from_secs(2);
/// Edits of a team board go this long after the first one, so someone who keeps drawing is
/// followed (ADR 043).
const BOARD_SETTLE: Duration = Duration::from_millis(300);
const FIRST: Duration = Duration::from_secs(5);
/// Loopback ports of the OIDC redirect, tried in order (each registered with the provider,
/// docs/server.md). Windows can reserve a whole block that holds the first one: WSL's
/// mirrored networking reserves its port range (for example 44620-48715) and Hyper-V
/// excludes ranges, so a bind fails with "in use" although nothing listens there.
pub const OIDC_PORTS: [u16; 3] = [47823, 38823, 28823];
const OIDC_PATH: &str = "/oidc/callback";
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
/// How long a new sign-in waits for an earlier one (in this or another task-master
/// instance) to let go of the callback port.
const TAKE_OVER_WAIT: Duration = Duration::from_secs(3);
/// The error of a sign-in that a newer one replaced. The UI drops results of replaced runs.
const REPLACED: &str = "replaced by a newer sign-in";
/// Settings warn when this device's clock is further off than this.
const CLOCK_WARNING_MS: i64 = 60_000;

/// What Settings → Sync shows.
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
pub struct SyncStatus {
    /// A server address is saved.
    pub configured: bool,
    pub url: String,
    pub device_name: String,
    /// What the server asked for when last contacted.
    pub auth: Option<AuthMode>,
    /// A token is saved.
    pub signed_in: bool,
    /// Whether the server held no data when this device connected (first device).
    pub server_empty: Option<bool>,
    /// This device chose how to start (merge or replace) and syncs.
    pub joined: bool,
    pub syncing: bool,
    pub last_sync_at: Option<i64>,
    pub last_error: Option<String>,
    pub last_pushed: u32,
    pub last_pulled: u32,
    pub clock_offset_ms: i64,
    /// The device clock is more than a minute off (sync corrects for it).
    pub clock_warning: bool,
    /// Local changes not on the server yet (counted up to 1000).
    pub pending: u32,
    /// The team the server runs, when this device's token belongs to one of its members
    /// (ADR 033). `None`: the app shows nothing of teams.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team: Option<TeamInfo>,
}

/// Sent when a round starts and ends, and when the account changes.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, Event)]
pub struct SyncChanged(pub SyncStatus);

/// How a device starts syncing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum JoinMode {
    /// Keep this device's data and add the server's (also: the first device uploads).
    Merge,
    /// Back up this device's data, empty it, then take the server's.
    Replace,
}

#[derive(Default)]
struct Run {
    syncing: bool,
    last_sync_at: Option<i64>,
    last_error: Option<String>,
    last_report: Option<SyncReport>,
    auth: Option<AuthMode>,
    server_empty: Option<bool>,
    team: Option<TeamInfo>,
}

/// Why a round is asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kick {
    /// Local edits, what the personal space's server announced, focus, "Sync now".
    Round,
    /// Edits of a team board.
    Board,
    /// The server announced ops of the team space.
    TeamHead,
}

impl Kick {
    /// How long a round of the team space alone may wait for it; `None`: a whole round,
    /// once things settle.
    fn team_within(self) -> Option<Duration> {
        match self {
            Self::Round => None,
            Self::Board => Some(BOARD_SETTLE),
            Self::TeamHead => Some(Duration::ZERO),
        }
    }
}

/// Collects kicks after `first` until a round is due. Returns whether it must be a whole
/// round: one of the kicks asked for it.
fn gather(first: Kick, kicks: &Receiver<Kick>) -> bool {
    let mut whole = false;
    let mut settled: Option<Instant> = None;
    let mut team: Option<Instant> = None;
    let mut kick = first;
    loop {
        let now = Instant::now();
        match kick.team_within() {
            None => {
                whole = true;
                settled = Some(now + SETTLE);
            }
            Some(wait) => team = Some(team.map_or(now + wait, |due| due.min(now + wait))),
        }
        let due = match (settled, team) {
            (Some(a), Some(b)) => a.min(b),
            (a, b) => a.or(b).unwrap_or(now),
        };
        match kicks.recv_timeout(due.saturating_duration_since(Instant::now())) {
            Ok(next) => kick = next,
            Err(_) => return whole,
        }
    }
}

/// Whether a batch holds something on a board.
fn edits_board(changed: &Changed) -> bool {
    changed
        .entities
        .iter()
        .any(|e| matches!(e.kind, EntityKind::BoardElement | EntityKind::BoardComment))
}

/// Sync state kept in `AppState`.
pub struct SyncRuntime {
    run: Mutex<Run>,
    /// Serializes account changes with network rounds and their cursor updates.
    round: Mutex<()>,
    kick: Sender<Kick>,
    /// The newest op announced by the server since the last round began, per space: a round
    /// may have pulled before it came.
    announced: AtomicI64,
    announced_team: AtomicI64,
    /// Bumped when the account changes, so the event watcher reconnects.
    generation: AtomicU64,
    /// Numbers sign-in attempts: one that ends after a newer one started was replaced.
    sign_in: AtomicU64,
}

impl SyncRuntime {
    pub fn new() -> (Self, Receiver<Kick>) {
        let (kick, kicks) = std::sync::mpsc::channel();
        (
            Self {
                run: Mutex::new(Run::default()),
                round: Mutex::new(()),
                kick,
                announced: AtomicI64::new(0),
                announced_team: AtomicI64::new(0),
                generation: AtomicU64::new(0),
                sign_in: AtomicU64::new(0),
            },
            kicks,
        )
    }

    /// Asks for a round soon.
    pub fn kick(&self) {
        let _ = self.kick.send(Kick::Round);
    }

    /// A committed batch: sync it, unless it came from a round in progress (the round
    /// pushes its own repairs, and its pulls are not new local work).
    pub fn local_change(&self) {
        if !lock(&self.run).syncing {
            self.kick();
        }
    }

    /// The same for the team space, whose boards go sooner.
    fn team_change(&self, changed: &Changed) {
        if !lock(&self.run).syncing {
            let _ = self.kick.send(if edits_board(changed) {
                Kick::Board
            } else {
                Kick::Round
            });
        }
    }

    /// The server's newest op in a space. During a round it is only noted: the round looks
    /// again when it ends. `connected`: the stream just started, after an outage perhaps, so
    /// what was edited meanwhile goes now.
    fn announce_head(&self, team: bool, head: i64, cursor: i64, connected: bool) {
        let (seen, kick) = if team {
            (&self.announced_team, Kick::TeamHead)
        } else {
            (&self.announced, Kick::Round)
        };
        seen.fetch_max(head, Ordering::SeqCst);
        if (connected || head > cursor) && !lock(&self.run).syncing {
            let _ = self.kick.send(kick);
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn account(state: &AppState) -> Option<SyncAccount> {
    lock(&state.config).sync.clone()
}

fn client_for(account: &SyncAccount) -> Client {
    Client::new(&account.url, account.token.clone())
}

/// For the live layer (ADR 043): the server of the team this device has joined, if any.
pub fn team_client(state: &AppState) -> Option<Client> {
    let account = account(state).filter(|a| a.joined)?;
    lock(&state.team).as_ref()?;
    Some(client_for(&account))
}

/// Local changes not on the server yet, counted up to 1000: the personal space's and the
/// team's.
fn pending(state: &AppState) -> (u32, u32) {
    let count = |store: &Store| {
        store
            .outbox(1000)
            .map(|p| u32::try_from(p.ops.len()).unwrap_or(u32::MAX))
            .unwrap_or(0)
    };
    let personal = count(&lock(&state.store));
    let team = lock(&state.team).as_ref().map_or(0, count);
    (personal, team)
}

/// What a round that ended left to do: local changes made during it, or announced ops it
/// pulled too early for. (The personal space's, the team's.)
fn left(state: &AppState) -> (bool, bool) {
    let behind = |seen: &AtomicI64, store: &Store| {
        seen.load(Ordering::SeqCst) > store.sync_cursor().unwrap_or(i64::MAX)
    };
    let (personal, team) = pending(state);
    (
        personal > 0 || behind(&state.sync.announced, &lock(&state.store)),
        team > 0
            || lock(&state.team)
                .as_ref()
                .is_some_and(|t| behind(&state.sync.announced_team, t)),
    )
}

/// The team space as the sync round sees it: locked for each step, and an error once it
/// was closed (the user left the team meanwhile).
struct TeamReplica<'a>(&'a Mutex<Option<Store>>);

struct TeamGuard<'a>(MutexGuard<'a, Option<Store>>);

impl Deref for TeamGuard<'_> {
    type Target = Store;
    fn deref(&self) -> &Store {
        self.0.as_ref().expect("checked when locked")
    }
}

impl DerefMut for TeamGuard<'_> {
    fn deref_mut(&mut self) -> &mut Store {
        self.0.as_mut().expect("checked when locked")
    }
}

impl Replica for TeamReplica<'_> {
    fn lock_store(&self) -> taskmaster_client::Result<Box<dyn DerefMut<Target = Store> + '_>> {
        let guard = lock(self.0);
        if guard.is_none() {
            return Err(taskmaster_client::Error::Protocol(
                "the team space was closed".into(),
            ));
        }
        Ok(Box::new(TeamGuard(guard)))
    }
}

/// Opens the team space when the server runs one this device belongs to, and closes it
/// when it does not (ADR 033). Returns whether there is a team to sync.
fn follow_team(app: &AppHandle, info: Option<&TeamInfo>) -> bool {
    let state = app.state::<AppState>();
    lock(&state.sync.run).team = info.filter(|t| t.me.is_some()).cloned();
    let Some(me) = info.and_then(|t| t.me.as_ref()) else {
        close_team(app);
        return false;
    };
    {
        let team = lock(&state.team);
        match team.as_ref() {
            Some(store) if store.author() == Some(me.id.as_str()) => return true,
            Some(_) => {
                // Another member's token now: their copy is not this one's.
                drop(team);
                close_team(app);
            }
            None => {}
        }
    }
    if let Err(e) = open_team(app, info.cloned()) {
        lock(&state.sync.run).last_error = Some(format!("cannot open the team space: {e}"));
        return false;
    }
    true
}

/// Opens this device's copy of the team space at start, before any server is reached,
/// so team work is there offline (ADR 033). Nothing happens without a saved copy.
pub fn open_saved_team(app: &AppHandle) {
    let state = app.state::<AppState>();
    let saved = std::fs::read(state.data_dir.join(TEAM_DIR).join(TEAM_MEMBER))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<TeamInfo>(&bytes).ok())
        .filter(|t| t.me.is_some());
    if let Some(team) = saved {
        lock(&state.sync.run).team = Some(team.clone());
        if let Err(e) = open_team(app, Some(team)) {
            eprintln!("cannot open the team space: {e}");
        }
    }
}

fn open_team(app: &AppHandle, info: Option<TeamInfo>) -> Result<(), String> {
    let state = app.state::<AppState>();
    let Some(info) = info else {
        return Ok(());
    };
    let Some(me) = info.me.clone() else {
        return Ok(());
    };
    let dir = state.data_dir.join(TEAM_DIR);
    let mut store = Store::open(dir.join(TEAM_DB)).map_err(|e| e.to_string())?;
    let saved = serde_json::to_vec(&info).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(TEAM_MEMBER), saved).map_err(|e| e.to_string())?;
    store.set_author(Some(me.id));
    store.set_repairs(false);
    let changes = store.subscribe();
    *lock(&state.team) = Some(store);
    let handle = app.clone();
    let spawned = std::thread::Builder::new()
        .name("team-events".into())
        .spawn(move || {
            for changed in changes {
                if let Some(state) = handle.try_state::<AppState>() {
                    state.sync.team_change(&changed);
                }
                let _ = StoreChanged(changed).emit(&handle);
            }
        });
    if let Err(e) = spawned {
        eprintln!("cannot follow team changes: {e}");
    }
    reload_ui(app);
    Ok(())
}

/// Closes the team space and deletes this device's copy: the server keeps the team's
/// data, and joining again pulls it back.
pub fn close_team(app: &AppHandle) {
    let state = app.state::<AppState>();
    let closed = {
        let mut history = lock(&state.history);
        let mut team = lock(&state.team);
        history.forget_team();
        team.take()
    };
    if closed.is_none() {
        return;
    }
    drop(closed); // closes the database before its folder goes
    let dir = state.data_dir.join(TEAM_DIR);
    if let Err(e) = std::fs::remove_dir_all(&dir)
        && e.kind() != ErrorKind::NotFound
    {
        eprintln!("cannot delete {}: {e}", dir.display());
    }
    reload_ui(app);
}

/// Asks the UI to read everything again (a space opened or closed).
fn reload_ui(app: &AppHandle) {
    let _ = StoreChanged(Changed {
        batch_id: taskmaster_core::new_id(),
        op_seq: 0,
        entities: Vec::new(),
    })
    .emit(app);
}

/// One round for the team space, after the personal one. A refused token (the member
/// was removed) closes the team space.
fn sync_team(app: &AppHandle, client: &Client) -> Result<(), String> {
    let info = client.info().map_err(|e| e.to_string())?;
    if !follow_team(app, info.team.as_ref()) {
        return Ok(());
    }
    sync_team_space(app, client)
}

/// The team space's part of a round.
fn sync_team_space(app: &AppHandle, client: &Client) -> Result<(), String> {
    let state = app.state::<AppState>();
    if lock(&state.team).is_none() {
        return Ok(());
    }
    match taskmaster_client::sync(&client.team(), &TeamReplica(&state.team)) {
        Ok(_) => Ok(()),
        Err(taskmaster_client::Error::Unauthorized(_)) => {
            close_team(app);
            Ok(())
        }
        Err(e) => Err(format!("{TEAM_ERROR}{e}")),
    }
}

pub fn status(state: &AppState) -> SyncStatus {
    let account = account(state);
    let (personal, team) = pending(state);
    let pending = personal.saturating_add(team);
    let run = lock(&state.sync.run);
    let report = run.last_report.clone().unwrap_or_default();
    SyncStatus {
        configured: account.is_some(),
        url: account.as_ref().map(|a| a.url.clone()).unwrap_or_default(),
        device_name: account
            .as_ref()
            .map(|a| a.device_name.clone())
            .unwrap_or_default(),
        auth: run.auth,
        signed_in: account.as_ref().is_some_and(|a| a.token.is_some()),
        server_empty: run.server_empty,
        joined: account.as_ref().is_some_and(|a| a.joined),
        syncing: run.syncing,
        last_sync_at: run.last_sync_at,
        last_error: run.last_error.clone(),
        last_pushed: report.pushed,
        last_pulled: report.pulled,
        clock_offset_ms: report.clock_offset_ms,
        clock_warning: report.clock_offset_ms.abs() > CLOCK_WARNING_MS,
        pending,
        team: run.team.clone(),
    }
}

fn announce(app: &AppHandle) {
    let _ = SyncChanged(status(&app.state::<AppState>())).emit(app);
}

fn save(state: &AppState, update: impl FnOnce(&mut Option<SyncAccount>)) -> CommandResult<()> {
    let mut config = lock(&state.config);
    update(&mut config.sync);
    config
        .save(&state.config_path)
        .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    drop(config);
    state.sync.generation.fetch_add(1, Ordering::SeqCst);
    Ok(())
}

fn sync_error(e: &taskmaster_client::Error) -> CommandError {
    match e {
        taskmaster_client::Error::Unauthorized(_) | taskmaster_client::Error::Schema(_) => {
            invalid(e.to_string())
        }
        _ => internal(e.to_string()),
    }
}

/// The background loop: waits for a kick or the cycle, then runs a round if joined.
pub fn run(app: AppHandle, kicks: Receiver<Kick>) {
    let mut wait = FIRST;
    loop {
        let mut whole = match kicks.recv_timeout(wait) {
            Ok(first) => gather(first, &kicks),
            Err(RecvTimeoutError::Timeout) => true,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        wait = match lock(&app.state::<AppState>().config).schedule.sync_minutes {
            // No periodic round: only edits, announcements, focus and "Sync now" wake us.
            0 => Duration::from_secs(365 * 24 * 3600),
            m => Duration::from_secs(60 * u64::from(m)),
        };
        // Edits made and ops announced during a round are not kicked (see `local_change`):
        // go again while a round that worked leaves some.
        loop {
            let state = app.state::<AppState>();
            let _round = lock(&state.sync.round);
            let Some(account) = account(&state).filter(|a| a.joined) else {
                break;
            };
            lock(&state.sync.run).syncing = true;
            state.sync.announced_team.store(0, Ordering::SeqCst);
            let client = client_for(&account);
            let done = if whole {
                state.sync.announced.store(0, Ordering::SeqCst);
                announce(&app);
                let result = taskmaster_client::sync(&client, &state.store);
                let team = match &result {
                    Ok(_) => sync_team(&app, &client),
                    Err(_) => Ok(()),
                };
                let mut run = lock(&state.sync.run);
                run.syncing = false;
                match result {
                    Ok(report) => {
                        run.last_sync_at = Some(now_ms());
                        run.last_error = team.err();
                        run.last_report = Some(report);
                        run.last_error.is_none()
                    }
                    Err(e) => {
                        run.last_error = Some(e.to_string());
                        false
                    }
                }
            } else {
                // A teammate's edit or one for them: small and often, so it shows no
                // progress, and says something only when it fails.
                let team = sync_team_space(&app, &client);
                let mut run = lock(&state.sync.run);
                run.syncing = false;
                match team {
                    Ok(()) => {
                        // What an earlier one failed with; a whole round's error stays.
                        run.last_error.take_if(|e| e.starts_with(TEAM_ERROR));
                        true
                    }
                    Err(e) => {
                        run.last_error = Some(e);
                        false
                    }
                }
            };
            if whole || !done {
                announce(&app);
            }
            if !done {
                break;
            }
            match left(&state) {
                (false, false) => break,
                (personal, _) => whole = personal,
            }
        }
    }
}

/// Follows the server's event stream and kicks a round when it has ops this device has
/// not pulled. Reconnects with a growing pause after failures.
pub fn watch(app: AppHandle) {
    let mut pause = Duration::from_secs(5);
    loop {
        let state = app.state::<AppState>();
        let Some(account) = account(&state).filter(|a| a.joined) else {
            std::thread::sleep(Duration::from_secs(5));
            continue;
        };
        let generation = state.sync.generation.load(Ordering::SeqCst);
        let mut connected = true;
        let result = client_for(&account).watch(|head| {
            let state = app.state::<AppState>();
            if state.sync.generation.load(Ordering::SeqCst) != generation {
                return false;
            }
            let cursor = lock(&state.store).sync_cursor().unwrap_or(0);
            state
                .sync
                .announce_head(false, head, cursor, std::mem::take(&mut connected));
            true
        });
        match result {
            Ok(()) => pause = Duration::from_secs(5),
            Err(_) => {
                std::thread::sleep(pause);
                pause = (pause * 2).min(Duration::from_secs(60));
            }
        }
    }
}

/// Follows the team space's event stream (ADR 033) while this device has one, like
/// [`watch`] for the personal space.
pub fn watch_team(app: AppHandle) {
    let mut pause = Duration::from_secs(5);
    loop {
        let state = app.state::<AppState>();
        let joined = account(&state).filter(|a| a.joined);
        let Some(account) = joined.filter(|_| lock(&state.team).is_some()) else {
            std::thread::sleep(Duration::from_secs(5));
            continue;
        };
        let generation = state.sync.generation.load(Ordering::SeqCst);
        let mut connected = true;
        let result = client_for(&account).team().watch(|head| {
            let state = app.state::<AppState>();
            if state.sync.generation.load(Ordering::SeqCst) != generation {
                return false;
            }
            let Some(cursor) = lock(&state.team)
                .as_ref()
                .map(|t| t.sync_cursor().unwrap_or(0))
            else {
                return false;
            };
            state
                .sync
                .announce_head(true, head, cursor, std::mem::take(&mut connected));
            true
        });
        match result {
            Ok(()) => pause = Duration::from_secs(5),
            Err(_) => {
                std::thread::sleep(pause);
                pause = (pause * 2).min(Duration::from_secs(60));
            }
        }
    }
}

/// This computer's name, for the server's token list.
fn device_name() -> String {
    let from_env = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok();
    from_env
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|n| n.trim().to_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "desktop".into())
}

/// `https://host` from what was typed: scheme added when missing, trailing slash dropped.
pub fn normalize_url(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.trim_end_matches('/').is_empty() {
        return Err("type the server's address".into());
    }
    // Decide on the scheme before trimming slashes ("https://" alone is not an address).
    let with_scheme = if raw.contains("://") {
        raw.to_owned()
    } else {
        format!("https://{raw}")
    };
    let url =
        url::Url::parse(&with_scheme).map_err(|e| format!("'{raw}' is not an address: {e}"))?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none_or(str::is_empty) {
        return Err(format!("'{raw}' is not an http(s) address"));
    }
    Ok(with_scheme.trim_end_matches('/').to_owned())
}

/// Checks the saved credentials against the server and records whether it is empty.
fn probe(state: &AppState, account: &SyncAccount) -> CommandResult<()> {
    let page = client_for(account).pull(0, 1).map_err(|e| sync_error(&e))?;
    lock(&state.sync.run).server_empty = Some(page.head == 0);
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub fn sync_status(app: AppHandle) -> SyncStatus {
    let state = app.state::<AppState>();
    let _round = lock(&state.sync.round);
    if let Some(account) = account(&state)
        && lock(&state.sync.run).auth.is_none()
    {
        match client_for(&account).info() {
            Ok(info) => {
                lock(&state.sync.run).auth = Some(info.auth);
                if let Err(e) = probe(&state, &account) {
                    lock(&state.sync.run).last_error = Some(e.message);
                }
            }
            Err(e) => lock(&state.sync.run).last_error = Some(e.to_string()),
        }
    }
    status(&state)
}

/// Saves the server address after reading its `/info` (what it needs to connect). A
/// server that needs no auth is checked right away.
#[tauri::command(async)]
#[specta::specta]
pub fn sync_connect(app: AppHandle, url: String) -> CommandResult<SyncStatus> {
    let state = app.state::<AppState>();
    let _calendar = lock(&state.calendar.gate);
    let _round = lock(&state.sync.round);
    let url = normalize_url(&url).map_err(invalid)?;
    let info = Client::new(&url, None).info().map_err(|e| sync_error(&e))?;
    let previous = account(&state);
    let account = SyncAccount {
        // Same server: keep the token and the join choice.
        token: previous
            .as_ref()
            .filter(|p| p.url == url)
            .and_then(|p| p.token.clone()),
        joined: previous.as_ref().is_some_and(|p| p.url == url && p.joined),
        device_name: previous
            .as_ref()
            .map(|p| p.device_name.clone())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(device_name),
        url,
    };
    {
        let mut run = lock(&state.sync.run);
        *run = Run {
            auth: Some(info.auth),
            ..Run::default()
        };
    }
    if info.auth == AuthMode::None || account.token.is_some() {
        probe(&state, &account)?;
    }
    if previous.as_ref().is_none_or(|p| p.url != account.url) {
        with_store(&state, |s| s.restart_sync())?;
    }
    save(&state, |s| *s = Some(account))?;
    announce(&app);
    Ok(status(&state))
}

/// Saves a token made on the server (`task-master-server token add`), after checking it.
#[tauri::command(async)]
#[specta::specta]
pub fn sync_set_token(app: AppHandle, token: String) -> CommandResult<SyncStatus> {
    let state = app.state::<AppState>();
    let _calendar = lock(&state.calendar.gate);
    let _round = lock(&state.sync.round);
    let mut account = account(&state).ok_or_else(|| invalid("connect to a server first"))?;
    let token = token.trim().to_owned();
    if token.is_empty() {
        return Err(invalid("paste the token"));
    }
    account.token = Some(token);
    probe(&state, &account)?;
    save(&state, |s| *s = Some(account))?;
    announce(&app);
    Ok(status(&state))
}

/// Signs in with the server's OpenID provider in the browser (up to 5 minutes), then
/// trades the ID token for this device's server token. Starting again while the browser
/// step is open replaces the earlier attempt, which then fails with `REPLACED`.
#[tauri::command(async)]
#[specta::specta]
pub fn sync_sign_in(app: AppHandle) -> CommandResult<SyncStatus> {
    let state = app.state::<AppState>();
    let attempt = state.sync.sign_in.fetch_add(1, Ordering::SeqCst) + 1;
    let replaced = || state.sync.sign_in.load(Ordering::SeqCst) != attempt;
    let url = account(&state)
        .ok_or_else(|| invalid("connect to a server first"))?
        .url;
    let client = Client::new(&url, None);
    let info = client.info().map_err(|e| sync_error(&e))?;
    let (Some(issuer), Some(client_id)) = (info.oidc_issuer, info.oidc_client_id) else {
        return Err(invalid(
            "this server does not use sign-in; it needs a token or none",
        ));
    };
    // The browser step holds no lock: sync rounds and Calendar keep running meanwhile,
    // and a newer attempt can take over the callback port.
    let opener = app.clone();
    let signed_in = oidc_sign_in(&issuer, &client_id, |url| {
        opener
            .opener()
            .open_url(url, None::<&str>)
            .map_err(|e| format!("cannot open the browser: {e}"))
    });
    if replaced() {
        return Err(invalid(REPLACED));
    }
    let id_token = signed_in.map_err(internal)?;

    let _calendar = lock(&state.calendar.gate);
    let _round = lock(&state.sync.round);
    let mut account = account(&state)
        .filter(|a| a.url == url)
        .ok_or_else(|| invalid("the server changed during sign-in; sign in again"))?;
    let issued = client
        .oidc_exchange(&id_token, &account.device_name)
        .map_err(|e| sync_error(&e))?;
    account.token = Some(issued.token);
    probe(&state, &account)?;
    save(&state, |s| *s = Some(account))?;
    announce(&app);
    Ok(status(&state))
}

/// Starts syncing. `Replace` first backs up this device's data (in `backups/`), then
/// empties it so the server's data comes in alone.
#[tauri::command(async)]
#[specta::specta]
pub fn sync_join(app: AppHandle, mode: JoinMode) -> CommandResult<SyncStatus> {
    let state = app.state::<AppState>();
    let _calendar = lock(&state.calendar.gate);
    let _round = lock(&state.sync.round);
    let account = account(&state).ok_or_else(|| invalid("connect to a server first"))?;
    if lock(&state.sync.run).auth != Some(AuthMode::None) && account.token.is_none() {
        return Err(invalid("sign in or paste a token first"));
    }
    probe(&state, &account)?;
    if mode == JoinMode::Replace {
        let backup = crate::backups::backup_dir(&state.data_dir)
            .join(format!("pre-replace-{}.sqlite", now_ms()));
        with_store(&state, |s| {
            s.backup_to(&backup)?;
            s.clear_for_replace()
        })?;
    }
    save(&state, |s| {
        if let Some(a) = s {
            a.joined = true;
        }
    })?;
    state.sync.kick();
    announce(&app);
    Ok(status(&state))
}

#[tauri::command]
#[specta::specta]
pub fn sync_now(state: State<'_, AppState>) -> SyncStatus {
    state.sync.kick();
    status(&state)
}

/// Stops syncing and forgets the server and its token. Local data stays; joining again
/// later sends everything again (the server ignores what it has).
#[tauri::command(async)]
#[specta::specta]
pub fn sync_disconnect(app: AppHandle) -> CommandResult<SyncStatus> {
    let state = app.state::<AppState>();
    let _calendar = lock(&state.calendar.gate);
    let _round = lock(&state.sync.round);
    // A detached desktop must not become an unleased Calendar runner.
    {
        let mut config = lock(&state.config);
        if let Some(google) = &mut config.google {
            google.runner = taskmaster_core::calendar::CalendarRunner::Server;
        }
        config
            .save(&state.config_path)
            .map_err(|e| internal(e.to_string()))?;
    }
    save(&state, |s| *s = None)?;
    with_store(&state, |s| s.restart_sync())?;
    *lock(&state.sync.run) = Run::default();
    close_team(&app);
    announce(&app);
    Ok(status(&state))
}

// ---------------------------------------------------------------------------------------
// OpenID Connect sign-in (authorization code + PKCE, loopback redirect, RFC 8252)

/// The provider's sign-in page URL.
pub fn oidc_auth_url(
    authorization_endpoint: &str,
    client_id: &str,
    redirect: &str,
    challenge: &str,
    state: &str,
) -> Result<String, String> {
    let mut url = url::Url::parse(authorization_endpoint)
        .map_err(|e| format!("the provider's sign-in address is invalid: {e}"))?;
    url.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("redirect_uri", redirect)
        .append_pair("response_type", "code")
        .append_pair("scope", "openid profile groups")
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", state);
    Ok(url.into())
}

fn get_json(agent: &ureq::Agent, url: &str) -> Result<Value, String> {
    let mut resp = agent
        .get(url)
        .call()
        .map_err(|e| format!("cannot reach {url}: {e}"))?;
    let text = resp
        .body_mut()
        .read_to_string()
        .map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| format!("{url} did not answer JSON: {e}"))
}

/// Signs in through the browser and returns the provider's ID token.
pub fn oidc_sign_in(
    issuer: &str,
    client_id: &str,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<String, String> {
    let agent: ureq::Agent = taskmaster_client::http_config()
        .timeout_global(Some(Duration::from_secs(30)))
        .http_status_as_error(false)
        .build()
        .into();
    let discovery = get_json(
        &agent,
        &format!(
            "{}/.well-known/openid-configuration",
            issuer.trim_end_matches('/')
        ),
    )?;
    let endpoint = |name: &str| {
        discovery[name]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| format!("the provider's discovery document has no {name}"))
    };
    let (authorize, token_url) = (
        endpoint("authorization_endpoint")?,
        endpoint("token_endpoint")?,
    );

    let (listener, port) = bind_callback(&OIDC_PORTS, TAKE_OVER_WAIT)?;
    let redirect = format!("http://127.0.0.1:{port}{OIDC_PATH}");
    let verifier = google::random_token(48)?;
    let state = google::random_token(16)?;
    open(&oidc_auth_url(
        &authorize,
        client_id,
        &redirect,
        &google::challenge(&verifier),
        &state,
    )?)?;
    let code = google::receive_code(
        &listener,
        &state,
        Instant::now() + SIGN_IN_TIMEOUT,
        "your task-master server",
    )?;

    let mut resp = agent
        .post(&token_url)
        .send_form([
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("client_id", client_id),
            ("redirect_uri", redirect.as_str()),
            ("code_verifier", verifier.as_str()),
        ])
        .map_err(|e| format!("cannot reach the provider: {e}"))?;
    let status = resp.status().as_u16();
    let text = resp
        .body_mut()
        .read_to_string()
        .map_err(|e| e.to_string())?;
    let body: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if status != 200 {
        let mut message = format!("the provider refused the sign-in (HTTP {status})");
        if let Some(e) = body["error_description"]
            .as_str()
            .or(body["error"].as_str())
        {
            message.push_str(": ");
            message.push_str(e);
        }
        return Err(message);
    }
    body["id_token"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "the provider sent no ID token (is the `openid` scope allowed?)".into())
}

/// Binds the first usable callback port. A port where an earlier sign-in still waits (in
/// this instance or another one) is taken over: it is asked to stop, and the bind is
/// retried until `wait` runs out. A port that is busy while nothing answers on it
/// (reserved by Windows) or that cannot be bound at all is skipped at once.
fn bind_callback(ports: &[u16], wait: Duration) -> Result<(TcpListener, u16), String> {
    let mut problems = Vec::new();
    for &port in ports {
        match take_port(port, wait) {
            Ok(listener) => return Ok((listener, port)),
            Err(e) => problems.push(format!("{port}: {e}")),
        }
    }
    Err(format!(
        "no sign-in callback port is free ({}); close the program using one and try again",
        problems.join("; ")
    ))
}

fn take_port(port: u16, wait: Duration) -> Result<TcpListener, String> {
    let deadline = Instant::now() + wait;
    let mut asked: Option<Instant> = None;
    loop {
        match TcpListener::bind(("127.0.0.1", port)) {
            Ok(listener) => return Ok(listener),
            Err(e) if e.kind() == ErrorKind::AddrInUse => {
                if asked.is_none_or(|at| at.elapsed() >= Duration::from_secs(1)) {
                    if !ask_to_stop(port) {
                        return Err(format!("reserved by the system ({e})"));
                    }
                    asked = Some(Instant::now());
                }
                if Instant::now() >= deadline {
                    return Err(format!("used by another program ({e})"));
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// Sends a waiting sign-in the answer of a cancelled one: every sign-in accepts an
/// `error` callback (`google::parse_callback`), stops and frees the port. False when
/// nothing listens on the port.
fn ask_to_stop(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(500)) else {
        return false;
    };
    let _ = stream.write_all(
        format!("GET {OIDC_PATH}?error=replaced HTTP/1.1\r\nhost: 127.0.0.1\r\n\r\n").as_bytes(),
    );
    true
}

pub fn sync_before_calendar(state: &AppState) -> CommandResult<()> {
    let _round = lock(&state.sync.round);
    let account = account(state)
        .filter(|a| a.joined)
        .ok_or_else(|| invalid("join a sync server first"))?;
    taskmaster_client::sync(&client_for(&account), &state.store).map_err(|e| sync_error(&e))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How long `gather` takes for `first` and the kicks that follow, each after a pause,
    /// and whether the round is whole.
    fn gathered(first: Kick, rest: &[(u64, Kick)]) -> (Duration, bool) {
        let (tx, rx) = std::sync::mpsc::channel();
        let rest = rest.to_vec();
        std::thread::spawn(move || {
            for (pause, kick) in rest {
                std::thread::sleep(Duration::from_millis(pause));
                let _ = tx.send(kick);
            }
            std::thread::sleep(Duration::from_secs(10));
        });
        let start = Instant::now();
        let whole = gather(first, &rx);
        (start.elapsed(), whole)
    }

    #[test]
    fn a_teammates_edit_is_pulled_at_once() {
        let (took, whole) = gathered(Kick::TeamHead, &[]);
        assert!(took < Duration::from_millis(100) && !whole, "{took:?}");
    }

    #[test]
    fn board_edits_go_soon_however_long_they_go_on() {
        let drawing = [(100, Kick::Board); 20];
        let (took, whole) = gathered(Kick::Board, &drawing);
        assert!(
            took >= BOARD_SETTLE && took < Duration::from_secs(1),
            "{took:?}"
        );
        assert!(!whole, "the personal space has nothing to do");
        // What a teammate did meanwhile is not waited with.
        let (took, whole) = gathered(Kick::Board, &[(50, Kick::TeamHead)]);
        assert!(took < BOARD_SETTLE && !whole, "{took:?}");
    }

    #[test]
    fn other_edits_settle_first() {
        let (took, whole) = gathered(Kick::Round, &[(500, Kick::Round)]);
        assert!(
            took >= SETTLE + Duration::from_millis(500) && whole,
            "{took:?}"
        );
        // A board edit does not wait for them, and takes them along.
        let (took, whole) = gathered(Kick::Round, &[(100, Kick::Board)]);
        assert!(took < Duration::from_secs(1) && whole, "{took:?}");
    }

    #[test]
    fn an_announcement_during_a_round_is_kept_for_its_end() {
        let (sync, kicks) = SyncRuntime::new();
        lock(&sync.run).syncing = true;
        sync.announce_head(true, 12, 10, false);
        assert!(kicks.try_recv().is_err(), "the round looks again itself");
        assert_eq!(sync.announced_team.load(Ordering::SeqCst), 12);
        lock(&sync.run).syncing = false;
        sync.announce_head(true, 13, 13, false);
        assert!(kicks.try_recv().is_err(), "pulled already");
        sync.announce_head(true, 14, 13, false);
        assert_eq!(kicks.try_recv(), Ok(Kick::TeamHead));
        sync.announce_head(false, 3, 2, false);
        assert_eq!(kicks.try_recv(), Ok(Kick::Round));
        // Back after an outage: local edits may be waiting.
        sync.announce_head(true, 14, 14, true);
        assert_eq!(kicks.try_recv(), Ok(Kick::TeamHead));
    }

    #[test]
    fn only_what_is_on_a_board_is_urgent() {
        let (sync, kicks) = SyncRuntime::new();
        let changed = |kind| Changed {
            batch_id: taskmaster_core::new_id(),
            op_seq: 1,
            entities: vec![taskmaster_core::EntityRef {
                kind,
                id: taskmaster_core::new_id(),
            }],
        };
        sync.team_change(&changed(EntityKind::BoardElement));
        assert_eq!(kicks.try_recv(), Ok(Kick::Board));
        sync.team_change(&changed(EntityKind::Task));
        assert_eq!(kicks.try_recv(), Ok(Kick::Round));
    }

    #[test]
    fn a_new_sign_in_takes_over_the_callback_port() {
        let earlier = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = earlier.local_addr().unwrap().port();
        let waiting = std::thread::spawn(move || {
            google::receive_code(
                &earlier,
                "state",
                Instant::now() + Duration::from_secs(10),
                "your task-master server",
            )
        });
        let (listener, bound) = bind_callback(&[port], Duration::from_secs(3)).unwrap();
        assert_eq!((listener.local_addr().unwrap().port(), bound), (port, port));
        let err = waiting.join().unwrap().unwrap_err();
        assert!(err.contains("replaced"), "{err}");
    }

    #[test]
    fn a_port_held_by_another_program_is_reported() {
        // Bound but never answering, like an unrelated program.
        let other = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = other.local_addr().unwrap().port();
        let err = bind_callback(&[port], Duration::from_millis(300)).unwrap_err();
        assert!(err.contains("used by another program"), "{err}");
    }

    #[test]
    // The stand-in for a reserved port (a connected socket's own port) only refuses a
    // listener on Linux; macOS and Windows let one bind there (ADR 027).
    #[cfg_attr(
        not(target_os = "linux"),
        ignore = "a connected socket's port is not busy here"
    )]
    fn a_busy_port_nobody_answers_on_is_skipped_at_once() {
        // A connected socket's own port: bound, but nothing listens there, like a port
        // Windows reserved for WSL.
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(server.local_addr().unwrap()).unwrap();
        let reserved = client.local_addr().unwrap().port();
        let free = TcpListener::bind("127.0.0.1:0").unwrap();
        let next = free.local_addr().unwrap().port();
        drop(free);

        let started = Instant::now();
        let (_listener, bound) = bind_callback(&[reserved, next], Duration::from_secs(3)).unwrap();
        assert_eq!(bound, next);
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
    }

    #[test]
    fn addresses_are_normalized() {
        assert_eq!(
            normalize_url(" tasks.example.org/ ").unwrap(),
            "https://tasks.example.org"
        );
        assert_eq!(
            normalize_url("http://192.168.1.5:8080").unwrap(),
            "http://192.168.1.5:8080"
        );
        assert!(normalize_url("").is_err());
        assert!(normalize_url("ftp://x.org").is_err());
        assert!(normalize_url("https://").is_err());
    }

    #[test]
    fn sign_in_url_uses_pkce_and_the_fixed_redirect() {
        let url = oidc_auth_url(
            "https://auth.example.org/api/oidc/authorization",
            "task-master",
            "http://127.0.0.1:47823/oidc/callback",
            "chal",
            "st",
        )
        .unwrap();
        let url = url::Url::parse(&url).unwrap();
        let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(q["client_id"], "task-master");
        assert_eq!(q["redirect_uri"], "http://127.0.0.1:47823/oidc/callback");
        assert_eq!(q["response_type"], "code");
        assert_eq!(q["code_challenge_method"], "S256");
        assert!(q["scope"].split(' ').any(|s| s == "openid"));
        assert_eq!(url.path(), "/api/oidc/authorization");
    }

    #[test]
    fn the_redirect_path_is_read() {
        assert_eq!(
            google::parse_callback("GET /oidc/callback?code=abc&state=st HTTP/1.1", "st"),
            Ok(google::Callback::Code("abc".into()))
        );
    }

    fn issued(url: Option<&str>) -> taskmaster_core::IssuedShareLink {
        taskmaster_core::IssuedShareLink {
            link: taskmaster_core::ShareLink {
                id: "l".into(),
                board_id: "b".into(),
                mode: taskmaster_core::ShareMode::View,
                created_by: "laptop".into(),
                created_at: 1,
                expires_at: None,
                last_used_at: None,
            },
            token: "tms_abc".into(),
            url: url.map(Into::into),
        }
    }

    #[test]
    fn a_link_opens_at_the_servers_address_unless_it_names_its_own() {
        let mut made = issued(None);
        link_url(&mut made, "https://tasks.example.org/");
        assert_eq!(
            made.url.as_deref(),
            Some("https://tasks.example.org/b/#tms_abc")
        );
        let mut made = issued(Some("https://public.example.org/b/#tms_abc"));
        link_url(&mut made, "http://10.0.0.2:8080");
        assert_eq!(
            made.url.as_deref(),
            Some("https://public.example.org/b/#tms_abc")
        );
    }

    #[test]
    fn an_older_server_is_told_apart_from_a_missing_board_or_link() {
        use taskmaster_client::Error::Http;
        // What a 0.35 server answers a valid device token on a route it does not have.
        let old = share_error(&Http(404, String::new()));
        assert!(
            old.message.contains("older than this app"),
            "{}",
            old.message
        );
        let board = share_error(&Http(
            404,
            "board b not found on the server: sync first".into(),
        ));
        assert!(board.message.contains("sync first"), "{}", board.message);
        let link = share_error(&Http(404, "no such link".into()));
        assert!(link.message.contains("no such link"), "{}", link.message);
    }
}

/// What Settings → Files shows (ADR 023): the files on this device and, when this device
/// syncs, the ones on the server.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct FilesOverview {
    pub local: Vec<taskmaster_core::StoredFileInfo>,
    /// `None` without a sync server, or when it could not be read (see `server_error`).
    pub server: Option<taskmaster_core::BlobList>,
    pub server_error: Option<String>,
}

#[tauri::command(async)]
#[specta::specta]
pub fn files_overview(state: State<'_, AppState>) -> CommandResult<FilesOverview> {
    let local = with_store(&state, |s| s.stored_files())?;
    let (server, server_error) = match account(&state).filter(|a| a.joined) {
        None => (None, None),
        Some(account) => match client_for(&account).list_blobs() {
            Ok(Some(list)) => (Some(list), None),
            Ok(None) => (
                None,
                Some("the server is older than this app: update it to see its files".into()),
            ),
            Err(e) => (None, Some(e.to_string())),
        },
    };
    Ok(FilesOverview {
        local,
        server,
        server_error,
    })
}

/// Permanently deletes the content of `hashes` here (the UI deletes their attachments
/// first), then syncs so the server and the other devices drop it too.
#[tauri::command(async)]
#[specta::specta]
pub fn purge_files(
    state: State<'_, AppState>,
    hashes: Vec<String>,
) -> CommandResult<taskmaster_core::PurgeReport> {
    let report = with_store(&state, |s| s.purge_files(&hashes))?;
    state.sync.kick();
    Ok(report)
}

// ---------------------------------------------------------------------------------------
// Board share links (ADR 046): made, listed and revoked on the sync server, which keeps
// only their hashes. A link's token comes back once, when it is made.

/// The joined server's account, or why there is none.
fn joined(state: &AppState) -> CommandResult<SyncAccount> {
    account(state)
        .filter(|a| a.joined)
        .ok_or_else(|| invalid("share links live on your sync server: connect to one first"))
}

/// A server older than share links answers their routes with "not found".
fn share_error(e: &taskmaster_client::Error) -> CommandError {
    match e {
        taskmaster_client::Error::Http(404 | 405, message)
            if !(message.contains("board") || message.contains("link")) =>
        {
            invalid("the server is older than this app: update it to share boards by link")
        }
        _ => sync_error(e),
    }
}

/// The page that opens a link: the server's own address for it (`TM_PUBLIC_URL`), or the
/// one this device syncs with.
fn link_url(issued: &mut taskmaster_core::IssuedShareLink, server: &str) {
    if issued.url.is_none() {
        let base = server.trim_end_matches('/');
        issued.url = Some(format!("{base}/b/#{}", issued.token));
    }
}

/// Sets this member's picture to `bytes` (the UI sends a 128×128 WebP), or removes it with
/// `None` (ADR 047). The server writes the member; the round that follows brings the
/// change here. The file is kept here first, so the picture shows as soon as it does.
#[tauri::command(async)]
#[specta::specta]
pub fn set_member_picture(
    app: AppHandle,
    bytes: Option<Vec<u8>>,
) -> CommandResult<taskmaster_core::Member> {
    let state = app.state::<AppState>();
    let account = account(&state)
        .filter(|a| a.joined)
        .ok_or_else(|| invalid("pictures live on your team's server: connect to one first"))?;
    if lock(&state.team).is_none() {
        return Err(invalid("only a member of a team has a picture"));
    }
    let client = client_for(&account);
    let member = match &bytes {
        Some(bytes) => {
            if let Some(team) = lock(&state.team).as_ref() {
                team.files().and_then(|f| f.put_bytes(bytes))?;
            }
            client.set_member_picture(bytes)
        }
        None => client.remove_member_picture(),
    }
    .map_err(|e| match e {
        taskmaster_client::Error::Http(404 | 405, _) => {
            invalid("the server is older than this app: update it to set a picture")
        }
        e => sync_error(&e),
    })?;
    let _round = lock(&state.sync.round);
    sync_team_space(&app, &client).map_err(internal)?;
    Ok(member)
}

/// The links of `board_id`, or of every board this device's token reaches; newest first.
#[tauri::command(async)]
#[specta::specta]
pub fn share_links(
    state: State<'_, AppState>,
    board_id: Option<String>,
) -> CommandResult<Vec<taskmaster_core::ShareLink>> {
    let account = joined(&state)?;
    client_for(&account)
        .share_links(board_id.as_deref())
        .map_err(|e| share_error(&e))
}

/// Makes a link. A board made a moment ago may not be on the server yet: then this device
/// syncs first and asks again.
#[tauri::command(async)]
#[specta::specta]
pub fn create_share_link(
    app: AppHandle,
    link: taskmaster_core::NewShareLink,
) -> CommandResult<taskmaster_core::IssuedShareLink> {
    let state = app.state::<AppState>();
    let account = joined(&state)?;
    let client = client_for(&account);
    let mut issued = match client.create_share_link(&link) {
        Err(taskmaster_client::Error::Http(404, message)) if message.contains("sync first") => {
            {
                let _round = lock(&state.sync.round);
                taskmaster_client::sync(&client, &state.store).map_err(|e| sync_error(&e))?;
                sync_team_space(&app, &client).map_err(internal)?;
            }
            client.create_share_link(&link)
        }
        other => other,
    }
    .map_err(|e| share_error(&e))?;
    link_url(&mut issued, &account.url);
    Ok(issued)
}

/// Revokes a link: it stops opening at once, and pages showing it stop following.
#[tauri::command(async)]
#[specta::specta]
pub fn revoke_share_link(state: State<'_, AppState>, id: String) -> CommandResult<()> {
    let account = joined(&state)?;
    client_for(&account)
        .revoke_share_link(&id)
        .map_err(|e| share_error(&e))
}
