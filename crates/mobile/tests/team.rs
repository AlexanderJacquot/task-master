//! The team space on the phone (ADR 033, ADR 040): a phone connected to a team syncs the
//! team's space next to its own, shows both as one, writes each edit to the space that owns
//! it, and drops the team's copy when its token no longer belongs to a member. The team has a
//! connection of its own (ADR 055), so its server and that of one's own tasks can be two.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use taskmaster_client::{Client, sync};
use taskmaster_core::{
    AuthMode, Command, MemberRole, NewProject, NewTask, NewTeamInvite, Store, Task, TaskChange,
    invite_link,
};
use taskmaster_mobile::SyncSpace::Personal;
use taskmaster_mobile::{
    CaptureOrigin, Core, Day, JoinMode, ListRow, NewTaskInput, Scope, Stage, SyncSpace, SyncStatus,
    SyncStep, TaskEdit, TaskRow, TeamRole,
};
use taskmaster_server::auth::{Scope as TokenScope, Tokens};
use taskmaster_server::config::Config;
use taskmaster_server::{AppState, router};

fn temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "tm-mobile-team-{label}-{}",
        taskmaster_core::new_id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn day() -> Day {
    Day {
        today: "2026-11-22".into(),
        utc_offset_min: 60,
    }
}

fn serve(app: axum::Router) -> String {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async move {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            tx.send(listener.local_addr().unwrap()).unwrap();
            axum::serve(listener, app).await.unwrap();
        });
    });
    format!("http://{}", rx.recv().unwrap())
}

struct Team {
    url: String,
    dir: PathBuf,
    state: Arc<AppState>,
    /// Member id and device token.
    ada: (String, String),
    bob: (String, String),
}

/// A team server ("Platform") with two members, Ada and Bob, each with a device token.
fn team_server() -> Team {
    let dir = temp_dir("server");
    let tokens = Tokens::open_in_memory().unwrap();
    let ada = tokens.add_user("Ada").unwrap();
    let bob = tokens.add_user("Bob").unwrap();
    let ada_token = tokens
        .add_for("ada-phone", TokenScope::Sync, Some(&ada.id))
        .unwrap();
    let bob_token = tokens
        .add_for("bob-laptop", TokenScope::Sync, Some(&bob.id))
        .unwrap();
    let state = AppState::new(
        Config {
            data_dir: dir.clone(),
            auth: AuthMode::Token,
            team: true,
            team_name: "Platform".into(),
            ..Config::default()
        },
        Store::open(dir.join("tasks.sqlite")).unwrap(),
        tokens,
    );
    Team {
        url: serve(router(state.clone())),
        dir,
        state,
        ada: (ada.id, ada_token),
        bob: (bob.id, bob_token),
    }
}

/// Bob's desktop copy of the team space.
fn bob_team(member: &str) -> Mutex<Store> {
    let mut store = Store::open_in_memory()
        .unwrap()
        .with_files(temp_dir("bob-files"));
    store.set_author(Some(member.into()));
    store.set_repairs(false);
    Mutex::new(store)
}

fn open(dir: &Path) -> Arc<Core> {
    Core::open(dir.to_string_lossy().into_owned(), "Ada's phone".into()).unwrap()
}

/// Connects one's own tasks to a server and syncs them once.
fn connect_own(app: &Core, url: &str, token: &str) {
    app.sync_connect(Personal, url.into()).unwrap();
    app.sync_set_token(Personal, token.into()).unwrap();
    app.sync_join(JoinMode::Merge).unwrap();
    assert_eq!(app.sync_now(Personal).last_error, None);
}

/// A phone whose own tasks and team are both on the server at `url`, synced once.
fn phone(dir: &Path, url: &str, token: &str) -> Arc<Core> {
    let app = open(dir);
    connect_own(&app, url, token);
    // Signed in there already: the team needs no token of its own.
    let status = app.sync_connect(SyncSpace::Team, url.into()).unwrap();
    assert!(status.signed_in && status.joined);
    assert_eq!(app.sync_now(SyncSpace::Team).last_error, None);
    app
}

/// Both spaces synced, and what is wrong or waiting in either.
fn sync_all(app: &Core) -> (Vec<String>, u32) {
    app.sync_all();
    let both = [Personal, SyncSpace::Team].map(|space| app.sync_status(space));
    let pending = both.iter().map(|s| s.pending).sum();
    (
        both.into_iter().filter_map(|s| s.last_error).collect(),
        pending,
    )
}

const CLEAN: (Vec<String>, u32) = (Vec::new(), 0);

fn rows(app: &Core, scope: Scope) -> Vec<TaskRow> {
    app.list(scope, day())
        .unwrap()
        .into_iter()
        .filter_map(|row| match row {
            ListRow::Task { task } => Some(task),
            ListRow::Group { .. } => None,
        })
        .collect()
}

