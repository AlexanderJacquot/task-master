//! Jira sync (ADR 049) against an in-memory Jira.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;

use taskmaster_core::jira::{
    IssueFields, JiraCategory, JiraError, JiraIssueType, JiraProjectChoice, JiraProvider,
    JiraResult, JiraScope, JiraStatus, JiraTransition, NewIssue, RemoteIssue, RemoteProject,
    refresh_projects, send_task, sync,
};
use taskmaster_core::*;

const MINUTE: i64 = 60_000;
/// 2026-12-09 09:00 UTC.
const T0: i64 = 1_796_806_800_000;

fn status(id: &str, name: &str, category: JiraCategory) -> JiraStatus {
    JiraStatus {
        id: id.into(),
        name: name.into(),
        category,
    }
}

fn todo() -> JiraStatus {
    status("1", "To Do", JiraCategory::New)
}
fn doing() -> JiraStatus {
    status("3", "In Progress", JiraCategory::Indeterminate)
}
fn done() -> JiraStatus {
    status("5", "Done", JiraCategory::Done)
}
fn review() -> JiraStatus {
    status("7", "Code Review", JiraCategory::Indeterminate)
}

#[derive(Clone)]
struct FakeIssue {
    issue: RemoteIssue,
    mine: bool,
}

/// A Jira site with projects DATA and OPS, a workflow To Do → In Progress → Done (each
/// reachable from any other), and Code Review only from In Progress.
struct FakeJira {
    now: i64,
    issues: BTreeMap<String, FakeIssue>,
    next: u32,
    searches: Vec<String>,
    updates: Vec<(String, IssueFields)>,
    transitions_done: Vec<(String, String)>,
    /// Refuse the priority field (not on the screen).
    refuse_priority: bool,
    /// Every edit refused, naming no field (no permission, a closed issue).
    refuse_edits: bool,
    /// Reading transitions fails.
    fail_transitions: bool,
    /// No transition leads anywhere.
    no_transitions: bool,
    /// A created issue cannot be read back.
    unreadable_creates: bool,
    /// Runs once, inside the next update: an edit made here while a sync runs.
    during_update: Option<Box<dyn FnOnce()>>,
}

impl FakeJira {
    fn new() -> Self {
        Self {
            now: T0,
            issues: BTreeMap::new(),
            next: 10_000,
            searches: Vec::new(),
            updates: Vec::new(),
            transitions_done: Vec::new(),
            refuse_priority: false,
            refuse_edits: false,
            fail_transitions: false,
            no_transitions: false,
            unreadable_creates: false,
            during_update: None,
        }
    }

    fn add(&mut self, project: &str, summary: &str, mine: bool) -> String {
        self.next += 1;
        let id = self.next.to_string();
        let n = self
            .issues
            .values()
            .filter(|i| i.issue.project_key == project)
            .count()
            + 1;
        self.issues.insert(
            id.clone(),
            FakeIssue {
                issue: RemoteIssue {
                    id: id.clone(),
                    key: format!("{project}-{n}"),
                    project_key: project.into(),
                    hierarchy_level: 0,
                    summary: summary.into(),
                    description: String::new(),
                    description_lossy: false,
                    status: todo(),
                    priority: Some("Medium".into()),
                    due_date: None,
                    labels: Vec::new(),
                    parent_id: None,
                    updated: self.now,
                },
                mine,
            },
        );
        id
    }

    /// Edits an issue "in Jira".
    fn edit(&mut self, id: &str, f: impl FnOnce(&mut RemoteIssue)) {
        let issue = &mut self.issues.get_mut(id).unwrap().issue;
        f(issue);
        issue.updated = self.now;
    }

    fn get(&self, id: &str) -> &RemoteIssue {
        &self.issues[id].issue
    }

    fn by_key(&self, key: &str) -> &RemoteIssue {
        &self
            .issues
            .values()
            .find(|i| i.issue.key == key)
            .unwrap()
            .issue
    }
}

impl JiraProvider for FakeJira {
    fn projects(&mut self) -> JiraResult<Vec<RemoteProject>> {
        Ok(vec![
            RemoteProject {
                id: "100".into(),
                key: "DATA".into(),
                name: "Data platform".into(),
            },
            RemoteProject {
                id: "200".into(),
                key: "OPS".into(),
                name: "Operations".into(),
            },
        ])
    }

    fn statuses(&mut self, _project_key: &str) -> JiraResult<Vec<JiraStatus>> {
        Ok(vec![todo(), doing(), review(), done()])
    }

