//! The sync schedule and account flow shared by every shell (ADR 015, ADR 040): the
//! desktop's worker threads and the phone both drive an [`Engine`] and supply a [`Host`]
//! for what differs between them (where the account is saved, how status reaches the UI).
//!
//! An engine is one connection: an account, and the one space it syncs (ADR 055). A shell
//! runs two, for the personal space and for the team's. Neither knows of the other, so a
//! server that is down, too old or refuses a token stops its own space only.
//!
//! A round runs about 2 seconds after local edits (several quick edits make one round),
//! when the server announces new ops, when the shell kicks (focus, "Sync now"), at start
//! and every N minutes. The app never waits on it: edits land in the local database first.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use taskmaster_core::{
    AuthMode, InvitePreview, MemberRole, SCHEMA_VERSION, Space, Store, TeamInfo, now_ms,
    parse_invite_link,
};

use crate::{Client, Files, Replica, SyncReport};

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
    /// How long a quiet round may wait for it; `None`: a full round, once things settle.
    fn quiet_within(self) -> Option<Duration> {
        match self {
            Self::Round => None,
            Self::Board => Some(BOARD_SETTLE),
            Self::TeamHead => Some(Duration::ZERO),
        }
    }
}

/// Collects kicks after `first` until a round is due. Returns whether it must be a full
/// round: one of the kicks asked for it.
fn gather(first: Kick, kicks: &Receiver<Kick>) -> bool {
    let mut full = false;
    let mut settled: Option<Instant> = None;
    let mut quiet: Option<Instant> = None;
    let mut kick = first;
    loop {
        let now = Instant::now();
        match kick.quiet_within() {
            None => {
                full = true;
                settled = Some(now + SETTLE);
            }
            Some(wait) => quiet = Some(quiet.map_or(now + wait, |due| due.min(now + wait))),
        }
        let due = match (settled, quiet) {
            (Some(a), Some(b)) => a.min(b),
            (a, b) => a.or(b).unwrap_or(now),
        };
        match kicks.recv_timeout(due.saturating_duration_since(Instant::now())) {
            Ok(next) => kick = next,
            Err(_) => return full,
        }
    }
}

/// A sync server a space of this device syncs with (docs/server.md).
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
    /// (ADR 033). On the team connection it is the team whose space is open here; `None`:
    /// the app shows nothing of teams.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team: Option<TeamInfo>,
    /// The name of the team the server runs, whoever this device is there: known before
    /// it signs in, and still when it is no longer a member (ADR 048).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_team: Option<String>,
    /// Something the user should know that the next round does not undo: where edits the
    /// team never got were kept when its space closed (ADR 055).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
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
    Done(SyncReport),
    /// The server knows this token no more, or its user left the team: close the space.
    Left,
    /// This member became a viewer with edits the server will not take (ADR 048): the copy
    /// must be read again, or sync stops on them for good.
    Demoted(TeamInfo),
}

/// One sync of the open team space (`client` as for the personal one), and what must be
/// done about its outcome.
pub fn team_round(
    client: &Client,
    store: &dyn Replica,
    files: Files,
) -> Result<TeamRound, crate::Error> {
    let failed = match crate::sync_with(&client.team(), store, files) {
        Ok(report) => return Ok(TeamRound::Done(report)),
        Err(e) => e,
    };
    // What this member may do can have changed since this device last heard of it: ask.
    match &failed {
        // A refusal alone is not enough to delete the copy: a proxy in front of the server
        // answers the same while its own sign-in is broken.
        crate::Error::Unauthorized(_) => {
            if (client.info()?.team).and_then(|t| t.me).is_none() {
                return Ok(TeamRound::Left);
            }
        }
        crate::Error::Http(400, _) if store.lock_store()?.unsent_edits().unwrap_or(false) => {
            if let Ok(info) = client.info()
                && let Some(team) = info.team
                && (team.me.as_ref()).is_some_and(|me| me.role == MemberRole::Viewer)
            {
                return Ok(TeamRound::Demoted(team));
            }
        }
        _ => {}
    }
    Err(failed)
}

