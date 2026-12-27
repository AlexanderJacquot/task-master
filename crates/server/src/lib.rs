//! The task-master sync server (docs/adr/015-sync-server.md, setup in docs/server.md).
//!
//! One more replica of the core with its own SQLite file. Devices push their ops and pull
//! everyone else's; a server-sent-events stream tells them when there is something new.
//! Attachment content moves by hash. The API for other software comes in M14.

pub mod auth;
pub mod backup;
pub mod calendar;
pub mod calendar_feed;
pub mod config;
pub mod live;
pub mod mcp;
pub mod pictures;
pub mod raster;
pub mod roadmap;
pub mod share;
pub mod team;

use std::collections::{HashMap, HashSet};
use std::convert::Infallible;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::serve::{Listener, ListenerExt};
use futures_util::Stream;
use serde::Deserialize;
use taskmaster_core::{
    ATTACHMENTS_DIR, AuthMode, BlobList, Command, IssuedToken, MAX_ATTACHMENT_BYTES, MemberRole,
    NewMember, OidcExchange, PullPage, PushRequest, PushResult, ServerInfo, Space, Store, TeamInfo,
    TeamMember, is_hash, now_ms,
};
use tokio::sync::broadcast;

use crate::auth::{Grant, Oidc, Scope, Tokens, User};
use crate::config::Config;

/// Database file names inside the data folder.
pub const DATA_FILE: &str = "tasks.sqlite";
pub const TOKENS_FILE: &str = "server.sqlite";
/// Most ops one pull returns.
const MAX_PULL: u32 = 1_000;

/// One replicated database the server holds (ADR 015), and the stream that announces its
/// newest op `seq`. A personal server has one; a team server (ADR 033) one for the team
/// and one per member's personal space.
pub struct Replica {
    pub store: Arc<Mutex<Store>>,
    heads: broadcast::Sender<i64>,
}

impl Replica {
    fn new(store: Store) -> Arc<Self> {
        let (heads, _) = broadcast::channel(16);
        Arc::new(Self {
            store: Arc::new(Mutex::new(store)),
            heads,
        })
    }

    pub fn store(&self) -> MutexGuard<'_, Store> {
        self.store.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Tells `/events` listeners about its newest op.
    pub fn announce(&self) {
        if let Ok(head) = self.store().last_seq() {
            let _ = self.heads.send(head);
        }
    }
}

pub struct AppState {
    pub config: Config,
    /// The server's own space: everything on a personal server; on a team server, the
    /// space of tokens that belong to no user. Shared with the remote MCP tools (ADR 024)
    /// and the calendar runner, which write through the same connection.
    pub store: Arc<Mutex<Store>>,
    pub tokens: Tokens,
    /// Share links of boards (ADR 046), in the same file as the tokens.
    pub links: share::Links,
    /// Outbound private `.ics` calendar feed links (ADR 057), in the same file as the tokens.
    pub calendar_feeds: calendar_feed::CalendarFeeds,
    pub calendar: calendar::Runtime,
    oidc: Option<Oidc>,
    /// The newest op `seq` of `store`, announced to `/events` listeners after every push.
    heads: broadcast::Sender<i64>,
    main: Arc<Replica>,
    /// The team space (`TM_TEAM=on`, ADR 033).
    pub team: Option<Arc<Replica>>,
    /// Who is on which team board now (ADR 043). Never stored.
    pub live: live::Live,
    /// Members' personal spaces, opened on first use, by user id.
    personal: Mutex<HashMap<String, Arc<Replica>>>,
}

/// Folder of the space databases on a team server: `team/` and `user-<id>/`, each with its
/// `tasks.sqlite` and `attachments/`.
pub const SPACES_DIR: &str = "spaces";

impl AppState {
    /// Opens (creating if needed) the data folder's databases.
    pub fn open(config: Config) -> Result<Arc<Self>, String> {
        std::fs::create_dir_all(&config.data_dir)
            .map_err(|e| format!("cannot create {}: {e}", config.data_dir.display()))?;
        let store = Store::open(config.data_dir.join(DATA_FILE)).map_err(|e| e.to_string())?;
        let tokens = Tokens::open(&config.data_dir.join(TOKENS_FILE)).map_err(|e| e.to_string())?;
        let links =
            share::Links::open(&config.data_dir.join(TOKENS_FILE)).map_err(|e| e.to_string())?;
        let calendar_feeds = calendar_feed::CalendarFeeds::open(&config.data_dir.join(TOKENS_FILE))
            .map_err(|e| e.to_string())?;
        let team = if config.team {
            let path = config
                .data_dir
                .join(SPACES_DIR)
                .join("team")
                .join(DATA_FILE);
            Some(Store::open(path).map_err(|e| e.to_string())?)
        } else {
            None
        };
        let state = Self::with_team(config, store, tokens, links, calendar_feeds, team);
        state.calendar.load(&state)?;
        state.reconcile_members()?;
        Ok(state)
    }

