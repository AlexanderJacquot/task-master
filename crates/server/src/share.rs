//! Share links for boards (ADR 046): a link opens one board in a browser, to look at or
//! to edit, for someone with no account and no app.
//!
//! The link's token is the whole credential. It is made by a device (`POST /share/links`,
//! with its sync token: the desktop's operator console), kept hashed in `server.sqlite`
//! next to the device tokens, and checked by the guest routes, which reach that one board
//! and nothing else: never the sync routes, whose tokens live in another table.
//!
//! The guest page is static files (`apps/desktop/guest.html`, built into `TM_WEB_DIR`)
//! served at `/b/`. The token rides in the page's fragment (`/b/#<token>`), which browsers
//! never send, so it stays out of access logs; the page sends it as a bearer token.

use std::convert::Infallible;
use std::fmt::Write as _;
use std::path::Path as FsPath;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::Json;
use axum::Router;
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use futures_util::Stream;
use rusqlite::{Connection, OptionalExtension};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use taskmaster_core::{
    GuestBoard, GuestWrite, IssuedShareLink, NewShareLink, ShareLink, ShareMode, guest_commands,
    new_id, now_ms,
};
use tokio::sync::broadcast;

use crate::auth::{Scope, User};
use crate::{ApiError, ApiResult, AppState, Replica, authorize, blocking};

/// Share tokens start with this, device tokens with `tm_`: told apart at a glance.
const TOKEN_PREFIX: &str = "tms_";
/// Most bytes of one guest write (a long stroke is a few kB).
const MAX_WRITE_BYTES: usize = 2 * 1024 * 1024;
/// How often a guest's stream checks that its link still opens.
const RECHECK: Duration = Duration::from_secs(30);
/// The guest page, at the top of `TM_WEB_DIR`.
const INDEX: &str = "index.html";
/// The page of invite links (ADR 048), next to it.
const JOIN: &str = "join.html";

/// The space a link's board is in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkSpace {
    /// The server's own space: everything on a personal server.
    Main,
    /// The team's (ADR 033).
    Team,
    /// A member's personal space on a team server.
    User(String),
}

impl LinkSpace {
    fn as_db(&self) -> String {
        match self {
            Self::Main => "main".into(),
            Self::Team => "team".into(),
            Self::User(id) => format!("user:{id}"),
        }
    }

    fn from_db(value: &str) -> Option<Self> {
        Some(match value {
            "main" => Self::Main,
            "team" => Self::Team,
            _ => Self::User(value.strip_prefix("user:")?.to_owned()),
        })
    }
}

/// A link found by its token: still valid.
#[derive(Debug, Clone)]
pub struct Opened {
    pub link: ShareLink,
    pub space: LinkSpace,
    /// The team member who made it (team servers): a guest's edits in the team space are
    /// written as theirs.
    pub owner: Option<String>,
}

/// The `share_links` table, in `server.sqlite`.
pub struct Links {
    conn: Mutex<Connection>,
}

fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .fold(String::with_capacity(64), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        })
}

const COLS: &str = "id, board_id, mode, created_by, created_at, expires_at, last_used_at, \
                    space, owner";

/// What a viewer of the team is told about its links (ADR 048).
const VIEWER: &str = "you are a viewer in this team: ask a member to share its boards";

type Row = (ShareLink, LinkSpace, Option<String>);

fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Option<Row>> {
    let mode: String = r.get(2)?;
    let space: String = r.get(7)?;
    let (Some(mode), Some(space)) = (ShareMode::parse(&mode), LinkSpace::from_db(&space)) else {
        return Ok(None);
    };
    Ok(Some((
        ShareLink {
            id: r.get(0)?,
            board_id: r.get(1)?,
            mode,
            created_by: r.get(3)?,
            created_at: r.get(4)?,
            expires_at: r.get(5)?,
            last_used_at: r.get(6)?,
        },
        space,
        r.get(8)?,
    )))
}

impl Links {
    pub fn open(path: &FsPath) -> rusqlite::Result<Self> {
        Self::init(Connection::open(path)?)
    }

