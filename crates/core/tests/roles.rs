//! Team roles on a device (ADR 048): the member row carries the role, and the spaces layer
//! refuses from a viewer what the server would refuse, before it is written.

use taskmaster_core::*;

const ADA: &str = "01a1fe00-0000-7000-8000-00000000ada0";
const BOB: &str = "01a1fe00-0000-7000-8000-00000000b0b0";

fn set_role(team: &mut Store, id: &str, role: MemberRole) {
    team.execute_without_undo(vec![Command::UpdateMember {
        id: id.into(),
        changes: vec![MemberChange::Role(role)],
    }])
    .unwrap();
}

/// Bob's device, in a team with Ada; both can edit.
fn bobs() -> Spaces {
    let mut team = Store::open_in_memory().unwrap();
    team.set_author(Some(BOB.into()));
    let member = |id: &str, name: &str| Command::CreateMember {
        member: NewMember {
            id: id.into(),
            name: name.into(),
            ..NewMember::default()
        },
    };
    team.execute_without_undo(vec![member(ADA, "Ada"), member(BOB, "Bob")])
        .unwrap();
    let mut spaces = Spaces::new(Store::open_in_memory().unwrap());
    spaces.attach_team(team);
    spaces
}

fn create_task(title: &str) -> Command {
    Command::CreateTask {
        task: NewTask {
            title: title.into(),
            ..NewTask::default()
        },
    }
}

fn rename(id: &str, title: &str) -> Command {
    Command::UpdateTask {
        id: id.into(),
        changes: vec![TaskChange::Title(title.into())],
    }
}

fn comment(task_id: &str, body: &str) -> Command {
    Command::CreateComment {
        comment: NewComment {
            id: None,
            task_id: task_id.into(),
            body: body.into(),
        },
    }
}

#[test]
fn a_member_row_carries_its_role() {
    let mut s = bobs();
    let team = s.team_mut().unwrap();
    assert_eq!(team.author_role(), Some(MemberRole::Member));
    set_role(team, BOB, MemberRole::Viewer);
    assert_eq!(team.author_role(), Some(MemberRole::Viewer));
    let ops = team.ops_after(0, 100).unwrap().ops;
    let last = ops.last().unwrap();
    assert_eq!(last.patch.get("role").unwrap(), "viewer");

    // It travels with the ops, and one written before roles existed is a member's.
    let mut other = Store::open_in_memory().unwrap();
    let mut old = ops.clone();
    for op in &mut old {
        op.patch.remove("role");
    }
    other.apply_remote(old, None).unwrap();
    assert!(
        other
            .members()
            .unwrap()
            .iter()
            .all(|m| m.role == MemberRole::Member)
    );
    let mut fresh = Store::open_in_memory().unwrap();
    fresh.apply_remote(ops, None).unwrap();
    let bob = fresh.members().unwrap().into_iter().find(|m| m.id == BOB);
    assert_eq!(bob.unwrap().role, MemberRole::Viewer);

    // A personal space has no author, so no role.
    assert_eq!(s.personal().author_role(), None);
}

#[test]
fn a_viewer_comments_and_picks_for_today_but_edits_nothing_of_the_team() {
    let mut s = bobs();
    let task = s
        .execute(vec![create_task("Ship")], Some(Space::Team))
        .unwrap()
        .tasks
        .remove(0);
    set_role(s.team_mut().unwrap(), BOB, MemberRole::Viewer);
    assert!(s.team_read_only());
    let head = s.team().unwrap().last_seq().unwrap();

    let refused = [
        rename(&task.id, "Mine now"),
        Command::DeleteTask {
            id: task.id.clone(),
        },
        create_task("New"),
        Command::CreateBoard {
            board: NewBoard::default(),
        },
        Command::DeleteMember { id: ADA.into() },
    ];
    for command in refused {
        let err = s
            .execute(vec![command.clone()], Some(Space::Team))
            .unwrap_err();
        assert!(err.to_string().contains("viewer"), "{command:?}: {err}");
    }
    assert_eq!(
        s.team().unwrap().last_seq().unwrap(),
        head,
        "nothing written"
    );
    assert!(
        s.execute(vec![comment(&task.id, "hi"), rename(&task.id, "x")], None)
            .is_err(),
        "a batch goes whole or not at all"
    );

    // Their own space, a comment, and a Today pick (personal) all work.
    s.execute(vec![create_task("Mine")], None).unwrap();
    s.execute(vec![comment(&task.id, "Looks good")], None)
        .unwrap();
    s.execute(
        vec![Command::UpdateTask {
            id: task.id.clone(),
            changes: vec![TaskChange::TodayOn(Some("2026-12-23".into()))],
        }],
        None,
    )
    .unwrap();
    let team = s.team_snapshot().unwrap().unwrap();
    assert_eq!(team.comments.len(), 1);
    assert_eq!(team.tasks[0].today_on.as_deref(), Some("2026-12-23"));
    assert_eq!(team.tasks[0].title, "Ship");
}

