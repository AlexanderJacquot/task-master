//! Boards made from templates (ADR 043, W9).

use std::collections::HashSet;
use std::fmt::Write;

use taskmaster_core::*;

fn store() -> Store {
    Store::open_in_memory().unwrap()
}

fn make(s: &mut Store, template: BoardTemplate, board: NewBoard) -> Board {
    s.execute(Command::CreateBoardFromTemplate { template, board })
        .unwrap()
        .boards
        .remove(0)
}

fn built_in(key: &str) -> BoardTemplate {
    BoardTemplate::BuiltIn(key.into())
}

fn elements(s: &Store, board: &Board) -> Vec<BoardElement> {
    s.board_elements(&board.id).unwrap().elements
}

fn new_task(s: &mut Store, title: &str) -> Task {
    let task = NewTask {
        title: title.into(),
        ..NewTask::default()
    };
    s.execute(Command::CreateTask { task })
        .unwrap()
        .tasks
        .remove(0)
}

fn element(kind: ElementKind, x: f64) -> NewBoardElement {
    NewBoardElement {
        id: Some(new_id()),
        ..NewBoardElement::new(kind, x, 0.0, 100.0, 100.0)
    }
}

fn card(kind: ElementKind, x: f64, ref_id: &str) -> NewBoardElement {
    NewBoardElement {
        ref_id: Some(ref_id.into()),
        ..element(kind, x)
    }
}

/// A board as text, with ids by their order.
fn drawn(board: &Board, elements: &[BoardElement]) -> String {
    let name = |id: &Option<Id>| {
        id.as_ref().map(|id| {
            let at = elements.iter().position(|e| e.id == *id);
            at.map_or("?".into(), |at| format!("#{at}"))
        })
    };
    let mut out = format!("{} ({})\n", board.title, board.background.as_str());
    for (at, e) in elements.iter().enumerate() {
        write!(
            out,
            "#{at} {} {},{} {}x{}",
            e.kind.as_str(),
            e.x,
            e.y,
            e.w,
            e.h
        )
        .unwrap();
        if let Some(shape) = e.shape {
            write!(out, " {}", shape.as_str()).unwrap();
        }
        if let Some(fill) = &e.fill_color {
            write!(out, " {fill}").unwrap();
        }
        if let Some(text) = &e.text {
            write!(out, " {text:?}").unwrap();
        }
        if let Some(frame) = name(&e.frame_id) {
            write!(out, " in {frame}").unwrap();
        }
        if let (Some(from), Some(to)) = (name(&e.from_id), name(&e.to_id)) {
            write!(out, " {from} -> {to}").unwrap();
        }
        out.push('\n');
    }
    out
}

#[test]
fn every_built_in_template_makes_a_board() {
    let mut all = String::new();
    for template in built_in_templates().unwrap() {
        assert!(!template.about.is_empty());
        let mut s = store();
        let before = s.last_seq().unwrap();
        let board = make(&mut s, built_in(template.key), NewBoard::default());
        assert_eq!(board.title, template.name);
        assert!(!board.is_template);
        let made = elements(&s, &board);
        for e in &made {
            for id in [&e.frame_id, &e.from_id, &e.to_id].into_iter().flatten() {
                assert!(made.iter().any(|o| o.id == *id), "{}: {id}", template.key);
            }
        }
        // One step: undo takes all of it.
        s.undo().unwrap();
        assert!(s.board_elements(&board.id).is_err());
        s.redo().unwrap();
        assert_eq!(elements(&s, &board).len(), made.len());
        assert!(s.last_seq().unwrap() > before);
        writeln!(all, "== {}\n{}", template.key, drawn(&board, &made)).unwrap();
    }
    insta::assert_snapshot!(all);
}

#[test]
fn a_board_from_a_template_has_ids_of_its_own() {
    let mut s = store();
    let first = make(&mut s, built_in("mind_map"), NewBoard::default());
    let second = make(
        &mut s,
        built_in("mind_map"),
        NewBoard {
            title: "Mine".into(),
            background: Some(BoardBackground::Grid),
            ..NewBoard::default()
        },
    );
    assert_eq!(
        (second.title.as_str(), second.background),
        ("Mine", BoardBackground::Grid)
    );
    let ids = |b: &Board| {
        elements(&s, b)
            .into_iter()
            .map(|e| e.id)
            .collect::<HashSet<_>>()
    };
    assert!(ids(&first).is_disjoint(&ids(&second)));
    assert!(
        s.execute(Command::CreateBoardFromTemplate {
            template: built_in("nothing"),
            board: NewBoard::default(),
        })
        .is_err()
    );
}

