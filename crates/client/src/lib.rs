//! Blocking client for the task-master sync server (docs/adr/015-sync-server.md).
//!
//! [`Client`] wraps the HTTP endpoints; [`sync`] runs one full round for a local
//! [`Store`]: correct the clock, upload new attachment content, push the outbox, pull
//! what is new, push the repairs that produced, download missing attachment content.
//! Purges (Settings → Files, ADR 023) go out after the push, and content purged on other
//! devices is dropped after the pull.
//! The store is locked only between network calls, so the app keeps writing meanwhile.

pub mod caldav;
pub mod engine;
pub mod google;
pub mod ical;
pub mod jira;
pub mod oidc;

use std::fmt;
use std::io::{BufRead, BufReader};
use std::ops::DerefMut;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use serde::Serialize;
use serde::de::DeserializeOwned;
use taskmaster_core::{
    BlobList, InvitePreview, IssuedShareLink, IssuedTeamInvite, IssuedToken, LiveFrames, LivePeer,
    LivePost, MAX_ATTACHMENT_BYTES, NewShareLink, NewTeamInvite, OidcExchange, PullPage,
    PushRequest, PushResult, ServerInfo, ShareLink, Store, TeamInvite, TeamJoin, TeamPerson,
    TeamPersonChange, now_ms,
};

/// Ops per push or pull request.
pub const PAGE: u32 = 500;
/// Below this, a clock difference is network noise and left alone.
const CLOCK_NOISE_MS: i64 = 1_000;
/// The event stream is reopened at least this often, so a connection that died silently
/// is noticed.
const STREAM_LIFETIME: Duration = Duration::from_secs(10 * 60);

/// A live frame that takes longer is not worth having.
const LIVE_SEND: Duration = Duration::from_secs(4);

/// The starting point of every HTTP agent on the device: certificates are checked
/// against the operating system's trust store, not a list built into the binary, so a
/// company root installed on the machine (a TLS-inspecting proxy) is trusted as the
/// browser trusts it (docs/adr/050-system-trust-store.md).
///
/// Android is the exception: the platform verifier needs the app's JVM context handed to
/// it over JNI first, so there the agent checks against the list built into the binary
/// (docs/adr/053-android-app.md).
pub fn http_config() -> ureq::config::ConfigBuilder<ureq::typestate::AgentScope> {
    use ureq::tls::{RootCerts, TlsConfig};
    let roots = if cfg!(target_os = "android") {
        RootCerts::WebPki
    } else {
        RootCerts::PlatformVerifier
    };
    ureq::Agent::config_builder().tls_config(TlsConfig::builder().root_certs(roots).build())
}

/// What the stream of a team board's live layer says ([`Client::watch_live`]).
#[derive(Debug, Clone, PartialEq)]
pub enum LiveEvent {
    /// Who is on the board now, this device included.
    Roster(Vec<LivePeer>),
    Frames(LiveFrames),
    /// The connection is still there.
    Alive,
}

