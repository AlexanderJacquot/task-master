//! Boards (ADR 043, docs/whiteboard-plan.md): infinite whiteboards in the sidebar, in folders
//! that nest, with their elements and comments. Boards and folders are part of the snapshot;
//! elements and comments are read per board, so start-up does not grow with boards.

mod commands;
mod comments;
mod connector;
mod guest;
mod model;
mod points;
mod query;
mod repair;
mod templates;

pub use model::{
    Anchor, Board, BoardBackground, BoardCard, BoardChange, BoardComment, BoardCommentChange,
    BoardContent, BoardElement, BoardElementUpdate, BoardFolder, BoardFolderChange, BoardHit,
    BoardOwner, BoardTemplate, ConnectorEnd, ElementChange, ElementKind, ElementShape, NewBoard,
    NewBoardComment, NewBoardElement, NewBoardFolder, TextAlign,
};

pub(crate) use commands::{
    add_elements, create_board, create_folder, delete_board, delete_elements, delete_folder,
    live_board, release_owned, update_board, update_elements, update_folder,
};
pub(crate) use comments::{create as create_comment, delete_comment, update_comment};
pub use guest::{
    GuestBoard, GuestCard, GuestCommand, GuestWrite, IssuedShareLink, MAX_GUEST_COMMANDS,
    NewShareLink, ShareLink, ShareMode, guest_commands,
};
pub(crate) use guest::{cards as guest_cards, shows_image};
pub(crate) use query::{
    board, boards, changes, comment, content, element, folder, folders, search, showing,
};
pub(crate) use repair::{boards_of, repair_elements, repair_placement};
pub(crate) use templates::create_from_template;
pub use templates::{BuiltInTemplate, built_in_templates};

/// Longest board title, in characters.
pub const MAX_BOARD_TITLE_CHARS: usize = 300;
/// Longest text of an element, in characters.
pub const MAX_ELEMENT_TEXT_CHARS: usize = 10_000;
/// Longest encoded `points` of an element; the UI splits longer strokes.
pub const MAX_POINTS_BYTES: usize = 64 * 1024;
/// Most live elements on one board.
pub const MAX_BOARD_ELEMENTS: usize = 20_000;
/// Farthest a coordinate may be from the origin, in world units.
pub const MAX_COORDINATE: f64 = 1e7;
