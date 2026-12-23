//! Boards (ADR 043, W1): folders, boards and elements through commands, undo and redo of
//! whole gestures, validation, reads, search, files, export, and merges between replicas.

use serde_json::Value;
use taskmaster_core::*;

/// One minute: an edit made with this offset is clearly later than one made without.
const LATER: i64 = 60_000;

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

fn add_folder(s: &mut Store, name: &str) -> BoardFolder {
    let folder = NewBoardFolder {
        name: name.into(),
        ..NewBoardFolder::default()
    };
    s.execute(Command::CreateBoardFolder { folder })
        .unwrap()
        .board_folders
        .remove(0)
}

fn sticky(x: f64, y: f64, text: &str) -> NewBoardElement {
    NewBoardElement {
        text: Some(text.into()),
        ..NewBoardElement::new(ElementKind::Sticky, x, y, 200.0, 100.0)
    }
}

fn frame() -> NewBoardElement {
    NewBoardElement::new(ElementKind::Frame, 0.0, 0.0, 1000.0, 1000.0)
}

/// Two points: the start at the top left of the box, the end at the bottom right.
const DIAGONAL: &str = "AQAAgECAQA==";

fn stroke() -> NewBoardElement {
    NewBoardElement {
        points: Some(DIAGONAL.into()),
        stroke_color: Some("blue".into()),
        stroke_width: Some(3.0),
        ..NewBoardElement::new(ElementKind::Stroke, 5.0, 5.0, 80.0, 40.0)
    }
}

fn connector(from: Option<(&str, Anchor)>, to: Option<(&str, Anchor)>) -> NewBoardElement {
    let end = |e: Option<(&str, Anchor)>| {
        e.map(|(id, anchor)| ConnectorEnd {
            id: id.into(),
            anchor,
        })
    };
    NewBoardElement {
        from: end(from),
        to: end(to),
        points: (from.is_none() || to.is_none()).then(|| DIAGONAL.into()),
        ..NewBoardElement::new(ElementKind::Connector, 0.0, 0.0, 100.0, 100.0)
    }
}

fn add_cmd(board: &Board, elements: Vec<NewBoardElement>) -> Command {
    Command::AddBoardElements {
        board_id: board.id.clone(),
        elements,
    }
}

/// Adds elements; returns their ids, in the order given.
fn add(s: &mut Store, board: &Board, elements: Vec<NewBoardElement>) -> Vec<Id> {
    let elements: Vec<_> = elements
        .into_iter()
        .map(|e| NewBoardElement {
            id: e.id.clone().or_else(|| Some(new_id())),
            ..e
        })
        .collect();
    let ids = elements.iter().map(|e| e.id.clone().unwrap()).collect();
    s.execute(add_cmd(board, elements)).unwrap();
    ids
}

fn update_cmd(board: &Board, id: &str, changes: Vec<ElementChange>) -> Command {
    Command::UpdateBoardElements {
        board_id: board.id.clone(),
        updates: vec![BoardElementUpdate {
            id: id.into(),
            changes,
        }],
    }
}

fn update(s: &mut Store, board: &Board, id: &str, changes: Vec<ElementChange>) -> Changes {
    s.execute(update_cmd(board, id, changes)).unwrap()
}

fn delete(s: &mut Store, board: &Board, ids: &[&str]) -> Changes {
    s.execute(Command::DeleteBoardElements {
        board_id: board.id.clone(),
        ids: ids.iter().map(|id| (*id).to_owned()).collect(),
    })
    .unwrap()
}

fn elements(s: &Store, board: &Board) -> Vec<BoardElement> {
    s.board_elements(&board.id).unwrap().elements
}

fn element(s: &Store, board: &Board, id: &str) -> BoardElement {
    elements(s, board)
        .into_iter()
        .find(|e| e.id == id)
        .unwrap_or_else(|| panic!("no live element {id}"))
}

fn message(result: Result<Changes>) -> String {
    result
        .expect_err("the command should be refused")
        .to_string()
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

// ---------------------------------------------------------------------------------------
// Folders and boards

#[test]
fn boards_are_created_edited_deleted_and_undone() {
    let mut s = store();
    let folder = add_folder(&mut s, "  Work \n boards ");
    assert_eq!(folder.name, "Work boards");
    let first = add_board(&mut s, "  Retro\n of  May ");
    let second = add_board(&mut s, "");
    assert_eq!(first.title, "Retro of May");
    assert_eq!(second.title, "");
    assert_eq!(first.background, BoardBackground::Dots);
    assert!(first.rank < second.rank);

    let update = Command::UpdateBoard {
        id: first.id.clone(),
        changes: vec![
            BoardChange::Title("Retro".into()),
            BoardChange::FolderId(Some(folder.id.clone())),
            BoardChange::Background(BoardBackground::Grid),
            BoardChange::IsTemplate(true),
        ],
    };
    let changed = s.execute(update).unwrap().boards.remove(0);
    assert_eq!(changed.title, "Retro");
    assert_eq!(changed.folder_id.as_deref(), Some(folder.id.as_str()));
    assert_eq!(changed.background, BoardBackground::Grid);
    assert!(changed.is_template);

    s.undo().unwrap();
    assert_eq!(
        s.snapshot().unwrap().boards[0].title,
        "Retro of May",
        "one undo takes the whole edit back"
    );
    s.redo().unwrap();
    assert_eq!(s.snapshot().unwrap().boards[0].title, "Retro");

    s.execute(Command::DeleteBoard {
        id: second.id.clone(),
    })
    .unwrap();
    assert_eq!(s.snapshot().unwrap().boards.len(), 1);
    s.undo().unwrap();
    assert_eq!(s.snapshot().unwrap().boards.len(), 2);
}

#[test]
fn deleting_a_folder_moves_its_boards_to_the_top_in_order() {
    let mut s = store();
    let top = add_board(&mut s, "Top");
    let folder = add_folder(&mut s, "Folder");
    let mut inside = Vec::new();
    for title in ["One", "Two"] {
        let board = NewBoard {
            title: title.into(),
            folder_id: Some(folder.id.clone()),
            ..NewBoard::default()
        };
        inside.push(
            s.execute(Command::CreateBoard { board })
                .unwrap()
                .boards
                .remove(0),
        );
    }
    let renamed = s
        .execute(Command::UpdateBoardFolder {
            id: folder.id.clone(),
            changes: vec![BoardFolderChange::Name("Renamed".into())],
        })
        .unwrap();
    assert_eq!(renamed.board_folders[0].name, "Renamed");

    s.execute(Command::DeleteBoardFolder {
        id: folder.id.clone(),
    })
    .unwrap();
    let snap = s.snapshot().unwrap();
    assert!(snap.board_folders.is_empty());
    let titles: Vec<&str> = snap.boards.iter().map(|b| b.title.as_str()).collect();
    assert_eq!(titles, ["Top", "One", "Two"]);
    assert!(snap.boards.iter().all(|b| b.folder_id.is_none()));
    assert_eq!(snap.boards[0].id, top.id);

    s.undo().unwrap();
    let snap = s.snapshot().unwrap();
    assert_eq!(snap.board_folders.len(), 1);
    assert_eq!(
        snap.boards
            .iter()
            .filter(|b| b.folder_id.is_some())
            .map(|b| b.id.clone())
            .collect::<Vec<_>>(),
        inside.iter().map(|b| b.id.clone()).collect::<Vec<_>>()
    );
}

fn nest(s: &mut Store, id: &str, parent: Option<&str>) -> Result<Changes> {
    s.execute(Command::UpdateBoardFolder {
        id: id.into(),
        changes: vec![BoardFolderChange::ParentId(parent.map(Into::into))],
    })
}

#[test]
fn folders_nest_without_loops_and_at_most_eight_deep() {
    let mut s = store();
    let mut chain = vec![add_folder(&mut s, "1")];
    for name in 2..=MAX_FOLDER_DEPTH {
        let folder = NewBoardFolder {
            name: name.to_string(),
            parent_id: chain.last().map(|f| f.id.clone()),
            ..NewBoardFolder::default()
        };
        let changes = s.execute(Command::CreateBoardFolder { folder }).unwrap();
        chain.push(changes.board_folders[0].clone());
    }
    let deepest = chain.last().unwrap().id.clone();
    let too_deep = NewBoardFolder {
        name: "9".into(),
        parent_id: Some(deepest.clone()),
        ..NewBoardFolder::default()
    };
    message(s.execute(Command::CreateBoardFolder { folder: too_deep }));
    let other = add_folder(&mut s, "Other");
    message(nest(&mut s, &other.id, Some(&deepest)));
    message(nest(&mut s, &chain[0].id, Some(&chain[0].id)));
    message(nest(&mut s, &chain[0].id, Some(&deepest)));
    message(nest(&mut s, &chain[0].id, Some(&other.id)));
    message(nest(&mut s, &other.id, Some(&new_id())));

    // A part of the chain moves with what is under it, to the end of its new level.
    let moved = nest(&mut s, &chain[4].id, None).unwrap().board_folders;
    assert_eq!(moved[0].parent_id, None);
    assert!(moved[0].rank > other.rank);
    s.undo().unwrap();
    let folders = s.snapshot().unwrap().board_folders;
    let back = folders.iter().find(|f| f.id == chain[4].id).unwrap();
    assert_eq!(back.parent_id.as_ref(), Some(&chain[3].id));
}

#[test]
fn deleting_a_nested_folder_moves_its_content_up_one_level() {
    let mut s = store();
    let outer = add_folder(&mut s, "Outer");
    let middle = add_folder(&mut s, "Middle");
    let inner = add_folder(&mut s, "Inner");
    nest(&mut s, &middle.id, Some(&outer.id)).unwrap();
    nest(&mut s, &inner.id, Some(&middle.id)).unwrap();
    let board = s
        .execute(Command::CreateBoard {
            board: NewBoard {
                folder_id: Some(middle.id.clone()),
                ..NewBoard::default()
            },
        })
        .unwrap()
        .boards
        .remove(0);
    let place = |s: &Store| {
        let snap = s.snapshot().unwrap();
        let folder = snap.board_folders.iter().find(|f| f.id == inner.id);
        (
            folder.unwrap().parent_id.clone(),
            snap.boards[0].folder_id.clone(),
        )
    };
    let before = place(&s);
    s.execute(Command::DeleteBoardFolder {
        id: middle.id.clone(),
    })
    .unwrap();
    assert_eq!(place(&s), (Some(outer.id.clone()), Some(outer.id)));
    s.undo().unwrap();
    assert_eq!(place(&s), before);
    assert_eq!(board.folder_id, Some(middle.id));
}

#[test]
fn folder_and_board_input_is_checked() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    let folder = |name: &str| Command::CreateBoardFolder {
        folder: NewBoardFolder {
            name: name.into(),
            ..NewBoardFolder::default()
        },
    };
    assert!(s.execute(folder("  ")).is_err());
    assert!(s.execute(folder(&"x".repeat(101))).is_err());
    let set = |change: BoardChange| Command::UpdateBoard {
        id: board.id.clone(),
        changes: vec![change],
    };
    assert!(
        s.execute(set(BoardChange::Title(
            "é".repeat(MAX_BOARD_TITLE_CHARS + 1)
        )))
        .is_err()
    );
    s.execute(set(BoardChange::Title("é".repeat(MAX_BOARD_TITLE_CHARS))))
        .unwrap();
    assert!(
        s.execute(set(BoardChange::FolderId(Some(new_id()))))
            .is_err()
    );
    assert!(s.execute(set(BoardChange::Rank("!".into()))).is_err());
    assert!(
        s.execute(set(BoardChange::Owner(Some(BoardOwner::Task(new_id())))))
            .is_err()
    );
    assert!(
        s.execute(Command::UpdateBoard {
            id: board.id.clone(),
            changes: vec![],
        })
        .is_err()
    );
}