#[derive(Debug)]
pub enum Error {
    /// The server could not be reached (offline, wrong address, TLS).
    Unreachable(String),
    /// The server refused the credentials (none, wrong, revoked or wrong scope).
    Unauthorized(String),
    /// Client and server run different database schemas: update the older one. `server`
    /// is the server's version when it is known (from its info), to tell which is older.
    Schema {
        message: String,
        server: Option<u32>,
    },
    /// Any other HTTP error status, with the server's message.
    Http(u16, String),
    /// The server answered something this client cannot read.
    Protocol(String),
    /// The local store failed.
    Core(taskmaster_core::Error),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unreachable(m) => write!(f, "server unreachable: {m}"),
            Self::Unauthorized(m) if m.is_empty() => write!(f, "not authorized"),
            Self::Unauthorized(m) => write!(f, "not authorized: {m}"),
            Self::Schema { message, .. } => write!(f, "{message}"),
            Self::Http(code, m) => write!(f, "the server answered HTTP {code}: {m}"),
            Self::Protocol(m) => write!(f, "unexpected answer from the server: {m}"),
            Self::Core(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<taskmaster_core::Error> for Error {
    fn from(e: taskmaster_core::Error) -> Self {
        Self::Core(e)
    }
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

type Response = ureq::http::Response<ureq::Body>;

/// A connection to one server. Cheap to clone.
#[derive(Clone)]
pub struct Client {
    base: String,
    /// Prepended to a space's routes (sync, blobs, events): "" for the personal space,
    /// "/team" for the team's (ADR 033).
    space: &'static str,
    token: Option<String>,
    agent: ureq::Agent,
    stream: ureq::Agent,
    live: ureq::Agent,
}

impl Client {
    /// `base_url` like `https://tasks.example.org` (a trailing slash is ignored).
    pub fn new(base_url: &str, token: Option<String>) -> Self {
        let agent = http_config()
            .http_status_as_error(false)
            .timeout_connect(Some(Duration::from_secs(10)))
            .timeout_global(Some(Duration::from_secs(120)))
            .build()
            .into();
        let stream = http_config()
            .http_status_as_error(false)
            .timeout_connect(Some(Duration::from_secs(10)))
            .timeout_global(Some(STREAM_LIFETIME))
            .build()
            .into();
        let live = http_config()
            .http_status_as_error(false)
            .timeout_global(Some(LIVE_SEND))
            .build()
            .into();
        Self {
            base: base_url.trim().trim_end_matches('/').to_owned(),
            space: "",
            token: token.filter(|t| !t.is_empty()),
            agent,
            stream,
            live,
        }
    }

    pub fn base_url(&self) -> &str {
        &self.base
    }

    /// The same server and token, syncing the team space (ADR 033): `/team/sync/…`,
    /// `/team/blobs/…`, `/team/events`.
    pub fn team(&self) -> Self {
        Self {
            space: "/team",
            ..self.clone()
        }
    }

    /// Whether this client syncs the team space.
    pub fn is_team(&self) -> bool {
        !self.space.is_empty()
    }

    /// A route of this client's space.
    fn in_space(&self, path: &str) -> String {
        format!("{}{path}", self.space)
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }

    fn auth<B>(&self, req: ureq::RequestBuilder<B>) -> ureq::RequestBuilder<B> {
        match &self.token {
            Some(token) => req.header("authorization", format!("Bearer {token}")),
            None => req,
        }
    }

    /// Turns transport failures and error statuses into [`Error`]s.
    fn check(&self, result: Result<Response, ureq::Error>) -> Result<Response> {
        let mut resp = result.map_err(|e| Error::Unreachable(format!("{}: {e}", self.base)))?;
        let status = resp.status().as_u16();
        if (200..300).contains(&status) {
            return Ok(resp);
        }
        let text = resp.body_mut().read_to_string().unwrap_or_default();
        // Servers answer `{"error": "..."}`; anything else is shown as is.
        let message = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_owned))
            .unwrap_or(text);
        Err(match status {
            401 | 403 => Error::Unauthorized(message),
            409 => Error::Schema {
                message,
                server: None,
            },
            _ => Error::Http(status, message),
        })
    }

    fn read_json<T: DeserializeOwned>(mut resp: Response) -> Result<T> {
        let text = resp
            .body_mut()
            .with_config()
            .limit(64 * 1024 * 1024)
            .read_to_string()
            .map_err(|e| Error::Protocol(e.to_string()))?;
        serde_json::from_str(&text).map_err(|e| Error::Protocol(e.to_string()))
    }

    fn get_json<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        let resp = self.check(self.auth(self.agent.get(self.url(path))).call())?;
        Self::read_json(resp)
    }

    fn post_json<T: DeserializeOwned>(&self, path: &str, body: &impl Serialize) -> Result<T> {
        let body = serde_json::to_vec(body).map_err(|e| Error::Protocol(e.to_string()))?;
        let req = self
            .auth(self.agent.post(self.url(path)))
            .header("content-type", "application/json");
        Self::read_json(self.check(req.send(&body[..]))?)
    }

    /// `GET /info`: auth mode, schema and server time. Needs no credentials.
    pub fn info(&self) -> Result<ServerInfo> {
        self.get_json("/info")
    }