    pub fn open_in_memory() -> rusqlite::Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> rusqlite::Result<Self> {
        conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
        conn.execute_batch(
            "PRAGMA busy_timeout = 5000;
             CREATE TABLE IF NOT EXISTS share_links (
               id TEXT PRIMARY KEY,
               hash TEXT NOT NULL UNIQUE,
               board_id TEXT NOT NULL,
               space TEXT NOT NULL,
               mode TEXT NOT NULL,
               owner TEXT,
               created_by TEXT NOT NULL,
               created_at INTEGER NOT NULL,
               expires_at INTEGER,
               last_used_at INTEGER
             );
             CREATE INDEX IF NOT EXISTS share_links_board ON share_links(board_id);",
        )?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Makes a link; its token is returned once, only its hash is kept.
    pub fn add(
        &self,
        new: &NewShareLink,
        space: &LinkSpace,
        owner: Option<&str>,
        created_by: &str,
    ) -> Result<(ShareLink, String), String> {
        let mut bytes = [0_u8; 32];
        getrandom::fill(&mut bytes).map_err(|e| format!("no randomness: {e}"))?;
        let token = bytes.iter().fold(String::from(TOKEN_PREFIX), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        });
        let link = ShareLink {
            id: new_id(),
            board_id: new.board_id.clone(),
            mode: new.mode,
            created_by: created_by.to_owned(),
            created_at: now_ms(),
            expires_at: new.expires_at,
            last_used_at: None,
        };
        self.conn()
            .execute(
                "INSERT INTO share_links
                   (id, hash, board_id, space, mode, owner, created_by, created_at, expires_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                rusqlite::params![
                    link.id,
                    sha256_hex(&token),
                    link.board_id,
                    space.as_db(),
                    link.mode.as_str(),
                    owner,
                    link.created_by,
                    link.created_at,
                    link.expires_at,
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok((link, token))
    }

    /// Every link, newest first, with its space and owner.
    pub fn all(&self) -> Result<Vec<Row>, String> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {COLS} FROM share_links ORDER BY created_at DESC, id DESC"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], row).map_err(|e| e.to_string())?;
        let rows: Vec<Option<Row>> = rows
            .collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())?;
        Ok(rows.into_iter().flatten().collect())
    }

    /// Whether a link with that id existed.
    pub fn revoke(&self, id: &str) -> Result<bool, String> {
        self.conn()
            .execute("DELETE FROM share_links WHERE id = ?1", [id])
            .map(|n| n > 0)
            .map_err(|e| e.to_string())
    }

    /// The link a token opens, if it still does (and records its use, at most once a
    /// minute).
    pub fn open_token(&self, token: &str) -> Option<Opened> {
        if !token.starts_with(TOKEN_PREFIX) {
            return None;
        }
        let conn = self.conn();
        let hash = sha256_hex(token);
        let (link, space, owner) = conn
            .query_row(
                &format!("SELECT {COLS} FROM share_links WHERE hash = ?1"),
                [&hash],
                row,
            )
            .optional()
            .ok()
            .flatten()
            .flatten()?;
        let now = now_ms();
        if link.expires_at.is_some_and(|at| at <= now) {
            return None;
        }
        let _ = conn.execute(
            "UPDATE share_links SET last_used_at = ?1
             WHERE hash = ?2 AND (last_used_at IS NULL OR last_used_at < ?1 - 60000)",
            rusqlite::params![now, hash],
        );
        Some(Opened { link, space, owner })
    }

    /// Whether the link with this id still opens (a guest's stream asks again).
    fn still_opens(&self, id: &str) -> bool {
        self.conn()
            .query_row(
                "SELECT expires_at FROM share_links WHERE id = ?1",
                [id],
                |r| r.get::<_, Option<i64>>(0),
            )
            .optional()
            .ok()
            .flatten()
            .is_some_and(|expires| expires.is_none_or(|at| at > now_ms()))
    }
}

// ---------------------------------------------------------------------------------------
// The owner's routes: a device's sync token

/// The spaces a device's token reaches, and the member it belongs to (team servers).
fn reachable(state: &AppState, headers: &HeaderMap) -> ApiResult<(Vec<LinkSpace>, Option<User>)> {
    let user = authorize(state, headers, Scope::Sync)?.and_then(|g| g.user);
    Ok(match (&state.team, &user) {
        (Some(_), Some(u)) => (vec![LinkSpace::Team, LinkSpace::User(u.id.clone())], user),
        _ => (vec![LinkSpace::Main], user),
    })
}

/// The replica of a space, opening a member's on first use.
fn space_replica(state: &AppState, space: &LinkSpace) -> ApiResult<Arc<Replica>> {
    match space {
        LinkSpace::Main => Ok(state.main.clone()),
        LinkSpace::Team => state
            .team
            .clone()
            .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "this server runs no team")),
        LinkSpace::User(id) => state
            .personal_space(id)
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e)),
    }
}

