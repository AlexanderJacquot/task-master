//! Spaces (ADR 033, T1): routing commands between the personal and the team database,
//! Today picks on team tasks as personal marks, personal rows pointing at team rows,
//! undo across both, and sharing a project to the team.

use taskmaster_core::*;

fn spaces() -> Spaces {
    let mut spaces = Spaces::new(Store::open_in_memory().unwrap());
    spaces.attach_team(as_member(Store::open_in_memory().unwrap()));
    spaces
}

/// A device's copy of the team space: it writes as a member, so its undo is guarded.
fn as_member(mut team: Store) -> Store {
    team.set_author(Some(new_id()));
    team
}

fn add_project(s: &mut Spaces, name: &str, space: Space) -> Project {
    let project = NewProject {
        name: name.into(),
        ..NewProject::default()
    };
    s.execute(vec![Command::CreateProject { project }], Some(space))
        .unwrap()
        .projects
        .remove(0)
}

fn add_task(s: &mut Spaces, title: &str, project_id: Option<&str>) -> Task {
    let task = NewTask {
        title: title.into(),
        project_id: project_id.map(Into::into),
        ..NewTask::default()
    };
    s.execute(vec![Command::CreateTask { task }], None)
        .unwrap()
        .tasks
        .remove(0)
}

fn titles(snapshot: &Snapshot) -> Vec<String> {
    let mut out: Vec<String> = snapshot.tasks.iter().map(|t| t.title.clone()).collect();
    out.sort();
    out
}

#[test]
fn without_a_team_it_is_the_personal_store() {
    let mut s = Spaces::new(Store::open_in_memory().unwrap());
    let task = add_task(&mut s, "Mine", None);
    assert_eq!(titles(&s.snapshot().unwrap()), ["Mine"]);
    assert_eq!(s.team_snapshot().unwrap(), None);
    let err = s.execute(
        vec![Command::CreateTag {
            tag: NewTag {
                name: "x".into(),
                ..NewTag::default()
            },
        }],
        Some(Space::Team),
    );
    assert!(err.is_err(), "no team to write to");
    s.undo().unwrap().expect("undo");
    assert!(s.snapshot().unwrap().tasks.is_empty());
    s.redo().unwrap().expect("redo");
    assert_eq!(s.snapshot().unwrap().tasks[0].id, task.id);
}

#[test]
fn rows_follow_their_container() {
    let mut s = spaces();
    let team_project = add_project(&mut s, "Platform", Space::Team);
    let mine = add_project(&mut s, "Garden", Space::Personal);
    add_task(&mut s, "Ship the API", Some(&team_project.id));
    add_task(&mut s, "Plant tomatoes", Some(&mine.id));
    add_task(&mut s, "Inbox thing", None);

    assert_eq!(
        titles(&s.snapshot().unwrap()),
        ["Inbox thing", "Plant tomatoes"]
    );
    let team = s.team_snapshot().unwrap().unwrap();
    assert_eq!(titles(&team), ["Ship the API"]);
    assert_eq!(team.projects.len(), 1);

    // An edit goes where the row is.
    let api = team.tasks[0].clone();
    s.execute(
        vec![Command::UpdateTask {
            id: api.id.clone(),
            changes: vec![TaskChange::Title("Ship the v2 API".into())],
        }],
        None,
    )
    .unwrap();
    assert_eq!(
        s.team().unwrap().task(&api.id).unwrap().title,
        "Ship the v2 API"
    );
    assert_eq!(s.space_of(&api.id).unwrap(), Some(Space::Team));
    assert_eq!(s.space_of(&mine.id).unwrap(), Some(Space::Personal));
}

#[test]
fn a_team_row_cannot_point_at_a_personal_one() {
    let mut s = spaces();
    let mine = add_project(&mut s, "Garden", Space::Personal);
    let tag = s
        .execute(
            vec![Command::CreateTag {
                tag: NewTag {
                    name: "home".into(),
                    ..NewTag::default()
                },
            }],
            None,
        )
        .unwrap()
        .tags
        .remove(0);
    let team_project = add_project(&mut s, "Platform", Space::Team);
    let task = add_task(&mut s, "Ship", Some(&team_project.id));
    // A personal tag on a team task: the team database has no such tag.
    let err = s.execute(
        vec![Command::TagTask {
            task_id: task.id.clone(),
            tag_id: tag.id,
        }],
        None,
    );
    assert!(err.is_err());
    // Moving a team task into a personal project fails the same way.
    let err = s.execute(
        vec![Command::UpdateTask {
            id: task.id,
            changes: vec![TaskChange::ProjectId(Some(mine.id))],
        }],
        None,
    );
    assert!(err.is_err());
}

#[test]
fn today_on_a_team_task_is_a_personal_mark() {
    let mut s = spaces();
    let p = add_project(&mut s, "Platform", Space::Team);
    let task = add_task(&mut s, "Ship", Some(&p.id));
    let changes = s
        .execute(
            vec![Command::UpdateTask {
                id: task.id.clone(),
                changes: vec![
                    TaskChange::TodayOn(Some("2026-11-21".into())),
                    TaskChange::Priority(Priority::High),
                ],
            }],
            None,
        )
        .unwrap();
    // The front end gets the task back with its pick.
    let shown = changes.tasks.iter().find(|t| t.id == task.id).unwrap();
    assert_eq!(shown.today_on.as_deref(), Some("2026-11-21"));
    assert_eq!(shown.priority, Priority::High);
    // The team's row never carries it; the personal space holds the mark.
    assert_eq!(s.team().unwrap().task(&task.id).unwrap().today_on, None);
    assert_eq!(s.personal().task_marks().unwrap().len(), 1);
    let team = s.team_snapshot().unwrap().unwrap();
    assert_eq!(team.tasks[0].today_on.as_deref(), Some("2026-11-21"));

    // One undo takes back both parts.
    s.undo().unwrap().expect("undo");
    let team = s.team_snapshot().unwrap().unwrap();
    assert_eq!(team.tasks[0].today_on, None);
    assert_eq!(team.tasks[0].priority, task.priority);
    s.redo().unwrap().expect("redo");
    let team = s.team_snapshot().unwrap().unwrap();
    assert_eq!(team.tasks[0].today_on.as_deref(), Some("2026-11-21"));

    // Clearing it, then picking it again, reuses the mark.
    for today in [None, Some("2026-11-22".to_owned())] {
        s.execute(
            vec![Command::UpdateTask {
                id: task.id.clone(),
                changes: vec![TaskChange::TodayOn(today.clone())],
            }],
            None,
        )
        .unwrap();
        let team = s.team_snapshot().unwrap().unwrap();
        assert_eq!(team.tasks[0].today_on, today);
    }
}

#[test]
fn a_new_team_task_picked_for_today() {
    let mut s = spaces();
    let p = add_project(&mut s, "Platform", Space::Team);
    let task = NewTask {
        title: "Ship".into(),
        project_id: Some(p.id),
        today_on: Some("2026-11-21".into()),
        ..NewTask::default()
    };
    let changes = s.execute(vec![Command::CreateTask { task }], None).unwrap();
    assert_eq!(changes.tasks[0].today_on.as_deref(), Some("2026-11-21"));
    assert_eq!(
        s.team_snapshot().unwrap().unwrap().tasks[0]
            .today_on
            .as_deref(),
        Some("2026-11-21")
    );
}

#[test]
fn personal_rows_point_at_team_tasks() {
    let mut s = spaces();
    let p = add_project(&mut s, "Platform", Space::Team);
    let task = add_task(&mut s, "Ship", Some(&p.id));
    let start = 1_800_000_000_000;
    s.execute(
        vec![Command::CreateTimeBlock {
            block: NewTimeBlock {
                id: None,
                task_id: task.id.clone(),
                start_at: start,
                end_at: start + 3_600_000,
                outcome: None,
            },
        }],
        Some(Space::Team), // personal-only rows stay personal whatever the context
    )
    .unwrap();
    let note = NewNote {
        title: "Design".into(),
        task_id: Some(task.id.clone()),
        ..NewNote::default()
    };
    s.execute(vec![Command::CreateNote { note }], None).unwrap();

    let mine = s.snapshot().unwrap();
    assert_eq!(mine.time_blocks.len(), 1);
    assert_eq!(mine.notes.len(), 1);
    assert!(s.team_snapshot().unwrap().unwrap().time_blocks.is_empty());

    // A block on a task the team deleted is hidden, not deleted.
    s.execute(
        vec![Command::DeleteTask {
            id: task.id.clone(),
        }],
        None,
    )
    .unwrap();
    assert!(s.snapshot().unwrap().time_blocks.is_empty());
    s.undo().unwrap().expect("undo");
    assert_eq!(s.snapshot().unwrap().time_blocks.len(), 1);

    // A missing task is refused.
    let err = s.execute(
        vec![Command::CreateTimeBlock {
            block: NewTimeBlock {
                id: None,
                task_id: new_id(),
                start_at: start,
                end_at: start + 60_000,
                outcome: None,
            },
        }],
        None,
    );
    assert!(err.is_err());
}