fn titles(app: &Core, scope: Scope) -> Vec<String> {
    let mut out: Vec<String> = rows(app, scope).into_iter().map(|t| t.title).collect();
    out.sort();
    out
}

fn task_in(store: &Mutex<Store>, id: &str) -> Task {
    store.lock().unwrap().task(id).unwrap()
}

#[test]
fn a_member_phone_syncs_the_team_space_beside_its_own() {
    let t = team_server();
    let bob = Client::new(&t.url, Some(t.bob.1.clone()));
    let bob_team = bob_team(&t.bob.0);

    // Bob's desktop (members come from the server, with the first round): a team project
    // with a task for Ada, one for himself, and a team task in no project.
    sync(&bob.team(), &bob_team).unwrap();
    let project = bob_team
        .lock()
        .unwrap()
        .execute(Command::CreateProject {
            project: NewProject {
                name: "API".into(),
                ..NewProject::default()
            },
        })
        .unwrap()
        .projects
        .remove(0);
    let add = |title: &str, project: Option<&str>, assignee: Option<&str>, due: Option<&str>| {
        bob_team
            .lock()
            .unwrap()
            .execute(Command::CreateTask {
                task: NewTask {
                    title: title.into(),
                    project_id: project.map(Into::into),
                    assignee_id: assignee.map(Into::into),
                    due_date: due.map(Into::into),
                    ..NewTask::default()
                },
            })
            .unwrap()
            .tasks
            .remove(0)
    };
    let ship = add(
        "Ship the API",
        Some(&project.id),
        Some(&t.ada.0),
        Some("2026-11-22"),
    );
    add(
        "Review the schema",
        Some(&project.id),
        Some(&t.bob.0),
        Some("2026-11-22"),
    );
    add("Team offsite idea", None, None, None);
    sync(&bob.team(), &bob_team).unwrap();

    // Ada's phone: her own task, then she joins.
    let dir = temp_dir("ada");
    let pre = open(&dir);
    pre.capture("Buy stamps".into(), day()).unwrap();
    drop(pre);
    let app = phone(&dir, &t.url, &t.ada.1);

    let status = app.sync_status(SyncSpace::Team);
    assert_eq!(status.team_name.as_deref(), Some("Platform"));
    assert_eq!(status.team_member.as_deref(), Some("Ada"));
    assert_eq!(status.pending, 0);

    // Both spaces in one list; the team's Inbox task is not in hers.
    assert_eq!(
        titles(&app, Scope::All),
        [
            "Buy stamps",
            "Review the schema",
            "Ship the API",
            "Team offsite idea"
        ]
    );
    assert_eq!(titles(&app, Scope::Inbox), ["Buy stamps"]);
    let shown = rows(
        &app,
        Scope::Project {
            id: project.id.clone(),
        },
    );
    let mine = shown.iter().find(|r| r.id == ship.id).unwrap();
    assert!(mine.team);
    assert_eq!(mine.assignee.as_deref(), Some("Ada"));
    assert!(!rows(&app, Scope::Inbox)[0].team);

    let nav = app.navigation(day()).unwrap();
    let team = nav.team.expect("a team section");
    assert_eq!(team.name, "Platform");
    let members: Vec<(&str, bool)> = team
        .members
        .iter()
        .map(|m| (m.name.as_str(), m.me))
        .collect();
    assert_eq!(members, [("Ada", true), ("Bob", false)]);
    assert!(!team.statuses.is_empty());
    let api = nav.projects.iter().find(|p| p.id == project.id).unwrap();
    assert!(api.team);
    assert_eq!(nav.counts.inbox, 1);

    // The team project's board has the team's columns and its cards.
    let board = app
        .board(
            Scope::Project {
                id: project.id.clone(),
            },
            day(),
        )
        .unwrap();
    let cards: usize = board.iter().map(|c| c.cards.len()).sum();
    assert_eq!(cards, 2);
    assert_eq!(
        board.len(),
        team.statuses.len() - 1,
        "cancelled is left out"
    );

    // A team task's due date reminds its assignee only.
    let from = 0;
    let to = i64::MAX;
    let reminded: Vec<String> = app
        .reminders(from, to, 9 * 60, day())
        .unwrap()
        .into_iter()
        .map(|r| r.title)
        .collect();
    assert_eq!(reminded, ["Ship the API"]);

    // Edits on the phone land in the team space: done, a picked Today (personal: Bob's
    // copy is not picked), a team tag, a new task in the team project.
    app.set_done(ship.id.clone(), true).unwrap();
    app.edit_task(ship.id.clone(), vec![TaskEdit::Today { on: true }], day())
        .unwrap();
    let tag = app
        .create_tag("backend".into(), Some(ship.id.clone()))
        .unwrap();
    let detail_tags = |app: &Core| {
        app.task(ship.id.clone(), day())
            .unwrap()
            .tags
            .into_iter()
            .map(|t| (t.name, t.team))
            .collect::<Vec<_>>()
    };
    app.set_tags(ship.id.clone(), vec![tag.clone()]).unwrap();
    assert_eq!(detail_tags(&app), [("backend".to_owned(), true)]);
    let docs = app
        .add_task(
            NewTaskInput {
                title: "Write the docs".into(),
                project_id: Some(project.id.clone()),
                ..NewTaskInput::default()
            },
            day(),
        )
        .unwrap();
    // Captured from the team project's screen: the task is the team's, with the team's tag
    // of that name even though she has one of her own.
    app.create_tag("backend".into(), None).unwrap();
    let place = app
        .capture_place(vec![CaptureOrigin::List {
            scope: Scope::Project {
                id: project.id.clone(),
            },
        }])
        .unwrap();
    assert_eq!(place.project_id.as_deref(), Some(&*project.id));
    let captured = app
        .capture_to(
            "Cache it #backend #perf".into(),
            day(),
            false,
            place.project_id,
            None,
        )
        .unwrap();
    let captured = app.task(captured, day()).unwrap();
    assert!(captured.row.team);
    let mut tags: Vec<_> = captured
        .tags
        .into_iter()
        .map(|t| (t.name, t.team))
        .collect();
    tags.sort();
    assert_eq!(tags, [("backend".into(), true), ("perf".into(), true)]);
    // One undo takes the capture back, its new team tag with it; then her own tag.
    assert!(app.undo().unwrap());
    assert!(!titles(&app, Scope::All).contains(&"Cache it".to_owned()));
    assert!(app.undo().unwrap());
    assert!(titles(&app, Scope::Today).contains(&"Ship the API".to_owned()));
    assert!(app.sync_status(SyncSpace::Team).pending > 0);
    assert_eq!(sync_all(&app), CLEAN);

    sync(&bob.team(), &bob_team).unwrap();
    let on_bob = task_in(&bob_team, &ship.id);
    let done = bob_team
        .lock()
        .unwrap()
        .snapshot()
        .unwrap()
        .statuses
        .into_iter()
        .find(|s| s.id == on_bob.status_id)
        .unwrap();
    assert_eq!(done.category, taskmaster_core::StatusCategory::Done);
    assert_eq!(on_bob.today_on, None, "Ada's Today pick stays hers");
    assert_eq!(on_bob.tag_ids, std::slice::from_ref(&tag));
    assert_eq!(
        task_in(&bob_team, &docs).project_id.as_deref(),
        Some(&*project.id)
    );
    // Her own task never went to the team.
    assert!(
        bob_team
            .lock()
            .unwrap()
            .snapshot()
            .unwrap()
            .tasks
            .iter()
            .all(|t| t.title != "Buy stamps")
    );

    // Undo reaches the team space too.
    assert!(app.undo().unwrap());
    assert!(!titles(&app, Scope::All).contains(&"Write the docs".to_owned()));
    assert!(app.redo().unwrap());

    // Bob reassigns; the phone gets it.
    bob_team
        .lock()
        .unwrap()
        .execute(Command::UpdateTask {
            id: ship.id.clone(),
            changes: vec![TaskChange::AssigneeId(Some(t.bob.0.clone()))],
        })
        .unwrap();
    sync(&bob.team(), &bob_team).unwrap();
    app.sync_all();
    let detail = app.task(ship.id.clone(), day()).unwrap();
    assert_eq!(detail.row.assignee.as_deref(), Some("Bob"));
    assert_eq!(detail.row.stage, Stage::Done);
    // And she can hand it back from the phone.
    app.edit_task(
        ship.id.clone(),
        vec![TaskEdit::Assignee {
            member_id: Some(t.ada.0.clone()),
        }],
        day(),
    )
    .unwrap();
    app.sync_all();
    sync(&bob.team(), &bob_team).unwrap();
    assert_eq!(
        task_in(&bob_team, &ship.id).assignee_id.as_deref(),
        Some(&*t.ada.0)
    );

    // Offline after a restart, the team's work is still there.
    drop(app);
    let again = open(&dir);
    assert!(titles(&again, Scope::All).contains(&"Ship the API".to_owned()));
    assert!(again.navigation(day()).unwrap().team.is_some());

    // With the background loops running, Bob's next edit arrives by the team's event
    // stream alone.
    again.start().unwrap();
    // Let the rounds the streams' first announcements start run out first, so that only
    // the team stream's announcement of Bob's edit can bring it, by a round of the team
    // space alone. (That round did nothing on the phone once, and a whole round that
    // happened to come later hid it.)
    // Quiet: no round for longer than the engine lets kicks settle (2 s).
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut idle_since = Instant::now();
    while idle_since.elapsed() < Duration::from_millis(2500) {
        if again.sync_status(Personal).syncing || again.sync_status(SyncSpace::Team).syncing {
            idle_since = Instant::now();
        }
        assert!(Instant::now() < deadline, "the first rounds never ended");
        std::thread::sleep(Duration::from_millis(20));
    }
    bob_team
        .lock()
        .unwrap()
        .execute(Command::UpdateTask {
            id: ship.id.clone(),
            changes: vec![TaskChange::Title("Ship the API v2".into())],
        })
        .unwrap();
    sync(&bob.team(), &bob_team).unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    while !titles(&again, Scope::All).contains(&"Ship the API v2".to_owned()) {
        assert!(Instant::now() < deadline, "the team edit never arrived");
        std::thread::sleep(Duration::from_millis(50));
    }

    // Taken off the team: the space closes and its copy goes.
    let tokens = &t.state.tokens;
    tokens.set_role(&t.bob.0, MemberRole::Admin).unwrap();
    tokens.remove_user(&t.ada.0).unwrap();
    let status = again.sync_now(SyncSpace::Team);
    assert_eq!((status.last_error, status.team_name), (None, None));
    assert_eq!(titles(&again, Scope::All), ["Buy stamps"]);
    assert!(again.navigation(day()).unwrap().team.is_none());
    assert!(!dir.join("team").exists());
}

