//! Stress test of the command layer: long random sequences of commands, valid and not,
//! single and batched, against invariants that must hold after every step:
//!
//! - a refused command (or batch) changes nothing;
//! - the snapshot stays coherent (no parent cycle, no live row pointing at a deleted
//!   container, no task depending on itself);
//! - undo walks back through every recorded state exactly, and redo forward again.
//!
//! Randomness comes from a seeded xorshift generator, so a failure names the seed and
//! step that reproduce it.

use std::collections::{HashMap, HashSet};

use taskmaster_core::*;

const STATUSES: [&str; 4] = [
    "00000000-0000-7000-8000-000000000001",
    "00000000-0000-7000-8000-000000000002",
    "00000000-0000-7000-8000-000000000003",
    "00000000-0000-7000-8000-000000000005",
];

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }
    fn chance(&mut self, percent: u64) -> bool {
        self.next() % 100 < percent
    }
    fn pick<T: Clone>(&mut self, items: &[T]) -> Option<T> {
        (!items.is_empty()).then(|| items[self.below(items.len())].clone())
    }
}

/// Ids seen so far, live or not: picking a deleted one now and then exercises refusals.
#[derive(Default)]
struct Seen {
    tasks: Vec<Id>,
    projects: Vec<Id>,
    epics: Vec<Id>,
    tags: Vec<Id>,
    blocks: Vec<Id>,
    notes: Vec<Id>,
    folders: Vec<Id>,
}

impl Seen {
    fn learn(&mut self, c: &Changes) {
        fn add(list: &mut Vec<Id>, id: &Id) {
            if !list.contains(id) {
                list.push(id.clone());
            }
        }
        c.tasks.iter().for_each(|t| add(&mut self.tasks, &t.id));
        c.projects
            .iter()
            .for_each(|p| add(&mut self.projects, &p.id));
        c.epics.iter().for_each(|e| add(&mut self.epics, &e.id));
        c.tags.iter().for_each(|t| add(&mut self.tags, &t.id));
        c.time_blocks
            .iter()
            .for_each(|b| add(&mut self.blocks, &b.id));
        c.notes.iter().for_each(|n| add(&mut self.notes, &n.id));
        c.note_folders
            .iter()
            .for_each(|f| add(&mut self.folders, &f.id));
    }
}

const TITLES: [&str; 8] = [
    "Write report",
    "",
    "   ",
    "émoji 🎉 ünïcödé",
    "a\u{0301}\u{0301}\u{0301}",
    "#tag !high tomorrow",
    "x",
    "Right-to-left \u{202e} text",
];

const DATES: [Option<&str>; 8] = [
    None,
    Some("2026-12-31"),
    Some("2027-01-01"),
    Some("2028-02-29"),
    Some("2027-02-29"),
    Some("2026-13-01"),
    Some("not a date"),
    Some("2026-1-5"),
];

/// Mostly valid dates (or none), sometimes invalid ones.
fn date(rng: &mut Rng) -> Option<String> {
    let pool = if rng.chance(80) {
        &DATES[..4]
    } else {
        &DATES[..]
    };
    rng.pick(pool).flatten().map(str::to_owned)
}

fn opt<T: Clone>(rng: &mut Rng, items: &[T]) -> Option<T> {
    if rng.chance(30) {
        None
    } else {
        rng.pick(items)
    }
}

/// Mostly live ids, sometimes any id ever seen (deleted ones too).
fn mix(rng: &mut Rng, live: &[Id], all: &[Id]) -> Vec<Id> {
    if rng.chance(85) {
        live.to_vec()
    } else {
        all.to_vec()
    }
}