    /// A server over the given stores. With `TM_TEAM=on`, an in-memory team space keeps
    /// its attachment content under the data folder.
    pub fn new(config: Config, store: Store, tokens: Tokens) -> Arc<Self> {
        let team = config.team.then(|| {
            let files = config
                .data_dir
                .join(SPACES_DIR)
                .join("team")
                .join(ATTACHMENTS_DIR);
            Store::open_in_memory()
                .expect("an in-memory database opens")
                .with_files(files)
        });
        let links = share::Links::open_in_memory().expect("an in-memory database opens");
        let calendar_feeds =
            calendar_feed::CalendarFeeds::open_in_memory().expect("an in-memory database opens");
        let state = Self::with_team(config, store, tokens, links, calendar_feeds, team);
        let _ = state.reconcile_members();
        state
    }

    fn with_team(
        config: Config,
        store: Store,
        tokens: Tokens,
        links: share::Links,
        calendar_feeds: calendar_feed::CalendarFeeds,
        team: Option<Store>,
    ) -> Arc<Self> {
        let oidc = match (config.auth, &config.oidc_issuer) {
            (AuthMode::Oidc, Some(issuer)) => Some(Oidc::new(
                issuer,
                &config.oidc_client_id,
                config.oidc_allowed_groups.clone(),
            )),
            _ => None,
        };
        let main = Replica::new(store);
        Arc::new(Self {
            config,
            store: main.store.clone(),
            tokens,
            links,
            calendar_feeds,
            calendar: calendar::Runtime::default(),
            oidc,
            heads: main.heads.clone(),
            main,
            team: team.map(Replica::new),
            live: live::Live::default(),
            personal: Mutex::new(HashMap::new()),
        })
    }

    pub fn store(&self) -> MutexGuard<'_, Store> {
        self.store.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Tells `/events` listeners about new ops written here (not by a push), and wakes the
    /// calendar runner.
    pub fn announce(&self) {
        self.main.announce();
        self.calendar.kick();
    }

    pub fn backup_dir(&self) -> PathBuf {
        self.config.data_dir.join("backups")
    }

    /// A member's personal space on a team server, opened (or created) on first use.
    pub fn personal_space(&self, user_id: &str) -> Result<Arc<Replica>, String> {
        if !user_id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
            return Err(format!("bad user id '{user_id}'"));
        }
        let mut open = self.personal.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(replica) = open.get(user_id) {
            return Ok(replica.clone());
        }
        let path = self
            .config
            .data_dir
            .join(SPACES_DIR)
            .join(format!("user-{user_id}"))
            .join(DATA_FILE);
        let replica = Replica::new(Store::open(path).map_err(|e| e.to_string())?);
        open.insert(user_id.to_owned(), replica.clone());
        Ok(replica)
    }

    /// Every space database besides the server's own, for backups: the team's, then each
    /// user's personal one found on disk, with their folder names.
    pub fn spaces(&self) -> Result<Vec<(String, Arc<Replica>)>, String> {
        let mut out = Vec::new();
        if let Some(team) = &self.team {
            out.push(("team".to_owned(), team.clone()));
        }
        let dir = self.config.data_dir.join(SPACES_DIR);
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return Ok(out);
        };
        let mut users: Vec<String> = entries
            .filter_map(|e| e.ok())
            .filter_map(|e| e.file_name().to_str().map(str::to_owned))
            .filter_map(|n| n.strip_prefix("user-").map(str::to_owned))
            .collect();
        users.sort();
        for user in users {
            out.push((format!("user-{user}"), self.personal_space(&user)?));
        }
        Ok(out)
    }

    /// Makes the team space's members match the users (ADR 033): a new user, or one whose
    /// name or role (ADR 048) changed, is written as a member, a removed one leaves. The server is the only writer of members.
    pub fn reconcile_members(&self) -> Result<(), String> {
        let Some(team) = &self.team else {
            return Ok(());
        };
        let users = self.tokens.users()?;
        let changes = {
            let mut store = team.store();
            let members: HashMap<String, (String, MemberRole)> = store
                .members()
                .map_err(|e| e.to_string())?
                .into_iter()
                .map(|m| (m.id, (m.name, m.role)))
                .collect();
            let mut commands = Vec::new();
            for user in users {
                match (user.removed_at, members.get(&user.id)) {
                    (Some(_), Some(_)) => commands.push(Command::DeleteMember { id: user.id }),
                    (None, Some((name, role))) if *name == user.name && *role == user.role => {}
                    (None, _) => commands.push(Command::CreateMember {
                        member: NewMember {
                            id: user.id,
                            name: user.name,
                            color: None,
                            role: user.role,
                        },
                    }),
                    (Some(_), None) => {}
                }
            }
            if commands.is_empty() {
                return Ok(());
            }
            store
                .execute_without_undo(commands)
                .map_err(|e| e.to_string())?
        };
        if !changes.is_empty() {
            team.announce();
        }
        Ok(())
    }
}