/// The team server behind a front that fails what `broken` says.
fn behind(t: &Team, broken: impl Fn(&str) -> bool + Clone + Send + Sync + 'static) -> String {
    use axum::response::IntoResponse;
    serve(router(t.state.clone()).layer(axum::middleware::from_fn(
        move |request: axum::extract::Request, next: axum::middleware::Next| {
            let fails = broken(request.uri().path());
            async move {
                if fails {
                    return axum::http::StatusCode::BAD_GATEWAY.into_response();
                }
                next.run(request).await
            }
        },
    )))
}

fn add_to_team(app: &Core, project_id: &str, title: &str) {
    let task = NewTaskInput {
        title: title.into(),
        project_id: Some(project_id.into()),
        ..NewTaskInput::default()
    };
    app.add_task(task, day()).unwrap();
}

/// A team project, made by Bob.
fn team_project(t: &Team) -> String {
    let bob = Client::new(&t.url, Some(t.bob.1.clone()));
    let copy = bob_team(&t.bob.0);
    sync(&bob.team(), &copy).unwrap();
    let project = NewProject {
        name: "API".into(),
        ..NewProject::default()
    };
    let made = (copy.lock().unwrap())
        .execute(Command::CreateProject { project })
        .unwrap();
    sync(&bob.team(), &copy).unwrap();
    made.projects[0].id.clone()
}