#[test]
fn search_covers_both_spaces() {
    let mut s = spaces();
    let p = add_project(&mut s, "Platform", Space::Team);
    let team_task = add_task(&mut s, "Invoice export", Some(&p.id));
    let mine = add_task(&mut s, "Invoice the client", None);
    let ids = s.search("invoice", 10).unwrap();
    assert!(ids.contains(&team_task.id) && ids.contains(&mine.id));
    assert!(!s.task_activity(&team_task.id, 10).unwrap().is_empty());
}

#[test]
fn statuses_follow_the_named_space() {
    let mut s = spaces();
    let todo = s.snapshot().unwrap().statuses[1].clone();
    s.execute(
        vec![Command::UpdateStatus {
            id: todo.id.clone(),
            changes: vec![StatusChange::Name("Ready".into())],
        }],
        Some(Space::Team),
    )
    .unwrap();
    let team = s.team_snapshot().unwrap().unwrap();
    assert!(team.statuses.iter().any(|st| st.name == "Ready"));
    assert!(
        s.snapshot()
            .unwrap()
            .statuses
            .iter()
            .all(|st| st.name != "Ready")
    );
}

#[test]
fn an_epics_home_is_a_project_of_its_own_space() {
    let mut s = spaces();
    let team_project = add_project(&mut s, "Platform", Space::Team);
    let mine = add_project(&mut s, "Garden", Space::Personal);
    let mut add_epic = |name: &str, home: &str| {
        let epic = NewEpic {
            name: name.into(),
            project_id: Some(home.into()),
            ..NewEpic::default()
        };
        s.execute(vec![Command::CreateEpic { epic }], None)
            .unwrap()
            .epics
            .remove(0)
    };
    let my_epic = add_epic("Beds", &mine.id);
    let team_epic = add_epic("API", &team_project.id);

    // The command goes where the epic is, which does not hold the other space's projects:
    // front ends must not offer them.
    for (epic, other) in [(&my_epic, &team_project), (&team_epic, &mine)] {
        let result = s.execute(
            vec![Command::UpdateEpic {
                id: epic.id.clone(),
                changes: vec![EpicChange::ProjectId(Some(other.id.clone()))],
            }],
            None,
        );
        assert!(
            matches!(
                result,
                Err(Error::NotFound {
                    entity: "project",
                    ..
                })
            ),
            "{}: {result:?}",
            epic.name
        );
    }
    assert_eq!(s.snapshot().unwrap().epics, [my_epic]);
    assert_eq!(s.team_snapshot().unwrap().unwrap().epics, [team_epic]);
}

#[test]
fn sharing_a_project_moves_it_to_the_team() {
    let mut s = spaces();
    let p = add_project(&mut s, "Website", Space::Personal);
    let epic = s
        .execute(
            vec![Command::CreateEpic {
                epic: NewEpic {
                    name: "Launch".into(),
                    project_id: Some(p.id.clone()),
                    ..NewEpic::default()
                },
            }],
            None,
        )
        .unwrap()
        .epics
        .remove(0);
    let tag = s
        .execute(
            vec![Command::CreateTag {
                tag: NewTag {
                    name: "web".into(),
                    ..NewTag::default()
                },
            }],
            None,
        )
        .unwrap()
        .tags
        .remove(0);
    let parent = s
        .execute(
            vec![Command::CreateTask {
                task: NewTask {
                    title: "Landing page".into(),
                    project_id: Some(p.id.clone()),
                    epic_id: Some(epic.id.clone()),
                    today_on: Some("2026-11-21".into()),
                    tag_ids: vec![tag.id.clone()],
                    ..NewTask::default()
                },
            }],
            None,
        )
        .unwrap()
        .tasks
        .remove(0);
    let child = s
        .execute(
            vec![Command::CreateTask {
                task: NewTask {
                    title: "Hero copy".into(),
                    parent_id: Some(parent.id.clone()),
                    ..NewTask::default()
                },
            }],
            None,
        )
        .unwrap()
        .tasks
        .remove(0);
    let start = 1_800_000_000_000;
    s.execute(
        vec![Command::CreateTimeBlock {
            block: NewTimeBlock {
                id: None,
                task_id: parent.id.clone(),
                start_at: start,
                end_at: start + 3_600_000,
                outcome: None,
            },
        }],
        None,
    )
    .unwrap();
    s.execute(
        vec![Command::CreateNote {
            note: NewNote {
                title: "Brief".into(),
                task_id: Some(parent.id.clone()),
                ..NewNote::default()
            },
        }],
        None,
    )
    .unwrap();
    let other = add_task(&mut s, "Groceries", None);

    s.share_project(&p.id).unwrap();

    let mine = s.snapshot().unwrap();
    assert_eq!(titles(&mine), ["Groceries"]);
    assert!(mine.projects.is_empty() && mine.epics.is_empty() && mine.notes.is_empty());
    // The block stays personal and still shows: its task lives on in the team.
    assert_eq!(mine.time_blocks.len(), 1);

    let team = s.team_snapshot().unwrap().unwrap();
    assert_eq!(titles(&team), ["Hero copy", "Landing page"]);
    let moved = team.tasks.iter().find(|t| t.id == parent.id).unwrap();
    assert_eq!(moved.epic_id.as_deref(), Some(epic.id.as_str()));
    assert_eq!(moved.today_on.as_deref(), Some("2026-11-21"));
    assert_eq!(moved.tag_ids.len(), 1);
    assert_eq!(team.tags[0].name, "web");
    let moved_child = team.tasks.iter().find(|t| t.id == child.id).unwrap();
    assert_eq!(moved_child.parent_id.as_deref(), Some(parent.id.as_str()));
    assert_eq!(team.notes.len(), 1);
    assert_eq!(s.space_of(&parent.id).unwrap(), Some(Space::Team));
    assert_eq!(s.space_of(&other.id).unwrap(), Some(Space::Personal));

    // One undo brings it all back to the personal space.
    s.undo().unwrap().expect("undo");
    let mine = s.snapshot().unwrap();
    assert_eq!(titles(&mine), ["Groceries", "Hero copy", "Landing page"]);
    assert!(s.team_snapshot().unwrap().unwrap().tasks.is_empty());
    assert_eq!(s.space_of(&parent.id).unwrap(), Some(Space::Personal));
}

#[test]
fn sharing_a_project_keeps_its_milestones() {
    let mut s = spaces();
    let p = add_project(&mut s, "Website", Space::Personal);
    let task = add_task(&mut s, "Public launch", Some(&p.id));
    s.execute(
        vec![Command::UpdateTask {
            id: task.id.clone(),
            changes: vec![
                TaskChange::Milestone(true),
                TaskChange::DueDate(Some("2027-01-26".into())),
            ],
        }],
        None,
    )
    .unwrap();

    s.share_project(&p.id).unwrap();

    let team = s.team_snapshot().unwrap().unwrap();
    assert!(team.tasks[0].milestone);
    assert_eq!(team.tasks[0].due_date.as_deref(), Some("2027-01-26"));
}

#[test]
fn leaving_the_team_keeps_personal_undo() {
    let mut s = spaces();
    let p = add_project(&mut s, "Platform", Space::Team);
    add_task(&mut s, "Ship", Some(&p.id));
    add_task(&mut s, "Mine", None);
    s.detach_team().expect("a team to leave");
    s.undo().unwrap().expect("the personal task");
    assert!(s.snapshot().unwrap().tasks.is_empty());
    assert_eq!(s.undo().unwrap(), None, "the team's part is forgotten");
}

#[test]
fn migration_keeps_rows_and_drops_task_keys() {
    // A personal row naming a task that is not in this database is accepted now.
    let mut store = Store::open_in_memory().unwrap();
    let mut linked = std::collections::HashSet::new();
    let foreign = new_id();
    linked.insert(foreign.clone());
    let start = 1_800_000_000_000;
    store
        .execute_linked(
            vec![Command::CreateTimeBlock {
                block: NewTimeBlock {
                    id: None,
                    task_id: foreign.clone(),
                    start_at: start,
                    end_at: start + 60_000,
                    outcome: None,
                },
            }],
            linked,
        )
        .unwrap();
    // Without the team listing it, the same block is refused.
    let err = store.execute(Command::CreateTimeBlock {
        block: NewTimeBlock {
            id: None,
            task_id: foreign,
            start_at: start,
            end_at: start + 60_000,
            outcome: None,
        },
    });
    assert!(err.is_err());
    // Notes still search after their table was rebuilt.
    store
        .execute(Command::CreateNote {
            note: NewNote {
                title: "Quarterly plan".into(),
                ..NewNote::default()
            },
        })
        .unwrap();
    assert_eq!(store.search_notes("quarterly", 5).unwrap().len(), 1);
}

