//! Board entities (ADR 043) and the input types of their commands.
//!
//! Numbers are exported to TypeScript as `number` (`specta(type = i32)`): specta makes an
//! `f64` `number | null` for NaN, and the core only stores finite numbers.

use serde::{Deserialize, Serialize};

use crate::model::{Id, Timestamp};

/// Declares a text enum stored by its snake_case name.
macro_rules! text_enum {
    ($(#[$meta:meta])* $name:ident { $($(#[$vmeta:meta])* $variant:ident = $text:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[cfg_attr(feature = "specta", derive(specta::Type))]
        #[serde(rename_all = "snake_case")]
        pub enum $name { $($(#[$vmeta])* $variant),+ }

        impl $name {
            pub fn as_str(self) -> &'static str {
                match self { $(Self::$variant => $text),+ }
            }

            pub fn parse(value: &str) -> Option<Self> {
                Some(match value { $($text => Self::$variant,)+ _ => return None })
            }
        }
    };
}

text_enum! {
    /// What a board shows behind its elements.
    BoardBackground { Dots = "dots", Grid = "grid", None = "none" }
}

text_enum! {
    ElementKind {
        Stroke = "stroke",
        Shape = "shape",
        Sticky = "sticky",
        Text = "text",
        Frame = "frame",
        Image = "image",
        Connector = "connector",
        Task = "task",
        Note = "note",
    }
}

impl ElementKind {
    /// Whether elements of this kind have a text: their content, a label, or a name.
    pub(crate) fn has_text(self) -> bool {
        matches!(
            self,
            Self::Shape | Self::Sticky | Self::Text | Self::Frame | Self::Connector
        )
    }

    pub(crate) fn has_points(self) -> bool {
        matches!(self, Self::Stroke | Self::Connector)
    }

    /// Whether elements of this kind stand for another row (`ref_id`).
    pub(crate) fn has_ref(self) -> bool {
        matches!(self, Self::Image | Self::Task | Self::Note)
    }

    /// Kinds that can turn into one another: a sticky becomes a task card and back.
    pub(crate) fn converts(self) -> bool {
        matches!(
            self,
            Self::Shape | Self::Sticky | Self::Text | Self::Task | Self::Note
        )
    }
}

text_enum! {
    ElementShape {
        Rect = "rect",
        Round = "round",
        Ellipse = "ellipse",
        Diamond = "diamond",
        Triangle = "triangle",
        Line = "line",
    }
}

text_enum! {
    TextAlign { Left = "left", Center = "center", Right = "right" }
}

text_enum! {
    /// Where a connector meets an element's box.
    Anchor {
        Top = "top",
        Right = "right",
        Bottom = "bottom",
        Left = "left",
        Center = "center",
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct BoardFolder {
    pub id: Id,
    pub name: String,
    /// The folder it sits in; `None` at the top level.
    pub parent_id: Option<Id>,
    /// Order among its siblings.
    pub rank: String,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub deleted_at: Option<Timestamp>,
}

/// An infinite whiteboard (ADR 043). Its elements are not part of the snapshot: they are
/// read per board.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Board {
    pub id: Id,
    /// May be blank; shown as "Untitled board".
    pub title: String,
    /// `None`: at the top level.
    pub folder_id: Option<Id>,
    /// The project, epic or task it belongs to: at most one of the three.
    pub project_id: Option<Id>,
    pub epic_id: Option<Id>,
    pub task_id: Option<Id>,
    pub background: BoardBackground,
    pub is_template: bool,
    /// Order within its folder.
    pub rank: String,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub deleted_at: Option<Timestamp>,
}

/// Something on a board. Which fields a kind uses is in [`ElementKind`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct BoardElement {
    pub id: Id,
    pub board_id: Id,
    pub kind: ElementKind,
    /// Z-order; ties by id.
    pub rank: String,
    /// The frame it sits in; frames do not nest.
    pub frame_id: Option<Id>,
    /// World units; the top-left of the unrotated box.
    #[cfg_attr(feature = "specta", specta(type = i32))]
    pub x: f64,
    #[cfg_attr(feature = "specta", specta(type = i32))]
    pub y: f64,
    #[cfg_attr(feature = "specta", specta(type = i32))]
    pub w: f64,
    #[cfg_attr(feature = "specta", specta(type = i32))]
    pub h: f64,
    /// Radians, around the centre of the box.
    #[cfg_attr(feature = "specta", specta(type = i32))]
    pub rotation: f64,
    pub shape: Option<ElementShape>,
    /// A palette key, or `#rrggbb`.
    pub stroke_color: Option<String>,
    pub fill_color: Option<String>,
    #[cfg_attr(feature = "specta", specta(type = Option<i32>))]
    pub stroke_width: Option<f64>,
    #[cfg_attr(feature = "specta", specta(type = Option<i32>))]
    pub font_size: Option<f64>,
    pub text_align: Option<TextAlign>,
    /// A JSON object of rarely edited extras (dash, opacity, arrowheads, ...).
    pub style: Option<String>,
    pub text: Option<String>,
    /// Encoded points of a stroke, or of a connector's free ends.
    pub points: Option<String>,
    /// The task, note or attachment a task card, note card or image shows.
    pub ref_id: Option<Id>,
    /// A connector's ends: an element and an anchor, or a free point in `points`.
    pub from_id: Option<Id>,
    pub from_anchor: Option<Anchor>,
    pub to_id: Option<Id>,
    pub to_anchor: Option<Anchor>,
    pub locked: bool,
    /// Who added it, in a team space.
    pub author_id: Option<Id>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub deleted_at: Option<Timestamp>,
}

/// A comment on a board, pinned to an element or to a point, or a reply to one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct BoardComment {
    pub id: Id,
    pub board_id: Id,
    pub element_id: Option<Id>,
    /// With `y`: a point of the board, or the place in the element's box (0 to 1 from its
    /// left and top).
    #[cfg_attr(feature = "specta", specta(type = Option<i32>))]
    pub x: Option<f64>,
    #[cfg_attr(feature = "specta", specta(type = Option<i32>))]
    pub y: Option<f64>,
    /// `None` for a thread's root; replies name the root.
    pub parent_id: Option<Id>,
    /// Markdown; `@Name` mentions a member.
    pub body: String,
    pub author_id: Option<Id>,
    /// Set on a resolved thread's root.
    pub resolved_at: Option<Timestamp>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub deleted_at: Option<Timestamp>,
}

/// A comment to add: a thread on an element or at a point, or a reply.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct NewBoardComment {
    #[serde(default)]
    pub id: Option<Id>,
    pub board_id: Id,
    /// The element the thread is on.
    #[serde(default)]
    pub element_id: Option<Id>,
    /// The point of the board the thread is at. On an element: the place in its box, 0 to 1
    /// from its left and top (its top right corner when absent).
    #[serde(default)]
    #[cfg_attr(feature = "specta", specta(type = Option<i32>))]
    pub x: Option<f64>,
    #[serde(default)]
    #[cfg_attr(feature = "specta", specta(type = Option<i32>))]
    pub y: Option<f64>,
    /// The thread's first comment, for a reply.
    #[serde(default)]
    pub parent_id: Option<Id>,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum BoardCommentChange {
    /// In a team space, by its author only.
    Body(String),
    /// Of a whole thread, on its first comment; by anyone.
    Resolved(bool),
}

/// The contents of one board, or what changed in them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct BoardContent {
    /// By z-order.
    pub elements: Vec<BoardElement>,
    /// Oldest first.
    pub comments: Vec<BoardComment>,
    /// The newest op `seq` of the board's space: pass it to the next `board_changes`.
    pub head: i64,
    /// Tasks and notes shown as cards on the board (all of it, also in what changed) that
    /// no space of this device has: private to someone, not deleted.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unknown_refs: Vec<Id>,
}

/// A board matching a search, by its title or by an element's text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct BoardHit {
    pub board_id: Id,
    /// The element whose text matches; `None` when the title does.
    pub element_id: Option<Id>,
    /// The text around the matches, which are between `[` and `]`.
    pub snippet: String,
}

