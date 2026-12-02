//! Boards opened from a share link (ADR 046): what a guest reads and which writes are let
//! through to the board's commands.

use taskmaster_core::*;

fn store() -> Store {
    Store::open_in_memory().unwrap()
}

fn add_board(s: &mut Store, title: &str) -> Board {
    let board = NewBoard {
        title: title.into(),
        ..NewBoard::default()
    };
    s.execute(Command::CreateBoard { board })
        .unwrap()
        .boards
        .remove(0)
}

fn sticky(text: &str) -> NewBoardElement {
    NewBoardElement {
        id: Some(new_id()),
        text: Some(text.into()),
        ..NewBoardElement::new(ElementKind::Sticky, 0.0, 0.0, 200.0, 100.0)
    }
}

fn card(kind: ElementKind, ref_id: &str) -> NewBoardElement {
    NewBoardElement {
        id: Some(new_id()),
        ref_id: Some(ref_id.into()),
        ..NewBoardElement::new(kind, 300.0, 0.0, 240.0, 120.0)
    }
}

fn add(s: &mut Store, board: &Board, elements: Vec<NewBoardElement>) {
    s.execute(Command::AddBoardElements {
        board_id: board.id.clone(),
        elements,
    })
    .unwrap();
}

fn task(s: &mut Store, title: &str) -> Task {
    let task = NewTask {
        title: title.into(),
        ..NewTask::default()
    };
    s.execute(Command::CreateTask { task })
        .unwrap()
        .tasks
        .remove(0)
}

fn write(commands: Vec<GuestCommand>) -> GuestWrite {
    GuestWrite { commands }
}

fn refused(board: &Board, commands: Vec<GuestCommand>) -> String {
    guest_commands(&board.id, write(commands))
        .expect_err("the guest's write should be refused")
        .to_string()
}

#[test]
fn a_guest_adds_moves_and_removes_plain_elements() {
    let mut s = store();
    let board = add_board(&mut s, "Plan");
    let note = sticky("hello");
    let id = note.id.clone().unwrap();
    let commands = guest_commands(
        &board.id,
        write(vec![GuestCommand::Add {
            elements: vec![note],
        }]),
    )
    .unwrap();
    s.execute_all(commands).unwrap();

    let moved = guest_commands(
        &board.id,
        write(vec![GuestCommand::Update {
            updates: vec![BoardElementUpdate {
                id: id.clone(),
                changes: vec![
                    ElementChange::X(40.0),
                    ElementChange::Text(Some("hi".into())),
                ],
            }],
        }]),
    )
    .unwrap();
    s.execute_all(moved).unwrap();
    let shown = s.guest_board(&board.id, ShareMode::Edit, None).unwrap();
    assert_eq!(shown.elements.len(), 1);
    assert_eq!(shown.elements[0].x, 40.0);
    assert_eq!(shown.elements[0].text.as_deref(), Some("hi"));

    let gone = guest_commands(
        &board.id,
        write(vec![GuestCommand::Delete { ids: vec![id] }]),
    )
    .unwrap();
    s.execute_all(gone).unwrap();
    assert!(
        s.guest_board(&board.id, ShareMode::Edit, None)
            .unwrap()
            .elements
            .is_empty()
    );
}

#[test]
fn a_guest_adds_no_cards_or_images_and_names_no_rows() {
    let board = add_board(&mut store(), "Plan");
    for kind in [ElementKind::Task, ElementKind::Note, ElementKind::Image] {
        let message = refused(
            &board,
            vec![GuestCommand::Add {
                elements: vec![card(kind, &new_id())],
            }],
        );
        assert!(message.contains("cannot take"), "{message}");
    }
    let mut named = sticky("x");
    named.ref_id = Some(new_id());
    let message = refused(
        &board,
        vec![GuestCommand::Add {
            elements: vec![named],
        }],
    );
    assert!(message.contains("name no rows"), "{message}");
    for change in [
        ElementChange::Kind(ElementKind::Task),
        ElementChange::RefId(new_id()),
    ] {
        refused(
            &board,
            vec![GuestCommand::Update {
                updates: vec![BoardElementUpdate {
                    id: new_id(),
                    changes: vec![change],
                }],
            }],
        );
    }
    let many = (0..=MAX_GUEST_COMMANDS)
        .map(|_| GuestCommand::Delete { ids: vec![] })
        .collect();
    assert!(refused(&board, many).contains("at most"));
}

