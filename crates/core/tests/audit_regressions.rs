//! Regressions found by the stress audit (2026-12): undo, redo and revert of a batch
//! must leave a coherent store even when related rows changed since; commands on rows
//! linked to a team space must not fail on the personal side.
use taskmaster_core::*;

const TODO: &str = "00000000-0000-7000-8000-000000000002";
const IN_PROGRESS: &str = "00000000-0000-7000-8000-000000000003";
const DONE: &str = "00000000-0000-7000-8000-000000000005";

fn store() -> Store {
    Store::open_in_memory().unwrap()
}

fn add(s: &mut Store, title: &str, parent: Option<&str>) -> Task {
    s.execute(Command::CreateTask {
        task: NewTask {
            title: title.into(),
            parent_id: parent.map(Into::into),
            ..NewTask::default()
        },
    })
    .unwrap()
    .tasks
    .into_iter()
    .find(|t| t.title == title)
    .unwrap()
}

fn get(s: &Store, id: &str) -> Option<Task> {
    s.snapshot().unwrap().tasks.into_iter().find(|t| t.id == id)
}

#[test]
fn reverting_a_move_never_makes_a_parent_cycle() {
    let mut s = store();
    let a = add(&mut s, "A", None);
    let b = add(&mut s, "B", Some(&a.id));
    let x = s
        .execute(Command::SetParent {
            id: b.id.clone(),
            parent_id: None,
        })
        .unwrap()
        .batch_id
        .unwrap();
    s.execute(Command::SetParent {
        id: a.id.clone(),
        parent_id: Some(b.id.clone()),
    })
    .unwrap();
    s.revert_batch(&x).unwrap();
    let a2 = get(&s, &a.id).unwrap();
    let b2 = get(&s, &b.id).unwrap();
    assert!(
        !(a2.parent_id.as_deref() == Some(&b.id) && b2.parent_id.as_deref() == Some(&a.id)),
        "cycle A<->B"
    );
}