    fn issue_types(&mut self, _project_key: &str) -> JiraResult<Vec<JiraIssueType>> {
        Ok(vec![JiraIssueType {
            id: "10001".into(),
            name: "Task".into(),
            subtask: false,
            hierarchy_level: 0,
        }])
    }

    /// Understands the JQL the engine writes.
    fn search(&mut self, jql: &str) -> JiraResult<Vec<RemoteIssue>> {
        self.searches.push(jql.to_owned());
        let project = jql
            .strip_prefix("project = \"")
            .and_then(|r| r.split('"').next());
        let ids: Option<Vec<&str>> = jql
            .strip_prefix("id in (")
            .and_then(|r| r.split(')').next())
            .map(|r| r.split(", ").collect());
        if let Some(missing) = ids
            .iter()
            .flatten()
            .find(|id| !self.issues.contains_key(**id))
        {
            return Err(JiraError::Refused(format!(
                "An issue with id '{missing}' does not exist"
            )));
        }
        let since = jql.split("updated >= -").nth(1).map(|r| {
            let minutes: i64 = r.split('m').next().unwrap().parse().unwrap();
            self.now - minutes * MINUTE
        });
        Ok(self
            .issues
            .values()
            .filter(|f| project.is_none_or(|p| f.issue.project_key == p))
            .filter(|f| {
                ids.as_ref()
                    .is_none_or(|ids| ids.contains(&f.issue.id.as_str()))
            })
            .filter(|f| !jql.contains("currentUser()") || f.mine)
            .filter(|f| {
                !jql.contains("statusCategory != Done")
                    || f.issue.status.category != JiraCategory::Done
            })
            .filter(|f| since.is_none_or(|s| f.issue.updated >= s))
            .map(|f| f.issue.clone())
            .collect())
    }

    fn issue(&mut self, id: &str) -> JiraResult<RemoteIssue> {
        self.issues
            .get(id)
            .map(|f| f.issue.clone())
            .ok_or(JiraError::NotFound)
    }

    fn create(&mut self, new: &NewIssue) -> JiraResult<RemoteIssue> {
        let id = self.add(&new.project_key, &new.summary, true);
        let refuse = self.refuse_priority;
        self.edit(&id, |i| {
            i.description = new.description.clone();
            if !refuse {
                i.priority = new.priority.clone();
            }
            i.due_date = new.due_date.clone();
        });
        if self.unreadable_creates {
            // What the client hands back when the read after the create fails.
            let mut issue = self.get(&id).clone();
            issue.status = JiraStatus {
                id: String::new(),
                name: String::new(),
                category: JiraCategory::New,
            };
            issue.priority = None;
            return Ok(issue);
        }
        Ok(self.get(&id).clone())
    }

    fn update(&mut self, id: &str, fields: &IssueFields) -> JiraResult<()> {
        if !self.issues.contains_key(id) {
            return Err(JiraError::NotFound);
        }
        if self.refuse_priority && fields.priority.is_some() {
            // As the client writes Jira's `errors`: `field: reason`.
            return Err(JiraError::Refused(
                "priority: Field 'priority' cannot be set. It is not on the appropriate screen, or unknown.".into(),
            ));
        }
        if self.refuse_edits {
            return Err(JiraError::Refused(
                "You do not have permission to edit issues in this project.".into(),
            ));
        }
        if let Some(edit) = self.during_update.take() {
            edit();
        }
        self.updates.push((id.to_owned(), fields.clone()));
        let fields = fields.clone();
        self.edit(id, |i| {
            if let Some(s) = fields.summary {
                i.summary = s;
            }
            if let Some(d) = fields.description {
                i.description = d;
            }
            if let Some(p) = fields.priority {
                i.priority = p;
            }
            if let Some(d) = fields.due_date {
                i.due_date = d;
            }
        });
        Ok(())
    }

    fn transitions(&mut self, id: &str) -> JiraResult<Vec<JiraTransition>> {
        if self.fail_transitions {
            return Err(JiraError::Other("502 Bad Gateway".into()));
        }
        if self.no_transitions {
            return Ok(Vec::new());
        }
        let from = self.get(id).status.id.clone();
        let mut to = vec![todo(), doing(), done()];
        if from == doing().id {
            to.push(review());
        }
        Ok(to
            .into_iter()
            .filter(|s| s.id != from)
            .map(|s| JiraTransition {
                id: format!("t{}", s.id),
                name: s.name.clone(),
                to: s,
            })
            .collect())
    }

