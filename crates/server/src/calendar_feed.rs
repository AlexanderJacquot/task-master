//! Outbound private iCalendar (`.ics`) subscription feeds (ADR 057): revocable secret
//! URLs (`GET /calendar/feed/tmc_….ics`) hosted by the sync server so Proton Calendar,
//! Apple Calendar, locked-down work Outlook, or any other calendar app can subscribe
//! read-only without OAuth or IT admin approval.
//!
//! Modeled on board share links (ADR 046): only the SHA-256 hash of each `tmc_…` token is
//! stored in `server.sqlite`. Management routes require a sync token belonging to the
//! server's own space (`own_space_only`).

use std::fmt::Write as _;
use std::path::Path as FsPath;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::Json;
use axum::Router;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get};
use rusqlite::{Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use taskmaster_core::calendar::{
    CalendarFeedLink, IssuedCalendarFeedLink, NewCalendarFeedLink, feed_events,
};
use taskmaster_core::{new_id, now_ms, utc_date};

use crate::auth::Scope;
use crate::{ApiError, ApiResult, AppState, authorize, blocking, own_space_only, require_sync};

/// Distinguishes outbound `.ics` feed tokens from device (`tm_`) and share (`tms_`) tokens.
const TOKEN_PREFIX: &str = "tmc_";

/// The `calendar_feeds` table, in `server.sqlite`.
pub struct CalendarFeeds {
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

const COLS: &str = "id, label, private_titles, created_by, created_at, last_used_at";

fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<CalendarFeedLink> {
    Ok(CalendarFeedLink {
        id: r.get(0)?,
        label: r.get(1)?,
        private_titles: r.get::<_, i64>(2)? != 0,
        created_by: r.get(3)?,
        created_at: r.get(4)?,
        last_used_at: r.get(5)?,
    })
}

impl CalendarFeeds {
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
             CREATE TABLE IF NOT EXISTS calendar_feeds (
               id TEXT PRIMARY KEY,
               hash TEXT NOT NULL UNIQUE,
               label TEXT NOT NULL,
               private_titles INTEGER NOT NULL DEFAULT 0,
               created_by TEXT NOT NULL,
               created_at INTEGER NOT NULL,
               last_used_at INTEGER
             );",
        )?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Creates a new outbound `.ics` feed link; its `tmc_…` token is returned once.
    pub fn add(
        &self,
        label: &str,
        private_titles: bool,
        created_by: &str,
    ) -> Result<(CalendarFeedLink, String), String> {
        let label = label.trim();
        let label = if label.is_empty() {
            "Calendar feed"
        } else {
            label
        };
        let random = taskmaster_client::google::random_token(32)?;
        let token = format!("{TOKEN_PREFIX}{random}");
        let link = CalendarFeedLink {
            id: new_id(),
            label: label.to_owned(),
            private_titles,
            created_by: created_by.to_owned(),
            created_at: now_ms(),
            last_used_at: None,
        };
        self.conn()
            .execute(
                "INSERT INTO calendar_feeds (id, hash, label, private_titles, created_by, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                rusqlite::params![
                    link.id,
                    sha256_hex(&token),
                    link.label,
                    i64::from(link.private_titles),
                    link.created_by,
                    link.created_at,
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok((link, token))
    }

    /// Lists all active outbound feed links, newest first.
    pub fn list(&self) -> Result<Vec<CalendarFeedLink>, String> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {COLS} FROM calendar_feeds ORDER BY created_at DESC, id DESC"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], row).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())
    }

    /// Deletes a feed link by id. Returns whether one existed.
    pub fn revoke(&self, id: &str) -> Result<bool, String> {
        self.conn()
            .execute("DELETE FROM calendar_feeds WHERE id = ?1", [id])
            .map(|n| n > 0)
            .map_err(|e| e.to_string())
    }

    /// Looks up a token and records its use (at most once a minute).
    pub fn open_token(&self, token: &str) -> Option<CalendarFeedLink> {
        if !token.starts_with(TOKEN_PREFIX) {
            return None;
        }
        let conn = self.conn();
        let hash = sha256_hex(token);
        let link = conn
            .query_row(
                &format!("SELECT {COLS} FROM calendar_feeds WHERE hash = ?1"),
                [&hash],
                row,
            )
            .optional()
            .ok()
            .flatten()?;
        let now = now_ms();
        let _ = conn.execute(
            "UPDATE calendar_feeds SET last_used_at = ?1
             WHERE hash = ?2 AND (last_used_at IS NULL OR last_used_at < ?1 - 60000)",
            rusqlite::params![now, hash],
        );
        Some(link)
    }
}

pub fn routes(state: &Arc<AppState>) -> Router<Arc<AppState>> {
    let manage = Router::new()
        .route("/calendar/feeds", get(list_feeds).post(create_feed))
        .route("/calendar/feeds/{id}", delete(revoke_feed))
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            require_sync,
        ));
    Router::new()
        .route("/calendar/feed/{token_ics}", get(serve_feed))
        .merge(manage)
}

