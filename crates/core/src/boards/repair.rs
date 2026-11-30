//! Repairs of merged board rows (ADR 043, added to ADR 015's table).

use std::collections::BTreeSet;

use rusqlite::{OptionalExtension, Transaction};
use serde_json::{Value, json};

use super::{connector, query};
use crate::error::Result;
use crate::model::Id;
use crate::ops::{self, Batch, Change, Entity, EntityKind, OpKind};

/// The boards whose elements or comments are in `touched`: only those can need [`repair_elements`], so
/// a pull that changed no board does not read any element.
pub(crate) fn boards_of(
    tx: &Transaction<'_>,
    touched: &BTreeSet<(EntityKind, Id)>,
) -> Result<BTreeSet<Id>> {
    let mut of_element = tx.prepare_cached("SELECT board_id FROM board_elements WHERE id = ?1")?;
    let mut of_comment = tx.prepare_cached("SELECT board_id FROM board_comments WHERE id = ?1")?;
    let mut out = BTreeSet::new();
    for (kind, id) in touched {
        let stmt = match kind {
            EntityKind::BoardElement => &mut of_element,
            EntityKind::BoardComment => &mut of_comment,
            _ => continue,
        };
        if let Some(board) = stmt.query_row([id], |r| r.get(0)).optional()? {
            out.insert(board);
        }
    }
    Ok(out)
}

/// Elements and comments of `boards` pointing at a frame or an element that is gone.
pub(crate) fn repair_elements(b: &mut Batch<'_, '_>, boards: &BTreeSet<Id>) -> Result<()> {
    for board_id in boards {
        // An element in a deleted frame, in something that is no frame of this board, or a
        // frame inside a frame: it stays where it is, outside any frame.
        let stray: Vec<Id> = {
            let mut stmt = b.tx.prepare_cached(
                "SELECT e.id FROM board_elements e JOIN board_elements f ON f.id = e.frame_id
                 WHERE e.board_id = ?1 AND e.deleted_at IS NULL
                   AND (f.deleted_at IS NOT NULL OR f.board_id <> e.board_id
                        OR f.kind <> 'frame' OR e.kind = 'frame')
                 ORDER BY e.id",
            )?;
            stmt.query_map([board_id], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?
        };
        for id in stray {
            b.apply(Change::new(
                Entity::BoardElement,
                &id,
                OpKind::Update,
                json!({ "frame_id": null }),
            ))?;
        }

        // A connector to a deleted element: the end stays where it last was. An element
        // this replica has not received yet is not gone.
        for c in query::attached_connectors(b.tx, board_id)? {
            let gone = |id: &Option<Id>| -> Result<bool> {
                Ok(match id {
                    Some(id) => query::find_element(b.tx, id)?
                        .is_some_and(|e| e.deleted_at.is_some() || e.board_id != *board_id),
                    None => false,
                })
            };
            let (from, to) = (gone(&c.from_id)?, gone(&c.to_id)?);
            if from || to {
                connector::detach(b, &c, from, to)?;
            }
        }
        super::comments::repair(b, board_id)?;
    }
    Ok(())
}

/// Live boards and folders in a deleted folder move to the top level, as does the folder
/// moved earliest of a loop; boards owned by a deleted project, epic or task lose their owner.
pub(crate) fn repair_placement(b: &mut Batch<'_, '_>) -> Result<()> {
    for (entity, column) in [
        (Entity::BoardFolder, "parent_id"),
        (Entity::Board, "folder_id"),
    ] {
        let homeless: Vec<Id> = {
            let mut stmt = b.tx.prepare_cached(&format!(
                "SELECT c.id FROM {} c JOIN board_folders f ON f.id = c.{column}
                 WHERE c.deleted_at IS NULL AND f.deleted_at IS NOT NULL ORDER BY c.id",
                entity.table()
            ))?;
            stmt.query_map([], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?
        };
        for id in homeless {
            let mut patch = ops::Patch::new();
            patch.insert(column.into(), Value::Null);
            b.apply(Change {
                entity,
                entity_id: id,
                kind: OpKind::Update,
                patch,
            })?;
        }
    }
    for id in crate::sync::cycle_breaks(b.tx, Entity::BoardFolder, "board_folders")? {
        b.apply(Change::new(
            Entity::BoardFolder,
            &id,
            OpKind::Update,
            json!({ "parent_id": null }),
        ))?;
    }

    // A team space (it has members) points at nothing outside itself. A personal board may
    // be owned by a team row whose old personal copy is deleted here under the same id
    // (ADR 033): an owner chosen after that delete is the team's row, and stays.
    let team: bool =
        b.tx.query_row("SELECT EXISTS (SELECT 1 FROM members)", [], |r| r.get(0))?;
    for (column, entity) in [
        ("project_id", Entity::Project),
        ("epic_id", Entity::Epic),
        ("task_id", Entity::Task),
    ] {
        let orphans: Vec<(Id, Id)> = {
            let mut stmt = b.tx.prepare_cached(&format!(
                "SELECT b.id, o.id FROM boards b JOIN {} o ON o.id = b.{column}
                 WHERE b.deleted_at IS NULL AND o.deleted_at IS NOT NULL ORDER BY b.id",
                entity.table()
            ))?;
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?
        };
        for (board, owner) in orphans {
            let chosen = ops::field_clock(b.tx, Entity::Board, &board, column)?;
            let deleted = ops::field_clock(b.tx, entity, &owner, "deleted_at")?;
            if team || chosen < deleted {
                b.apply(Change::new(
                    Entity::Board,
                    &board,
                    OpKind::Update,
                    json!({ "project_id": null, "epic_id": null, "task_id": null }),
                ))?;
            }
        }
    }
    Ok(())
}