    fn transition(&mut self, id: &str, transition_id: &str) -> JiraResult<()> {
        let target = self
            .transitions(id)?
            .into_iter()
            .find(|t| t.id == transition_id)
            .ok_or_else(|| JiraError::Refused("no such transition".into()))?;
        self.transitions_done
            .push((id.to_owned(), target.to.name.clone()));
        self.edit(id, |i| i.status = target.to);
        Ok(())
    }
}

struct World {
    store: Rc<RefCell<Store>>,
    jira: FakeJira,
    project: Project,
}

impl World {
    /// DATA synced (assigned to me) into a project "Client X".
    fn new() -> Self {
        let mut store = Store::open_in_memory().unwrap();
        let project = store
            .execute(Command::CreateProject {
                project: NewProject {
                    name: "Client X".into(),
                    ..NewProject::default()
                },
            })
            .unwrap()
            .projects
            .remove(0);
        let mut world = Self {
            store: Rc::new(RefCell::new(store)),
            jira: FakeJira::new(),
            project,
        };
        refresh_projects(&*world.store, &mut world.jira).unwrap();
        world.choose("100", JiraScope::Mine);
        world
    }

    fn choose(&self, id: &str, scope: JiraScope) {
        self.store
            .borrow()
            .set_jira_project(
                id,
                &JiraProjectChoice {
                    synced: true,
                    scope,
                    target_project_id: Some(self.project.id.clone()),
                    target_epic_id: None,
                },
            )
            .unwrap();
    }

    /// Syncs a minute later than the last time.
    fn sync(&mut self) -> taskmaster_core::jira::JiraSyncReport {
        self.jira.now += MINUTE;
        self.jira.searches.clear();
        self.jira.updates.clear();
        self.jira.transitions_done.clear();
        let now = self.jira.now;
        sync(&*self.store, &mut self.jira, now).unwrap()
    }

    fn tick(&mut self) {
        self.jira.now += MINUTE;
    }

    fn tasks(&self) -> Vec<Task> {
        self.store.borrow().snapshot().unwrap().tasks
    }

    fn task(&self, key: &str) -> Task {
        self.tasks()
            .into_iter()
            .find(|t| t.jira_key.as_deref() == Some(key))
            .unwrap_or_else(|| panic!("no task for {key}"))
    }

    fn update(&self, id: &str, changes: Vec<TaskChange>) {
        self.store
            .borrow_mut()
            .execute(Command::UpdateTask {
                id: id.into(),
                changes,
            })
            .unwrap();
    }

    fn status_named(&self, name: &str) -> Id {
        self.store
            .borrow()
            .snapshot()
            .unwrap()
            .statuses
            .into_iter()
            .find(|s| s.name.eq_ignore_ascii_case(name) && s.deleted_at.is_none())
            .unwrap_or_else(|| panic!("no status {name}"))
            .id
    }

    fn tag_names(&self, task: &Task) -> Vec<String> {
        let tags = self.store.borrow().snapshot().unwrap().tags;
        let mut names: Vec<String> = task
            .tag_ids
            .iter()
            .filter_map(|id| tags.iter().find(|t| &t.id == id).map(|t| t.name.clone()))
            .collect();
        names.sort();
        names
    }
}

#[test]
fn imports_my_open_issues_into_the_chosen_project() {
    let mut w = World::new();
    let a = w.jira.add("DATA", "Load the warehouse", true);
    w.jira.edit(&a, |i| {
        i.labels = vec!["etl".into(), "q1".into()];
        i.priority = Some("High".into());
        i.due_date = Some("2026-12-20".into());
        i.description = "Use **dbt**.".into();
        i.status = doing();
    });
    w.jira.add("DATA", "Someone else's", false);
    let finished = w.jira.add("DATA", "Already finished", true);
    w.jira.edit(&finished, |i| i.status = done());
    let epic = w.jira.add("DATA", "An epic", true);
    w.jira.edit(&epic, |i| i.hierarchy_level = 1);
    w.jira.add("OPS", "Not a synced project", true);

    let report = w.sync();
    assert_eq!(report.imported, 1, "{report:?}");
    assert!(w.jira.searches[0].contains("assignee = currentUser()"));
    let task = w.task("DATA-1");
    assert_eq!(task.title, "Load the warehouse");
    assert_eq!(task.description, "Use **dbt**.");
    assert_eq!(task.project_id.as_deref(), Some(w.project.id.as_str()));
    assert_eq!(task.priority, Priority::High);
    assert_eq!(task.due_date.as_deref(), Some("2026-12-20"));
    assert_eq!(task.status_id, w.status_named("In Progress"));
    assert_eq!(w.tag_names(&task), ["etl", "q1"]);
    assert_eq!(w.tasks().len(), 1);

    // Nothing changed: nothing happens, and nothing is imported twice.
    let again = w.sync();
    assert_eq!((again.imported, again.pulled, again.pushed), (0, 0, 0));
    assert!(w.jira.searches[0].contains("updated >= -"));
    assert_eq!(w.tasks().len(), 1);
}

