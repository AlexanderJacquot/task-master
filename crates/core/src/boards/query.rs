//! Board reads.

use rusqlite::types::Type;
use rusqlite::{Connection, OptionalExtension, Row};

use super::model::{
    Anchor, Board, BoardBackground, BoardCard, BoardComment, BoardContent, BoardElement,
    BoardFolder, BoardHit, ElementKind, ElementShape, TextAlign,
};
use crate::error::{Error, Result};

const FOLDER_COLS: &str = "id, name, parent_id, rank, created_at, updated_at, deleted_at";
const BOARD_COLS: &str = "id, title, folder_id, project_id, epic_id, task_id, background, \
    is_template, rank, created_at, updated_at, deleted_at";
const ELEMENT_COLS: &str = "id, board_id, kind, rank, frame_id, x, y, w, h, rotation, shape, \
    stroke_color, fill_color, stroke_width, font_size, text_align, style, text, points, ref_id, \
    from_id, from_anchor, to_id, to_anchor, locked, author_id, created_at, updated_at, deleted_at";
const COMMENT_COLS: &str = "id, board_id, element_id, x, y, parent_id, body, author_id, \
    resolved_at, created_at, updated_at, deleted_at";

/// A column holding one of a text enum's names.
fn named<T>(r: &Row<'_>, col: usize, parse: fn(&str) -> Option<T>) -> rusqlite::Result<T> {
    let value: String = r.get(col)?;
    parse(&value).ok_or_else(|| unexpected(col, &value))
}

fn named_opt<T>(
    r: &Row<'_>,
    col: usize,
    parse: fn(&str) -> Option<T>,
) -> rusqlite::Result<Option<T>> {
    match r.get::<_, Option<String>>(col)? {
        None => Ok(None),
        Some(value) => parse(&value)
            .map(Some)
            .ok_or_else(|| unexpected(col, &value)),
    }
}

fn unexpected(col: usize, value: &str) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(
        col,
        Type::Text,
        format!("unexpected value '{value}'").into(),
    )
}

fn folder_row(r: &Row<'_>) -> rusqlite::Result<BoardFolder> {
    Ok(BoardFolder {
        id: r.get(0)?,
        name: r.get(1)?,
        parent_id: r.get(2)?,
        rank: r.get(3)?,
        created_at: r.get(4)?,
        updated_at: r.get(5)?,
        deleted_at: r.get(6)?,
    })
}

fn board_row(r: &Row<'_>) -> rusqlite::Result<Board> {
    Ok(Board {
        id: r.get(0)?,
        title: r.get(1)?,
        folder_id: r.get(2)?,
        project_id: r.get(3)?,
        epic_id: r.get(4)?,
        task_id: r.get(5)?,
        background: named(r, 6, BoardBackground::parse)?,
        is_template: r.get(7)?,
        rank: r.get(8)?,
        created_at: r.get(9)?,
        updated_at: r.get(10)?,
        deleted_at: r.get(11)?,
    })
}

fn element_row(r: &Row<'_>) -> rusqlite::Result<BoardElement> {
    Ok(BoardElement {
        id: r.get(0)?,
        board_id: r.get(1)?,
        kind: named(r, 2, ElementKind::parse)?,
        rank: r.get(3)?,
        frame_id: r.get(4)?,
        x: r.get(5)?,
        y: r.get(6)?,
        w: r.get(7)?,
        h: r.get(8)?,
        rotation: r.get(9)?,
        shape: named_opt(r, 10, ElementShape::parse)?,
        stroke_color: r.get(11)?,
        fill_color: r.get(12)?,
        stroke_width: r.get(13)?,
        font_size: r.get(14)?,
        text_align: named_opt(r, 15, TextAlign::parse)?,
        style: r.get(16)?,
        text: r.get(17)?,
        points: r.get(18)?,
        ref_id: r.get(19)?,
        from_id: r.get(20)?,
        from_anchor: named_opt(r, 21, Anchor::parse)?,
        to_id: r.get(22)?,
        to_anchor: named_opt(r, 23, Anchor::parse)?,
        locked: r.get(24)?,
        author_id: r.get(25)?,
        created_at: r.get(26)?,
        updated_at: r.get(27)?,
        deleted_at: r.get(28)?,
    })
}

fn comment_row(r: &Row<'_>) -> rusqlite::Result<BoardComment> {
    Ok(BoardComment {
        id: r.get(0)?,
        board_id: r.get(1)?,
        element_id: r.get(2)?,
        x: r.get(3)?,
        y: r.get(4)?,
        parent_id: r.get(5)?,
        body: r.get(6)?,
        author_id: r.get(7)?,
        resolved_at: r.get(8)?,
        created_at: r.get(9)?,
        updated_at: r.get(10)?,
        deleted_at: r.get(11)?,
    })
}

