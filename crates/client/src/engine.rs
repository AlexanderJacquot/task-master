//! The sync schedule and account flow shared by every shell (ADR 015, ADR 040): the
//! desktop's worker threads and the phone both drive an [`Engine`] and supply a [`Host`]
//! for what differs between them (where the account is saved, how status reaches the UI).
//!
//! A round runs about 2 seconds after local edits (several quick edits make one round),
//! when the server announces new ops, when the shell kicks (focus, "Sync now"), at start
//! and every N minutes. The app never waits on it: edits land in the local database first.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use taskmaster_core::{
    AuthMode, InvitePreview, MemberRole, Store, TeamInfo, now_ms, parse_invite_link,
};

use crate::{Client, Files, SyncReport};

/// Most rounds one kick runs back to back (see `run_rounds`).
const MAX_ROUNDS: u32 = 5;
/// Edits within this pause make one round.
const SETTLE: Duration = Duration::from_secs(2);
/// Edits of a team board go this long after the first one, so someone who keeps drawing is
/// followed (ADR 043).
const BOARD_SETTLE: Duration = Duration::from_millis(300);
const FIRST: Duration = Duration::from_secs(5);
/// Settings warn when this device's clock is further off than this.
const CLOCK_WARNING_MS: i64 = 60_000;
/// What errors of the team space's part of a round start with.
pub const TEAM_ERROR: &str = "team: ";

/// Why a round is asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kick {
    /// Local edits, what the personal space's server announced, focus, "Sync now".
    Round,
    /// Edits of a team board (ADR 043).
    Board,
    /// The server announced ops of the team space (ADR 043).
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

/// The sync server this device syncs with (docs/server.md).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncAccount {
    /// e.g. `https://tasks.example.org`.
    pub url: String,
    /// The server's token for this device (pasted, or from the OIDC sign-in). `None` for
    /// a server that asks for none.
    #[serde(default)]
    pub token: Option<String>,
    /// Shown in the server's `token list`.
    #[serde(default)]
    pub device_name: String,
    /// The first sync chose how to combine this device's data with the server's; syncing
    /// runs only once this is set.
    #[serde(default)]
    pub joined: bool,
}

/// What the sync settings show.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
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
    /// The name of the team the server runs, whoever this device is there: known before
    /// it signs in, and still when it is no longer a member (ADR 048).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_team: Option<String>,
    /// The server's database version when the last round failed because it differs from
    /// this device's (one of the two needs an update). Not sent to the desktop's UI.
    #[serde(skip)]
    pub server_schema: Option<u32>,
}

/// How a device starts syncing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum JoinMode {
    /// Keep this device's data and add the server's (also: the first device uploads).
    Merge,
    /// Back up this device's data, empty it, then take the server's.
    Replace,
}

/// What an invite link offers this device (ADR 048), before it is used.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct InviteOffer {
    pub server: String,
    pub invite: InvitePreview,
    /// What this device calls itself, unless the user picks another name.
    pub device_name: String,
}

/// What a team round ends with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TeamRound {
    Done,
    /// The server knows this token no more, or its user left the team: close the space.
    Left,
    /// This member became a viewer with edits the server will not take (ADR 048): the copy
    /// must be read again, or sync stops on them for good.
    Demoted(TeamInfo),
}

/// One round of the team space (`client` as for the personal one), and what the shell must
/// do about its outcome. The error starts with [`TEAM_ERROR`].
pub fn team_round(
    client: &Client,
    store: &Mutex<Option<Store>>,
    files: Files,
) -> Result<TeamRound, String> {
    let failed = match crate::sync_with(&client.team(), store, files) {
        Ok(_) => return Ok(TeamRound::Done),
        Err(crate::Error::Unauthorized(_)) => return Ok(TeamRound::Left),
        Err(e) => e,
    };
    // The role may have changed since this device last heard of it: ask.
    if matches!(failed, crate::Error::Http(400, _))
        && lock(store)
            .as_ref()
            .is_some_and(|s| s.unsent_edits().unwrap_or(false))
        && let Ok(info) = client.info()
        && let Some(team) = info.team
        && (team.me.as_ref()).is_some_and(|me| me.role == MemberRole::Viewer)
    {
        return Ok(TeamRound::Demoted(team));
    }
    Err(format!("{TEAM_ERROR}{failed}"))
}