#[test]
fn the_all_issues_scope_takes_everyone_s() {
    let mut w = World::new();
    w.choose("100", JiraScope::All);
    w.jira.add("DATA", "Mine", true);
    w.jira.add("DATA", "Theirs", false);
    assert_eq!(w.sync().imported, 2);
}

#[test]
fn edits_flow_both_ways_field_by_field() {
    let mut w = World::new();
    let id = w.jira.add("DATA", "First title", true);
    w.sync();
    let task = w.task("DATA-1");

    // Changed in Jira only: taken.
    w.tick();
    w.jira.edit(&id, |i| {
        i.summary = "Renamed in Jira".into();
        i.status = doing();
        i.labels = vec!["urgent-fix".into()];
    });
    let report = w.sync();
    assert_eq!(report.pulled, 1, "{report:?}");
    let task = w.store.borrow().task(&task.id).unwrap();
    assert_eq!(task.title, "Renamed in Jira");
    assert_eq!(task.status_id, w.status_named("In Progress"));
    assert_eq!(w.tag_names(&task), ["urgent-fix"]);

    // Changed here only: sent, status through a transition.
    w.update(
        &task.id,
        vec![
            TaskChange::Description("Notes from here".into()),
            TaskChange::Priority(Priority::Urgent),
            TaskChange::DueDate(Some("2027-01-15".into())),
            TaskChange::StatusId(w.status_named("Done")),
        ],
    );
    let report = w.sync();
    assert_eq!(report.pushed, 1, "{report:?}");
    let issue = w.jira.get(&id);
    assert_eq!(issue.description, "Notes from here");
    assert_eq!(issue.priority.as_deref(), Some("Highest"));
    assert_eq!(issue.due_date.as_deref(), Some("2027-01-15"));
    assert_eq!(issue.status.name, "Done");
    assert_eq!(w.jira.transitions_done, [(id.clone(), "Done".to_owned())]);

    // A tag added here is not sent as a label; nothing more to send.
    let report = w.sync();
    assert_eq!((report.pulled, report.pushed), (0, 0), "{report:?}");
}

#[test]
fn a_field_changed_on_both_sides_takes_jira_s_value() {
    let mut w = World::new();
    let id = w.jira.add("DATA", "Original", true);
    w.sync();
    let task = w.task("DATA-1");

    w.update(
        &task.id,
        vec![
            TaskChange::Title("Local title".into()),
            TaskChange::Description("Local notes".into()),
        ],
    );
    w.tick();
    w.jira.edit(&id, |i| i.summary = "Jira title".into());
    w.sync();

    let task = w.store.borrow().task(&task.id).unwrap();
    assert_eq!(task.title, "Jira title", "Jira wins the tie");
    assert_eq!(task.description, "Local notes");
    let issue = w.jira.get(&id);
    assert_eq!(issue.summary, "Jira title");
    assert_eq!(
        issue.description, "Local notes",
        "the other field still goes out"
    );
}

#[test]
fn a_status_without_a_transition_is_reported_and_tried_again() {
    let mut w = World::new();
    let id = w.jira.add("DATA", "Review me", true);
    w.sync();
    let task = w.task("DATA-1");
    // A local "Review" status: maps to nothing reachable from To Do by name, but Code
    // Review is mapped to it by the user.
    let review_id = w.status_named("Review");
    w.store
        .borrow()
        .set_jira_status("7", Some(&review_id))
        .unwrap();
    w.update(&task.id, vec![TaskChange::StatusId(review_id.clone())]);

    // From To Do there is no transition to Code Review: the same category is the fallback.
    let report = w.sync();
    assert_eq!(w.jira.get(&id).status.name, "In Progress", "{report:?}");

    // Moved here to Review again from In Progress: Code Review is reachable now.
    w.update(
        &task.id,
        vec![TaskChange::StatusId(w.status_named("To Do"))],
    );
    w.sync();
    assert_eq!(w.jira.get(&id).status.name, "To Do");
    w.jira.edit(&id, |i| i.status = doing());
    w.sync();
    w.update(&task.id, vec![TaskChange::StatusId(review_id.clone())]);
    w.sync();
    assert_eq!(w.jira.get(&id).status.name, "Code Review");
    // And Code Review coming back maps to Review.
    let mapped = w.store.borrow().jira_statuses().unwrap();
    let code_review = mapped.iter().find(|m| m.id == "7").unwrap();
    assert_eq!(
        code_review.effective_id.as_deref(),
        Some(review_id.as_str())
    );
}