#[test]
fn a_board_belongs_to_one_project_epic_or_task_and_outlives_it() {
    let mut s = store();
    let project = s
        .execute(Command::CreateProject {
            project: NewProject {
                name: "P".into(),
                ..NewProject::default()
            },
        })
        .unwrap()
        .projects
        .remove(0);
    let epic = s
        .execute(Command::CreateEpic {
            epic: NewEpic {
                name: "E".into(),
                ..NewEpic::default()
            },
        })
        .unwrap()
        .epics
        .remove(0);
    let parent = task(&mut s, "Parent");
    let child = s
        .execute(Command::CreateTask {
            task: NewTask {
                title: "Child".into(),
                parent_id: Some(parent.id.clone()),
                ..NewTask::default()
            },
        })
        .unwrap()
        .tasks
        .remove(0);
    let board = add_board(&mut s, "Board");
    let owned_by = |s: &mut Store, owner: BoardOwner| {
        s.execute(Command::UpdateBoard {
            id: board.id.clone(),
            changes: vec![BoardChange::Owner(Some(owner))],
        })
        .unwrap()
        .boards
        .remove(0)
    };
    let owner = |s: &Store| {
        let b = s.snapshot().unwrap().boards.remove(0);
        (b.project_id, b.epic_id, b.task_id)
    };

    let b = owned_by(&mut s, BoardOwner::Project(project.id.clone()));
    assert_eq!(b.project_id.as_ref(), Some(&project.id));
    let b = owned_by(&mut s, BoardOwner::Epic(epic.id.clone()));
    assert_eq!(
        (b.project_id, b.epic_id),
        (None, Some(epic.id.clone())),
        "a new owner replaces the old one"
    );

    s.execute(Command::DeleteEpic {
        id: epic.id.clone(),
    })
    .unwrap();
    assert_eq!(owner(&s), (None, None, None));
    s.undo().unwrap();
    assert_eq!(owner(&s), (None, Some(epic.id.clone()), None));

    // Deleting the parent deletes the subtask that owns the board.
    owned_by(&mut s, BoardOwner::Task(child.id.clone()));
    s.execute(Command::DeleteTask { id: parent.id }).unwrap();
    assert_eq!(owner(&s), (None, None, None));
    s.undo().unwrap();
    assert_eq!(owner(&s), (None, None, Some(child.id)));

    owned_by(&mut s, BoardOwner::Project(project.id.clone()));
    s.execute(Command::DeleteProject { id: project.id })
        .unwrap();
    assert_eq!(owner(&s), (None, None, None));
    assert_eq!(s.snapshot().unwrap().boards.len(), 1);
}

// ---------------------------------------------------------------------------------------
// Elements

#[test]
fn a_gesture_is_one_undo_step() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    let ids = add(
        &mut s,
        &board,
        vec![sticky(0.0, 0.0, "a"), sticky(300.0, 0.0, "b"), stroke()],
    );
    let before = elements(&s, &board);
    assert_eq!(
        before.iter().map(|e| &e.id).collect::<Vec<_>>(),
        ids.iter().collect::<Vec<_>>(),
        "stacked in the order given"
    );

    // A drag of all three.
    s.execute(Command::UpdateBoardElements {
        board_id: board.id.clone(),
        updates: before
            .iter()
            .map(|e| BoardElementUpdate {
                id: e.id.clone(),
                changes: vec![ElementChange::X(e.x + 10.0), ElementChange::Y(e.y + 20.0)],
            })
            .collect(),
    })
    .unwrap();
    let dragged = elements(&s, &board);
    assert!(
        dragged
            .iter()
            .zip(&before)
            .all(|(a, b)| a.x == b.x + 10.0 && a.y == b.y + 20.0)
    );
    assert_eq!(dragged[2].points, before[2].points);

    s.undo().unwrap();
    let back = elements(&s, &board);
    assert!(
        back.iter()
            .zip(&before)
            .all(|(a, b)| (a.x, a.y) == (b.x, b.y))
    );
    s.redo().unwrap();
    assert_eq!(elements(&s, &board)[0].x, dragged[0].x);

    // Undo the drag, then the elements themselves; redo brings them back whole.
    s.undo().unwrap();
    s.undo().unwrap();
    assert!(elements(&s, &board).is_empty());
    s.redo().unwrap();
    let again = elements(&s, &board);
    assert_eq!(again.len(), 3);
    assert_eq!(again[0].text.as_deref(), Some("a"));
    assert_eq!(again[2].points, before[2].points);

    delete(&mut s, &board, &[&ids[0], &ids[2]]);
    assert_eq!(elements(&s, &board).len(), 1);
    s.undo().unwrap();
    assert_eq!(elements(&s, &board).len(), 3);
}

#[test]
fn deleting_a_board_is_one_op_and_hides_what_is_on_it() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    add(&mut s, &board, vec![sticky(0.0, 0.0, "a"), stroke()]);
    let before = s.last_seq().unwrap();
    s.execute(Command::DeleteBoard {
        id: board.id.clone(),
    })
    .unwrap();
    assert_eq!(s.last_seq().unwrap(), before + 1);
    assert_eq!(s.board_elements(&board.id).unwrap_err().kind(), "not_found");
    assert_eq!(
        s.board_changes(&board.id, 0).unwrap_err().kind(),
        "not_found"
    );
    assert!(
        s.execute(add_cmd(&board, vec![sticky(0.0, 0.0, "late")]))
            .is_err()
    );
    s.undo().unwrap();
    assert_eq!(elements(&s, &board).len(), 2);
}