/// An error answer: `{"error": "..."}` with a status.
#[derive(Debug)]
pub struct ApiError(StatusCode, String);

impl ApiError {
    pub(crate) fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self(status, message.into())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(serde_json::json!({ "error": self.1 }))).into_response()
    }
}

impl From<taskmaster_core::Error> for ApiError {
    fn from(e: taskmaster_core::Error) -> Self {
        let status = match e.kind() {
            "invalid" => StatusCode::BAD_REQUEST,
            "not_found" => StatusCode::NOT_FOUND,
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        };
        Self(status, e.to_string())
    }
}

/// A failure of the server's own (a database, the disk).
pub(crate) fn internal(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, message)
}

pub(crate) type ApiResult<T> = Result<T, ApiError>;

/// Runs store work off the async threads.
pub(crate) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> ApiResult<T> + Send + 'static,
) -> ApiResult<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
}

/// Lets the request through when the server needs no auth, or the bearer token's scope
/// covers `needed`. Returns what the token grants (`None` without auth).
fn authorize(state: &AppState, headers: &HeaderMap, needed: Scope) -> ApiResult<Option<Grant>> {
    authorize_any(state, headers, &[needed])
}

/// As [`authorize`], for a request any of `allowed` may make (a read open to devices and
/// to API tokens).
pub(crate) fn authorize_any(
    state: &AppState,
    headers: &HeaderMap,
    allowed: &[Scope],
) -> ApiResult<Option<Grant>> {
    if state.config.auth == AuthMode::None {
        return Ok(None);
    }
    let token = bearer(headers)
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "this server needs a token"))?;
    match state.tokens.grant(token) {
        Some(grant) if allowed.iter().any(|&needed| grant.scope.allows(needed)) => Ok(Some(grant)),
        Some(grant) => Err(ApiError::new(
            StatusCode::FORBIDDEN,
            format!("a {} token cannot do this", grant.scope.as_str()),
        )),
        None => Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "unknown or revoked token",
        )),
    }
}

/// The team member a grant belongs to, on a team server (ADR 033). Routes of the server's
/// own space (its calendar runner and account, its roadmap) are for whoever runs the
/// server, with tokens of no user: a member's token reaches only their personal space and
/// the team's, and must not read or take over what the server keeps for itself.
pub(crate) fn team_member(state: &AppState, grant: Option<Grant>) -> Option<User> {
    state.team.as_ref()?;
    grant.and_then(|g| g.user)
}

/// Refuses a team member's token on a route of the server's own space (see
/// [`team_member`]).
pub(crate) fn own_space_only(state: &AppState, grant: Option<Grant>) -> ApiResult<()> {
    match team_member(state, grant) {
        Some(_) => Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "this belongs to the server's own space, which team members do not reach",
        )),
        None => Ok(()),
    }
}

pub(crate) fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
}

/// The replica a device's request reads and writes, and the member making it (ADR 033).
/// `/team/…` routes serve the team space, to members only. The others serve the caller's
/// personal space: on a team server, a member's own; else the server's.
pub(crate) fn replica(
    state: &AppState,
    headers: &HeaderMap,
    space: Space,
) -> ApiResult<(Arc<Replica>, Option<User>)> {
    let user = authorize(state, headers, Scope::Sync)?.and_then(|g| g.user);
    match space {
        Space::Team => {
            let team = state
                .team
                .clone()
                .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "this server runs no team"))?;
            let user = user.ok_or_else(|| {
                ApiError::new(
                    StatusCode::FORBIDDEN,
                    "this token belongs to no team member",
                )
            })?;
            Ok((team, Some(user)))
        }
        Space::Personal => match (&state.team, user) {
            (Some(_), Some(user)) => {
                let personal = state
                    .personal_space(&user.id)
                    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
                Ok((personal, Some(user)))
            }
            _ => Ok((state.main.clone(), None)),
        },
    }
}

/// Whether a request in `space` is a viewer's (ADR 048): nobody is one in their own space.
fn reads_only(space: Space, user: Option<&User>) -> bool {
    space == Space::Team && user.is_some_and(|u| !u.role.can_edit())
}