/// A failed account step. `kind` is `invalid` (the user can fix it: wrong address, bad
/// token, schema mismatch), `not_found` or `internal`, like the core's error kinds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineError {
    pub kind: String,
    pub message: String,
}

impl EngineError {
    pub fn invalid(message: impl Into<String>) -> Self {
        Self {
            kind: "invalid".into(),
            message: message.into(),
        }
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self {
            kind: "internal".into(),
            message: message.into(),
        }
    }
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for EngineError {}

impl From<crate::Error> for EngineError {
    fn from(e: crate::Error) -> Self {
        match e {
            crate::Error::Unauthorized(_) | crate::Error::Schema { .. } => {
                Self::invalid(e.to_string())
            }
            _ => Self::internal(e.to_string()),
        }
    }
}

impl From<taskmaster_core::Error> for EngineError {
    fn from(e: taskmaster_core::Error) -> Self {
        Self {
            kind: e.kind().to_owned(),
            message: e.to_string(),
        }
    }
}

pub type EngineResult<T> = Result<T, EngineError>;

/// What a shell supplies to the engine.
pub trait Host {
    fn store(&self) -> &Mutex<Store>;
    /// The saved account, if any.
    fn account(&self) -> Option<SyncAccount>;
    /// Saves (or forgets) the account durably.
    fn save_account(&self, account: Option<SyncAccount>) -> Result<(), String>;
    /// Minutes between periodic rounds; 0 turns them off.
    fn sync_minutes(&self) -> u32;
    /// Called when a round starts and ends, and when the account changes.
    fn status_changed(&self, status: &SyncStatus);
    /// Keeps a copy of the local data before [`JoinMode::Replace`] empties it.
    fn backup_before_replace(&self, store: &mut Store) -> taskmaster_core::Result<()>;
    /// This device's name for the server's token list, when the account has none yet.
    fn device_name(&self) -> String;
    /// Whether rounds download every attachment or leave them to [`Engine::fetch_file`].
    fn files(&self) -> Files {
        Files::All
    }
    /// Runs after each successful round of the personal space, with its client: the
    /// desktop syncs the team space here (ADR 033). An error shows as the round's.
    fn after_round(&self, _client: &Client) -> Result<(), String> {
        Ok(())
    }
    /// Runs a round of the team space alone (ADR 043: board edits and team announcements).
    /// Errors should start with [`TEAM_ERROR`] so a later successful team round clears them.
    fn team_only_round(&self, _client: &Client) -> Result<(), String> {
        Ok(())
    }
    /// Local changes not on the server yet in spaces other than [`Host::store`].
    fn pending_elsewhere(&self) -> u32 {
        0
    }
    /// Of those, the ones never sent ([`Store::unsent`]): not those waiting for rows the
    /// server lacks, which another round right away would not place either.
    fn unsent_elsewhere(&self) -> u32 {
        self.pending_elsewhere()
    }
    /// The team space's sync cursor when a team space is open.
    fn team_cursor(&self) -> Option<i64> {
        None
    }
}

#[derive(Default)]
struct Run {
    syncing: bool,
    /// The newest head the server announced since the current round started. One newer
    /// than what that round pulled makes it run again.
    announced: i64,
    /// The newest head announced for the team space since the current round started.
    announced_team: i64,
    last_sync_at: Option<i64>,
    last_error: Option<String>,
    last_report: Option<SyncReport>,
    auth: Option<AuthMode>,
    server_empty: Option<bool>,
    server_schema: Option<u32>,
    team: Option<TeamInfo>,
    server_team: Option<String>,
}

/// Sync state of one device: what the last round did, and the locks that order rounds
/// and account changes.
pub struct Engine {
    run: Mutex<Run>,
    /// Serializes account changes with network rounds and their cursor updates.
    round: Mutex<()>,
    kick: Sender<Kick>,
    /// Bumped when the account changes, so the event watcher reconnects.
    generation: AtomicU64,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn client_for(account: &SyncAccount) -> Client {
    Client::new(&account.url, account.token.clone())
}

fn pending(host: &impl Host) -> u32 {
    pending_personal(host).saturating_add(host.pending_elsewhere())
}

fn pending_personal(host: &impl Host) -> u32 {
    lock(host.store())
        .outbox(1000)
        .map(|p| u32::try_from(p.ops.len()).unwrap_or(u32::MAX))
        .unwrap_or(0)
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

impl Engine {
    /// The engine and the receiving end of its kicks, to hand to [`Engine::run`].
    pub fn new() -> (Self, Receiver<Kick>) {
        let (kick, kicks) = std::sync::mpsc::channel();
        (
            Self {
                run: Mutex::new(Run::default()),
                round: Mutex::new(()),
                kick,
                generation: AtomicU64::new(0),
            },
            kicks,
        )
    }

    /// Serializes a shell operation with sync rounds.
    pub fn lock_round(&self) -> MutexGuard<'_, ()> {
        lock(&self.round)
    }

    /// Asks for a round soon.
    pub fn kick(&self) {
        let _ = self.kick.send(Kick::Round);
    }

    /// Asks for a fast team-space round for board edits (ADR 043).
    pub fn kick_board(&self) {
        let _ = self.kick.send(Kick::Board);
    }

    /// A committed batch: sync it, unless it came from a round in progress (the round
    /// pushes its own repairs, and its pulls are not new local work).
    pub fn local_change(&self) {
        if !lock(&self.run).syncing {
            self.kick();
        }
    }

    /// A committed batch on the team space: board edits go sooner (ADR 043).
    pub fn team_change(&self, board: bool) {
        if !lock(&self.run).syncing {
            let _ = self
                .kick
                .send(if board { Kick::Board } else { Kick::Round });
        }
    }

    /// The server's newest op in a space. During a round it is only noted: the round looks
    /// again when it ends. `connected`: the stream just started, after an outage perhaps, so
    /// what was edited meanwhile goes now.
    fn announce_head(&self, team: bool, head: i64, cursor: i64, connected: bool) {
        let kick = if team { Kick::TeamHead } else { Kick::Round };
        let mut run = lock(&self.run);
        if team {
            run.announced_team = run.announced_team.max(head);
        } else {
            run.announced = run.announced.max(head);
        }
        if (connected || head > cursor) && !run.syncing {
            let _ = self.kick.send(kick);
        }
    }

    pub fn status(&self, host: &impl Host) -> SyncStatus {
        let account = host.account();
        let pending = pending(host);
        let run = lock(&self.run);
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
            server_team: run.server_team.clone(),
            server_schema: run.server_schema,
        }
    }