fn command(rng: &mut Rng, all: &Seen, snap: &Snapshot) -> Command {
    let ids = |v: Vec<&Id>| v.into_iter().cloned().collect::<Vec<_>>();
    let live = Seen {
        tasks: ids(snap.tasks.iter().map(|t| &t.id).collect()),
        projects: ids(snap.projects.iter().map(|p| &p.id).collect()),
        epics: ids(snap.epics.iter().map(|e| &e.id).collect()),
        tags: ids(snap.tags.iter().map(|t| &t.id).collect()),
        blocks: ids(snap.time_blocks.iter().map(|b| &b.id).collect()),
        notes: ids(snap.notes.iter().map(|n| &n.id).collect()),
        folders: ids(snap.note_folders.iter().map(|f| &f.id).collect()),
    };
    let seen = &Seen {
        tasks: mix(rng, &live.tasks, &all.tasks),
        projects: mix(rng, &live.projects, &all.projects),
        epics: mix(rng, &live.epics, &all.epics),
        tags: mix(rng, &live.tags, &all.tags),
        blocks: mix(rng, &live.blocks, &all.blocks),
        notes: mix(rng, &live.notes, &all.notes),
        folders: mix(rng, &live.folders, &all.folders),
    };
    let live_tasks: Vec<Id> = snap.tasks.iter().map(|t| t.id.clone()).collect();
    // Mostly live ids, sometimes any id ever seen (deleted ones too).
    let task = |rng: &mut Rng| {
        if rng.chance(85) {
            rng.pick(&live_tasks)
        } else {
            rng.pick(&all.tasks)
        }
        .unwrap_or_else(new_id)
    };
    let title = |rng: &mut Rng| {
        if rng.chance(75) {
            format!("Item {}", rng.below(100))
        } else {
            rng.pick(&TITLES).unwrap().to_owned()
        }
    };
    // Nothing to act on yet: create something first.
    let roll = if live_tasks.is_empty() {
        0
    } else {
        rng.below(30)
    };
    match roll {
        0..=5 => Command::CreateTask {
            task: NewTask {
                title: title(rng),
                project_id: opt(rng, &seen.projects),
                epic_id: opt(rng, &seen.epics),
                parent_id: if rng.chance(40) {
                    opt(rng, &seen.tasks)
                } else {
                    None
                },
                status_id: opt(rng, &STATUSES).map(str::to_owned),
                due_date: date(rng),
                today_on: date(rng),
                estimate_min: rng.pick(&[None, Some(30), Some(0), Some(-5)]).unwrap(),
                tag_ids: if rng.chance(50) {
                    opt(rng, &seen.tags).into_iter().collect()
                } else {
                    vec![]
                },
                ..NewTask::default()
            },
        },
        6..=9 => {
            let change = match rng.below(9) {
                0 => TaskChange::Title(title(rng)),
                1 => TaskChange::DueDate(date(rng)),
                2 => TaskChange::TodayOn(date(rng)),
                3 => TaskChange::ProjectId(opt(rng, &seen.projects)),
                4 => TaskChange::EpicId(opt(rng, &seen.epics)),
                5 => TaskChange::StatusId(rng.pick(&STATUSES).unwrap().to_owned()),
                6 => TaskChange::DependencyIds(
                    (0..rng.below(3)).map(|_| task(rng)).collect::<Vec<_>>(),
                ),
                7 => TaskChange::EstimateMin(rng.pick(&[None, Some(15), Some(-1)]).unwrap()),
                _ => TaskChange::Priority(
                    rng.pick(&[Priority::Urgent, Priority::High, Priority::Low])
                        .unwrap(),
                ),
            };
            Command::UpdateTask {
                id: task(rng),
                changes: vec![change],
            }
        }
        10 | 11 => {
            let status = rng.pick(&STATUSES).unwrap();
            let mut column: Vec<&Task> = snap
                .tasks
                .iter()
                .filter(|t| t.status_id == status)
                .collect();
            column.sort_by(|a, b| a.rank.cmp(&b.rank));
            let at = rng.below(column.len() + 1);
            let before = at.checked_sub(1).map(|i| column[i].rank.as_str());
            let after = column.get(at).map(|t| t.rank.as_str());
            Command::MoveTask {
                id: task(rng),
                status_id: status.to_owned(),
                rank: rank::key_between(before, after).unwrap_or_else(|_| "a0".into()),
            }
        }
        12 | 13 => Command::SetParent {
            id: task(rng),
            parent_id: if rng.chance(25) {
                None
            } else {
                Some(task(rng))
            },
        },
        14 | 15 => Command::DeleteTask { id: task(rng) },
        16 => Command::TagTask {
            task_id: task(rng),
            tag_id: rng.pick(&seen.tags).unwrap_or_else(new_id),
        },
        17 => Command::UntagTask {
            task_id: task(rng),
            tag_id: rng.pick(&seen.tags).unwrap_or_else(new_id),
        },
        18 => Command::CreateProject {
            project: NewProject {
                name: title(rng),
                parent_id: opt(rng, &seen.projects),
                ..NewProject::default()
            },
        },
        19 => Command::UpdateProject {
            id: rng.pick(&seen.projects).unwrap_or_else(new_id),
            changes: vec![match rng.below(3) {
                0 => ProjectChange::ParentId(opt(rng, &seen.projects)),
                1 => ProjectChange::Archived(rng.chance(50)),
                _ => ProjectChange::Name(title(rng)),
            }],
        },
        20 => Command::DeleteProject {
            id: rng.pick(&seen.projects).unwrap_or_else(new_id),
        },
        21 => Command::CreateEpic {
            epic: NewEpic {
                name: title(rng),
                project_id: opt(rng, &seen.projects),
                target_date: date(rng),
                ..NewEpic::default()
            },
        },
        22 => {
            let id = rng.pick(&seen.epics).unwrap_or_else(new_id);
            if rng.chance(50) {
                Command::DeleteEpic { id }
            } else {
                Command::UpdateEpic {
                    id,
                    changes: vec![EpicChange::ProjectId(opt(rng, &seen.projects))],
                }
            }
        }
        23 => {
            if rng.chance(70) {
                Command::CreateTag {
                    tag: NewTag {
                        name: rng
                            .pick(&["#work", "home", "a b", "", "🎉", "Work", "work"])
                            .unwrap()
                            .to_owned(),
                        ..NewTag::default()
                    },
                }
            } else {
                Command::DeleteTag {
                    id: rng.pick(&seen.tags).unwrap_or_else(new_id),
                }
            }
        }
        24 | 25 => {
            let start = 1_800_000_000_000 + rng.below(1000) as i64 * 900_000;
            let len = rng
                .pick(&[1_800_000_i64, 0, -60_000, 3_600_000, 40 * 3_600_000])
                .unwrap();
            match (rng.below(3), rng.pick(&seen.blocks)) {
                (1, Some(id)) => Command::UpdateTimeBlock {
                    id,
                    changes: vec![if rng.chance(50) {
                        TimeBlockChange::StartAt(start)
                    } else {
                        TimeBlockChange::EndAt(start + len)
                    }],
                },
                (2, Some(id)) => Command::DeleteTimeBlock { id },
                _ => Command::CreateTimeBlock {
                    block: NewTimeBlock {
                        id: None,
                        task_id: task(rng),
                        start_at: start,
                        end_at: start + len,
                        outcome: None,
                    },
                },
            }
        }
        26 | 27 => match (rng.below(3), rng.pick(&seen.notes)) {
            (1, Some(id)) => Command::UpdateNote {
                id,
                changes: vec![match rng.below(3) {
                    0 => NoteChange::FolderId(opt(rng, &seen.folders)),
                    1 => NoteChange::TaskId(opt(rng, &seen.tasks)),
                    _ => NoteChange::Body(title(rng)),
                }],
            },
            (2, Some(id)) => Command::DeleteNote { id },
            _ => Command::CreateNote {
                note: NewNote {
                    title: title(rng),
                    body: "body".into(),
                    folder_id: opt(rng, &seen.folders),
                    task_id: if rng.chance(30) {
                        opt(rng, &seen.tasks)
                    } else {
                        None
                    },
                    ..NewNote::default()
                },
            },
        },
        _ => match (rng.below(3), rng.pick(&seen.folders)) {
            (1, Some(id)) => Command::UpdateNoteFolder {
                id,
                changes: vec![NoteFolderChange::ParentId(opt(rng, &seen.folders))],
            },
            (2, Some(id)) => Command::DeleteNoteFolder { id },
            _ => Command::CreateNoteFolder {
                folder: NewNoteFolder {
                    name: title(rng),
                    parent_id: opt(rng, &seen.folders),
                    ..NewNoteFolder::default()
                },
            },
        },
    }
}

