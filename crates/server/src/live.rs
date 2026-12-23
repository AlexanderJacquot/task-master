//! The live layer of team boards (ADR 043): a relay that passes the frames of the devices
//! on a board (cursors, drags, strokes in progress) to each other. Held in memory only:
//! frames are never stored, and read only for their kind (a viewer's edits are left out,
//! ADR 048); a restart forgets who was where.
//!
//! Frames come up as small POSTs and go down as server-sent events. A device is on a board
//! while its stream is open and it says something at least every [`LIVE_TIMEOUT_MS`].

use std::collections::{BTreeMap, HashMap};
use std::convert::Infallible;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use axum::Json;
use axum::Router;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::routing::{get, post};
use futures_util::Stream;
use serde::Deserialize;
use taskmaster_core::{
    LIVE_MAX_BYTES, LIVE_MAX_RATE, LIVE_TIMEOUT_MS, LiveFrames, LivePeer, LivePost, Space,
};
use tokio::sync::broadcast;

use crate::auth::User;
use crate::{ApiError, ApiResult, AppState, blocking, replica};

/// Devices on one board at most.
const MAX_PEERS: usize = 64;
/// Batches a slow reader may be behind before it misses some.
const BACKLOG: usize = 256;
/// How often a stream looks for devices that went silent, and whether it may go on.
const CHECK: Duration = Duration::from_secs(5);

#[derive(Clone)]
enum Message {
    /// Someone came or left.
    Roster,
    Frames {
        peer: Arc<str>,
        json: Arc<str>,
    },
    /// The server is shutting down.
    Close,
}

struct Peer {
    user: String,
    /// The stream it listens to: a newer one takes its place.
    stream: u64,
    seen: Instant,
    /// Batches it may still send, filled again as time passes.
    allowance: f64,
    allowance_at: Instant,
}

struct Room {
    peers: BTreeMap<String, Peer>,
    out: broadcast::Sender<Message>,
}

/// Why a device is turned away.
#[derive(Debug, PartialEq, Eq)]
enum Refusal {
    /// It has not joined, or was taken for gone.
    NotHere,
    /// The peer is another member's.
    NotYours,
    TooFast,
    Full,
}

impl From<Refusal> for ApiError {
    fn from(refusal: Refusal) -> Self {
        let (status, message) = match refusal {
            Refusal::NotHere => (StatusCode::GONE, "join the board first"),
            Refusal::NotYours => (StatusCode::FORBIDDEN, "this peer is another member's"),
            Refusal::TooFast => (StatusCode::TOO_MANY_REQUESTS, "too many frames"),
            Refusal::Full => (
                StatusCode::SERVICE_UNAVAILABLE,
                "too many devices are on this board",
            ),
        };
        ApiError::new(status, message)
    }
}

/// The boards someone is on.
#[derive(Default)]
pub struct Live {
    rooms: Mutex<HashMap<String, Room>>,
    streams: std::sync::atomic::AtomicU64,
}

impl Live {
    fn rooms(&self) -> MutexGuard<'_, HashMap<String, Room>> {
        self.rooms.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Puts a device on a board. Joining again replaces its earlier stream.
    fn join(
        &self,
        board: &str,
        peer: &str,
        user: &str,
        now: Instant,
    ) -> Result<(u64, broadcast::Receiver<Message>), Refusal> {
        let mut rooms = self.rooms();
        if let Some(room) = rooms.get(board) {
            match room.peers.get(peer) {
                Some(p) if p.user != user => return Err(Refusal::NotYours),
                None if room.peers.len() >= MAX_PEERS => return Err(Refusal::Full),
                _ => {}
            }
        }
        let room = rooms.entry(board.to_owned()).or_insert_with(|| Room {
            peers: BTreeMap::new(),
            out: broadcast::channel(BACKLOG).0,
        });
        let stream = self
            .streams
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        room.peers.insert(
            peer.to_owned(),
            Peer {
                user: user.to_owned(),
                stream,
                seen: now,
                allowance: f64::from(LIVE_MAX_RATE),
                allowance_at: now,
            },
        );
        // Subscribed after telling the others: the stream starts with the roster anyway.
        let _ = room.out.send(Message::Roster);
        Ok((stream, room.out.subscribe()))
    }