#[test]
fn a_task_deleted_or_unlinked_here_stops_following_its_issue() {
    let mut w = World::new();
    let a = w.jira.add("DATA", "Deleted here", true);
    let b = w.jira.add("DATA", "Unlinked here", true);
    w.sync();
    let ta = w.task("DATA-1");
    let tb = w.task("DATA-2");
    w.store
        .borrow_mut()
        .execute(Command::DeleteTask { id: ta.id.clone() })
        .unwrap();
    w.update(&tb.id, vec![TaskChange::JiraKey(None)]);
    w.tick();
    w.jira.edit(&a, |i| i.summary = "Changed".into());
    w.jira.edit(&b, |i| i.summary = "Changed".into());
    let report = w.sync();
    assert_eq!((report.imported, report.pulled), (0, 0), "{report:?}");
    assert_eq!(
        w.store.borrow().task(&tb.id).unwrap().title,
        "Unlinked here"
    );
    // The issues are untouched.
    assert!(w.jira.updates.is_empty());
}

#[test]
fn send_to_jira_creates_and_links_an_issue() {
    let mut w = World::new();
    let in_progress = w.status_named("In Progress");
    let task = w
        .store
        .borrow_mut()
        .execute(Command::CreateTask {
            task: NewTask {
                title: "Write the runbook".into(),
                description: "Steps:\n\n- one\n- two".into(),
                priority: Priority::High,
                status_id: Some(in_progress),
                ..NewTask::default()
            },
        })
        .unwrap()
        .tasks
        .remove(0);
    // OPS is not a synced project: the issue still follows the task.
    let key = send_task(&*w.store, &mut w.jira, &task.id, "OPS", "10001").unwrap();
    assert_eq!(key, "OPS-1");
    let issue = w.jira.by_key("OPS-1").clone();
    assert_eq!(issue.summary, "Write the runbook");
    assert_eq!(issue.priority.as_deref(), Some("High"));
    assert_eq!(issue.status.name, "In Progress");
    assert_eq!(
        w.store.borrow().task(&task.id).unwrap().jira_key.as_deref(),
        Some("OPS-1")
    );

    // Sending twice is refused.
    assert!(send_task(&*w.store, &mut w.jira, &task.id, "OPS", "10001").is_err());

    // Later edits go both ways.
    w.update(
        &task.id,
        vec![TaskChange::Title("Write the runbook v2".into())],
    );
    w.sync();
    assert_eq!(w.jira.get(&issue.id).summary, "Write the runbook v2");
    w.tick();
    w.jira.edit(&issue.id, |i| i.status = done());
    w.sync();
    assert_eq!(
        w.store.borrow().task(&task.id).unwrap().status_id,
        w.status_named("Done")
    );
    assert_eq!(w.tasks().iter().filter(|t| t.jira_key.is_some()).count(), 1);
}

#[test]
fn reconnecting_links_tasks_again_by_key_instead_of_importing_twice() {
    let mut w = World::new();
    let id = w.jira.add("DATA", "Keep me", true);
    w.sync();
    let task = w.task("DATA-1");

    w.store.borrow().clear_jira_sync().unwrap();
    refresh_projects(&*w.store, &mut w.jira).unwrap();
    w.choose("100", JiraScope::Mine);
    w.tick();
    w.jira
        .edit(&id, |i| i.summary = "Renamed while away".into());
    let report = w.sync();
    assert_eq!((report.imported, report.relinked), (0, 1), "{report:?}");
    assert_eq!(w.tasks().len(), 1);
    assert_eq!(
        w.store.borrow().task(&task.id).unwrap().title,
        "Renamed while away"
    );
}

#[test]
fn an_issue_moved_to_another_project_keeps_its_task_under_a_new_key() {
    let mut w = World::new();
    let id = w.jira.add("DATA", "Moving", true);
    w.sync();
    let task = w.task("DATA-1");
    w.tick();
    w.jira.edit(&id, |i| {
        i.key = "OPS-9".into();
        i.project_key = "OPS".into();
    });
    w.sync();
    assert_eq!(
        w.store.borrow().task(&task.id).unwrap().jira_key.as_deref(),
        Some("OPS-9")
    );
    // Still followed under its new key.
    w.update(&task.id, vec![TaskChange::Title("After the move".into())]);
    w.sync();
    assert_eq!(w.jira.get(&id).summary, "After the move");
}

