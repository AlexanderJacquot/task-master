//! Boards for agents (ADR 043, W9): the user's whiteboards, read as text and written with
//! stickies, texts, shapes, frames, cards and connectors. Strokes and images are only told of.
//!
//! Boards have no owner: creating one is always allowed (it is the user's at once); changing
//! one follows Settings → Agents → _Let agents edit my tasks_, except boards this server
//! created.

use std::collections::{HashMap, HashSet};

use rmcp::handler::server::wrapper::Parameters;
use rmcp::{tool, tool_router};
use schemars::JsonSchema;
use serde::Deserialize;
use taskmaster_core::{
    Anchor, Board, BoardElement, BoardElementUpdate, BoardOwner, BoardTemplate, Command,
    ConnectorEnd, ElementChange, ElementKind, ElementShape, Id, NewBoard, NewBoardElement, NewTask,
    Snapshot, TaskOwner, built_in_templates, new_id, utc_date,
};

use super::board_layout::{self as layout, Area};
use super::{TaskServer, ToolResult, by_id, change_line, find_task, list_limit, listing};

/// Elements get_board lists at most.
const MAX_ELEMENTS: usize = 400;
/// Comment threads get_board lists at most.
const MAX_THREADS: usize = 20;
/// Elements one call adds or changes at most.
const MAX_CALL: usize = 500;
/// Characters of an element's text get_board shows.
const MAX_TEXT: usize = 500;