/// Why a round failed.
struct Failed {
    message: String,
    /// The server's database version, when that is what differs.
    schema: Option<u32>,
}

impl From<crate::Error> for Failed {
    fn from(e: crate::Error) -> Self {
        Self {
            schema: match e {
                crate::Error::Schema { server, .. } => server,
                _ => None,
            },
            message: e.to_string(),
        }
    }
}

impl From<String> for Failed {
    fn from(message: String) -> Self {
        Self {
            message,
            schema: None,
        }
    }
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

/// What a shell supplies to the engine of one connection.
pub trait Host {
    /// The space this connection syncs.
    fn space(&self) -> Space {
        Space::Personal
    }
    /// That space's store; the team's may be closed.
    fn store(&self) -> &dyn Replica;
    /// The saved account, if any.
    fn account(&self) -> Option<SyncAccount>;
    /// Saves (or forgets) the account durably.
    fn save_account(&self, account: Option<SyncAccount>) -> Result<(), String>;
    /// A token this device already has for the server at `url`, from its other connection.
    fn known_token(&self, _url: &str) -> Option<String> {
        None
    }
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
    /// Runs after each successful round, with its client.
    fn synced(&self, _client: &Client) {}
    /// Team connection: opens this device's copy of the team space as the member `info`
    /// names, or keeps what the server now says of them when it is open already.
    fn open_team(&self, _info: &TeamInfo) -> Result<(), String> {
        Err("this connection has no team space".into())
    }
    /// Team connection: closes the space and deletes this device's copy. One with edits the
    /// server never got is first saved, and where is returned; when that fails, the copy
    /// stays and so does the error.
    fn close_team(&self) -> Result<Option<String>, String> {
        Ok(None)
    }
}

#[derive(Default)]
struct Run {
    syncing: bool,
    /// The newest head the server announced since the current round started. One newer
    /// than what that round pulled makes it run again.
    announced: i64,
    last_sync_at: Option<i64>,
    last_error: Option<String>,
    last_report: Option<SyncReport>,
    auth: Option<AuthMode>,
    server_empty: Option<bool>,
    server_schema: Option<u32>,
    team: Option<TeamInfo>,
    server_team: Option<String>,
    notice: Option<String>,
}

/// Sync state of one connection: what the last round did, and the locks that order its
/// rounds and account changes.
pub struct Engine {
    run: Mutex<Run>,
    /// Serializes account changes with network rounds and their cursor updates.
    round: Mutex<()>,
    kick: Sender<Kick>,
    /// Bumped when the account changes, so the event watcher reconnects.
    generation: AtomicU64,
    /// Someone is asking the server what it needs ([`Engine::start_refresh`]).
    asking: AtomicBool,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The client of `host`'s connection: a token only ever goes to the server it came from.
fn client_for(host: &(impl Host + ?Sized), account: &SyncAccount) -> Client {
    let client = Client::new(&account.url, account.token.clone());
    match host.space() {
        Space::Personal => client,
        Space::Team => client.team(),
    }
}

/// Local changes not on the server yet; none while the space is closed.
fn pending(host: &impl Host) -> u32 {
    let Ok(store) = host.store().lock_store() else {
        return 0;
    };
    store
        .outbox(1000)
        .map(|p| u32::try_from(p.ops.len()).unwrap_or(u32::MAX))
        .unwrap_or(0)
}

/// How far the space has pulled; `None` while it is closed.
fn cursor(host: &impl Host) -> Option<i64> {
    let store = host.store().lock_store().ok()?;
    Some(store.sync_cursor().unwrap_or(0))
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
                asking: AtomicBool::new(false),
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

    /// A committed batch: sync it, unless it came from a round in progress (the round
    /// pushes its own repairs, and its pulls are not new local work).
    pub fn local_change(&self) {
        if !lock(&self.run).syncing {
            self.kick();
        }
    }

    /// A committed batch of a team board's edits: they go sooner (ADR 043).
    pub fn board_change(&self) {
        if !lock(&self.run).syncing {
            let _ = self.kick.send(Kick::Board);
        }
    }

    /// The space's newest op on the server. During a round it is only noted: the round looks
    /// again when it ends. `connected`: the stream just started, after an outage perhaps, so
    /// what was edited meanwhile goes now.
    fn announce_head(&self, space: Space, head: i64, cursor: i64, connected: bool) {
        let kick = match space {
            Space::Personal => Kick::Round,
            Space::Team => Kick::TeamHead,
        };
        let mut run = lock(&self.run);
        run.announced = run.announced.max(head);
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
            notice: run.notice.clone(),
            server_schema: run.server_schema,
        }
    }