#[derive(Deserialize)]
struct ListQuery {
    board_id: Option<String>,
}

async fn list_links(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<Vec<ShareLink>>> {
    blocking(move || {
        let (spaces, _) = reachable(&state, &headers)?;
        let links = state
            .links
            .all()
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        Ok(Json(
            links
                .into_iter()
                .filter(|(link, space, _)| {
                    spaces.contains(space)
                        && q.board_id.as_ref().is_none_or(|b| *b == link.board_id)
                })
                .map(|(link, _, _)| link)
                .collect(),
        ))
    })
    .await
}

async fn create_link(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(new): Json<NewShareLink>,
) -> ApiResult<Json<IssuedShareLink>> {
    blocking(move || {
        let (spaces, user) = reachable(&state, &headers)?;
        if new.expires_at.is_some_and(|at| at <= now_ms()) {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "a link cannot expire in the past",
            ));
        }
        let mut found = None;
        for space in spaces {
            if space_replica(&state, &space)?
                .store()
                .has_board(&new.board_id)?
            {
                found = Some(space);
                break;
            }
        }
        let space = found.ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                format!("board {} not found on the server: sync first", new.board_id),
            )
        })?;
        if space == LinkSpace::Team && user.as_ref().is_some_and(|u| !u.role.can_edit()) {
            return Err(ApiError::new(StatusCode::FORBIDDEN, VIEWER));
        }
        let created_by = crate::bearer(&headers)
            .and_then(|t| state.tokens.token_name(t))
            .unwrap_or_else(|| "this server".into());
        let (link, token) = state
            .links
            .add(
                &new,
                &space,
                user.as_ref().map(|u| u.id.as_str()),
                &created_by,
            )
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let url = state
            .config
            .public_url
            .as_ref()
            .map(|base| format!("{base}/b/#{token}"));
        Ok(Json(IssuedShareLink { link, token, url }))
    })
    .await
}

async fn revoke_link(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    blocking(move || {
        let (spaces, user) = reachable(&state, &headers)?;
        let links = state
            .links
            .all()
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let Some((_, space, owner)) = links
            .iter()
            .find(|(link, space, _)| link.id == id && spaces.contains(space))
        else {
            return Err(ApiError::new(StatusCode::NOT_FOUND, "no such link"));
        };
        // A viewer may still stop a link they made when they could.
        let others = user
            .as_ref()
            .is_some_and(|u| !u.role.can_edit() && owner.as_ref() != Some(&u.id));
        if *space == LinkSpace::Team && others {
            return Err(ApiError::new(StatusCode::FORBIDDEN, VIEWER));
        }
        state
            .links
            .revoke(&id)
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

// ---------------------------------------------------------------------------------------
// The guest's routes: a share token

/// The link of the request's token, or a refusal.
fn opened(state: &AppState, headers: &HeaderMap) -> ApiResult<Opened> {
    let token = crate::bearer(headers)
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "this link needs its token"))?;
    let open = state.links.open_token(token).ok_or_else(|| {
        ApiError::new(
            StatusCode::UNAUTHORIZED,
            "this link was revoked or has expired",
        )
    })?;
    if !owner_stays(state, open.owner.as_deref()) {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "this link was revoked or has expired",
        ));
    }
    Ok(open)
}

/// As [`opened`], and its board is still there: a deleted board is no longer shown or
/// written through its links. Not in the middleware, which runs on the async threads: it
/// waits for the space's store.
fn opened_board(state: &AppState, headers: &HeaderMap) -> ApiResult<(Opened, Arc<Replica>)> {
    let open = opened(state, headers)?;
    let replica = space_replica(state, &open.space)?;
    if !replica.store().has_board(&open.link.board_id)? {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "this board was deleted",
        ));
    }
    Ok((open, replica))
}