/// The routes a device uses for one space, under `prefix` ("" or "/team").
fn space_routes(state: &Arc<AppState>, prefix: &str, space: Space) -> Router<Arc<AppState>> {
    let blob_limit = usize::try_from(MAX_ATTACHMENT_BYTES).unwrap_or(usize::MAX) + 1024;
    Router::new()
        .route(
            &format!("{prefix}/sync/push"),
            post(
                move |State(s): State<Arc<AppState>>, h: HeaderMap, Json(r): Json<PushRequest>| {
                    push(s, h, r, space)
                },
            )
            .layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route(
            &format!("{prefix}/sync/pull"),
            get(
                move |State(s): State<Arc<AppState>>, h: HeaderMap, Query(q): Query<PullQuery>| {
                    pull(s, h, q, space)
                },
            ),
        )
        .route(
            &format!("{prefix}/events"),
            get(move |State(s): State<Arc<AppState>>, h: HeaderMap| events(s, h, space)),
        )
        .route(
            &format!("{prefix}/blobs"),
            get(move |State(s): State<Arc<AppState>>, h: HeaderMap| list_blobs(s, h, space)),
        )
        .route(
            &format!("{prefix}/blobs/{{hash}}"),
            get(
                move |State(s): State<Arc<AppState>>, h: HeaderMap, Path(hash): Path<String>| {
                    get_blob(s, h, hash, space)
                },
            )
            .head(
                move |State(s): State<Arc<AppState>>, h: HeaderMap, Path(hash): Path<String>| {
                    head_blob(s, h, hash, space)
                },
            )
            .put(
                move |State(s): State<Arc<AppState>>,
                      h: HeaderMap,
                      Path(hash): Path<String>,
                      body: Bytes| put_blob(s, h, hash, body, space),
            )
            .delete(
                move |State(s): State<Arc<AppState>>, h: HeaderMap, Path(hash): Path<String>| {
                    delete_blob(s, h, hash, space)
                },
            )
            .layer(DefaultBodyLimit::max(blob_limit)),
        )
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            require_sync,
        ))
}

pub fn router(state: Arc<AppState>) -> Router {
    // Everything a device does. The token is checked before the body is read, so an
    // anonymous caller cannot make the server buffer a 64 MB push or an attachment.
    let calendar = Router::new()
        .route("/calendar/status", get(calendar::get_status))
        .route("/calendar/runner", post(calendar::transfer))
        .route("/calendar/disconnect", post(calendar::disconnect))
        .route("/calendar/ics", post(calendar::add_ics))
        .route(
            "/calendar/ics/{id}",
            patch(calendar::update_ics).delete(calendar::remove_ics),
        )
        .route("/calendar/lease", post(calendar::lease))
        .route("/calendar/sync", post(calendar::sync_now))
        .route("/calendar/shown", post(calendar::shown))
        .route("/calendar/events", get(calendar::events))
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            require_sync,
        ));
    let mut app = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/info", get(info))
        .route("/auth/oidc", post(oidc_exchange))
        // A read for integrations as well as devices (ADR 035): checked in the handler.
        .route("/roadmap.svg", get(roadmap::svg))
        .route("/roadmap.png", get(roadmap::png))
        .merge(space_routes(&state, "", Space::Personal))
        .merge(calendar)
        .merge(calendar_feed::routes(&state))
        // Share links (ADR 046): each route checks its own token, a device's or a link's.
        .merge(share::routes(&state));
    if state.team.is_some() {
        app = app.merge(space_routes(&state, "/team", Space::Team));
        app = app.merge(pictures::routes(&state));
        app = app.merge(team::routes(&state));
        app = app.merge(
            live::routes().route_layer(axum::middleware::from_fn_with_state(
                state.clone(),
                require_sync,
            )),
        );
    }
    app.with_state(state.clone()).merge(mcp::routes(state))
}

/// Refuses a request without a `sync` token before its body is read. The handlers check
/// again (cheap), so a route moved out of this group stays protected.
pub(crate) async fn require_sync(
    State(state): State<Arc<AppState>>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    match authorize(&state, request.headers(), Scope::Sync) {
        Ok(_) => next.run(request).await,
        Err(refusal) => refusal.into_response(),
    }
}

fn server_info(state: &AppState, headers: &HeaderMap) -> ApiResult<ServerInfo> {
    let team = state.config.team.then(|| TeamInfo {
        name: state.config.team_name.clone(),
        me: bearer(headers)
            .and_then(|t| state.tokens.grant(t))
            .and_then(|g| g.user)
            .map(|u| TeamMember {
                id: u.id,
                name: u.name,
                role: u.role,
            }),
    });
    Ok(ServerInfo {
        name: "task-master".into(),
        version: taskmaster_core::VERSION.into(),
        schema_version: state.store().schema_version()?,
        auth: state.config.auth,
        oidc_issuer: state.oidc.as_ref().and(state.config.oidc_issuer.clone()),
        oidc_client_id: state
            .oidc
            .as_ref()
            .map(|_| state.config.oidc_client_id.clone()),
        server_time: now_ms(),
        public_url: state.config.public_url.clone(),
        team,
    })
}

