//! Sync with task-master servers (M13, ADR 015, docs/server.md). The schedule and the
//! account flow live in `taskmaster_client::engine`, shared with the phone (ADR 040);
//! this module is the desktop's side: the accounts in `config.json`, status events to the
//! UI, the worker threads, the loopback OIDC redirect and the commands the UI uses.
//!
//! There are two connections (ADR 055): one's own server for the personal space, a team's
//! for the team space. Either may be missing, and both may name the same server.
//!
//! A round runs about 2 seconds after local edits, when the server announces new ops,
//! when the window gets focus, at start and every N minutes (Settings; 5 by default, 0
//! turns the periodic round off). Edits of a team board go after 300 ms and what the
//! team's server announces is pulled at once (ADR 043).

use std::io::{ErrorKind, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use taskmaster_client::engine::{Engine, EngineError, Host, InviteOffer, Kick};
pub use taskmaster_client::engine::{JoinMode, SyncStatus};
use taskmaster_client::{Client, Replica, oidc};
use taskmaster_core::{Changed, EntityKind, Space, Store, TeamInfo, now_ms};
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
/// Numbers sign-in attempts: one that ends after a newer one started was replaced.
static SIGN_IN: AtomicU64 = AtomicU64::new(0);

/// Sent when a round starts and ends, and when the account changes.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, Event)]
pub struct SyncChanged {
    /// The connection it is about.
    pub space: Space,
    pub status: SyncStatus,
}

/// Sync state of a connection, kept in `AppState`.
pub type SyncRuntime = Engine;

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl From<EngineError> for CommandError {
    fn from(e: EngineError) -> Self {
        Self {
            kind: e.kind,
            message: e.message,
        }
    }
}

/// The desktop as the engine of one connection sees it. Without `app` (callers that only
/// hold the state, for the personal space) status changes are not announced.
struct Desktop<'a> {
    state: &'a AppState,
    app: Option<&'a AppHandle>,
    space: Space,
}

impl<'a> Desktop<'a> {
    fn of(app: &'a AppHandle, space: Space) -> Self {
        Self {
            state: app.state::<AppState>().inner(),
            app: Some(app),
            space,
        }
    }

    /// The personal connection, for a caller that waits on it and says nothing.
    fn personal(state: &'a AppState) -> Self {
        Self {
            state,
            app: None,
            space: Space::Personal,
        }
    }

    fn engine(&self) -> &'a Engine {
        match self.space {
            Space::Personal => &self.state.sync,
            Space::Team => &self.state.team_sync,
        }
    }

    /// Held by changes of the personal account, which the calendar's lease is taken with.
    fn calendar_gate(&self) -> Option<std::sync::MutexGuard<'a, ()>> {
        (self.space == Space::Personal).then(|| lock(&self.state.calendar.gate))
    }

    fn joined(&self) -> Option<SyncAccount> {
        self.account().filter(|a| a.joined)
    }
}

impl Host for Desktop<'_> {
    fn space(&self) -> Space {
        self.space
    }

    fn store(&self) -> &dyn Replica {
        match self.space {
            Space::Personal => &self.state.store,
            Space::Team => &self.state.team,
        }
    }

    fn account(&self) -> Option<SyncAccount> {
        let config = lock(&self.state.config);
        match self.space {
            Space::Personal => config.sync.clone(),
            Space::Team => config.team_sync.clone(),
        }
    }

    fn save_account(&self, account: Option<SyncAccount>) -> Result<(), String> {
        let mut config = lock(&self.state.config);
        match self.space {
            Space::Personal => {
                // Another account is the user's choice for their own tasks only, whatever
                // was still to be found out about the one before.
                let url = |a: &Option<SyncAccount>| a.as_ref().map(|a| a.url.clone());
                config.accounts_split |= url(&config.sync) != url(&account);
                config.sync = account;
            }
            Space::Team => config.team_sync = account,
        }
        config
            .save(&self.state.config_path)
            .map_err(|e| e.to_string())
    }

    fn known_token(&self, url: &str) -> Option<String> {
        let config = lock(&self.state.config);
        let other = match self.space {
            Space::Personal => &config.team_sync,
            Space::Team => &config.sync,
        };
        other.as_ref().filter(|a| a.url == url)?.token.clone()
    }

    fn sync_minutes(&self) -> u32 {
        lock(&self.state.config).schedule.sync_minutes
    }

    fn status_changed(&self, status: &SyncStatus) {
        if let Some(app) = self.app {
            let _ = SyncChanged {
                space: self.space,
                status: status.clone(),
            }
            .emit(app);
        }
    }

    fn backup_before_replace(&self, store: &mut Store) -> taskmaster_core::Result<()> {
        store.backup_to(backup_path(self.state, "pre-replace"))
    }

    fn device_name(&self) -> String {
        device_name()
    }

    fn synced(&self, client: &Client) {
        if self.space == Space::Personal {
            split_accounts(self.state, client);
        }
    }

    fn open_team(&self, info: &TeamInfo) -> Result<(), String> {
        let app = self.app.ok_or("the app is not running")?;
        open_team(app, info)
    }

    fn close_team(&self) -> Result<Option<String>, String> {
        let app = self.app.ok_or("the app is not running")?;
        close_team(app)
    }
}