/// What every snapshot must satisfy, whatever ran before.
fn check_coherent(snap: &Snapshot, at: &str) {
    let tasks: HashMap<&str, &Task> = snap.tasks.iter().map(|t| (t.id.as_str(), t)).collect();
    let projects: HashSet<&str> = snap.projects.iter().map(|p| p.id.as_str()).collect();
    let epics: HashSet<&str> = snap.epics.iter().map(|e| e.id.as_str()).collect();
    let tags: HashSet<&str> = snap.tags.iter().map(|t| t.id.as_str()).collect();
    let statuses: HashSet<&str> = snap.statuses.iter().map(|s| s.id.as_str()).collect();
    let folders: HashMap<&str, Option<&str>> = snap
        .note_folders
        .iter()
        .map(|f| (f.id.as_str(), f.parent_id.as_deref()))
        .collect();

    for t in &snap.tasks {
        assert!(
            statuses.contains(t.status_id.as_str()),
            "{at}: task {} in a missing status",
            t.id
        );
        if let Some(p) = &t.project_id {
            assert!(
                projects.contains(p.as_str()),
                "{at}: task {} in deleted project {p}",
                t.id
            );
        }
        if let Some(e) = &t.epic_id {
            assert!(
                epics.contains(e.as_str()),
                "{at}: task {} in deleted epic {e}",
                t.id
            );
        }
        for tag in &t.tag_ids {
            assert!(
                tags.contains(tag.as_str()),
                "{at}: task {} tagged with deleted {tag}",
                t.id
            );
        }
        assert!(
            !t.dependency_ids.contains(&t.id),
            "{at}: task {} depends on itself",
            t.id
        );
        // Parent chain: live all the way up, no cycle.
        let mut seen = HashSet::new();
        let mut cur = t;
        while let Some(parent) = &cur.parent_id {
            assert!(
                seen.insert(cur.id.as_str()),
                "{at}: parent cycle through {}",
                t.id
            );
            cur = tasks.get(parent.as_str()).unwrap_or_else(|| {
                panic!("{at}: live task {} has deleted parent {parent}", cur.id)
            });
        }
    }
    for b in &snap.time_blocks {
        assert!(
            tasks.contains_key(b.task_id.as_str()),
            "{at}: block of a deleted task"
        );
        assert!(
            b.end_at > b.start_at,
            "{at}: block {} ends before it starts",
            b.id
        );
    }
    for (id, parent) in &folders {
        let mut seen = HashSet::new();
        let mut cur = (*id, *parent);
        while let Some(p) = cur.1 {
            assert!(seen.insert(cur.0), "{at}: folder cycle through {id}");
            let next = folders
                .get(p)
                .unwrap_or_else(|| panic!("{at}: live folder {} in deleted folder {p}", cur.0));
            cur = (p, *next);
        }
    }
    for n in &snap.notes {
        if let Some(f) = &n.folder_id {
            assert!(
                folders.contains_key(f.as_str()),
                "{at}: note {} in deleted folder",
                n.id
            );
        }
    }
    for p in &snap.projects {
        if let Some(parent) = &p.parent_id {
            assert!(
                projects.contains(parent.as_str()),
                "{at}: project {} in deleted area",
                p.id
            );
        }
    }
}

