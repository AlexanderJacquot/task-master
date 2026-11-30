//! Board commands: validation and the changes they write.

use std::collections::HashSet;

use serde_json::{Map, Value, json};

use super::model::{
    BoardBackground, BoardChange, BoardElement, BoardElementUpdate, BoardFolder, BoardFolderChange,
    BoardOwner, ConnectorEnd, ElementChange, ElementKind, NewBoard, NewBoardElement,
    NewBoardFolder,
};
use super::{
    Board, MAX_BOARD_ELEMENTS, MAX_BOARD_TITLE_CHARS, MAX_COORDINATE, MAX_ELEMENT_TEXT_CHARS,
    MAX_POINTS_BYTES, connector, points, query,
};
use crate::commands::{client_id, linked_epic, linked_project, linked_task};
use crate::error::{Error, Result};
use crate::model::Id;
use crate::notes::MAX_FOLDER_DEPTH;
use crate::ops::{Batch, Change, Entity, OpKind, Patch};
use crate::rank;

/// Longest folder name, in characters.
const MAX_FOLDER_NAME_CHARS: usize = 100;
/// Longest `style`, in bytes.
const MAX_STYLE_BYTES: usize = 4096;
/// Largest stroke width and font size, in world units.
const MAX_SIZE: f64 = 10_000.0;

// ---------------------------------------------------------------------------------------
// Folders

pub(crate) fn create_folder(b: &mut Batch<'_, '_>, n: NewBoardFolder) -> Result<()> {
    let id = client_id(n.id)?;
    let name = folder_name(&n.name)?;
    if let Some(parent) = &n.parent_id {
        live_folder(b, parent)?;
        if depth(b, parent)? + 1 > MAX_FOLDER_DEPTH {
            return Err(too_deep());
        }
    }
    let rank = match n.rank {
        Some(r) => {
            rank::validate(&r)?;
            r
        }
        None => end_of_level(b, n.parent_id.as_deref())?,
    };
    b.apply(Change::new(
        Entity::BoardFolder,
        &id,
        OpKind::Create,
        json!({
            "name": name,
            "parent_id": n.parent_id,
            "rank": rank,
            "created_at": b.now,
            "updated_at": b.now,
            "deleted_at": null,
        }),
    ))
}

pub(crate) fn update_folder(
    b: &mut Batch<'_, '_>,
    id: &str,
    changes: Vec<BoardFolderChange>,
) -> Result<()> {
    if changes.is_empty() {
        return Err(Error::invalid(
            "update_board_folder needs at least one change",
        ));
    }
    let folder = live_folder(b, id)?;
    let mut patch = Map::new();
    let mut moved_to: Option<Option<Id>> = None;
    for change in changes {
        let (key, value) = match change {
            BoardFolderChange::Name(n) => ("name", json!(folder_name(&n)?)),
            BoardFolderChange::ParentId(parent) => {
                if let Some(p) = &parent {
                    live_folder(b, p)?;
                    if p == id || ancestors(b, p)?.iter().any(|a| a == id) {
                        return Err(Error::invalid(
                            "a folder cannot move into itself or one of its own folders",
                        ));
                    }
                    if depth(b, p)? + subtree_height(b, id)? > MAX_FOLDER_DEPTH {
                        return Err(too_deep());
                    }
                }
                moved_to = Some(parent.clone());
                ("parent_id", json!(parent))
            }
            BoardFolderChange::Rank(r) => {
                rank::validate(&r)?;
                ("rank", json!(r))
            }
        };
        patch.insert(key.into(), value);
    }
    if let Some(parent) = moved_to
        && parent != folder.parent_id
        && !patch.contains_key("rank")
    {
        patch.insert("rank".into(), json!(end_of_level(b, parent.as_deref())?));
    }
    update(b, Entity::BoardFolder, id, patch)
}