#[test]
fn one_space_failing_does_not_hold_the_other_back() {
    let t = team_server();
    let project = team_project(&t);
    let failing = Arc::new(AtomicBool::new(false));
    let f = failing.clone();
    let url = behind(&t, move |path| {
        f.load(Ordering::SeqCst) && path.starts_with("/sync/")
    });
    let app = phone(&temp_dir("half"), &url, &t.ada.1);
    app.capture("Mine".into(), day()).unwrap();
    add_to_team(&app, &project, "Ours");
    failing.store(true, Ordering::SeqCst);
    app.sync_all();
    let status = app.sync_status(Personal);
    assert!(status.last_error.is_some() && status.pending > 0);
    let status = app.sync_status(SyncSpace::Team);
    assert_eq!((status.last_error, status.pending), (None, 0));
    assert_eq!(on_team(&t), ["Ours"]);
    failing.store(false, Ordering::SeqCst);
    assert_eq!(sync_all(&app), CLEAN);
}

fn unsent_backups(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir.join("backups")).map_or(Vec::new(), |entries| {
        let named = |p: &PathBuf| {
            let name = p.file_name().unwrap().to_string_lossy();
            name.starts_with("team-unsent-") && name.ends_with(".sqlite")
        };
        entries.map(|e| e.unwrap().path()).filter(named).collect()
    })
}

fn store_titles(store: &Store) -> Vec<String> {
    let tasks = store.snapshot().unwrap().tasks;
    let mut out: Vec<String> = tasks.into_iter().map(|t| t.title).collect();
    out.sort();
    out
}

fn on_team(t: &Team) -> Vec<String> {
    store_titles(&t.state.team.as_ref().unwrap().store())
}

