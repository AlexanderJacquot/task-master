//! A project's own columns (board steps): every write keeps a task in the columns its
//! project uses, whoever makes it (`workflow.rs`).

use taskmaster_core::*;

const DONE: &str = "00000000-0000-7000-8000-000000000005";

fn add_project(s: &mut Store, name: &str) -> Id {
    let project = NewProject {
        name: name.into(),
        ..NewProject::default()
    };
    s.execute(Command::CreateProject { project })
        .unwrap()
        .projects
        .remove(0)
        .id
}

fn step(project: &str, name: &str, category: StatusCategory) -> Command {
    Command::CreateStatus {
        status: NewStatus {
            id: None,
            project_id: Some(project.into()),
            name: name.into(),
            category,
            color: None,
            rank: None,
            wip_limit: None,
        },
    }
}

/// A project with columns of its own: Ideas, Building, Review, Shipped. None for cancelled.
fn custom(s: &mut Store) -> (Id, Vec<Status>) {
    let project = add_project(s, "Alpha");
    let steps = [
        ("Ideas", StatusCategory::Todo),
        ("Building", StatusCategory::InProgress),
        ("Review", StatusCategory::InProgress),
        ("Shipped", StatusCategory::Done),
    ]
    .map(|(name, category)| {
        s.execute(step(&project, name, category))
            .unwrap()
            .statuses
            .remove(0)
    });
    (project, steps.into())
}

fn add(s: &mut Store, project_id: Option<&str>, status_id: Option<&str>) -> Task {
    let task = NewTask {
        title: "A task".into(),
        project_id: project_id.map(Into::into),
        status_id: status_id.map(Into::into),
        ..NewTask::default()
    };
    s.execute(Command::CreateTask { task })
        .unwrap()
        .tasks
        .remove(0)
}

fn update(s: &mut Store, id: &str, changes: Vec<TaskChange>) -> Task {
    s.execute(Command::UpdateTask {
        id: id.into(),
        changes,
    })
    .unwrap();
    s.task(id).unwrap()
}

fn global(s: &Store, category: StatusCategory) -> Status {
    let statuses = s.snapshot().unwrap().statuses;
    let columns = workflow_of(&statuses, None);
    columns
        .into_iter()
        .find(|x| x.category == category)
        .unwrap()
        .clone()
}

#[test]
fn a_status_of_another_workflow_stands_for_the_matching_column() {
    let mut s = Store::open_in_memory().unwrap();
    let (project, steps) = custom(&mut s);
    let [ideas, building, review, shipped] = &steps[..] else {
        panic!()
    };

    // As a phone or an agent would, with the global Done and Review.
    let task = add(&mut s, Some(&project), Some(DONE));
    assert_eq!(task.status_id, shipped.id);
    assert!(task.completed_at.is_some());
    let task = update(
        &mut s,
        &task.id,
        vec![TaskChange::StatusId(REVIEW_STATUS_ID.into())],
    );
    assert_eq!(task.status_id, review.id, "the same name wins");
    assert_eq!(task.completed_at, None);
    let doing = Id::from(IN_PROGRESS_STATUS_ID);
    let task = update(&mut s, &task.id, vec![TaskChange::StatusId(doing)]);
    assert_eq!(task.status_id, building.id);

    // Another project's column on an Inbox task is not taken either.
    let inbox = add(&mut s, None, Some(&ideas.id));
    assert_eq!(inbox.status_id, global(&s, StatusCategory::Todo).id);

    // Cancelled has no column here: it stays cancelled instead of reopening.
    let cancelled = global(&s, StatusCategory::Cancelled);
    let task = update(
        &mut s,
        &task.id,
        vec![TaskChange::StatusId(cancelled.id.clone())],
    );
    assert_eq!(task.status_id, cancelled.id);
}

#[test]
fn a_task_and_its_subtasks_take_the_columns_of_the_project_they_move_to() {
    let mut s = Store::open_in_memory().unwrap();
    let (project, steps) = custom(&mut s);
    let parent = add(&mut s, None, None);
    let sub = add(&mut s, None, Some(DONE));
    s.execute(Command::SetParent {
        id: sub.id.clone(),
        parent_id: Some(parent.id.clone()),
    })
    .unwrap();
    let done_at = s.task(&sub.id).unwrap().completed_at;

    let moved = update(
        &mut s,
        &parent.id,
        vec![TaskChange::ProjectId(Some(project.clone()))],
    );
    assert_eq!(moved.status_id, steps[0].id);
    let sub_there = s.task(&sub.id).unwrap();
    assert_eq!(sub_there.status_id, steps[3].id);
    assert_eq!(sub_there.completed_at, done_at, "still done since then");

    // Out again, by becoming a subtask of an Inbox task.
    let other = add(&mut s, None, None);
    s.execute(Command::SetParent {
        id: parent.id.clone(),
        parent_id: Some(other.id),
    })
    .unwrap();
    assert_eq!(
        s.task(&parent.id).unwrap().status_id,
        global(&s, StatusCategory::Todo).id
    );
    assert_eq!(s.task(&sub.id).unwrap().status_id, DONE);
}

#[test]
fn going_back_to_the_global_columns_keeps_names_and_completion_dates() {
    let mut s = Store::open_in_memory().unwrap();
    let (project, steps) = custom(&mut s);
    let done = add(&mut s, Some(&project), Some(&steps[3].id));
    let review = add(&mut s, Some(&project), Some(&steps[2].id));
    std::thread::sleep(std::time::Duration::from_millis(5));
    s.execute(Command::ResetProjectWorkflow {
        project_id: project,
    })
    .unwrap();
    let after = s.task(&done.id).unwrap();
    assert_eq!(after.status_id, DONE);
    assert_eq!(after.completed_at, done.completed_at);
    assert_eq!(s.task(&review.id).unwrap().status_id, REVIEW_STATUS_ID);
}

#[test]
fn agents_and_the_review_status_ignore_another_projects_columns() {
    let mut s = Store::open_in_memory().unwrap();
    let (project, steps) = custom(&mut s);
    let task = add(&mut s, Some(&project), Some(&steps[2].id));
    let statuses = s.snapshot().unwrap().statuses;
    assert_eq!(review_status(&statuses).unwrap().id, REVIEW_STATUS_ID);
    // Already in the project's own Review: reporting it done moves nothing.
    assert_eq!(AgentWorkflow::default().on_done(&statuses, &task), None);
}