#[test]
fn a_viewer_shares_nothing() {
    let mut s = bobs();
    let project = NewProject {
        name: "Garden".into(),
        ..NewProject::default()
    };
    let project = s
        .execute(vec![Command::CreateProject { project }], None)
        .unwrap()
        .projects
        .remove(0);
    set_role(s.team_mut().unwrap(), BOB, MemberRole::Viewer);
    assert!(s.share_project(&project.id).is_err());
    assert_eq!(s.space_of(&project.id).unwrap(), Some(Space::Personal));
}

#[test]
fn a_viewer_resolves_only_their_own_threads() {
    let mut s = bobs();
    let board = s
        .execute(
            vec![Command::CreateBoard {
                board: NewBoard::default(),
            }],
            Some(Space::Team),
        )
        .unwrap()
        .boards
        .remove(0);
    let thread = || Command::CreateBoardComment {
        comment: NewBoardComment {
            board_id: board.id.clone(),
            body: "Why?".into(),
            x: Some(1.0),
            y: Some(1.0),
            ..NewBoardComment::default()
        },
    };
    let team = s.team_mut().unwrap();
    team.set_author(Some(ADA.into()));
    let adas = team.execute(thread()).unwrap().board_comments.remove(0);
    team.set_author(Some(BOB.into()));
    set_role(team, BOB, MemberRole::Viewer);
    let bobs = s.execute(vec![thread()], None).unwrap().board_comments[0].clone();

    let resolve = |id: &str| Command::UpdateBoardComment {
        id: id.into(),
        changes: vec![BoardCommentChange::Resolved(true)],
    };
    s.execute(vec![resolve(&bobs.id)], None).unwrap();
    assert!(s.execute(vec![resolve(&adas.id)], None).is_err());
}

#[test]
fn a_new_viewer_cannot_undo_earlier_edits_but_can_undo_a_comment() {
    let mut s = bobs();
    s.execute(vec![create_task("Mine")], None).unwrap();
    let task = s
        .execute(vec![create_task("Ship")], Some(Space::Team))
        .unwrap()
        .tasks
        .remove(0);
    set_role(s.team_mut().unwrap(), BOB, MemberRole::Viewer);
    s.execute(vec![comment(&task.id, "oops")], None).unwrap();

    s.undo().unwrap().expect("the comment");
    assert!(s.team_snapshot().unwrap().unwrap().comments.is_empty());
    let err = s.undo().unwrap_err();
    assert!(err.to_string().contains("viewer"), "{err}");
    assert_eq!(s.team_snapshot().unwrap().unwrap().tasks.len(), 1);
    // The step that can never apply is out of the way.
    s.undo().unwrap().expect("the personal task");
    assert!(s.snapshot().unwrap().tasks.is_empty());
}

#[test]
fn edits_made_before_the_role_changed_are_noticed() {
    let mut s = bobs();
    let team = s.team_mut().unwrap();
    let pulled = team.last_seq().unwrap();
    team.mark_pushed(pulled).unwrap();
    assert!(!team.unsent_edits().unwrap());
    let task = team.execute(create_task("Ship")).unwrap().tasks.remove(0);
    assert!(team.unsent_edits().unwrap());
    let sent = team.last_seq().unwrap();
    team.mark_pushed(sent).unwrap();
    team.execute(comment(&task.id, "a comment is fine"))
        .unwrap();
    assert!(!team.unsent_edits().unwrap());
}

#[test]
fn what_a_device_kept_of_its_team_before_roles_still_reads() {
    let kept = r#"{"name":"Platform","me":{"id":"a","name":"Ada"}}"#;
    let info: taskmaster_core::TeamInfo = serde_json::from_str(kept).unwrap();
    assert_eq!(info.me.unwrap().role, taskmaster_core::MemberRole::Member);
}