    pub fn push(&self, request: &PushRequest) -> Result<PushResult> {
        self.post_json(&self.in_space("/sync/push"), request)
    }

    pub fn pull(&self, after: i64, limit: u32) -> Result<PullPage> {
        self.get_json(&self.in_space(&format!("/sync/pull?after={after}&limit={limit}")))
    }

    /// Whether the server holds attachment content with this hash.
    pub fn has_blob(&self, hash: &str) -> Result<bool> {
        let req = self.auth(
            self.agent
                .head(self.url(&self.in_space(&format!("/blobs/{hash}")))),
        );
        let resp = req
            .call()
            .map_err(|e| Error::Unreachable(format!("{}: {e}", self.base)))?;
        match resp.status().as_u16() {
            404 => Ok(false),
            _ => self.check(Ok(resp)).map(|_| true),
        }
    }

    pub fn put_blob(&self, hash: &str, bytes: &[u8]) -> Result<()> {
        let req = self
            .auth(
                self.agent
                    .put(self.url(&self.in_space(&format!("/blobs/{hash}")))),
            )
            .header("content-type", "application/octet-stream");
        self.check(req.send(bytes)).map(|_| ())
    }

    pub fn get_blob(&self, hash: &str) -> Result<Vec<u8>> {
        let mut resp = self.check(
            self.auth(
                self.agent
                    .get(self.url(&self.in_space(&format!("/blobs/{hash}")))),
            )
            .call(),
        )?;
        resp.body_mut()
            .with_config()
            .limit(u64::try_from(MAX_ATTACHMENT_BYTES).unwrap_or(u64::MAX))
            .read_to_vec()
            .map_err(|e| Error::Protocol(e.to_string()))
    }