#[test]
fn element_input_is_checked() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    let mut refused = |e: NewBoardElement| message(s.execute(add_cmd(&board, vec![e])));
    let with = |f: fn(&mut NewBoardElement)| {
        let mut e = sticky(0.0, 0.0, "a");
        f(&mut e);
        e
    };

    for bad in [f64::NAN, f64::INFINITY, MAX_COORDINATE * 2.0] {
        refused(sticky(bad, 0.0, "a"));
        refused(sticky(0.0, -bad, "a"));
        refused(NewBoardElement {
            rotation: bad,
            ..sticky(0.0, 0.0, "a")
        });
    }
    refused(with(|e| e.w = -1.0));
    refused(with(|e| e.text = Some("x".repeat(10_001))));
    refused(with(|e| e.stroke_color = Some("Red!".into())));
    refused(with(|e| e.fill_color = Some("#12345".into())));
    refused(with(|e| e.font_size = Some(-1.0)));
    refused(with(|e| e.style = Some("[1]".into())));
    refused(with(|e| {
        e.style = Some(format!("{{\"a\":\"{}\"}}", "x".repeat(5000)))
    }));
    refused(with(|e| e.rank = Some("not a rank".into())));
    refused(with(|e| e.id = Some("not a uuid".into())));
    // Fields of other kinds.
    refused(with(|e| e.shape = Some(ElementShape::Rect)));
    refused(with(|e| e.points = Some(DIAGONAL.into())));
    refused(with(|e| e.ref_id = Some(new_id())));
    refused(with(|e| {
        e.from = Some(ConnectorEnd {
            id: new_id(),
            anchor: Anchor::Top,
        });
    }));
    let new = |kind| NewBoardElement::new(kind, 0.0, 0.0, 10.0, 10.0);
    refused(NewBoardElement {
        text: Some("strokes have none".into()),
        ..stroke()
    });
    // Fields a kind cannot do without.
    refused(new(ElementKind::Shape));
    refused(new(ElementKind::Stroke));
    refused(new(ElementKind::Task));
    refused(new(ElementKind::Image));
    refused(new(ElementKind::Connector));
    // Points.
    let points = |p: &str| NewBoardElement {
        points: Some(p.into()),
        ..stroke()
    };
    refused(points("not base64"));
    let long = "AAAA".repeat(MAX_POINTS_BYTES / 4);
    assert!(refused(points(&format!("AQAA{long}"))).contains("split the stroke"));
    refused(NewBoardElement {
        points: Some("AQAA".into()),
        ..connector(None, None)
    });
    refused(NewBoardElement {
        rotation: 1.0,
        ..connector(None, None)
    });
    // References that are not there.
    refused(NewBoardElement {
        ref_id: Some(new_id()),
        ..new(ElementKind::Task)
    });
    refused(NewBoardElement {
        ref_id: Some(new_id()),
        ..new(ElementKind::Note)
    });
    refused(NewBoardElement {
        frame_id: Some(new_id()),
        ..sticky(0.0, 0.0, "a")
    });
    refused(connector(Some((&new_id(), Anchor::Top)), None));

    assert!(s.execute(add_cmd(&board, vec![])).is_err());
    assert!(
        elements(&s, &board).is_empty(),
        "a refused command writes nothing"
    );
    // Everything a kind may have is accepted, and kept.
    let full = NewBoardElement {
        shape: Some(ElementShape::Diamond),
        rotation: 0.5,
        stroke_color: Some("ink-2".into()),
        fill_color: Some("#a1b2c3".into()),
        stroke_width: Some(1.5),
        font_size: Some(14.0),
        text_align: Some(TextAlign::Center),
        style: Some(r#"{"dash":true}"#.into()),
        text: Some("label".into()),
        locked: true,
        ..new(ElementKind::Shape)
    };
    let id = add(&mut s, &board, vec![full]).remove(0);
    let e = element(&s, &board, &id);
    assert_eq!(e.shape, Some(ElementShape::Diamond));
    assert_eq!((e.rotation, e.stroke_width), (0.5, Some(1.5)));
    assert_eq!(e.fill_color.as_deref(), Some("#a1b2c3"));
    assert_eq!(e.text_align, Some(TextAlign::Center));
    assert_eq!(e.style.as_deref(), Some(r#"{"dash":true}"#));
    assert!(e.locked);
}

#[test]
fn every_property_can_be_changed() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    let shape = NewBoardElement {
        shape: Some(ElementShape::Rect),
        ..NewBoardElement::new(ElementKind::Shape, 0.0, 0.0, 10.0, 10.0)
    };
    let ids = add(&mut s, &board, vec![shape, frame()]);
    let above = elements(&s, &board)[1].rank.clone();
    let rank = rank::key_between(Some(&above), None).unwrap();
    update(
        &mut s,
        &board,
        &ids[0],
        vec![
            ElementChange::Rank(rank.clone()),
            ElementChange::FrameId(Some(ids[1].clone())),
            ElementChange::X(1.23456),
            ElementChange::Y(-2.0),
            ElementChange::W(30.0),
            ElementChange::H(40.0),
            ElementChange::Rotation(1.25),
            ElementChange::Shape(ElementShape::Ellipse),
            ElementChange::StrokeColor(Some("red".into())),
            ElementChange::FillColor(Some("#ffffff".into())),
            ElementChange::StrokeWidth(Some(2.0)),
            ElementChange::FontSize(Some(18.0)),
            ElementChange::TextAlign(Some(TextAlign::Right)),
            ElementChange::Style(Some("{}".into())),
            ElementChange::Text(Some("hi".into())),
            ElementChange::Locked(true),
        ],
    );
    let e = element(&s, &board, &ids[0]);
    assert_eq!(e.rank, rank);
    assert_eq!(e.frame_id.as_ref(), Some(&ids[1]));
    assert_eq!((e.x, e.y, e.w, e.h), (1.235, -2.0, 30.0, 40.0));
    assert_eq!(e.rotation, 1.25);
    assert_eq!(e.shape, Some(ElementShape::Ellipse));
    assert_eq!(e.stroke_color.as_deref(), Some("red"));
    assert_eq!(e.fill_color.as_deref(), Some("#ffffff"));
    assert_eq!((e.stroke_width, e.font_size), (Some(2.0), Some(18.0)));
    assert_eq!(e.text_align, Some(TextAlign::Right));
    assert_eq!(e.style.as_deref(), Some("{}"));
    assert_eq!(e.text.as_deref(), Some("hi"));
    assert!(e.locked);

    update(
        &mut s,
        &board,
        &ids[0],
        vec![
            ElementChange::FrameId(None),
            ElementChange::StrokeColor(None),
            ElementChange::Text(None),
            ElementChange::Locked(false),
        ],
    );
    let e = element(&s, &board, &ids[0]);
    assert_eq!((e.frame_id, e.stroke_color, e.text), (None, None, None));
    assert!(!e.locked);

    // Refused: not this kind's, not on this board, nothing to do.
    let other = add_board(&mut s, "Other");
    assert!(
        s.execute(update_cmd(&other, &ids[0], vec![ElementChange::X(1.0)]))
            .is_err()
    );
    for change in [
        ElementChange::Points(Some(DIAGONAL.into())),
        ElementChange::RefId(new_id()),
        ElementChange::From(None),
        ElementChange::Kind(ElementKind::Stroke),
        ElementChange::FrameId(Some(ids[0].clone())),
        ElementChange::X(f64::NAN),
    ] {
        message(s.execute(update_cmd(&board, &ids[0], vec![change])));
    }
    message(s.execute(update_cmd(&board, &ids[0], vec![])));
    message(s.execute(update_cmd(
        &board,
        &ids[1],
        vec![ElementChange::FrameId(Some(ids[1].clone()))],
    )));
}

#[test]
fn only_fields_that_change_are_written() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    let id = add(&mut s, &board, vec![sticky(0.0, 0.0, "a")]).remove(0);
    let before = s.last_seq().unwrap();
    let same = update(
        &mut s,
        &board,
        &id,
        vec![
            ElementChange::X(0.0),
            ElementChange::X(0.0001),
            ElementChange::Text(Some("a".into())),
            ElementChange::Locked(false),
            ElementChange::StrokeColor(None),
        ],
    );
    assert!(same.is_empty());
    assert_eq!(s.last_seq().unwrap(), before);

    update(
        &mut s,
        &board,
        &id,
        vec![ElementChange::X(0.0), ElementChange::W(250.0)],
    );
    let ops = s.ops_after(before, 10).unwrap().ops;
    assert_eq!(ops.len(), 1);
    let fields: Vec<&str> = ops[0].patch.keys().map(String::as_str).collect();
    assert_eq!(fields, ["updated_at", "w"]);
}

#[test]
fn a_new_element_writes_only_the_fields_it_has() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    add(&mut s, &board, vec![stroke()]);
    let op = s.outbox(100).unwrap().ops.pop().unwrap();
    assert!(op.patch.values().all(|v| !v.is_null()));
    assert_eq!(op.patch.len(), 12, "{:?}", op.patch);
}

