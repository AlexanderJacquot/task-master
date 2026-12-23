//! Performance budget (plan section 5): 10,000 tasks hydrate in under 300 ms.
//! Ignored by default; run in release mode:
//!
//! ```sh
//! cargo test --release -p taskmaster-core --test perf -- --ignored --nocapture
//! ```

use std::time::{Duration, Instant};

use taskmaster_core::*;

const TASKS: usize = 10_000;
const HYDRATE_BUDGET: Duration = Duration::from_millis(300);

fn seeded() -> Store {
    let mut s = Store::open_in_memory().unwrap();
    let projects: Vec<Id> = (0..20)
        .map(|i| {
            s.execute(Command::CreateProject {
                project: NewProject {
                    id: None,
                    name: format!("Project {i}"),
                    parent_id: None,
                    color: None,
                    icon: None,
                    rank: None,
                },
            })
            .unwrap()
            .projects[0]
                .id
                .clone()
        })
        .collect();
    let tags: Vec<Id> = (0..10)
        .map(|i| {
            s.execute(Command::CreateTag {
                tag: NewTag {
                    id: None,
                    name: format!("tag{i}"),
                    color: None,
                },
            })
            .unwrap()
            .tags[0]
                .id
                .clone()
        })
        .collect();
    for chunk in (0..TASKS).collect::<Vec<_>>().chunks(1000) {
        let batch = chunk
            .iter()
            .map(|&i| Command::CreateTask {
                task: NewTask {
                    title: format!("Task number {i} with a realistic title"),
                    description: "Some notes in **markdown**, a few lines long.\n- one\n- two"
                        .into(),
                    project_id: (i % 5 != 0).then(|| projects[i % projects.len()].clone()),
                    tag_ids: vec![tags[i % tags.len()].clone()],
                    due_date: (i % 4 == 0).then(|| "2026-12-01".into()),
                    ..NewTask::default()
                },
            })
            .collect();
        s.execute_all(batch).unwrap();
    }
    s
}

#[test]
#[ignore = "performance budget; run in release with --ignored"]
fn hydrating_10k_tasks_stays_within_budget() {
    let s = seeded();
    let mut best = Duration::MAX;
    for _ in 0..5 {
        let start = Instant::now();
        let snapshot = s.snapshot().unwrap();
        // What the IPC layer does before the UI parses it.
        let json = serde_json::to_string(&snapshot).unwrap();
        let elapsed = start.elapsed();
        assert_eq!(snapshot.tasks.len(), TASKS);
        assert!(json.len() > 1_000_000);
        best = best.min(elapsed);
    }
    println!("hydrate 10k tasks (snapshot + JSON): best of 5 = {best:?}");
    assert!(
        best < HYDRATE_BUDGET,
        "{best:?} is over the {HYDRATE_BUDGET:?} budget"
    );
}

#[test]
#[ignore = "performance budget; run in release with --ignored"]
fn a_write_on_a_10k_database_is_fast() {
    let mut s = seeded();
    let id = s.snapshot().unwrap().tasks[TASKS / 2].id.clone();
    let start = Instant::now();
    for i in 0..100 {
        s.execute(Command::UpdateTask {
            id: id.clone(),
            changes: vec![TaskChange::Title(format!("Renamed {i}"))],
        })
        .unwrap();
    }
    let each = start.elapsed() / 100;
    println!("update on a 10k database: {each:?} per write");
    assert!(each < Duration::from_millis(20));
}

/// Undo and redo also check the whole store stays coherent (`history::replay`).
#[test]
#[ignore = "performance budget; run in release with --ignored"]
fn undo_and_redo_on_a_10k_database_are_fast() {
    let mut s = seeded();
    let id = s.snapshot().unwrap().tasks[TASKS / 2].id.clone();
    for i in 0..50 {
        s.execute(Command::UpdateTask {
            id: id.clone(),
            changes: vec![TaskChange::Title(format!("Renamed {i}"))],
        })
        .unwrap();
    }
    let start = Instant::now();
    for _ in 0..50 {
        s.undo().unwrap().unwrap();
    }
    for _ in 0..50 {
        s.redo().unwrap().unwrap();
    }
    let each = start.elapsed() / 100;
    println!("undo or redo on a 10k database: {each:?} each");
    assert!(each < Duration::from_millis(20));
}

const BOARD_ELEMENTS: usize = 5_000;
const BOARD_READ_BUDGET: Duration = Duration::from_millis(50);

/// 5,000 elements: 2,000 strokes of 100 points, 2,000 stickies, 1,000 shapes.
fn board(s: &mut Store) -> Id {
    let board = s
        .execute(Command::CreateBoard {
            board: NewBoard::default(),
        })
        .unwrap()
        .boards
        .remove(0);
    // Format 1, then 100 points one step apart.
    let points = format!("AQAA{}", "AgIC".repeat(66));
    let elements = (0..BOARD_ELEMENTS)
        .map(|i| {
            let (x, y) = ((i % 100) as f64 * 250.5, (i / 100) as f64 * 130.25);
            match i % 5 {
                0 | 1 => NewBoardElement {
                    points: Some(points.clone()),
                    stroke_color: Some("ink".into()),
                    stroke_width: Some(3.0),
                    ..NewBoardElement::new(ElementKind::Stroke, x, y, 180.0, 90.0)
                },
                2 | 3 => NewBoardElement {
                    text: Some(format!("An idea on sticky number {i}, a line or two long")),
                    fill_color: Some("yellow".into()),
                    ..NewBoardElement::new(ElementKind::Sticky, x, y, 200.0, 120.0)
                },
                _ => NewBoardElement {
                    shape: Some(ElementShape::Rect),
                    ..NewBoardElement::new(ElementKind::Shape, x, y, 100.0, 100.0)
                },
            }
        })
        .collect();
    let start = Instant::now();
    s.execute(Command::AddBoardElements {
        board_id: board.id.clone(),
        elements,
    })
    .unwrap();
    println!("added {BOARD_ELEMENTS} elements in {:?}", start.elapsed());
    board.id
}