    /// `GET /blobs`: the content the server holds and the purged hashes. `None` from a
    /// server older than purging (ADR 023).
    pub fn list_blobs(&self) -> Result<Option<BlobList>> {
        match self.get_json(&self.in_space("/blobs")) {
            Ok(list) => Ok(Some(list)),
            Err(Error::Http(404 | 405, _)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// `DELETE /blobs/{hash}`. `false` when the server kept it: a live attachment there
    /// still uses it, or the server is older than purging.
    pub fn delete_blob(&self, hash: &str) -> Result<bool> {
        let req = self.auth(
            self.agent
                .delete(self.url(&self.in_space(&format!("/blobs/{hash}")))),
        );
        let resp = req
            .call()
            .map_err(|e| Error::Unreachable(format!("{}: {e}", self.base)))?;
        match resp.status().as_u16() {
            404 | 405 | 409 => Ok(false),
            _ => self.check(Ok(resp)).map(|_| true),
        }
    }

    /// Trades an ID token from the server's OpenID provider for a device token.
    pub fn oidc_exchange(&self, id_token: &str, device_name: &str) -> Result<IssuedToken> {
        self.post_json(
            "/auth/oidc",
            &OidcExchange {
                id_token: id_token.to_owned(),
                device_name: device_name.to_owned(),
            },
        )
    }

    /// The board share links this device's token reaches (ADR 046), newest first; with
    /// `board_id`, that board's only.
    pub fn share_links(&self, board_id: Option<&str>) -> Result<Vec<ShareLink>> {
        match board_id {
            Some(id) => self.get_json(&format!("/share/links?board_id={id}")),
            None => self.get_json("/share/links"),
        }
    }

    /// Makes a share link; its token comes back this once.
    pub fn create_share_link(&self, new: &NewShareLink) -> Result<IssuedShareLink> {
        self.post_json("/share/links", new)
    }

    /// `PUT /team/members/me/picture` (ADR 047): sets the signed-in member's picture to
    /// `bytes` (a WebP, PNG or JPEG of at most 64 KB). The member op and the file reach this
    /// device with the next sync of the team space.
    pub fn set_member_picture(&self, bytes: &[u8]) -> Result<taskmaster_core::Member> {
        let req = self
            .auth(self.agent.put(self.url("/team/members/me/picture")))
            .header("content-type", "application/octet-stream");
        Self::read_json(self.check(req.send(bytes))?)
    }

    /// `DELETE /team/members/me/picture`: the member shows their initials again.
    pub fn remove_member_picture(&self) -> Result<taskmaster_core::Member> {
        let req = self.auth(self.agent.delete(self.url("/team/members/me/picture")));
        Self::read_json(self.check(req.call())?)
    }

    /// Revokes a share link: it stops opening at once, and open pages stop following.
    pub fn revoke_share_link(&self, id: &str) -> Result<()> {
        let req = self.auth(self.agent.delete(self.url(&format!("/share/links/{id}"))));
        self.check(req.call()).map(|_| ())
    }

    /// The people of the team with their roles and devices, for an admin (ADR 048).
    pub fn team_people(&self) -> Result<Vec<TeamPerson>> {
        self.get_json("/team/admin/members")
    }

    /// `/team/admin/members/{id}`, then `more` as path segments (names are encoded).
    fn person_url(&self, id: &str, more: &[&str]) -> Result<String> {
        let mut url = url::Url::parse(&self.url("/team/admin/members"))
            .map_err(|e| Error::Protocol(e.to_string()))?;
        url.path_segments_mut()
            .map_err(|()| Error::Protocol("the server's address has no path".into()))?
            .push(id)
            .extend(more);
        Ok(url.into())
    }

    /// Changes someone's name or role.
    pub fn change_person(&self, id: &str, change: &TeamPersonChange) -> Result<TeamPerson> {
        let body = serde_json::to_vec(change).map_err(|e| Error::Protocol(e.to_string()))?;
        let req = self
            .auth(self.agent.patch(self.person_url(id, &[])?))
            .header("content-type", "application/json");
        Self::read_json(self.check(req.send(&body[..]))?)
    }

    /// Takes someone out of the team: their devices are signed out.
    pub fn remove_person(&self, id: &str) -> Result<()> {
        let req = self.auth(self.agent.delete(self.person_url(id, &[])?));
        self.check(req.call()).map(|_| ())
    }

    /// Takes the signed-in member out of the team, on every device of theirs.
    pub fn leave_team(&self) -> Result<()> {
        let req = self.auth(self.agent.delete(self.url("/team/members/me")));
        self.check(req.call()).map(|_| ())
    }

    /// Signs one of someone's devices out.
    pub fn revoke_device(&self, id: &str, name: &str) -> Result<()> {
        let req = self.auth(self.agent.delete(self.person_url(id, &["devices", name])?));
        self.check(req.call()).map(|_| ())
    }

    /// Invites nobody used yet, newest first.
    pub fn team_invites(&self) -> Result<Vec<TeamInvite>> {
        self.get_json("/team/admin/invites")
    }

    /// Makes an invite; its token comes back this once.
    pub fn create_invite(&self, new: &NewTeamInvite) -> Result<IssuedTeamInvite> {
        self.post_json("/team/admin/invites", new)
    }

    pub fn revoke_invite(&self, id: &str) -> Result<()> {
        let path = format!("/team/admin/invites/{id}");
        let req = self.auth(self.agent.delete(self.url(&path)));
        self.check(req.call()).map(|_| ())
    }

    /// A one-hour link that adds another device of the signed-in member.
    pub fn invite_device(&self) -> Result<IssuedTeamInvite> {
        self.post_json("/team/devices/invite", &())
    }

    /// What an invite offers. This client's token is the invite's.
    pub fn invite_preview(&self) -> Result<InvitePreview> {
        self.get_json("/team/invite")
    }

    /// Uses an invite, which works once, for a device token. This client's token is the
    /// invite's.
    pub fn join_team(&self, device_name: &str) -> Result<IssuedToken> {
        self.post_json(
            "/team/join",
            &TeamJoin {
                device_name: device_name.to_owned(),
            },
        )
    }

    pub fn calendar_status(&self) -> Result<taskmaster_core::calendar::RunnerStatus> {
        self.get_json("/calendar/status")
    }

    pub fn calendar_runner(
        &self,
        request: &taskmaster_core::calendar::RunnerRequest,
    ) -> Result<taskmaster_core::calendar::RunnerTransfer> {
        self.post_json("/calendar/runner", request)
    }

    pub fn calendar_disconnect(&self) -> Result<taskmaster_core::calendar::RunnerStatus> {
        self.post_json("/calendar/disconnect", &())
    }

    pub fn calendar_add_ics(
        &self,
        input: &taskmaster_core::calendar::IcsFeedInput,
    ) -> Result<taskmaster_core::calendar::RunnerStatus> {
        self.post_json("/calendar/ics", input)
    }

    pub fn calendar_update_ics(
        &self,
        id: &str,
        update: &taskmaster_core::calendar::IcsFeedUpdate,
    ) -> Result<taskmaster_core::calendar::RunnerStatus> {
        let body = serde_json::to_vec(update).map_err(|e| Error::Protocol(e.to_string()))?;
        let req = self
            .auth(self.agent.patch(self.url(&format!("/calendar/ics/{id}"))))
            .header("content-type", "application/json");
        Self::read_json(self.check(req.send(&body[..]))?)
    }

    pub fn calendar_remove_ics(&self, id: &str) -> Result<taskmaster_core::calendar::RunnerStatus> {
        let req = self.auth(self.agent.delete(self.url(&format!("/calendar/ics/{id}"))));
        Self::read_json(self.check(req.call())?)
    }

    pub fn calendar_feeds(&self) -> Result<Vec<taskmaster_core::calendar::CalendarFeedLink>> {
        self.get_json("/calendar/feeds")
    }

    pub fn create_calendar_feed(
        &self,
        new: &taskmaster_core::calendar::NewCalendarFeedLink,
    ) -> Result<taskmaster_core::calendar::IssuedCalendarFeedLink> {
        self.post_json("/calendar/feeds", new)
    }

    pub fn revoke_calendar_feed(&self, id: &str) -> Result<()> {
        let req = self.auth(
            self.agent
                .delete(self.url(&format!("/calendar/feeds/{id}"))),
        );
        self.check(req.call()).map(|_| ())
    }

    pub fn calendar_lease(&self, device_id: &str, release: bool) -> Result<bool> {
        self.post_json(
            "/calendar/lease",
            &taskmaster_core::calendar::CalendarLease {
                device_id: device_id.into(),
                release,
            },
        )
    }

    pub fn calendar_sync(&self) -> Result<taskmaster_core::calendar::RunnerStatus> {
        self.post_json("/calendar/sync", &())
    }

    pub fn calendar_shown(
        &self,
        calendar_id: &str,
        shown: bool,
    ) -> Result<taskmaster_core::calendar::RunnerStatus> {
        self.post_json(
            "/calendar/shown",
            &taskmaster_core::calendar::CalendarShown {
                calendar_id: calendar_id.into(),
                shown,
            },
        )
    }

    pub fn calendar_events(
        &self,
        range: &taskmaster_core::calendar::EventRange,
    ) -> Result<Vec<taskmaster_core::calendar::CalendarEvent>> {
        let mut url = url::Url::parse(&self.url("/calendar/events"))
            .map_err(|e| Error::Protocol(e.to_string()))?;
        url.query_pairs_mut()
            .append_pair("from", &range.from.to_string())
            .append_pair("to", &range.to.to_string())
            .append_pair("from_date", &range.from_date)
            .append_pair("to_date", &range.to_date);
        Self::read_json(self.check(self.auth(self.agent.get(url.as_str())).call())?)
    }

    /// Follows `GET /events`: calls `on_head` with the server's newest op `seq` when it
    /// connects and whenever it moves. Returns `Ok` when `on_head` returns `false` or the
    /// server ends the stream, and an error when the connection fails (including the
    /// periodic reconnect after [`STREAM_LIFETIME`]); callers loop with a pause.
    pub fn watch(&self, mut on_head: impl FnMut(i64) -> bool) -> Result<()> {
        let resp = self.check(
            self.auth(self.stream.get(self.url(&self.in_space("/events"))))
                .header("accept", "text/event-stream")
                .call(),
        )?;
        let reader = BufReader::new(resp.into_body().into_reader());
        for line in reader.lines() {
            let line = line.map_err(|e| Error::Unreachable(e.to_string()))?;
            if let Some(data) = line.strip_prefix("data:")
                && let Ok(head) = data.trim().parse::<i64>()
                && !on_head(head)
            {
                return Ok(());
            }
        }
        Ok(())
    }
}

impl Client {
    /// Sends frames to the others on a team board (ADR 043). Gives up soon.
    pub fn live_send(&self, board: &str, post: &LivePost) -> Result<()> {
        let body = serde_json::to_vec(post).map_err(|e| Error::Protocol(e.to_string()))?;
        let req = self
            .auth(self.live.post(self.url(&format!("/team/live/{board}"))))
            .header("content-type", "application/json");
        self.check(req.send(&body[..])).map(|_| ())
    }

    /// Joins a team board as `peer` and follows the others on it, starting with the roster.
    /// Returns like [`Client::watch`]; the board is left when the connection ends.
    pub fn watch_live(
        &self,
        board: &str,
        peer: &str,
        mut on_event: impl FnMut(LiveEvent) -> bool,
    ) -> Result<()> {
        let path = format!("/team/live/{board}/events?peer={peer}");
        let resp = self.check(
            self.auth(self.stream.get(self.url(&path)))
                .header("accept", "text/event-stream")
                .call(),
        )?;
        let reader = BufReader::new(resp.into_body().into_reader());
        let mut named = String::new();
        for line in reader.lines() {
            let line = line.map_err(|e| Error::Unreachable(e.to_string()))?;
            let event = if let Some(name) = line.strip_prefix("event:") {
                named = name.trim().to_owned();
                continue;
            } else if let Some(data) = line.strip_prefix("data:") {
                // Events of a newer server are passed over.
                let read = match named.as_str() {
                    "roster" => serde_json::from_str(data).map(LiveEvent::Roster),
                    "frames" => serde_json::from_str(data).map(LiveEvent::Frames),
                    _ => continue,
                };
                read.map_err(|e| Error::Protocol(e.to_string()))?
            } else if line.starts_with(':') {
                LiveEvent::Alive
            } else {
                continue;
            };
            if !on_event(event) {
                return Ok(());
            }
        }
        Ok(())
    }
}

/// What one [`sync`] round did.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct SyncReport {
    /// Local ops sent.
    pub pushed: u32,
    /// Other replicas' ops applied here.
    pub pulled: u32,
    /// Repair ops written here after the pull (pushed in the same round).
    pub repairs: u32,
    pub files_up: u32,
    pub files_down: u32,
    /// Purges from this device the server accepted.
    pub files_purged: u32,
    /// Local copies dropped because another device purged them.
    pub files_dropped: u32,
    /// Applied to this device's clock: the server's time minus ours.
    pub clock_offset_ms: i64,
    /// The server's newest op `seq`.
    pub head: i64,
    /// The server had less than this device last saw, or other ops where it last pulled
    /// (restored from a backup, or a new server): this device sent all its ops again.
    pub server_reset: bool,
    /// Local ops the server could not place yet: they change rows it lacks (a teammate's,
    /// lost in a restore, until their device sends them again). Sent again each round;
    /// nothing else waits on them.
    pub waiting: u32,
}

/// A store a sync round locks for each step: a `Mutex<Store>`, or one space of an app's
/// spaces (ADR 033), which may be closed while a round runs.
pub trait Replica {
    fn lock_store(&self) -> Result<Box<dyn DerefMut<Target = Store> + '_>>;
}

impl Replica for Mutex<Store> {
    fn lock_store(&self) -> Result<Box<dyn DerefMut<Target = Store> + '_>> {
        Ok(Box::new(
            self.lock().unwrap_or_else(PoisonError::into_inner),
        ))
    }
}

/// A space that may close while a round runs (a team space the user left, ADR 033): each
/// step then fails instead of writing to a store that is gone.
impl Replica for Mutex<Option<Store>> {
    fn lock_store(&self) -> Result<Box<dyn DerefMut<Target = Store> + '_>> {
        let guard = self.lock().unwrap_or_else(PoisonError::into_inner);
        if guard.is_none() {
            return Err(Error::Protocol("the team space was closed".into()));
        }
        Ok(Box::new(OpenSpace(guard)))
    }
}