#[test]
fn edits_the_team_never_got_are_kept_when_its_copy_goes() {
    let t = team_server();
    let project = team_project(&t);
    let dir = temp_dir("leaving");
    let app = phone(&dir, &t.url, &t.ada.1);
    let status = app.sync_disconnect(SyncSpace::Team).unwrap();
    assert!(!status.configured && status.team_name.is_none());
    assert!(status.notice.is_none());
    assert!(!dir.join("team").exists());
    assert!(unsent_backups(&dir).is_empty(), "the server has all of it");
    assert!(app.sync_status(Personal).joined, "her own tasks go on");

    app.sync_connect(SyncSpace::Team, t.url.clone()).unwrap();
    app.sync_now(SyncSpace::Team);
    add_to_team(&app, &project, "Never sent");
    let status = app.sync_disconnect(SyncSpace::Team).unwrap();
    assert!(!dir.join("team").exists());
    let [backup] = &unsent_backups(&dir)[..] else {
        panic!("no backup");
    };
    assert_eq!(store_titles(&Store::open(backup).unwrap()), ["Never sent"]);
    // Named as inside the app's folder: a phone shows no other path.
    let notice = status.notice.unwrap();
    let name = backup.file_name().unwrap().to_string_lossy();
    assert!(
        notice.contains(&*format!("folder: backups/{name}")),
        "{notice}"
    );
}

// ---------------------------------------------------------------------------------------
// Two servers (ADR 055)

/// A server that remembers every token it was shown, and can be made to fail.
struct Watched {
    url: String,
    seen: Arc<Mutex<Vec<String>>>,
    down: Arc<AtomicBool>,
}

impl Watched {
    fn over(state: Arc<AppState>) -> Self {
        use axum::response::IntoResponse;
        let seen = Arc::new(Mutex::new(Vec::new()));
        let down = Arc::new(AtomicBool::new(false));
        let (s, d) = (seen.clone(), down.clone());
        let url = serve(router(state).layer(axum::middleware::from_fn(
            move |request: axum::extract::Request, next: axum::middleware::Next| {
                if let Some(auth) = request.headers().get("authorization") {
                    let auth = auth.to_str().unwrap().replace("Bearer ", "");
                    s.lock().unwrap().push(auth);
                }
                let down = d.load(Ordering::SeqCst);
                async move {
                    if down {
                        return axum::http::StatusCode::BAD_GATEWAY.into_response();
                    }
                    next.run(request).await
                }
            },
        )));
        Self { url, seen, down }
    }

    fn was_shown(&self, token: &str) -> bool {
        self.seen.lock().unwrap().iter().any(|t| t == token)
    }
}

/// Ada's own server, and her token for it.
fn own_server() -> (Watched, Arc<AppState>, String) {
    let dir = temp_dir("own-server");
    let config = Config {
        data_dir: dir.clone(),
        auth: AuthMode::Token,
        ..Config::default()
    };
    let store = Store::open(dir.join("tasks.sqlite")).unwrap();
    let state = AppState::new(config, store, Tokens::open_in_memory().unwrap());
    let token = state.tokens.add("my-phone", TokenScope::Sync).unwrap();
    (Watched::over(state.clone()), state, token)
}

/// Whether the team's server made this member a space for their own tasks.
fn has_own_space(t: &Team, member: &str) -> bool {
    t.dir.join("spaces").join(format!("user-{member}")).exists()
}

fn account_file(dir: &Path, name: &str) -> Option<serde_json::Value> {
    let bytes = std::fs::read(dir.join(name)).ok()?;
    Some(serde_json::from_slice(&bytes).unwrap())
}

#[test]
fn each_space_syncs_with_its_own_server_and_neither_sees_the_others_token() {
    let t = team_server();
    let project = team_project(&t);
    let team = Watched::over(t.state.clone());
    let (own, own_state, mine) = own_server();
    let dir = temp_dir("both");
    let app = open(&dir);
    connect_own(&app, &own.url, &mine);
    app.sync_connect(SyncSpace::Team, team.url.clone()).unwrap();
    let status = app.sync_status(SyncSpace::Team);
    assert!(
        !status.signed_in,
        "a token of another server is no use here"
    );
    assert_eq!(status.server_team.as_deref(), Some("Platform"));
    let status = app
        .sync_set_token(SyncSpace::Team, t.ada.1.clone())
        .unwrap();
    assert!(status.joined, "a team has nothing to choose");
    assert_eq!(sync_all(&app), CLEAN);

    app.capture("Mine".into(), day()).unwrap();
    add_to_team(&app, &project, "Ours");
    let ours = rows(&app, Scope::All).into_iter().find(|r| r.team).unwrap();
    let photo = dir.join("photo.png");
    std::fs::write(&photo, b"a photo").unwrap();
    app.attach_file(
        ours.id.clone(),
        photo.to_string_lossy().into(),
        String::new(),
    )
    .unwrap();
    assert_eq!(sync_all(&app), CLEAN);
    assert_eq!(store_titles(&own_state.store()), ["Mine"]);
    assert_eq!(on_team(&t), ["Ours"]);

    // Another phone of hers, with both servers too, opens the team's file from the team's.
    let other = open(&temp_dir("other"));
    connect_own(&other, &own.url, &mine);
    other
        .sync_connect(SyncSpace::Team, team.url.clone())
        .unwrap();
    other
        .sync_set_token(SyncSpace::Team, t.ada.1.clone())
        .unwrap();
    assert_eq!(sync_all(&other), CLEAN);
    let file = other.task(ours.id, day()).unwrap().attachments[0]
        .id
        .clone();
    assert!(other.fetch_attachment(file.clone()).unwrap());
    let path = other.attachment(file).unwrap().path;
    assert_eq!(std::fs::read(path).unwrap(), b"a photo");

    // Started again, and told what each server needs.
    drop(app);
    let app = open(&dir);
    for space in [Personal, SyncSpace::Team] {
        assert_eq!(app.sync_refresh(space).last_error, None);
    }
    app.refresh_calendar();
    assert_eq!(sync_all(&app), CLEAN);
    assert!(own.was_shown(&mine) && !own.was_shown(&t.ada.1));
    assert!(team.was_shown(&t.ada.1) && !team.was_shown(&mine));
    assert!(!has_own_space(&t, &t.ada.0), "her tasks never went there");

    // One server down stops its own space only.
    app.capture("Mine too".into(), day()).unwrap();
    add_to_team(&app, &project, "Ours too");
    team.down.store(true, Ordering::SeqCst);
    app.sync_all();
    let status = app.sync_status(SyncSpace::Team);
    assert!(status.last_error.is_some() && status.pending > 0);
    let status = app.sync_status(Personal);
    assert_eq!((status.last_error, status.pending), (None, 0));
    assert_eq!(store_titles(&own_state.store()), ["Mine", "Mine too"]);
    team.down.store(false, Ordering::SeqCst);
    assert_eq!(sync_all(&app), CLEAN);
    assert_eq!(on_team(&t), ["Ours", "Ours too"]);
}