async fn info(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<ServerInfo>> {
    blocking(move || server_info(&state, &headers).map(Json)).await
}

async fn push(
    state: Arc<AppState>,
    headers: HeaderMap,
    mut request: PushRequest,
    space: Space,
) -> ApiResult<Json<PushResult>> {
    let (replica, user) = replica(&state, &headers, space)?;
    let shared = state.clone();
    let target = replica.clone();
    let result = blocking(move || {
        if space == Space::Team {
            shared
                .reconcile_members()
                .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        }
        let mut store = target.store();
        let schema = store.schema_version()?;
        if request.schema_version != schema {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                format!(
                    "the server is at database version {schema} and this app at {}; update \
                     the older one first",
                    request.schema_version
                ),
            ));
        }
        if space == Space::Team {
            // `replica` lets only members' tokens reach the team space.
            let user = user.as_ref().ok_or_else(|| {
                ApiError::new(
                    StatusCode::FORBIDDEN,
                    "this token belongs to no team member",
                )
            })?;
            let members: HashSet<String> = shared
                .tokens
                .users()
                .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?
                .into_iter()
                .map(|u| u.id)
                .collect();
            request.ops = team_ops(&store, request.ops, user, &members)?;
        }
        // On the team space, after `team_ops`: a teammate's op it drops (one the server lost
        // in a restore, say) does not get the caller's push refused.
        check_clocks(&store, &request.ops)?;
        let merged = store.apply_remote(request.ops, None)?;
        Ok(PushResult {
            applied: merged.applied,
            duplicates: merged.duplicates,
            skipped: merged.skipped,
            repairs: merged.repairs,
            head: store.last_seq()?,
        })
    })
    .await?;
    let _ = replica.heads.send(result.head);
    if space == Space::Personal && Arc::ptr_eq(&replica, &state.main) {
        state.calendar.kick();
    }
    Ok(Json(result))
}

/// How far ahead of the server's clock an op's clock may be. Devices set their clocks by
/// the server's (`/info` `server_time`), so only a broken clock or a forged op goes past.
/// A day: wide enough that a device whose date was briefly wrong is not locked out (its
/// clock never goes back, so every later op carries the same lead until real time catches
/// up), narrow enough that no op wins its fields for years.
const MAX_CLOCK_AHEAD_MS: i64 = 24 * 3_600_000;

/// Refuses ops the server lacks whose clock is not of the padded shape or runs ahead of
/// the server's. A field goes to the latest clock that wrote it, so an op stamped years
/// ahead (or `9-0-x`, which sorts after every real clock) would win its fields against
/// every later edit, on every replica, for good. 400, not 403: the device's token is fine.
fn check_clocks(store: &Store, ops: &[taskmaster_core::SyncOp]) -> ApiResult<()> {
    // Ahead of the server's time, or of the newest clock it already holds: a log that took
    // in a future clock before this check existed moved every replica's clock there, and
    // their next writes must still be taken.
    let base = now_ms().max(store.newest_clock_ms()?);
    let limit = base + MAX_CLOCK_AHEAD_MS;
    for op in ops {
        let wall = op
            .hlc
            .split('-')
            .next()
            .filter(|w| w.len() == 13 && w.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|w| w.parse::<i64>().ok());
        let problem = match wall {
            None => format!("op {} has a bad clock '{}'", op.op_id, op.hlc),
            Some(wall) if wall > limit => format!(
                "op {} has a clock {} hours ahead of the server's: the device that made it \
                 had its date set ahead. Correct the date there; changes it made meanwhile \
                 sync once the server's time comes within a day of them",
                op.op_id,
                (wall - base) / 3_600_000
            ),
            Some(_) => continue,
        };
        // Already here (written before this check existed): nothing more to win.
        if !store.has_op(&op.op_id)? {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, problem));
        }
    }
    Ok(())
}

