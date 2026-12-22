//! Which columns a project uses (board steps). A project either has columns of its own
//! (statuses carrying its id) or shares the global ones; its tasks sit in those.
//!
//! The rule is kept by the task commands, so no caller has to know it: a status of another
//! workflow (a phone's Done, an agent's Review, Jira's In Progress, a card dropped on a
//! board over several projects) stands for the project's own matching column. The desktop's
//! optimistic edits follow the same rule in `lib/statuses.ts`.

use crate::model::{Status, StatusCategory};

/// The live columns `project_id` uses, in the order given: its own, else the global ones.
pub fn workflow_of<'a>(statuses: &'a [Status], project_id: Option<&str>) -> Vec<&'a Status> {
    let of = |owner: Option<&str>| -> Vec<&'a Status> {
        statuses
            .iter()
            .filter(|s| s.deleted_at.is_none() && s.project_id.as_deref() == owner)
            .collect()
    };
    let own = project_id.map(|id| of(Some(id))).unwrap_or_default();
    if own.is_empty() { of(None) } else { own }
}

/// The column of `project_id`'s workflow that `wanted` stands for: itself when it is one of
/// them, else the one of the same name and category, else the first of the category, else
/// the first to-do one. A cancelled task stays as it is where nothing is for cancelled
/// ones: another column would reopen it.
pub fn status_in_workflow<'a>(
    statuses: &'a [Status],
    project_id: Option<&str>,
    wanted: &'a Status,
) -> &'a Status {
    let mut columns = workflow_of(statuses, project_id);
    if columns.iter().any(|s| s.id == wanted.id) {
        return wanted;
    }
    columns.sort_by(|a, b| a.rank.cmp(&b.rank).then_with(|| a.id.cmp(&b.id)));
    let same_category = || columns.iter().filter(|s| s.category == wanted.category);
    if let Some(found) = same_category()
        .find(|s| s.name.trim().to_lowercase() == wanted.name.trim().to_lowercase())
        .or_else(|| same_category().next())
    {
        return found;
    }
    if wanted.category == StatusCategory::Cancelled && wanted.deleted_at.is_none() {
        return wanted;
    }
    columns
        .iter()
        .find(|s| s.category == StatusCategory::Todo)
        .or(columns.first())
        .copied()
        .unwrap_or(wanted)
}