/// Whether the member who made a link is still on the team (links made by a token of no
/// user have no owner). A removed member's links stop opening with their tokens: an edit
/// link would otherwise go on writing in the team space in their name.
fn owner_stays(state: &AppState, owner: Option<&str>) -> bool {
    owner.is_none_or(|id| {
        state
            .tokens
            .user(id)
            .ok()
            .flatten()
            .is_some_and(|user| user.removed_at.is_none())
    })
}

/// Whether the member who made a link may edit the team's boards (ADR 048).
fn owner_edits(state: &AppState, owner: Option<&str>) -> bool {
    owner
        .and_then(|id| state.tokens.user(id).ok().flatten())
        .is_some_and(|user| user.role.can_edit())
}

/// Whether an open guest stream's link still opens: not revoked or expired, its owner
/// still a member, its board not deleted.
fn still_open(state: &AppState, open: &Opened) -> bool {
    state.links.still_opens(&open.link.id)
        && owner_stays(state, open.owner.as_deref())
        && space_replica(state, &open.space)
            .and_then(|replica| Ok(replica.store().has_board(&open.link.board_id)?))
            .unwrap_or(false)
}

/// Refuses a request without a valid share token before its body is read.
async fn require_link(
    State(state): State<Arc<AppState>>,
    request: Request,
    next: Next,
) -> Response {
    match opened(&state, request.headers()) {
        Ok(_) => next.run(request).await,
        Err(refusal) => refusal.into_response(),
    }
}

#[derive(Deserialize)]
struct BoardQuery {
    after: Option<i64>,
}

async fn guest_board(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<BoardQuery>,
) -> ApiResult<Json<GuestBoard>> {
    blocking(move || {
        let (open, replica) = opened_board(&state, &headers)?;
        let board = replica
            .store()
            .guest_board(&open.link.board_id, open.link.mode, q.after)?;
        Ok(Json(board))
    })
    .await
}

async fn guest_write(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(write): Json<GuestWrite>,
) -> ApiResult<Json<GuestBoard>> {
    blocking(move || {
        let (open, replica) = opened_board(&state, &headers)?;
        if open.link.mode != ShareMode::Edit {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "this link only shows the board",
            ));
        }
        // A guest writes in the name of whoever made the link, so with their rights.
        if open.space == LinkSpace::Team && !owner_edits(&state, open.owner.as_deref()) {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "whoever made this link may no longer edit the board",
            ));
        }
        let commands = guest_commands(&open.link.board_id, write)?;
        let head = {
            let mut store = replica.store();
            let before = store.last_seq()?;
            // In the team space every op names its author: the member who made the link.
            let author = store.author().map(str::to_owned);
            if open.space == LinkSpace::Team {
                store.set_author(open.owner.clone());
            }
            let result = store.execute_without_undo(commands);
            if open.space == LinkSpace::Team {
                store.set_author(author);
            }
            result?;
            before
        };
        if open.space == LinkSpace::Main {
            state.announce();
        } else {
            replica.announce();
        }
        // What changed since the write began: the guest's own elements as stored.
        let board = replica
            .store()
            .guest_board(&open.link.board_id, open.link.mode, Some(head))?;
        Ok(Json(board))
    })
    .await
}

/// The newest op `seq` of the link's space, then each new one: the page reads the board's
/// changes after it. Ends when the link stops opening.
async fn guest_events(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Sse<impl Stream<Item = Result<Event, Infallible>>>> {
    let (open, replica) = opened_board(&state, &headers)?;
    let receiver = replica.heads.subscribe();
    let first = replica.store().last_seq()?;
    let stream = futures_util::stream::unfold(
        (Some(first), receiver, state, open),
        |(first, mut receiver, state, open)| async move {
            if let Some(head) = first {
                return Some((Ok(head_event(head)), (None, receiver, state, open)));
            }
            loop {
                tokio::select! {
                    got = receiver.recv() => match got {
                        Ok(head) if head < 0 => return None,
                        Ok(head) => {
                            if !still_open(&state, &open) {
                                return None;
                            }
                            return Some((Ok(head_event(head)), (None, receiver, state, open)));
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => {}
                        Err(broadcast::error::RecvError::Closed) => return None,
                    },
                    () = tokio::time::sleep(RECHECK) => {
                        if !still_open(&state, &open) {
                            return None;
                        }
                    }
                }
            }
        },
    );
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15))))
}

