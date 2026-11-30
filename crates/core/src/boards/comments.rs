//! Comments on boards (ADR 043, W7): threads pinned to an element or to a point. A thread is
//! a root and its replies; deleting the root hides the replies (whoever shows threads leaves
//! out those without a root), so it is one op and a merge needs no repair.

use serde_json::{Map, Value, json};

use super::commands::{coordinate, live_board, on_board, round_coordinate, update};
use super::model::{BoardComment, BoardCommentChange, BoardElement, NewBoardComment};
use super::{connector, query};
use crate::commands::{client_id, comment_body};
use crate::error::{Error, Result};
use crate::model::Id;
use crate::ops::{Batch, Change, Entity, OpKind, Patch};

pub(crate) fn create(b: &mut Batch<'_, '_>, n: NewBoardComment) -> Result<()> {
    let id = client_id(n.id.clone())?;
    live_board(b, &n.board_id)?;
    let body = comment_body(&n.body)?;
    let mut row = Map::new();
    match &n.parent_id {
        Some(parent) => {
            if n.element_id.is_some() || n.x.is_some() || n.y.is_some() {
                return Err(Error::invalid("a reply is where its thread is"));
            }
            let root = live(b, parent)?;
            if root.board_id != n.board_id {
                return Err(Error::not_found("board comment", parent));
            }
            if root.parent_id.is_some() {
                return Err(Error::invalid("a reply names the thread's first comment"));
            }
            row.insert("parent_id".into(), json!(parent));
        }
        None => row.extend(pin(b, &n)?),
    }
    let rest = json!({
        "board_id": n.board_id,
        "body": body,
        "author_id": b.author,
        "created_at": b.now,
        "updated_at": b.now,
        "deleted_at": null,
    });
    if let Value::Object(rest) = rest {
        row.extend(rest);
    }
    b.apply(Change {
        entity: Entity::BoardComment,
        entity_id: id,
        kind: OpKind::Create,
        patch: row,
    })
}

/// Where a new thread is, as columns.
fn pin(b: &Batch<'_, '_>, n: &NewBoardComment) -> Result<Patch> {
    let mut row = Map::new();
    let Some(element_id) = &n.element_id else {
        let (Some(x), Some(y)) = (n.x, n.y) else {
            return Err(Error::invalid(
                "a comment is on an element or at a point of the board",
            ));
        };
        row.insert("x".into(), json!(coordinate("x", x)?));
        row.insert("y".into(), json!(coordinate("y", y)?));
        return Ok(row);
    };
    let e = on_board(b, &n.board_id, element_id)?;
    if e.deleted_at.is_some() {
        return Err(Error::not_found("board element", element_id));
    }
    row.insert("element_id".into(), json!(element_id));
    match (n.x, n.y) {
        (None, None) => {}
        (Some(x), Some(y)) if [x, y].iter().all(|v| (0.0..=1.0).contains(v)) => {
            row.insert("x".into(), json!(round_coordinate(x)));
            row.insert("y".into(), json!(round_coordinate(y)));
        }
        _ => {
            return Err(Error::invalid(
                "a place on an element is two parts of its box, 0 to 1",
            ));
        }
    }
    Ok(row)
}

pub(crate) fn update_comment(
    b: &mut Batch<'_, '_>,
    id: &str,
    changes: Vec<BoardCommentChange>,
) -> Result<()> {
    if changes.is_empty() {
        return Err(Error::invalid(
            "update_board_comment needs at least one change",
        ));
    }
    let comment = live(b, id)?;
    let mut patch = Map::new();
    for change in changes {
        match change {
            BoardCommentChange::Body(body) => {
                own(b, &comment)?;
                let body = comment_body(&body)?;
                if body != comment.body {
                    patch.insert("body".into(), json!(body));
                }
            }
            // Anyone may: a thread belongs to those in it.
            BoardCommentChange::Resolved(resolved) => {
                if comment.parent_id.is_some() {
                    return Err(Error::invalid("a thread is resolved by its first comment"));
                }
                if resolved != comment.resolved_at.is_some() {
                    patch.insert("resolved_at".into(), json!(resolved.then_some(b.now)));
                }
            }
        }
    }
    if patch.is_empty() {
        return Ok(());
    }
    update(b, Entity::BoardComment, id, patch)
}

pub(crate) fn delete_comment(b: &mut Batch<'_, '_>, id: &str) -> Result<()> {
    let comment = live(b, id)?;
    own(b, &comment)?;
    super::commands::delete(b, Entity::BoardComment, id)
}

/// A live comment of a live thread on a live board.
fn live(b: &Batch<'_, '_>, id: &str) -> Result<BoardComment> {
    let comment = query::comment(b.tx, id)?;
    let root_gone = match &comment.parent_id {
        Some(root) => query::comment(b.tx, root)?.deleted_at.is_some(),
        None => false,
    };
    if comment.deleted_at.is_some() || root_gone {
        return Err(Error::not_found("board comment", id));
    }
    live_board(b, &comment.board_id)?;
    Ok(comment)
}

/// In a team space, only the author writes or deletes what they said.
fn own(b: &Batch<'_, '_>, comment: &BoardComment) -> Result<()> {
    if b.author.is_some() && comment.author_id != b.author {
        return Err(Error::invalid("only its author can change a comment"));
    }
    Ok(())
}

/// Threads on an element that goes away stay where they are, at a point of the board.
pub(super) fn free(b: &mut Batch<'_, '_>, e: &BoardElement) -> Result<()> {
    let pinned: Vec<Id> = {
        let mut stmt = b.tx.prepare_cached(
            "SELECT id FROM board_comments
             WHERE board_id = ?1 AND element_id = ?2 AND deleted_at IS NULL ORDER BY id",
        )?;
        stmt.query_map([&e.board_id, &e.id], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?
    };
    for id in pinned {
        let comment = query::comment(b.tx, &id)?;
        let (x, y) = connector::place_on(b, e, comment.x.zip(comment.y))?;
        let mut patch = Map::new();
        patch.insert("element_id".into(), Value::Null);
        patch.insert("x".into(), json!(round_coordinate(x)));
        patch.insert("y".into(), json!(round_coordinate(y)));
        update(b, Entity::BoardComment, &id, patch)?;
    }
    Ok(())
}

/// Threads of `board_id` on an element that a merge deleted. One this replica has not
/// received yet is not gone.
pub(super) fn repair(b: &mut Batch<'_, '_>, board_id: &str) -> Result<()> {
    let gone: Vec<Id> = {
        let mut stmt = b.tx.prepare_cached(
            "SELECT DISTINCT e.id FROM board_comments c JOIN board_elements e ON e.id = c.element_id
             WHERE c.board_id = ?1 AND c.deleted_at IS NULL AND e.deleted_at IS NOT NULL
             ORDER BY e.id",
        )?;
        stmt.query_map([board_id], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?
    };
    for id in gone {
        if let Some(e) = query::find_element(b.tx, &id)? {
            free(b, &e)?;
        }
    }
    Ok(())
}