#[test]
fn elements_point_at_frames_and_ends_in_any_order() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    let (f, a, c) = (new_id(), new_id(), new_id());
    let with_id = |id: &Id, e: NewBoardElement| NewBoardElement {
        id: Some(id.clone()),
        ..e
    };
    add(
        &mut s,
        &board,
        vec![
            with_id(
                &c,
                connector(Some((&a, Anchor::Right)), Some((&f, Anchor::Left))),
            ),
            with_id(
                &a,
                NewBoardElement {
                    frame_id: Some(f.clone()),
                    ..sticky(10.0, 10.0, "in the frame")
                },
            ),
            with_id(&f, frame()),
        ],
    );
    assert_eq!(elements(&s, &board).len(), 3);
    // Neither into itself, nor into a connector, nor into a frame of another board.
    let end = |id: &str| {
        Some(ConnectorEnd {
            id: id.into(),
            anchor: Anchor::Top,
        })
    };
    message(s.execute(update_cmd(&board, &c, vec![ElementChange::To(end(&c))])));
    let other = add_board(&mut s, "Other");
    let elsewhere = add(&mut s, &other, vec![frame()]).remove(0);
    message(s.execute(update_cmd(
        &board,
        &a,
        vec![ElementChange::FrameId(Some(elsewhere.clone()))],
    )));
    message(s.execute(update_cmd(
        &board,
        &c,
        vec![ElementChange::To(end(&elsewhere))],
    )));
    // A free end needs its points; with them, the end is free.
    message(s.execute(update_cmd(&board, &c, vec![ElementChange::To(None)])));
    update(
        &mut s,
        &board,
        &c,
        vec![
            ElementChange::To(None),
            ElementChange::Points(Some(DIAGONAL.into())),
        ],
    );
    let e = element(&s, &board, &c);
    assert_eq!((e.to_id, e.to_anchor), (None, None));
    assert_eq!(e.from_anchor, Some(Anchor::Right));
}

#[test]
fn deleting_an_element_frees_the_connectors_on_it() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    let ids = add(
        &mut s,
        &board,
        vec![
            NewBoardElement {
                // A quarter turn around (100, 50): its right side faces down.
                rotation: std::f64::consts::FRAC_PI_2,
                ..sticky(0.0, 0.0, "a")
            },
            sticky(500.0, 400.0, "b"),
        ],
    );
    let (a, b) = (&ids[0], &ids[1]);
    let c = add(
        &mut s,
        &board,
        vec![connector(Some((a, Anchor::Right)), Some((b, Anchor::Top)))],
    )
    .remove(0);

    let changes = delete(&mut s, &board, &[a]);
    assert_eq!(changes.board_elements.len(), 2);
    let e = element(&s, &board, &c);
    assert_eq!((e.from_id, e.from_anchor), (None, None));
    assert_eq!(e.to_id.as_ref(), Some(b));
    // From (100, 150), where a's side was, to (600, 400), the top of b.
    assert_eq!((e.x, e.y, e.w, e.h), (100.0, 150.0, 500.0, 250.0));
    assert_eq!(e.points.as_deref(), Some(DIAGONAL));

    // The other end goes too: its own free end stays where it is.
    delete(&mut s, &board, &[b]);
    let e = element(&s, &board, &c);
    assert_eq!((e.from_id, e.to_id), (None, None));
    assert_eq!((e.x, e.y, e.w, e.h), (100.0, 150.0, 500.0, 250.0));

    s.undo().unwrap();
    s.undo().unwrap();
    let e = element(&s, &board, &c);
    assert_eq!((e.from_id.as_ref(), e.to_id.as_ref()), (Some(a), Some(b)));
    assert_eq!((e.x, e.y, e.w, e.h), (0.0, 0.0, 100.0, 100.0));
    assert_eq!(e.points, None);

    // Deleted together, the connector just goes.
    delete(&mut s, &board, &[a, &c]);
    assert_eq!(elements(&s, &board).len(), 1);
}

#[test]
fn deleting_a_frame_leaves_what_is_in_it() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    let f = add(&mut s, &board, vec![frame()]).remove(0);
    let inside = |x: f64| NewBoardElement {
        frame_id: Some(f.clone()),
        ..sticky(x, 0.0, "in")
    };
    let ids = add(&mut s, &board, vec![inside(10.0), inside(300.0)]);
    delete(&mut s, &board, &[&f, &ids[1]]);
    let left = elements(&s, &board);
    assert_eq!(left.len(), 1);
    assert_eq!((left[0].frame_id.as_ref(), left[0].x), (None, 10.0));
    s.undo().unwrap();
    assert!(
        ids.iter()
            .all(|id| element(&s, &board, id).frame_id.as_ref() == Some(&f))
    );
}

#[test]
fn a_deleted_element_is_skipped_not_an_error() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    let ids = add(
        &mut s,
        &board,
        vec![sticky(0.0, 0.0, "a"), sticky(0.0, 0.0, "b")],
    );
    delete(&mut s, &board, &[&ids[0]]);
    let drag = |id: &Id| BoardElementUpdate {
        id: id.clone(),
        changes: vec![ElementChange::X(50.0)],
    };
    let changes = s
        .execute(Command::UpdateBoardElements {
            board_id: board.id.clone(),
            updates: ids.iter().map(drag).collect(),
        })
        .unwrap();
    assert_eq!(changes.board_elements.len(), 1);
    assert_eq!(element(&s, &board, &ids[1]).x, 50.0);
    assert!(delete(&mut s, &board, &[&ids[0]]).is_empty());
    assert!(
        s.execute(Command::DeleteBoardElements {
            board_id: board.id.clone(),
            ids: vec![new_id()],
        })
        .is_err(),
        "an element that never was is an error"
    );
}

#[test]
fn a_sticky_becomes_a_task_card_and_back() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    let id = add(&mut s, &board, vec![sticky(0.0, 0.0, "Call Ana")]).remove(0);
    let task_id = new_id();
    message(s.execute(update_cmd(
        &board,
        &id,
        vec![ElementChange::Kind(ElementKind::Task)],
    )));
    // One batch: the task and its card.
    s.execute_all(vec![
        Command::CreateTask {
            task: NewTask {
                id: Some(task_id.clone()),
                title: "Call Ana".into(),
                ..NewTask::default()
            },
        },
        update_cmd(
            &board,
            &id,
            vec![
                ElementChange::Kind(ElementKind::Task),
                ElementChange::RefId(task_id.clone()),
            ],
        ),
    ])
    .unwrap();
    let e = element(&s, &board, &id);
    assert_eq!(e.kind, ElementKind::Task);
    assert_eq!((e.ref_id.as_ref(), e.text), (Some(&task_id), None));

    // A deleted task leaves its card, and the card can still move.
    s.execute(Command::DeleteTask { id: task_id }).unwrap();
    update(&mut s, &board, &id, vec![ElementChange::X(9.0)]);
    s.undo().unwrap();
    s.undo().unwrap();
    s.undo().unwrap();
    let e = element(&s, &board, &id);
    assert_eq!(e.kind, ElementKind::Sticky);
    assert_eq!((e.ref_id, e.text.as_deref()), (None, Some("Call Ana")));
    assert!(s.snapshot().unwrap().tasks.is_empty());
}

#[test]
fn a_board_holds_at_most_twenty_thousand_elements() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    let many = vec![NewBoardElement::new(ElementKind::Text, 0.0, 0.0, 1.0, 1.0); 20_001];
    assert!(message(s.execute(add_cmd(&board, many))).contains("at most 20000"));
}

// ---------------------------------------------------------------------------------------
// Reads

#[test]
fn board_changes_lists_what_was_written_since() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    let other = add_board(&mut s, "Other");
    let ids = add(
        &mut s,
        &board,
        vec![
            sticky(0.0, 0.0, "a"),
            sticky(0.0, 0.0, "b"),
            sticky(0.0, 0.0, "c"),
        ],
    );
    let opened = s.board_elements(&board.id).unwrap();
    assert_eq!(opened.elements.len(), 3);
    assert_eq!(opened.head, s.last_seq().unwrap());
    let none = s.board_changes(&board.id, opened.head).unwrap();
    assert!(none.elements.is_empty());
    assert_eq!(none.head, opened.head);

    update(&mut s, &board, &ids[0], vec![ElementChange::X(1.0)]);
    update(&mut s, &board, &ids[0], vec![ElementChange::X(2.0)]);
    delete(&mut s, &board, &[&ids[1]]);
    add(&mut s, &other, vec![sticky(0.0, 0.0, "elsewhere")]);
    let since = s.board_changes(&board.id, opened.head).unwrap();
    assert_eq!(since.head, s.last_seq().unwrap());
    let got: Vec<(&Id, f64, bool)> = since
        .elements
        .iter()
        .map(|e| (&e.id, e.x, e.deleted_at.is_some()))
        .collect();
    assert_eq!(got, [(&ids[0], 2.0, false), (&ids[1], 0.0, true)]);
}