/// Any board folder, deleted ones included.
pub(crate) fn folder(conn: &Connection, id: &str) -> Result<BoardFolder> {
    conn.query_row(
        &format!("SELECT {FOLDER_COLS} FROM board_folders WHERE id = ?1"),
        [id],
        folder_row,
    )
    .optional()?
    .ok_or_else(|| Error::not_found("board folder", id))
}

/// Any board, deleted ones included.
pub(crate) fn board(conn: &Connection, id: &str) -> Result<Board> {
    conn.prepare_cached(&format!("SELECT {BOARD_COLS} FROM boards WHERE id = ?1"))?
        .query_row([id], board_row)
        .optional()?
        .ok_or_else(|| Error::not_found("board", id))
}

/// Any element, deleted ones included; `None` when there is no such row.
pub(crate) fn find_element(conn: &Connection, id: &str) -> Result<Option<BoardElement>> {
    Ok(conn
        .prepare_cached(&format!(
            "SELECT {ELEMENT_COLS} FROM board_elements WHERE id = ?1"
        ))?
        .query_row([id], element_row)
        .optional()?)
}

/// Any element, deleted ones included.
pub(crate) fn element(conn: &Connection, id: &str) -> Result<BoardElement> {
    find_element(conn, id)?.ok_or_else(|| Error::not_found("board element", id))
}

/// Any board comment, deleted ones included.
pub(crate) fn comment(conn: &Connection, id: &str) -> Result<BoardComment> {
    conn.prepare_cached(&format!(
        "SELECT {COMMENT_COLS} FROM board_comments WHERE id = ?1"
    ))?
    .query_row([id], comment_row)
    .optional()?
    .ok_or_else(|| Error::not_found("board comment", id))
}

/// Live board folders by rank.
pub(crate) fn folders(conn: &Connection) -> Result<Vec<BoardFolder>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {FOLDER_COLS} FROM board_folders WHERE deleted_at IS NULL ORDER BY rank, id"
    ))?;
    let rows = stmt.query_map([], folder_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Live boards by rank.
pub(crate) fn boards(conn: &Connection) -> Result<Vec<Board>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {BOARD_COLS} FROM boards WHERE deleted_at IS NULL ORDER BY rank, id"
    ))?;
    let rows = stmt.query_map([], board_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The newest op. Read before the rows: rows written in between come again with the next
/// [`changes`] instead of being missed.
fn head(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row("SELECT COALESCE(MAX(seq), 0) FROM ops", [], |r| r.get(0))?)
}

fn check_live(conn: &Connection, board_id: &str) -> Result<()> {
    if board(conn, board_id)?.deleted_at.is_some() {
        return Err(Error::not_found("board", board_id));
    }
    Ok(())
}

/// Everything live on a live board. A deleted board's rows are hidden here, not deleted. The
/// replies of a deleted thread are there for whoever has it open when it is undone.
pub(crate) fn content(conn: &Connection, board_id: &str) -> Result<BoardContent> {
    check_live(conn, board_id)?;
    let head = head(conn)?;
    let elements = conn
        .prepare_cached(&format!(
            "SELECT {ELEMENT_COLS} FROM board_elements
             WHERE board_id = ?1 AND deleted_at IS NULL ORDER BY rank, id"
        ))?
        .query_map([board_id], element_row)?
        .collect::<rusqlite::Result<_>>()?;
    let comments = conn
        .prepare_cached(&format!(
            "SELECT {COMMENT_COLS} FROM board_comments
             WHERE board_id = ?1 AND deleted_at IS NULL ORDER BY created_at, id"
        ))?
        .query_map([board_id], comment_row)?
        .collect::<rusqlite::Result<_>>()?;
    Ok(BoardContent {
        elements,
        comments,
        head,
        unknown_refs: unknown_refs(conn, board_id)?,
    })
}

