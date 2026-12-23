//! task-master core: all logic and data live here.
//!
//! Front ends (the Tauri desktop shell now; a CLI, an MCP server and a sync server later)
//! are thin adapters over [`Store`]. Every write is a [`Command`] run by
//! [`Store::execute`], which writes rows and their `ops` entries in one transaction.
//! See `docs/plan.md`.

mod agent_workflow;
mod boards;
mod brief;
pub mod calendar;
mod clock;
mod commands;
mod db;
mod dump;
mod error;
mod events;
mod files;
mod history;
pub mod jira;
mod live;
mod model;
mod notes;
mod ops;
mod parse;
mod query;
pub mod rank;
mod roadmap;
mod roadmap_image;
mod spaces;
mod store;
mod sync;
mod team;
mod terminal;
pub mod views;
mod workflow;

pub use agent_workflow::{AgentWorkflow, IN_PROGRESS_STATUS_ID};
pub use boards::{
    Anchor, Board, BoardBackground, BoardCard, BoardChange, BoardComment, BoardCommentChange,
    BoardContent, BoardElement, BoardElementUpdate, BoardFolder, BoardFolderChange, BoardHit,
    BoardOwner, BoardTemplate, BuiltInTemplate, ConnectorEnd, ElementChange, ElementKind,
    ElementShape, GuestBoard, GuestCard, GuestCommand, GuestWrite, IssuedShareLink,
    MAX_BOARD_ELEMENTS, MAX_BOARD_TITLE_CHARS, MAX_COORDINATE, MAX_ELEMENT_TEXT_CHARS,
    MAX_GUEST_COMMANDS, MAX_POINTS_BYTES, NewBoard, NewBoardComment, NewBoardElement,
    NewBoardFolder, NewShareLink, ShareLink, ShareMode, TextAlign, built_in_templates,
    guest_commands,
};
pub use clock::{new_id, now_ms, utc_date};
pub use commands::{
    AgentSessionChange, AttachmentChange, Command, EpicChange, MAX_BLOCK_MS, MAX_COMMENT_CHARS,
    MAX_ESTIMATE_MIN, MAX_NOTE_CHARS, MAX_PARTICIPANTS, MAX_RANK_LEN, MAX_SEGMENTS, MeetingChange,
    MemberChange, NewAgentNote, NewAgentSession, NewAttachment, NewComment, NewEpic, NewMeeting,
    NewMember, NewProject, NewSegment, NewStatus, NewTag, NewTask, NewTimeBlock, NewView,
    PERMISSION_MODES, ProjectChange, SegmentChange, StatusChange, TagChange, TaskChange,
    TimeBlockChange, ViewChange,
};
pub use db::SCHEMA_VERSION;
pub use dump::{EXPORT_FORMAT, ExportFile, ImportSummary};
pub use error::{Error, Result};
pub use events::{Changed, EntityRef};
pub use files::{
    FileEntry, FileStore, MAX_ATTACHMENT_BYTES, MAX_PICTURE_BYTES, StoredFile, clean_file_name,
    image_mime, is_hash, mime_for,
};
pub use live::{LIVE_MAX_BYTES, LIVE_MAX_RATE, LIVE_TIMEOUT_MS, LiveFrames, LivePeer, LivePost};
pub use model::{
    AgentNote, AgentProvider, AgentRuntime, AgentSession, Attachment, BlockOutcome, CanvasPoint,
    Comment, DueFilter, Epic, EpicState, FILTER_NONE, GroupBy, Id, IsoDate, LaneKeys,
    LanePositions, Layout, LineageArrange, LineageCompletion, LineageSpec, Meeting, MeetingState,
    Member, MemberRole, Note, NoteFolder, Priority, Project, ProjectFolder, REVIEW_STATUS_ID,
    RoadmapGroup, RoadmapSpec, RoadmapZoom, SessionState, ShowAs, Snapshot, SortBy, Space, Status,
    StatusCategory, Swimlane, Tag, Task, TaskMark, TaskOwner, TerminalSession, TimeBlock,
    Timestamp, TranscriptSegment, VIEW_SPEC_VERSION, View, ViewFilter, ViewScope, ViewSpec,
    review_status,
};
pub use notes::{
    MAX_FOLDER_DEPTH, MAX_NOTE_BODY_CHARS, MAX_NOTE_TITLE_CHARS, NewNote, NewNoteFolder,
    NoteChange, NoteFolderChange, NoteHit,
};
pub use ops::EntityKind;
pub use parse::{Capture, NameMatch, Parsed, parse};
pub use query::{Activity, FieldChange, Notice, TranscriptHit};
pub use roadmap::{RoadmapData, RoadmapOptions, default_roadmap_spec, roadmap_image};
pub use roadmap_image::{
    ImageDeadline, ImageLink, ImageMilestone, ImageRow, ImageTheme, MAX_IMAGE_DAYS, MAX_IMAGE_ROWS,
    RenderedImage, RoadmapImage, render as render_roadmap,
};
pub use spaces::{Spaces, SpacesHistory};
pub use store::{ATTACHMENTS_DIR, Changes, PurgeReport, Store, StoredFileInfo};
pub use sync::{
    AuthMode, BlobList, IssuedToken, Merged, OidcExchange, OpsPage, PullPage, PushRequest,
    PushResult, ServerInfo, SyncOp, TeamInfo, TeamMember,
};
pub use team::{
    DEVICE_INVITE_MS, INVITE_PREFIX, InvitePreview, IssuedTeamInvite, MAX_INVITE_MS, NewTeamInvite,
    TeamDevice, TeamInvite, TeamJoin, TeamPerson, TeamPersonChange, invite_link, parse_invite_link,
};
pub use terminal::{TerminalSessionChange, TerminalSessionRecord, folder_project};
pub use workflow::{status_in_workflow, workflow_of};

/// Crate version, reported to adapters for diagnostics.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Liveness check used to prove the core → shell → UI wiring.
pub fn ping() -> String {
    format!("pong from taskmaster-core v{VERSION}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ping_reports_core_version() {
        assert_eq!(ping(), format!("pong from taskmaster-core v{VERSION}"));
    }
}
