//! Persistent Calendar runner ownership, credentials and the server's calendar worker
//! (Google, or CalDAV: ADR 037).
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::auth::Scope;
use crate::{ApiError, ApiResult, AppState, authorize, blocking, own_space_only, team_member};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use serde::{Deserialize, Serialize};
use taskmaster_client::caldav::{self, CaldavCalendar};
use taskmaster_client::google::GoogleCalendar;
use taskmaster_client::ical::feed::{self as ics_feed, FeedFetch};
use taskmaster_core::calendar::*;
use taskmaster_core::{new_id, now_ms, utc_date};

const LEASE_MS: i64 = 300_000;
#[derive(Default, Serialize, Deserialize)]
struct Saved {
    runner: CalendarRunner,
    credentials: Option<GoogleCredentials>,
    /// A CalDAV account instead of Google.
    #[serde(default)]
    caldav: Option<CaldavCredentials>,
    /// Subscribed read-only `.ics` feeds synced by the server.
    #[serde(default)]
    ics_feeds: Vec<IcsFeedConfig>,
    device_id: Option<String>,
    expires_at: i64,
}
#[derive(Default)]
pub struct Runtime {
    /// Held across a complete Google round and every ownership change.
    gate: Mutex<()>,
    saved: Mutex<Saved>,
    report: Mutex<RunnerStatus>,
    ics_errors: Mutex<HashMap<String, String>>,
    kick: AtomicBool,
    /// On a team server, each member's lease on their own calendar sync (device id and
    /// expiry), by user id: the server's lease above is not theirs, and one member's
    /// devices must not wait on another's. Kept in memory only, like a lease's 5 minutes.
    member_leases: Mutex<HashMap<String, (String, i64)>>,
}
impl Runtime {
    fn path(state: &AppState) -> PathBuf {
        state.config.data_dir.join("calendar.json")
    }
    pub fn load(&self, state: &AppState) -> Result<(), String> {
        match std::fs::read(Self::path(state)) {
            Ok(bytes) => {
                *self.saved.lock().unwrap() = serde_json::from_slice(&bytes)
                    .map_err(|e| format!("cannot read calendar settings: {e}"))?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
        Ok(())
    }
    fn save(state: &AppState, saved: &Saved) -> ApiResult<()> {
        let path = Self::path(state);
        let tmp = path.with_extension("json.tmp");
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(&tmp).map_err(io_error)?;
        serde_json::to_writer(&file, saved).map_err(|e| io_error(e.into()))?;
        file.sync_all().map_err(io_error)?;
        std::fs::rename(tmp, path).map_err(io_error)?;
        Ok(())
    }
    pub fn kick(&self) {
        self.kick.store(true, Ordering::Relaxed);
    }
}
fn io_error(e: std::io::Error) -> ApiError {
    ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}
fn status(state: &AppState) -> ApiResult<RunnerStatus> {
    let mut report = state.calendar.report.lock().unwrap().clone();
    let saved = state.calendar.saved.lock().unwrap();
    report.runner = saved.runner;
    report.connected = saved.credentials.is_some() || saved.caldav.is_some();
    report.caldav = saved.caldav.as_ref().map(CaldavCredentials::info);
    report.active_device_id =
        if saved.runner == CalendarRunner::ThisDevice && saved.expires_at > now_ms() {
            saved.device_id.clone()
        } else {
            None
        };
    let ics_configs = saved.ics_feeds.clone();
    drop(saved);
    report.sources = state.store().calendar_sources()?;
    let errors = state.calendar.ics_errors.lock().unwrap().clone();
    report.ics_feeds = ics_feed::feed_statuses(&ics_configs, &report.sources, &errors);
    Ok(report)
}
pub async fn get_status(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<RunnerStatus>> {
    // A team member's devices see no server runner (and none of the server's account or
    // calendars), so they keep their calendar on the device, in their own space; only
    // their own active desktop lease is surfaced.
    if let Some(member) = team_member(&state, authorize(&state, &headers, Scope::Sync)?) {
        let active_device_id = state
            .calendar
            .member_leases
            .lock()
            .unwrap()
            .get(&member.id)
            .filter(|(_, expires_at)| *expires_at > now_ms())
            .map(|(device, _)| device.clone());
        return Ok(Json(RunnerStatus {
            active_device_id,
            ..RunnerStatus::default()
        }));
    }
    blocking(move || status(&state).map(Json)).await
}
/// Stops the server Calendar runner and wipes its saved 2-way credentials and synced
/// tables in one step, without requiring a handoff back to a desktop first. Additive
/// `.ics` feed subscriptions stay intact.
pub async fn disconnect(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<RunnerStatus>> {
    own_space_only(&state, authorize(&state, &headers, Scope::Sync)?)?;
    blocking(move || {
        let _gate = state.calendar.gate.lock().unwrap();
        let mut saved = state.calendar.saved.lock().unwrap();
        let next = Saved {
            ics_feeds: saved.ics_feeds.clone(),
            ..Saved::default()
        };
        Runtime::save(&state, &next)?;
        *saved = next;
        drop(saved);
        state.store().clear_calendar_sync()?;
        *state.calendar.report.lock().unwrap() = RunnerStatus::default();
        status(&state).map(Json)
    })
    .await
}

/// Subscribes to a read-only `.ics` / `webcal://` feed on the server, validating and
/// fetching it immediately.
pub async fn add_ics(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(input): Json<IcsFeedInput>,
) -> ApiResult<Json<RunnerStatus>> {
    own_space_only(&state, authorize(&state, &headers, Scope::Sync)?)?;
    blocking(move || {
        let url = ics_feed::normalize_feed_url(&input.url)
            .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, e))?;
        let now = now_ms();
        let fetched = ics_feed::fetch_feed(
            &url,
            None,
            None,
            now - EVENTS_PAST_MS,
            now + EVENTS_AHEAD_MS,
        )
        .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, e))?;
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
            name: name.clone(),
            color: input.color.filter(|c| !c.trim().is_empty()),
            shown: true,
            etag,
            last_modified,
        };
        let _gate = state.calendar.gate.lock().unwrap();
        {
            let mut saved = state.calendar.saved.lock().unwrap();
            saved.ics_feeds.push(feed.clone());
            Runtime::save(&state, &saved)?;
        }
        {
            let store = state.store();
            store.upsert_ics_source(&feed.id, &feed.name, feed.color.as_deref(), true)?;
            store.replace_ics_events(&feed.id, &events, now)?;
        }
        state.calendar.ics_errors.lock().unwrap().remove(&feed.id);
        status(&state).map(Json)
    })
    .await
}