struct OpenSpace<'a>(std::sync::MutexGuard<'a, Option<Store>>);

impl std::ops::Deref for OpenSpace<'_> {
    type Target = Store;
    fn deref(&self) -> &Store {
        self.0.as_ref().expect("checked when locked")
    }
}

impl DerefMut for OpenSpace<'_> {
    fn deref_mut(&mut self) -> &mut Store {
        self.0.as_mut().expect("checked when locked")
    }
}

fn lock(store: &dyn Replica) -> Result<Box<dyn DerefMut<Target = Store> + '_>> {
    store.lock_store()
}

/// Says which of this app and the server at `url` is behind, when their database versions
/// differ: with two servers, run by different people, "the older one" tells nobody much.
fn behind(url: &str, app: u32, server: u32) -> String {
    let host = url.split_once("://").map_or(url, |(_, host)| host);
    if server < app {
        format!(
            "{host} is behind this app (database version {server}, the app's is {app}): whoever \
             runs it has to update it"
        )
    } else {
        format!(
            "this app is behind {host} (database version {app}, the server's is {server}): \
             update the app"
        )
    }
}

/// One full sync round. Safe to repeat: everything is idempotent on the server.
pub fn sync(client: &Client, store: &dyn Replica) -> Result<SyncReport> {
    sync_with(client, store, Files::All)
}