/// The ops of a team push the server takes in (ADR 033). Those it already has are left out.
/// The caller's own are checked, and one that breaks a rule refuses the push. Ops of other
/// members it lacks are taken in too: after a restore, the device that pulled them may be
/// the only copy left (their author's may be gone for good). They are checked the same
/// way, against their own author, and one that breaks a rule is left out, so it never
/// blocks the caller. Ops of no member of this server (or of none) are left out; member
/// ops are the server's.
///
/// A viewer (ADR 048) writes comments of their own only: anything else of theirs refuses
/// the push. What a viewer's device sends of other members is left out: nothing tells an op
/// it kept from one written there under a teammate's name.
fn team_ops(
    store: &Store,
    ops: Vec<taskmaster_core::SyncOp>,
    user: &User,
    members: &HashSet<String>,
) -> ApiResult<Vec<taskmaster_core::SyncOp>> {
    let mut authors = Authors::default();
    let mut taken = Vec::with_capacity(ops.len());
    for op in ops {
        if store.has_op(&op.op_id)? {
            continue;
        }
        let Some(author) = op.author_id.clone() else {
            continue;
        };
        let own = author == user.id;
        let viewer = !user.role.can_edit();
        if !own && (viewer || !members.contains(&author)) {
            continue;
        }
        if op.entity == "member" {
            if own {
                return Err(ApiError::new(
                    StatusCode::FORBIDDEN,
                    "members are written by the server",
                ));
            }
            continue;
        }
        if viewer && !op.is_comment() {
            // 400, as below. The desktop knows what to do with what it cannot send.
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "you are a viewer in this team: you can read everything and comment, not \
                 change the rest",
            ));
        }
        match written_as(store, &mut authors, &op, &author, viewer)? {
            Ok(()) => taken.push(op),
            // 400, not 403: the desktop takes a 403 for a revoked membership and deletes its
            // copy of the team space, unpushed edits included. The token is fine; the op
            // is not.
            Err(why) if own => return Err(ApiError::new(StatusCode::BAD_REQUEST, why)),
            Err(_) => {}
        }
    }
    Ok(taken)
}

/// Whether `op` keeps to what its author may write: a comment, board comment or element
/// shows who wrote it by its `author_id` column, which must be the op's author, and only a
/// comment's author changes it (but see [`anyone_may`], which leaves viewers out). `Err`
/// says why not.
fn written_as(
    store: &Store,
    authors: &mut Authors,
    op: &taskmaster_core::SyncOp,
    author: &str,
    viewer: bool,
) -> ApiResult<Result<(), String>> {
    if op
        .patch
        .get("author_id")
        .is_some_and(|named| named.as_str() != Some(author))
    {
        return Ok(Err(format!("op {} names another author", op.op_id)));
    }
    if matches!(op.entity.as_str(), "comment" | "board_comment") {
        let written_by = if op.kind == "create" {
            // A create names its author (the app always writes it): one under the id of a
            // comment gone from sight would make that comment the op author's, never put
            // words in its author's mouth. So only live comments need a look.
            if !op.patch.contains_key("author_id") {
                return Ok(Err(format!(
                    "op {} creates a comment of no author",
                    op.op_id
                )));
            }
            authors.live(store, &op.entity, &op.entity_id)?
        } else if !viewer && anyone_may(op) {
            None
        } else {
            authors.of(store, &op.entity, &op.entity_id)?
        };
        if written_by.is_some_and(|by| by.as_deref() != Some(author)) {
            return Ok(Err(format!(
                "op {} changes a comment someone else wrote",
                op.op_id
            )));
        }
        if op.kind == "create" {
            authors.created(&op.entity_id, author);
        }
    }
    Ok(Ok(()))
}

/// What anyone may change on someone else's board comment (as the core lets them):
/// resolve or reopen its thread, or move it to a point when its element goes.
fn anyone_may(op: &taskmaster_core::SyncOp) -> bool {
    op.entity == "board_comment"
        && op.kind == "update"
        && op.patch.keys().all(|k| {
            matches!(
                k.as_str(),
                "resolved_at" | "element_id" | "x" | "y" | "updated_at"
            )
        })
}

/// Who wrote each comment and board comment of the team space, read the first time a push
/// needs it (the core has no read of one row's author): the live comments of live tasks,
/// the live comments of live boards, and those the push itself creates. A comment hidden
/// from those (deleted, or on a deleted task or board, which anyone may restore) is looked
/// up in the op log: the author its create named.
#[derive(Default)]
struct Authors {
    comments: Option<HashMap<String, Option<String>>>,
    board_comments: Option<HashMap<String, Option<String>>>,
    /// Comments and board comments created earlier in this push, by id.
    pushed: HashMap<String, String>,
    /// Every comment's and board comment's author by the op log, read on a first miss.
    logged: Option<HashMap<String, Option<String>>>,
}

impl Authors {
    /// `None` when no comment has this id; else its author.
    fn of(&mut self, store: &Store, entity: &str, id: &str) -> ApiResult<Option<Option<String>>> {
        if let Some(author) = self.live(store, entity, id)? {
            return Ok(Some(author));
        }
        Ok(self.logged(store)?.get(id).cloned())
    }

    /// As [`Authors::of`], among live comments and those of this push only.
    fn live(&mut self, store: &Store, entity: &str, id: &str) -> ApiResult<Option<Option<String>>> {
        if let Some(author) = self.pushed.get(id) {
            return Ok(Some(Some(author.clone())));
        }
        let rows = if entity == "comment" {
            if self.comments.is_none() {
                let rows = store.snapshot()?.comments.into_iter();
                self.comments = Some(rows.map(|c| (c.id, c.author_id)).collect());
            }
            self.comments.as_ref()
        } else {
            if self.board_comments.is_none() {
                let mut rows = HashMap::new();
                for board in store.snapshot()?.boards {
                    for c in store.board_elements(&board.id)?.comments {
                        rows.insert(c.id, c.author_id);
                    }
                }
                self.board_comments = Some(rows);
            }
            self.board_comments.as_ref()
        };
        Ok(rows.and_then(|rows| rows.get(id).cloned()))
    }