#[test]
fn elements_are_not_in_the_snapshot_but_their_board_is() {
    let mut s = store();
    let board = add_board(&mut s, "Board");
    let changes = s
        .execute(add_cmd(&board, vec![sticky(0.0, 0.0, "a")]))
        .unwrap();
    assert_eq!(changes.board_elements.len(), 1);
    assert!(changes.boards.is_empty(), "no op on the board itself");
    let json = serde_json::to_value(s.snapshot().unwrap()).unwrap();
    assert_eq!(json["boards"][0]["id"], board.id.as_str());
    assert!(json.get("board_elements").is_none());
    // Personal data without boards does not grow the snapshot at all.
    let empty = serde_json::to_value(store().snapshot().unwrap()).unwrap();
    assert!(empty.get("boards").is_none() && empty.get("board_folders").is_none());
}

#[test]
fn search_finds_titles_then_element_text() {
    let mut s = store();
    let retro = add_board(&mut s, "Quarterly retro");
    let plans = add_board(&mut s, "Plans");
    let ids = add(
        &mut s,
        &plans,
        vec![sticky(0.0, 0.0, "before the retro, book a room"), stroke()],
    );
    let hits = s.search_boards("retr", 10).unwrap();
    assert_eq!(hits.len(), 2);
    assert_eq!((&hits[0].board_id, &hits[0].element_id), (&retro.id, &None));
    assert_eq!(hits[1].board_id, plans.id);
    assert_eq!(hits[1].element_id.as_ref(), Some(&ids[0]));
    assert!(hits[1].snippet.contains("[retro]"), "{}", hits[1].snippet);
    assert_eq!(s.search_boards("retro", 1).unwrap().len(), 1);
    assert!(s.search_boards("  ", 10).unwrap().is_empty());
    assert!(s.search_boards("\"quoted", 10).unwrap().is_empty());

    // The index follows edits: text set, replaced, removed, and turned into a card.
    let text = |v: Option<&str>| vec![ElementChange::Text(v.map(Into::into))];
    update(&mut s, &plans, &ids[0], text(Some("cake")));
    assert_eq!(s.search_boards("retro", 10).unwrap().len(), 1);
    assert_eq!(s.search_boards("cake", 10).unwrap().len(), 1);
    update(&mut s, &plans, &ids[0], text(None));
    assert!(s.search_boards("cake", 10).unwrap().is_empty());
    s.undo().unwrap();
    assert_eq!(s.search_boards("cake", 10).unwrap().len(), 1);

    // Deleted elements, and everything on a deleted board, are not found.
    delete(&mut s, &plans, &[&ids[0]]);
    assert!(s.search_boards("cake", 10).unwrap().is_empty());
    s.undo().unwrap();
    s.execute(Command::DeleteBoard { id: plans.id }).unwrap();
    assert!(s.search_boards("cake", 10).unwrap().is_empty());
    s.undo().unwrap();
    assert_eq!(s.search_boards("cake", 10).unwrap().len(), 1);
}

#[test]
fn boards_showing_finds_the_cards_of_a_task_or_note() {
    let mut s = store();
    let (a, b) = (add_board(&mut s, "A"), add_board(&mut s, "B"));
    let t = task(&mut s, "T");
    let card = || NewBoardElement {
        ref_id: Some(t.id.clone()),
        ..NewBoardElement::new(ElementKind::Task, 0.0, 0.0, 260.0, 96.0)
    };
    let on_a = add(&mut s, &a, vec![card(), card(), sticky(0.0, 0.0, "T")]);
    let on_b = add(&mut s, &b, vec![card()]);
    let found = |s: &Store| {
        let mut out: Vec<Id> = s
            .boards_showing(&t.id)
            .unwrap()
            .into_iter()
            .map(|c| c.element_id)
            .collect();
        out.sort();
        out
    };
    let mut both = vec![on_a[0].clone(), on_b[0].clone()];
    both.sort();
    assert_eq!(found(&s), both, "each board once, by its lowest card");
    delete(&mut s, &a, &[&on_a[0]]);
    assert!(found(&s).contains(&on_a[1]));
    s.execute(Command::DeleteBoard { id: b.id }).unwrap();
    assert_eq!(found(&s), [on_a[1].clone()]);
    assert!(s.boards_showing(&new_id()).unwrap().is_empty());
}

// ---------------------------------------------------------------------------------------
// Images, export and import