fn run(seed: u64, steps: usize) {
    let mut rng = Rng(seed);
    let mut s = Store::open_in_memory().unwrap();
    let mut seen = Seen::default();
    let mut states = vec![s.snapshot().unwrap()];
    let (mut ok, mut refused) = (0, 0);

    for step in 0..steps {
        let at = format!("seed {seed} step {step}");
        let before = states.last().unwrap().clone();
        let batch: Vec<Command> = (0..if rng.chance(15) { 2 + rng.below(3) } else { 1 })
            .map(|_| command(&mut rng, &seen, &before))
            .collect();
        match s.execute_all(batch.clone()) {
            Ok(changes) => {
                seen.learn(&changes);
                let after = s.snapshot().unwrap();
                check_coherent(&after, &format!("{at} after {batch:?}"));
                if changes.batch_id.is_some() {
                    states.push(after);
                    ok += 1;
                } else {
                    assert_eq!(after, before, "{at}: a write without a batch changed state");
                }
            }
            Err(e) => {
                if std::env::var("STRESS_DEBUG").is_ok() {
                    eprintln!("REFUSED {step} {e}");
                }
                refused += 1;
                assert_eq!(
                    s.snapshot().unwrap(),
                    before,
                    "{at}: refused {batch:?} changed state"
                );
            }
        }
    }
    if std::env::var("STRESS_DEBUG").is_ok() {
        eprintln!("seed {seed}: ok {ok} refused {refused}");
    }
    assert!(
        ok > steps / 5,
        "seed {seed}: only {ok} commands applied ({refused} refused)"
    );

    // Walk all the way back, then all the way forward.
    for i in (0..states.len() - 1).rev() {
        s.undo().unwrap().expect("a batch to undo");
        assert_eq!(
            s.snapshot().unwrap(),
            states[i],
            "seed {seed}: undo to state {i}"
        );
    }
    assert!(!s.can_undo());
    for (i, state) in states.iter().enumerate().skip(1) {
        s.redo().unwrap().expect("a batch to redo");
        assert_eq!(
            &s.snapshot().unwrap(),
            state,
            "seed {seed}: redo to state {i}"
        );
    }
    assert!(!s.can_redo());
}

#[test]
fn random_command_sequences_keep_the_store_coherent_and_fully_undoable() {
    // STRESS_SEEDS and STRESS_STEPS run it harder (with --release).
    let env = |name: &str, default: u64| {
        std::env::var(name)
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(default)
    };
    for seed in 1..=env("STRESS_SEEDS", 40) {
        run(
            seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1,
            env("STRESS_STEPS", 150) as usize,
        );
    }
}