/// A phone as the version before left it: one account for both spaces, and the team's copy
/// when it had synced one.
fn before_the_update(dir: &Path) {
    std::fs::remove_file(dir.join("team-account.json")).unwrap();
}

#[test]
fn a_member_updating_keeps_both_connections_and_a_team_left_later_stays_left() {
    let t = team_server();
    let project = team_project(&t);
    let dir = temp_dir("update");
    let app = phone(&dir, &t.url, &t.ada.1);
    add_to_team(&app, &project, "Not sent yet");
    drop(app);
    before_the_update(&dir);

    // Known from the saved copy, before any server is reached. A widget that opens first
    // reads it so too, and writes nothing.
    let app = open(&dir);
    let status = app.sync_status(SyncSpace::Team);
    assert!(status.joined && status.signed_in);
    assert_eq!(status.team_name.as_deref(), Some("Platform"));
    assert!(account_file(&dir, "team-account.json").is_none());
    app.start().unwrap();
    let saved = account_file(&dir, "team-account.json").unwrap();
    assert_eq!(saved, account_file(&dir, "account.json").unwrap());
    assert_eq!(sync_all(&app), CLEAN);
    assert_eq!(on_team(&t), ["Not sent yet"], "kept through the update");

    app.sync_disconnect(SyncSpace::Team).unwrap();
    assert_eq!(
        account_file(&dir, "team-account.json"),
        Some(serde_json::Value::Null)
    );
    drop(app);
    let app = open(&dir);
    assert_eq!(sync_all(&app), CLEAN);
    assert!(!app.sync_status(SyncSpace::Team).configured);
    assert!(app.sync_status(Personal).joined);
    assert!(app.team_membership().unwrap().is_none());
}

#[test]
fn a_member_updating_without_a_copy_of_the_team_is_told_by_the_server() {
    let t = team_server();
    team_project(&t);
    let dir = temp_dir("update-online");
    let app = open(&dir);
    connect_own(&app, &t.url, &t.ada.1);
    drop(app);
    before_the_update(&dir);
    let app = open(&dir);
    assert!(!app.sync_status(SyncSpace::Team).configured);
    assert_eq!(sync_all(&app), CLEAN);
    let status = app.sync_status(SyncSpace::Team);
    assert_eq!(status.team_name.as_deref(), Some("Platform"));
    assert!(account_file(&dir, "team-account.json").unwrap().is_object());

    // One's own server has no team to find, and is asked once.
    let (own, _state, mine) = own_server();
    let dir = temp_dir("update-own");
    let app = open(&dir);
    connect_own(&app, &own.url, &mine);
    drop(app);
    before_the_update(&dir);
    let app = open(&dir);
    assert_eq!(sync_all(&app), CLEAN);
    assert_eq!(
        account_file(&dir, "team-account.json"),
        Some(serde_json::Value::Null)
    );
}