    /// The team whose saved copy the shell opened at start, before any server was reached.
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

    /// Checks credentials against the server, in the connection's own space: the team's never
    /// asks for a personal space, which the server would then make.
    fn probe(&self, host: &impl Host, account: &SyncAccount) -> EngineResult<()> {
        let client = client_for(host, account);
        let page = client.pull(0, 1)?;
        if host.space() == Space::Personal {
            // Whether the server runs a team this token is on, to offer opening it.
            let team = client.info().ok().and_then(|info| info.team);
            let mut run = lock(&self.run);
            run.server_empty = Some(page.head == 0);
            if let Some(team) = team {
                run.server_team = Some(team.name.clone());
                run.team = team.me.is_some().then_some(team);
            }
        }
        Ok(())
    }

    /// Saves an account whose token the server took. A team's syncs from there: this device
    /// has nothing of its own to merge into it (ADR 055).
    fn save_signed_in(&self, host: &impl Host, mut account: SyncAccount) -> EngineResult<()> {
        let team = host.space() == Space::Team;
        account.joined |= team;
        self.save(host, Some(account))?;
        if team {
            self.kick();
        }
        Ok(())
    }

    /// Lets go of what ties this device's copy to its server: the sync position of the
    /// personal space, the whole copy of the team's.
    fn forget_copy(&self, host: &impl Host) -> EngineResult<Option<String>> {
        match host.space() {
            Space::Personal => {
                host.store().lock_store()?.restart_sync()?;
                Ok(None)
            }
            Space::Team => self
                .part(
                    host,
                    "Changes this device had not sent to the team were kept",
                )
                .map_err(EngineError::internal),
        }
    }

