//! Undo and redo: a batch is undone by applying the inverse of its ops, newest first, as a
//! new batch. Redo undoes that undo the same way. Nothing is ever erased from `ops`.

use std::collections::{BTreeMap, BTreeSet};

use crate::error::{Error, Result};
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

/// Replays `batch_id` backwards (undo, redo, revert), then makes what it left coherent.
///
/// Rows the batch did not touch may have changed since, by the user, an agent or another
/// device: a task moved under the subtask the batch takes it out of, a task added to the
/// project the batch deletes. The forward commands refuse such states; a replay cannot, so
/// it repairs them as a sync merge would (the later move wins, what lands in a deleted
/// container moves out, `completed_at` follows the status). A dependency circle has no
/// repair: the replay is refused.
pub(crate) fn replay(b: &mut Batch<'_, '_>, batch_id: &str, guarded: bool) -> Result<()> {
    invert_batch(b, batch_id, guarded)?;
    if has_dependency_cycle(b)? {
        return Err(Error::invalid(
            "this cannot be undone any more: dependencies set since would form a circular chain",
        ));
    }
    crate::sync::repair(b, &[], &BTreeSet::new())?;
    Ok(())
}

/// Whether live tasks wait on each other in a circle.
fn has_dependency_cycle(b: &Batch<'_, '_>) -> Result<bool> {
    let graph: BTreeMap<String, Vec<String>> = {
        let mut stmt = b.tx.prepare_cached(
            "SELECT id, dependency_ids FROM tasks
             WHERE deleted_at IS NULL AND dependency_ids <> '[]'",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut graph = BTreeMap::new();
        for row in rows {
            let (id, deps) = row?;
            graph.insert(id, serde_json::from_str(&deps)?);
        }
        graph
    };
    // Depth-first, iteratively: grey nodes are on the current path.
    let mut done: BTreeSet<&str> = BTreeSet::new();
    for start in graph.keys() {
        let mut grey: BTreeSet<&str> = BTreeSet::new();
        let mut stack: Vec<(&str, usize)> = vec![(start, 0)];
        while let Some((node, next)) = stack.pop() {
            if next == 0 {
                if done.contains(node) {
                    continue;
                }
                grey.insert(node);
            }
            match graph.get(node).and_then(|deps| deps.get(next)) {
                Some(dep) => {
                    stack.push((node, next + 1));
                    if grey.contains(dep.as_str()) {
                        return Ok(true);
                    }
                    if graph.contains_key(dep) && !done.contains(dep.as_str()) {
                        stack.push((dep, 0));
                    }
                }
                None => {
                    grey.remove(node);
                    done.insert(node);
                }
            }
        }
    }
    Ok(false)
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