#[test]
fn a_missing_token_at_the_update_keeps_the_teams_copy_until_it_is_back() {
    let t = team_server();
    let project = team_project(&t);
    let dir = temp_dir("update-token");
    let app = phone(&dir, &t.url, &t.ada.1);
    add_to_team(&app, &project, "Ours");
    drop(app);
    before_the_update(&dir);
    let mut account = account_file(&dir, "account.json").unwrap();
    account["token"] = serde_json::Value::Null;
    std::fs::write(dir.join("account.json"), account.to_string()).unwrap();

    let app = open(&dir);
    app.start().unwrap();
    app.sync_all();
    assert_eq!(titles(&app, Scope::All), ["Ours"]);
    assert!(!app.sync_status(SyncSpace::Team).configured);
    assert!(account_file(&dir, "team-account.json").is_none());
    // Signed in again, the account goes to both as it would have.
    app.sync_set_token(Personal, t.ada.1.clone()).unwrap();
    assert_eq!(sync_all(&app), CLEAN);
    assert!(app.sync_status(SyncSpace::Team).joined);
    assert_eq!(on_team(&t), ["Ours"]);
}

/// A link made by whoever runs the server, for a new person or one on the team already.
fn invite(t: &Team, name: &str, role: MemberRole) -> String {
    let issued = Client::new(&t.url, Some(t.ada.1.clone()))
        .create_invite(&NewTeamInvite {
            name: name.into(),
            role,
            expires_at: taskmaster_core::now_ms() + 3_600_000,
        })
        .unwrap();
    invite_link(&t.url, &issued.token)
}

#[test]
fn an_invite_link_joins_the_team_beside_ones_own_server() {
    let t = team_server();
    team_project(&t);
    let (own, own_state, mine) = own_server();
    let dir = temp_dir("invited");
    let app = open(&dir);
    app.capture("Mine".into(), day()).unwrap();
    connect_own(&app, &own.url, &mine);

    let err = app.preview_invite(t.url.clone()).unwrap_err();
    assert!(err.to_string().contains("not an invite link"), "{err}");
    let link = invite(&t, "Cy", MemberRole::Member);
    let offer = app.preview_invite(link.clone()).unwrap();
    assert_eq!((&*offer.team, &*offer.name), ("Platform", "Cy"));
    assert_eq!(offer.invited_by.as_deref(), Some("Ada"));
    assert_eq!(offer.role, TeamRole::Member);
    assert!(!offer.for_device);
    assert_eq!(offer.device_name, "Ada's phone");
    assert!(
        !app.sync_status(SyncSpace::Team).configured,
        "only looked at"
    );

    let status = app.join_team(link.clone(), "Cy's phone".into()).unwrap();
    assert!(status.joined && status.device_name == "Cy's phone");
    assert_eq!(sync_all(&app), CLEAN);
    let me = app.team_membership().unwrap().unwrap();
    assert_eq!((&*me.team, &*me.member), ("Platform", "Cy"));
    assert_eq!(me.role, TeamRole::Member);
    assert!(!me.only_admin && !me.own_tasks_there);
    assert_eq!(
        app.navigation(day()).unwrap().team.unwrap().name,
        "Platform"
    );
    assert_eq!(store_titles(&own_state.store()), ["Mine"]);
    // One team at a time, and a link works once.
    let err = app.preview_invite(link.clone()).unwrap_err();
    assert!(err.to_string().contains("already"), "{err}");
    assert!(
        open(&temp_dir("late"))
            .join_team(link, String::new())
            .is_err()
    );

    // Leaving: the server forgets her, her own server is not concerned.
    let status = app.leave_team().unwrap();
    assert!(!status.configured && !dir.join("team").exists());
    assert!(app.leave_team().is_err(), "nothing to leave");
    assert_eq!(app.sync_now(Personal).last_error, None);
    assert_eq!(titles(&app, Scope::All), ["Mine"]);
    let users = t.state.tokens.users().unwrap();
    let cy = users.iter().find(|u| u.name == "Cy").unwrap();
    assert!(cy.removed_at.is_some());
    assert!(!has_own_space(&t, &cy.id));
}

#[test]
fn leaving_a_team_whose_server_has_ones_own_tasks_ends_both() {
    let t = team_server();
    let project = team_project(&t);
    let dir = temp_dir("shared");
    let app = phone(&dir, &t.url, &t.ada.1);
    app.capture("Mine".into(), day()).unwrap();
    add_to_team(&app, &project, "Written last");
    let me = app.team_membership().unwrap().unwrap();
    assert!(me.own_tasks_there && me.only_admin);
    assert_eq!(me.role, TeamRole::Admin);
    let err = app.leave_team().unwrap_err();
    assert!(err.to_string().contains("only admin"), "{err}");
    assert!(app.sync_status(SyncSpace::Team).joined);
    assert!(app.sync_status(Personal).joined);

    t.state
        .tokens
        .set_role(&t.bob.0, MemberRole::Admin)
        .unwrap();
    app.leave_team().unwrap();
    assert_eq!(on_team(&t), ["Written last"], "sent before she left");
    for space in [Personal, SyncSpace::Team] {
        assert!(!app.sync_status(space).configured, "{space:?}");
    }
    assert!(unsent_backups(&dir).is_empty());
    assert_eq!(titles(&app, Scope::All), ["Mine"], "her own tasks stay");
    drop(app);
    let app = open(&dir);
    app.start().unwrap();
    assert!(!app.sync_status(SyncSpace::Team).configured);
}