#[test]
fn a_team_attachment_takes_its_file_along() {
    let dir = std::env::temp_dir().join(format!("tm-spaces-{}", new_id()));
    let mut s = Spaces::new(
        Store::open_in_memory()
            .unwrap()
            .with_files(dir.join("personal")),
    );
    s.attach_team(
        Store::open_in_memory()
            .unwrap()
            .with_files(dir.join("team")),
    );
    let p = add_project(&mut s, "Platform", Space::Team);
    let task = add_task(&mut s, "Spec", Some(&p.id));
    // The desktop stores a picked file in the personal folder, then attaches it.
    let stored = s.personal().files().unwrap().put_bytes(b"spec").unwrap();
    s.execute(
        vec![Command::CreateAttachment {
            attachment: NewAttachment {
                id: None,
                task_id: Some(task.id),
                meeting_id: None,
                note_id: None,
                board_id: None,
                hash: stored.hash.clone(),
                name: "spec.txt".into(),
                mime: None,
                size: 4,
            },
        }],
        None,
    )
    .unwrap();
    assert!(s.team().unwrap().files().unwrap().contains(&stored.hash));
    assert_eq!(s.team_snapshot().unwrap().unwrap().attachments.len(), 1);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn changes_say_which_rows_are_the_teams() {
    let mut s = spaces();
    let p = add_project(&mut s, "Platform", Space::Team);
    let changes = s
        .execute(
            vec![
                Command::CreateTask {
                    task: NewTask {
                        title: "Team".into(),
                        project_id: Some(p.id.clone()),
                        ..NewTask::default()
                    },
                },
                Command::CreateTask {
                    task: NewTask {
                        title: "Mine".into(),
                        ..NewTask::default()
                    },
                },
            ],
            None,
        )
        .unwrap();
    let team = changes.tasks.iter().find(|t| t.title == "Team").unwrap();
    let mine = changes.tasks.iter().find(|t| t.title == "Mine").unwrap();
    assert!(changes.team_ids.contains(&team.id));
    assert!(!changes.team_ids.contains(&mine.id));
    // Undoing it reports the same.
    let undone = s.undo().unwrap().unwrap();
    assert!(undone.team_ids.contains(&team.id));
    assert!(!undone.team_ids.contains(&mine.id));
}

#[test]
fn a_tag_made_for_a_team_task_is_the_teams() {
    let mut s = spaces();
    let p = add_project(&mut s, "Platform", Space::Team);
    let task = add_task(&mut s, "Ship", Some(&p.id));
    let tag_id = new_id();
    s.execute(
        vec![
            Command::CreateTag {
                tag: NewTag {
                    id: Some(tag_id.clone()),
                    name: "backend".into(),
                    color: None,
                },
            },
            Command::TagTask {
                task_id: task.id.clone(),
                tag_id: tag_id.clone(),
            },
        ],
        None,
    )
    .unwrap();
    assert_eq!(s.space_of(&tag_id).unwrap(), Some(Space::Team));
    assert_eq!(s.team().unwrap().task(&task.id).unwrap().tag_ids, [tag_id]);
}

#[test]
fn a_folder_inside_another_lives_in_its_space() {
    let mut s = spaces();
    let add = |s: &mut Spaces, name: &str, parent: Option<&Id>, space| {
        let folder = NewNoteFolder {
            name: name.into(),
            parent_id: parent.cloned(),
            ..NewNoteFolder::default()
        };
        s.execute(vec![Command::CreateNoteFolder { folder }], space)
            .unwrap()
            .note_folders
            .remove(0)
    };
    let team = add(&mut s, "Team", None, Some(Space::Team));
    let inside = add(&mut s, "Inside", Some(&team.id), Some(Space::Personal));
    let mine = add(&mut s, "Mine", None, Some(Space::Personal));
    let names =
        |snap: Snapshot| -> Vec<String> { snap.note_folders.into_iter().map(|f| f.name).collect() };
    let team_names = names(s.team_snapshot().unwrap().unwrap());
    assert!(team_names.contains(&inside.name), "{team_names:?}");
    assert!(!team_names.contains(&mine.name), "{team_names:?}");
    // A personal folder cannot move into a team one.
    let moved = s.execute(
        vec![Command::UpdateNoteFolder {
            id: mine.id,
            changes: vec![NoteFolderChange::ParentId(Some(team.id))],
        }],
        None,
    );
    assert!(moved.is_err());
}

// ---------------------------------------------------------------------------------------
// Boards (ADR 043)

fn add_board(s: &mut Spaces, board: NewBoard, space: Space) -> Board {
    s.execute(vec![Command::CreateBoard { board }], Some(space))
        .unwrap()
        .boards
        .remove(0)
}

fn card(kind: ElementKind, ref_id: &str) -> NewBoardElement {
    NewBoardElement {
        ref_id: Some(ref_id.into()),
        ..NewBoardElement::new(kind, 0.0, 0.0, 200.0, 80.0)
    }
}

fn add_elements(board: &Board, elements: Vec<NewBoardElement>) -> Vec<Command> {
    vec![Command::AddBoardElements {
        board_id: board.id.clone(),
        elements,
    }]
}

#[test]
fn a_board_and_what_is_on_it_live_in_one_space() {
    let mut s = spaces();
    let mine = add_board(&mut s, NewBoard::default(), Space::Personal);
    let changes = s
        .execute(
            vec![Command::CreateBoard {
                board: NewBoard {
                    title: "Sprint".into(),
                    ..NewBoard::default()
                },
            }],
            Some(Space::Team),
        )
        .unwrap();
    let ours = changes.boards[0].clone();
    assert_eq!(changes.team_ids, std::slice::from_ref(&ours.id));
    assert_eq!(s.space_of(&mine.id).unwrap(), Some(Space::Personal));
    assert_eq!(s.space_of(&ours.id).unwrap(), Some(Space::Team));
    assert_eq!(s.snapshot().unwrap().boards, std::slice::from_ref(&mine));
    assert_eq!(
        s.team_snapshot().unwrap().unwrap().boards,
        std::slice::from_ref(&ours)
    );

    // Elements follow their board, whatever space the front end names.
    let sticky = |text: &str| NewBoardElement {
        id: Some(new_id()),
        text: Some(text.into()),
        ..NewBoardElement::new(ElementKind::Sticky, 0.0, 0.0, 10.0, 10.0)
    };
    s.execute(add_elements(&ours, vec![sticky("shared idea")]), None)
        .unwrap();
    s.execute(
        add_elements(&mine, vec![sticky("private idea")]),
        Some(Space::Team),
    )
    .unwrap();
    let on = |s: &Spaces, b: &Board| s.board_elements(&b.id).unwrap().elements;
    assert_eq!(on(&s, &ours).len(), 1);
    assert_eq!(
        s.team()
            .unwrap()
            .board_elements(&ours.id)
            .unwrap()
            .elements
            .len(),
        1
    );
    assert!(s.personal().board_elements(&ours.id).is_err());
    assert_eq!(on(&s, &mine)[0].text.as_deref(), Some("private idea"));

    let e = on(&s, &ours)[0].clone();
    let head = s.board_elements(&ours.id).unwrap().head;
    s.execute(
        vec![Command::UpdateBoardElements {
            board_id: ours.id.clone(),
            updates: vec![BoardElementUpdate {
                id: e.id.clone(),
                changes: vec![ElementChange::X(5.0)],
            }],
        }],
        None,
    )
    .unwrap();
    assert_eq!(
        s.board_changes(&ours.id, head).unwrap().elements[0].x,
        5.0,
        "counted in the team's own log"
    );
    let hits = s.search_boards("idea", 10).unwrap();
    let found: Vec<&Id> = hits.iter().map(|h| &h.board_id).collect();
    assert_eq!(found, [&mine.id, &ours.id], "personal boards first");

    s.execute(
        vec![Command::DeleteBoardElements {
            board_id: ours.id.clone(),
            ids: vec![e.id],
        }],
        None,
    )
    .unwrap();
    assert!(on(&s, &ours).is_empty());
    s.undo().unwrap().unwrap();
    assert_eq!(on(&s, &ours).len(), 1);
}

#[test]
fn a_board_follows_its_folder_and_takes_its_new_elements_along() {
    let mut s = spaces();
    let folder = s
        .execute(
            vec![Command::CreateBoardFolder {
                folder: NewBoardFolder {
                    name: "Team boards".into(),
                    ..NewBoardFolder::default()
                },
            }],
            Some(Space::Team),
        )
        .unwrap()
        .board_folders
        .remove(0);
    let id = new_id();
    // The board goes to the folder's space, and the elements of the same batch with it.
    s.execute(
        vec![
            Command::CreateBoard {
                board: NewBoard {
                    id: Some(id.clone()),
                    folder_id: Some(folder.id.clone()),
                    ..NewBoard::default()
                },
            },
            Command::AddBoardElements {
                board_id: id.clone(),
                elements: vec![NewBoardElement::new(
                    ElementKind::Frame,
                    0.0,
                    0.0,
                    10.0,
                    10.0,
                )],
            },
        ],
        None,
    )
    .unwrap();
    assert_eq!(s.space_of(&id).unwrap(), Some(Space::Team));
    assert_eq!(s.board_elements(&id).unwrap().elements.len(), 1);
    // A folder inside it is the team's too.
    let inner = s
        .execute(
            vec![Command::CreateBoardFolder {
                folder: NewBoardFolder {
                    name: "Inner".into(),
                    parent_id: Some(folder.id.clone()),
                    ..NewBoardFolder::default()
                },
            }],
            None,
        )
        .unwrap();
    assert_eq!(inner.team_ids, [inner.board_folders[0].id.clone()]);
    // A personal board cannot move into a team folder.
    let mine = add_board(&mut s, NewBoard::default(), Space::Personal);
    assert!(
        s.execute(
            vec![Command::UpdateBoard {
                id: mine.id,
                changes: vec![BoardChange::FolderId(Some(folder.id))],
            }],
            None,
        )
        .is_err()
    );
}

#[test]
fn a_personal_board_may_point_at_team_rows_and_never_the_reverse() {
    let mut s = spaces();
    let platform = add_project(&mut s, "Platform", Space::Team);
    let garden = add_project(&mut s, "Garden", Space::Personal);
    let shared = add_task(&mut s, "Ship", Some(&platform.id));
    let private = add_task(&mut s, "Plant", Some(&garden.id));
    let mut note = |space| {
        s.execute(
            vec![Command::CreateNote {
                note: NewNote {
                    title: "Note".into(),
                    ..NewNote::default()
                },
            }],
            Some(space),
        )
        .unwrap()
        .notes
        .remove(0)
        .id
    };
    let (shared_note, private_note) = (note(Space::Team), note(Space::Personal));

    let mine = add_board(
        &mut s,
        NewBoard {
            owner: Some(BoardOwner::Project(platform.id.clone())),
            ..NewBoard::default()
        },
        Space::Personal,
    );
    assert_eq!(mine.project_id.as_ref(), Some(&platform.id));
    for owner in [
        BoardOwner::Task(shared.id.clone()),
        BoardOwner::Project(garden.id.clone()),
    ] {
        s.execute(
            vec![Command::UpdateBoard {
                id: mine.id.clone(),
                changes: vec![BoardChange::Owner(Some(owner))],
            }],
            None,
        )
        .unwrap();
    }
    let sticky = NewBoardElement {
        id: Some(new_id()),
        ..NewBoardElement::new(ElementKind::Sticky, 0.0, 0.0, 10.0, 10.0)
    };
    let sticky_id = sticky.id.clone().unwrap();
    s.execute(
        add_elements(
            &mine,
            vec![
                card(ElementKind::Task, &shared.id),
                card(ElementKind::Task, &private.id),
                card(ElementKind::Note, &shared_note),
                card(ElementKind::Note, &private_note),
                sticky,
            ],
        ),
        None,
    )
    .unwrap();
    // Also when an element becomes a card.
    s.execute(
        vec![Command::UpdateBoardElements {
            board_id: mine.id.clone(),
            updates: vec![BoardElementUpdate {
                id: sticky_id,
                changes: vec![
                    ElementChange::Kind(ElementKind::Task),
                    ElementChange::RefId(shared.id.clone()),
                ],
            }],
        }],
        None,
    )
    .unwrap();
    assert!(
        s.execute(
            add_elements(&mine, vec![card(ElementKind::Task, &new_id())]),
            None
        )
        .is_err(),
        "no space has it"
    );

    let ours = add_board(&mut s, NewBoard::default(), Space::Team);
    s.execute(
        add_elements(&ours, vec![card(ElementKind::Task, &shared.id)]),
        None,
    )
    .unwrap();
    for e in [
        card(ElementKind::Task, &private.id),
        card(ElementKind::Note, &private_note),
    ] {
        assert!(s.execute(add_elements(&ours, vec![e]), None).is_err());
    }
    for owner in [BoardOwner::Project(garden.id), BoardOwner::Task(private.id)] {
        assert!(
            s.execute(
                vec![Command::UpdateBoard {
                    id: ours.id.clone(),
                    changes: vec![BoardChange::Owner(Some(owner))],
                }],
                None,
            )
            .is_err()
        );
    }
}

#[test]
fn stickies_of_a_personal_board_become_team_tasks_in_one_step() {
    let mut s = spaces();
    let platform = add_project(&mut s, "Platform", Space::Team);
    let mine = add_board(&mut s, NewBoard::default(), Space::Personal);
    let sticky = NewBoardElement {
        id: Some(new_id()),
        text: Some("Ship it".into()),
        ..NewBoardElement::new(ElementKind::Sticky, 0.0, 0.0, 10.0, 10.0)
    };
    let id = sticky.id.clone().unwrap();
    s.execute(add_elements(&mine, vec![sticky]), None).unwrap();
    let task_id = new_id();
    s.execute(
        vec![
            Command::CreateTask {
                task: NewTask {
                    id: Some(task_id.clone()),
                    title: "Ship it".into(),
                    project_id: Some(platform.id.clone()),
                    ..NewTask::default()
                },
            },
            Command::UpdateBoardElements {
                board_id: mine.id.clone(),
                updates: vec![BoardElementUpdate {
                    id,
                    changes: vec![
                        ElementChange::Kind(ElementKind::Task),
                        ElementChange::RefId(task_id.clone()),
                    ],
                }],
            },
        ],
        None,
    )
    .unwrap();
    assert_eq!(s.space_of(&task_id).unwrap(), Some(Space::Team));
    let showing = s.boards_showing(&task_id).unwrap();
    assert_eq!(showing.len(), 1);
    assert_eq!(showing[0].board_id, mine.id);

    // One undo takes back both.
    s.undo().unwrap();
    let e = s.board_elements(&mine.id).unwrap().elements.remove(0);
    assert_eq!(
        (e.kind, e.text.as_deref()),
        (ElementKind::Sticky, Some("Ship it"))
    );
    assert!(s.team_snapshot().unwrap().unwrap().tasks.is_empty());
}

#[test]
fn a_personal_board_keeps_an_owner_that_was_shared_to_the_team() {
    let mut s = spaces();
    let project = add_project(&mut s, "Platform", Space::Personal);
    add_task(&mut s, "Ship", Some(&project.id));
    s.share_project(&project.id).unwrap();
    // The project's old copy is deleted here under the same id; the board owns the team's.
    let board = add_board(
        &mut s,
        NewBoard {
            owner: Some(BoardOwner::Project(project.id.clone())),
            ..NewBoard::default()
        },
        Space::Personal,
    );
    // Any pull runs the repairs.
    let mut elsewhere = Store::open_in_memory().unwrap();
    elsewhere
        .execute(Command::CreateTag {
            tag: NewTag {
                name: "x".into(),
                ..NewTag::default()
            },
        })
        .unwrap();
    let ops = elsewhere.outbox(10).unwrap().ops;
    let merged = s.personal_mut().apply_remote(ops, None).unwrap();
    assert_eq!(merged.repairs, 0);
    let kept = s.snapshot().unwrap().boards.remove(0);
    assert_eq!((kept.id, kept.project_id), (board.id, Some(project.id)));
}

#[test]
fn a_team_boards_image_content_goes_to_the_team() {
    let dir = std::env::temp_dir().join(format!("tm-board-spaces-{}", new_id()));
    let mut s = Spaces::new(
        Store::open_in_memory()
            .unwrap()
            .with_files(dir.join("mine")),
    );
    s.attach_team(
        Store::open_in_memory()
            .unwrap()
            .with_files(dir.join("team")),
    );
    let ours = add_board(&mut s, NewBoard::default(), Space::Team);
    let stored = s.personal().files().unwrap().put_bytes(b"png").unwrap();
    let id = new_id();
    s.execute(
        vec![
            Command::CreateAttachment {
                attachment: NewAttachment {
                    id: Some(id.clone()),
                    task_id: None,
                    meeting_id: None,
                    note_id: None,
                    board_id: Some(ours.id.clone()),
                    hash: stored.hash.clone(),
                    name: "a.png".into(),
                    mime: None,
                    size: stored.size,
                },
            },
            Command::AddBoardElements {
                board_id: ours.id.clone(),
                elements: vec![card(ElementKind::Image, &id)],
            },
        ],
        None,
    )
    .unwrap();
    let team = s.team().unwrap();
    assert!(team.files().unwrap().contains(&stored.hash));
    assert_eq!(team.snapshot().unwrap().attachments[0].id, id);
    let _ = std::fs::remove_dir_all(dir);
}

// ---------------------------------------------------------------------------------------
// Sharing boards (ADR 043, W5)

fn sticky(text: &str) -> NewBoardElement {
    NewBoardElement {
        id: Some(new_id()),
        text: Some(text.into()),
        ..NewBoardElement::new(ElementKind::Sticky, 0.0, 0.0, 10.0, 10.0)
    }
}

fn add_note(s: &mut Spaces, title: &str, task_id: Option<&str>, space: Space) -> Note {
    let note = NewNote {
        title: title.into(),
        task_id: task_id.map(Into::into),
        ..NewNote::default()
    };
    s.execute(vec![Command::CreateNote { note }], Some(space))
        .unwrap()
        .notes
        .remove(0)
}

fn with_files() -> Spaces {
    let dir = std::env::temp_dir().join(format!("tm-share-board-{}", new_id()));
    let store = |name: &str| Store::open_in_memory().unwrap().with_files(dir.join(name));
    let mut s = Spaces::new(store("mine"));
    s.attach_team(as_member(store("team")));
    s
}

#[test]
fn sharing_a_board_moves_what_is_on_it() {
    let mut s = with_files();
    let garden = add_project(&mut s, "Garden", Space::Personal);
    let platform = add_project(&mut s, "Platform", Space::Team);
    let private = add_task(&mut s, "Plant", Some(&garden.id));
    let shared = add_task(&mut s, "Ship", Some(&platform.id));
    let note = add_note(&mut s, "Diary", None, Space::Personal);
    let folder = s
        .execute(
            vec![Command::CreateBoardFolder {
                folder: NewBoardFolder {
                    name: "Mine".into(),
                    ..NewBoardFolder::default()
                },
            }],
            None,
        )
        .unwrap()
        .board_folders
        .remove(0);
    let board = add_board(
        &mut s,
        NewBoard {
            title: "Plans".into(),
            folder_id: Some(folder.id),
            owner: Some(BoardOwner::Project(garden.id.clone())),
            background: Some(BoardBackground::Grid),
            ..NewBoard::default()
        },
        Space::Personal,
    );
    let stored = s.personal().files().unwrap().put_bytes(b"png").unwrap();
    let image = new_id();
    s.execute(
        vec![Command::CreateAttachment {
            attachment: NewAttachment {
                id: Some(image.clone()),
                task_id: None,
                meeting_id: None,
                note_id: None,
                board_id: Some(board.id.clone()),
                hash: stored.hash.clone(),
                name: "a.png".into(),
                mime: Some("image/png".into()),
                size: 3,
            },
        }],
        None,
    )
    .unwrap();
    let frame = NewBoardElement {
        id: Some(new_id()),
        rank: Some("a0".into()),
        ..NewBoardElement::new(ElementKind::Frame, 0.0, 0.0, 500.0, 500.0)
    };
    let idea = NewBoardElement {
        rank: Some("a1".into()),
        frame_id: frame.id.clone(),
        fill_color: Some("pink".into()),
        rotation: 0.5,
        locked: true,
        ..sticky("idea")
    };
    let plant = NewBoardElement {
        id: Some(new_id()),
        ..card(ElementKind::Task, &private.id)
    };
    // Below everything, and written before what it joins.
    let connector = NewBoardElement {
        id: Some(new_id()),
        rank: Some("Zz".into()),
        from: Some(ConnectorEnd {
            id: idea.id.clone().unwrap(),
            anchor: Anchor::Right,
        }),
        to: Some(ConnectorEnd {
            id: plant.id.clone().unwrap(),
            anchor: Anchor::Left,
        }),
        ..NewBoardElement::new(ElementKind::Connector, 0.0, 0.0, 10.0, 10.0)
    };
    let elements = vec![
        connector.clone(),
        idea.clone(),
        frame.clone(),
        plant.clone(),
        card(ElementKind::Task, &shared.id),
        card(ElementKind::Note, &note.id),
        card(ElementKind::Image, &image),
    ];
    s.execute(add_elements(&board, elements), None).unwrap();
    let before = s.board_elements(&board.id).unwrap().elements;

    let changes = s.share_board(&board.id, &[]).unwrap();
    assert!(changes.team_ids.contains(&board.id));
    assert_eq!(s.space_of(&board.id).unwrap(), Some(Space::Team));
    let mine = s.snapshot().unwrap();
    assert!(mine.boards.is_empty());
    assert!(
        mine.attachments.is_empty(),
        "the image is the team's, under the same id"
    );
    let team = s.team_snapshot().unwrap().unwrap();
    let moved = &team.boards[0];
    assert_eq!(
        (moved.title.as_str(), moved.background),
        ("Plans", BoardBackground::Grid)
    );
    assert_eq!(
        (&moved.folder_id, &moved.project_id),
        (&None, &None),
        "a team board points at the team's rows only"
    );
    assert_eq!(team.attachments[0].id, image);
    assert!(s.team().unwrap().files().unwrap().contains(&stored.hash));
    // The tasks and notes themselves stay.
    assert_eq!(titles(&mine), ["Plant"]);
    assert_eq!(mine.notes.len(), 1);

    let after = s.board_elements(&board.id).unwrap().elements;
    let ids = |list: &[BoardElement]| list.iter().map(|e| e.id.clone()).collect::<Vec<_>>();
    assert_eq!(ids(&after), ids(&before), "same elements, same order");
    let find = |id: &Option<Id>| after.iter().find(|e| Some(&e.id) == id.as_ref()).unwrap();
    let kept = find(&idea.id);
    assert_eq!(kept.frame_id, frame.id);
    assert_eq!(
        (kept.fill_color.as_deref(), kept.rotation, kept.locked),
        (Some("pink"), 0.5, true)
    );
    let line = find(&connector.id);
    assert_eq!((&line.from_id, &line.to_id), (&idea.id, &plant.id));
    let was_card = find(&plant.id);
    assert_eq!(
        (was_card.kind, was_card.text.as_deref(), &was_card.ref_id),
        (ElementKind::Sticky, Some("Plant"), &None)
    );
    assert!(
        after
            .iter()
            .any(|e| e.kind == ElementKind::Sticky && e.text.as_deref() == Some("Diary"))
    );
    assert!(
        after
            .iter()
            .any(|e| e.kind == ElementKind::Task && e.ref_id.as_ref() == Some(&shared.id)),
        "a card of a team task stays one"
    );

    // One undo brings it back whole, cards included.
    s.undo().unwrap().expect("undo");
    assert_eq!(s.space_of(&board.id).unwrap(), Some(Space::Personal));
    assert!(s.team_snapshot().unwrap().unwrap().boards.is_empty());
    assert_eq!(s.snapshot().unwrap().boards[0].project_id, Some(garden.id));
    assert_eq!(s.board_elements(&board.id).unwrap().elements, before);
}

#[test]
fn a_board_taken_back_can_be_shared_again() {
    let mut s = spaces();
    let board = add_board(&mut s, NewBoard::default(), Space::Personal);
    let (a, b) = (
        NewBoardElement {
            fill_color: Some("pink".into()),
            rotation: 1.0,
            locked: true,
            ..sticky("a")
        },
        sticky("b"),
    );
    let a_id = a.id.clone().unwrap();
    s.execute(add_elements(&board, vec![a, b.clone()]), None)
        .unwrap();
    s.share_board(&board.id, &[]).unwrap();
    s.undo().unwrap().expect("undo");

    // Changed meanwhile: what the team had of it is replaced, left-out fields included.
    s.execute(
        vec![
            Command::UpdateBoardElements {
                board_id: board.id.clone(),
                updates: vec![BoardElementUpdate {
                    id: a_id.clone(),
                    changes: vec![
                        ElementChange::FillColor(None),
                        ElementChange::Rotation(0.0),
                        ElementChange::Locked(false),
                    ],
                }],
            },
            Command::DeleteBoardElements {
                board_id: board.id.clone(),
                ids: vec![b.id.unwrap()],
            },
        ],
        None,
    )
    .unwrap();
    s.share_board(&board.id, &[]).unwrap();
    let on = s.board_elements(&board.id).unwrap().elements;
    assert_eq!(on.len(), 1, "what was deleted since stays deleted");
    assert_eq!(
        (&on[0].id, &on[0].fill_color, on[0].rotation, on[0].locked),
        (&a_id, &None, 0.0, false)
    );
    assert_eq!(s.space_of(&board.id).unwrap(), Some(Space::Team));

    // A device that follows the team's log gets there too.
    let mut other = Store::open_in_memory().unwrap();
    let ops = s.team().unwrap().ops_after(0, 1000).unwrap().ops;
    other.apply_remote(ops, None).unwrap();
    assert_eq!(other.board_elements(&board.id).unwrap().elements, on);

    s.undo().unwrap().expect("undo");
    assert_eq!(s.space_of(&board.id).unwrap(), Some(Space::Personal));
    s.redo().unwrap().expect("redo");
    assert_eq!(s.board_elements(&board.id).unwrap().elements.len(), 1);
}

#[test]
fn a_board_is_shared_again_after_a_teammate_worked_on_it() {
    let mut s = spaces();
    let board = add_board(&mut s, NewBoard::default(), Space::Personal);
    let a = sticky("a");
    let id = a.id.clone().unwrap();
    s.execute(add_elements(&board, vec![a]), None).unwrap();
    s.share_board(&board.id, &[]).unwrap();
    let mut bob = as_member(Store::open_in_memory().unwrap());
    let ops = s.team().unwrap().ops_after(0, 1000).unwrap().ops;
    bob.apply_remote(ops, None).unwrap();
    bob.execute(Command::DeleteBoardElements {
        board_id: board.id.clone(),
        ids: vec![id.clone()],
    })
    .unwrap();
    bob.undo().unwrap().unwrap();
    let ops = bob.outbox(100).unwrap().ops;
    s.team_mut().unwrap().apply_remote(ops, None).unwrap();

    s.undo().unwrap().expect("undo");
    s.share_board(&board.id, &[]).unwrap();
    let on = s.board_elements(&board.id).unwrap().elements;
    assert_eq!(on.len(), 1);
    assert_eq!((&on[0].id, on[0].text.as_deref()), (&id, Some("a")));
}

#[test]
fn a_project_taken_back_can_be_shared_again() {
    let mut s = spaces();
    let p = add_project(&mut s, "Site", Space::Personal);
    let task = add_task(&mut s, "Copy", Some(&p.id));
    s.share_project(&p.id).unwrap();
    s.undo().unwrap().expect("undo");
    s.share_project(&p.id).unwrap();
    assert_eq!(s.space_of(&task.id).unwrap(), Some(Space::Team));
    assert_eq!(titles(&s.team_snapshot().unwrap().unwrap()), ["Copy"]);
}

#[test]
fn a_board_takes_the_projects_of_its_cards_along() {
    let mut s = spaces();
    let garden = add_project(&mut s, "Garden", Space::Personal);
    let house = add_project(&mut s, "House", Space::Personal);
    let plant = add_task(&mut s, "Plant", Some(&garden.id));
    let paint = add_task(&mut s, "Paint", Some(&house.id));
    let seeds = add_note(&mut s, "Seeds", Some(&plant.id), Space::Personal);
    let board = add_board(
        &mut s,
        NewBoard {
            owner: Some(BoardOwner::Task(plant.id.clone())),
            ..NewBoard::default()
        },
        Space::Personal,
    );
    s.execute(
        add_elements(
            &board,
            vec![
                card(ElementKind::Task, &plant.id),
                card(ElementKind::Task, &paint.id),
                card(ElementKind::Note, &seeds.id),
            ],
        ),
        None,
    )
    .unwrap();
    s.share_board(&board.id, std::slice::from_ref(&garden.id))
        .unwrap();
    let team = s.team_snapshot().unwrap().unwrap();
    assert_eq!(titles(&team), ["Plant"]);
    assert_eq!(team.boards[0].task_id.as_ref(), Some(&plant.id));
    let kinds: Vec<_> = s
        .board_elements(&board.id)
        .unwrap()
        .elements
        .into_iter()
        .map(|e| (e.kind, e.ref_id))
        .collect();
    assert_eq!(
        kinds,
        [
            (ElementKind::Task, Some(plant.id)),
            (ElementKind::Sticky, None),
            (ElementKind::Note, Some(seeds.id)),
        ]
    );
    assert_eq!(titles(&s.snapshot().unwrap()), ["Paint"]);
}

#[test]
fn a_shared_project_takes_its_boards_along() {
    let mut s = spaces();
    let p = add_project(&mut s, "Site", Space::Personal);
    let task = add_task(&mut s, "Copy", Some(&p.id));
    let epic = s
        .execute(
            vec![Command::CreateEpic {
                epic: NewEpic {
                    name: "Launch".into(),
                    project_id: Some(p.id.clone()),
                    ..NewEpic::default()
                },
            }],
            None,
        )
        .unwrap()
        .epics
        .remove(0);
    let mut owned = Vec::new();
    for owner in [
        BoardOwner::Project(p.id.clone()),
        BoardOwner::Epic(epic.id.clone()),
        BoardOwner::Task(task.id.clone()),
    ] {
        let board = add_board(
            &mut s,
            NewBoard {
                owner: Some(owner),
                ..NewBoard::default()
            },
            Space::Personal,
        );
        s.execute(add_elements(&board, vec![sticky("x")]), None)
            .unwrap();
        owned.push(board);
    }
    let mine = add_board(&mut s, NewBoard::default(), Space::Personal);
    // Another personal board keeps its card: a personal board may show the team's tasks.
    s.execute(
        add_elements(&mine, vec![card(ElementKind::Task, &task.id)]),
        None,
    )
    .unwrap();

    s.share_project(&p.id).unwrap();
    let team = s.team_snapshot().unwrap().unwrap();
    assert_eq!(team.boards.len(), 3);
    for board in &owned {
        let moved = team.boards.iter().find(|b| b.id == board.id).unwrap();
        assert_eq!(
            (&moved.project_id, &moved.epic_id, &moved.task_id),
            (&board.project_id, &board.epic_id, &board.task_id)
        );
        assert_eq!(s.board_elements(&board.id).unwrap().elements.len(), 1);
    }
    assert_eq!(s.snapshot().unwrap().boards, std::slice::from_ref(&mine));
    let content = s.board_elements(&mine.id).unwrap();
    assert_eq!(content.elements[0].ref_id.as_ref(), Some(&task.id));
    assert!(content.unknown_refs.is_empty());

    s.undo().unwrap().expect("undo");
    let back = s.snapshot().unwrap().boards;
    assert_eq!(back.len(), 4);
    for board in &owned {
        let b = back.iter().find(|b| b.id == board.id).unwrap();
        assert_eq!(b.project_id, board.project_id);
        assert_eq!(b.task_id, board.task_id);
    }
}

#[test]
fn only_a_personal_board_is_shared() {
    let mut s = spaces();
    let ours = add_board(&mut s, NewBoard::default(), Space::Team);
    let mine = add_board(&mut s, NewBoard::default(), Space::Personal);
    let platform = add_project(&mut s, "Platform", Space::Team);
    assert!(s.share_board(&ours.id, &[]).is_err());
    assert!(s.share_board(&new_id(), &[]).is_err());
    assert!(s.share_board(&mine.id, &[platform.id]).is_err());
    assert_eq!(s.space_of(&mine.id).unwrap(), Some(Space::Personal));
    let mut alone = Spaces::new(Store::open_in_memory().unwrap());
    let board = add_board(&mut alone, NewBoard::default(), Space::Personal);
    assert!(alone.share_board(&board.id, &[]).is_err(), "no team");
}

#[test]
fn a_card_without_a_row_is_told_from_a_deleted_one() {
    let mut s = spaces();
    let platform = add_project(&mut s, "Platform", Space::Team);
    let shared = add_task(&mut s, "Ship", Some(&platform.id));
    let gone = add_task(&mut s, "Old", Some(&platform.id));
    let mine = add_board(&mut s, NewBoard::default(), Space::Personal);
    s.execute(
        add_elements(
            &mine,
            vec![
                card(ElementKind::Task, &shared.id),
                card(ElementKind::Task, &gone.id),
            ],
        ),
        None,
    )
    .unwrap();
    s.execute(
        vec![Command::DeleteTask {
            id: gone.id.clone(),
        }],
        None,
    )
    .unwrap();
    let content = s.board_elements(&mine.id).unwrap();
    assert!(content.unknown_refs.is_empty(), "deleted, but known");

    // Out of the team, its tasks have no row here at all.
    s.detach_team();
    let mut both = vec![shared.id, gone.id];
    both.sort();
    let content = s.board_elements(&mine.id).unwrap();
    assert_eq!(content.unknown_refs, both);
    assert_eq!(
        s.board_changes(&mine.id, content.head)
            .unwrap()
            .unknown_refs,
        both,
        "of the whole board, also when nothing changed"
    );
}

#[test]
fn undo_takes_back_what_was_added_to_a_team_board() {
    let mut s = spaces();
    let board = add_board(&mut s, NewBoard::default(), Space::Team);
    let (a, b) = (sticky("a"), sticky("b"));
    let (a_id, b_id) = (a.id.clone().unwrap(), b.id.clone().unwrap());
    s.execute(add_elements(&board, vec![a, b]), None).unwrap();
    // A teammate deleted one and took it back: it is theirs to keep now.
    let mut bob = as_member(Store::open_in_memory().unwrap());
    let ops = s.team().unwrap().ops_after(0, 1000).unwrap().ops;
    bob.apply_remote(ops, None).unwrap();
    bob.execute(Command::DeleteBoardElements {
        board_id: board.id.clone(),
        ids: vec![b_id.clone()],
    })
    .unwrap();
    bob.undo().unwrap().unwrap();
    let ops = bob.outbox(100).unwrap().ops;
    s.team_mut().unwrap().apply_remote(ops, None).unwrap();

    s.undo().unwrap().expect("undo");
    let left = |s: &Spaces| -> Vec<Id> {
        let on = s.board_elements(&board.id).unwrap().elements;
        on.into_iter().map(|e| e.id).collect()
    };
    assert_eq!(left(&s), std::slice::from_ref(&b_id));
    s.redo().unwrap().expect("redo");
    assert_eq!(left(&s), [a_id, b_id]);
}

#[test]
fn undo_on_a_team_board_leaves_a_teammates_later_edit() {
    let mut s = Spaces::new(Store::open_in_memory().unwrap());
    let mut team = Store::open_in_memory().unwrap();
    team.set_author(Some(new_id()));
    s.attach_team(team);
    let board = add_board(&mut s, NewBoard::default(), Space::Team);
    let (a, b) = (sticky("a"), sticky("b"));
    let (a_id, b_id) = (a.id.clone().unwrap(), b.id.clone().unwrap());
    s.execute(add_elements(&board, vec![a, b]), None).unwrap();
    let mut bob = Store::open_in_memory().unwrap();
    bob.set_author(Some(new_id()));
    let ops = s.team().unwrap().ops_after(0, 1000).unwrap().ops;
    bob.apply_remote(ops, None).unwrap();

    let moved = |id: &Id, x: f64| BoardElementUpdate {
        id: id.clone(),
        changes: vec![ElementChange::X(x)],
    };
    // One gesture moves both; then Bob moves one of them and recolours the other.
    s.execute(
        vec![Command::UpdateBoardElements {
            board_id: board.id.clone(),
            updates: vec![moved(&a_id, 50.0), moved(&b_id, 50.0)],
        }],
        None,
    )
    .unwrap();
    let ops = s.team().unwrap().ops_after(0, 1000).unwrap().ops;
    bob.apply_remote(ops, None).unwrap();
    bob.execute(Command::UpdateBoardElements {
        board_id: board.id.clone(),
        updates: vec![
            moved(&a_id, 90.0),
            BoardElementUpdate {
                id: b_id.clone(),
                changes: vec![ElementChange::FillColor(Some("pink".into()))],
            },
        ],
    })
    .unwrap();
    let ops = bob.outbox(100).unwrap().ops;
    s.team_mut().unwrap().apply_remote(ops, None).unwrap();

    s.undo().unwrap().expect("undo");
    let on = s.board_elements(&board.id).unwrap().elements;
    let find = |id: &Id| on.iter().find(|e| e.id == *id).unwrap();
    assert_eq!(find(&a_id).x, 90.0, "Bob's later move stays");
    assert_eq!(
        (find(&b_id).x, find(&b_id).fill_color.as_deref()),
        (0.0, Some("pink"))
    );
}

#[test]
fn a_board_with_what_a_merge_left_over_is_shared() {
    let mut s = spaces();
    let garden = add_project(&mut s, "Garden", Space::Personal);
    let task = add_task(&mut s, "Plant", Some(&garden.id));
    let board = add_board(&mut s, NewBoard::default(), Space::Personal);
    let idea = sticky("idea");
    let id = idea.id.clone().unwrap();
    s.execute(add_elements(&board, vec![idea]), None).unwrap();
    let mut laptop = Store::open_in_memory().unwrap();
    let ops = s.personal().ops_after(0, 1000).unwrap().ops;
    laptop.apply_remote(ops, None).unwrap();
    let update = |changes| Command::UpdateBoardElements {
        board_id: board.id.clone(),
        updates: vec![BoardElementUpdate {
            id: id.clone(),
            changes,
        }],
    };
    // One device makes it a card, the other writes on it: the merge keeps both.
    s.execute(
        vec![update(vec![
            ElementChange::Kind(ElementKind::Task),
            ElementChange::RefId(task.id.clone()),
        ])],
        None,
    )
    .unwrap();
    laptop
        .execute(update(vec![ElementChange::Text(Some("later".into()))]))
        .unwrap();
    let ops = laptop.outbox(100).unwrap().ops;
    s.personal_mut().apply_remote(ops, None).unwrap();
    let merged = s.board_elements(&board.id).unwrap().elements.remove(0);
    assert_eq!(
        (merged.kind, merged.text.as_deref()),
        (ElementKind::Task, Some("later"))
    );

    s.share_board(&board.id, &[garden.id]).unwrap();
    let e = s.board_elements(&board.id).unwrap().elements.remove(0);
    assert_eq!(
        (e.kind, e.ref_id, e.text),
        (ElementKind::Task, Some(task.id), None)
    );
}

#[test]
fn a_boards_comments_live_and_move_with_it() {
    let mut s = spaces();
    let board = add_board(&mut s, NewBoard::default(), Space::Personal);
    let on = sticky("a");
    let element = on.id.clone().unwrap();
    s.execute(add_elements(&board, vec![on]), None).unwrap();
    let say = |s: &mut Spaces, comment: NewBoardComment| {
        s.execute(vec![Command::CreateBoardComment { comment }], None)
            .unwrap()
            .board_comments
            .remove(0)
    };
    let new = |body: &str| NewBoardComment {
        board_id: board.id.clone(),
        body: body.into(),
        ..NewBoardComment::default()
    };
    let root = say(
        &mut s,
        NewBoardComment {
            element_id: Some(element.clone()),
            x: Some(0.5),
            y: Some(0.5),
            ..new("Why?")
        },
    );
    say(
        &mut s,
        NewBoardComment {
            parent_id: Some(root.id.clone()),
            ..new("Because")
        },
    );
    s.execute(
        vec![Command::UpdateBoardComment {
            id: root.id.clone(),
            changes: vec![BoardCommentChange::Resolved(true)],
        }],
        None,
    )
    .unwrap();
    assert_eq!(root.author_id, None);

    let check = |s: &Spaces, team: bool| {
        let comments = s.board_elements(&board.id).unwrap().comments;
        let bodies: Vec<_> = comments.iter().map(|c| c.body.as_str()).collect();
        assert_eq!(bodies, ["Why?", "Because"]);
        assert_eq!(comments[0].element_id.as_ref(), Some(&element));
        assert_eq!(comments[0].x, Some(0.5));
        assert!(comments[0].resolved_at.is_some());
        assert!(comments.iter().all(|c| c.author_id.is_some() == team));
    };
    s.share_board(&board.id, &[]).unwrap();
    check(&s, true);
    // A reply goes where the board is now.
    let answer = say(
        &mut s,
        NewBoardComment {
            parent_id: Some(root.id.clone()),
            ..new("In the team")
        },
    );
    assert!(answer.author_id.is_some());
    s.undo().unwrap();
    s.undo().unwrap();
    check(&s, false);
    s.share_board(&board.id, &[]).unwrap();
    check(&s, true);
}

#[test]
fn a_template_is_copied_in_its_space() {
    let mut s = spaces();
    let make = |s: &mut Spaces, template: BoardTemplate, space: Space| {
        let board = NewBoard::default();
        s.execute(
            vec![Command::CreateBoardFromTemplate { template, board }],
            Some(space),
        )
        .unwrap()
        .boards
        .remove(0)
    };
    let built_in = BoardTemplate::BuiltIn("week".into());
    let ours = make(&mut s, built_in, Space::Team);
    assert_eq!(s.space_of(&ours.id).unwrap(), Some(Space::Team));
    let copy = make(
        &mut s,
        BoardTemplate::Board(ours.id.clone()),
        Space::Personal,
    );
    assert_eq!(s.space_of(&copy.id).unwrap(), Some(Space::Team));

    // A personal board with a card of a team task keeps the card in its copy.
    let project = add_project(&mut s, "Shared", Space::Team);
    let theirs = add_task(&mut s, "Team task", Some(&project.id));
    let mine = add_board(&mut s, NewBoard::default(), Space::Personal);
    s.execute(
        add_elements(&mine, vec![card(ElementKind::Task, &theirs.id)]),
        None,
    )
    .unwrap();
    let copy = make(
        &mut s,
        BoardTemplate::Board(mine.id.clone()),
        Space::Personal,
    );
    assert_eq!(s.space_of(&copy.id).unwrap(), Some(Space::Personal));
    let copied = s.board_elements(&copy.id).unwrap().elements;
    assert_eq!(copied[0].ref_id.as_ref(), Some(&theirs.id));
}

#[test]
fn a_refused_undo_keeps_both_spaces_histories_in_step() {
    let (mut personal, mut team, mut history) = (
        Store::open_in_memory().unwrap(),
        as_member(Store::open_in_memory().unwrap()),
        SpacesHistory::default(),
    );
    let mut run = |personal: &mut Store, team: &mut Store, commands, space| {
        Spaces::borrowed(personal, Some(team), &mut history)
            .execute(commands, space)
            .unwrap()
    };
    let new_task = |title: &str, project_id: Option<&str>| Command::CreateTask {
        task: NewTask {
            title: title.into(),
            project_id: project_id.map(Into::into),
            ..NewTask::default()
        },
    };
    let a = run(&mut personal, &mut team, vec![new_task("A", None)], None)
        .tasks
        .remove(0);
    let b = run(&mut personal, &mut team, vec![new_task("B", None)], None)
        .tasks
        .remove(0);
    let deps = |id: &str, on: Vec<String>| Command::UpdateTask {
        id: id.into(),
        changes: vec![TaskChange::DependencyIds(on)],
    };
    run(
        &mut personal,
        &mut team,
        vec![deps(&b.id, vec![a.id.clone()])],
        None,
    );
    run(&mut personal, &mut team, vec![new_task("Mine", None)], None);
    let project = NewProject {
        name: "Platform".into(),
        ..NewProject::default()
    };
    let p = run(
        &mut personal,
        &mut team,
        vec![Command::CreateProject { project }],
        Some(Space::Team),
    )
    .projects
    .remove(0);
    run(
        &mut personal,
        &mut team,
        vec![new_task("Ship", Some(&p.id))],
        None,
    );
    // B no longer waits on A; then another device makes A wait on B.
    run(&mut personal, &mut team, vec![deps(&b.id, vec![])], None);
    let mut op = personal.ops_after(0, 1000).unwrap().ops.pop().unwrap();
    let wall: i64 = op.hlc[..13].parse().unwrap();
    op.op_id = new_id();
    op.batch_id = Some(new_id());
    op.device_id = new_id();
    op.hlc = format!("{:013}-00000-other", wall + 1_000);
    op.entity_id = a.id.clone();
    // Stored as a JSON string, as the command writes it.
    let on_b = serde_json::to_string(&[&b.id]).unwrap();
    op.patch = serde_json::json!({ "dependency_ids": on_b })
        .as_object()
        .unwrap()
        .clone();
    personal.apply_remote(vec![op], None).unwrap();

    let mut spaces = Spaces::borrowed(&mut personal, Some(&mut team), &mut history);
    assert!(
        spaces.undo().is_err(),
        "putting B → A back would close a circle"
    );
    let titles_now =
        |s: &Spaces<&mut Store, &mut Store, &mut SpacesHistory>| titles(&s.snapshot().unwrap());
    spaces.undo().unwrap().expect("the team task");
    assert_eq!(titles_now(&spaces), ["A", "B", "Mine"]);
    spaces.undo().unwrap().expect("the team project");
    spaces.undo().unwrap().expect("the personal task");
    assert_eq!(titles_now(&spaces), ["A", "B"]);
}

#[test]
fn a_refused_part_of_a_mixed_action_keeps_the_rest_undoable() {
    let (mut personal, mut team, mut history) = (
        Store::open_in_memory().unwrap(),
        as_member(Store::open_in_memory().unwrap()),
        SpacesHistory::default(),
    );
    let mut run = |personal: &mut Store, team: &mut Store, commands, space| {
        Spaces::borrowed(personal, Some(team), &mut history)
            .execute(commands, space)
            .unwrap()
    };
    let new_task = |title: &str, project_id: Option<&str>| Command::CreateTask {
        task: NewTask {
            title: title.into(),
            project_id: project_id.map(Into::into),
            ..NewTask::default()
        },
    };
    let a = run(&mut personal, &mut team, vec![new_task("A", None)], None)
        .tasks
        .remove(0);
    let b = run(&mut personal, &mut team, vec![new_task("B", None)], None)
        .tasks
        .remove(0);
    let deps = |id: &str, on: Vec<String>| Command::UpdateTask {
        id: id.into(),
        changes: vec![TaskChange::DependencyIds(on)],
    };
    run(
        &mut personal,
        &mut team,
        vec![deps(&b.id, vec![a.id.clone()])],
        None,
    );
    let project = NewProject {
        name: "Platform".into(),
        ..NewProject::default()
    };
    let p = run(
        &mut personal,
        &mut team,
        vec![Command::CreateProject { project }],
        Some(Space::Team),
    )
    .projects
    .remove(0);
    let ship = run(
        &mut personal,
        &mut team,
        vec![new_task("Ship", Some(&p.id))],
        None,
    )
    .tasks
    .remove(0);
    // One action over both spaces: B stops waiting on A, the team task is renamed.
    let rename = Command::UpdateTask {
        id: ship.id.clone(),
        changes: vec![TaskChange::Title("Shipped".into())],
    };
    run(
        &mut personal,
        &mut team,
        vec![deps(&b.id, vec![]), rename],
        None,
    );
    // Another device makes A wait on B: putting B → A back would close a circle.
    let mut op = personal.ops_after(0, 1000).unwrap().ops.pop().unwrap();
    let wall: i64 = op.hlc[..13].parse().unwrap();
    op.op_id = new_id();
    op.batch_id = Some(new_id());
    op.device_id = new_id();
    op.hlc = format!("{:013}-00000-other", wall + 1_000);
    op.entity_id = a.id.clone();
    let on_b = serde_json::to_string(&[&b.id]).unwrap();
    op.patch = serde_json::json!({ "dependency_ids": on_b })
        .as_object()
        .unwrap()
        .clone();
    personal.apply_remote(vec![op], None).unwrap();

    let mut spaces = Spaces::borrowed(&mut personal, Some(&mut team), &mut history);
    let title = |s: &Spaces<&mut Store, &mut Store, &mut SpacesHistory>| {
        s.team().unwrap().task(&ship.id).unwrap().title
    };
    assert!(spaces.undo().is_err());
    assert_eq!(
        title(&spaces),
        "Shipped",
        "nothing of the action half-undone"
    );
    // The team's part is still there to undo, then the team task itself.
    spaces.undo().unwrap().expect("the rename");
    assert_eq!(title(&spaces), "Ship");
    spaces.redo().unwrap().expect("the rename again");
    assert_eq!(title(&spaces), "Shipped");
    // Every step left lines up with its store: undoing them all undoes everything.
    while spaces.undo().unwrap().is_some() {}
    assert!(spaces.team_snapshot().unwrap().unwrap().projects.is_empty());
    assert!(spaces.snapshot().unwrap().tasks.is_empty());
}

#[test]
fn a_refused_team_part_puts_back_the_personal_part() {
    let (mut personal, mut team, mut history) = (
        Store::open_in_memory().unwrap(),
        as_member(Store::open_in_memory().unwrap()),
        SpacesHistory::default(),
    );
    let mut run = |personal: &mut Store, team: &mut Store, commands, space| {
        Spaces::borrowed(personal, Some(team), &mut history)
            .execute(commands, space)
            .unwrap()
    };
    let new_task = |title: &str, project_id: Option<&str>| Command::CreateTask {
        task: NewTask {
            title: title.into(),
            project_id: project_id.map(Into::into),
            ..NewTask::default()
        },
    };
    let project = NewProject {
        name: "Platform".into(),
        ..NewProject::default()
    };
    let p = run(
        &mut personal,
        &mut team,
        vec![Command::CreateProject { project }],
        Some(Space::Team),
    )
    .projects
    .remove(0);
    let a = run(
        &mut personal,
        &mut team,
        vec![new_task("A", Some(&p.id))],
        None,
    )
    .tasks
    .remove(0);
    let b = run(
        &mut personal,
        &mut team,
        vec![new_task("B", Some(&p.id))],
        None,
    )
    .tasks
    .remove(0);
    let mine = run(&mut personal, &mut team, vec![new_task("Mine", None)], None)
        .tasks
        .remove(0);
    let deps = |id: &str, on: Vec<String>| Command::UpdateTask {
        id: id.into(),
        changes: vec![TaskChange::DependencyIds(on)],
    };
    run(
        &mut personal,
        &mut team,
        vec![deps(&b.id, vec![a.id.clone()])],
        None,
    );
    let rename = Command::UpdateTask {
        id: mine.id.clone(),
        changes: vec![TaskChange::Title("Mine, renamed".into())],
    };
    run(
        &mut personal,
        &mut team,
        vec![rename, deps(&b.id, vec![])],
        None,
    );
    // A teammate makes A wait on B.
    let mut op = team.ops_after(0, 1000).unwrap().ops.pop().unwrap();
    let wall: i64 = op.hlc[..13].parse().unwrap();
    op.op_id = new_id();
    op.batch_id = Some(new_id());
    op.device_id = new_id();
    op.author_id = Some(new_id());
    op.hlc = format!("{:013}-00000-other", wall + 1_000);
    op.entity_id = a.id.clone();
    let on_b = serde_json::to_string(&[&b.id]).unwrap();
    op.patch = serde_json::json!({ "dependency_ids": on_b })
        .as_object()
        .unwrap()
        .clone();
    team.apply_remote(vec![op], None).unwrap();

    let mut spaces = Spaces::borrowed(&mut personal, Some(&mut team), &mut history);
    let title = |s: &Spaces<&mut Store, &mut Store, &mut SpacesHistory>| {
        s.snapshot()
            .unwrap()
            .tasks
            .iter()
            .find(|t| t.id == mine.id)
            .unwrap()
            .title
            .clone()
    };
    assert!(spaces.undo().is_err());
    assert_eq!(
        title(&spaces),
        "Mine, renamed",
        "nothing of the action half-undone"
    );
    spaces.undo().unwrap().expect("the rename");
    assert_eq!(title(&spaces), "Mine");
    while spaces.undo().unwrap().is_some() {}
    assert!(spaces.team_snapshot().unwrap().unwrap().projects.is_empty());
    assert!(spaces.snapshot().unwrap().tasks.is_empty());
}

#[test]
fn a_projects_own_columns_go_to_the_team_with_it() {
    let mut s = spaces();
    let p = add_project(&mut s, "Alpha", Space::Personal);
    let step = |project: &str, name: &str, category| Command::CreateStatus {
        status: NewStatus {
            id: None,
            project_id: Some(project.into()),
            name: name.into(),
            category,
            color: None,
            rank: None,
            wip_limit: None,
        },
    };
    let made = s
        .execute(
            vec![
                step(&p.id, "Ideas", StatusCategory::Todo),
                step(&p.id, "Building", StatusCategory::InProgress),
                step(&p.id, "Shipped", StatusCategory::Done),
            ],
            None,
        )
        .unwrap()
        .statuses;
    let building = made.iter().find(|x| x.name == "Building").unwrap().clone();
    let task = add_task(&mut s, "Wire it", Some(&p.id));
    let to_building = vec![Command::UpdateTask {
        id: task.id.clone(),
        changes: vec![TaskChange::StatusId(building.id.clone())],
    }];
    s.execute(to_building, None).unwrap();

    s.share_project(&p.id).unwrap();
    let team = s.team_snapshot().unwrap().unwrap();
    assert_eq!(workflow_of(&team.statuses, Some(&p.id)).len(), 3);
    assert_eq!(team.tasks[0].status_id, building.id);
    assert!(
        workflow_of(&s.snapshot().unwrap().statuses, Some(&p.id))
            .iter()
            .all(|x| x.project_id.is_none()),
        "gone from the personal space"
    );

    // An edit of the column goes to the team without being told the space.
    let rename = vec![Command::UpdateStatus {
        id: building.id.clone(),
        changes: vec![StatusChange::Name("In the works".into())],
    }];
    s.execute(rename, None).unwrap();
    let team = s.team_snapshot().unwrap().unwrap();
    assert!(team.statuses.iter().any(|x| x.name == "In the works"));

    // Both edits undone, and the share: it is all personal again.
    s.undo().unwrap().unwrap();
    s.undo().unwrap().unwrap();
    let mine = s.snapshot().unwrap();
    assert_eq!(mine.tasks[0].status_id, building.id);
    assert!(
        workflow_of(&mine.statuses, Some(&p.id))
            .iter()
            .any(|x| x.id == building.id)
    );
}