#[derive(Debug, Default, Deserialize, JsonSchema)]
pub struct ListBoards {
    /// Words to find in titles and in what is written on boards (prefix match), best first.
    /// All boards when absent.
    #[serde(default)]
    pub query: Option<String>,
    /// At most this many rows (default 50, at most 200).
    #[serde(default)]
    pub limit: Option<u32>,
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
pub struct GetBoard {
    pub board_id: String,
    /// Only what is in this frame (its id or name).
    #[serde(default)]
    pub frame: Option<String>,
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
pub struct CreateBoard {
    /// May be empty ("Untitled board", or the template's name).
    #[serde(default)]
    pub title: String,
    /// Start from a template: a built-in one (brainstorm, retrospective, kanban, mind_map,
    /// story_map, week) or a board's id, which is copied.
    #[serde(default)]
    pub template: Option<String>,
    /// The project, epic or task it belongs to: at most one of the three.
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub epic_id: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
pub struct AddBoardElements {
    pub board_id: String,
    /// Put the elements that name no frame in this one (its id or name).
    #[serde(default)]
    pub frame: Option<String>,
    /// At most 500.
    pub elements: Vec<ElementInput>,
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
pub struct ElementInput {
    /// sticky, text, shape, frame, task (a task's card), note (a note's card) or connector.
    pub kind: String,
    /// A name of your own for it, for `frame`, `from` and `to` in this call.
    #[serde(default)]
    pub key: Option<String>,
    /// What it says: a frame's name, a connector's label. Not for cards.
    #[serde(default)]
    pub text: Option<String>,
    /// The frame it goes in: an id, a name, or a `key` of this call.
    #[serde(default)]
    pub frame: Option<String>,
    /// Its left and top, y downwards. Leave both out and it is put in its frame, or beside
    /// what is on the board.
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    /// Its size; each kind has a usual one, and a frame fits what goes in it.
    #[serde(default)]
    pub w: Option<f64>,
    #[serde(default)]
    pub h: Option<f64>,
    /// A shape's: rect (default), round, ellipse, diamond, triangle or line.
    #[serde(default)]
    pub shape: Option<String>,
    /// Its fill: ink, gray, red, orange, yellow, green, blue, purple, pink, white or #rrggbb.
    #[serde(default)]
    pub color: Option<String>,
    /// Its border. A text and a connector have one colour: either field.
    #[serde(default)]
    pub stroke_color: Option<String>,
    #[serde(default)]
    pub font_size: Option<f64>,
    /// The task a task card shows.
    #[serde(default)]
    pub task_id: Option<String>,
    /// The note a note card shows.
    #[serde(default)]
    pub note_id: Option<String>,
    /// What a connector joins: ids, or `key`s of this call. The arrow is at `to`.
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
pub struct UpdateBoardElements {
    pub board_id: String,
    /// At most 500.
    pub updates: Vec<ElementUpdateInput>,
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
pub struct ElementUpdateInput {
    pub id: String,
    /// `""` clears it.
    #[serde(default)]
    pub text: Option<String>,
    /// Moving a frame moves what is in it.
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    #[serde(default)]
    pub w: Option<f64>,
    #[serde(default)]
    pub h: Option<f64>,
    /// Its fill; `""` for none.
    #[serde(default)]
    pub color: Option<String>,
    /// `""` for the usual one.
    #[serde(default)]
    pub stroke_color: Option<String>,
    #[serde(default)]
    pub font_size: Option<f64>,
    /// The frame it goes in (an id or name); `""` takes it out of any.
    #[serde(default)]
    pub frame: Option<String>,
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
pub struct DeleteBoardElements {
    pub board_id: String,
    pub ids: Vec<String>,
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
pub struct MakeTasksFromStickies {
    pub board_id: String,
    /// Stickies, texts or shapes; the first line of each is a task's title, the rest its
    /// description.
    pub ids: Vec<String>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub epic_id: Option<String>,
    /// me (default: the user's own tasks) or agent.
    #[serde(default)]
    pub owner: Option<String>,
}

// ---------------------------------------------------------------------------------------
// Reading

fn title(board: &Board) -> &str {
    if board.title.trim().is_empty() {
        "Untitled board"
    } else {
        &board.title
    }
}

fn find_board<'a>(snapshot: &'a Snapshot, id: &str) -> Result<&'a Board, String> {
    snapshot
        .boards
        .iter()
        .find(|b| b.id == id.trim())
        .ok_or_else(|| format!("board {id} not found"))
}

/// What a board belongs to, in words.
fn owner(snapshot: &Snapshot, board: &Board) -> Option<String> {
    if let Some(id) = &board.project_id {
        let p = snapshot.projects.iter().find(|p| p.id == *id)?;
        return Some(format!("project {} (`{id}`)", p.name));
    }
    if let Some(id) = &board.epic_id {
        let e = snapshot.epics.iter().find(|e| e.id == *id)?;
        return Some(format!("epic {} (`{id}`)", e.name));
    }
    let id = board.task_id.as_ref()?;
    let t = snapshot.tasks.iter().find(|t| t.id == *id)?;
    Some(format!("task {} (`{id}`)", t.title))
}

fn line(snapshot: &Snapshot, board: &Board) -> String {
    let mut parts = Vec::new();
    if board.is_template {
        parts.push("template".to_owned());
    }
    parts.extend(owner(snapshot, board).map(|o| format!("of {o}")));
    parts.push(format!("edited {}", utc_date(board.updated_at)));
    format!("- {} ({}, `{}`)", title(board), parts.join(", "), board.id)
}

/// Text on one line, in quotes, cut when long.
fn quoted(text: &str) -> String {
    let text = text.trim();
    let short: String = text.chars().take(MAX_TEXT).collect();
    let more = if short.len() < text.len() { "…" } else { "" };
    serde_json::Value::String(format!("{short}{more}")).to_string()
}

fn number(v: f64) -> String {
    format!("{}", v.round())
}

fn place(e: &BoardElement) -> String {
    format!(
        "at {},{}, {}x{}",
        number(e.x),
        number(e.y),
        number(e.w),
        number(e.h)
    )
}

/// One element as a line; `None` for those told of together (strokes) or as edges.
fn element_line(snapshot: &Snapshot, e: &BoardElement) -> Option<String> {
    let text = || {
        let text = e.text.as_deref().unwrap_or("").trim();
        if text.is_empty() {
            "(empty)".to_owned()
        } else {
            quoted(text)
        }
    };
    let ref_id = e.ref_id.as_deref().unwrap_or("");
    let what = match e.kind {
        ElementKind::Stroke | ElementKind::Connector => return None,
        ElementKind::Sticky => {
            let color = e.fill_color.as_deref().unwrap_or("yellow");
            format!("{color} sticky {}", text())
        }
        ElementKind::Text => format!("text {}", text()),
        ElementKind::Shape => {
            let shape = e.shape.unwrap_or(ElementShape::Rect).as_str();
            format!("{shape} shape {}", text())
        }
        ElementKind::Frame => format!("frame {}", text()),
        ElementKind::Image => {
            let name = snapshot.attachments.iter().find(|a| a.id == ref_id);
            format!("image {}", name.map_or("(missing)", |a| a.name.as_str()))
        }
        ElementKind::Task => match snapshot.tasks.iter().find(|t| t.id == ref_id) {
            Some(t) => {
                let statuses = by_id(&snapshot.statuses);
                let status = statuses
                    .get(t.status_id.as_str())
                    .map_or("?", |s| s.name.as_str());
                format!("card of task {} ({status}, `{}`)", t.title, t.id)
            }
            None => "card of a task that is not here".to_owned(),
        },
        ElementKind::Note => match snapshot.notes.iter().find(|n| n.id == ref_id) {
            Some(n) => format!("card of note {} (`{}`)", super::notes::title(n), n.id),
            None => "card of a note that is not here".to_owned(),
        },
    };
    Some(format!("- {what} {} (`{}`)", place(e), e.id))
}

/// Strokes in a word: how many, and the box around them.
fn strokes_line<'a>(strokes: impl Iterator<Item = &'a BoardElement>) -> Option<String> {
    let boxes: Vec<Area> = strokes.map(box_of).collect();
    let all = layout::around(&boxes)?;
    let (n, s) = (boxes.len(), if boxes.len() == 1 { "" } else { "s" });
    Some(format!(
        "- {n} pen stroke{s} at {},{}, {}x{}",
        number(all.x),
        number(all.y),
        number(all.w),
        number(all.h)
    ))
}

fn box_of(e: &BoardElement) -> Area {
    Area {
        x: e.x,
        y: e.y,
        w: e.w,
        h: e.h,
    }
}

/// As one reads: rows from the top, each from the left.
fn reading_order(elements: &mut [&BoardElement]) {
    elements.sort_by(|a, b| {
        let row = |e: &BoardElement| (e.y / 100.0).floor();
        row(a)
            .total_cmp(&row(b))
            .then(a.x.total_cmp(&b.x))
            .then_with(|| a.id.cmp(&b.id))
    });
}

/// The frame `given` names: by id, else the only one of that name.
fn find_frame<'a>(elements: &'a [BoardElement], given: &str) -> Result<&'a BoardElement, String> {
    let given = given.trim();
    let frames = || elements.iter().filter(|e| e.kind == ElementKind::Frame);
    if let Some(frame) = frames().find(|e| e.id == given) {
        return Ok(frame);
    }
    let named = |e: &&BoardElement| {
        let name = e.text.as_deref().unwrap_or("").trim().to_lowercase();
        !name.is_empty() && name == given.to_lowercase()
    };
    let mut found = frames().filter(named);
    match (found.next(), found.next()) {
        (Some(only), None) => Ok(only),
        (None, _) => Err(format!("no frame {given} on this board")),
        _ => Err(format!("several frames are named {given}: give its id")),
    }
}

/// A board in full, as markdown.
fn render(
    snapshot: &Snapshot,
    board: &Board,
    content: &taskmaster_core::BoardContent,
    only: Option<&BoardElement>,
) -> String {
    let elements = &content.elements;
    let mut out = format!("# {}\n\n- Id: `{}`\n", title(board), board.id);
    if board.is_template {
        out.push_str("- A template\n");
    }
    if let Some(owner) = owner(snapshot, board) {
        out.push_str(&format!("- Belongs to {owner}\n"));
    }
    out.push_str(&format!("- Edited {}\n", utc_date(board.updated_at)));
    if let Some(all) = layout::around(&elements.iter().map(box_of).collect::<Vec<_>>()) {
        out.push_str(&format!(
            "- {} elements, from {},{} to {},{} (y downwards)\n",
            elements.len(),
            number(all.x),
            number(all.y),
            number(all.right()),
            number(all.bottom())
        ));
    }
    let mut room = MAX_ELEMENTS;
    let mut left = 0;
    let mut section = |out: &mut String, heading: &str, frame: Option<&str>| {
        let mut inside: Vec<&BoardElement> = elements
            .iter()
            .filter(|e| e.kind != ElementKind::Frame && e.frame_id.as_deref() == frame)
            .collect();
        reading_order(&mut inside);
        let mut lines: Vec<String> = inside
            .iter()
            .filter_map(|e| element_line(snapshot, e))
            .collect();
        left += lines.len().saturating_sub(room);
        lines.truncate(room);
        room -= lines.len();
        let strokes = inside.iter().filter(|e| e.kind == ElementKind::Stroke);
        lines.extend(strokes_line(strokes.copied()));
        if !lines.is_empty() || frame.is_some() {
            out.push_str(&format!("\n## {heading}\n\n{}\n", lines.join("\n")));
        }
    };
    let mut frames: Vec<&BoardElement> = elements
        .iter()
        .filter(|e| e.kind == ElementKind::Frame)
        .filter(|e| only.is_none_or(|o| o.id == e.id))
        .collect();
    reading_order(&mut frames);
    for frame in frames {
        let name = frame.text.as_deref().unwrap_or("").trim();
        let name = if name.is_empty() { "(unnamed)" } else { name };
        let heading = format!("Frame {name} {} (`{}`)", place(frame), frame.id);
        section(&mut out, &heading, Some(&frame.id));
    }
    if only.is_none() {
        section(&mut out, "Outside frames", None);
    }
    let shown: HashSet<&Id> = elements
        .iter()
        .filter(|e| only.is_none_or(|o| e.frame_id.as_ref() == Some(&o.id)))
        .map(|e| &e.id)
        .collect();
    let mut edges: Vec<String> = elements
        .iter()
        .filter(|e| e.kind == ElementKind::Connector)
        .filter(|e| {
            let ends = [&e.from_id, &e.to_id];
            only.is_none() || ends.into_iter().flatten().any(|id| shown.contains(id))
        })
        .map(|e| {
            let end =
                |id: &Option<Id>| id.as_ref().map_or("(a point)".into(), |i| format!("`{i}`"));
            let label = e.text.as_deref().unwrap_or("").trim();
            let label = if label.is_empty() {
                String::new()
            } else {
                format!(" {}", quoted(label))
            };
            format!(
                "- {} → {}{label} (`{}`)",
                end(&e.from_id),
                end(&e.to_id),
                e.id
            )
        })
        .collect();
    left += edges.len().saturating_sub(MAX_ELEMENTS);
    edges.truncate(MAX_ELEMENTS);
    if !edges.is_empty() {
        out.push_str(&format!("\n## Connectors\n\n{}\n", edges.join("\n")));
    }
    if left > 0 {
        out.push_str(&format!(
            "\n… and {left} more (read one frame with frame)\n"
        ));
    }
    if only.is_none() {
        out.push_str(&threads(content));
    }
    out
}

/// The open comment threads.
fn threads(content: &taskmaster_core::BoardContent) -> String {
    let open: Vec<_> = content
        .comments
        .iter()
        .filter(|c| c.parent_id.is_none() && c.resolved_at.is_none())
        .collect();
    if open.is_empty() {
        return String::new();
    }
    let mut lines = Vec::new();
    for root in open.iter().take(MAX_THREADS) {
        let on = (root.element_id.as_ref()).map_or(String::new(), |id| format!(" on `{id}`"));
        lines.push(format!("- {}{on}", quoted(&root.body)));
        let replies = content.comments.iter();
        for reply in replies.filter(|c| c.parent_id.as_ref() == Some(&root.id)) {
            lines.push(format!("  - {}", quoted(&reply.body)));
        }
    }
    let more = open.len().saturating_sub(MAX_THREADS);
    if more > 0 {
        lines.push(format!("… and {more} more"));
    }
    format!("\n## Open comments\n\n{}\n", lines.join("\n"))
}

// ---------------------------------------------------------------------------------------
// Writing

fn parse_kind(given: &str) -> Result<ElementKind, String> {
    let kind = given.trim().to_ascii_lowercase();
    match ElementKind::parse(&kind) {
        Some(ElementKind::Stroke | ElementKind::Image) | None => Err(format!(
            "'{given}' cannot be added (sticky, text, shape, frame, task, note, connector)"
        )),
        Some(kind) => Ok(kind),
    }
}

/// The usual size of a kind, as the app makes it.
fn usual(kind: ElementKind) -> (f64, f64) {
    match kind {
        ElementKind::Sticky => (200.0, 200.0),
        ElementKind::Shape => (160.0, 100.0),
        ElementKind::Task => (260.0, 96.0),
        ElementKind::Note => (260.0, 150.0),
        ElementKind::Frame => (800.0, 600.0),
        _ => (240.0, 26.0),
    }
}

/// A text is as high as its lines (about: an agent cannot measure them).
#[allow(
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    clippy::cast_possible_truncation
)]
fn text_height(text: &str, width: f64, size: f64) -> f64 {
    let room = (width / (size * 0.55)).max(1.0) as usize;
    let lines: usize = text
        .lines()
        .map(|l| l.chars().count().div_ceil(room).max(1))
        .sum();
    (lines.max(1) as f64 * size * 1.3 * 10.0).round() / 10.0
}

fn size_of(e: &ElementInput, kind: ElementKind) -> (f64, f64) {
    let (w, h) = usual(kind);
    let width = e.w.unwrap_or(w);
    let height = e.h.unwrap_or_else(|| match (kind, e.text.as_deref()) {
        (ElementKind::Text, Some(text)) => text_height(text, width, e.font_size.unwrap_or(20.0)),
        _ => h,
    });
    (width, height)
}

fn colour(given: Option<String>) -> Option<String> {
    given
        .map(|c| c.trim().to_lowercase())
        .filter(|c| !c.is_empty())
}

/// Where an element of a call goes.
#[derive(Clone, PartialEq)]
enum Home {
    Board,
    /// A frame that is there.
    Frame(Id),
    /// A frame of this call, by its place in it.
    New(usize),
}

/// The elements to add, and the frames to make higher for them.
fn plan(
    live: &[BoardElement],
    frame: Option<&str>,
    inputs: &[ElementInput],
) -> Result<(Vec<NewBoardElement>, Vec<BoardElementUpdate>), String> {
    let kinds: Vec<ElementKind> = inputs
        .iter()
        .map(|e| parse_kind(&e.kind))
        .collect::<Result<_, _>>()?;
    let ids: Vec<Id> = inputs.iter().map(|_| new_id()).collect();
    let mut keys: HashMap<&str, usize> = HashMap::new();
    for (i, e) in inputs.iter().enumerate() {
        if let Some(key) = e.key.as_deref()
            && keys.insert(key, i).is_some()
        {
            return Err(format!("two elements have the key {key}"));
        }
        if e.x.is_some() != e.y.is_some() {
            return Err("give x and y, or neither".into());
        }
    }
    let mut homes = Vec::with_capacity(inputs.len());
    for (i, e) in inputs.iter().enumerate() {
        let given = e.frame.as_deref().or(frame).map(str::trim);
        let outside = matches!(kinds[i], ElementKind::Frame | ElementKind::Connector);
        homes.push(match given.filter(|g| !g.is_empty() && !outside) {
            None => Home::Board,
            Some(g) => match keys.get(g) {
                Some(&at) if kinds[at] == ElementKind::Frame => Home::New(at),
                Some(_) => return Err(format!("{g} is not a frame")),
                None => Home::Frame(find_frame(live, g)?.id.clone()),
            },
        });
    }
    let mut boxes: Vec<Option<Area>> = inputs
        .iter()
        .zip(&kinds)
        .map(|(e, &kind)| {
            let (w, h) = size_of(e, kind);
            let (x, y) = (e.x?, e.y?);
            Some(Area { x, y, w, h })
        })
        .collect();
    let unplaced = |boxes: &[Option<Area>], home: &Home| -> Vec<usize> {
        (0..inputs.len())
            .filter(|&i| boxes[i].is_none() && homes[i] == *home)
            .filter(|&i| !matches!(kinds[i], ElementKind::Frame | ElementKind::Connector))
            .collect()
    };
    let sizes = |list: &[usize]| -> Vec<(f64, f64)> {
        list.iter()
            .map(|&i| size_of(&inputs[i], kinds[i]))
            .collect()
    };
    let all: Vec<Area> = live
        .iter()
        .filter(|e| e.kind != ElementKind::Connector)
        .map(box_of)
        .chain(boxes.iter().flatten().copied())
        .collect();
    let there = layout::around(&all);
    let (mut x, y) = there.map_or((0.0, 0.0), |b| (b.right() + layout::BESIDE, b.y));

    // New frames, with what goes in them.
    for i in 0..inputs.len() {
        if kinds[i] != ElementKind::Frame {
            continue;
        }
        let inside = unplaced(&boxes, &Home::New(i));
        let (w, h) = layout::frame_for(&sizes(&inside));
        // An empty one has the usual size.
        let (w, h) = if inside.is_empty() {
            usual(ElementKind::Frame)
        } else {
            (w, h)
        };
        let e = &inputs[i];
        let mut own = Area {
            x: e.x.unwrap_or(x),
            y: e.y.unwrap_or(y),
            w: e.w.unwrap_or(w),
            h: e.h.unwrap_or(h),
        };
        let taken: Vec<Area> = (0..inputs.len())
            .filter(|&k| homes[k] == Home::New(i))
            .filter_map(|k| boxes[k])
            .collect();
        let placed = layout::inside(&own, &taken, &sizes(&inside));
        own.h = layout::height_for(&own, &placed);
        for (&k, at) in inside.iter().zip(placed) {
            boxes[k] = Some(at);
        }
        if e.x.is_none() {
            x = own.right() + layout::BESIDE;
        }
        boxes[i] = Some(own);
    }
    // In frames that are there.
    let mut grown = Vec::new();
    for f in live.iter().filter(|e| e.kind == ElementKind::Frame) {
        let inside = unplaced(&boxes, &Home::Frame(f.id.clone()));
        if inside.is_empty() {
            continue;
        }
        let own = box_of(f);
        let taken: Vec<Area> = live
            .iter()
            .filter(|e| e.id != f.id && e.kind != ElementKind::Connector)
            .map(box_of)
            .chain(boxes.iter().flatten().copied())
            .collect();
        let placed = layout::inside(&own, &taken, &sizes(&inside));
        let h = layout::height_for(&own, &placed);
        if h > f.h {
            grown.push(BoardElementUpdate {
                id: f.id.clone(),
                changes: vec![ElementChange::H(h)],
            });
        }
        for (&k, at) in inside.iter().zip(placed) {
            boxes[k] = Some(at);
        }
    }
    // The rest beside it all.
    let rest = unplaced(&boxes, &Home::Board);
    for (&k, at) in rest.iter().zip(layout::grid(x, y, &sizes(&rest))) {
        boxes[k] = Some(at);
    }

    let mut out = Vec::with_capacity(inputs.len());
    for (i, e) in inputs.iter().enumerate() {
        let kind = kinds[i];
        let at = boxes[i].unwrap_or(Area {
            x: 0.0,
            y: 0.0,
            w: 0.0,
            h: 0.0,
        });
        let frame_id = match &homes[i] {
            Home::Frame(id) => Some(id.clone()),
            Home::New(at) => Some(ids[*at].clone()),
            // Put inside a frame that is there: part of it, as when the user draws there.
            Home::Board if !matches!(kind, ElementKind::Frame | ElementKind::Connector) => live
                .iter()
                .find(|f| f.kind == ElementKind::Frame && box_of(f).holds(&at))
                .map(|f| f.id.clone()),
            Home::Board => None,
        };
        let end = |given: &Option<String>| -> Result<Option<ConnectorEnd>, String> {
            let Some(g) = given.as_deref().map(str::trim) else {
                return Ok(None);
            };
            let id = match keys.get(g) {
                Some(&at) => ids[at].clone(),
                None => g.to_owned(),
            };
            let known = ids.contains(&id) || live.iter().any(|e| e.id == id);
            if !known {
                return Err(format!("nothing on this board is {g}"));
            }
            Ok(Some(ConnectorEnd {
                id,
                anchor: Anchor::Center,
            }))
        };
        if kind == ElementKind::Connector && (e.from.is_none() || e.to.is_none()) {
            return Err("a connector needs from and to".into());
        }
        let (text, ref_id) = match kind {
            ElementKind::Task => (None, e.task_id.clone()),
            ElementKind::Note => (None, e.note_id.clone()),
            _ => (e.text.clone().filter(|t| !t.trim().is_empty()), None),
        };
        let shape = match e.shape.as_deref().map(str::trim) {
            _ if kind != ElementKind::Shape => None,
            None => Some(ElementShape::Rect),
            Some(s) => Some(
                ElementShape::parse(&s.to_ascii_lowercase())
                    .ok_or_else(|| format!("unknown shape '{s}'"))?,
            ),
        };
        // These have one colour.
        let lines_only = matches!(kind, ElementKind::Text | ElementKind::Connector);
        out.push(NewBoardElement {
            id: Some(ids[i].clone()),
            frame_id,
            shape,
            fill_color: colour(e.color.clone()).filter(|_| !lines_only),
            stroke_color: colour(e.stroke_color.clone())
                .or_else(|| colour(e.color.clone()).filter(|_| lines_only)),
            font_size: e.font_size,
            text,
            ref_id,
            from: end(&e.from)?,
            to: end(&e.to)?,
            ..NewBoardElement::new(kind, at.x, at.y, at.w, at.h)
        });
    }
    // Frames under what is in them.
    out.sort_by_key(|e| e.kind != ElementKind::Frame);
    Ok((out, grown))
}

impl TaskServer {
    /// Boards this server created may always be changed; the user's follow the setting.
    fn check_may_edit_board(&self, board: &Board) -> Result<(), String> {
        if self
            .created_boards
            .lock()
            .is_ok_and(|mine| mine.contains(&board.id))
        {
            return Ok(());
        }
        self.check_may_edit_users("this board")
    }