#[test]
fn ones_own_tasks_use_the_teams_server_only_when_asked() {
    let t = team_server();
    let app = open(&temp_dir("asked"));
    app.capture("Mine".into(), day()).unwrap();
    let link = invite(&t, "Cy", MemberRole::Viewer);
    app.join_team(link, String::new()).unwrap();
    app.sync_all();
    assert_eq!(app.sync_status(SyncSpace::Team).last_error, None);
    let cy = t.state.tokens.users().unwrap();
    let cy = cy.iter().find(|u| u.name == "Cy").unwrap().id.clone();
    assert!(!app.sync_status(Personal).configured && !has_own_space(&t, &cy));

    // "Use your team's server": nothing to type, how to start is still asked.
    let status = app.sync_connect(Personal, t.url.clone()).unwrap();
    assert!(status.signed_in && !status.joined);
    app.sync_join(JoinMode::Merge).unwrap();
    assert_eq!(sync_all(&app), CLEAN);
    assert!(has_own_space(&t, &cy));
    assert!(app.team_membership().unwrap().unwrap().own_tasks_there);

    // The other way round, a member's token for her own tasks does not join the team.
    let dir = temp_dir("own-only");
    let app = open(&dir);
    connect_own(&app, &t.url, &t.ada.1);
    drop(app);
    let app = open(&dir);
    assert_eq!(sync_all(&app), CLEAN);
    let status = app.sync_refresh(Personal);
    assert_eq!(
        status.team_member.as_deref(),
        Some("Ada"),
        "the page offers it"
    );
    assert!(!app.sync_status(SyncSpace::Team).configured);
    assert!(app.navigation(day()).unwrap().team.is_none());
}

#[test]
fn being_removed_says_where_unsent_edits_went() {
    let t = team_server();
    let project = team_project(&t);
    let (own, _state, mine) = own_server();
    let dir = temp_dir("removed");
    let app = open(&dir);
    connect_own(&app, &own.url, &mine);
    app.join_team(invite(&t, "Cy", MemberRole::Member), String::new())
        .unwrap();
    assert_eq!(sync_all(&app), CLEAN);
    add_to_team(&app, &project, "Never sent");
    let users = t.state.tokens.users().unwrap();
    let cy = users.iter().find(|u| u.name == "Cy").unwrap();
    t.state.tokens.remove_user(&cy.id).unwrap();

    let gone = |s: SyncStatus| {
        assert_eq!(s.step, SyncStep::NotOnTeam, "{s:?}");
        assert_eq!(s.last_error, None, "said once, as the notice");
        s.notice.unwrap()
    };
    let notice = gone(app.sync_now(SyncSpace::Team));
    assert!(notice.contains("backups/team-unsent-"), "{notice}");
    assert_eq!(unsent_backups(&dir).len(), 1);
    assert_eq!(gone(app.sync_now(SyncSpace::Team)), notice);
    assert_eq!(app.sync_now(Personal).last_error, None);
}

#[test]
fn a_widget_already_running_follows_the_app_onto_a_team_and_off_it() {
    let t = team_server();
    let project = team_project(&t);
    let dir = temp_dir("widget");
    let app = open(&dir);
    app.start().unwrap();
    // Another process over the same folder, which never starts syncing.
    let widget = open(&dir);
    connect_own(&app, &t.url, &t.ada.1);
    app.sync_connect(SyncSpace::Team, t.url.clone()).unwrap();
    app.sync_now(SyncSpace::Team);
    add_to_team(&app, &project, "Ours");
    widget.resume().unwrap();
    assert_eq!(titles(&widget, Scope::All), ["Ours"]);

    app.sync_disconnect(SyncSpace::Team).unwrap();
    widget.resume().unwrap();
    assert!(titles(&widget, Scope::All).is_empty());
    assert!(
        !dir.join("team").exists(),
        "nor does it bring the copy back"
    );
}

#[test]
fn a_copy_whose_closing_was_cut_short_goes_at_the_next_start() {
    let t = team_server();
    let project = team_project(&t);
    let dir = temp_dir("cut-short");
    let app = phone(&dir, &t.url, &t.ada.1);
    add_to_team(&app, &project, "Never sent");
    drop(app);
    std::fs::write(dir.join("team-account.json"), "null").unwrap();
    let app = open(&dir);
    assert!(titles(&app, Scope::All).is_empty());
    assert!(dir.join("team").exists(), "a widget deletes nothing");
    app.start().unwrap();
    assert!(!dir.join("team").exists());
    assert_eq!(unsent_backups(&dir).len(), 1);
}
