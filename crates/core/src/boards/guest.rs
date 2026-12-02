//! Boards opened from a share link (ADR 046): what a guest is sent and what a guest may
//! write. A guest has no replica: the sync server reads the board for them and runs their
//! writes through the same commands as everyone's, limited here to that one board.

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::model::NewBoardElement;
use super::model::{BoardBackground, BoardElement, BoardElementUpdate, ElementChange, ElementKind};
use crate::commands::Command;
use crate::error::{Error, Result};
use crate::model::{Id, Timestamp};

/// Most commands in one guest request.
pub const MAX_GUEST_COMMANDS: usize = 50;

/// What a share link lets its holder do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ShareMode {
    /// See the board and follow its changes.
    View,
    /// Also draw, add, move, restyle and remove elements (no cards, no images).
    Edit,
}

impl ShareMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::View => "view",
            Self::Edit => "edit",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "view" => Self::View,
            "edit" => Self::Edit,
            _ => return None,
        })
    }
}

/// A share link as its owner sees it (never its token, which only its hash is kept of).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ShareLink {
    pub id: Id,
    pub board_id: Id,
    pub mode: ShareMode,
    /// The device token that made it, by name.
    pub created_by: String,
    pub created_at: Timestamp,
    /// No longer opens after this; `None`: until revoked.
    pub expires_at: Option<Timestamp>,
    pub last_used_at: Option<Timestamp>,
}

/// A link to make (`POST /share/links`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct NewShareLink {
    pub board_id: Id,
    pub mode: ShareMode,
    #[serde(default)]
    pub expires_at: Option<Timestamp>,
}

/// A link just made, with its token: shown once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct IssuedShareLink {
    pub link: ShareLink,
    pub token: String,
    /// The page that opens it, when the server knows its public address
    /// (`TM_PUBLIC_URL`); otherwise the device builds it from the server's address.
    pub url: Option<String>,
}

/// What a task or a note card shows a guest: drawn as the app draws it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct GuestCard {
    pub ref_id: Id,
    pub title: String,
    /// A note's first lines, without markdown marks.
    pub text: String,
    /// Project, status and priority, or "Note".
    pub meta: String,
    pub late: bool,
    /// A task's status colour; `None` for a note.
    pub color: Option<String>,
    pub done: bool,
    /// Deleted, or not on this server.
    pub missing: bool,
}

/// A board as a guest gets it (`GET /share/board`): no comments, cards as faces.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct GuestBoard {
    pub board_id: Id,
    pub title: String,
    pub background: BoardBackground,
    pub mode: ShareMode,
    /// By z-order; with `changes`, deleted ones too, for the page to drop.
    pub elements: Vec<BoardElement>,
    pub cards: Vec<GuestCard>,
    /// Pass it as `after` to the next read of the changes.
    pub head: i64,
}

/// One write of a guest, on the board of their link.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case", tag = "op")]
pub enum GuestCommand {
    Add { elements: Vec<NewBoardElement> },
    Update { updates: Vec<BoardElementUpdate> },
    Delete { ids: Vec<Id> },
}

/// A guest's writes, run together (`POST /share/board/execute`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct GuestWrite {
    pub commands: Vec<GuestCommand>,
}

/// Kinds a guest may add. Cards and images stand for rows of the owner's (a task, a note,
/// a file): a guest could name one they were never shown and read it from its card.
fn guest_kind(kind: ElementKind) -> bool {
    !kind.has_ref()
}

/// The core commands for a guest's writes on `board_id`, or why they are refused. The
/// commands check the rest themselves: each element named must be on that board, and so
/// must a frame or a connector's end.
pub fn guest_commands(board_id: &str, write: GuestWrite) -> Result<Vec<Command>> {
    if write.commands.len() > MAX_GUEST_COMMANDS {
        return Err(Error::invalid(format!(
            "at most {MAX_GUEST_COMMANDS} writes at once"
        )));
    }
    let board_id: Id = board_id.to_owned();
    write
        .commands
        .into_iter()
        .map(|command| {
            Ok(match command {
                GuestCommand::Add { elements } => {
                    if let Some(e) = elements.iter().find(|e| !guest_kind(e.kind)) {
                        return Err(Error::invalid(format!(
                            "a shared board cannot take a {} element",
                            e.kind.as_str()
                        )));
                    }
                    if elements.iter().any(|e| e.ref_id.is_some()) {
                        return Err(Error::invalid("a shared board's elements name no rows"));
                    }
                    Command::AddBoardElements {
                        board_id: board_id.clone(),
                        elements,
                    }
                }
                GuestCommand::Update { updates } => {
                    for change in updates.iter().flat_map(|u| &u.changes) {
                        match change {
                            ElementChange::Kind(kind) if !guest_kind(*kind) => {
                                return Err(Error::invalid(format!(
                                    "a shared board cannot take a {} element",
                                    kind.as_str()
                                )));
                            }
                            ElementChange::RefId(_) => {
                                return Err(Error::invalid(
                                    "a shared board's elements name no rows",
                                ));
                            }
                            _ => {}
                        }
                    }
                    Command::UpdateBoardElements {
                        board_id: board_id.clone(),
                        updates,
                    }
                }
                GuestCommand::Delete { ids } => Command::DeleteBoardElements {
                    board_id: board_id.clone(),
                    ids,
                },
            })
        })
        .collect()
}