/// Which attachment content a round downloads. Uploads always happen.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Files {
    /// Everything this device lacks (the desktop).
    #[default]
    All,
    /// Nothing: content is fetched when opened, with [`fetch_file`] (the phone, ADR 040).
    OnDemand,
}

/// [`sync`], choosing what happens to attachment content.
pub fn sync_with(client: &Client, store: &dyn Replica, files: Files) -> Result<SyncReport> {
    let mut report = SyncReport::default();

    let before = now_ms();
    let info = client.info()?;
    let after = now_ms();
    let offset = info.server_time - (before + after) / 2;
    report.clock_offset_ms = if offset.abs() < CLOCK_NOISE_MS {
        0
    } else {
        offset
    };
    lock(store)?.set_clock_offset(report.clock_offset_ms);

    let schema = lock(store)?.schema_version()?;
    if info.schema_version != schema {
        return Err(Error::Schema {
            message: behind(client.base_url(), schema, info.schema_version),
            server: Some(info.schema_version),
        });
    }

    // A server behind what this device already pulled lost data: send everything again.
    // So did one holding another op where this device last pulled: restored, then caught
    // up past it with other devices' ops.
    let cursor = lock(store)?.sync_cursor()?;
    if cursor > 0 {
        let probe = client.pull(cursor, 1)?;
        let known = lock(store)?.sync_cursor_op()?;
        let replaced =
            matches!((&probe.at_cursor, &known), (Some(there), Some(here)) if there != here);
        if probe.head < cursor || replaced {
            lock(store)?.restart_sync()?;
            report.server_reset = true;
        }
    }

    push_all(client, store, schema, &mut report)?;
    // After the push, so the server has the attachment deletions that free the content.
    send_purges(client, store, &mut report)?;
    loop {
        let cursor = lock(store)?.sync_cursor()?;
        let page = client.pull(cursor, PAGE)?;
        report.head = page.head;
        let more = page.page.more;
        let merged = lock(store)?.apply_remote(page.page.ops, Some(page.page.last_seq))?;
        report.pulled += merged.applied;
        report.repairs += merged.repairs;
        if !more {
            break;
        }
    }
    if report.repairs > 0 {
        push_all(client, store, schema, &mut report)?;
    }
    // After the pull, so the attachment deletions that freed the content are here too.
    if let Some(list) = client.list_blobs()? {
        report.files_dropped = lock(store)?.drop_purged(&list.purged)?;
    }
    if files == Files::All {
        download_missing(client, store, &mut report)?;
    }
    Ok(report)
}