#[test]
fn images_are_attachments_of_their_board() {
    let dir = std::env::temp_dir().join(format!("tm-boards-{}", new_id()));
    let mut s = store().with_files(&dir);
    let board = add_board(&mut s, "Board");
    let other = add_board(&mut s, "Other");
    let stored = s.files().unwrap().put_bytes(b"png").unwrap();
    let attach = |board: &Board, task_id: Option<Id>| Command::CreateAttachment {
        attachment: NewAttachment {
            id: None,
            task_id,
            meeting_id: None,
            note_id: None,
            board_id: Some(board.id.clone()),
            hash: stored.hash.clone(),
            name: "sketch.png".into(),
            mime: None,
            size: stored.size,
        },
    };
    let t = task(&mut s, "T");
    assert!(
        s.execute(attach(&board, Some(t.id))).is_err(),
        "one owner only"
    );
    let a = s
        .execute(attach(&board, None))
        .unwrap()
        .attachments
        .remove(0);
    assert_eq!(a.board_id.as_ref(), Some(&board.id));
    let image = |id: &Id| NewBoardElement {
        ref_id: Some(id.clone()),
        ..NewBoardElement::new(ElementKind::Image, 0.0, 0.0, 64.0, 64.0)
    };
    assert!(
        s.execute(add_cmd(&other, vec![image(&a.id)])).is_err(),
        "another board's attachment"
    );
    let id = add(&mut s, &board, vec![image(&a.id)]).remove(0);
    assert_eq!(s.snapshot().unwrap().attachments, vec![a.clone()]);
    assert!(s.file_in_use(&a.hash).unwrap());

    // Deleting the attachment leaves the image (a placeholder), which can still move.
    s.execute(Command::DeleteAttachment { id: a.id.clone() })
        .unwrap();
    update(&mut s, &board, &id, vec![ElementChange::X(5.0)]);
    s.undo().unwrap();
    s.undo().unwrap();

    // A deleted board hides its files, and they can be purged.
    s.execute(Command::DeleteBoard {
        id: board.id.clone(),
    })
    .unwrap();
    assert!(s.snapshot().unwrap().attachments.is_empty());
    assert!(!s.file_in_use(&a.hash).unwrap());
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn export_and_import_keep_boards() {
    let mut s = store();
    let folder = add_folder(&mut s, "Folder");
    let board = s
        .execute(Command::CreateBoard {
            board: NewBoard {
                title: "Kept".into(),
                folder_id: Some(folder.id),
                ..NewBoard::default()
            },
        })
        .unwrap()
        .boards
        .remove(0);
    let ids = add(
        &mut s,
        &board,
        vec![sticky(0.5, -0.25, "findable"), stroke(), frame()],
    );
    add(
        &mut s,
        &board,
        vec![connector(Some((&ids[0], Anchor::Top)), None)],
    );

    let file = s.export().unwrap();
    let mut there = store();
    add_board(&mut there, "Replaced");
    let summary = there.import(&file).unwrap();
    assert_eq!(summary.boards, 1);
    assert_eq!(there.snapshot().unwrap(), s.snapshot().unwrap());
    assert_eq!(elements(&there, &board), elements(&s, &board));
    let hits = there.search_boards("findable", 5).unwrap();
    assert_eq!(hits.len(), 1, "the search index is rebuilt");
    assert!(there.search_boards("Replaced", 5).unwrap().is_empty());
}

#[test]
fn commands_read_as_the_desktop_sends_them() {
    let mut s = store();
    let (board, e, frame) = (new_id(), new_id(), new_id());
    let mut run = |json: Value| {
        let command: Command = serde_json::from_value(json).unwrap();
        s.execute(command).unwrap()
    };
    run(serde_json::json!({ "type": "create_board",
        "board": { "id": board, "title": "", "folder_id": null, "rank": "a0" } }));
    run(
        serde_json::json!({ "type": "add_board_elements", "board_id": board, "elements": [
            { "id": e, "kind": "sticky", "rank": "a0", "x": 1, "y": 2.5, "w": 200, "h": 200,
              "rotation": 0, "locked": false, "fill_color": "yellow" },
            { "id": frame, "kind": "frame", "rank": "Zz", "x": 0, "y": 0, "w": 800, "h": 600,
              "rotation": 0, "locked": false, "text": "Ideas" },
        ] }),
    );
    let changed = run(
        serde_json::json!({ "type": "update_board_elements", "board_id": board, "updates": [
            { "id": e, "changes": [
                { "x": 3.125 }, { "rotation": 0.5 }, { "frame_id": frame }, { "text": "Hi" },
                { "fill_color": null }, { "font_size": 24 }, { "locked": true },
                { "rank": "a1" }, { "text_align": "left" },
            ] },
        ] }),
    );
    let got = &changed.board_elements[0];
    assert_eq!((got.x, got.y, got.rotation), (3.125, 2.5, 0.5));
    assert_eq!(got.frame_id.as_ref(), Some(&frame));
    assert_eq!((got.fill_color.as_ref(), got.font_size), (None, Some(24.0)));
    assert!(got.locked);
    run(
        serde_json::json!({ "type": "update_board_elements", "board_id": board, "updates": [
        { "id": e, "changes": [{ "frame_id": null }, { "text": null }] } ] }),
    );
    run(
        serde_json::json!({ "type": "update_board", "id": board, "changes": [
        { "title": "Plans" }, { "background": "grid" }, { "owner": null }, { "folder_id": null } ] }),
    );
    run(
        serde_json::json!({ "type": "delete_board_elements", "board_id": board, "ids": [e, frame] }),
    );
    let folder = new_id();
    run(serde_json::json!({ "type": "create_board_folder",
        "folder": { "id": folder, "name": "F", "parent_id": null, "rank": "a0" } }));
    run(
        serde_json::json!({ "type": "update_board_folder", "id": folder,
        "changes": [{ "parent_id": null }, { "name": "G" }] }),
    );
}

// ---------------------------------------------------------------------------------------
// Merges

/// Sends the device's unpushed ops to the server, then pulls everything new, in pages of
/// `page` ops.
fn sync_paged(device: &mut Store, server: &mut Store, page_size: u32) {
    loop {
        let page = device.outbox(page_size).unwrap();
        if !page.ops.is_empty() {
            server.apply_remote(page.ops, None).unwrap();
        }
        device.mark_pushed(page.last_seq).unwrap();
        if !page.more {
            break;
        }
    }
    loop {
        let page = server
            .ops_after(device.sync_cursor().unwrap(), page_size)
            .unwrap();
        device.apply_remote(page.ops, Some(page.last_seq)).unwrap();
        if !page.more {
            break;
        }
    }
}

fn sync(device: &mut Store, server: &mut Store) {
    sync_paged(device, server, 50);
}

fn rows(s: &Store) -> Value {
    let mut tables = s.export().unwrap().tables;
    tables.remove("ops");
    for list in tables.values_mut() {
        if let Value::Array(rows) = list {
            rows.sort_by_key(Value::to_string);
        }
    }
    Value::Object(tables)
}

/// Syncs until nothing new moves, then checks all replicas hold the same rows.
fn settle(devices: &mut [&mut Store], server: &mut Store) {
    for _ in 0..10 {
        for device in devices.iter_mut() {
            sync(device, server);
        }
        let head = server.last_seq().unwrap();
        let quiet = devices
            .iter()
            .all(|d| d.outbox(1).unwrap().ops.is_empty() && d.sync_cursor().unwrap() == head);
        if quiet {
            let expected = rows(server);
            for device in devices.iter() {
                assert_eq!(rows(device), expected, "replicas differ");
            }
            return;
        }
    }
    panic!("sync did not settle");
}

/// Two devices and a server holding the same board; `b`'s clock runs a minute ahead.
fn shared(elements: Vec<NewBoardElement>) -> (Store, Store, Store, Board, Vec<Id>) {
    let (mut a, mut b, mut server) = (store(), store(), store());
    let board = add_board(&mut a, "Shared");
    let ids = add(&mut a, &board, elements);
    settle(&mut [&mut a, &mut b], &mut server);
    b.set_clock_offset(LATER);
    (a, b, server, board, ids)
}

#[test]
fn a_move_and_a_recolour_both_survive() {
    let (mut a, mut b, mut server, board, ids) = shared(vec![sticky(0.0, 0.0, "x")]);
    update(
        &mut a,
        &board,
        &ids[0],
        vec![ElementChange::X(123.456), ElementChange::Y(7.0)],
    );
    update(
        &mut b,
        &board,
        &ids[0],
        vec![ElementChange::FillColor(Some("green".into()))],
    );
    settle(&mut [&mut a, &mut b], &mut server);
    let e = element(&a, &board, &ids[0]);
    assert_eq!((e.x, e.y), (123.456, 7.0));
    assert_eq!(e.fill_color.as_deref(), Some("green"));

    // The same field: the latest edit wins everywhere.
    let text = |v: &str| vec![ElementChange::Text(Some(v.into()))];
    update(&mut b, &board, &ids[0], text("later"));
    update(&mut a, &board, &ids[0], text("earlier"));
    settle(&mut [&mut a, &mut b], &mut server);
    assert_eq!(element(&a, &board, &ids[0]).text.as_deref(), Some("later"));
}

#[test]
fn fields_absent_from_a_create_merge_like_any_other() {
    let (mut a, mut b, mut server) = (store(), store(), store());
    let board = add_board(&mut a, "Board");
    let id = add(&mut a, &board, vec![stroke()]).remove(0);
    // An edit of fields the create left out, before the other replica has either.
    update(
        &mut a,
        &board,
        &id,
        vec![ElementChange::Rotation(0.5), ElementChange::Locked(true)],
    );
    settle(&mut [&mut a, &mut b], &mut server);
    let e = element(&b, &board, &id);
    assert_eq!((e.rotation, e.locked), (0.5, true));
    b.set_clock_offset(LATER);
    update(&mut b, &board, &id, vec![ElementChange::Rotation(1.0)]);
    update(&mut a, &board, &id, vec![ElementChange::Rotation(0.25)]);
    settle(&mut [&mut a, &mut b], &mut server);
    assert_eq!(element(&a, &board, &id).rotation, 1.0);
}

#[test]
fn a_delete_wins_over_a_later_edit() {
    let (mut a, mut b, mut server, board, ids) = shared(vec![sticky(0.0, 0.0, "x")]);
    delete(&mut a, &board, &[&ids[0]]);
    update(&mut b, &board, &ids[0], vec![ElementChange::X(9.0)]);
    settle(&mut [&mut a, &mut b], &mut server);
    assert!(elements(&a, &board).is_empty());
    assert!(elements(&b, &board).is_empty());
}

#[test]
fn an_element_put_on_a_deleted_board_comes_back_with_it() {
    let (mut a, mut b, mut server, board, _) = shared(vec![sticky(0.0, 0.0, "x")]);
    a.execute(Command::DeleteBoard {
        id: board.id.clone(),
    })
    .unwrap();
    add(&mut b, &board, vec![sticky(0.0, 0.0, "late")]);
    settle(&mut [&mut a, &mut b], &mut server);
    assert!(b.board_elements(&board.id).is_err());
    a.undo().unwrap();
    settle(&mut [&mut a, &mut b], &mut server);
    assert_eq!(elements(&b, &board).len(), 2);
}

#[test]
fn repair_takes_elements_out_of_a_deleted_frame() {
    let (mut a, mut b, mut server, board, ids) = shared(vec![frame(), sticky(40.0, 50.0, "x")]);
    delete(&mut a, &board, &[&ids[0]]);
    update(
        &mut b,
        &board,
        &ids[1],
        vec![ElementChange::FrameId(Some(ids[0].clone()))],
    );
    settle(&mut [&mut a, &mut b], &mut server);
    let e = element(&b, &board, &ids[1]);
    assert_eq!((e.frame_id, e.x, e.y), (None, 40.0, 50.0));
}

#[test]
fn repair_frees_a_connector_whose_element_is_gone() {
    let (mut a, mut b, mut server, board, ids) = shared(vec![
        sticky(0.0, 0.0, "a"),
        sticky(500.0, 400.0, "b"),
        connector(None, None),
    ]);
    // The element moves and goes on one device while the other attaches to it.
    update(&mut a, &board, &ids[0], vec![ElementChange::X(1000.0)]);
    delete(&mut a, &board, &[&ids[0]]);
    let end = |id: &Id, anchor| {
        Some(ConnectorEnd {
            id: id.clone(),
            anchor,
        })
    };
    update(
        &mut b,
        &board,
        &ids[2],
        vec![
            ElementChange::From(end(&ids[0], Anchor::Bottom)),
            ElementChange::To(end(&ids[1], Anchor::Center)),
        ],
    );
    settle(&mut [&mut a, &mut b], &mut server);
    let e = element(&a, &board, &ids[2]);
    assert_eq!((e.from_id, e.from_anchor), (None, None));
    assert_eq!(e.to_id.as_ref(), Some(&ids[1]));
    // From (1100, 100), the bottom of a where it last was, to (600, 450), b's centre.
    assert_eq!((e.x, e.y, e.w, e.h), (600.0, 100.0, 500.0, 350.0));
    // Start at the top right of the box, end at the bottom left.
    assert_eq!(e.points.as_deref(), Some("AYBAAP8/gEA="));
}

#[test]
fn repair_clears_a_deleted_owner_and_folder() {
    let (mut a, mut b, mut server, board, _) = shared(vec![frame()]);
    let folder = add_folder(&mut a, "Folder");
    let owner = task(&mut a, "Owner");
    settle(&mut [&mut a, &mut b], &mut server);
    // Here the device that deletes is the one whose clock runs ahead.
    a.execute(Command::UpdateBoard {
        id: board.id.clone(),
        changes: vec![
            BoardChange::FolderId(Some(folder.id.clone())),
            BoardChange::Owner(Some(BoardOwner::Task(owner.id.clone()))),
        ],
    })
    .unwrap();
    b.execute_all(vec![
        Command::DeleteBoardFolder { id: folder.id },
        Command::DeleteTask { id: owner.id },
    ])
    .unwrap();
    settle(&mut [&mut a, &mut b], &mut server);
    let board = a.snapshot().unwrap().boards.remove(0);
    assert_eq!((board.folder_id, board.task_id), (None, None));
}

#[test]
fn repair_unties_folders_moved_into_each_other_or_into_a_deleted_one() {
    let (mut a, mut b, mut server, _, _) = shared(vec![frame()]);
    let ids: Vec<Id> = ["One", "Two", "Gone", "Late"]
        .iter()
        .map(|name| add_folder(&mut a, name).id)
        .collect();
    settle(&mut [&mut a, &mut b], &mut server);
    nest(&mut a, &ids[0], Some(&ids[1])).unwrap();
    nest(&mut b, &ids[1], Some(&ids[0])).unwrap();
    a.execute(Command::DeleteBoardFolder { id: ids[2].clone() })
        .unwrap();
    nest(&mut b, &ids[3], Some(&ids[2])).unwrap();
    settle(&mut [&mut a, &mut b], &mut server);
    let folders = a.snapshot().unwrap().board_folders;
    let parent = |id: &Id| {
        folders
            .iter()
            .find(|f| f.id == *id)
            .unwrap()
            .parent_id
            .clone()
    };
    // The later move (b's clock runs ahead) stands.
    assert_eq!(parent(&ids[0]), None);
    assert_eq!(parent(&ids[1]).as_ref(), Some(&ids[0]));
    assert_eq!(parent(&ids[3]), None);
}

#[test]
fn a_team_board_never_keeps_a_deleted_owner() {
    let (mut a, mut b, mut server, board, _) = shared(vec![frame()]);
    let member = NewMember {
        id: new_id(),
        name: "Ana".into(),
        ..NewMember::default()
    };
    server.execute(Command::CreateMember { member }).unwrap();
    let owner = task(&mut a, "Owner");
    settle(&mut [&mut a, &mut b], &mut server);
    // The owner is chosen after the delete, by a member who has not seen it.
    a.execute(Command::DeleteTask {
        id: owner.id.clone(),
    })
    .unwrap();
    b.execute(Command::UpdateBoard {
        id: board.id.clone(),
        changes: vec![BoardChange::Owner(Some(BoardOwner::Task(owner.id)))],
    })
    .unwrap();
    settle(&mut [&mut a, &mut b], &mut server);
    assert_eq!(b.snapshot().unwrap().boards[0].task_id, None);
}

#[test]
fn pages_that_split_a_batch_need_no_repair() {
    let (mut a, mut server) = (store(), store());
    let board = add_board(&mut a, "Board");
    let (f, x, c) = (new_id(), new_id(), new_id());
    let with_id = |id: &Id, e: NewBoardElement| NewBoardElement {
        id: Some(id.clone()),
        ..e
    };
    // Everything points at something that comes later.
    add(
        &mut a,
        &board,
        vec![
            with_id(
                &c,
                connector(Some((&x, Anchor::Top)), Some((&f, Anchor::Top))),
            ),
            with_id(
                &x,
                NewBoardElement {
                    frame_id: Some(f.clone()),
                    ..sticky(0.0, 0.0, "x")
                },
            ),
            with_id(&f, frame()),
        ],
    );
    let mut b = store();
    sync_paged(&mut a, &mut server, 1);
    sync_paged(&mut b, &mut server, 1);
    delete(&mut a, &board, &[&f, &x]);
    sync_paged(&mut a, &mut server, 1);
    sync_paged(&mut b, &mut server, 1);
    a.undo().unwrap();
    sync_paged(&mut a, &mut server, 1);
    sync_paged(&mut b, &mut server, 1);
    assert_eq!(rows(&a), rows(&b));
    assert_eq!(server.last_seq().unwrap(), a.last_seq().unwrap());
    assert!(
        b.outbox(10).unwrap().ops.is_empty(),
        "no repair was written"
    );
    let e = element(&b, &board, &c);
    assert_eq!((e.from_id, e.to_id), (Some(x), Some(f)));
}

#[test]
fn board_changes_catches_up_after_a_pull() {
    let (mut a, mut b, mut server, board, ids) = shared(vec![sticky(0.0, 0.0, "x"), stroke()]);
    let head = b.board_elements(&board.id).unwrap().head;
    update(&mut a, &board, &ids[0], vec![ElementChange::X(1.0)]);
    delete(&mut a, &board, &[&ids[1]]);
    settle(&mut [&mut a, &mut b], &mut server);
    let since = b.board_changes(&board.id, head).unwrap();
    assert_eq!(since.elements.len(), 2);
    assert!(since.head > head);
}

#[test]
fn random_concurrent_edits_converge() {
    // A small deterministic generator (no dependency).
    let mut seed = 0x2545_f491_4f6c_dd1d_u64;
    let mut random = move |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        usize::try_from(seed % n as u64).unwrap()
    };
    let (mut a, mut b, mut server, board, _) = shared(vec![
        frame(),
        sticky(0.0, 0.0, "a"),
        sticky(300.0, 10.0, "b"),
        connector(None, None),
    ]);
    b.set_clock_offset(0);
    for round in 0..30 {
        for device in [&mut a, &mut b] {
            for _ in 0..3 {
                let live = elements(device, &board);
                let pick = |random: &mut dyn FnMut(usize) -> usize, kind: ElementKind| {
                    let of: Vec<_> = live.iter().filter(|e| e.kind == kind).collect();
                    (!of.is_empty()).then(|| of[random(of.len())].id.clone())
                };
                let sticky_id = pick(&mut random, ElementKind::Sticky);
                let frame_id = pick(&mut random, ElementKind::Frame);
                let connector_id = pick(&mut random, ElementKind::Connector);
                match (random(7), sticky_id, frame_id, connector_id) {
                    (0, _, _, _) => {
                        add(device, &board, vec![sticky(1.1, 2.2, "new"), frame()]);
                    }
                    (1, Some(s), Some(f), _) => {
                        update(device, &board, &s, vec![ElementChange::FrameId(Some(f))]);
                    }
                    (2, Some(s), _, Some(c)) => {
                        let end = ConnectorEnd {
                            id: s,
                            anchor: Anchor::Right,
                        };
                        update(device, &board, &c, vec![ElementChange::From(Some(end))]);
                    }
                    (3, Some(s), _, _) => {
                        let x = random(100_000) as f64 / 7.0;
                        update(device, &board, &s, vec![ElementChange::X(x)]);
                    }
                    (4, Some(s), _, _) => {
                        delete(device, &board, &[&s]);
                    }
                    (5, _, Some(f), _) => {
                        delete(device, &board, &[&f]);
                    }
                    (6, Some(s), _, _) => {
                        say(device, on_element(&board, &s, Some((0.3, 0.7)), "here"));
                    }
                    _ => {
                        device.undo().unwrap();
                    }
                }
            }
        }
        if round % 3 == 0 {
            settle(&mut [&mut a, &mut b], &mut server);
        }
    }
    settle(&mut [&mut a, &mut b], &mut server);
    let live = elements(&a, &board);
    for e in &live {
        for id in [&e.frame_id, &e.from_id, &e.to_id].into_iter().flatten() {
            assert!(live.iter().any(|o| o.id == *id), "{} dangles", e.id);
        }
    }
    let threads = comments(&a, &board);
    assert!(!threads.is_empty());
    for c in threads {
        let on = c.element_id.as_ref();
        assert!(
            on.is_none_or(|id| live.iter().any(|e| e.id == *id)),
            "a thread dangles"
        );
    }
}