/// A new file in `backups/`.
fn backup_path(state: &AppState, label: &str) -> std::path::PathBuf {
    crate::backups::backup_dir(&state.data_dir).join(format!("{label}-{}.sqlite", now_ms()))
}

/// Asks both connections for a round soon.
pub fn kick(state: &AppState) {
    state.sync.kick();
    state.team_sync.kick();
}

/// After an update, a device that kept no copy of a team learns from its server whether its
/// one account is a member's, which then goes to both connections (ADR 055).
fn split_accounts(state: &AppState, client: &Client) {
    if lock(&state.config).accounts_split {
        return;
    }
    let Ok(info) = client.info() else {
        return;
    };
    let member = info.team.and_then(|t| t.me).is_some();
    let mut config = lock(&state.config);
    if config.split_accounts(Some(member)) {
        if let Err(e) = config.save(&state.config_path) {
            eprintln!("cannot save settings: {e}");
        }
        state.team_sync.kick();
    }
}

/// For the live layer (ADR 043) and the team's own routes: the server of the team whose
/// space is open here, if any.
pub fn team_client(state: &AppState) -> Option<Client> {
    let account = lock(&state.config).team_sync.clone();
    let account = account.filter(|a| a.joined)?;
    lock(&state.team).as_ref()?;
    Some(Client::new(&account.url, account.token))
}

/// Whether a batch holds something on a board (ADR 043).
fn edits_board(changed: &Changed) -> bool {
    changed
        .entities
        .iter()
        .any(|e| matches!(e.kind, EntityKind::BoardElement | EntityKind::BoardComment))
}

/// Opens this device's copy of the team space at start, before any server is reached,
/// so team work is there offline (ADR 033). Nothing happens without a saved copy.
pub fn open_saved_team(app: &AppHandle) {
    let state = app.state::<AppState>();
    let saved = std::fs::read(state.data_dir.join(TEAM_DIR).join(TEAM_MEMBER))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<TeamInfo>(&bytes).ok())
        .filter(|t| t.me.is_some());
    let orphan = {
        let mut config = lock(&state.config);
        if config.split_accounts(saved.is_some().then_some(true))
            && let Err(e) = config.save(&state.config_path)
        {
            eprintln!("cannot save settings: {e}");
        }
        config.accounts_split && config.team_sync.is_none()
    };
    let Some(team) = saved else {
        return;
    };
    // Known first: opening tells the UI to read the space, which asks for the status.
    state.team_sync.set_team((!orphan).then(|| team.clone()));
    if let Err(e) = open_team(app, &team) {
        state.team_sync.set_team(None);
        eprintln!("cannot open the team space: {e}");
        return;
    }
    // A copy no connection is left for: closing it was cut short.
    if orphan && let Err(e) = close_team(app) {
        eprintln!("cannot close the team space: {e}");
    }
}

/// What the server said of the team and this member, for the next start offline. Written
/// only when it changed: every round asks.
fn save_team_info(state: &AppState, info: &TeamInfo) -> Result<(), String> {
    let path = state.data_dir.join(TEAM_DIR).join(TEAM_MEMBER);
    let json = serde_json::to_vec(info).map_err(|e| e.to_string())?;
    if std::fs::read(&path).is_ok_and(|saved| saved == json) {
        return Ok(());
    }
    std::fs::write(path, json).map_err(|e| e.to_string())
}