#[test]
fn imports_are_one_undoable_batch() {
    let mut w = World::new();
    w.jira.add("DATA", "One", true);
    w.jira.add("DATA", "Two", true);
    w.sync();
    assert_eq!(w.tasks().len(), 2);
    w.store.borrow_mut().undo().unwrap();
    assert!(w.tasks().is_empty());
}

#[test]
fn jira_keys_are_checked() {
    let mut store = Store::open_in_memory().unwrap();
    for bad in ["data-1", "DATA", "DATA-", "1DATA-2", "DA TA-3"] {
        let result = store.execute(Command::CreateTask {
            task: NewTask {
                title: "x".into(),
                jira_key: Some(bad.into()),
                ..NewTask::default()
            },
        });
        assert!(result.is_err(), "{bad} accepted");
    }
    store
        .execute(Command::CreateTask {
            task: NewTask {
                title: "x".into(),
                jira_key: Some("DATA_2-42".into()),
                ..NewTask::default()
            },
        })
        .unwrap();
}

#[test]
fn project_choices_and_status_mappings_are_kept_across_refreshes() {
    let mut w = World::new();
    w.sync();
    refresh_projects(&*w.store, &mut w.jira).unwrap();
    let projects = w.store.borrow().jira_projects().unwrap();
    assert_eq!(projects.len(), 2);
    assert!(projects[0].synced && projects[0].key == "DATA");
    assert_eq!(
        projects[0].target_project_id.as_deref(),
        Some(w.project.id.as_str())
    );
    assert!(!projects[1].synced);

    // Automatic mappings: by name, else by category.
    let mapped = w.store.borrow().jira_statuses().unwrap();
    let auto = |id: &str| {
        mapped
            .iter()
            .find(|m| m.id == id)
            .unwrap()
            .effective_id
            .clone()
    };
    assert_eq!(auto("1"), Some(w.status_named("To Do")));
    assert_eq!(auto("3"), Some(w.status_named("In Progress")));
    assert_eq!(auto("5"), Some(w.status_named("Done")));
    assert_eq!(auto("7"), Some(w.status_named("In Progress")));
}

#[test]
fn a_field_jira_refuses_does_not_hold_back_the_others() {
    let mut w = World::new();
    let id = w.jira.add("DATA", "Task", true);
    w.sync();
    let task = w.task("DATA-1");
    w.jira.refuse_priority = true;
    w.update(
        &task.id,
        vec![
            TaskChange::Priority(Priority::Low),
            TaskChange::Title("Renamed".into()),
        ],
    );
    let report = w.sync();
    assert_eq!(w.jira.get(&id).summary, "Renamed", "{report:?}");
    assert_eq!(w.jira.get(&id).priority.as_deref(), Some("Medium"));
    assert_eq!(report.pushed, 1);
    assert_eq!(report.warnings.len(), 1, "{report:?}");
    // Taken as sent: neither tried nor reported again at every sync.
    let report = w.sync();
    assert!(report.warnings.is_empty(), "{report:?}");
    assert!(w.jira.updates.is_empty());
    // Changed again once Jira takes it: sent.
    w.jira.refuse_priority = false;
    w.update(&task.id, vec![TaskChange::Priority(Priority::High)]);
    w.sync();
    assert_eq!(w.jira.get(&id).priority.as_deref(), Some("High"));
}

#[test]
fn an_edit_made_while_a_sync_runs_is_sent_by_the_next() {
    let mut w = World::new();
    let id = w.jira.add("DATA", "Task", true);
    w.sync();
    let task = w.task("DATA-1");
    w.update(&task.id, vec![TaskChange::Title("First".into())]);
    let store = Rc::clone(&w.store);
    let task_id = task.id.clone();
    w.jira.during_update = Some(Box::new(move || {
        store
            .borrow_mut()
            .execute(Command::UpdateTask {
                id: task_id,
                changes: vec![TaskChange::Title("Second".into())],
            })
            .unwrap();
    }));
    w.sync();
    assert_eq!(w.jira.get(&id).summary, "First");
    let report = w.sync();
    assert_eq!(w.jira.get(&id).summary, "Second", "{report:?}");
    assert_eq!(w.store.borrow().task(&task.id).unwrap().title, "Second");
}

fn in_progress_task(w: &World, title: &str) -> Task {
    let in_progress = w.status_named("In Progress");
    w.store
        .borrow_mut()
        .execute(Command::CreateTask {
            task: NewTask {
                title: title.into(),
                status_id: Some(in_progress),
                ..NewTask::default()
            },
        })
        .unwrap()
        .tasks
        .remove(0)
}