// ---------------------------------------------------------------------------------------
// Comments (W7)

fn say(s: &mut Store, comment: NewBoardComment) -> BoardComment {
    s.execute(Command::CreateBoardComment { comment })
        .unwrap()
        .board_comments
        .remove(0)
}

fn at_point(board: &Board, x: f64, y: f64, body: &str) -> NewBoardComment {
    NewBoardComment {
        board_id: board.id.clone(),
        x: Some(x),
        y: Some(y),
        body: body.into(),
        ..NewBoardComment::default()
    }
}

fn on_element(board: &Board, id: &str, part: Option<(f64, f64)>, body: &str) -> NewBoardComment {
    NewBoardComment {
        board_id: board.id.clone(),
        element_id: Some(id.into()),
        x: part.map(|p| p.0),
        y: part.map(|p| p.1),
        body: body.into(),
        ..NewBoardComment::default()
    }
}

fn reply(root: &BoardComment, body: &str) -> NewBoardComment {
    NewBoardComment {
        board_id: root.board_id.clone(),
        parent_id: Some(root.id.clone()),
        body: body.into(),
        ..NewBoardComment::default()
    }
}

fn change_comment(s: &mut Store, id: &str, change: BoardCommentChange) -> Result<Changes> {
    s.execute(Command::UpdateBoardComment {
        id: id.into(),
        changes: vec![change],
    })
}