/// A board that shows a task or a note as a card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct BoardCard {
    pub board_id: Id,
    /// Its card, the lowest one when it has several.
    pub element_id: Id,
}

/// What a board belongs to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum BoardOwner {
    Project(Id),
    Epic(Id),
    Task(Id),
}

impl BoardOwner {
    pub(crate) fn id(&self) -> &Id {
        match self {
            Self::Project(id) | Self::Epic(id) | Self::Task(id) => id,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(default)]
pub struct NewBoardFolder {
    /// Client-generated UUID; generated when absent.
    pub id: Option<Id>,
    pub name: String,
    /// The folder to create it in; `None` at the top level.
    pub parent_id: Option<Id>,
    /// Defaults to after the last folder at that level.
    pub rank: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum BoardFolderChange {
    Name(String),
    /// Moves it into another folder (`None`: the top level). Without a `Rank` change in
    /// the same update it goes after the folders already there.
    ParentId(Option<Id>),
    Rank(String),
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(default)]
pub struct NewBoard {
    /// Client-generated UUID; generated when absent.
    pub id: Option<Id>,
    /// May be blank.
    pub title: String,
    pub folder_id: Option<Id>,
    pub owner: Option<BoardOwner>,
    /// Defaults to dots.
    pub background: Option<BoardBackground>,
    pub is_template: bool,
    /// Defaults to the end of its folder.
    pub rank: Option<String>,
}

/// What a new board starts from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum BoardTemplate {
    /// One that comes with the app, by its key.
    BuiltIn(String),
    /// A board of the same space, a template or not, copied as it is.
    Board(Id),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum BoardChange {
    Title(String),
    /// Moves it to a folder (`None`: the top level). Without a `Rank` change in the same
    /// update it goes to the end of that folder.
    FolderId(Option<Id>),
    Owner(Option<BoardOwner>),
    Background(BoardBackground),
    IsTemplate(bool),
    Rank(String),
}

/// An element to add. A field its kind does not use must be absent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct NewBoardElement {
    /// Client-generated UUID; generated when absent.
    #[serde(default)]
    pub id: Option<Id>,
    pub kind: ElementKind,
    /// Defaults to above everything on the board.
    #[serde(default)]
    pub rank: Option<String>,
    #[serde(default)]
    pub frame_id: Option<Id>,
    #[cfg_attr(feature = "specta", specta(type = i32))]
    pub x: f64,
    #[cfg_attr(feature = "specta", specta(type = i32))]
    pub y: f64,
    #[cfg_attr(feature = "specta", specta(type = i32))]
    pub w: f64,
    #[cfg_attr(feature = "specta", specta(type = i32))]
    pub h: f64,
    #[serde(default)]
    #[cfg_attr(feature = "specta", specta(type = i32))]
    pub rotation: f64,
    #[serde(default)]
    pub shape: Option<ElementShape>,
    #[serde(default)]
    pub stroke_color: Option<String>,
    #[serde(default)]
    pub fill_color: Option<String>,
    #[serde(default)]
    #[cfg_attr(feature = "specta", specta(type = Option<i32>))]
    pub stroke_width: Option<f64>,
    #[serde(default)]
    #[cfg_attr(feature = "specta", specta(type = Option<i32>))]
    pub font_size: Option<f64>,
    #[serde(default)]
    pub text_align: Option<TextAlign>,
    #[serde(default)]
    pub style: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub points: Option<String>,
    #[serde(default)]
    pub ref_id: Option<Id>,
    /// A connector's ends: an element and an anchor, or `None` for a free point, kept in
    /// `points`.
    #[serde(default)]
    pub from: Option<ConnectorEnd>,
    #[serde(default)]
    pub to: Option<ConnectorEnd>,
    #[serde(default)]
    pub locked: bool,
}

impl NewBoardElement {
    /// An element of `kind` at a box, everything else absent.
    pub fn new(kind: ElementKind, x: f64, y: f64, w: f64, h: f64) -> Self {
        Self {
            id: None,
            kind,
            rank: None,
            frame_id: None,
            x,
            y,
            w,
            h,
            rotation: 0.0,
            shape: None,
            stroke_color: None,
            fill_color: None,
            stroke_width: None,
            font_size: None,
            text_align: None,
            style: None,
            text: None,
            points: None,
            ref_id: None,
            from: None,
            to: None,
            locked: false,
        }
    }
}

impl From<&BoardElement> for NewBoardElement {
    /// The same element, under the same id. Fields its kind does not use are left out: a
    /// merge of two edits may have kept some (one changed the kind, one the text).
    fn from(e: &BoardElement) -> Self {
        let kind = e.kind;
        let end = |id: &Option<Id>, anchor: Option<Anchor>| {
            let id = id.clone().filter(|_| kind == ElementKind::Connector)?;
            Some(ConnectorEnd {
                id,
                anchor: anchor.unwrap_or(Anchor::Center),
            })
        };
        let text = kind.has_text();
        Self {
            id: Some(e.id.clone()),
            kind,
            rank: Some(e.rank.clone()),
            frame_id: e.frame_id.clone().filter(|_| kind != ElementKind::Frame),
            x: e.x,
            y: e.y,
            w: e.w,
            h: e.h,
            rotation: if kind == ElementKind::Connector {
                0.0
            } else {
                e.rotation
            },
            shape: (kind == ElementKind::Shape).then(|| e.shape.unwrap_or(ElementShape::Rect)),
            stroke_color: e.stroke_color.clone(),
            fill_color: e.fill_color.clone(),
            stroke_width: e.stroke_width,
            font_size: e.font_size.filter(|_| text),
            text_align: e.text_align.filter(|_| text),
            style: e.style.clone(),
            text: e.text.clone().filter(|_| text),
            points: e.points.clone().filter(|_| kind.has_points()),
            ref_id: e.ref_id.clone().filter(|_| kind.has_ref()),
            from: end(&e.from_id, e.from_anchor),
            to: end(&e.to_id, e.to_anchor),
            locked: e.locked,
        }
    }
}

/// The changes to one element of a [`crate::Command::UpdateBoardElements`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct BoardElementUpdate {
    pub id: Id,
    pub changes: Vec<ElementChange>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ElementChange {
    /// Turns a sticky, text, shape, task card or note card into another of these. Fields
    /// the new kind does not use are cleared.
    Kind(ElementKind),
    Rank(String),
    FrameId(Option<Id>),
    X(#[cfg_attr(feature = "specta", specta(type = i32))] f64),
    Y(#[cfg_attr(feature = "specta", specta(type = i32))] f64),
    W(#[cfg_attr(feature = "specta", specta(type = i32))] f64),
    H(#[cfg_attr(feature = "specta", specta(type = i32))] f64),
    Rotation(#[cfg_attr(feature = "specta", specta(type = i32))] f64),
    Shape(ElementShape),
    StrokeColor(Option<String>),
    FillColor(Option<String>),
    StrokeWidth(#[cfg_attr(feature = "specta", specta(type = Option<i32>))] Option<f64>),
    FontSize(#[cfg_attr(feature = "specta", specta(type = Option<i32>))] Option<f64>),
    TextAlign(Option<TextAlign>),
    Style(Option<String>),
    Text(Option<String>),
    Points(Option<String>),
    RefId(Id),
    /// A connector's start: an element and an anchor, or `None` for a free point.
    From(Option<ConnectorEnd>),
    To(Option<ConnectorEnd>),
    Locked(bool),
}

/// The element and anchor a connector's end is attached to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ConnectorEnd {
    pub id: Id,
    pub anchor: Anchor,
}