/// Updates a subscribed `.ics` feed's name, color, or shown state on the server.
pub async fn update_ics(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(update): Json<IcsFeedUpdate>,
) -> ApiResult<Json<RunnerStatus>> {
    own_space_only(&state, authorize(&state, &headers, Scope::Sync)?)?;
    blocking(move || {
        let _gate = state.calendar.gate.lock().unwrap();
        let (feed, turned_on) = {
            let mut saved = state.calendar.saved.lock().unwrap();
            let Some(feed) = saved.ics_feeds.iter_mut().find(|f| f.id == id) else {
                return Err(ApiError::new(StatusCode::NOT_FOUND, "no such .ics feed"));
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
            Runtime::save(&state, &saved)?;
            (updated, turned_on)
        };
        state
            .store()
            .upsert_ics_source(&feed.id, &feed.name, feed.color.as_deref(), feed.shown)?;
        if turned_on {
            state.calendar.kick();
        }
        status(&state).map(Json)
    })
    .await
}

/// Removes a subscribed `.ics` feed and its cached events from the server.
pub async fn remove_ics(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Json<RunnerStatus>> {
    own_space_only(&state, authorize(&state, &headers, Scope::Sync)?)?;
    blocking(move || {
        let _gate = state.calendar.gate.lock().unwrap();
        {
            let mut saved = state.calendar.saved.lock().unwrap();
            let before = saved.ics_feeds.len();
            saved.ics_feeds.retain(|f| f.id != id);
            if saved.ics_feeds.len() == before {
                return Err(ApiError::new(StatusCode::NOT_FOUND, "no such .ics feed"));
            }
            Runtime::save(&state, &saved)?;
        }
        state.store().remove_ics_source(&id)?;
        state.calendar.ics_errors.lock().unwrap().remove(&id);
        status(&state).map(Json)
    })
    .await
}
pub async fn transfer(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(request): Json<RunnerRequest>,
) -> ApiResult<Json<RunnerTransfer>> {
    // Handing back answers with the stored account, password or refresh token included:
    // only whoever runs the server may, never a team member.
    own_space_only(&state, authorize(&state, &headers, Scope::Sync)?)?;
    blocking(move || {
        let _gate = state.calendar.gate.lock().unwrap();
        if request.device_id.trim().is_empty() {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "device id is required",
            ));
        }
        let mut saved = state.calendar.saved.lock().unwrap();
        if saved.expires_at > now_ms()
            && saved
                .device_id
                .as_ref()
                .is_some_and(|id| *id != request.device_id)
        {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "another device is syncing Calendar; try again after it finishes",
            ));
        }
        // One account at a time: the request's (Google or CalDAV) replaces the saved one,
        // except when handing back, where the server's copy is the newer.
        let in_request = request.credentials.is_some() || request.caldav.is_some();
        let in_saved = saved.credentials.is_some() || saved.caldav.is_some();
        let (credentials, caldav) =
            if (request.runner == CalendarRunner::ThisDevice && in_saved) || !in_request {
                (saved.credentials.clone(), saved.caldav.clone())
            } else {
                (request.credentials, request.caldav)
            };
        let google_ok = credentials.as_ref().is_some_and(|c| {
            !c.client_id.is_empty() && !c.client_secret.is_empty() && !c.refresh_token.is_empty()
        });
        let caldav_ok = caldav.as_ref().is_some_and(CaldavCredentials::is_complete);
        if !google_ok && !caldav_ok {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "connect a calendar account (Google or CalDAV) on this device first",
            ));
        }
        let (credentials, caldav) = if caldav_ok {
            (None, caldav)
        } else {
            (credentials, None)
        };
        let returned_ics = if request.runner == CalendarRunner::ThisDevice {
            saved.ics_feeds.clone()
        } else {
            Vec::new()
        };
        let next_ics = if request.runner == CalendarRunner::Server {
            let mut merged = saved.ics_feeds.clone();
            for feed in request.ics_feeds {
                if !merged.iter().any(|existing| existing.id == feed.id) {
                    merged.push(feed);
                }
            }
            merged
        } else {
            Vec::new()
        };
        let next = Saved {
            runner: request.runner,
            credentials: credentials.clone(),
            caldav: caldav.clone(),
            ics_feeds: next_ics,
            device_id: if request.runner == CalendarRunner::ThisDevice {
                Some(request.device_id)
            } else {
                None
            },
            expires_at: if request.runner == CalendarRunner::ThisDevice {
                now_ms() + LEASE_MS
            } else {
                0
            },
        };
        Runtime::save(&state, &next)?;
        *saved = next;
        drop(saved);
        // Relink by the private event key before creating any events on the new runner.
        state.store().clear_calendar_sync()?;
        if request.runner == CalendarRunner::ThisDevice {
            state.store().prune_ics_sources(&[])?;
        }
        state.calendar.kick();
        Ok(Json(RunnerTransfer {
            status: status(&state)?,
            credentials: if request.runner == CalendarRunner::ThisDevice {
                credentials
            } else {
                None
            },
            caldav: if request.runner == CalendarRunner::ThisDevice {
                caldav
            } else {
                None
            },
            ics_feeds: returned_ics,
        }))
    })
    .await
}
pub async fn lease(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(request): Json<CalendarLease>,
) -> ApiResult<Json<bool>> {
    let member = team_member(&state, authorize(&state, &headers, Scope::Sync)?);
    blocking(move || {
        if let Some(member) = member {
            return Ok(Json(member_lease(&state, &member.id, &request)?));
        }
        let _gate = state.calendar.gate.lock().unwrap();
        let mut saved = state.calendar.saved.lock().unwrap();
        if request.device_id.trim().is_empty() {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "device id is required",
            ));
        }
        if saved.runner == CalendarRunner::Server {
            return Ok(Json(false));
        }
        if saved.expires_at > now_ms()
            && saved
                .device_id
                .as_ref()
                .is_some_and(|id| *id != request.device_id)
        {
            return Ok(Json(false));
        }
        let next = Saved {
            runner: saved.runner,
            credentials: saved.credentials.clone(),
            caldav: saved.caldav.clone(),
            ics_feeds: saved.ics_feeds.clone(),
            device_id: if request.release {
                None
            } else {
                Some(request.device_id)
            },
            expires_at: if request.release {
                0
            } else {
                now_ms() + LEASE_MS
            },
        };
        Runtime::save(&state, &next)?;
        *saved = next;
        Ok(Json(true))
    })
    .await
}
pub async fn sync_now(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<RunnerStatus>> {
    own_space_only(&state, authorize(&state, &headers, Scope::Sync)?)?;
    state.calendar.kick();
    blocking(move || status(&state).map(Json)).await
}
pub async fn shown(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(request): Json<CalendarShown>,
) -> ApiResult<Json<RunnerStatus>> {
    own_space_only(&state, authorize(&state, &headers, Scope::Sync)?)?;
    blocking(move || {
        state
            .store()
            .set_calendar_shown(&request.calendar_id, request.shown)?;
        state.calendar.kick();
        status(&state).map(Json)
    })
    .await
}
pub async fn events(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(range): Query<EventRange>,
) -> ApiResult<Json<Vec<CalendarEvent>>> {
    own_space_only(&state, authorize(&state, &headers, Scope::Sync)?)?;
    blocking(move || {
        state
            .store()
            .calendar_events(&range)
            .map(Json)
            .map_err(Into::into)
    })
    .await
}
/// A team member's lease: one of their devices syncs their calendar at a time, as the
/// server's lease does for its own space.
fn member_lease(state: &AppState, user_id: &str, request: &CalendarLease) -> ApiResult<bool> {
    if request.device_id.trim().is_empty() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "device id is required",
        ));
    }
    let mut leases = state.calendar.member_leases.lock().unwrap();
    let now = now_ms();
    if let Some((device, expires_at)) = leases.get(user_id)
        && *expires_at > now
        && *device != request.device_id
    {
        return Ok(false);
    }
    if request.release {
        leases.remove(user_id);
    } else {
        leases.insert(
            user_id.to_owned(),
            (request.device_id.clone(), now + LEASE_MS),
        );
    }
    Ok(true)
}
/// The gate makes handoffs wait for the in-flight calendar request to finish.
pub fn cycle_with(state: &AppState, provider: &mut impl CalendarProvider) -> ApiResult<()> {
    let _gate = state.calendar.gate.lock().unwrap();
    cycle_locked(state, provider)
}
fn cycle_locked(state: &AppState, provider: &mut impl CalendarProvider) -> ApiResult<()> {
    if state.calendar.saved.lock().unwrap().runner != CalendarRunner::Server {
        return Ok(());
    }
    state.calendar.report.lock().unwrap().syncing = true;
    let now = now_ms();
    let result = taskmaster_core::calendar::sync(&*state.store, provider, now, &utc_date(now));
    let mut report = state.calendar.report.lock().unwrap();
    report.syncing = false;
    match result {
        Ok(result) => {
            report.last_sync_at = Some(now);
            report.last_report = Some(result);
            report.last_error = None;
        }
        Err(e) => {
            report.last_error = Some(e.to_string());
            return Err(e.into());
        }
    }
    let _ = state.heads.send(state.store().last_seq()?);
    Ok(())
}
#[derive(Clone, PartialEq, Eq)]
struct CaldavKey {
    server_url: String,
    username: String,
    password: String,
}

