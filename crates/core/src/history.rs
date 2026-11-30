//! Undo and redo: a batch is undone by applying the inverse of its ops, newest first, as a
//! new batch. Redo undoes that undo the same way. Nothing is ever erased from `ops`.

use crate::error::Result;
use crate::ops::{self, Batch, Change};

/// Applies the inverse of every op in `batch_id` into `b`.
///
/// With `guarded` (a team space, ADR 033), a field goes back only while the undone op is
/// still its latest write: undo never overwrites a teammate's later edit. Fields someone
/// changed since stay as they are; the rest of the batch still undoes.
pub(crate) fn invert_batch(b: &mut Batch<'_, '_>, batch_id: &str, guarded: bool) -> Result<()> {
    for op in ops::batch_ops(b.tx, batch_id)? {
        let mut patch = op.inverse;
        if guarded {
            let mut kept = ops::Patch::new();
            let tag_link = op.entity == ops::Entity::TaskTag;
            for field in ops::clock_fields(op.entity, &patch) {
                let clock = ops::field_clock(b.tx, op.entity, &op.entity_id, field)?;
                // A create may leave fields out (a board element's `deleted_at`): while
                // nobody wrote one since, it is still as the create made it.
                let latest = match &clock {
                    Some(clock) => *clock == op.hlc,
                    None => op.kind == ops::OpKind::Create,
                };
                if latest && tag_link {
                    kept = patch.clone();
                    break;
                }
                if latest && let Some(value) = patch.get(field) {
                    kept.insert(field.to_owned(), value.clone());
                }
            }
            if kept.keys().all(|k| k == "updated_at") {
                continue;
            }
            patch = kept;
        }
        b.apply(Change {
            entity: op.entity,
            entity_id: op.entity_id,
            kind: op.kind.inverse(),
            patch,
        })?;
    }
    Ok(())
}

/// In-memory undo/redo stacks of batch ids for this session.
#[derive(Debug, Default)]
pub(crate) struct History {
    undo: Vec<String>,
    redo: Vec<String>,
}

impl History {
    /// A new user action: it becomes undoable and clears the redo stack.
    pub(crate) fn record(&mut self, batch_id: String) {
        self.undo.push(batch_id);
        self.redo.clear();
    }

    /// Every batch undo or redo may replay.
    pub(crate) fn batches(&self) -> impl Iterator<Item = &str> {
        self.undo.iter().chain(&self.redo).map(String::as_str)
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.undo.is_empty() && self.redo.is_empty()
    }

    pub(crate) fn next_undo(&self) -> Option<&str> {
        self.undo.last().map(String::as_str)
    }

    pub(crate) fn next_redo(&self) -> Option<&str> {
        self.redo.last().map(String::as_str)
    }

    /// The undo top was inverted by `inverse_batch` (None if that wrote nothing).
    pub(crate) fn did_undo(&mut self, inverse_batch: Option<String>) {
        self.undo.pop();
        self.redo.extend(inverse_batch);
    }

    /// The redo top was inverted by `inverse_batch`, which becomes undoable again.
    pub(crate) fn did_redo(&mut self, inverse_batch: Option<String>) {
        self.redo.pop();
        self.undo.extend(inverse_batch);
    }
}