/// The elements and comments of a live board written by ops after `after`, as they are now
/// (deleted ones included, so the caller drops them).
pub(crate) fn changes(conn: &Connection, board_id: &str, after: i64) -> Result<BoardContent> {
    check_live(conn, board_id)?;
    let head = head(conn)?;
    // `+entity` keeps SQLite on the `seq` range: the index on entity would read every
    // board op ever written.
    let elements = conn
        .prepare_cached(&format!(
            "SELECT {ELEMENT_COLS} FROM board_elements
             WHERE board_id = ?1 AND id IN
               (SELECT entity_id FROM ops WHERE seq > ?2 AND +entity = 'board_element')
             ORDER BY rank, id"
        ))?
        .query_map(rusqlite::params![board_id, after], element_row)?
        .collect::<rusqlite::Result<_>>()?;
    let comments = conn
        .prepare_cached(&format!(
            "SELECT {COMMENT_COLS} FROM board_comments
             WHERE board_id = ?1 AND id IN
               (SELECT entity_id FROM ops WHERE seq > ?2 AND +entity = 'board_comment')
             ORDER BY created_at, id"
        ))?
        .query_map(rusqlite::params![board_id, after], comment_row)?
        .collect::<rusqlite::Result<_>>()?;
    Ok(BoardContent {
        elements,
        comments,
        head,
        unknown_refs: unknown_refs(conn, board_id)?,
    })
}

/// The tasks and notes shown on a board that this database has no row of.
fn unknown_refs(conn: &Connection, board_id: &str) -> Result<Vec<crate::model::Id>> {
    let mut stmt = conn.prepare_cached(
        "SELECT DISTINCT e.ref_id FROM board_elements e
         WHERE e.board_id = ?1 AND e.deleted_at IS NULL AND e.ref_id IS NOT NULL
           AND (e.kind = 'task' AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = e.ref_id)
             OR e.kind = 'note' AND NOT EXISTS (SELECT 1 FROM notes WHERE id = e.ref_id))
         ORDER BY e.ref_id",
    )?;
    let rows = stmt.query_map([board_id], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The live connectors of a board with an end attached to an element.
pub(super) fn attached_connectors(conn: &Connection, board_id: &str) -> Result<Vec<BoardElement>> {
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT {ELEMENT_COLS} FROM board_elements
         WHERE board_id = ?1 AND deleted_at IS NULL AND kind = 'connector'
           AND (from_id IS NOT NULL OR to_id IS NOT NULL)
         ORDER BY id"
    ))?;
    let rows = stmt.query_map([board_id], element_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The live boards with a live card of a task or a note, the last edited first.
pub(crate) fn showing(conn: &Connection, ref_id: &str) -> Result<Vec<BoardCard>> {
    let mut stmt = conn.prepare_cached(
        "SELECT e.board_id, e.id, MIN(e.rank) FROM board_elements e
         JOIN boards b ON b.id = e.board_id
         WHERE e.ref_id = ?1 AND e.kind IN ('task', 'note')
           AND e.deleted_at IS NULL AND b.deleted_at IS NULL
         GROUP BY e.board_id ORDER BY b.updated_at DESC, b.id",
    )?;
    let rows = stmt.query_map([ref_id], |r| {
        Ok(BoardCard {
            board_id: r.get(0)?,
            element_id: r.get(1)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Live boards matching every word of `text` (prefix match): by title first, then by the
/// text of a live element.
pub(crate) fn search(conn: &Connection, text: &str, limit: u32) -> Result<Vec<BoardHit>> {
    let terms: Vec<String> = text
        .split_whitespace()
        .map(|word| format!("\"{}\"*", word.replace('"', "\"\"")))
        .collect();
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let terms = terms.join(" ");
    let hit = |r: &Row<'_>| {
        Ok(BoardHit {
            board_id: r.get(0)?,
            element_id: r.get(1)?,
            snippet: r.get(2)?,
        })
    };
    let mut hits: Vec<BoardHit> = conn
        .prepare(
            "SELECT b.id, NULL, snippet(boards_fts, -1, '[', ']', '…', 16)
             FROM boards_fts
             JOIN boards b ON b.rowid = boards_fts.rowid
             WHERE boards_fts MATCH ?1 AND b.deleted_at IS NULL
             ORDER BY bm25(boards_fts), b.updated_at DESC, b.id
             LIMIT ?2",
        )?
        .query_map(rusqlite::params![terms, limit], hit)?
        .collect::<rusqlite::Result<_>>()?;
    let left = i64::from(limit) - i64::try_from(hits.len()).unwrap_or(i64::MAX);
    if left > 0 {
        let mut stmt = conn.prepare(
            "SELECT e.board_id, e.id, snippet(board_elements_fts, -1, '[', ']', '…', 16)
             FROM board_elements_fts
             JOIN board_elements e ON e.rowid = board_elements_fts.rowid
             JOIN boards b ON b.id = e.board_id
             WHERE board_elements_fts MATCH ?1 AND e.deleted_at IS NULL
               AND b.deleted_at IS NULL
             ORDER BY bm25(board_elements_fts), e.updated_at DESC, e.id
             LIMIT ?2",
        )?;
        for row in stmt.query_map(rusqlite::params![terms, left], hit)? {
            hits.push(row?);
        }
    }
    Ok(hits)
}