    /// Passes a device's frames to the others on the board.
    fn relay(
        &self,
        board: &str,
        peer: &str,
        user: &str,
        frames: Vec<serde_json::Value>,
        now: Instant,
    ) -> Result<(), Refusal> {
        let mut rooms = self.rooms();
        let room = rooms.get_mut(board).ok_or(Refusal::NotHere)?;
        let p = room.peers.get_mut(peer).ok_or(Refusal::NotHere)?;
        if p.user != user {
            return Err(Refusal::NotYours);
        }
        p.seen = now;
        let rate = f64::from(LIVE_MAX_RATE);
        let since = now.saturating_duration_since(p.allowance_at).as_secs_f64();
        p.allowance = (p.allowance + since * rate).min(rate);
        p.allowance_at = now;
        if p.allowance < 1.0 {
            return Err(Refusal::TooFast);
        }
        p.allowance -= 1.0;
        if frames.is_empty() {
            return Ok(());
        }
        let batch = LiveFrames {
            peer: peer.to_owned(),
            user: user.to_owned(),
            frames,
        };
        if let Ok(json) = serde_json::to_string(&batch) {
            let _ = room.out.send(Message::Frames {
                peer: peer.into(),
                json: json.into(),
            });
        }
        Ok(())
    }

    /// Takes a device off a board; with `stream`, only if it still listens to that one.
    /// The last to leave takes the room along.
    fn leave(&self, board: &str, peer: &str, stream: Option<u64>) {
        let mut rooms = self.rooms();
        let Some(room) = rooms.get_mut(board) else {
            return;
        };
        let gone = room
            .peers
            .get(peer)
            .is_some_and(|p| stream.is_none_or(|s| s == p.stream));
        if !gone {
            return;
        }
        room.peers.remove(peer);
        let _ = room.out.send(Message::Roster);
        if room.peers.is_empty() {
            rooms.remove(board);
        }
    }

    /// A device closed the board: its own only. Never too fast, unlike frames.
    fn close_peer(&self, board: &str, peer: &str, user: &str) -> Result<(), Refusal> {
        match self.rooms().get(board).and_then(|r| r.peers.get(peer)) {
            None => return Ok(()),
            Some(p) if p.user != user => return Err(Refusal::NotYours),
            Some(_) => {}
        }
        self.leave(board, peer, None);
        Ok(())
    }

    /// Takes off the devices that went silent.
    fn sweep(&self, board: &str, now: Instant) {
        let mut rooms = self.rooms();
        let Some(room) = rooms.get_mut(board) else {
            return;
        };
        let timeout = Duration::from_millis(LIVE_TIMEOUT_MS);
        let before = room.peers.len();
        room.peers
            .retain(|_, p| now.saturating_duration_since(p.seen) < timeout);
        if room.peers.len() != before {
            let _ = room.out.send(Message::Roster);
        }
        if room.peers.is_empty() {
            rooms.remove(board);
        }
    }

    /// Who is on a board, if this stream still is.
    fn roster(&self, board: &str, peer: &str, stream: u64) -> Option<Vec<LivePeer>> {
        let rooms = self.rooms();
        let room = rooms.get(board)?;
        if room.peers.get(peer)?.stream != stream {
            return None;
        }
        Some(
            room.peers
                .iter()
                .map(|(peer, p)| LivePeer {
                    peer: peer.clone(),
                    user: p.user.clone(),
                })
                .collect(),
        )
    }

    /// Ends every stream, so the server can stop.
    pub fn close(&self) {
        for room in self.rooms().values() {
            let _ = room.out.send(Message::Close);
        }
    }

    /// Boards with someone on them.
    pub fn open_boards(&self) -> usize {
        self.rooms().len()
    }
}

/// The routes; the caller checks the token before bodies are read.
pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/team/live/{board_id}",
            post(send).layer(DefaultBodyLimit::max(LIVE_MAX_BYTES)),
        )
        .route("/team/live/{board_id}/events", get(events))
}