/// Moves the folder's boards and subfolders up into its parent (the top level for a
/// top-level folder), at the end and in their order, then deletes it. Undo puts them back.
pub(crate) fn delete_folder(b: &mut Batch<'_, '_>, id: &str) -> Result<()> {
    let parent = live_folder(b, id)?.parent_id;
    for (entity, column) in [
        (Entity::BoardFolder, "parent_id"),
        (Entity::Board, "folder_id"),
    ] {
        let inside = ids(
            b,
            &format!(
                "SELECT id FROM {} WHERE {column} = ?1 AND deleted_at IS NULL ORDER BY rank, id",
                entity.table()
            ),
            id,
        )?;
        let mut last = match entity {
            Entity::Board => end_rank(b, parent.as_deref())?,
            _ => end_folder_rank(b, parent.as_deref())?,
        };
        for child in inside {
            let rank = rank::key_between(last.as_deref(), None)?;
            let mut patch = Map::new();
            patch.insert(column.into(), json!(parent));
            patch.insert("rank".into(), json!(rank));
            update(b, entity, &child, patch)?;
            last = Some(rank);
        }
    }
    delete(b, Entity::BoardFolder, id)
}

/// The last rank among the live folders in `parent` (`None`: the top level).
fn end_folder_rank(b: &Batch<'_, '_>, parent: Option<&str>) -> Result<Option<String>> {
    Ok(b.tx.query_row(
        "SELECT MAX(rank) FROM board_folders WHERE parent_id IS ?1 AND deleted_at IS NULL",
        [parent],
        |r| r.get(0),
    )?)
}

fn end_of_level(b: &Batch<'_, '_>, parent: Option<&str>) -> Result<String> {
    rank::key_between(end_folder_rank(b, parent)?.as_deref(), None)
}

/// The folders above `id`, its parent first.
fn ancestors(b: &Batch<'_, '_>, id: &str) -> Result<Vec<Id>> {
    let mut out: Vec<Id> = Vec::new();
    let mut current = query::folder(b.tx, id)?.parent_id;
    while let Some(parent) = current {
        // A cycle (only from a merge not repaired yet) stops here instead of looping.
        if out.contains(&parent) {
            break;
        }
        current = query::folder(b.tx, &parent)?.parent_id;
        out.push(parent);
    }
    Ok(out)
}

/// How deep a folder sits (1 at the top).
fn depth(b: &Batch<'_, '_>, id: &str) -> Result<usize> {
    Ok(ancestors(b, id)?.len() + 1)
}

/// Levels in the folder and the live folders under it (1 for a folder with none).
fn subtree_height(b: &Batch<'_, '_>, id: &str) -> Result<usize> {
    let mut height = 1;
    let mut level = vec![id.to_owned()];
    while height <= MAX_FOLDER_DEPTH {
        let mut next = Vec::new();
        for parent in &level {
            next.extend(ids(
                b,
                "SELECT id FROM board_folders WHERE parent_id = ?1 AND deleted_at IS NULL",
                parent,
            )?);
        }
        if next.is_empty() {
            break;
        }
        height += 1;
        level = next;
    }
    Ok(height)
}

fn too_deep() -> Error {
    Error::invalid(format!(
        "folders nest at most {MAX_FOLDER_DEPTH} levels deep"
    ))
}

fn folder_name(raw: &str) -> Result<String> {
    let name = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err(Error::invalid("folder name cannot be empty"));
    }
    if name.chars().count() > MAX_FOLDER_NAME_CHARS {
        return Err(Error::invalid(format!(
            "a folder name has at most {MAX_FOLDER_NAME_CHARS} characters"
        )));
    }
    Ok(name)
}

fn live_folder(b: &Batch<'_, '_>, id: &str) -> Result<BoardFolder> {
    let folder = query::folder(b.tx, id)?;
    if folder.deleted_at.is_some() {
        return Err(Error::not_found("board folder", id));
    }
    Ok(folder)
}

// ---------------------------------------------------------------------------------------
// Boards

pub(crate) fn create_board(b: &mut Batch<'_, '_>, n: NewBoard) -> Result<()> {
    let id = client_id(n.id)?;
    let title = board_title(&n.title)?;
    if let Some(folder_id) = &n.folder_id {
        live_folder(b, folder_id)?;
    }
    let rank = match n.rank {
        Some(r) => {
            rank::validate(&r)?;
            r
        }
        None => end_of_folder(b, n.folder_id.as_deref())?,
    };
    let mut row = owner_columns(b, n.owner)?;
    let rest = json!({
        "title": title,
        "folder_id": n.folder_id,
        "background": n.background.unwrap_or(BoardBackground::Dots).as_str(),
        "is_template": n.is_template,
        "rank": rank,
        "created_at": b.now,
        "updated_at": b.now,
        "deleted_at": null,
    });
    if let Value::Object(rest) = rest {
        row.extend(rest);
    }
    b.apply(Change {
        entity: Entity::Board,
        entity_id: id,
        kind: OpKind::Create,
        patch: row,
    })
}