/// Opens this device's copy of the team space as the member `info` names; when it is open
/// already, only what the server says of them is kept.
fn open_team(app: &AppHandle, info: &TeamInfo) -> Result<(), String> {
    let state = app.state::<AppState>();
    let Some(me) = info.me.clone() else {
        return Ok(());
    };
    if lock(&state.team).is_some() {
        return save_team_info(&state, info);
    }
    let dir = state.data_dir.join(TEAM_DIR);
    let mut store = Store::open(dir.join(TEAM_DB)).map_err(|e| e.to_string())?;
    save_team_info(&state, info)?;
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
                    if edits_board(&changed) {
                        state.team_sync.board_change();
                    } else {
                        state.team_sync.local_change();
                    }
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
/// data, and joining again pulls it back. Edits it never got are first saved to `backups/`,
/// whose file is returned; when that fails, the space stays open.
fn close_team(app: &AppHandle) -> Result<Option<String>, String> {
    let state = app.state::<AppState>();
    let (closed, kept) = {
        let mut history = lock(&state.history);
        let mut team = lock(&state.team);
        let backup = backup_path(&state, "team-unsent");
        let kept = match team.as_ref() {
            Some(store) => store
                .backup_unsent(&backup)
                .map_err(|e| format!("cannot keep a copy of changes not sent yet: {e}"))?,
            None => return Ok(None),
        };
        history.forget_team();
        (team.take(), kept.then(|| backup.display().to_string()))
    };
    drop(closed); // closes the database before its folder goes
    let dir = state.data_dir.join(TEAM_DIR);
    if let Err(e) = std::fs::remove_dir_all(&dir)
        && e.kind() != ErrorKind::NotFound
    {
        eprintln!("cannot delete {}: {e}", dir.display());
    }
    reload_ui(app);
    Ok(kept)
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

/// The background loop of a connection: waits for a kick or the cycle, then runs a round if
/// joined.
pub fn run(app: AppHandle, space: Space, kicks: Receiver<Kick>) {
    let host = Desktop::of(&app, space);
    host.engine().run(&host, &kicks);
}

/// Follows a connection's event stream and kicks a round when it has ops this device has
/// not pulled.
pub fn watch(app: AppHandle, space: Space) {
    let host = Desktop::of(&app, space);
    host.engine().watch(&host);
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

/// The connection of `space` as this device knows it. After a restart the server is asked
/// what it needs meanwhile, and `SyncChanged` tells: the UI waits for this to show its first
/// screen, which one space's server being down must not hold up.
#[tauri::command(async)]
#[specta::specta]
pub fn sync_status(app: AppHandle, space: Space) -> SyncStatus {
    let host = Desktop::of(&app, space);
    if host.engine().start_refresh(&host) {
        let app = app.clone();
        std::thread::spawn(move || {
            let host = Desktop::of(&app, space);
            let status = host.engine().refresh(&host);
            host.status_changed(&status);
        });
    }
    host.engine().status(&host)
}

/// Saves the server address after reading its `/info` (what it needs to connect). A
/// server that needs no auth, or that the other connection is signed in to, is checked
/// right away.
#[tauri::command(async)]
#[specta::specta]
pub fn sync_connect(app: AppHandle, space: Space, url: String) -> CommandResult<SyncStatus> {
    let host = Desktop::of(&app, space);
    let _calendar = host.calendar_gate();
    Ok(host.engine().connect(&host, &url)?)
}

/// Saves a token made on the server (`task-master-server token add`), after checking it.
#[tauri::command(async)]
#[specta::specta]
pub fn sync_set_token(app: AppHandle, space: Space, token: String) -> CommandResult<SyncStatus> {
    let host = Desktop::of(&app, space);
    let _calendar = host.calendar_gate();
    Ok(host.engine().set_token(&host, &token)?)
}

/// Signs in with the server's OpenID provider in the browser (up to 5 minutes), then
/// trades the ID token for this device's server token. Starting again while the browser
/// step is open replaces the earlier attempt, which then fails with `REPLACED`.
#[tauri::command(async)]
#[specta::specta]
pub fn sync_sign_in(app: AppHandle, space: Space) -> CommandResult<SyncStatus> {
    let host = Desktop::of(&app, space);
    let attempt = SIGN_IN.fetch_add(1, Ordering::SeqCst) + 1;
    let replaced = || SIGN_IN.load(Ordering::SeqCst) != attempt;
    let (url, issuer, client_id) = host.engine().sign_in_target(&host)?;
    // The browser step holds no lock: sync rounds and Calendar keep running meanwhile,
    // and a newer attempt can take over the callback port.
    let signed_in = oidc_sign_in(&issuer, &client_id, |url| {
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|e| format!("cannot open the browser: {e}"))
    });
    if replaced() {
        return Err(invalid(REPLACED));
    }
    let id_token = signed_in.map_err(internal)?;

    let _calendar = host.calendar_gate();
    Ok(host.engine().finish_sign_in(&host, &url, &id_token)?)
}

/// Starts syncing the personal space (a team's has nothing to merge). `Replace` first backs
/// up this device's data (in `backups/`), then empties it so the server's data comes in alone.
#[tauri::command(async)]
#[specta::specta]
pub fn sync_join(app: AppHandle, mode: JoinMode) -> CommandResult<SyncStatus> {
    let host = Desktop::of(&app, Space::Personal);
    let _calendar = host.calendar_gate();
    Ok(host.engine().join(&host, mode)?)
}

#[tauri::command]
#[specta::specta]
pub fn sync_now(app: AppHandle, space: Space) -> SyncStatus {
    let host = Desktop::of(&app, space);
    host.engine().kick();
    host.engine().status(&host)
}

/// Stops syncing `space` and forgets its server and token. One's own data stays; joining
/// again later sends everything again (the server ignores what it has). The team's copy
/// goes, once edits its server never got are kept in `backups/`.
#[tauri::command(async)]
#[specta::specta]
pub fn sync_disconnect(app: AppHandle, space: Space) -> CommandResult<SyncStatus> {
    disconnect(&Desktop::of(&app, space))
}

fn disconnect(host: &Desktop<'_>) -> CommandResult<SyncStatus> {
    let _calendar = host.calendar_gate();
    // A detached desktop must not become an unleased Calendar runner.
    if host.space == Space::Personal {
        let mut config = lock(&host.state.config);
        if let Some(google) = &mut config.google {
            google.runner = taskmaster_core::calendar::CalendarRunner::Server;
        }
        config
            .save(&host.state.config_path)
            .map_err(|e| internal(e.to_string()))?;
    }
    Ok(host.engine().disconnect(host)?)
}

// ---------------------------------------------------------------------------------------
// OpenID Connect sign-in: the loopback redirect (RFC 8252) around `taskmaster_client::oidc`

/// Signs in through the browser and returns the provider's ID token.
pub fn oidc_sign_in(
    issuer: &str,
    client_id: &str,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<String, String> {
    let (listener, port) = bind_callback(&OIDC_PORTS, TAKE_OVER_WAIT)?;
    let flow = oidc::begin(
        issuer,
        client_id,
        &format!("http://127.0.0.1:{port}{OIDC_PATH}"),
    )?;
    open(&flow.auth_url)?;
    let code = google::receive_code(
        &listener,
        flow.state(),
        Instant::now() + SIGN_IN_TIMEOUT,
        "your task-master server",
    )?;
    flow.finish(&code)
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
    state.sync.sync_blocking(&Desktop::personal(state))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn only_what_is_on_a_board_is_urgent() {
        let changed = |kind| Changed {
            batch_id: taskmaster_core::new_id(),
            op_seq: 1,
            entities: vec![taskmaster_core::EntityRef {
                kind,
                id: taskmaster_core::new_id(),
            }],
        };
        assert!(edits_board(&changed(EntityKind::BoardElement)));
        assert!(edits_board(&changed(EntityKind::BoardComment)));
        assert!(!edits_board(&changed(EntityKind::Task)));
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
    fn the_links_of_both_servers_make_one_list() {
        let link = |id: &str, created_at| taskmaster_core::ShareLink {
            id: id.into(),
            created_at,
            ..issued(None).link
        };
        let ids = |all: &ShareLinks| {
            (all.links.iter())
                .map(|l| (l.link.id.clone(), l.space))
                .collect::<Vec<_>>()
        };
        let all = gather_links(vec![
            (Space::Personal, Ok(vec![link("old", 1), link("both", 3)])),
            (Space::Team, Ok(vec![link("both", 3), link("team", 2)])),
        ]);
        assert_eq!(
            ids(&all),
            [
                ("both".into(), Space::Personal),
                ("team".into(), Space::Team),
                ("old".into(), Space::Personal)
            ]
        );
        let half = gather_links(vec![
            (Space::Personal, Err("home: unreachable".into())),
            (Space::Team, Ok(vec![link("team", 2)])),
        ]);
        assert_eq!(ids(&half), [("team".into(), Space::Team)]);
        assert_eq!(half.errors, ["home: unreachable"]);
    }

    #[test]
    fn an_older_server_is_told_apart_from_a_missing_board_or_link() {
        use taskmaster_client::Error::Http;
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

    #[test]
    fn the_redirect_path_is_read() {
        assert_eq!(
            google::parse_callback("GET /oidc/callback?code=abc&state=st HTTP/1.1", "st"),
            Ok(google::Callback::Code("abc".into()))
        );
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
    let (server, server_error) = match Desktop::personal(&state).joined() {
        None => (None, None),
        Some(account) => match Client::new(&account.url, account.token).list_blobs() {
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

fn client_error(e: &taskmaster_client::Error) -> CommandError {
    match e {
        taskmaster_client::Error::Unauthorized(_) | taskmaster_client::Error::Schema { .. } => {
            invalid(e.to_string())
        }
        _ => internal(e.to_string()),
    }
}

/// A share link, and the connection that reaches it.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct SpaceShareLink {
    pub space: Space,
    pub link: taskmaster_core::ShareLink,
}

/// The share links found, and which servers could not be asked.
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
pub struct ShareLinks {
    pub links: Vec<SpaceShareLink>,
    pub errors: Vec<String>,
}

/// The connection of the space a board lives in: its links are on that server.
fn board_connection<'a>(app: &'a AppHandle, board_id: &str) -> CommandResult<Desktop<'a>> {
    let state = app.state::<AppState>();
    let on_team = match lock(&state.team).as_ref() {
        Some(team) => team.has_board(board_id)?,
        None => false,
    };
    let space = if on_team {
        Space::Team
    } else {
        Space::Personal
    };
    Ok(Desktop::of(app, space))
}

/// The joined server's client, or why there is none.
fn links_client(host: &Desktop<'_>) -> CommandResult<Client> {
    let account = host.joined().ok_or_else(|| {
        invalid(match host.space {
            Space::Personal => {
                "links to your own boards live on your sync server: connect to one in Settings → Sync"
            }
            Space::Team => "this app is not connected to the team's server",
        })
    })?;
    Ok(Client::new(&account.url, account.token))
}

/// A server older than share links answers their routes with "not found".
fn share_error(e: &taskmaster_client::Error) -> CommandError {
    match e {
        taskmaster_client::Error::Http(404 | 405, message)
            if !(message.contains("board") || message.contains("link")) =>
        {
            invalid("the server is older than this app: update it to share boards by link")
        }
        _ => client_error(e),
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
    let client =
        team_client(&state).ok_or_else(|| invalid("only a member of a team has a picture"))?;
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
        e => client_error(&e),
    })?;
    let team = Desktop::of(&app, Space::Team);
    team.engine().sync_blocking(&team)?;
    Ok(member)
}

/// The links of `board_id`, or of every board either connection reaches; newest first. One
/// server that cannot be asked does not hide the other's.
#[tauri::command(async)]
#[specta::specta]
pub fn share_links(app: AppHandle, board_id: Option<String>) -> CommandResult<ShareLinks> {
    if let Some(board_id) = board_id {
        let host = board_connection(&app, &board_id)?;
        let links = links_client(&host)?
            .share_links(Some(&board_id))
            .map_err(|e| share_error(&e))?;
        return Ok(gather_links(vec![(host.space, Ok(links))]));
    }
    let [own, team] = [Space::Personal, Space::Team].map(|s| Desktop::of(&app, s));
    let mut asked = vec![(own.space, own.joined())];
    // The same token on the same server reaches the same links.
    let reach = |a: &Option<SyncAccount>| a.as_ref().map(|a| (a.url.clone(), a.token.clone()));
    if reach(&own.joined()) != reach(&team.joined()) {
        asked.push((team.space, team.joined()));
    }
    let found = asked.into_iter().filter_map(|(space, account)| {
        let account = account?;
        let links = Client::new(&account.url, account.token).share_links(None);
        let links = links.map_err(|e| {
            let message = share_error(&e).message;
            if message.contains(&account.url) {
                message
            } else {
                format!("{}: {message}", account.url)
            }
        });
        Some((space, links))
    });
    Ok(gather_links(found.collect()))
}

/// What each connection answered, as one list. A member's token reaches the links of their
/// own space on the team's server too, so one may come twice.
fn gather_links(
    found: Vec<(Space, Result<Vec<taskmaster_core::ShareLink>, String>)>,
) -> ShareLinks {
    let mut all = ShareLinks::default();
    for (space, links) in found {
        match links {
            Ok(links) => {
                for link in links {
                    if all.links.iter().all(|known| known.link.id != link.id) {
                        all.links.push(SpaceShareLink { space, link });
                    }
                }
            }
            Err(e) => all.errors.push(e),
        }
    }
    all.links
        .sort_by_key(|l| std::cmp::Reverse(l.link.created_at));
    all
}

/// Makes a link, on the server of the board's space. A board made a moment ago may not be
/// there yet: then this device syncs first and asks again.
#[tauri::command(async)]
#[specta::specta]
pub fn create_share_link(
    app: AppHandle,
    link: taskmaster_core::NewShareLink,
) -> CommandResult<taskmaster_core::IssuedShareLink> {
    let host = board_connection(&app, &link.board_id)?;
    let client = links_client(&host)?;
    // A team server that lacks the board looks for it among this person's own, making a space
    // for them that they never asked for: what waits goes first.
    if host.space == Space::Team && host.engine().status(&host).pending > 0 {
        host.engine().sync_blocking(&host)?;
    }
    let mut issued = match client.create_share_link(&link) {
        Err(taskmaster_client::Error::Http(404, message)) if message.contains("sync first") => {
            host.engine().sync_blocking(&host)?;
            client.create_share_link(&link)
        }
        other => other,
    }
    .map_err(|e| share_error(&e))?;
    link_url(&mut issued, client.base_url());
    Ok(issued)
}

/// Revokes a link: it stops opening at once, and pages showing it stop following.
#[tauri::command(async)]
#[specta::specta]
pub fn revoke_share_link(app: AppHandle, space: Space, id: String) -> CommandResult<()> {
    links_client(&Desktop::of(&app, space))?
        .revoke_share_link(&id)
        .map_err(|e| share_error(&e))
}

// ---------------------------------------------------------------------------------------
// Running the team (ADR 048): people, their devices and invite links, asked of the server
// each time. What changed for the team space comes back as its members, with the round the
// server's announcement starts.

/// The signed-in member's client, for the team's own routes.
fn on_team(state: &AppState) -> CommandResult<Client> {
    team_client(state).ok_or_else(|| invalid("this app is not connected to a team"))
}

fn team_error(e: &taskmaster_client::Error) -> CommandError {
    use taskmaster_client::Error::{Http, Unauthorized};
    match e {
        Http(404 | 405, message) if message.is_empty() => {
            invalid("the server is older than this app: update it to manage the team")
        }
        Http(400 | 404 | 410, message) | Unauthorized(message) => invalid(message.clone()),
        _ => client_error(e),
    }
}

/// What a link would do, before it is used.
#[tauri::command(async)]
#[specta::specta]
pub fn preview_invite(app: AppHandle, link: String) -> CommandResult<InviteOffer> {
    let host = Desktop::of(&app, Space::Team);
    Ok(host.engine().preview_invite(&host, &link)?)
}

/// Joins a team with an invite link, as `device_name`. The personal space and the server it
/// syncs with, if any, are left alone (ADR 055).
#[tauri::command(async)]
#[specta::specta]
pub fn join_team(app: AppHandle, link: String, device_name: String) -> CommandResult<SyncStatus> {
    let host = Desktop::of(&app, Space::Team);
    Ok(host.engine().join_team(&host, &link, &device_name)?)
}

/// Leaves the team (ADR 048): the server takes this member out, which signs out every
/// device of theirs, then this device's copy goes. Their own tasks stay on it; when they
/// synced with the same server that ends too, its token being gone (ADR 055).
#[tauri::command(async)]
#[specta::specta]
pub fn leave_team(app: AppHandle) -> CommandResult<SyncStatus> {
    let team = Desktop::of(&app, Space::Team);
    let own = Desktop::of(&app, Space::Personal);
    let client = on_team(team.state)?;
    let account = team.account();
    let shared = own
        .joined()
        .filter(|mine| account.as_ref().is_some_and(|a| a.url == mine.url));
    // What was written last goes to the server first, when it can.
    team.engine().sync_now(&team);
    if shared.is_some() {
        own.engine().sync_now(&own);
    }
    client.leave_team().map_err(|e| team_error(&e))?;
    let status = disconnect(&team);
    if let Some(mine) = shared {
        let same = account.is_some_and(|a| a.token == mine.token);
        // Another token there is this person's too, unless whoever runs the server made it
        // for its own space.
        let refused = || {
            let answer = Client::new(&mine.url, mine.token.clone()).pull(0, 1);
            matches!(answer, Err(taskmaster_client::Error::Unauthorized(_)))
        };
        if same || refused() {
            disconnect(&own)?;
        }
    }
    status
}

#[tauri::command(async)]
#[specta::specta]
pub fn team_people(state: State<'_, AppState>) -> CommandResult<Vec<taskmaster_core::TeamPerson>> {
    on_team(&state)?.team_people().map_err(|e| team_error(&e))
}

#[tauri::command(async)]
#[specta::specta]
pub fn change_team_person(
    state: State<'_, AppState>,
    id: String,
    change: taskmaster_core::TeamPersonChange,
) -> CommandResult<taskmaster_core::TeamPerson> {
    on_team(&state)?
        .change_person(&id, &change)
        .map_err(|e| team_error(&e))
}

#[tauri::command(async)]
#[specta::specta]
pub fn remove_team_person(state: State<'_, AppState>, id: String) -> CommandResult<()> {
    on_team(&state)?
        .remove_person(&id)
        .map_err(|e| team_error(&e))
}

#[tauri::command(async)]
#[specta::specta]
pub fn revoke_team_device(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> CommandResult<()> {
    on_team(&state)?
        .revoke_device(&id, &name)
        .map_err(|e| team_error(&e))
}

#[tauri::command(async)]
#[specta::specta]
pub fn team_invites(state: State<'_, AppState>) -> CommandResult<Vec<taskmaster_core::TeamInvite>> {
    on_team(&state)?.team_invites().map_err(|e| team_error(&e))
}

/// The link of an invite just made: at the server's own address for it, or the one this
/// device syncs with.
fn invite_url(
    mut issued: taskmaster_core::IssuedTeamInvite,
    client: &Client,
) -> taskmaster_core::IssuedTeamInvite {
    if issued.url.is_none() {
        issued.url = Some(taskmaster_core::invite_link(
            client.base_url(),
            &issued.token,
        ));
    }
    issued
}

#[tauri::command(async)]
#[specta::specta]
pub fn create_team_invite(
    state: State<'_, AppState>,
    invite: taskmaster_core::NewTeamInvite,
) -> CommandResult<taskmaster_core::IssuedTeamInvite> {
    let client = on_team(&state)?;
    let issued = client.create_invite(&invite).map_err(|e| team_error(&e))?;
    Ok(invite_url(issued, &client))
}

/// A one-hour link for another device of this member.
#[tauri::command(async)]
#[specta::specta]
pub fn invite_own_device(
    state: State<'_, AppState>,
) -> CommandResult<taskmaster_core::IssuedTeamInvite> {
    let client = on_team(&state)?;
    let issued = client.invite_device().map_err(|e| team_error(&e))?;
    Ok(invite_url(issued, &client))
}

#[tauri::command(async)]
#[specta::specta]
pub fn revoke_team_invite(state: State<'_, AppState>, id: String) -> CommandResult<()> {
    on_team(&state)?
        .revoke_invite(&id)
        .map_err(|e| team_error(&e))
}