    /// Authors by the op log: the latest op on each comment that wrote `author_id` (its
    /// create: no other op may write it).
    fn logged(&mut self, store: &Store) -> ApiResult<&HashMap<String, Option<String>>> {
        if self.logged.is_none() {
            let mut rows = HashMap::new();
            let mut after = 0;
            loop {
                let page = store.ops_after(after, MAX_PULL)?;
                for op in page.ops {
                    if matches!(op.entity.as_str(), "comment" | "board_comment")
                        && let Some(author) = op.patch.get("author_id")
                    {
                        rows.insert(op.entity_id, author.as_str().map(str::to_owned));
                    }
                }
                if !page.more {
                    break;
                }
                after = page.last_seq;
            }
            self.logged = Some(rows);
        }
        Ok(self.logged.get_or_insert_default())
    }

    /// A comment this push creates: its later ops in the same push are its author's.
    fn created(&mut self, id: &str, user: &str) {
        self.pushed.insert(id.to_owned(), user.to_owned());
    }
}

#[derive(Deserialize)]
struct PullQuery {
    #[serde(default)]
    after: i64,
    limit: Option<u32>,
}

async fn pull(
    state: Arc<AppState>,
    headers: HeaderMap,
    q: PullQuery,
    space: Space,
) -> ApiResult<Json<PullPage>> {
    let (replica, _) = replica(&state, &headers, space)?;
    let limit = q.limit.unwrap_or(MAX_PULL).clamp(1, MAX_PULL);
    blocking(move || {
        if space == Space::Team {
            state
                .reconcile_members()
                .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        }
        let store = replica.store();
        Ok(Json(PullPage {
            page: store.ops_after(q.after, limit)?,
            head: store.last_seq()?,
            at_cursor: store.op_id_at(q.after)?,
        }))
    })
    .await
}

async fn events(
    state: Arc<AppState>,
    headers: HeaderMap,
    space: Space,
) -> ApiResult<Sse<impl Stream<Item = Result<Event, Infallible>>>> {
    let (replica, _) = replica(&state, &headers, space)?;
    let receiver = replica.heads.subscribe();
    let first = replica.store().last_seq()?;
    let stream = futures_util::stream::unfold(
        (Some(first), receiver),
        |(first, mut receiver)| async move {
            if let Some(head) = first {
                return Some((Ok(head_event(head)), (None, receiver)));
            }
            loop {
                match receiver.recv().await {
                    // The server is shutting down: end the stream so it can stop.
                    Ok(head) if head < 0 => return None,
                    Ok(head) => return Some((Ok(head_event(head)), (None, receiver))),
                    // Missed a few: the next one carries the newest head anyway.
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => return None,
                }
            }
        },
    );
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15))))
}

fn head_event(head: i64) -> Event {
    Event::default().event("head").data(head.to_string())
}

fn blob_path(replica: &Replica, hash: &str) -> ApiResult<PathBuf> {
    if !is_hash(hash) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "not a SHA-256 hash"));
    }
    Ok(replica.store().files()?.path(hash)?)
}

async fn head_blob(
    state: Arc<AppState>,
    headers: HeaderMap,
    hash: String,
    space: Space,
) -> ApiResult<StatusCode> {
    let (replica, _) = replica(&state, &headers, space)?;
    let path = blob_path(&replica, &hash)?;
    Ok(if path.exists() {
        StatusCode::OK
    } else {
        StatusCode::NOT_FOUND
    })
}

