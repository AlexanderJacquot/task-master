//! What devices and the server exchange for the live layer of a team board (ADR 043):
//! cursors, drags and strokes as they happen. None of it is stored. The server passes the
//! frames on without reading them; what they mean is between the boards' front ends.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::model::Id;

/// The most a device sends in one go, in bytes.
pub const LIVE_MAX_BYTES: usize = 8 * 1024;
/// The most batches a device sends per second.
pub const LIVE_MAX_RATE: u32 = 15;
/// A device that says nothing for this long has left.
pub const LIVE_TIMEOUT_MS: u64 = 20_000;

/// A device on a board. `peer` names one opening of the board on one device; `user` is the
/// member it belongs to, as the server knows them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct LivePeer {
    pub peer: String,
    pub user: Id,
}

/// `POST /team/live/{board_id}`: frames of one device; none at all says it is still there.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct LivePost {
    pub peer: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub frames: Vec<Value>,
    /// The board was closed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub leave: bool,
}

/// Frames of another device, as the stream sends them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveFrames {
    pub peer: String,
    pub user: Id,
    pub frames: Vec<Value>,
}
