//! Where a task captured on the phone goes: the project (and epic) of the screen it was
//! captured from. The composer shows it as its pick, so it can be changed there.

use taskmaster_core::{ViewScope, ViewSpec};

use crate::notes::linked_ids;
use crate::team::Data;
use crate::{AppResult, Core, Scope, spec_for};

/// A screen a capture can start from.
#[derive(Debug, Clone, uniffi::Enum)]
pub enum CaptureOrigin {
    /// A list or board.
    List {
        scope: Scope,
    },
    Task {
        id: String,
    },
    Note {
        id: String,
    },
}

/// What the composer starts with.
#[derive(Debug, Clone, Default, PartialEq, Eq, uniffi::Record)]
pub struct CapturePlace {
    /// `None`: the Inbox.
    pub project_id: Option<String>,
    pub epic_id: Option<String>,
    /// Pick the task for today: it is captured from the Today list.
    pub today: bool,
}

impl CapturePlace {
    fn is_empty(&self) -> bool {
        self.project_id.is_none() && self.epic_id.is_none()
    }
}

#[uniffi::export]
impl Core {
    /// Where a task captured now goes. `trail` is what is open, the front screen first:
    /// a task or note without a project leaves it to the screen it was opened from, and
    /// the first list decides.
    pub fn capture_place(&self, trail: Vec<CaptureOrigin>) -> AppResult<CapturePlace> {
        let data = self.inner.data()?;
        let mut found = CapturePlace::default();
        for origin in trail {
            let place = match origin {
                CaptureOrigin::List { scope } => {
                    if found.is_empty() {
                        // A view deleted meanwhile gives nothing.
                        if let Ok(spec) = spec_for(scope.clone(), &data) {
                            found = of_view(&spec, &data);
                        }
                    }
                    found.today = matches!(scope, Scope::Today);
                    break;
                }
                CaptureOrigin::Task { id } => of_task(&id, &data),
                CaptureOrigin::Note { id } => of_note(&id, &data),
            };
            if found.is_empty() {
                found = place;
            }
        }
        Ok(found)
    }
}

/// A project still in use.
fn of_project(id: Option<&str>, data: &Data) -> CapturePlace {
    CapturePlace {
        project_id: data
            .projects
            .iter()
            .find(|p| Some(p.id.as_str()) == id && p.archived_at.is_none())
            .map(|p| p.id.clone()),
        ..CapturePlace::default()
    }
}

/// An epic, in its home project.
fn of_epic(id: &str, data: &Data) -> CapturePlace {
    let Some(epic) = data.epics.iter().find(|e| e.id == id) else {
        return CapturePlace::default();
    };
    CapturePlace {
        epic_id: Some(epic.id.clone()),
        ..of_project(epic.project_id.as_deref(), data)
    }
}

fn of_view(spec: &ViewSpec, data: &Data) -> CapturePlace {
    match &spec.scope {
        ViewScope::Project { id } => of_project(Some(id), data),
        ViewScope::Epic { id } => of_epic(id, data),
        _ => match spec.filter.project_ids.as_slice() {
            // A saved view of one project's tasks.
            [id] => of_project(Some(id), data),
            _ => CapturePlace::default(),
        },
    }
}

fn of_task(id: &str, data: &Data) -> CapturePlace {
    let task = data.tasks.iter().find(|t| t.id == id);
    of_project(task.and_then(|t| t.project_id.as_deref()), data)
}

/// The project of the task it is attached to, else the first project it links, else the
/// first epic.
fn of_note(id: &str, data: &Data) -> CapturePlace {
    let Some(note) = data.notes.iter().find(|n| n.id == id) else {
        return CapturePlace::default();
    };
    let task = note.task_id.iter().map(|id| of_task(id, data));
    let projects = linked_ids(&note.body, "project");
    let epics = linked_ids(&note.body, "epic");
    task.chain(projects.iter().map(|id| of_project(Some(id), data)))
        .chain(epics.iter().map(|id| of_epic(id, data)))
        .find(|place| !place.is_empty())
        .unwrap_or_default()
}