impl CaldavKey {
    fn from_creds(c: &CaldavCredentials) -> Self {
        Self {
            server_url: c.server_url.clone(),
            username: c.username.clone(),
            password: c.password.clone(),
        }
    }
}

/// Keeps the active provider alive across sync cycles so Google reuses its cached access
/// token and CalDAV keeps its ETag map, UID map and monotonic clock.
enum CachedProvider {
    Google(GoogleCredentials, GoogleCalendar),
    Caldav(CaldavKey, Box<CaldavCalendar>),
}

impl CachedProvider {
    fn google_for(&mut self, creds: &GoogleCredentials) -> &mut GoogleCalendar {
        if !matches!(self, Self::Google(k, _) if k == creds) {
            *self = Self::Google(
                creds.clone(),
                GoogleCalendar::new(&creds.client_id, &creds.client_secret, &creds.refresh_token),
            );
        }
        match self {
            Self::Google(_, provider) => provider,
            Self::Caldav(..) => unreachable!(),
        }
    }

    fn matches_caldav(&self, key: &CaldavKey) -> bool {
        matches!(self, Self::Caldav(k, _) if k == key)
    }
}

pub fn spawn(state: Arc<AppState>) {
    std::thread::spawn(move || {
        let mut last = Instant::now() - Duration::from_secs(300);
        let mut cached: Option<CachedProvider> = None;
        loop {
            std::thread::sleep(Duration::from_secs(2));
            if !state.calendar.kick.swap(false, Ordering::Relaxed)
                && last.elapsed() < Duration::from_secs(300)
            {
                continue;
            }
            last = Instant::now();
            let _gate = state.calendar.gate.lock().unwrap();
            let (credentials, caldav, mut ics_feeds) = {
                let saved = state.calendar.saved.lock().unwrap();
                let (creds, dav) = if saved.runner == CalendarRunner::Server {
                    (saved.credentials.clone(), saved.caldav.clone())
                } else {
                    (None, None)
                };
                (creds, dav, saved.ics_feeds.clone())
            };
            if let Some(c) = caldav {
                cycle_caldav(&state, &mut cached, c);
            } else if let Some(c) = credentials {
                let provider = match &mut cached {
                    Some(existing) => existing.google_for(&c),
                    None => cached
                        .insert(CachedProvider::Google(
                            c.clone(),
                            GoogleCalendar::new(&c.client_id, &c.client_secret, &c.refresh_token),
                        ))
                        .google_for(&c),
                };
                if let Err(e) = cycle_locked(&state, provider) {
                    eprintln!("server Calendar sync failed: {}", e.1);
                }
            } else {
                cached = None;
            }
            if !ics_feeds.is_empty() {
                let mut errors = state.calendar.ics_errors.lock().unwrap().clone();
                let changed =
                    ics_feed::sync_feeds(&*state.store, &mut ics_feeds, &mut errors, now_ms());
                *state.calendar.ics_errors.lock().unwrap() = errors;
                if changed {
                    let mut saved = state.calendar.saved.lock().unwrap();
                    for updated in &ics_feeds {
                        if let Some(target) =
                            saved.ics_feeds.iter_mut().find(|f| f.id == updated.id)
                        {
                            target.name = updated.name.clone();
                            target.etag = updated.etag.clone();
                            target.last_modified = updated.last_modified.clone();
                        }
                    }
                    if let Err(e) = Runtime::save(&state, &saved) {
                        eprintln!("cannot save updated .ics feed headers: {}", e.1);
                    }
                }
            }
        }
    });
}

