//! The desktop's side of the live layer (ADR 043): what happens on the open team board
//! right now (cursors, drags, strokes), passed between the page and the server's relay.
//! Nothing is stored, nothing waits for it, and a personal board never comes here.
//!
//! The page sends one batch at a time and sends the next when this one is through, so a
//! slow network makes fewer frames, not a queue of them.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use taskmaster_client::{Client, Error, LiveEvent};
use taskmaster_core::{Id, LivePeer, LivePost};
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

use crate::{AppState, CommandResult, MAIN_WINDOW, internal, invalid, server_sync};

/// This often the server hears of a board's device even when its page has nothing to say (a
/// hidden window's timers sleep).
const PING: Duration = Duration::from_secs(6);
const FIRST_PAUSE: Duration = Duration::from_millis(500);
const LAST_PAUSE: Duration = Duration::from_secs(30);

/// What the page hears of a team board.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, Event)]
pub struct LiveUpdate {
    pub board_id: Id,
    pub event: LiveUpdateEvent,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case", tag = "type")]
pub enum LiveUpdateEvent {
    /// Who is on the board; `me` is this device.
    Roster { me: String, peers: Vec<LivePeer> },
    /// What another device sends: a JSON array the page reads (and checks).
    Frames {
        peer: String,
        user: Id,
        frames: String,
    },
    /// The connection is lost; a roster says when it is back.
    Down,
}

struct Session {
    /// A newer session ends the threads of an older one.
    id: u64,
    board: Id,
    peer: String,
    /// Kept for its connection, once there is a server to talk to.
    client: Option<Client>,
}

/// The team board that is open, if any.
#[derive(Default)]
pub struct LiveRuntime {
    session: Mutex<Option<Session>>,
    last: AtomicU64,
}

impl LiveRuntime {
    fn session(&self) -> MutexGuard<'_, Option<Session>> {
        self.session.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn is_current(&self, id: u64) -> bool {
        self.session().as_ref().is_some_and(|s| s.id == id)
    }

    /// Where the frames of the open board go, if it is this one and there is a server.
    fn target(&self, board: &str) -> Option<(Client, String)> {
        let session = self.session();
        let s = session.as_ref().filter(|s| s.board == board)?;
        Some((s.client.clone()?, s.peer.clone()))
    }