    /// Closes the team space here. When it held edits the server never got, returns what to
    /// tell the user (also kept as the status's notice): `why`, and where their copy is.
    fn part(&self, host: &impl Host, why: &str) -> Result<Option<String>, String> {
        let kept = host.close_team()?;
        let mut run = lock(&self.run);
        run.team = None;
        let notice = kept.map(|path| format!("{why}: a copy with them is in {path}"));
        if notice.is_some() {
            run.notice.clone_from(&notice);
        }
        Ok(notice)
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

    fn run_rounds(&self, host: &impl Host, mut full: bool) {
        // Rounds settle in one or two; the bound keeps a host whose changes never leave
        // (team ops waiting on a teammate's rows) from syncing in a loop.
        for _ in 0..MAX_ROUNDS {
            let _round = lock(&self.round);
            let Some(account) = host.account().filter(|a| a.joined) else {
                break;
            };
            {
                let mut run = lock(&self.run);
                run.syncing = true;
                run.announced = 0;
            }
            // A teammate's edit or one for them is small and comes often: its quiet round
            // shows no progress, and says something only when it fails or works again.
            if full {
                self.announce(host);
            }
            let result = self.round(host, &account, full);
            let (done, tell) = {
                let mut run = lock(&self.run);
                run.syncing = false;
                match result {
                    Ok(report) => {
                        let failed_before = run.last_error.take().is_some();
                        run.server_schema = None;
                        run.last_sync_at = Some(now_ms());
                        if full {
                            run.last_report = report;
                        }
                        (true, full || failed_before)
                    }
                    Err(e) => {
                        run.server_schema = e.schema;
                        run.last_error = Some(e.message);
                        (false, true)
                    }
                }
            };
            if tell {
                self.announce(host);
            }
            if !done || !self.left(host) {
                break;
            }
            full = full && host.space() == Space::Personal;
        }
    }

    /// One round of the connection's space, under the round lock. `None`: there was nothing
    /// to sync (the server has no team for this token).
    fn round(
        &self,
        host: &impl Host,
        account: &SyncAccount,
        full: bool,
    ) -> Result<Option<SyncReport>, Failed> {
        let client = client_for(host, account);
        let report = match host.space() {
            Space::Personal => Some(crate::sync_with(&client, host.store(), host.files())?),
            Space::Team => self.team_round(host, &client, account.token.is_some(), full)?,
        };
        host.synced(&client);
        Ok(report)
    }

    /// Reads what the server says of the team and this member (not in quiet rounds, once the
    /// space is open), opens or closes the space accordingly, and syncs it.
    fn team_round(
        &self,
        host: &impl Host,
        client: &Client,
        signed_in: bool,
        full: bool,
    ) -> Result<Option<SyncReport>, Failed> {
        let open = cursor(host).is_some();
        if !signed_in {
            // Without a token the server cannot say who this is, which must not pass for "no
            // longer on the team": the keychain may only be locked.
            return if open {
                Err("this device's token for the team's server is missing"
                    .to_owned()
                    .into())
            } else {
                Ok(None)
            };
        }
        if full || !open {
            let info = client.info()?;
            if !self.follow_team(host, info.team.as_ref())? {
                return Ok(None);
            }
        }
        match team_round(client, host.store(), host.files())? {
            TeamRound::Done(report) => Ok(Some(report)),
            TeamRound::Left => self.left_team(host).map(|()| None),
            TeamRound::Demoted(info) => {
                let kept = self.part(
                    host,
                    "You are now a viewer, so changes this device had not sent yet were left out",
                )?;
                self.enter(host, &info)?;
                team_round(client, host.store(), host.files())?;
                Err(kept.unwrap_or_else(|| "you are now a viewer".into()).into())
            }
        }
    }

    /// Opens the team space when the server runs one this device's token is a member of, and
    /// closes it when it does not (ADR 033). Returns whether there is a team to sync.
    fn follow_team(&self, host: &impl Host, team: Option<&TeamInfo>) -> Result<bool, Failed> {
        lock(&self.run).server_team = team.map(|t| t.name.clone());
        let Some((info, me)) = team.and_then(|t| Some((t, t.me.as_ref()?))) else {
            self.left_team(host)?;
            return Ok(false);
        };
        let author =
            (host.store().lock_store().ok()).map(|store| store.author() == Some(me.id.as_str()));
        if author == Some(false) {
            // Another member's token now: their copy is not this one's.
            self.part(host, "Changes the member before you had not sent were kept")?;
        }
        self.enter(host, info)?;
        Ok(true)
    }

    fn enter(&self, host: &impl Host, info: &TeamInfo) -> Result<(), Failed> {
        // Known before the shell tells its UI to read the space, which asks for the status.
        let before = lock(&self.run).team.replace(info.clone());
        host.open_team(info).map_err(|e| {
            lock(&self.run).team = before;
            format!("cannot open the team space: {e}")
        })?;
        Ok(())
    }

    /// The server says this device is on its team no more. Fails when that left something to
    /// tell, so it shows as what the round ended with.
    fn left_team(&self, host: &impl Host) -> Result<(), Failed> {
        let kept = self.part(
            host,
            "You are no longer on the team, and changes this device had not sent yet were \
             left out",
        )?;
        lock(&self.run).last_sync_at = Some(now_ms());
        kept.map_or(Ok(()), |notice| Err(notice.into()))
    }

    /// Whether a round that ended left something to do: local changes made during it, or
    /// announced ops it pulled too early for.
    fn left(&self, host: &impl Host) -> bool {
        let Ok(store) = host.store().lock_store() else {
            return false;
        };
        let unsent = store.unsent(1).is_ok_and(|p| !p.ops.is_empty());
        let cursor = store.sync_cursor().unwrap_or(i64::MAX);
        drop(store);
        unsent || lock(&self.run).announced > cursor
    }

    /// The background loop: waits for a kick or the cycle, then syncs. Returns when the
    /// engine is dropped.
    pub fn run(&self, host: &impl Host, kicks: &Receiver<Kick>) {
        let mut wait = FIRST;
        loop {
            let full = match kicks.recv_timeout(wait) {
                Ok(first) => gather(first, kicks),
                Err(RecvTimeoutError::Timeout) => true,
                Err(RecvTimeoutError::Disconnected) => return,
            };
            wait = match host.sync_minutes() {
                // No periodic round: only edits, announcements and the shell wake us.
                0 => Duration::from_secs(365 * 24 * 3600),
                m => Duration::from_secs(60 * u64::from(m)),
            };
            self.run_rounds(host, full);
        }
    }

    /// Follows the space's event stream while there is one to follow (a team space that is
    /// open), and kicks a round when it has ops this device has not pulled. Reconnects with a
    /// growing pause after failures. Never returns.
    pub fn watch(&self, host: &impl Host) {
        let mut pause = Duration::from_secs(5);
        loop {
            let Some(account) = host
                .account()
                .filter(|a| a.joined && cursor(host).is_some())
            else {
                std::thread::sleep(Duration::from_secs(5));
                continue;
            };
            let generation = self.generation.load(Ordering::SeqCst);
            let mut connected = true;
            let result = client_for(host, &account).watch(|head| {
                if self.generation.load(Ordering::SeqCst) != generation {
                    return false;
                }
                let Some(cursor) = cursor(host) else {
                    return false;
                };
                let connected = std::mem::take(&mut connected);
                self.announce_head(host.space(), head, cursor, connected);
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

    /// For a caller that must not wait on the network: whether it should have
    /// [`Engine::refresh`] run elsewhere. True once until that ends, so a server that is down
    /// does not collect threads asking it.
    pub fn start_refresh(&self, host: &impl Host) -> bool {
        host.account().is_some()
            && lock(&self.run).auth.is_none()
            && !self.asking.swap(true, Ordering::SeqCst)
    }

    /// The status, after asking the server what it needs when that is not known yet
    /// (after a restart).
    pub fn refresh(&self, host: &impl Host) -> SyncStatus {
        let _round = lock(&self.round);
        if let Some(account) = host.account()
            && lock(&self.run).auth.is_none()
        {
            match client_for(host, &account).info() {
                Ok(info) => {
                    let open = account.token.is_some() || info.auth == AuthMode::None;
                    {
                        let mut run = lock(&self.run);
                        run.auth = Some(info.auth);
                        run.server_team = info.team.map(|t| t.name);
                    }
                    if open && let Err(e) = self.probe(host, &account) {
                        lock(&self.run).last_error = Some(e.message);
                    }
                }
                Err(e) => lock(&self.run).last_error = Some(e.to_string()),
            }
        }
        self.asking.store(false, Ordering::SeqCst);
        self.status(host)
    }

    /// Saves the server address after reading its `/info` (what it needs to connect). A
    /// server that needs no auth, or one this device has a token for already, is checked
    /// right away.
    pub fn connect(&self, host: &impl Host, url: &str) -> EngineResult<SyncStatus> {
        let _round = lock(&self.round);
        let url = normalize_url(url).map_err(EngineError::invalid)?;
        let info = Client::new(&url, None).info()?;
        if host.space() == Space::Team && info.team.is_none() {
            return Err(EngineError::invalid(
                "this server runs no team: a server of your own goes in Settings → Sync",
            ));
        }
        let previous = host.account();
        // Same server: keep the token and the join choice.
        let same = previous.as_ref().filter(|p| p.url == url);
        let mut account = SyncAccount {
            token: same.and_then(|p| p.token.clone()),
            joined: same.is_some_and(|p| p.joined),
            device_name: previous
                .as_ref()
                .map(|p| p.device_name.clone())
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| host.device_name()),
            url,
        };
        let moved = same.is_none();
        *lock(&self.run) = Run {
            auth: Some(info.auth),
            server_team: info.team.map(|t| t.name),
            ..Run::default()
        };
        if account.token.is_some() || info.auth == AuthMode::None {
            self.probe(host, &account)?;
        } else if let Some(token) = host.known_token(&account.url) {
            // The other connection's: a refusal here only means signing in as usual.
            account.token = Some(token);
            if self.probe(host, &account).is_err() {
                account.token = None;
            }
        }
        if moved {
            self.forget_copy(host)?;
        }
        if account.token.is_some() {
            self.save_signed_in(host, account)?;
        } else {
            self.save(host, Some(account))?;
        }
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
        self.probe(host, &account)?;
        self.save_signed_in(host, account)?;
        self.announce(host);
        Ok(self.status(host))
    }

    /// The server and invite of a link, checked as far as they can be without using it: a
    /// team server this app can sync with, and an invite that still opens.
    fn open_invite(&self, host: &impl Host, link: &str) -> EngineResult<(Client, InvitePreview)> {
        if host.account().is_some_and(|a| a.joined) {
            return Err(EngineError::invalid(
                "this device is set up with a team already: leave it or disconnect it first",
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
        if info.schema_version != SCHEMA_VERSION {
            let behind = crate::behind(&server, SCHEMA_VERSION, info.schema_version);
            return Err(EngineError::invalid(format!(
                "{behind}. The invite keeps working"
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
    /// kept with the server's address as if both had been typed, and the team space syncs.
    /// Nothing of the personal space is touched or sent there.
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
        let notice = self.forget_copy(host)?;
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
            notice,
            ..Run::default()
        };
        self.save_signed_in(host, account)?;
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
        self.probe(host, &account)?;
        self.save_signed_in(host, account)?;
        self.announce(host);
        Ok(self.status(host))
    }

    /// Starts syncing the personal space. `Replace` first backs up this device's data, then empties it so
    /// the server's data comes in alone.
    pub fn join(&self, host: &impl Host, mode: JoinMode) -> EngineResult<SyncStatus> {
        let _round = lock(&self.round);
        if host.space() == Space::Team {
            return Err(EngineError::invalid("a team has nothing to merge"));
        }
        let mut account = host
            .account()
            .ok_or_else(|| EngineError::invalid("connect to a server first"))?;
        if lock(&self.run).auth != Some(AuthMode::None) && account.token.is_none() {
            return Err(EngineError::invalid("sign in or paste a token first"));
        }
        self.probe(host, &account)?;
        if mode == JoinMode::Replace {
            let mut store = host.store().lock_store()?;
            host.backup_before_replace(&mut store)?;
            store.clear_for_replace()?;
        }
        account.joined = true;
        self.save(host, Some(account))?;
        self.kick();
        self.announce(host);
        Ok(self.status(host))
    }

    /// Stops syncing and forgets the server and its token. The personal space's data stays:
    /// joining again later sends everything again (the server ignores what it has). The
    /// team's copy goes, once what the server never got is kept.
    pub fn disconnect(&self, host: &impl Host) -> EngineResult<SyncStatus> {
        // Held throughout: a round in between would open the team space again.
        let _round = lock(&self.round);
        // Where edits were kept when the space closed earlier (removed from the team) is
        // still worth knowing after this.
        let before = lock(&self.run).notice.take();
        let notice = self.forget_copy(host)?.or(before);
        self.save(host, None)?;
        *lock(&self.run) = Run {
            notice,
            ..Run::default()
        };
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
            &client_for(host, &account),
            host.store(),
            hash,
        )?)
    }

    /// One round the caller waits on and whose failure it handles itself; the status is
    /// left alone. Fails before the device has joined.
    pub fn sync_blocking(&self, host: &impl Host) -> EngineResult<()> {
        let _round = lock(&self.round);
        let account = host
            .account()
            .filter(|a| a.joined)
            .ok_or_else(|| EngineError::invalid("join a sync server first"))?;
        match self.round(host, &account, true) {
            Ok(_) => Ok(()),
            // The user can do something about it: update one side.
            Err(e) if e.schema.is_some() => Err(EngineError::invalid(e.message)),
            Err(e) => Err(EngineError::internal(e.message)),
        }
    }
}

/// Takes this person off their team on its server (ADR 048), which signs out every device of
/// theirs, after sending what was written last when it can. The shell then disconnects the
/// team's connection, and the personal one too when this returns true: one's own tasks synced
/// with the same server, whose token is gone (ADR 055).
pub fn leave_team<T: Host, P: Host>(
    (team, on_team): (&Engine, &T),
    (own, personal): (&Engine, &P),
) -> EngineResult<bool> {
    let account = (on_team.account().filter(|a| a.joined))
        .ok_or_else(|| EngineError::invalid("this app is not connected to a team"))?;
    let shared = (personal.account()).filter(|mine| mine.joined && mine.url == account.url);
    team.sync_now(on_team);
    if shared.is_some() {
        own.sync_now(personal);
    }
    let left = Client::new(&account.url, account.token.clone()).leave_team();
    left.map_err(|e| match e {
        crate::Error::Http(404 | 405, message) if message.is_empty() => {
            EngineError::invalid("the server is older than this app: update it to leave the team")
        }
        crate::Error::Http(400 | 404 | 410, message) | crate::Error::Unauthorized(message) => {
            EngineError::invalid(message)
        }
        e => e.into(),
    })?;
    // Another token there is this person's too, unless whoever runs the server made it for its
    // own space.
    Ok(shared.is_some_and(|mine| {
        mine.token == account.token
            || matches!(
                Client::new(&mine.url, mine.token).pull(0, 1),
                Err(crate::Error::Unauthorized(_))
            )
    }))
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
        let full = gather(first, &rx);
        (start.elapsed(), full)
    }

    #[test]
    fn a_teammates_edit_is_pulled_at_once() {
        let (took, full) = gathered(Kick::TeamHead, &[]);
        assert!(took < Duration::from_millis(100) && !full, "{took:?}");
    }

    #[test]
    fn board_edits_go_soon_however_long_they_go_on() {
        let drawing = [(100, Kick::Board); 20];
        let (took, full) = gathered(Kick::Board, &drawing);
        assert!(
            took >= BOARD_SETTLE && took < Duration::from_secs(1),
            "{took:?}"
        );
        assert!(!full, "it stays quiet");
        let (took, full) = gathered(Kick::Board, &[(50, Kick::TeamHead)]);
        assert!(took < BOARD_SETTLE && !full, "{took:?}");
    }

    #[test]
    fn other_edits_settle_first() {
        let (took, full) = gathered(Kick::Round, &[(500, Kick::Round)]);
        assert!(
            took >= SETTLE + Duration::from_millis(500) && full,
            "{took:?}"
        );
        let (took, full) = gathered(Kick::Round, &[(100, Kick::Board)]);
        assert!(took < Duration::from_secs(1) && full, "{took:?}");
    }

    #[test]
    fn an_announcement_during_a_round_is_kept_for_its_end() {
        let (sync, kicks) = Engine::new();
        lock(&sync.run).syncing = true;
        sync.announce_head(Space::Team, 12, 10, false);
        assert!(kicks.try_recv().is_err(), "the round looks again itself");
        assert_eq!(lock(&sync.run).announced, 12);
        lock(&sync.run).syncing = false;
        sync.announce_head(Space::Team, 13, 13, false);
        assert!(kicks.try_recv().is_err(), "pulled already");
        sync.announce_head(Space::Team, 14, 13, false);
        assert_eq!(kicks.try_recv(), Ok(Kick::TeamHead));
        sync.announce_head(Space::Team, 14, 14, true);
        assert_eq!(kicks.try_recv(), Ok(Kick::TeamHead));
        sync.announce_head(Space::Personal, 15, 14, false);
        assert_eq!(kicks.try_recv(), Ok(Kick::Round));
    }
}