    /// The team this device's token belongs to on the server, for the status (ADR 033).
    pub fn set_team(&self, team: Option<TeamInfo>) {
        lock(&self.run).team = team;
    }

    fn announce(&self, host: &impl Host) {
        host.status_changed(&self.status(host));
    }

    fn save(&self, host: &impl Host, account: Option<SyncAccount>) -> EngineResult<()> {
        host.save_account(account)
            .map_err(|e| EngineError::internal(format!("cannot save settings: {e}")))?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    /// Checks the saved credentials against the server and records whether it is empty.
    fn probe(&self, account: &SyncAccount) -> EngineResult<()> {
        let page = client_for(account).pull(0, 1)?;
        lock(&self.run).server_empty = Some(page.head == 0);
        Ok(())
    }

    /// Runs rounds until one ends with nothing left to push (edits made during a round
    /// are not kicked, see [`Engine::local_change`]) and no newer ops announced while it
    /// ran (the watcher does not kick during a round), or fails. Does nothing before the
    /// device has joined. For shells without the [`Engine::run`] loop, and for a round
    /// the app waits on (the phone's background refresh).
    pub fn sync_now(&self, host: &impl Host) -> SyncStatus {
        self.run_rounds(host, true);
        self.status(host)
    }

    fn run_rounds(&self, host: &impl Host, mut whole: bool) {
        // Rounds settle in one or two; the bound keeps a host whose changes never leave
        // (a phone's team ops waiting on a teammate's rows) from syncing in a loop.
        for _ in 0..MAX_ROUNDS {
            let _round = lock(&self.round);
            let Some(account) = host.account().filter(|a| a.joined) else {
                break;
            };
            {
                let mut run = lock(&self.run);
                run.syncing = true;
                run.announced_team = 0;
                if whole {
                    run.announced = 0;
                }
            }
            if whole {
                self.announce(host);
            }
            let client = client_for(&account);
            let done = if whole {
                let result = crate::sync_with(&client, host.store(), host.files());
                let after = match &result {
                    Ok(_) => host.after_round(&client),
                    Err(_) => Ok(()),
                };
                let mut run = lock(&self.run);
                run.syncing = false;
                match result {
                    Ok(report) => {
                        run.last_sync_at = Some(now_ms());
                        run.last_error = after.err();
                        run.server_schema = None;
                        run.last_report = Some(report);
                        run.last_error.is_none()
                    }
                    Err(e) => {
                        if let crate::Error::Schema {
                            server: Some(server),
                            ..
                        } = e
                        {
                            run.server_schema = Some(server);
                        }
                        run.last_error = Some(e.to_string());
                        false
                    }
                }
            } else {
                // A teammate's edit or one for them: small and often, so it shows no
                // progress, and says something only when it fails.
                let team = host.team_only_round(&client);
                let mut run = lock(&self.run);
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
                self.announce(host);
            }
            if !done {
                break;
            }
            let (personal_left, team_left) = self.left(host);
            if !personal_left && !team_left {
                break;
            }
            whole = personal_left;
        }
    }

    /// What a round that ended left to do: local changes made during it, or announced ops
    /// it pulled too early for. (The personal space's, the team's.)
    fn left(&self, host: &impl Host) -> (bool, bool) {
        let personal_cursor = lock(host.store()).sync_cursor().unwrap_or(i64::MAX);
        let team_cursor = host.team_cursor();
        let (announced, announced_team) = {
            let run = lock(&self.run);
            (run.announced, run.announced_team)
        };
        let unsent = lock(host.store())
            .unsent(1)
            .map(|p| !p.ops.is_empty())
            .unwrap_or(false);
        let personal = unsent || announced > personal_cursor;
        let team = host.unsent_elsewhere() > 0
            || team_cursor.is_some_and(|cursor| announced_team > cursor);
        (personal, team)
    }

    /// The background loop: waits for a kick or the cycle, then syncs. Returns when the
    /// engine is dropped.
    pub fn run(&self, host: &impl Host, kicks: &Receiver<Kick>) {
        let mut wait = FIRST;
        loop {
            let whole = match kicks.recv_timeout(wait) {
                Ok(first) => gather(first, kicks),
                Err(RecvTimeoutError::Timeout) => true,
                Err(RecvTimeoutError::Disconnected) => return,
            };
            wait = match host.sync_minutes() {
                // No periodic round: only edits, announcements and the shell wake us.
                0 => Duration::from_secs(365 * 24 * 3600),
                m => Duration::from_secs(60 * u64::from(m)),
            };
            self.run_rounds(host, whole);
        }
    }

    /// Follows the server's event stream and kicks a round when it has ops this device
    /// has not pulled. Reconnects with a growing pause after failures. Never returns.
    pub fn watch(&self, host: &impl Host) {
        let mut pause = Duration::from_secs(5);
        loop {
            let Some(account) = host.account().filter(|a| a.joined) else {
                std::thread::sleep(Duration::from_secs(5));
                continue;
            };
            let generation = self.generation.load(Ordering::SeqCst);
            let mut connected = true;
            let result = client_for(&account).watch(|head| {
                if self.generation.load(Ordering::SeqCst) != generation {
                    return false;
                }
                let cursor = lock(host.store()).sync_cursor().unwrap_or(0);
                self.announce_head(false, head, cursor, std::mem::take(&mut connected));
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

    /// Follows the team space's event stream (ADR 033) while `cursor` returns the team
    /// space's sync cursor (`None`: no team space open), like [`Engine::watch`] for the
    /// personal space. Never returns.
    pub fn watch_team(&self, host: &impl Host, cursor: impl Fn() -> Option<i64>) {
        let mut pause = Duration::from_secs(5);
        loop {
            let Some(account) = host
                .account()
                .filter(|a| a.joined)
                .filter(|_| cursor().is_some())
            else {
                std::thread::sleep(Duration::from_secs(5));
                continue;
            };
            let generation = self.generation.load(Ordering::SeqCst);
            let mut connected = true;
            let result = client_for(&account).team().watch(|head| {
                if self.generation.load(Ordering::SeqCst) != generation {
                    return false;
                }
                let Some(cursor) = cursor() else {
                    return false;
                };
                self.announce_head(true, head, cursor, std::mem::take(&mut connected));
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

    /// The status, after asking the server what it needs when that is not known yet
    /// (after a restart).
    pub fn refresh(&self, host: &impl Host) -> SyncStatus {
        let _round = lock(&self.round);
        if let Some(account) = host.account()
            && lock(&self.run).auth.is_none()
        {
            match client_for(&account).info() {
                Ok(info) => {
                    {
                        let mut run = lock(&self.run);
                        run.auth = Some(info.auth);
                        run.server_team = info.team.map(|t| t.name);
                    }
                    if let Err(e) = self.probe(&account) {
                        lock(&self.run).last_error = Some(e.message);
                    }
                }
                Err(e) => lock(&self.run).last_error = Some(e.to_string()),
            }
        }
        self.status(host)
    }

    /// Saves the server address after reading its `/info` (what it needs to connect). A
    /// server that needs no auth is checked right away.
    pub fn connect(&self, host: &impl Host, url: &str) -> EngineResult<SyncStatus> {
        let _round = lock(&self.round);
        let url = normalize_url(url).map_err(EngineError::invalid)?;
        let info = Client::new(&url, None).info()?;
        let previous = host.account();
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
                .unwrap_or_else(|| host.device_name()),
            url,
        };
        *lock(&self.run) = Run {
            auth: Some(info.auth),
            server_team: info.team.map(|t| t.name),
            ..Run::default()
        };
        if info.auth == AuthMode::None || account.token.is_some() {
            self.probe(&account)?;
        }
        if previous.as_ref().is_none_or(|p| p.url != account.url) {
            lock(host.store()).restart_sync()?;
        }
        self.save(host, Some(account))?;
        self.announce(host);
        Ok(self.status(host))
    }

    /// Saves a token made on the server (`task-master-server token add`), after checking it.
    pub fn set_token(&self, host: &impl Host, token: &str) -> EngineResult<SyncStatus> {
        let _round = lock(&self.round);
        let mut account = host
            .account()
            .ok_or_else(|| EngineError::invalid("connect to a server first"))?;
        let token = token.trim().to_owned();
        if token.is_empty() {
            return Err(EngineError::invalid("paste the token"));
        }
        account.token = Some(token);
        self.probe(&account)?;
        self.save(host, Some(account))?;
        self.announce(host);
        Ok(self.status(host))
    }

    /// The server and invite of a link, checked as far as they can be without using it: a
    /// team server this app can sync with, and an invite that still opens.
    fn open_invite(&self, host: &impl Host, link: &str) -> EngineResult<(Client, InvitePreview)> {
        if host.account().is_some_and(|a| a.joined) {
            return Err(EngineError::invalid(
                "this device already syncs with a server: disconnect it first",
            ));
        }
        let (server, token) = parse_invite_link(link).ok_or_else(|| {
            EngineError::invalid(
                "this is not an invite link: it looks like https://…/join/#tmi_…, with all of \
                 what follows the #",
            )
        })?;
        let info = Client::new(&server, None).info()?;
        if info.team.is_none() {
            return Err(EngineError::invalid("this server runs no team"));
        }
        let schema = lock(host.store()).schema_version()?;
        if info.schema_version != schema {
            return Err(EngineError::invalid(format!(
                "this app is at database version {schema} and the server at {}; update the \
                 older one first, the invite keeps working",
                info.schema_version
            )));
        }
        let client = Client::new(&server, Some(token));
        let invite = client.invite_preview().map_err(invite_error)?;
        Ok((client, invite))
    }

    /// What an invite link offers (ADR 048). Uses nothing.
    pub fn preview_invite(&self, host: &impl Host, link: &str) -> EngineResult<InviteOffer> {
        let (client, invite) = self.open_invite(host, link)?;
        Ok(InviteOffer {
            server: client.base_url().to_owned(),
            invite,
            device_name: host.device_name(),
        })
    }

    /// Joins a team with an invite link (ADR 048): the server makes this device's token,
    /// kept with the server's address as if both had been typed. How the device starts
    /// (merge or replace) is then chosen as for any server ([`Engine::join`]).
    pub fn join_team(
        &self,
        host: &impl Host,
        link: &str,
        device_name: &str,
    ) -> EngineResult<SyncStatus> {
        let _round = lock(&self.round);
        // Everything that can fail goes before the invite is used: it works once.
        let (client, invite) = self.open_invite(host, link)?;
        let device_name = match device_name.trim() {
            "" => host.device_name(),
            name => name.to_owned(),
        };
        lock(host.store()).restart_sync()?;
        let issued = client.join_team(&device_name).map_err(invite_error)?;
        let account = SyncAccount {
            url: client.base_url().to_owned(),
            token: Some(issued.token),
            device_name,
            joined: false,
        };
        *lock(&self.run) = Run {
            auth: Some(AuthMode::Token),
            server_team: Some(invite.team),
            ..Run::default()
        };
        self.save(host, Some(account.clone()))?;
        // Only says whether the server holds something of theirs: signed in either way.
        if let Err(e) = self.probe(&account) {
            lock(&self.run).last_error = Some(e.message);
        }
        self.announce(host);
        Ok(self.status(host))
    }

    /// What a sign-in needs from the saved server: its address, the OpenID issuer and
    /// the client id (see [`crate::oidc`]).
    pub fn sign_in_target(&self, host: &impl Host) -> EngineResult<(String, String, String)> {
        let url = host
            .account()
            .ok_or_else(|| EngineError::invalid("connect to a server first"))?
            .url;
        let info = Client::new(&url, None).info()?;
        match (info.oidc_issuer, info.oidc_client_id) {
            (Some(issuer), Some(client_id)) => Ok((url, issuer, client_id)),
            _ => Err(EngineError::invalid(
                "this server does not use sign-in; it needs a token or none",
            )),
        }
    }

    /// Ends a sign-in started for the server at `url`: trades the provider's ID token
    /// for this device's server token and saves it.
    pub fn finish_sign_in(
        &self,
        host: &impl Host,
        url: &str,
        id_token: &str,
    ) -> EngineResult<SyncStatus> {
        let _round = lock(&self.round);
        let mut account = host.account().filter(|a| a.url == url).ok_or_else(|| {
            EngineError::invalid("the server changed during sign-in; sign in again")
        })?;
        let issued = Client::new(url, None).oidc_exchange(id_token, &account.device_name)?;
        account.token = Some(issued.token);
        self.probe(&account)?;
        self.save(host, Some(account))?;
        self.announce(host);
        Ok(self.status(host))
    }

    /// Starts syncing. `Replace` first backs up this device's data, then empties it so
    /// the server's data comes in alone.
    pub fn join(&self, host: &impl Host, mode: JoinMode) -> EngineResult<SyncStatus> {
        let _round = lock(&self.round);
        let mut account = host
            .account()
            .ok_or_else(|| EngineError::invalid("connect to a server first"))?;
        if lock(&self.run).auth != Some(AuthMode::None) && account.token.is_none() {
            return Err(EngineError::invalid("sign in or paste a token first"));
        }
        self.probe(&account)?;
        if mode == JoinMode::Replace {
            let mut store = lock(host.store());
            host.backup_before_replace(&mut store)?;
            store.clear_for_replace()?;
        }
        account.joined = true;
        self.save(host, Some(account))?;
        self.kick();
        self.announce(host);
        Ok(self.status(host))
    }

    /// Stops syncing and forgets the server and its token. Local data stays; joining
    /// again later sends everything again (the server ignores what it has).
    pub fn disconnect(&self, host: &impl Host) -> EngineResult<SyncStatus> {
        let _round = lock(&self.round);
        self.save(host, None)?;
        lock(host.store()).restart_sync()?;
        *lock(&self.run) = Run::default();
        self.announce(host);
        Ok(self.status(host))
    }

    /// Makes sure an attachment's content is on this device before it is opened. False
    /// when the server does not have it yet. Does not wait for a round in progress.
    pub fn fetch_file(&self, host: &impl Host, hash: &str) -> EngineResult<bool> {
        let account = host
            .account()
            .filter(|a| a.joined)
            .ok_or_else(|| EngineError::invalid("join a sync server first"))?;
        Ok(crate::fetch_file(
            &client_for(&account),
            host.store(),
            hash,
        )?)
    }

    /// One round the caller waits on and whose failure it handles itself; the status is
    /// left alone. Fails before the device has joined.
    pub fn sync_blocking(&self, host: &impl Host) -> EngineResult<SyncReport> {
        let _round = lock(&self.round);
        let account = host
            .account()
            .filter(|a| a.joined)
            .ok_or_else(|| EngineError::invalid("join a sync server first"))?;
        Ok(crate::sync_with(
            &client_for(&account),
            host.store(),
            host.files(),
        )?)
    }
}

/// A refused invite says why, without the HTTP around it.
fn invite_error(e: crate::Error) -> EngineError {
    match e {
        crate::Error::Http(400 | 410, message) => EngineError::invalid(message),
        e => e.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let (took, whole) = gathered(Kick::Round, &[(100, Kick::Board)]);
        assert!(took < Duration::from_secs(1) && whole, "{took:?}");
    }

    #[test]
    fn an_announcement_during_a_round_is_kept_for_its_end() {
        let (sync, kicks) = Engine::new();
        lock(&sync.run).syncing = true;
        sync.announce_head(true, 12, 10, false);
        assert!(kicks.try_recv().is_err(), "the round looks again itself");
        assert_eq!(lock(&sync.run).announced_team, 12);
        lock(&sync.run).syncing = false;
        sync.announce_head(true, 13, 13, false);
        assert!(kicks.try_recv().is_err(), "pulled already");
        sync.announce_head(true, 14, 13, false);
        assert_eq!(kicks.try_recv(), Ok(Kick::TeamHead));
        sync.announce_head(false, 3, 2, false);
        assert_eq!(kicks.try_recv(), Ok(Kick::Round));
        sync.announce_head(true, 14, 14, true);
        assert_eq!(kicks.try_recv(), Ok(Kick::TeamHead));
    }
}