pub(crate) fn update_board(
    b: &mut Batch<'_, '_>,
    id: &str,
    changes: Vec<BoardChange>,
) -> Result<()> {
    if changes.is_empty() {
        return Err(Error::invalid("update_board needs at least one change"));
    }
    let board = live_board(b, id)?;
    let mut patch = Map::new();
    let mut moved_to: Option<Option<Id>> = None;
    for change in changes {
        let (key, value) = match change {
            BoardChange::Title(t) => ("title", json!(board_title(&t)?)),
            BoardChange::FolderId(folder) => {
                if let Some(f) = &folder {
                    live_folder(b, f)?;
                }
                moved_to = Some(folder.clone());
                ("folder_id", json!(folder))
            }
            BoardChange::Owner(owner) => {
                patch.extend(owner_columns(b, owner)?);
                continue;
            }
            BoardChange::Background(v) => ("background", json!(v.as_str())),
            BoardChange::IsTemplate(v) => ("is_template", json!(v)),
            BoardChange::Rank(r) => {
                rank::validate(&r)?;
                ("rank", json!(r))
            }
        };
        patch.insert(key.into(), value);
    }
    if let Some(folder) = moved_to
        && folder != board.folder_id
        && !patch.contains_key("rank")
    {
        patch.insert("rank".into(), json!(end_of_folder(b, folder.as_deref())?));
    }
    update(b, Entity::Board, id, patch)
}

/// One op, whatever is on the board: reads hide the elements of a deleted board.
pub(crate) fn delete_board(b: &mut Batch<'_, '_>, id: &str) -> Result<()> {
    live_board(b, id)?;
    delete(b, Entity::Board, id)
}

/// Boards owned by a row about to be deleted lose their owner and stay in their folder.
/// `column` is `project_id`, `epic_id` or `task_id`.
pub(crate) fn release_owned(b: &mut Batch<'_, '_>, column: &str, id: &str) -> Result<()> {
    let owned = ids(
        b,
        &format!("SELECT id FROM boards WHERE {column} = ?1 AND deleted_at IS NULL ORDER BY id"),
        id,
    )?;
    for board_id in owned {
        let patch = owner_columns(b, None)?;
        update(b, Entity::Board, &board_id, patch)?;
    }
    Ok(())
}

/// The owner as columns. All three are always written together, so merged edits of the
/// owner take one of them whole.
fn owner_columns(b: &Batch<'_, '_>, owner: Option<BoardOwner>) -> Result<Patch> {
    match &owner {
        Some(BoardOwner::Project(id)) => linked_project(b, id)?,
        Some(BoardOwner::Epic(id)) => linked_epic(b, id)?,
        Some(BoardOwner::Task(id)) => linked_task(b, id)?,
        None => {}
    }
    let mut columns = Map::new();
    for column in ["project_id", "epic_id", "task_id"] {
        columns.insert(column.into(), Value::Null);
    }
    match owner {
        Some(BoardOwner::Project(id)) => columns.insert("project_id".into(), json!(id)),
        Some(BoardOwner::Epic(id)) => columns.insert("epic_id".into(), json!(id)),
        Some(BoardOwner::Task(id)) => columns.insert("task_id".into(), json!(id)),
        None => None,
    };
    Ok(columns)
}

/// A title with its whitespace (line breaks included) tidied to single spaces.
fn board_title(raw: &str) -> Result<String> {
    let title = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.chars().count() > MAX_BOARD_TITLE_CHARS {
        return Err(Error::invalid(format!(
            "a board title has at most {MAX_BOARD_TITLE_CHARS} characters"
        )));
    }
    Ok(title)
}

fn end_rank(b: &Batch<'_, '_>, folder_id: Option<&str>) -> Result<Option<String>> {
    Ok(b.tx.query_row(
        "SELECT MAX(rank) FROM boards WHERE folder_id IS ?1 AND deleted_at IS NULL",
        [folder_id],
        |r| r.get(0),
    )?)
}

fn end_of_folder(b: &Batch<'_, '_>, folder_id: Option<&str>) -> Result<String> {
    rank::key_between(end_rank(b, folder_id)?.as_deref(), None)
}

pub(crate) fn live_board(b: &Batch<'_, '_>, id: &str) -> Result<Board> {
    let board = query::board(b.tx, id)?;
    if board.deleted_at.is_some() {
        return Err(Error::not_found("board", id));
    }
    Ok(board)
}