async fn list_feeds(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<CalendarFeedLink>>> {
    own_space_only(&state, authorize(&state, &headers, Scope::Sync)?)?;
    blocking(move || {
        state
            .calendar_feeds
            .list()
            .map(Json)
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))
    })
    .await
}

async fn create_feed(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(new): Json<NewCalendarFeedLink>,
) -> ApiResult<(StatusCode, Json<IssuedCalendarFeedLink>)> {
    let grant = authorize(&state, &headers, Scope::Sync)?;
    own_space_only(&state, grant.clone())?;
    let created_by = grant
        .and_then(|g| g.user)
        .map(|u| u.name)
        .unwrap_or_else(|| "device".into());
    blocking(move || {
        let (link, token) = state
            .calendar_feeds
            .add(&new.label, new.private_titles, &created_by)
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let url = state
            .config
            .public_url
            .as_deref()
            .map(|base| format!("{}/calendar/feed/{token}.ics", base.trim_end_matches('/')));
        Ok((
            StatusCode::CREATED,
            Json(IssuedCalendarFeedLink { link, token, url }),
        ))
    })
    .await
}

async fn revoke_feed(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    own_space_only(&state, authorize(&state, &headers, Scope::Sync)?)?;
    blocking(move || {
        let removed = state
            .calendar_feeds
            .revoke(&id)
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        if removed {
            Ok(StatusCode::NO_CONTENT)
        } else {
            Err(ApiError::new(
                StatusCode::NOT_FOUND,
                "no such calendar feed link",
            ))
        }
    })
    .await
}

async fn serve_feed(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(token_ics): Path<String>,
) -> ApiResult<Response> {
    let if_none_match = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    blocking(move || {
        let token = token_ics.strip_suffix(".ics").unwrap_or(&token_ics);
        let Some(link) = state.calendar_feeds.open_token(token) else {
            return Err(ApiError::new(
                StatusCode::NOT_FOUND,
                "calendar feed not found",
            ));
        };
        let now = now_ms();
        let today = utc_date(now);
        let store = state.store();
        let seq = store.last_seq()?;
        let tag_input = format!("{seq}:{}:{today}", i64::from(link.private_titles));
        let etag = format!("\"{}\"", &sha256_hex(&tag_input)[..24]);
        let matches = if_none_match.as_deref().is_some_and(|raw| {
            raw.split(',')
                .any(|p| p.trim().trim_start_matches("W/") == etag)
        });
        if matches {
            let mut resp = StatusCode::NOT_MODIFIED.into_response();
            let h = resp.headers_mut();
            if let Ok(v) = HeaderValue::from_str(&etag) {
                h.insert(header::ETAG, v);
            }
            h.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-store"),
            );
            return Ok(resp);
        }
        let events = feed_events(&store, now, &today, link.private_titles)?;
        drop(store);
        let body = taskmaster_client::ical::write_feed(&events, now);
        let mut resp = (StatusCode::OK, body).into_response();
        let h = resp.headers_mut();
        h.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/calendar; charset=utf-8"),
        );
        h.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        );
        if let Ok(v) = HeaderValue::from_str(&etag) {
            h.insert(header::ETAG, v);
        }
        Ok(resp)
    })
    .await
}