fn head_event(head: i64) -> Event {
    Event::default().event("head").data(head.to_string())
}

/// The content of an image on the link's board.
async fn guest_file(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(attachment_id): Path<String>,
) -> ApiResult<Response> {
    let (mime, bytes) = blocking(move || {
        let (open, replica) = opened_board(&state, &headers)?;
        let store = replica.store();
        if !store.board_shows_image(&open.link.board_id, &attachment_id)? {
            return Err(ApiError::new(StatusCode::NOT_FOUND, "no such image"));
        }
        let attachment = store.attachment(&attachment_id)?;
        let path = store.attachment_path(&attachment_id)?;
        drop(store);
        let bytes = std::fs::read(path)
            .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "the image is not on the server"))?;
        Ok((attachment.mime, bytes))
    })
    .await?;
    if !mime.starts_with("image/") {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "no such image"));
    }
    let mut response = Response::new(Body::from(bytes));
    let h = response.headers_mut();
    if let Ok(mime) = HeaderValue::from_str(&mime) {
        h.insert(header::CONTENT_TYPE, mime);
    }
    // An SVG opened on its own would run in this origin: never as a page.
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; sandbox"),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );
    Ok(response)
}

// ---------------------------------------------------------------------------------------
// The guest page

fn content_type(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "json" => "application/json",
        _ => "application/octet-stream",
    }
}

/// What the page may load and talk to: itself only. Inline styles: React sets positions.
const PAGE_CSP: &str = "default-src 'self'; img-src 'self' blob: data:; \
                        style-src 'self' 'unsafe-inline'; connect-src 'self'; \
                        frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

async fn page_file(state: Arc<AppState>, name: String) -> Response {
    let Some(dir) = state.config.web_dir.clone() else {
        return ApiError::new(
            StatusCode::NOT_FOUND,
            "this server has no guest page (TM_WEB_DIR)",
        )
        .into_response();
    };
    // A file of the build, by name: no folders but `assets/`, no dots in front.
    let safe = name.split('/').enumerate().all(|(i, part)| {
        !part.is_empty()
            && !part.starts_with('.')
            && part
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
            && (i == 0 || name.starts_with("assets/"))
    }) && name.split('/').count() <= 2;
    if !safe {
        return StatusCode::NOT_FOUND.into_response();
    }
    let Ok(bytes) = tokio::fs::read(dir.join(&name)).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut response = Response::new(Body::from(bytes));
    let h = response.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(content_type(&name)),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    if name == INDEX || name == JOIN {
        h.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(PAGE_CSP),
        );
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    } else {
        // Vite names them by content hash.
        h.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    }
    response
}

/// The share routes: the owner's (`/share/links`), the guest's (`/share/board`, …) and the
/// guest page (`/b/`).
pub fn routes(state: &Arc<AppState>) -> Router<Arc<AppState>> {
    let guest = Router::new()
        .route("/share/board", get(guest_board))
        .route(
            "/share/board/execute",
            post(guest_write).layer(DefaultBodyLimit::max(MAX_WRITE_BYTES)),
        )
        .route("/share/board/events", get(guest_events))
        .route("/share/board/files/{id}", get(guest_file))
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            require_link,
        ));
    Router::new()
        .route("/share/links", get(list_links).post(create_link))
        .route("/share/links/{id}", axum::routing::delete(revoke_link))
        .merge(guest)
        .route("/join", get(|| async { Redirect::permanent("/join/") }))
        .route(
            "/join/",
            get(|State(s): State<Arc<AppState>>| page_file(s, JOIN.into())),
        )
        .route("/b", get(|| async { Redirect::permanent("/b/") }))
        .route(
            "/b/",
            get(|State(s): State<Arc<AppState>>| page_file(s, INDEX.into())),
        )
        .route(
            "/b/{*file}",
            get(|State(s): State<Arc<AppState>>, Path(file): Path<String>| page_file(s, file)),
        )
}