#[test]
fn a_guest_reaches_no_other_board() {
    let mut s = store();
    let shared = add_board(&mut s, "Shared");
    let other = add_board(&mut s, "Private");
    let secret = sticky("secret");
    let id = secret.id.clone().unwrap();
    add(&mut s, &other, vec![secret]);
    for command in [
        GuestCommand::Update {
            updates: vec![BoardElementUpdate {
                id: id.clone(),
                changes: vec![ElementChange::Text(Some("changed".into()))],
            }],
        },
        GuestCommand::Delete {
            ids: vec![id.clone()],
        },
    ] {
        let commands = guest_commands(&shared.id, write(vec![command])).unwrap();
        assert!(s.execute_all(commands).is_err());
    }
    let left = s.board_elements(&other.id).unwrap().elements;
    assert_eq!(left[0].text.as_deref(), Some("secret"));
}

#[test]
fn a_guest_sees_cards_as_faces_and_no_comments() {
    let mut s = store();
    let board = add_board(&mut s, "Plan");
    let first = task(&mut s, "Write the brief");
    let gone = task(&mut s, "Old idea");
    add(
        &mut s,
        &board,
        vec![
            card(ElementKind::Task, &first.id),
            card(ElementKind::Task, &gone.id),
        ],
    );
    s.execute(Command::DeleteTask {
        id: gone.id.clone(),
    })
    .unwrap();
    s.execute(Command::CreateBoardComment {
        comment: NewBoardComment {
            board_id: board.id.clone(),
            x: Some(0.0),
            y: Some(0.0),
            body: "only for me".into(),
            ..NewBoardComment::default()
        },
    })
    .unwrap();

    let shown = s.guest_board(&board.id, ShareMode::View, None).unwrap();
    assert_eq!(shown.title, "Plan");
    assert_eq!(shown.mode, ShareMode::View);
    let face = |id: &str| shown.cards.iter().find(|c| c.ref_id == id).unwrap();
    assert_eq!(face(&first.id).title, "Write the brief");
    assert!(!face(&first.id).missing);
    assert!(face(&first.id).color.is_some());
    assert!(face(&gone.id).missing);
    assert_eq!(face(&gone.id).title, "Deleted task");
    let json = serde_json::to_string(&shown).unwrap();
    assert!(!json.contains("only for me"));
}

#[test]
fn a_guest_follows_changes_after_a_head() {
    let mut s = store();
    let board = add_board(&mut s, "Plan");
    add(&mut s, &board, vec![sticky("one")]);
    let head = s
        .guest_board(&board.id, ShareMode::View, None)
        .unwrap()
        .head;
    add(&mut s, &board, vec![sticky("two")]);
    let changed = s
        .guest_board(&board.id, ShareMode::View, Some(head))
        .unwrap();
    assert_eq!(changed.elements.len(), 1);
    assert_eq!(changed.elements[0].text.as_deref(), Some("two"));
    assert!(changed.head > head);
}

#[test]
fn a_deleted_board_is_not_shown() {
    let mut s = store();
    let board = add_board(&mut s, "Plan");
    s.execute(Command::DeleteBoard {
        id: board.id.clone(),
    })
    .unwrap();
    assert!(s.guest_board(&board.id, ShareMode::View, None).is_err());
    assert!(!s.board_shows_image(&board.id, &new_id()).unwrap());
}