fn comments(s: &Store, board: &Board) -> Vec<BoardComment> {
    s.board_elements(&board.id).unwrap().comments
}

fn bodies(s: &Store, board: &Board) -> Vec<String> {
    comments(s, board).into_iter().map(|c| c.body).collect()
}

#[test]
fn threads_are_written_answered_resolved_and_undone() {
    let mut s = store();
    let board = add_board(&mut s, "Plans");
    let ids = add(&mut s, &board, vec![sticky(0.0, 0.0, "x")]);
    let root = say(
        &mut s,
        on_element(&board, &ids[0], Some((0.25, 0.5)), " Why? "),
    );
    assert_eq!(
        (root.body.as_str(), root.x, root.y),
        ("Why?", Some(0.25), Some(0.5))
    );
    let answer = say(&mut s, reply(&root, "Because"));
    assert_eq!(answer.parent_id.as_deref(), Some(root.id.as_str()));
    assert_eq!((answer.element_id, answer.x), (None, None));
    assert_eq!(bodies(&s, &board), ["Why?", "Because"]);

    let done = change_comment(&mut s, &root.id, BoardCommentChange::Resolved(true)).unwrap();
    assert!(done.board_comments[0].resolved_at.is_some());
    let again = change_comment(&mut s, &root.id, BoardCommentChange::Resolved(true)).unwrap();
    assert!(again.is_empty(), "nothing changed");
    change_comment(&mut s, &root.id, BoardCommentChange::Resolved(false)).unwrap();
    assert_eq!(comments(&s, &board)[0].resolved_at, None);
    s.undo().unwrap();
    assert!(comments(&s, &board)[0].resolved_at.is_some());
    s.undo().unwrap();

    change_comment(
        &mut s,
        &answer.id,
        BoardCommentChange::Body("It must".into()),
    )
    .unwrap();
    assert_eq!(bodies(&s, &board), ["Why?", "It must"]);

    // The first comment takes its thread along, in one op; undo brings it back.
    let before = s.last_seq().unwrap();
    s.execute(Command::DeleteBoardComment {
        id: root.id.clone(),
    })
    .unwrap();
    assert_eq!(s.last_seq().unwrap(), before + 1);
    // What is read meanwhile has the replies: undo tells only of the first comment.
    assert_eq!(bodies(&s, &board), ["It must"]);
    assert!(change_comment(&mut s, &answer.id, BoardCommentChange::Body("?".into())).is_err());
    let undone = s.undo().unwrap().unwrap();
    assert_eq!(undone.board_comments.len(), 1);
    assert_eq!(bodies(&s, &board), ["Why?", "It must"]);
    s.execute(Command::DeleteBoardComment { id: answer.id })
        .unwrap();
    assert_eq!(bodies(&s, &board), ["Why?"]);
}

#[test]
fn comment_input_is_checked() {
    let mut s = store();
    let board = add_board(&mut s, "A");
    let other = add_board(&mut s, "B");
    let ids = add(
        &mut s,
        &board,
        vec![sticky(0.0, 0.0, "x"), sticky(0.0, 0.0, "y")],
    );
    delete(&mut s, &board, &[&ids[1]]);
    let root = say(&mut s, at_point(&board, 1.0, 2.0, "root"));
    let answer = say(&mut s, reply(&root, "reply"));
    let nowhere = NewBoardComment {
        x: None,
        ..at_point(&board, 0.0, 0.0, "x")
    };
    let pinned_reply = NewBoardComment {
        x: Some(1.0),
        ..reply(&root, "x")
    };
    let elsewhere = NewBoardComment {
        board_id: other.id.clone(),
        ..reply(&root, "x")
    };
    for bad in [
        nowhere,
        pinned_reply,
        elsewhere,
        reply(&answer, "no replies to replies"),
        at_point(&board, f64::NAN, 0.0, "x"),
        at_point(&board, 1e9, 0.0, "x"),
        at_point(&board, 0.0, 0.0, "  "),
        on_element(&board, &ids[0], Some((1.5, 0.0)), "outside"),
        on_element(&board, &ids[1], None, "deleted"),
        on_element(&other, &ids[0], None, "another board's"),
        on_element(&board, &new_id(), None, "unknown"),
    ] {
        let refused = s.execute(Command::CreateBoardComment {
            comment: bad.clone(),
        });
        assert!(refused.is_err(), "{bad:?}");
    }
    assert!(change_comment(&mut s, &answer.id, BoardCommentChange::Resolved(true)).is_err());
    assert!(change_comment(&mut s, &root.id, BoardCommentChange::Body(" ".into())).is_err());
    s.execute(Command::DeleteBoard {
        id: board.id.clone(),
    })
    .unwrap();
    assert!(change_comment(&mut s, &root.id, BoardCommentChange::Resolved(true)).is_err());
}

#[test]
fn a_thread_on_a_deleted_element_stays_at_its_place() {
    let mut s = store();
    let board = add_board(&mut s, "Plans");
    let ids = add(
        &mut s,
        &board,
        vec![
            NewBoardElement {
                rotation: std::f64::consts::FRAC_PI_2,
                ..sticky(100.0, 100.0, "x")
            },
            sticky(1000.0, 0.0, "y"),
        ],
    );
    let line = add(
        &mut s,
        &board,
        vec![connector(
            Some((&ids[1], Anchor::Center)),
            Some((&ids[0], Anchor::Center)),
        )],
    );
    let corner = say(&mut s, on_element(&board, &ids[0], None, "corner"));
    let inside = say(
        &mut s,
        on_element(&board, &ids[0], Some((0.0, 0.5)), "left"),
    );
    let on_line = say(&mut s, on_element(&board, &line[0], None, "line"));
    let place = |s: &Store, c: &BoardComment| {
        let c = comments(s, &board)
            .into_iter()
            .find(|o| o.id == c.id)
            .unwrap();
        (c.element_id, c.x.unwrap().round(), c.y.unwrap().round())
    };
    delete(&mut s, &board, &[&line[0]]);
    assert_eq!(place(&s, &on_line), (None, 650.0, 100.0), "half way");
    delete(&mut s, &board, &[&ids[0]]);
    // 200 x 100 around (200, 150), turned a quarter to the right.
    assert_eq!(place(&s, &corner), (None, 250.0, 250.0));
    assert_eq!(place(&s, &inside), (None, 200.0, 50.0));
    s.undo().unwrap();
    let back = comments(&s, &board);
    let corner = back.iter().find(|c| c.id == corner.id).unwrap();
    assert_eq!(
        (corner.element_id.as_ref(), corner.x),
        (Some(&ids[0]), None)
    );
}

#[test]
fn board_changes_tell_of_comments() {
    let mut s = store();
    let board = add_board(&mut s, "Plans");
    let first = say(&mut s, at_point(&board, 0.0, 0.0, "first"));
    let head = s.board_elements(&board.id).unwrap().head;
    let second = say(&mut s, reply(&first, "second"));
    s.execute(Command::DeleteBoardComment {
        id: first.id.clone(),
    })
    .unwrap();
    let since = s.board_changes(&board.id, head).unwrap().comments;
    let seen: Vec<_> = since
        .iter()
        .map(|c| (&c.id, c.deleted_at.is_some()))
        .collect();
    assert_eq!(seen, [(&first.id, true), (&second.id, false)]);
}

#[test]
fn repair_frees_a_thread_whose_element_is_gone() {
    let (mut a, mut b, mut server, board, ids) = shared(vec![sticky(10.0, 20.0, "x")]);
    delete(&mut a, &board, &[&ids[0]]);
    say(&mut b, on_element(&board, &ids[0], None, "on it"));
    settle(&mut [&mut a, &mut b], &mut server);
    let [c] = &comments(&a, &board)[..] else {
        panic!("one comment")
    };
    assert_eq!((&c.element_id, c.x, c.y), (&None, Some(210.0), Some(20.0)));
}

#[test]
fn comments_read_as_the_desktop_sends_them() {
    let mut s = store();
    let board = add_board(&mut s, "Plans");
    let (root, answer) = (new_id(), new_id());
    for json in [
        serde_json::json!({ "type": "create_board_comment", "comment":
            { "id": root, "board_id": board.id, "x": 1.5, "y": 2, "body": "Hi" } }),
        serde_json::json!({ "type": "create_board_comment", "comment":
            { "id": answer, "board_id": board.id, "parent_id": root, "body": "Ho" } }),
        serde_json::json!({ "type": "update_board_comment", "id": root,
            "changes": [{ "resolved": true }, { "body": "Hey" }] }),
        serde_json::json!({ "type": "delete_board_comment", "id": answer }),
    ] {
        let command: Command = serde_json::from_value(json).unwrap();
        s.execute(command).unwrap();
    }
    assert_eq!(bodies(&s, &board), ["Hey"]);
}