/// Its first lines without markdown marks, as the app's cards show them (`plainText`).
fn plain_text(body: &str) -> String {
    const NOTE_CHARS: usize = 400;
    let head: String = body.chars().take(NOTE_CHARS * 2).collect();
    let lines: Vec<String> = head
        .split('\n')
        .map(|line| {
            let mut s = line.trim();
            for mark in ["- [ ] ", "- [x] ", "- [X] ", "* ", "- ", "+ ", "> "] {
                if let Some(rest) = s.strip_prefix(mark) {
                    s = rest;
                    break;
                }
            }
            let s = s.trim_start_matches('#').trim_start();
            s.chars()
                .filter(|c| !matches!(c, '*' | '_' | '`' | '~'))
                .collect::<String>()
        })
        .filter(|line| {
            !line.is_empty() && !(line.len() >= 3 && line.chars().all(|c| c == '-' || c == '='))
        })
        .collect();
    lines.join("\n").chars().take(NOTE_CHARS).collect()
}

/// The faces of the task and note cards on a board, one per row shown.
pub(crate) fn cards(conn: &Connection, board_id: &str, today: &str) -> Result<Vec<GuestCard>> {
    let refs: Vec<(String, String)> = conn
        .prepare_cached(
            "SELECT DISTINCT kind, ref_id FROM board_elements
             WHERE board_id = ?1 AND deleted_at IS NULL AND kind IN ('task', 'note')
               AND ref_id IS NOT NULL",
        )?
        .query_map([board_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let missing = |ref_id: String, title: &str| GuestCard {
        ref_id,
        title: title.into(),
        text: String::new(),
        meta: String::new(),
        late: false,
        color: None,
        done: false,
        missing: true,
    };
    let mut out = Vec::with_capacity(refs.len());
    for (kind, ref_id) in refs {
        if kind == "note" {
            let note: Option<(String, String)> = conn
                .query_row(
                    "SELECT title, body FROM notes WHERE id = ?1 AND deleted_at IS NULL",
                    [&ref_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            out.push(match note {
                Some((title, body)) => GuestCard {
                    ref_id,
                    title: if title.trim().is_empty() {
                        "Untitled".into()
                    } else {
                        title.trim().into()
                    },
                    text: plain_text(&body),
                    meta: "Note".into(),
                    late: false,
                    color: None,
                    done: false,
                    missing: false,
                },
                None => missing(ref_id, "Deleted note"),
            });
            continue;
        }
        type TaskRow = (
            String,
            i64,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
        );
        let task: Option<TaskRow> = conn
            .query_row(
                "SELECT t.title, t.priority, t.due_date, s.name, s.category, s.color, p.name
                 FROM tasks t
                 LEFT JOIN statuses s ON s.id = t.status_id
                 LEFT JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL
                 WHERE t.id = ?1 AND t.deleted_at IS NULL",
                [&ref_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )
            .optional()?;
        let Some((title, priority, due, status, category, color, project)) = task else {
            out.push(missing(ref_id, "Deleted task"));
            continue;
        };
        let done = matches!(category.as_deref(), Some("done" | "cancelled"));
        let urgent = match priority {
            0 => Some("Urgent"),
            1 => Some("High"),
            _ => None,
        };
        let meta = [
            project.as_deref(),
            status.as_deref(),
            due.as_deref(),
            urgent,
        ]
        .into_iter()
        .flatten()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" · ");
        out.push(GuestCard {
            ref_id,
            title,
            text: String::new(),
            meta,
            late: due.as_deref().is_some_and(|d| d < today) && !done,
            color: Some(color.unwrap_or_else(|| "#94a3b8".into())),
            done,
            missing: false,
        });
    }
    Ok(out)
}

/// The image an element of this board shows: its attachment id, when it is one.
pub(crate) fn shows_image(conn: &Connection, board_id: &str, attachment_id: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM board_elements
           WHERE board_id = ?1 AND kind = 'image' AND ref_id = ?2 AND deleted_at IS NULL)",
        [board_id, attachment_id],
        |r| r.get(0),
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_text_drops_marks() {
        let body = "# Plan\n\n- [ ] **first** step\n---\n> quoted `code`";
        assert_eq!(plain_text(body), "Plan\nfirst step\nquoted code");
    }
}