    /// Takes the open board's place; returns the new session and what was open.
    fn replace(&self, board: Option<Id>) -> (u64, Option<Session>) {
        let id = self.last.fetch_add(1, Ordering::SeqCst) + 1;
        let next = board.map(|board| Session {
            id,
            board,
            peer: taskmaster_core::new_id(),
            client: None,
        });
        (id, std::mem::replace(&mut *self.session(), next))
    }
}

/// Tells the server a board was closed, without waiting for it.
fn say_bye(left: Option<Session>) {
    let Some((client, left)) = left.and_then(|s| Some((s.client.clone()?, s))) else {
        return;
    };
    std::thread::spawn(move || {
        let bye = LivePost {
            peer: left.peer,
            leave: true,
            ..LivePost::default()
        };
        // Else the server notices in a few seconds.
        let _ = client.live_send(&left.board, &bye);
    });
}

fn start(app: &AppHandle, board: Id) -> std::io::Result<()> {
    let (id, left) = app.state::<AppState>().live.replace(Some(board));
    say_bye(left);
    let handle = app.clone();
    std::thread::Builder::new()
        .name("live-events".into())
        .spawn(move || watch(&handle, id))?;
    let handle = app.clone();
    std::thread::Builder::new()
        .name("live-ping".into())
        .spawn(move || ping(&handle, id))?;
    Ok(())
}

/// Follows the board until it is closed, joining again after a pause when the connection
/// is lost.
fn watch(app: &AppHandle, id: u64) {
    let state = app.state::<AppState>();
    let mut pause = FIRST_PAUSE;
    let mut up = false;
    loop {
        let client = server_sync::team_client(&state);
        let (board, peer) = {
            let mut session = state.live.session();
            let Some(s) = session.as_mut().filter(|s| s.id == id) else {
                return;
            };
            s.client.clone_from(&client);
            (s.board.clone(), s.peer.clone())
        };
        let say = |event: LiveUpdateEvent| {
            let update = LiveUpdate {
                board_id: board.clone(),
                event,
            };
            let _ = update.emit_to(app, MAIN_WINDOW);
        };
        let mut heard = false;
        if let Some(client) = client {
            // Its end is a lost connection whatever the reason: not joined yet (the board is
            // on its way to the server), an older server, offline.
            let _ = client.watch_live(&board, &peer, |event| {
                if !state.live.is_current(id) {
                    return false;
                }
                heard = true;
                match event {
                    LiveEvent::Roster(peers) => say(LiveUpdateEvent::Roster {
                        me: peer.clone(),
                        peers,
                    }),
                    LiveEvent::Frames(f) => {
                        if let Ok(frames) = serde_json::to_string(&f.frames) {
                            say(LiveUpdateEvent::Frames {
                                peer: f.peer,
                                user: f.user,
                                frames,
                            });
                        }
                    }
                    LiveEvent::Alive => {}
                }
                true
            });
        }
        if !state.live.is_current(id) {
            return;
        }
        if heard {
            // It worked until now (streams are renewed from time to time): nobody needs to
            // see others leave and come back.
            up = true;
            pause = FIRST_PAUSE;
        } else if std::mem::take(&mut up) {
            say(LiveUpdateEvent::Down);
        }
        std::thread::sleep(pause);
        if !heard {
            pause = (pause * 2).min(LAST_PAUSE);
        }
    }
}

/// Keeps the board's device known to the server.
fn ping(app: &AppHandle, id: u64) {
    let state = app.state::<AppState>();
    let mut refused = 0;
    loop {
        std::thread::sleep(PING);
        let board = {
            let session = state.live.session();
            match session.as_ref().filter(|s| s.id == id) {
                Some(s) => s.board.clone(),
                None => return,
            }
        };
        let Some((client, peer)) = state.live.target(&board) else {
            continue;
        };
        let here = LivePost {
            peer,
            ..LivePost::default()
        };
        refused = match client.live_send(&board, &here) {
            Err(Error::Http(410, _)) => refused + 1,
            _ => 0,
        };
        // The server took this device for gone and its stream does not end: the connection
        // died without a word (the computer slept).
        if refused >= 3 && state.live.is_current(id) {
            if let Err(e) = start(app, board) {
                eprintln!("cannot follow the board again: {e}");
            }
            return;
        }
    }
}

/// Joins a team board's live layer, leaving the one joined before.
#[tauri::command]
#[specta::specta]
pub fn live_join(app: AppHandle, board_id: Id) -> CommandResult<()> {
    start(&app, board_id).map_err(|e| internal(e.to_string()))
}

/// Sends frames (a JSON array) to the others on the board; done when the server has them.
#[tauri::command]
#[specta::specta]
pub async fn live_send(app: AppHandle, board_id: Id, frames: String) -> CommandResult<()> {
    let frames = serde_json::from_str(&frames).map_err(|e| invalid(e.to_string()))?;
    let (client, peer) = app
        .state::<AppState>()
        .live
        .target(&board_id)
        .ok_or_else(|| invalid("this board's live layer is not joined"))?;
    let post = LivePost {
        peer,
        frames,
        leave: false,
    };
    tauri::async_runtime::spawn_blocking(move || client.live_send(&board_id, &post))
        .await
        .map_err(|e| internal(e.to_string()))?
        .map_err(|e| internal(e.to_string()))
}

/// Leaves a board's live layer, if it is the one joined.
#[tauri::command]
#[specta::specta]
pub fn live_leave(app: AppHandle, board_id: Id) {
    let state = app.state::<AppState>();
    let joined = state
        .live
        .session()
        .as_ref()
        .is_some_and(|s| s.board == board_id);
    if joined {
        say_bye(state.live.replace(None).1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_newer_board_takes_the_older_ones_place() {
        let live = LiveRuntime::default();
        let (first, before) = live.replace(Some("a".into()));
        assert!(before.is_none() && live.is_current(first));
        assert!(live.target("a").is_none(), "no server yet");
        if let Some(s) = live.session().as_mut() {
            s.client = Some(Client::new("http://127.0.0.1:1", None));
        }
        assert!(live.target("a").is_some() && live.target("b").is_none());
        let (second, before) = live.replace(Some("b".into()));
        assert_eq!(before.map(|s| s.board).as_deref(), Some("a"));
        assert!(!live.is_current(first) && live.is_current(second));
        let (_, before) = live.replace(None);
        assert_eq!(before.map(|s| s.id), Some(second));
        assert!(!live.is_current(second));
    }
}