async fn get_blob(
    state: Arc<AppState>,
    headers: HeaderMap,
    hash: String,
    space: Space,
) -> ApiResult<Response> {
    let (replica, _) = replica(&state, &headers, space)?;
    let path = blob_path(&replica, &hash)?;
    match tokio::fs::read(&path).await {
        Ok(bytes) => {
            Ok(([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Err(ApiError::new(StatusCode::NOT_FOUND, "no such file"))
        }
        Err(e) => Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            e.to_string(),
        )),
    }
}

async fn put_blob(
    state: Arc<AppState>,
    headers: HeaderMap,
    hash: String,
    body: Bytes,
    space: Space,
) -> ApiResult<StatusCode> {
    let (replica, user) = replica(&state, &headers, space)?;
    blob_path(&replica, &hash)?;
    if reads_only(space, user.as_ref()) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "you are a viewer in this team: you cannot add files to it",
        ));
    }
    blocking(move || {
        let stored = replica.store().files()?.put_bytes(&body)?;
        if stored.hash != hash {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                format!("the content's hash is {}, not {hash}", stored.hash),
            ));
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

/// `GET /blobs`: the content held here and the purged hashes (Settings → Files, ADR 023).
async fn list_blobs(
    state: Arc<AppState>,
    headers: HeaderMap,
    space: Space,
) -> ApiResult<Json<BlobList>> {
    let (replica, _) = replica(&state, &headers, space)?;
    blocking(move || {
        let store = replica.store();
        let files = store.files()?;
        Ok(Json(BlobList {
            files: files.entries()?,
            purged: files.purged()?,
        }))
    })
    .await
}

/// `DELETE /blobs/{hash}`: purges content no live attachment uses and keeps a tombstone,
/// so the other devices drop their copy. 409 while an attachment still uses it.
async fn delete_blob(
    state: Arc<AppState>,
    headers: HeaderMap,
    hash: String,
    space: Space,
) -> ApiResult<StatusCode> {
    let (replica, user) = replica(&state, &headers, space)?;
    blob_path(&replica, &hash)?;
    if reads_only(space, user.as_ref()) {
        // 409 as for a file in use: the device takes it for "kept" and goes on.
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "you are a viewer in this team: its files stay",
        ));
    }
    blocking(move || {
        let report = replica.store().purge_files(std::slice::from_ref(&hash))?;
        if report.in_use > 0 {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "a live attachment still uses this file",
            ));
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

async fn oidc_exchange(
    State(state): State<Arc<AppState>>,
    Json(request): Json<OidcExchange>,
) -> ApiResult<Json<IssuedToken>> {
    if state.oidc.is_none() {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "this server does not use OpenID Connect",
        ));
    }
    blocking(move || {
        let Some(oidc) = state.oidc.as_ref() else {
            return Err(ApiError::new(StatusCode::NOT_FOUND, "no OpenID Connect"));
        };
        let claims = oidc
            .verify(&request.id_token)
            .map_err(|e| ApiError::new(StatusCode::UNAUTHORIZED, e))?;
        let user = claims.preferred_username.unwrap_or(claims.sub);
        let device = auth::clean_device_name(&request.device_name);
        // On a team server the token is a member's (ADR 033): else it would reach the
        // server's own space, and stay out of the team.
        let member = match state.team {
            Some(_) => Some(oidc_member(&state.tokens, &user)?.id),
            None => None,
        };
        let name = format!("{user}@{device}");
        let token = state
            .tokens
            .add_for(&name, Scope::Sync, member.as_deref())
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        Ok(Json(IssuedToken { token, name }))
    })
    .await
}

/// The team member an OpenID sign-in is: the current user of that name, or a new one (the
/// provider's allowed groups already decide who may join). Someone removed from the team
/// stays out: signing in again does not bring them back under a new id.
fn oidc_member(tokens: &Tokens, login: &str) -> ApiResult<User> {
    let internal = |e: String| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e);
    let users = tokens.users().map_err(internal)?;
    let named = |u: &&User| u.name.trim().eq_ignore_ascii_case(login.trim());
    if let Some(user) = users.iter().filter(named).find(|u| u.removed_at.is_none()) {
        return Ok(user.clone());
    }
    if users.iter().any(|u| named(&u)) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "you were removed from this team; ask whoever runs the server",
        ));
    }
    tokens.add_user(login).map_err(internal)
}

/// A listener whose connections send small events at once: held back until the last one is
/// acknowledged (Nagle), a live frame could wait 40 ms.
pub async fn listen(address: &str) -> std::io::Result<impl Listener<Addr = SocketAddr>> {
    Ok(tokio::net::TcpListener::bind(address)
        .await?
        .tap_io(|stream| {
            let _ = stream.set_nodelay(true);
        }))
}

/// Serves until Ctrl+C or SIGTERM.
pub async fn serve(state: Arc<AppState>) -> Result<(), String> {
    calendar::spawn(state.clone());
    let listener = listen(&state.config.listen)
        .await
        .map_err(|e| format!("cannot listen on {}: {e}", state.config.listen))?;
    eprintln!(
        "task-master-server {} listening on {} (auth: {:?}, data: {})",
        taskmaster_core::VERSION,
        state.config.listen,
        state.config.auth,
        state.config.data_dir.display()
    );
    let stopping = state.clone();
    axum::serve(listener, router(state))
        .with_graceful_shutdown(async move {
            shutdown().await;
            // End every open event stream, so the server can stop.
            let _ = stopping.heads.send(-1);
            stopping.live.close();
            if let Some(team) = &stopping.team {
                let _ = team.heads.send(-1);
            }
            for replica in stopping
                .personal
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .values()
            {
                let _ = replica.heads.send(-1);
            }
        })
        .await
        .map_err(|e| e.to_string())
}

async fn shutdown() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! {
        () = ctrl_c => {},
        () = term => {},
    }
}