#[test]
fn a_board_becomes_a_template_and_back() {
    let dir = std::env::temp_dir().join(format!("tm-templates-{}", new_id()));
    let mut s = store().with_files(&dir);
    let stored = s.files().unwrap().put_bytes(b"png").unwrap();
    let done = new_task(&mut s, "Done with");
    let kept = new_task(&mut s, "Kept");
    let board = make(&mut s, built_in("kanban"), NewBoard::default());
    let (gone, card, image) = (
        card(ElementKind::Task, 2000.0, &done.id),
        card(ElementKind::Task, 2200.0, &kept.id),
        new_id(),
    );
    let picture = |x| NewBoardElement {
        ref_id: Some(image.clone()),
        ..element(ElementKind::Image, x)
    };
    let link = NewBoardElement {
        from: Some(ConnectorEnd {
            id: gone.id.clone().unwrap(),
            anchor: Anchor::Right,
        }),
        to: Some(ConnectorEnd {
            id: card.id.clone().unwrap(),
            anchor: Anchor::Left,
        }),
        ..element(ElementKind::Connector, 0.0)
    };
    let added = vec![gone, card, link, picture(2400.0), picture(2600.0)];
    s.execute_all(vec![
        Command::CreateAttachment {
            attachment: NewAttachment {
                id: Some(image.clone()),
                task_id: None,
                meeting_id: None,
                note_id: None,
                board_id: Some(board.id.clone()),
                hash: stored.hash.clone(),
                name: "plan.png".into(),
                mime: None,
                size: stored.size,
            },
        },
        Command::AddBoardElements {
            board_id: board.id.clone(),
            elements: added,
        },
    ])
    .unwrap();
    s.execute(Command::DeleteTask { id: done.id }).unwrap();

    let template = make(
        &mut s,
        BoardTemplate::Board(board.id.clone()),
        NewBoard {
            is_template: true,
            ..NewBoard::default()
        },
    );
    assert!(template.is_template);
    assert_eq!(template.title, board.title);
    let copy = elements(&s, &template);
    assert_eq!(copy.len(), elements(&s, &board).len());
    let of = |kind| copy.iter().filter(move |e| e.kind == kind);
    // The deleted task's card is an empty sticky, and the connector still starts there.
    let [card] = &of(ElementKind::Task).collect::<Vec<_>>()[..] else {
        panic!("one card")
    };
    assert_eq!(card.ref_id, Some(kept.id));
    let [link] = &of(ElementKind::Connector).collect::<Vec<_>>()[..] else {
        panic!("one connector")
    };
    let start = copy
        .iter()
        .find(|e| Some(&e.id) == link.from_id.as_ref())
        .unwrap();
    assert_eq!(
        (start.kind, start.x, &start.text),
        (ElementKind::Sticky, 2000.0, &None)
    );
    // Both pictures are one file of the copy's own.
    let files: HashSet<_> = of(ElementKind::Image)
        .map(|e| e.ref_id.clone().unwrap())
        .collect();
    let [file] = &files.into_iter().collect::<Vec<_>>()[..] else {
        panic!("one file")
    };
    assert_ne!(*file, image);
    let file = s.attachment(file).unwrap();
    assert_eq!(
        (file.board_id, file.hash),
        (Some(template.id.clone()), stored.hash)
    );

    let again = make(
        &mut s,
        BoardTemplate::Board(template.id.clone()),
        NewBoard::default(),
    );
    assert!(!again.is_template);
    assert_eq!(elements(&s, &again).len(), copy.len());
    s.execute(Command::DeleteBoard {
        id: template.id.clone(),
    })
    .unwrap();
    assert!(
        s.execute(Command::CreateBoardFromTemplate {
            template: BoardTemplate::Board(template.id),
            board: NewBoard::default(),
        })
        .is_err()
    );
    assert_eq!(elements(&s, &again).len(), copy.len());
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn an_empty_board_is_a_template_too() {
    let mut s = store();
    let empty = s
        .execute(Command::CreateBoard {
            board: NewBoard::default(),
        })
        .unwrap()
        .boards
        .remove(0);
    let copy = make(&mut s, BoardTemplate::Board(empty.id), NewBoard::default());
    assert!(elements(&s, &copy).is_empty());
}

#[test]
fn commands_read_as_the_desktop_sends_them() {
    let mut s = store();
    let id = new_id();
    for json in [
        serde_json::json!({ "type": "create_board_from_template",
            "template": { "built_in": "week" }, "board": { "id": id, "title": "W49" } }),
        serde_json::json!({ "type": "create_board_from_template",
            "template": { "board": id }, "board": { "is_template": true } }),
    ] {
        s.execute(serde_json::from_value(json).unwrap()).unwrap();
    }
    let snapshot = s.snapshot().unwrap();
    let made: Vec<_> = snapshot
        .boards
        .iter()
        .map(|b| (b.title.as_str(), b.is_template))
        .collect();
    assert_eq!(made, [("W49", false), ("W49", true)]);
}