#[test]
fn send_to_jira_links_at_once_even_when_the_status_cannot_be_set() {
    let mut w = World::new();
    let task = in_progress_task(&w, "Write the runbook");
    w.jira.fail_transitions = true;
    let key = send_task(&*w.store, &mut w.jira, &task.id, "OPS", "10001").unwrap();
    assert_eq!(
        w.store.borrow().task(&task.id).unwrap().jira_key.as_deref(),
        Some(key.as_str())
    );
    assert_eq!(w.jira.by_key(&key).status.name, "To Do");
    // Linked: a second send is refused, no second issue.
    assert!(send_task(&*w.store, &mut w.jira, &task.id, "OPS", "10001").is_err());
    assert_eq!(w.jira.issues.len(), 1);
    // The next sync moves it, and keeps the task's status.
    w.jira.fail_transitions = false;
    let report = w.sync();
    assert_eq!(w.jira.by_key(&key).status.name, "In Progress", "{report:?}");
    assert_eq!(
        w.store.borrow().task(&task.id).unwrap().status_id,
        w.status_named("In Progress")
    );
}

#[test]
fn an_issue_created_but_not_read_back_is_linked_and_set_by_the_next_sync() {
    let mut w = World::new();
    let task = in_progress_task(&w, "Write the runbook");
    w.jira.unreadable_creates = true;
    let key = send_task(&*w.store, &mut w.jira, &task.id, "OPS", "10001").unwrap();
    assert_eq!(
        w.store.borrow().task(&task.id).unwrap().jira_key.as_deref(),
        Some(key.as_str())
    );
    let report = w.sync();
    assert_eq!(w.jira.by_key(&key).status.name, "In Progress", "{report:?}");
    // Jira's own later change still comes in.
    let id = w.jira.by_key(&key).id.clone();
    w.tick();
    w.jira.edit(&id, |i| i.status = done());
    w.sync();
    assert_eq!(
        w.store.borrow().task(&task.id).unwrap().status_id,
        w.status_named("Done")
    );
}

#[test]
fn one_issue_failing_does_not_stop_the_others() {
    let mut w = World::new();
    let a = w.jira.add("DATA", "A", true);
    let b = w.jira.add("DATA", "B", true);
    w.sync();
    let ta = w.task("DATA-1");
    let tb = w.task("DATA-2");
    w.update(
        &ta.id,
        vec![TaskChange::StatusId(w.status_named("In Progress"))],
    );
    w.update(&tb.id, vec![TaskChange::Title("B renamed".into())]);
    w.jira.fail_transitions = true;
    let report = w.sync();
    assert_eq!(w.jira.get(&b).summary, "B renamed", "{report:?}");
    assert_eq!(report.warnings.len(), 1, "{report:?}");
    // The status is tried again once Jira answers.
    w.jira.fail_transitions = false;
    w.sync();
    assert_eq!(w.jira.get(&a).status.name, "In Progress");
}

#[test]
fn a_status_no_transition_leads_to_is_reported_and_tried_again() {
    let mut w = World::new();
    let id = w.jira.add("DATA", "Task", true);
    w.sync();
    let task = w.task("DATA-1");
    w.jira.no_transitions = true;
    w.update(
        &task.id,
        vec![TaskChange::StatusId(w.status_named("In Progress"))],
    );
    let report = w.sync();
    assert_eq!(report.pushed, 0);
    assert!(report.warnings[0].contains("no transition"), "{report:?}");
    w.jira.no_transitions = false;
    w.sync();
    assert_eq!(w.jira.get(&id).status.name, "In Progress");
}

#[test]
fn an_issue_deleted_in_jira_unlinks_its_task() {
    let mut w = World::new();
    let a = w.jira.add("DATA", "Kept", true);
    let b = w.jira.add("DATA", "Deleted", true);
    w.sync();
    let tb = w.task("DATA-2");
    w.tick();
    w.jira.issues.remove(&b);
    w.jira.edit(&a, |i| i.summary = "Kept, renamed".into());
    let report = w.sync();
    assert_eq!(w.task("DATA-1").title, "Kept, renamed", "{report:?}");
    let tb = w.store.borrow().task(&tb.id).unwrap();
    assert_eq!(tb.jira_key, None);
    assert!(tb.deleted_at.is_none());
    assert_eq!(report.warnings.len(), 1, "{report:?}");
    assert!(w.sync().warnings.is_empty());
}