#[test]
fn undo_after_another_process_moved_a_task_makes_no_cycle() {
    let dir = std::env::temp_dir().join(format!("audit-{}", new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("db.sqlite");
    let mut app = Store::open(&path).unwrap();
    let mut agent = Store::open(&path).unwrap();
    let a = add(&mut app, "A", None);
    let b = add(&mut app, "B", Some(&a.id));
    app.execute(Command::SetParent {
        id: b.id.clone(),
        parent_id: None,
    })
    .unwrap();
    agent
        .execute_without_undo(vec![Command::SetParent {
            id: a.id.clone(),
            parent_id: Some(b.id.clone()),
        }])
        .unwrap();
    app.refresh_external_changes().unwrap();
    app.undo().unwrap().unwrap();
    let a2 = get(&app, &a.id).unwrap();
    let b2 = get(&app, &b.id).unwrap();
    assert!(!(a2.parent_id.is_some() && b2.parent_id.is_some()));
}

#[test]
fn reverting_never_makes_a_dependency_cycle() {
    let mut s = store();
    let a = add(&mut s, "A", None);
    let b = add(&mut s, "B", None);
    s.execute(Command::UpdateTask {
        id: b.id.clone(),
        changes: vec![TaskChange::DependencyIds(vec![a.id.clone()])],
    })
    .unwrap();
    let x = s
        .execute(Command::UpdateTask {
            id: b.id.clone(),
            changes: vec![TaskChange::DependencyIds(vec![])],
        })
        .unwrap()
        .batch_id
        .unwrap();
    s.execute(Command::UpdateTask {
        id: a.id.clone(),
        changes: vec![TaskChange::DependencyIds(vec![b.id.clone()])],
    })
    .unwrap();
    // Refused: putting the dependency back would close a circle.
    assert!(s.revert_batch(&x).is_err());
    let a2 = get(&s, &a.id).unwrap();
    let b2 = get(&s, &b.id).unwrap();
    assert!(!(a2.dependency_ids.contains(&b.id) && b2.dependency_ids.contains(&a.id)));
}

#[test]
fn reverting_never_nests_projects_in_a_cycle() {
    let mut s = store();
    let mk = |s: &mut Store, name: &str, parent: Option<&str>| -> Project {
        s.execute(Command::CreateProject {
            project: NewProject {
                name: name.into(),
                parent_id: parent.map(Into::into),
                ..NewProject::default()
            },
        })
        .unwrap()
        .projects
        .remove(0)
    };
    let area = mk(&mut s, "Area", None);
    let p = mk(&mut s, "P", Some(&area.id));
    let x = s
        .execute(Command::UpdateProject {
            id: p.id.clone(),
            changes: vec![ProjectChange::ParentId(None)],
        })
        .unwrap()
        .batch_id
        .unwrap();
    s.execute(Command::UpdateProject {
        id: area.id.clone(),
        changes: vec![ProjectChange::ParentId(Some(p.id.clone()))],
    })
    .unwrap();
    s.revert_batch(&x).unwrap();
    let projects = s.snapshot().unwrap().projects;
    let pa = projects.iter().find(|x| x.id == p.id).unwrap();
    let ar = projects.iter().find(|x| x.id == area.id).unwrap();
    assert!(
        !(pa.parent_id.is_some() && ar.parent_id.is_some()),
        "project cycle"
    );
}

#[test]
fn a_restored_task_lands_on_a_live_status() {
    let mut s = store();
    let col = s
        .execute(Command::CreateStatus {
            status: NewStatus {
                id: None,
                project_id: None,
                name: "Extra".into(),
                category: StatusCategory::InProgress,
                color: None,
                rank: None,
                wip_limit: None,
            },
        })
        .unwrap()
        .statuses
        .remove(0);
    let t = add(&mut s, "T", None);
    s.execute(Command::MoveTask {
        id: t.id.clone(),
        status_id: col.id.clone(),
        rank: "a5".into(),
    })
    .unwrap();
    let del = s
        .execute(Command::DeleteTask { id: t.id.clone() })
        .unwrap()
        .batch_id
        .unwrap();
    s.execute(Command::DeleteStatus { id: col.id.clone() })
        .unwrap();
    s.revert_batch(&del).unwrap();
    let snap = s.snapshot().unwrap();
    let t2 = snap.tasks.iter().find(|x| x.id == t.id).unwrap();
    assert!(snap.statuses.iter().any(|x| x.id == t2.status_id));
}

#[test]
fn undoing_a_parent_deletes_the_subtask_another_process_added() {
    let dir = std::env::temp_dir().join(format!("audit-{}", new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("db.sqlite");
    let mut app = Store::open(&path).unwrap();
    let mut agent = Store::open(&path).unwrap();
    let p = add(&mut app, "Parent", None);
    let c = add(&mut agent, "Sub by agent", Some(&p.id));
    assert!(app.refresh_external_changes().unwrap());
    assert!(
        app.can_undo(),
        "history kept: the agent touched other fields"
    );
    app.undo().unwrap().unwrap();
    let snap = app.snapshot().unwrap();
    let child = snap.tasks.iter().find(|t| t.id == c.id);
    assert!(child.is_none(), "live subtask of a deleted parent");
}

#[test]
fn undoing_a_project_moves_its_later_tasks_out() {
    let mut s = store();
    let pr = s
        .execute(Command::CreateProject {
            project: NewProject {
                name: "P".into(),
                ..NewProject::default()
            },
        })
        .unwrap()
        .projects
        .remove(0);
    let t = s
        .execute_without_undo(vec![Command::CreateTask {
            task: NewTask {
                title: "T".into(),
                project_id: Some(pr.id.clone()),
                ..NewTask::default()
            },
        }])
        .unwrap()
        .tasks
        .remove(0);
    s.undo().unwrap().unwrap();
    let snap = s.snapshot().unwrap();
    let t2 = snap.tasks.iter().find(|x| x.id == t.id).unwrap();
    assert_eq!(t2.project_id, None, "moved to the Inbox");
}

#[test]
fn completed_at_follows_the_status_after_undo() {
    let mut s = store();
    let t = add(&mut s, "T", None);
    s.execute(Command::MoveTask {
        id: t.id.clone(),
        status_id: IN_PROGRESS.into(),
        rank: "a1".into(),
    })
    .unwrap();
    // agent run ends: bookkeeping move, kept out of history
    s.execute_without_undo(vec![Command::MoveTask {
        id: t.id.clone(),
        status_id: DONE.into(),
        rank: "a2".into(),
    }])
    .unwrap();
    assert!(s.can_undo());
    s.undo().unwrap().unwrap();
    let t2 = get(&s, &t.id).unwrap();
    assert_eq!(t2.status_id == DONE, t2.completed_at.is_some(), "{t2:?}");
}

#[test]
fn two_status_changes_in_one_update_keep_completed_at_right() {
    let mut s = store();
    let t = add(&mut s, "T", None);
    s.execute(Command::UpdateTask {
        id: t.id.clone(),
        changes: vec![
            TaskChange::StatusId(DONE.into()),
            TaskChange::StatusId(TODO.into()),
        ],
    })
    .unwrap();
    let t2 = get(&s, &t.id).unwrap();
    assert!(t2.completed_at.is_none());
}

fn spaces() -> Spaces {
    let mut spaces = Spaces::new(Store::open_in_memory().unwrap());
    let mut team = Store::open_in_memory().unwrap();
    team.set_author(Some(new_id()));
    spaces.attach_team(team);
    spaces
}

#[test]
fn a_block_on_a_team_task_can_be_moved_and_deleted() {
    let mut s = spaces();
    let p = s
        .execute(
            vec![Command::CreateProject {
                project: NewProject {
                    name: "Team".into(),
                    ..NewProject::default()
                },
            }],
            Some(Space::Team),
        )
        .unwrap()
        .projects
        .remove(0);
    let task = s
        .execute(
            vec![Command::CreateTask {
                task: NewTask {
                    title: "Ship".into(),
                    project_id: Some(p.id.clone()),
                    ..NewTask::default()
                },
            }],
            None,
        )
        .unwrap()
        .tasks
        .remove(0);
    let start = 1_800_000_000_000;
    let block = s
        .execute(
            vec![Command::CreateTimeBlock {
                block: NewTimeBlock {
                    id: None,
                    task_id: task.id.clone(),
                    start_at: start,
                    end_at: start + 3_600_000,
                    outcome: None,
                },
            }],
            None,
        )
        .unwrap()
        .time_blocks
        .remove(0);
    let moved = s.execute(
        vec![Command::UpdateTimeBlock {
            id: block.id.clone(),
            changes: vec![TimeBlockChange::StartAt(start + 60_000)],
        }],
        None,
    );
    let deleted = s.execute(
        vec![Command::DeleteTimeBlock {
            id: block.id.clone(),
        }],
        None,
    );
    assert!(moved.is_ok() && deleted.is_ok());
}

#[test]
fn sessions_on_team_tasks_can_end_and_be_interrupted() {
    let mut s = spaces();
    let p = s
        .execute(
            vec![Command::CreateProject {
                project: NewProject {
                    name: "Team".into(),
                    ..NewProject::default()
                },
            }],
            Some(Space::Team),
        )
        .unwrap()
        .projects
        .remove(0);
    let task = s
        .execute(
            vec![Command::CreateTask {
                task: NewTask {
                    title: "Ship".into(),
                    project_id: Some(p.id.clone()),
                    ..NewTask::default()
                },
            }],
            None,
        )
        .unwrap()
        .tasks
        .remove(0);
    let r = s.execute(
        vec![Command::CreateAgentSession {
            session: NewAgentSession {
                id: None,
                task_id: task.id.clone(),
                provider: AgentProvider::default(),
                claude_session_id: new_id(),
                folder: "/tmp".into(),
                runtime: AgentRuntime::default(),
                permission_mode: "default".into(),
                model: None,
                prompt: String::new(),
            },
        }],
        None,
    );
    let sess = r.unwrap().agent_sessions.remove(0);
    let i = s.personal_mut().interrupt_running_sessions();
    let upd = s.execute(
        vec![Command::UpdateAgentSession {
            id: sess.id.clone(),
            changes: vec![AgentSessionChange::State(SessionState::Done)],
        }],
        None,
    );
    assert!(i.is_ok() && upd.is_ok());
}

#[test]
fn splitting_a_huge_segment_does_not_overflow() {
    let mut s = store();
    let m = s
        .execute(Command::CreateMeeting {
            meeting: NewMeeting {
                title: "M".into(),
                started_at: 0,
                ..NewMeeting::default()
            },
        })
        .unwrap()
        .meetings
        .remove(0);
    let seg = s
        .execute(Command::SetTranscript {
            meeting_id: m.id.clone(),
            segments: vec![NewSegment {
                id: None,
                start_ms: 0,
                end_ms: i64::MAX,
                speaker: "me".into(),
                text: "hello world".into(),
            }],
        })
        .unwrap();
    let _ = seg;
    let segs = s.transcript(&m.id).unwrap();
    s.execute(Command::SplitSegment {
        id: segs[0].id.clone(),
        at: 5,
        new_id: None,
    })
    .unwrap();
    for seg in s.transcript(&m.id).unwrap() {
        assert!(seg.start_ms <= seg.end_ms, "{seg:?}");
    }
}

#[test]
fn an_absurd_estimate_is_refused_and_the_roadmap_still_draws() {
    let mut s = store();
    let t = add(&mut s, "Huge", None);
    let estimate = |m| Command::UpdateTask {
        id: t.id.clone(),
        changes: vec![TaskChange::EstimateMin(Some(m))],
    };
    assert!(s.execute(estimate(MAX_ESTIMATE_MIN + 1)).is_err());
    s.execute(estimate(MAX_ESTIMATE_MIN)).unwrap();

    let epic = s
        .execute(Command::CreateEpic {
            epic: NewEpic {
                name: "Launch".into(),
                target_date: Some("2027-06-01".into()),
                ..NewEpic::default()
            },
        })
        .unwrap()
        .epics
        .remove(0);
    s.execute(Command::UpdateTask {
        id: t.id.clone(),
        changes: vec![TaskChange::EpicId(Some(epic.id.clone()))],
    })
    .unwrap();
    let options = RoadmapOptions {
        view_name: None,
        today: "2026-12-21".into(),
        theme: ImageTheme::default(),
    };
    for spec in [
        default_roadmap_spec(None),
        default_roadmap_spec(Some(epic.id)),
    ] {
        s.roadmap_image(&spec, &options).unwrap();
    }
}