async fn send(
    State(state): State<Arc<AppState>>,
    Path(board): Path<String>,
    headers: HeaderMap,
    Json(batch): Json<LivePost>,
) -> ApiResult<StatusCode> {
    let user = member(&state, &headers).await?;
    let frames = if user.role.can_edit() {
        batch.frames
    } else {
        batch.frames.into_iter().filter(only_presence).collect()
    };
    let user = user.id;
    if batch.leave {
        state.live.close_peer(&board, &batch.peer, &user)?;
    } else {
        state
            .live
            .relay(&board, &batch.peer, &user, frames, Instant::now())?;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Frames that say where someone is and what they point at; the others show an edit, which a
/// viewer cannot make (ADR 048): the server would refuse the change behind it.
const PRESENCE: &[&str] = &["cursor", "view", "select", "laser"];

fn only_presence(frame: &serde_json::Value) -> bool {
    frame
        .get("t")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|t| PRESENCE.contains(&t))
}

/// The member a request comes from.
async fn member(state: &Arc<AppState>, headers: &HeaderMap) -> ApiResult<User> {
    let state = state.clone();
    let headers = headers.clone();
    blocking(move || {
        let (_, user) = replica(&state, &headers, Space::Team)?;
        user.ok_or_else(|| ApiError::new(StatusCode::FORBIDDEN, "not a team member"))
    })
    .await
}

#[derive(Deserialize)]
struct Joining {
    peer: String,
}

/// One open stream; dropped when its connection ends.
struct Listening {
    state: Arc<AppState>,
    headers: HeaderMap,
    board: String,
    peer: String,
    stream: u64,
    receiver: broadcast::Receiver<Message>,
    check: tokio::time::Interval,
    /// The roster is still to be sent.
    first: bool,
}

impl Drop for Listening {
    fn drop(&mut self) {
        self.state
            .live
            .leave(&self.board, &self.peer, Some(self.stream));
    }
}

impl Listening {
    fn roster(&self) -> Option<Event> {
        let roster = self
            .state
            .live
            .roster(&self.board, &self.peer, self.stream)?;
        let json = serde_json::to_string(&roster).ok()?;
        Some(Event::default().event("roster").data(json))
    }

    /// The next event; `None` ends the stream.
    async fn next(&mut self) -> Option<Event> {
        if std::mem::take(&mut self.first) {
            return self.roster();
        }
        loop {
            tokio::select! {
                message = self.receiver.recv() => match message {
                    Ok(Message::Frames { peer, .. }) if *peer == *self.peer => {}
                    Ok(Message::Frames { json, .. }) => {
                        return Some(Event::default().event("frames").data(&*json));
                    }
                    // A reader that missed some may have missed a change of the roster.
                    Ok(Message::Roster) | Err(broadcast::error::RecvError::Lagged(_)) => {
                        return self.roster();
                    }
                    Ok(Message::Close) | Err(broadcast::error::RecvError::Closed) => return None,
                },
                _ = self.check.tick() => {
                    self.state.live.sweep(&self.board, Instant::now());
                    // Taken off the board (silent, or replaced), or no longer a member.
                    self.state.live.roster(&self.board, &self.peer, self.stream)?;
                    member(&self.state, &self.headers).await.ok()?;
                }
            }
        }
    }
}

async fn events(
    State(state): State<Arc<AppState>>,
    Path(board): Path<String>,
    Query(joining): Query<Joining>,
    headers: HeaderMap,
) -> ApiResult<Sse<impl Stream<Item = Result<Event, Infallible>>>> {
    let peer = joining.peer;
    let named = (1..=64).contains(&peer.len())
        && peer.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if !named {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "bad peer"));
    }
    let user = member(&state, &headers).await?.id;
    let shared = state.clone();
    let wanted = board.clone();
    let exists = blocking(move || {
        let team = shared.team.as_ref();
        Ok(team.map(|t| t.store().has_board(&wanted)).transpose()? == Some(true))
    })
    .await?;
    if !exists {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "no such team board"));
    }
    let (stream, receiver) = state.live.join(&board, &peer, &user, Instant::now())?;
    let listening = Listening {
        state,
        headers,
        board,
        peer,
        stream,
        receiver,
        check: tokio::time::interval(CHECK),
        first: true,
    };
    let stream = futures_util::stream::unfold(listening, |mut listening| async move {
        let event = listening.next().await?;
        Some((Ok(event), listening))
    });
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(5))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn users(live: &Live, board: &str, peer: &str, stream: u64) -> Vec<String> {
        live.roster(board, peer, stream)
            .unwrap_or_default()
            .into_iter()
            .map(|p| p.user)
            .collect()
    }

    #[test]
    fn rooms_come_and_go_with_their_devices() {
        let live = Live::default();
        let now = Instant::now();
        let (a, _ra) = live.join("b", "pa", "ada", now).unwrap();
        let (b, _rb) = live.join("b", "pb", "bob", now).unwrap();
        assert_eq!(users(&live, "b", "pa", a), ["ada", "bob"]);
        // The stream of an earlier connection ends after the new one began.
        let (again, _ra) = live.join("b", "pa", "ada", now).unwrap();
        live.leave("b", "pa", Some(a));
        assert_eq!(live.roster("b", "pa", a), None);
        assert_eq!(users(&live, "b", "pa", again), ["ada", "bob"]);
        live.leave("b", "pb", Some(b));
        live.leave("b", "pa", None);
        assert_eq!(live.open_boards(), 0);
    }

    #[test]
    fn nobody_speaks_for_another() {
        let live = Live::default();
        let now = Instant::now();
        let (_, _r) = live.join("b", "pa", "ada", now).unwrap();
        let one = || vec![json!({"t": "cursor"})];
        assert_eq!(
            live.join("b", "pa", "bob", now).err(),
            Some(Refusal::NotYours)
        );
        assert_eq!(
            live.relay("b", "pa", "bob", one(), now),
            Err(Refusal::NotYours)
        );
        assert_eq!(
            live.relay("b", "pb", "bob", one(), now),
            Err(Refusal::NotHere)
        );
        assert_eq!(
            live.relay("other", "pa", "ada", one(), now),
            Err(Refusal::NotHere)
        );
        assert_eq!(live.close_peer("b", "pa", "bob"), Err(Refusal::NotYours));
        for i in 0..MAX_PEERS - 1 {
            live.join("b", &format!("p{i}"), "bob", now).unwrap();
        }
        assert_eq!(
            live.join("b", "late", "bob", now).err(),
            Some(Refusal::Full)
        );
        assert!(live.join("b", "pa", "ada", now).is_ok(), "joining again");
    }

    #[test]
    fn a_device_sends_so_many_a_second() {
        let live = Live::default();
        let now = Instant::now();
        let (_, _r) = live.join("b", "pa", "ada", now).unwrap();
        let send = |at: Instant| live.relay("b", "pa", "ada", vec![json!(1)], at).is_ok();
        let burst = (0..40).filter(|_| send(now)).count();
        assert_eq!(burst, LIVE_MAX_RATE as usize);
        // Two seconds of one every 70 ms: all pass.
        let later = now + Duration::from_secs(1);
        let passed = (1..28)
            .filter(|i| send(later + Duration::from_millis(70 * i)))
            .count();
        assert_eq!(passed, 27);
        // Ten seconds of 40 a second.
        let start = now + Duration::from_secs(60);
        let passed = (0..400)
            .filter(|i| send(start + Duration::from_millis(25 * i)))
            .count();
        assert!((150..=165).contains(&passed), "{passed}");
    }

    #[test]
    fn silent_devices_are_taken_off() {
        let live = Live::default();
        let now = Instant::now();
        let (a, mut ra) = live.join("b", "pa", "ada", now).unwrap();
        let (b, _rb) = live.join("b", "pb", "bob", now).unwrap();
        while ra.try_recv().is_ok() {}
        let later = now + Duration::from_millis(LIVE_TIMEOUT_MS) - Duration::from_secs(1);
        live.relay("b", "pa", "ada", Vec::new(), later).unwrap();
        live.sweep("b", later);
        assert_eq!(users(&live, "b", "pb", b), ["ada", "bob"]);
        live.sweep("b", later + Duration::from_secs(2));
        assert_eq!(users(&live, "b", "pa", a), ["ada"]);
        assert_eq!(live.roster("b", "pb", b), None);
        assert!(matches!(ra.try_recv(), Ok(Message::Roster)), "said so");
        live.sweep("b", later + Duration::from_secs(60));
        assert_eq!(live.open_boards(), 0);
    }
}