#[test]
fn widening_the_scope_imports_what_it_newly_covers() {
    let mut w = World::new();
    w.jira.add("DATA", "Mine", true);
    w.jira.add("DATA", "Theirs, untouched for a while", false);
    assert_eq!(w.sync().imported, 1);
    for _ in 0..30 {
        w.tick();
    }
    w.sync();
    w.choose("100", JiraScope::All);
    let report = w.sync();
    assert_eq!(report.imported, 1, "{report:?}");
    assert_eq!(w.tasks().iter().filter(|t| t.jira_key.is_some()).count(), 2);
}

#[test]
fn a_description_jira_holds_more_of_is_not_overwritten() {
    let mut w = World::new();
    let id = w.jira.add("DATA", "Task", true);
    w.jira.edit(&id, |i| {
        i.description = "See the diagram:".into();
        i.description_lossy = true;
    });
    w.sync();
    let task = w.task("DATA-1");
    w.update(
        &task.id,
        vec![
            TaskChange::Description("Rewritten".into()),
            TaskChange::Title("Renamed".into()),
        ],
    );
    let report = w.sync();
    assert_eq!(w.jira.get(&id).summary, "Renamed");
    assert_eq!(w.jira.get(&id).description, "See the diagram:");
    assert_eq!(report.warnings.len(), 1, "{report:?}");
    assert!(w.sync().warnings.is_empty());
    // Also when the issue is not read again: the base remembers.
    for _ in 0..30 {
        w.tick();
    }
    w.sync();
    w.update(&task.id, vec![TaskChange::Description("Again".into())]);
    let report = w.sync();
    assert_eq!(w.jira.get(&id).description, "See the diagram:");
    assert_eq!(report.warnings.len(), 1, "{report:?}");
}

#[test]
fn only_edits_to_linked_tasks_call_for_a_sync() {
    let mut w = World::new();
    w.jira.add("DATA", "Task", true);
    w.sync();
    let pending = |w: &World| w.store.borrow().jira_has_local_changes().unwrap();
    // A sync's own imports leave nothing to send.
    assert!(!pending(&w));
    let other = in_progress_task(&w, "Not in Jira");
    w.update(&other.id, vec![TaskChange::Title("Still not".into())]);
    assert!(!pending(&w));
    let task = w.task("DATA-1");
    w.update(&task.id, vec![TaskChange::Title("Renamed".into())]);
    assert!(pending(&w));
    w.sync();
    assert!(!pending(&w));
}

#[test]
fn an_edit_jira_refuses_for_the_issue_is_sent_once_it_takes_it() {
    let mut w = World::new();
    let id = w.jira.add("DATA", "Task", true);
    w.sync();
    let task = w.task("DATA-1");
    w.jira.refuse_edits = true;
    w.update(
        &task.id,
        vec![
            TaskChange::Title("Renamed".into()),
            TaskChange::Priority(Priority::Low),
        ],
    );
    let report = w.sync();
    assert_eq!(report.pushed, 0);
    assert_eq!(report.warnings.len(), 1, "{report:?}");
    // Still to send: not taken as sent.
    w.jira.refuse_edits = false;
    let report = w.sync();
    assert_eq!(w.jira.get(&id).summary, "Renamed", "{report:?}");
    assert_eq!(w.jira.get(&id).priority.as_deref(), Some("Low"));
}

#[test]
fn a_project_with_its_own_columns_syncs_through_them() {
    let mut w = World::new();
    let step = |name: &str, category| Command::CreateStatus {
        status: NewStatus {
            id: None,
            project_id: Some(w.project.id.clone()),
            name: name.into(),
            category,
            color: None,
            rank: None,
            wip_limit: None,
        },
    };
    let add = |c: Command| w.store.borrow_mut().execute(c).unwrap().statuses.remove(0);
    let ideas = add(step("Ideas", StatusCategory::Todo));
    let building = add(step("Building", StatusCategory::InProgress));
    let shipped = add(step("Shipped", StatusCategory::Done));

    let id = w.jira.add("DATA", "Load the warehouse", true);
    w.sync();
    let task = w.task("DATA-1");
    assert_eq!(task.status_id, ideas.id);

    w.tick();
    w.jira.edit(&id, |i| i.status = doing());
    w.sync();
    assert_eq!(w.task("DATA-1").status_id, building.id);

    // Nothing to send back, then a change made here is sent.
    let report = w.sync();
    assert_eq!((report.pulled, report.pushed), (0, 0), "{report:?}");
    w.update(&task.id, vec![TaskChange::StatusId(shipped.id)]);
    assert_eq!(w.sync().pushed, 1);
    assert_eq!(w.jira.get(&id).status, done());
}