fn fastest(mut f: impl FnMut()) -> Duration {
    (0..5)
        .map(|_| {
            let start = Instant::now();
            f();
            start.elapsed()
        })
        .min()
        .unwrap()
}

#[test]
#[ignore = "performance budget; run in release mode"]
fn a_board_of_5000_elements_reads_within_budget() {
    let path = std::env::temp_dir().join(format!("tm-perf-{}/db.sqlite", new_id()));
    let mut s = Store::open(&path).unwrap();
    let empty = std::fs::metadata(&path).unwrap().len();
    let id = board(&mut s);

    let read = fastest(|| assert_eq!(s.board_elements(&id).unwrap().elements.len(), 5_000));
    println!("board_elements: {read:?}");

    let content = s.board_elements(&id).unwrap();
    let updates: Vec<_> = content.elements[..50]
        .iter()
        .map(|e| BoardElementUpdate {
            id: e.id.clone(),
            changes: vec![ElementChange::X(e.x + 1.0), ElementChange::Y(e.y + 1.0)],
        })
        .collect();
    let start = Instant::now();
    s.execute(Command::UpdateBoardElements {
        board_id: id.clone(),
        updates,
    })
    .unwrap();
    println!("drag of 50: {:?}", start.elapsed());
    let catch_up = fastest(|| {
        assert_eq!(
            s.board_changes(&id, content.head).unwrap().elements.len(),
            50
        );
    });
    println!("board_changes: {catch_up:?}");
    let search = fastest(|| assert_eq!(s.search_boards("idea", 20).unwrap().len(), 20));
    println!("search: {search:?}");
    s.backup_to(path.with_file_name("copy.sqlite")).unwrap();
    let size = std::fs::metadata(path.with_file_name("copy.sqlite"))
        .unwrap()
        .len();
    println!(
        "database grew by {} KB",
        (size.saturating_sub(empty)) / 1024
    );
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
    assert!(read < BOARD_READ_BUDGET, "{read:?}");
    assert!(catch_up < BOARD_READ_BUDGET, "{catch_up:?}");
}

#[test]
#[ignore = "performance budget; run in release mode"]
fn boards_do_not_slow_the_snapshot_or_a_pull() {
    let mut s = Store::open_in_memory().unwrap();
    for _ in 0..20 {
        board(&mut s);
    }
    let snapshot = fastest(|| assert_eq!(s.snapshot().unwrap().boards.len(), 20));
    println!("snapshot with 100,000 board elements: {snapshot:?}");
    assert!(snapshot < Duration::from_millis(10), "{snapshot:?}");
    // A pull that touches no board reads no element.
    let mut other = Store::open_in_memory().unwrap();
    let mut pull = Duration::MAX;
    for i in 0..5 {
        other
            .execute(Command::CreateTag {
                tag: NewTag {
                    name: format!("t{i}"),
                    ..NewTag::default()
                },
            })
            .unwrap();
        let page = other.outbox(10).unwrap();
        other.mark_pushed(page.last_seq).unwrap();
        let start = Instant::now();
        s.apply_remote(page.ops, None).unwrap();
        pull = pull.min(start.elapsed());
    }
    println!("pull of one op: {pull:?}");
    assert!(pull < Duration::from_millis(10), "{pull:?}");
}

#[test]
#[ignore = "performance budget; run in release mode"]
fn notices_do_not_read_the_boards() {
    let (ada, bob) = (new_id(), new_id());
    let mut s = Store::open_in_memory().unwrap();
    s.set_author(Some(ada.clone()));
    for (id, name) in [(&ada, "Ada"), (&bob, "Bob")] {
        s.execute_without_undo(vec![Command::CreateMember {
            member: NewMember {
                id: id.clone(),
                name: name.into(),
                ..NewMember::default()
            },
        }])
        .unwrap();
    }
    s.set_author(Some(bob));
    let mut id = String::new();
    for _ in 0..20 {
        id = board(&mut s);
    }
    s.execute(Command::CreateBoardComment {
        comment: NewBoardComment {
            board_id: id,
            x: Some(0.0),
            y: Some(0.0),
            body: "@Ada look".into(),
            ..NewBoardComment::default()
        },
    })
    .unwrap();
    s.set_author(Some(ada));
    let read = fastest(|| assert_eq!(s.notices(0, 50).unwrap().len(), 1));
    println!("notices among 100,000 board ops: {read:?}");
    assert!(read < Duration::from_millis(5), "{read:?}");
}