    fn board_content(&self, id: &str) -> Result<taskmaster_core::BoardContent, String> {
        self.with_store(|s| s.board_elements(id))
    }
}

#[tool_router(router = boards_router, vis = "pub(crate)")]
impl TaskServer {
    #[tool(
        description = "The user's boards (whiteboards with stickies, text, shapes, frames, \
                       ink, and cards of tasks and notes): title, what it belongs to, last \
                       edit and id. query finds words in titles and on boards. Templates are \
                       marked."
    )]
    pub fn list_boards(&self, Parameters(p): Parameters<ListBoards>) -> ToolResult {
        let limit = list_limit(p.limit) as usize;
        let query = p.query.as_deref().map(str::trim).filter(|q| !q.is_empty());
        let (snapshot, hits) = self.with_store(|s| {
            let hits = match query {
                Some(q) => Some(s.search_boards(q, super::MAX_LIST)?),
                None => None,
            };
            Ok((s.snapshot()?, hits))
        })?;
        let mut lines = Vec::new();
        match &hits {
            Some(hits) => {
                for hit in hits {
                    let Some(board) = snapshot.boards.iter().find(|b| b.id == hit.board_id) else {
                        continue;
                    };
                    let on = (hit.element_id.as_ref())
                        .map_or(String::new(), |id| format!(" (on `{id}`)"));
                    lines.push(format!(
                        "{}\n  {}{on}",
                        line(&snapshot, board),
                        hit.snippet.replace('\n', " ")
                    ));
                }
            }
            None => {
                let mut sorted: Vec<&Board> = snapshot.boards.iter().collect();
                sorted.sort_by_key(|b| std::cmp::Reverse(b.updated_at));
                lines = sorted.into_iter().map(|b| line(&snapshot, b)).collect();
            }
        }
        let more = lines.len().saturating_sub(limit);
        lines.truncate(limit);
        let mut out = listing(lines, more, "No boards match.");
        if query.is_none() {
            let names: Vec<String> = built_in_templates()
                .map_err(|e| e.to_string())?
                .into_iter()
                .map(|t| format!("{} ({})", t.key, t.about.trim_end_matches('.')))
                .collect();
            out.push_str(&format!(
                "\n\nBuilt-in templates for create_board: {}",
                names.join("; ")
            ));
        }
        Ok(out)
    }

    #[tool(
        description = "One board as markdown: its frames and what is in them (stickies, text, \
                       shapes, task and note cards, images, with positions, sizes and ids), \
                       what is outside frames, connectors as edges, pen strokes in a word, and \
                       open comments. frame narrows it to one."
    )]
    pub fn get_board(&self, Parameters(p): Parameters<GetBoard>) -> ToolResult {
        let snapshot = self.with_store(|s| s.snapshot())?;
        let board = find_board(&snapshot, &p.board_id)?;
        let content = self.board_content(&board.id)?;
        let only = match p.frame.as_deref().filter(|f| !f.trim().is_empty()) {
            Some(frame) => Some(find_frame(&content.elements, frame)?),
            None => None,
        };
        Ok(render(&snapshot, board, &content, only))
    }

    #[tool(
        description = "Create a board for the user, blank or from a template (a built-in one, \
                       or a board's id to copy), optionally belonging to a project, epic or \
                       task. Returns its id; fill it with add_board_elements."
    )]
    pub fn create_board(&self, Parameters(p): Parameters<CreateBoard>) -> ToolResult {
        let snapshot = self.with_store(|s| s.snapshot())?;
        let given = |id: Option<String>| super::non_empty(id);
        let owners: Vec<BoardOwner> = [
            given(p.project_id).map(BoardOwner::Project),
            given(p.epic_id).map(BoardOwner::Epic),
            given(p.task_id).map(BoardOwner::Task),
        ]
        .into_iter()
        .flatten()
        .collect();
        if owners.len() > 1 {
            return Err("a board belongs to one project, epic or task".into());
        }
        let id = new_id();
        let board = NewBoard {
            id: Some(id.clone()),
            title: p.title,
            owner: owners.into_iter().next(),
            ..NewBoard::default()
        };
        let command = match given(p.template) {
            None => Command::CreateBoard { board },
            Some(t) => {
                let built_in = built_in_templates().map_err(|e| e.to_string())?;
                let named = built_in
                    .iter()
                    .find(|b| b.key.eq_ignore_ascii_case(&t) || b.name.eq_ignore_ascii_case(&t));
                let template = match named {
                    Some(b) => BoardTemplate::BuiltIn(b.key.to_owned()),
                    None => BoardTemplate::Board(
                        find_board(&snapshot, &t)
                            .map_err(|_| format!("no template and no board is {t}"))?
                            .id
                            .clone(),
                    ),
                };
                Command::CreateBoardFromTemplate { template, board }
            }
        };
        let changes = self.write(vec![command])?;
        if let Ok(mut mine) = self.created_boards.lock() {
            mine.insert(id.clone());
        }
        let made = changes
            .boards
            .iter()
            .find(|b| b.id == id)
            .ok_or("the board was not written")?;
        Ok(format!(
            "Created board {} (`{id}`){}",
            title(made),
            change_line(&changes)
        ))
    }

    #[tool(
        description = "Add to a board: stickies, text, shapes, frames, cards of tasks \
                       (task_id) and notes (note_id), and connectors (from, to). Without x \
                       and y they are laid out for you: in their frame (which grows), or \
                       beside what is on the board. To add a frame with things in it, give \
                       the frame a key and the others that key as frame. Returns their ids."
    )]
    pub fn add_board_elements(&self, Parameters(p): Parameters<AddBoardElements>) -> ToolResult {
        let snapshot = self.with_store(|s| s.snapshot())?;
        let board = find_board(&snapshot, &p.board_id)?;
        self.check_may_edit_board(board)?;
        if p.elements.is_empty() || p.elements.len() > MAX_CALL {
            return Err(format!("give 1 to {MAX_CALL} elements"));
        }
        for e in &p.elements {
            if let Some(id) = &e.task_id {
                find_task(&snapshot, id)?;
            }
        }
        let live = self.board_content(&board.id)?.elements;
        let frame = p.frame.as_deref().filter(|f| !f.trim().is_empty());
        let (elements, grown) = plan(&live, frame, &p.elements)?;
        let mut commands = vec![Command::AddBoardElements {
            board_id: board.id.clone(),
            elements,
        }];
        if !grown.is_empty() {
            commands.push(Command::UpdateBoardElements {
                board_id: board.id.clone(),
                updates: grown,
            });
        }
        let changes = self.write(commands)?;
        let added: Vec<&BoardElement> = (changes.board_elements.iter())
            .filter(|e| !live.iter().any(|l| l.id == e.id))
            .collect();
        let lines: Vec<String> = added
            .iter()
            .map(|e| {
                element_line(&snapshot, e)
                    .unwrap_or_else(|| format!("- {} (`{}`)", e.kind.as_str(), e.id))
            })
            .collect();
        let s = if added.len() == 1 { "" } else { "s" };
        Ok(format!(
            "Added {} element{s} to {}:\n{}{}",
            added.len(),
            title(board),
            lines.join("\n"),
            change_line(&changes)
        ))
    }

    #[tool(
        description = "Change elements of a board: text, place, size, colours, font size or \
                       frame. Moving a frame moves what is in it."
    )]
    pub fn update_board_elements(
        &self,
        Parameters(p): Parameters<UpdateBoardElements>,
    ) -> ToolResult {
        let snapshot = self.with_store(|s| s.snapshot())?;
        let board = find_board(&snapshot, &p.board_id)?;
        self.check_may_edit_board(board)?;
        if p.updates.is_empty() || p.updates.len() > MAX_CALL {
            return Err(format!("give 1 to {MAX_CALL} updates"));
        }
        let live = self.board_content(&board.id)?.elements;
        let named: HashSet<&str> = p.updates.iter().map(|u| u.id.as_str()).collect();
        let mut updates: Vec<BoardElementUpdate> = Vec::new();
        for u in &p.updates {
            let e = live
                .iter()
                .find(|e| e.id == u.id)
                .ok_or_else(|| format!("nothing on this board is {}", u.id))?;
            let mut changes = Vec::new();
            let text = |t: &String| Some(t.clone()).filter(|t| !t.trim().is_empty());
            changes.extend(u.text.as_ref().map(|t| ElementChange::Text(text(t))));
            changes.extend(u.x.map(ElementChange::X));
            changes.extend(u.y.map(ElementChange::Y));
            changes.extend(u.w.map(ElementChange::W));
            changes.extend(u.h.map(ElementChange::H));
            if let Some(c) = &u.color {
                changes.push(ElementChange::FillColor(colour(Some(c.clone()))));
            }
            if let Some(c) = &u.stroke_color {
                changes.push(ElementChange::StrokeColor(colour(Some(c.clone()))));
            }
            changes.extend(u.font_size.map(|s| ElementChange::FontSize(Some(s))));
            if let Some(frame) = u.frame.as_deref().map(str::trim) {
                let id = match frame {
                    "" => None,
                    f => Some(find_frame(&live, f)?.id.clone()),
                };
                changes.push(ElementChange::FrameId(id));
            }
            if changes.is_empty() {
                return Err(format!("nothing to change on {}", u.id));
            }
            if e.kind == ElementKind::Frame {
                let (dx, dy) = (u.x.unwrap_or(e.x) - e.x, u.y.unwrap_or(e.y) - e.y);
                let inside = live.iter().filter(|o| o.frame_id.as_ref() == Some(&e.id));
                for o in inside.filter(|o| !named.contains(o.id.as_str())) {
                    if (dx != 0.0 || dy != 0.0) && o.kind != ElementKind::Connector {
                        updates.push(BoardElementUpdate {
                            id: o.id.clone(),
                            changes: vec![ElementChange::X(o.x + dx), ElementChange::Y(o.y + dy)],
                        });
                    }
                }
            }
            updates.push(BoardElementUpdate {
                id: u.id.clone(),
                changes,
            });
        }
        let changes = self.write(vec![Command::UpdateBoardElements {
            board_id: board.id.clone(),
            updates,
        }])?;
        Ok(format!(
            "Changed {} of the elements of {}.{}",
            changes.board_elements.len(),
            title(board),
            change_line(&changes)
        ))
    }

    #[tool(
        description = "Remove elements from a board (undo brings them back). What was in a \
                       removed frame stays; connectors keep their place. Tasks and notes whose \
                       cards are removed stay. Only when the user asks, or your own."
    )]
    pub fn delete_board_elements(
        &self,
        Parameters(p): Parameters<DeleteBoardElements>,
    ) -> ToolResult {
        let snapshot = self.with_store(|s| s.snapshot())?;
        let board = find_board(&snapshot, &p.board_id)?;
        self.check_may_edit_board(board)?;
        let count = p.ids.iter().collect::<HashSet<_>>().len();
        let changes = self.write(vec![Command::DeleteBoardElements {
            board_id: board.id.clone(),
            ids: p.ids,
        }])?;
        let s = if count == 1 { "" } else { "s" };
        Ok(format!(
            "Removed {count} element{s} from {}.{}",
            title(board),
            change_line(&changes)
        ))
    }

    #[tool(
        description = "Turn stickies, texts or shapes of a board into tasks: each becomes a \
                       task (first line its title, the rest its description) and its place a \
                       card of it. The user's own tasks unless owner is agent. One change: \
                       undo puts all of it back."
    )]
    pub fn make_tasks_from_stickies(
        &self,
        Parameters(p): Parameters<MakeTasksFromStickies>,
    ) -> ToolResult {
        let snapshot = self.with_store(|s| s.snapshot())?;
        let board = find_board(&snapshot, &p.board_id)?;
        self.check_may_edit_board(board)?;
        let owner = match p.owner.as_deref() {
            Some(o) => super::parse_owner(o)?,
            None => TaskOwner::Me,
        };
        if owner == TaskOwner::Me {
            self.check_may_edit_users("a task of their own")?;
        }
        if p.ids.is_empty() || p.ids.len() > MAX_CALL {
            return Err(format!("give 1 to {MAX_CALL} ids"));
        }
        let live = self.board_content(&board.id)?.elements;
        let mut chosen: Vec<&BoardElement> = Vec::new();
        for id in &p.ids {
            let e = live
                .iter()
                .find(|e| e.id == *id)
                .ok_or_else(|| format!("nothing on this board is {id}"))?;
            let can = matches!(
                e.kind,
                ElementKind::Sticky | ElementKind::Text | ElementKind::Shape
            );
            if !can || e.text.as_deref().unwrap_or("").trim().is_empty() {
                return Err(format!("{id} has no text to make a task of"));
            }
            if !chosen.iter().any(|c| c.id == e.id) {
                chosen.push(e);
            }
        }
        reading_order(&mut chosen);
        // The board's own project or epic, when none is given.
        let given = super::non_empty(p.project_id);
        let epic_id = super::non_empty(p.epic_id)
            .or_else(|| board.epic_id.clone().filter(|_| given.is_none()));
        let project_id = given.or_else(|| board.project_id.clone());
        let mut commands = Vec::new();
        let mut updates = Vec::new();
        for e in &chosen {
            let text = e.text.as_deref().unwrap_or("").trim();
            let (first, rest) = text.split_once('\n').unwrap_or((text, ""));
            let id = new_id();
            commands.push(Command::CreateTask {
                task: NewTask {
                    id: Some(id.clone()),
                    title: first.split_whitespace().collect::<Vec<_>>().join(" "),
                    description: rest.trim().to_owned(),
                    owner,
                    project_id: project_id.clone(),
                    epic_id: epic_id.clone(),
                    ..NewTask::default()
                },
            });
            updates.push(BoardElementUpdate {
                id: e.id.clone(),
                changes: vec![
                    ElementChange::Kind(ElementKind::Task),
                    ElementChange::RefId(id),
                ],
            });
        }
        commands.push(Command::UpdateBoardElements {
            board_id: board.id.clone(),
            updates,
        });
        let changes = self.write(commands)?;
        let after = self.with_store(|s| s.snapshot())?;
        let statuses = by_id(&after.statuses);
        let lines: Vec<String> = changes
            .tasks
            .iter()
            .map(|t| super::task_line(&statuses, t))
            .collect();
        let s = if lines.len() == 1 { "" } else { "s" };
        Ok(format!(
            "Made {} task{s} from {}:\n{}{}",
            lines.len(),
            title(board),
            lines.join("\n"),
            change_line(&changes)
        ))
    }
}