fn push_all(
    client: &Client,
    store: &dyn Replica,
    schema: u32,
    report: &mut SyncReport,
) -> Result<()> {
    // Where to send again from: before the first page with ops the server could not place.
    let mut again_after = None;
    let mut waiting = 0u32;
    let result = push_pages(
        client,
        store,
        schema,
        report,
        &mut again_after,
        &mut waiting,
    );
    if let Some(seq) = again_after {
        lock(store)?.keep_pending_after(seq)?;
    }
    report.waiting = waiting;
    result
}

fn push_pages(
    client: &Client,
    store: &dyn Replica,
    schema: u32,
    report: &mut SyncReport,
    again_after: &mut Option<i64>,
    waiting: &mut u32,
) -> Result<()> {
    loop {
        let before = lock(store)?.pushed_seq()?;
        let page = lock(store)?.outbox(PAGE)?;
        if page.ops.is_empty() {
            return Ok(());
        }
        // Content first: the server must hold a file before an attachment names it.
        for op in &page.ops {
            if op.entity == "attachment"
                && op.kind == "create"
                && let Some(hash) = op.patch.get("hash").and_then(|h| h.as_str())
            {
                let path = lock(store)?.files().and_then(|f| f.path(hash));
                if let Ok(path) = path
                    && path.exists()
                    && !client.has_blob(hash)?
                {
                    let bytes = std::fs::read(&path)
                        .map_err(|e| Error::Core(taskmaster_core::Error::Io(e)))?;
                    client.put_blob(hash, &bytes)?;
                    report.files_up += 1;
                }
            }
        }
        let count = u32::try_from(page.ops.len()).unwrap_or(u32::MAX);
        let result = client.push(&PushRequest {
            schema_version: schema,
            ops: page.ops,
        })?;
        if result.skipped > 0 {
            again_after.get_or_insert(before);
            *waiting = waiting.saturating_add(result.skipped);
        }
        report.pushed += count.saturating_sub(result.skipped);
        report.head = result.head;
        lock(store)?.mark_pushed(page.last_seq)?;
        if !page.more {
            return Ok(());
        }
    }
}