// ---------------------------------------------------------------------------------------
// Elements

/// Adds elements to a board. They may point at each other in any order (a connector before
/// its ends, an element before its frame).
pub(crate) fn add_elements(
    b: &mut Batch<'_, '_>,
    board_id: &str,
    elements: Vec<NewBoardElement>,
) -> Result<()> {
    if elements.is_empty() {
        return Err(Error::invalid(
            "add_board_elements needs at least one element",
        ));
    }
    live_board(b, board_id)?;
    let (live, mut last): (i64, Option<String>) = b.tx.query_row(
        "SELECT COUNT(*), MAX(rank) FROM board_elements
         WHERE board_id = ?1 AND deleted_at IS NULL",
        [board_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if usize::try_from(live).unwrap_or(usize::MAX) + elements.len() > MAX_BOARD_ELEMENTS {
        return Err(Error::invalid(format!(
            "a board has at most {MAX_BOARD_ELEMENTS} elements"
        )));
    }
    let mut pointing = Vec::new();
    for n in elements {
        let id = client_id(n.id.clone())?;
        let rank = match &n.rank {
            Some(r) => {
                rank::validate(r)?;
                r.clone()
            }
            None => rank::key_between(last.as_deref(), None)?,
        };
        if last.as_ref().is_none_or(|l| rank > *l) {
            last = Some(rank.clone());
        }
        if n.frame_id.is_some() || n.kind.has_ref() || n.kind == ElementKind::Connector {
            pointing.push(id.clone());
        }
        let row = new_row(b, board_id, rank, n)?;
        b.apply(Change {
            entity: Entity::BoardElement,
            entity_id: id,
            kind: OpKind::Create,
            patch: row,
        })?;
    }
    for id in pointing {
        let e = query::element(b.tx, &id)?;
        if let Some(frame) = &e.frame_id {
            check_frame(b, &e, frame)?;
        }
        if let Some(ref_id) = &e.ref_id {
            check_ref(b, board_id, e.kind, ref_id)?;
        }
        for end in [&e.from_id, &e.to_id].into_iter().flatten() {
            check_end(b, &e, end)?;
        }
        check_connector(&e)?;
    }
    Ok(())
}

/// The row of a new element. Absent fields are left out of the op (the columns default to
/// NULL): each field written is also a row of `field_clocks`, and boards have many elements.
fn new_row(b: &Batch<'_, '_>, board_id: &str, rank: String, n: NewBoardElement) -> Result<Patch> {
    let kind = n.kind;
    let mut row = Map::new();
    let mut put = |key: &str, value: Value| {
        if !value.is_null() {
            row.insert(key.into(), value);
        }
    };
    put("board_id", json!(board_id));
    put("kind", json!(kind.as_str()));
    put("rank", json!(rank));
    put("created_at", json!(b.now));
    put("updated_at", json!(b.now));
    put("author_id", json!(b.author));
    put("frame_id", json!(n.frame_id));
    if n.locked {
        put("locked", json!(1));
    }
    put("ref_id", json!(n.ref_id));
    for (end, id, anchor) in [
        (&n.from, "from_id", "from_anchor"),
        (&n.to, "to_id", "to_anchor"),
    ] {
        if let Some(end) = end {
            put(id, json!(end.id));
            put(anchor, json!(end.anchor.as_str()));
        }
    }
    let mut set = |change: ElementChange| -> Result<()> {
        if let Some((key, value)) = plain_fields(kind, change)? {
            put(key, value);
        }
        Ok(())
    };
    set(ElementChange::X(n.x))?;
    set(ElementChange::Y(n.y))?;
    set(ElementChange::W(n.w))?;
    set(ElementChange::H(n.h))?;
    if n.rotation != 0.0 {
        set(ElementChange::Rotation(n.rotation))?;
    }
    if let Some(shape) = n.shape {
        set(ElementChange::Shape(shape))?;
    }
    set(ElementChange::StrokeColor(n.stroke_color))?;
    set(ElementChange::FillColor(n.fill_color))?;
    set(ElementChange::StrokeWidth(n.stroke_width))?;
    set(ElementChange::FontSize(n.font_size))?;
    set(ElementChange::TextAlign(n.text_align))?;
    set(ElementChange::Style(n.style))?;
    set(ElementChange::Text(n.text))?;
    set(ElementChange::Points(n.points))?;

    if n.frame_id.is_some() && kind == ElementKind::Frame {
        return Err(frames_do_not_nest());
    }
    if (n.from.is_some() || n.to.is_some()) && kind != ElementKind::Connector {
        return Err(unused(kind, "connector ends"));
    }
    if n.ref_id.is_some() != kind.has_ref() {
        return Err(if kind.has_ref() {
            Error::invalid(format!("a {} element needs a ref_id", kind.as_str()))
        } else {
            unused(kind, "ref_id")
        });
    }
    if kind == ElementKind::Shape && n.shape.is_none() {
        return Err(Error::invalid("a shape element needs its shape"));
    }
    if kind == ElementKind::Stroke && !row.contains_key("points") {
        return Err(Error::invalid("a stroke needs its points"));
    }
    Ok(row)
}

/// Changes elements of a board. An element deleted since (by a teammate) is skipped, as in
/// a merge: its delete wins, and the rest of the gesture still applies. Fields already at
/// the value are not written, so they do not win over a concurrent edit.
pub(crate) fn update_elements(
    b: &mut Batch<'_, '_>,
    board_id: &str,
    updates: Vec<BoardElementUpdate>,
) -> Result<()> {
    if updates.is_empty() || updates.iter().any(|u| u.changes.is_empty()) {
        return Err(Error::invalid(
            "update_board_elements needs at least one change per element",
        ));
    }
    live_board(b, board_id)?;
    for BoardElementUpdate { id, changes } in updates {
        let before = on_board(b, board_id, &id)?;
        if before.deleted_at.is_some() {
            continue;
        }
        let patch = update_patch(b, &before, changes)?;
        if patch.is_empty() {
            continue;
        }
        let ends = ["points", "from_id", "to_id"]
            .iter()
            .any(|column| patch.contains_key(*column));
        update(b, Entity::BoardElement, &id, patch)?;
        if ends {
            check_connector(&query::element(b.tx, &id)?)?;
        }
    }
    Ok(())
}

fn update_patch(
    b: &Batch<'_, '_>,
    before: &BoardElement,
    changes: Vec<ElementChange>,
) -> Result<Patch> {
    let kind = changes
        .iter()
        .rev()
        .find_map(|c| match c {
            ElementChange::Kind(k) => Some(*k),
            _ => None,
        })
        .unwrap_or(before.kind);
    let mut patch = Map::new();
    if kind != before.kind {
        if !kind.converts() || !before.kind.converts() {
            return Err(Error::invalid(format!(
                "a {} element cannot become a {} element",
                before.kind.as_str(),
                kind.as_str()
            )));
        }
        patch.insert("kind".into(), json!(kind.as_str()));
        // Fields the new kind does not use.
        if !kind.has_text() {
            for column in ["text", "font_size", "text_align"] {
                patch.insert(column.into(), Value::Null);
            }
        }
        if !kind.has_ref() {
            patch.insert("ref_id".into(), Value::Null);
        }
        if kind != ElementKind::Shape {
            patch.insert("shape".into(), Value::Null);
        }
    }
    for change in changes {
        match change {
            ElementChange::Kind(_) => {}
            ElementChange::Rank(r) => {
                rank::validate(&r)?;
                patch.insert("rank".into(), json!(r));
            }
            ElementChange::FrameId(frame) => {
                if let Some(frame) = &frame {
                    check_frame(b, before, frame)?;
                }
                patch.insert("frame_id".into(), json!(frame));
            }
            ElementChange::RefId(ref_id) => {
                if !kind.has_ref() {
                    return Err(unused(kind, "ref_id"));
                }
                check_ref(b, &before.board_id, kind, &ref_id)?;
                patch.insert("ref_id".into(), json!(ref_id));
            }
            ElementChange::From(end) => set_end(b, before, &mut patch, "from", end)?,
            ElementChange::To(end) => set_end(b, before, &mut patch, "to", end)?,
            ElementChange::Locked(locked) => {
                patch.insert("locked".into(), json!(i64::from(locked)));
            }
            other => {
                if let Some((key, value)) = plain_fields(kind, other)? {
                    patch.insert(key.into(), value);
                }
            }
        }
    }
    if kind != before.kind {
        let set = |column: &str| patch.get(column).is_some_and(|v| !v.is_null());
        if kind.has_ref() && !set("ref_id") {
            return Err(Error::invalid(format!(
                "a {} element needs a ref_id",
                kind.as_str()
            )));
        }
        if kind == ElementKind::Shape && !set("shape") {
            return Err(Error::invalid("a shape element needs its shape"));
        }
    }
    // Only what changes is written; a connector's end keeps its two columns together.
    let columns: Vec<&str> = patch.keys().map(String::as_str).collect();
    let current =
        crate::ops::read_row(b.tx, Entity::BoardElement, &before.id, &columns)?.unwrap_or_default();
    let mut same: HashSet<String> = patch
        .iter()
        .filter(|(key, value)| current.get(*key) == Some(*value))
        .map(|(key, _)| key.clone())
        .collect();
    for (id, anchor) in [("from_id", "from_anchor"), ("to_id", "to_anchor")] {
        if same.contains(id) != same.contains(anchor) {
            same.remove(id);
            same.remove(anchor);
        }
    }
    patch.retain(|key, _| !same.contains(key));
    Ok(patch)
}

fn set_end(
    b: &Batch<'_, '_>,
    connector: &BoardElement,
    patch: &mut Patch,
    side: &str,
    end: Option<ConnectorEnd>,
) -> Result<()> {
    if connector.kind != ElementKind::Connector {
        return Err(unused(connector.kind, "connector ends"));
    }
    if let Some(end) = &end {
        check_end(b, connector, &end.id)?;
    }
    let (id, anchor) = match end {
        Some(end) => (json!(end.id), json!(end.anchor.as_str())),
        None => (Value::Null, Value::Null),
    };
    patch.insert(format!("{side}_id"), id);
    patch.insert(format!("{side}_anchor"), anchor);
    Ok(())
}

/// Removes elements of a board; those already deleted are skipped. What sat in a removed
/// frame stays where it is, and a connector's end on a removed element becomes a free point.
/// One batch: undo brings everything back as it was.
pub(crate) fn delete_elements(
    b: &mut Batch<'_, '_>,
    board_id: &str,
    element_ids: Vec<Id>,
) -> Result<()> {
    if element_ids.is_empty() {
        return Err(Error::invalid(
            "delete_board_elements needs at least one element",
        ));
    }
    live_board(b, board_id)?;
    let mut removed: Vec<BoardElement> = Vec::new();
    let mut gone: HashSet<Id> = HashSet::new();
    for id in element_ids {
        let e = on_board(b, board_id, &id)?;
        if e.deleted_at.is_none() && gone.insert(id) {
            removed.push(e);
        }
    }
    // A replica may get only part of the batch (a sync page ends inside it): no element may
    // be seen pointing at a deleted one, or it would be repaired for nothing. So what points
    // goes before what it points at, and undo, which goes backwards, restores it after.
    removed.sort_by_key(|e| match e.kind {
        ElementKind::Connector => 0,
        ElementKind::Frame => 2,
        _ => 1,
    });
    for frame in removed.iter().filter(|e| e.kind == ElementKind::Frame) {
        let inside = ids(
            b,
            "SELECT id FROM board_elements WHERE frame_id = ?1 AND deleted_at IS NULL
             AND board_id = (SELECT board_id FROM board_elements WHERE id = ?1) ORDER BY id",
            &frame.id,
        )?;
        for id in inside.into_iter().filter(|id| !gone.contains(id)) {
            let mut patch = Map::new();
            patch.insert("frame_id".into(), Value::Null);
            update(b, Entity::BoardElement, &id, patch)?;
        }
    }
    for c in query::attached_connectors(b.tx, board_id)? {
        let on_gone = |id: &Option<Id>| id.as_ref().is_some_and(|id| gone.contains(id));
        let (from, to) = (on_gone(&c.from_id), on_gone(&c.to_id));
        if (from || to) && !gone.contains(&c.id) {
            connector::detach(b, &c, from, to)?;
        }
    }
    for e in &removed {
        super::comments::free(b, e)?;
    }
    for e in removed {
        delete(b, Entity::BoardElement, &e.id)?;
    }
    Ok(())
}

/// An element of the board, deleted ones included.
pub(super) fn on_board(b: &Batch<'_, '_>, board_id: &str, id: &str) -> Result<BoardElement> {
    let e = query::element(b.tx, id)?;
    if e.board_id != board_id {
        return Err(Error::not_found("board element", id));
    }
    Ok(e)
}

/// A live element of the same board.
fn neighbour(b: &Batch<'_, '_>, e: &BoardElement, id: &str) -> Result<BoardElement> {
    let other = on_board(b, &e.board_id, id)?;
    if other.deleted_at.is_some() {
        return Err(Error::not_found("board element", id));
    }
    Ok(other)
}

fn check_frame(b: &Batch<'_, '_>, e: &BoardElement, frame_id: &str) -> Result<()> {
    if e.kind == ElementKind::Frame {
        return Err(frames_do_not_nest());
    }
    if neighbour(b, e, frame_id)?.kind != ElementKind::Frame {
        return Err(Error::invalid(format!("element {frame_id} is not a frame")));
    }
    Ok(())
}

fn check_end(b: &Batch<'_, '_>, connector: &BoardElement, id: &str) -> Result<()> {
    if neighbour(b, connector, id)?.kind == ElementKind::Connector {
        return Err(Error::invalid(
            "a connector cannot be attached to a connector",
        ));
    }
    Ok(())
}

/// A connector with a free end keeps its two end points in `points`.
fn check_connector(e: &BoardElement) -> Result<()> {
    if e.kind != ElementKind::Connector {
        return Ok(());
    }
    let count = match &e.points {
        Some(p) => points::decode(p)?.len(),
        None => 0,
    };
    let free = e.from_id.is_none() || e.to_id.is_none();
    if count != 2 && (free || count != 0) {
        return Err(Error::invalid(
            "a connector with a free end needs its two points",
        ));
    }
    Ok(())
}

/// What a task card, note card or image shows: a live task or note (of this space, or of
/// the team's for a personal board), or a live attachment of this board.
pub(super) fn check_ref(
    b: &Batch<'_, '_>,
    board_id: &str,
    kind: ElementKind,
    ref_id: &str,
) -> Result<()> {
    match kind {
        ElementKind::Task => linked_task(b, ref_id),
        ElementKind::Note => {
            if b.linked.contains(ref_id) {
                return Ok(());
            }
            crate::notes::live_note(b, ref_id).map(|_| ())
        }
        ElementKind::Image => {
            let attachment = crate::query::attachment(b.tx, ref_id)?;
            if attachment.deleted_at.is_some() || attachment.board_id.as_deref() != Some(board_id) {
                return Err(Error::not_found("attachment", ref_id));
            }
            Ok(())
        }
        _ => Err(unused(kind, "ref_id")),
    }
}

/// The column a change writes, for changes that only concern the element itself.
fn plain_fields(kind: ElementKind, change: ElementChange) -> Result<Option<(&'static str, Value)>> {
    let has_text = |field: &str, set: bool| {
        if set && !kind.has_text() {
            return Err(unused(kind, field));
        }
        Ok(())
    };
    Ok(Some(match change {
        ElementChange::X(v) => ("x", json!(coordinate("x", v)?)),
        ElementChange::Y(v) => ("y", json!(coordinate("y", v)?)),
        ElementChange::W(v) => ("w", json!(extent("w", v)?)),
        ElementChange::H(v) => ("h", json!(extent("h", v)?)),
        ElementChange::Rotation(v) => {
            if !v.is_finite() || v.abs() > MAX_SIZE {
                return Err(Error::invalid("rotation must be an angle in radians"));
            }
            let v = (v * 1e6).round() / 1e6 + 0.0;
            // Its place is its two ends.
            if kind == ElementKind::Connector && v != 0.0 {
                return Err(unused(kind, "rotation"));
            }
            ("rotation", json!(v))
        }
        ElementChange::Shape(v) => {
            if kind != ElementKind::Shape {
                return Err(unused(kind, "shape"));
            }
            ("shape", json!(v.as_str()))
        }
        ElementChange::StrokeColor(v) => ("stroke_color", color("stroke_color", v)?),
        ElementChange::FillColor(v) => ("fill_color", color("fill_color", v)?),
        ElementChange::StrokeWidth(v) => ("stroke_width", size("stroke_width", v)?),
        ElementChange::FontSize(v) => {
            has_text("font_size", v.is_some())?;
            ("font_size", size("font_size", v)?)
        }
        ElementChange::TextAlign(v) => {
            has_text("text_align", v.is_some())?;
            ("text_align", json!(v.map(super::TextAlign::as_str)))
        }
        ElementChange::Style(v) => {
            if let Some(style) = &v {
                let object = serde_json::from_str::<Map<String, Value>>(style).is_ok();
                if style.len() > MAX_STYLE_BYTES || !object {
                    return Err(Error::invalid(format!(
                        "style must be a JSON object of at most {MAX_STYLE_BYTES} bytes"
                    )));
                }
            }
            ("style", json!(v))
        }
        ElementChange::Text(v) => {
            has_text("text", v.is_some())?;
            if let Some(text) = &v
                && text.len() > MAX_ELEMENT_TEXT_CHARS
                && text.chars().count() > MAX_ELEMENT_TEXT_CHARS
            {
                return Err(Error::invalid(format!(
                    "an element's text has at most {MAX_ELEMENT_TEXT_CHARS} characters"
                )));
            }
            ("text", json!(v))
        }
        ElementChange::Points(v) => {
            match &v {
                Some(_) if !kind.has_points() => return Err(unused(kind, "points")),
                None if kind == ElementKind::Stroke => {
                    return Err(Error::invalid("a stroke needs its points"));
                }
                Some(p) if p.len() > MAX_POINTS_BYTES => {
                    return Err(Error::invalid(format!(
                        "points are limited to {} KB; split the stroke",
                        MAX_POINTS_BYTES / 1024
                    )));
                }
                Some(p) => {
                    points::decode(p)?;
                }
                None => {}
            }
            ("points", json!(v))
        }
        ElementChange::Kind(_)
        | ElementChange::Rank(_)
        | ElementChange::FrameId(_)
        | ElementChange::RefId(_)
        | ElementChange::From(_)
        | ElementChange::To(_)
        | ElementChange::Locked(_) => return Ok(None),
    }))
}

/// Three decimals: far below a pixel at any zoom, short in the op log, and exact when the
/// number is written to JSON and read back, so every replica holds the same value.
pub(super) fn round_coordinate(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0 + 0.0
}

pub(super) fn coordinate(field: &str, v: f64) -> Result<f64> {
    if !v.is_finite() || v.abs() > MAX_COORDINATE {
        return Err(Error::invalid(format!(
            "{field} must be a number within {MAX_COORDINATE} of the origin"
        )));
    }
    Ok(round_coordinate(v))
}

fn extent(field: &str, v: f64) -> Result<f64> {
    if v < 0.0 {
        return Err(Error::invalid(format!("{field} cannot be negative")));
    }
    coordinate(field, v)
}

fn size(field: &str, v: Option<f64>) -> Result<Value> {
    match v {
        Some(v) if !v.is_finite() || !(0.0..=MAX_SIZE).contains(&v) => Err(Error::invalid(
            format!("{field} must be between 0 and {MAX_SIZE}"),
        )),
        v => Ok(json!(v.map(round_coordinate))),
    }
}

/// A palette key (lowercase letters, digits, `-` and `_`), or `#rrggbb`.
fn color(field: &str, v: Option<String>) -> Result<Value> {
    if let Some(c) = &v {
        let hex = c.strip_prefix('#').is_some_and(|h| {
            h.len() == 6
                && h.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        });
        let key = (1..=32).contains(&c.len())
            && c.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_');
        if !hex && !key {
            return Err(Error::invalid(format!(
                "{field} must be a palette key or #rrggbb, got '{c}'"
            )));
        }
    }
    Ok(json!(v))
}

fn unused(kind: ElementKind, field: &str) -> Error {
    Error::invalid(format!("a {} element has no {field}", kind.as_str()))
}

fn frames_do_not_nest() -> Error {
    Error::invalid("a frame cannot sit in a frame")
}

// ---------------------------------------------------------------------------------------
// Helpers

pub(super) fn update(
    b: &mut Batch<'_, '_>,
    entity: Entity,
    id: &str,
    mut patch: Patch,
) -> Result<()> {
    patch.insert("updated_at".into(), json!(b.now));
    b.apply(Change {
        entity,
        entity_id: id.to_owned(),
        kind: OpKind::Update,
        patch,
    })
}

pub(super) fn delete(b: &mut Batch<'_, '_>, entity: Entity, id: &str) -> Result<()> {
    b.apply(Change::new(
        entity,
        id,
        OpKind::Delete,
        json!({ "deleted_at": b.now, "updated_at": b.now }),
    ))
}

fn ids(b: &Batch<'_, '_>, sql: &str, param: &str) -> Result<Vec<Id>> {
    let mut stmt = b.tx.prepare_cached(sql)?;
    let rows = stmt.query_map([param], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