/// One CalDAV round, reusing the cached provider while credentials stay the same; a
/// calendar home found again (it can move) is saved for the next restart.
fn cycle_caldav(state: &AppState, cached: &mut Option<CachedProvider>, c: CaldavCredentials) {
    let key = CaldavKey::from_creds(&c);
    if !cached.as_ref().is_some_and(|p| p.matches_caldav(&key)) {
        let account = caldav::Account {
            server_url: c.server_url.clone(),
            username: c.username.clone(),
            password: c.password.clone(),
        };
        match CaldavCalendar::new(account, c.home_url.as_deref()) {
            Ok(p) => *cached = Some(CachedProvider::Caldav(key, Box::new(p))),
            Err(e) => {
                *cached = None;
                let error = taskmaster_core::Error::from(e).to_string();
                state.calendar.report.lock().unwrap().last_error = Some(error);
                return;
            }
        }
    }
    let Some(CachedProvider::Caldav(_, provider)) = cached.as_mut() else {
        return;
    };
    if let Err(e) = cycle_locked(state, provider.as_mut()) {
        eprintln!("server Calendar sync failed: {}", e.1);
    }
    let home = provider.home_url().map(str::to_owned);
    if home.is_some() && home != c.home_url {
        let mut saved = state.calendar.saved.lock().unwrap();
        if let Some(stored) = saved.caldav.as_mut().filter(|s| s.username == c.username) {
            stored.home_url = home;
            let next = Saved {
                runner: saved.runner,
                credentials: saved.credentials.clone(),
                caldav: saved.caldav.clone(),
                ics_feeds: saved.ics_feeds.clone(),
                device_id: saved.device_id.clone(),
                expires_at: saved.expires_at,
            };
            if let Err(e) = Runtime::save(state, &next) {
                eprintln!("cannot save the calendar home: {}", e.1);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_cache_reuses_matching_credentials_and_replaces_changed_ones() {
        let g1 = GoogleCredentials {
            client_id: "cid".into(),
            client_secret: "sec".into(),
            refresh_token: "rt1".into(),
        };
        let g2 = GoogleCredentials {
            refresh_token: "rt2".into(),
            ..g1.clone()
        };
        let mut cache = CachedProvider::Google(
            g1.clone(),
            GoogleCalendar::new(&g1.client_id, &g1.client_secret, &g1.refresh_token),
        );
        let ptr1 = cache.google_for(&g1) as *const GoogleCalendar;
        let ptr2 = cache.google_for(&g1) as *const GoogleCalendar;
        assert_eq!(ptr1, ptr2, "unchanged Google credentials reuse the client");
        let _ = cache.google_for(&g2);
        assert!(matches!(&cache, CachedProvider::Google(k, _) if k == &g2));

        let c1 = CaldavCredentials {
            server_url: "https://caldav.icloud.com".into(),
            username: "me@icloud.com".into(),
            password: "pw1".into(),
            home_url: None,
        };
        let c1_moved_home = CaldavCredentials {
            home_url: Some("https://p42-caldav.icloud.com/123/calendars/".into()),
            ..c1.clone()
        };
        let c2 = CaldavCredentials {
            password: "pw2".into(),
            ..c1.clone()
        };
        let dav = CaldavCalendar::new(
            caldav::Account {
                server_url: c1.server_url.clone(),
                username: c1.username.clone(),
                password: c1.password.clone(),
            },
            None,
        )
        .unwrap();
        let cache = CachedProvider::Caldav(CaldavKey::from_creds(&c1), Box::new(dav));
        assert!(cache.matches_caldav(&CaldavKey::from_creds(&c1_moved_home)));
        assert!(!cache.matches_caldav(&CaldavKey::from_creds(&c2)));
    }
}