/// Asks the server to purge what this device purged, then forgets each request.
fn send_purges(client: &Client, store: &dyn Replica, report: &mut SyncReport) -> Result<()> {
    let Ok(pending) = lock(store)?.files().and_then(|f| f.purged()) else {
        return Ok(());
    };
    for hash in pending {
        if client.delete_blob(&hash)? {
            report.files_purged += 1;
        }
        lock(store)?.files()?.unmark_purged(&hash)?;
    }
    Ok(())
}

fn download_missing(client: &Client, store: &dyn Replica, report: &mut SyncReport) -> Result<()> {
    // A store without an attachment folder (tests, some tools) has nothing to fill.
    let Ok(missing) = lock(store)?.missing_files() else {
        return Ok(());
    };
    for hash in missing {
        // Not on the server either (attached on a device that has not synced its files
        // yet): try again next round.
        if download(client, store, &hash)? {
            report.files_down += 1;
        }
    }
    Ok(())
}

/// Downloads one file into the store. False when the server does not have it.
fn download(client: &Client, store: &dyn Replica, hash: &str) -> Result<bool> {
    let bytes = match client.get_blob(hash) {
        Ok(bytes) => bytes,
        Err(Error::Http(404, _)) => return Ok(false),
        Err(e) => return Err(e),
    };
    let stored = lock(store)?.files()?.put_bytes(&bytes)?;
    if stored.hash != hash {
        return Err(Error::Protocol(format!(
            "file {hash} arrived with different content"
        )));
    }
    Ok(true)
}

/// Makes sure the content of the attachment with this hash is on this device, fetching
/// it from the server when it is not. False when the server does not have it yet (the
/// device it was attached on has not synced its files).
pub fn fetch_file(client: &Client, store: &dyn Replica, hash: &str) -> Result<bool> {
    let path = lock(store)?.files()?.path(hash)?;
    if path.exists() {
        return Ok(true);
    }
    download(client, store, hash)
}
