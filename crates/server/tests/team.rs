//! Team spaces on the server (ADR 033, T3): `TM_TEAM`, users and their tokens, the team
//! space shared by members, a personal space per member, and the checks on team pushes.

use std::path::PathBuf;
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::serve::Listener;
use taskmaster_client::{Client, Error as ClientError, LiveEvent, sync};
use taskmaster_core::*;
use taskmaster_server::auth::{Scope, Tokens};
use taskmaster_server::config::Config;
use taskmaster_server::{AppState, router};

fn temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("tm-team-{label}-{}", new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn spawn_app(app: axum::Router) -> String {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async move {
            let listener = taskmaster_server::listen("127.0.0.1:0").await.unwrap();
            tx.send(listener.local_addr().unwrap()).unwrap();
            axum::serve(listener, app).await.unwrap();
        });
    });
    format!("http://{}", rx.recv().unwrap())
}

struct Team {
    url: String,
    state: Arc<AppState>,
    ada: (String, String),
    bob: (String, String),
}

/// A team server with two members, Ada and Bob, each with a device token.
fn team_server() -> Team {
    team_server_with(|_| {})
}

fn team_server_with(tweak: impl FnOnce(&mut Config)) -> Team {
    let dir = temp_dir("data");
    let tokens = Tokens::open_in_memory().unwrap();
    let ada = tokens.add_user("Ada").unwrap();
    let bob = tokens.add_user("Bob").unwrap();
    let ada_token = tokens
        .add_for("ada-laptop", Scope::Sync, Some(&ada.id))
        .unwrap();
    let bob_token = tokens
        .add_for("bob-laptop", Scope::Sync, Some(&bob.id))
        .unwrap();
    let mut config = Config {
        data_dir: dir.clone(),
        auth: AuthMode::Token,
        team: true,
        team_name: "Platform".into(),
        ..Config::default()
    };
    tweak(&mut config);
    let state = AppState::new(
        config,
        Store::open(dir.join("tasks.sqlite")).unwrap(),
        tokens,
    );
    Team {
        url: spawn_app(router(state.clone())),
        state,
        ada: (ada.id, ada_token),
        bob: (bob.id, bob_token),
    }
}

/// A device's copy of the team space, as the desktop keeps it.
fn team_device(member: &str) -> Mutex<Store> {
    let mut store = Store::open_in_memory()
        .unwrap()
        .with_files(temp_dir("files"));
    store.set_author(Some(member.into()));
    store.set_repairs(false);
    Mutex::new(store)
}

fn personal_device() -> Mutex<Store> {
    Mutex::new(
        Store::open_in_memory()
            .unwrap()
            .with_files(temp_dir("files")),
    )
}

fn add_task(device: &Mutex<Store>, title: &str) -> Task {
    device
        .lock()
        .unwrap()
        .execute(Command::CreateTask {
            task: NewTask {
                title: title.into(),
                ..NewTask::default()
            },
        })
        .unwrap()
        .tasks
        .remove(0)
}

fn titles(device: &Mutex<Store>) -> Vec<String> {
    let mut out: Vec<String> = device
        .lock()
        .unwrap()
        .snapshot()
        .unwrap()
        .tasks
        .into_iter()
        .map(|t| t.title)
        .collect();
    out.sort();
    out
}

#[test]
fn a_personal_server_says_nothing_of_teams() {
    let dir = temp_dir("plain");
    let state = AppState::new(
        Config {
            data_dir: dir.clone(),
            ..Config::default()
        },
        Store::open(dir.join("tasks.sqlite")).unwrap(),
        Tokens::open_in_memory().unwrap(),
    );
    let url = spawn_app(router(state));
    let client = Client::new(&url, None);
    assert_eq!(client.info().unwrap().team, None);
    match client.team().pull(0, 10) {
        Err(ClientError::Http(404, _)) => {}
        other => panic!("expected no team routes, got {other:?}"),
    }
}

#[test]
fn team_mode_needs_tokens() {
    let err = Config::from_vars(|k| (k == "TM_TEAM").then(|| "on".to_owned())).unwrap_err();
    assert!(err.contains("TM_AUTH=token"), "{err}");
    let config = Config::from_vars(|k| match k {
        "TM_TEAM" => Some("on".into()),
        "TM_AUTH" => Some("token".into()),
        "TM_TEAM_NAME" => Some("Platform".into()),
        _ => None,
    })
    .unwrap();
    assert!(config.team);
    assert_eq!(config.team_name, "Platform");
}

#[test]
fn info_names_the_team_and_the_caller() {
    let t = team_server();
    let info = Client::new(&t.url, Some(t.ada.1.clone())).info().unwrap();
    let team = info.team.expect("a team");
    assert_eq!(team.name, "Platform");
    assert_eq!(team.me.map(|m| m.name).as_deref(), Some("Ada"));
    let anonymous = Client::new(&t.url, None).info().unwrap().team.unwrap();
    assert_eq!(anonymous.me, None);
}

#[test]
fn members_share_the_team_space_and_keep_their_own() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone()));
    let bob = Client::new(&t.url, Some(t.bob.1.clone()));

    let ada_team = team_device(&t.ada.0);
    let bob_team = team_device(&t.bob.0);
    let ada_mine = personal_device();
    let bob_mine = personal_device();

    let shared = add_task(&ada_team, "Ship the API");
    add_task(&ada_mine, "Ada's errand");
    add_task(&bob_mine, "Bob's errand");
    for (client, store) in [
        (ada.team(), &ada_team),
        (ada.clone(), &ada_mine),
        (bob.clone(), &bob_mine),
        (bob.team(), &bob_team),
    ] {
        sync(&client, store).unwrap();
    }

    // Bob sees Ada's team task, made by her, and both members.
    assert_eq!(titles(&bob_team), ["Ship the API"]);
    let snapshot = bob_team.lock().unwrap().snapshot().unwrap();
    assert_eq!(
        snapshot.tasks[0].reporter_id.as_deref(),
        Some(t.ada.0.as_str())
    );
    let names: Vec<String> = snapshot.members.into_iter().map(|m| m.name).collect();
    assert_eq!(names, ["Ada", "Bob"]);

    // Personal spaces stay apart, on separate databases.
    assert_eq!(titles(&ada_mine), ["Ada's errand"]);
    assert_eq!(titles(&bob_mine), ["Bob's errand"]);
    assert!(t.state.store().snapshot().unwrap().tasks.is_empty());

    // Bob assigns it to himself; Ada gets the change, by Bob.
    bob_team
        .lock()
        .unwrap()
        .execute(Command::UpdateTask {
            id: shared.id.clone(),
            changes: vec![TaskChange::AssigneeId(Some(t.bob.0.clone()))],
        })
        .unwrap();
    sync(&bob.team(), &bob_team).unwrap();
    sync(&ada.team(), &ada_team).unwrap();
    let task = ada_team.lock().unwrap().task(&shared.id).unwrap();
    assert_eq!(task.assignee_id.as_deref(), Some(t.bob.0.as_str()));
    let activity = ada_team
        .lock()
        .unwrap()
        .task_activity(&shared.id, 5)
        .unwrap();
    assert_eq!(activity[0].author_id.as_deref(), Some(t.bob.0.as_str()));
}

#[test]
fn ops_of_no_member_stay_out_and_members_are_the_servers() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone()));
    // A device writing as someone who is no member of this server: left out of the push.
    let stranger = team_device(&new_id());
    add_task(&stranger, "Not a member's");
    sync(&ada.team(), &stranger).unwrap();
    let team = t.state.team.as_ref().unwrap();
    assert!(team.store().snapshot().unwrap().tasks.is_empty());
    // Members are the server's.
    let rogue = team_device(&t.ada.0);
    rogue
        .lock()
        .unwrap()
        .execute(Command::CreateMember {
            member: NewMember {
                id: new_id(),
                name: "Mallory".into(),
                ..NewMember::default()
            },
        })
        .unwrap();
    assert!(matches!(
        sync(&ada.team(), &rogue),
        Err(ClientError::Unauthorized(_))
    ));
}

#[test]
fn a_token_of_no_member_stays_out_of_the_team() {
    let t = team_server();
    let service = t.state.tokens.add("dashboard", Scope::Sync).unwrap();
    let client = Client::new(&t.url, Some(service));
    assert!(matches!(
        client.team().pull(0, 10),
        Err(ClientError::Unauthorized(_))
    ));
    // Its personal routes are the server's own space, as on a personal server.
    let device = personal_device();
    add_task(&device, "Server's own");
    sync(&client, &device).unwrap();
    assert_eq!(t.state.store().snapshot().unwrap().tasks.len(), 1);
}

#[test]
fn a_members_api_token_stays_out_of_the_servers_mcp() {
    let t = team_server_with(|c| c.mcp = true);
    let ask = |token: &str| {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(10)))
            .build()
            .into();
        let body = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}"#;
        agent
            .post(format!("{}/mcp", t.url))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .header("MCP-Protocol-Version", "2025-06-18")
            .header("Authorization", &format!("Bearer {token}"))
            .send(body)
            .unwrap()
            .status()
            .as_u16()
    };
    // The tools serve the server's own space: a member's token, even api:write, is refused.
    let member = t
        .state
        .tokens
        .add_for("ada-claude", Scope::ApiWrite, Some(&t.ada.0))
        .unwrap();
    assert_eq!(ask(&member), 403);
    let service = t.state.tokens.add("claude", Scope::ApiWrite).unwrap();
    assert_eq!(ask(&service), 200);
}

#[test]
fn a_removed_member_loses_the_team() {
    let t = team_server();
    let bob = Client::new(&t.url, Some(t.bob.1.clone()));
    let device = team_device(&t.bob.0);
    sync(&bob.team(), &device).unwrap();
    assert_eq!(device.lock().unwrap().snapshot().unwrap().members.len(), 2);

    t.state.tokens.remove_user(&t.bob.0).unwrap();
    assert!(matches!(
        sync(&bob.team(), &device),
        Err(ClientError::Unauthorized(_))
    ));
    // Ada's next sync learns Bob left; his tasks would keep naming him.
    let ada = Client::new(&t.url, Some(t.ada.1.clone()));
    let ada_device = team_device(&t.ada.0);
    sync(&ada.team(), &ada_device).unwrap();
    let names: Vec<String> = ada_device
        .lock()
        .unwrap()
        .snapshot()
        .unwrap()
        .members
        .into_iter()
        .map(|m| m.name)
        .collect();
    assert_eq!(names, ["Ada"]);
}

#[test]
fn team_attachments_move_through_the_team_routes() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone()));
    let bob = Client::new(&t.url, Some(t.bob.1.clone()));
    let ada_team = team_device(&t.ada.0);
    let task = add_task(&ada_team, "Spec");
    {
        let mut store = ada_team.lock().unwrap();
        let stored = store.files().unwrap().put_bytes(b"the spec").unwrap();
        store
            .execute(Command::CreateAttachment {
                attachment: NewAttachment {
                    id: None,
                    task_id: Some(task.id.clone()),
                    meeting_id: None,
                    note_id: None,
                    board_id: None,
                    hash: stored.hash,
                    name: "spec.txt".into(),
                    mime: None,
                    size: 8,
                },
            })
            .unwrap();
    }
    let up = sync(&ada.team(), &ada_team).unwrap();
    assert_eq!(up.files_up, 1);
    let bob_team = team_device(&t.bob.0);
    let down = sync(&bob.team(), &bob_team).unwrap();
    assert_eq!(down.files_down, 1);
    let team = t.state.team.as_ref().unwrap();
    assert_eq!(team.store().files().unwrap().hashes().unwrap().len(), 1);
    assert!(
        t.state
            .store()
            .files()
            .unwrap()
            .hashes()
            .unwrap()
            .is_empty()
    );
}

// ---------------------------------------------------------------------------------------
// Member pictures (ADR 047)

/// The first bytes of a WebP, then padding: the server reads only the magic bytes.
fn webp(fill: u8) -> Vec<u8> {
    let mut bytes = b"RIFF\x20\0\0\0WEBPVP8 ".to_vec();
    bytes.extend(std::iter::repeat_n(fill, 64));
    bytes
}

#[test]
fn a_member_sets_their_picture_and_teammates_get_it() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone()));
    let bob = Client::new(&t.url, Some(t.bob.1.clone()));
    let member = ada.set_member_picture(&webp(1)).unwrap();
    assert_eq!(member.id, t.ada.0);
    let hash = member.picture.expect("a picture");

    // Bob's device pulls the member and downloads the file, so it shows offline.
    let bob_team = team_device(&t.bob.0);
    let report = sync(&bob.team(), &bob_team).unwrap();
    assert_eq!(report.files_down, 1);
    {
        let store = bob_team.lock().unwrap();
        let members = store.members().unwrap();
        let on_bob = members.iter().find(|m| m.id == t.ada.0).unwrap();
        assert_eq!(on_bob.picture.as_deref(), Some(hash.as_str()));
        assert!(store.member_picture_path(&hash).is_ok());
    }

    // The server keeps the picture through a rename (its reconcile rewrites members),
    // and while a member's picture names it, a purge leaves the file.
    t.state.tokens.rename_user(&t.ada.0, "Ada L.").unwrap();
    t.state.reconcile_members().unwrap();
    let team = t.state.team.as_ref().unwrap();
    let renamed = team.store().members().unwrap();
    let ada_member = renamed.iter().find(|m| m.id == t.ada.0).unwrap();
    assert_eq!(ada_member.name, "Ada L.");
    assert_eq!(ada_member.picture.as_deref(), Some(hash.as_str()));
    assert!(!ada.team().delete_blob(&hash).unwrap());
    assert!(team.store().files().unwrap().contains(&hash));

    // Removed: back to initials, and the file may be purged.
    let member = ada.remove_member_picture().unwrap();
    assert_eq!(member.picture, None);
    sync(&bob.team(), &bob_team).unwrap();
    let store = bob_team.lock().unwrap();
    assert!(store.members().unwrap().iter().all(|m| m.picture.is_none()));
    drop(store);
    assert!(ada.team().delete_blob(&hash).unwrap());
}

#[test]
fn a_picture_must_be_a_small_image_of_a_member() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone()));
    let refused = |e| matches!(e, ClientError::Http(400, _));
    assert!(refused(ada.set_member_picture(b"<svg/>").unwrap_err()));
    let mut big = webp(0);
    big.resize(64 * 1024 + 1, 0);
    assert!(matches!(
        ada.set_member_picture(&big).unwrap_err(),
        ClientError::Http(413, _)
    ));
    // Far over the limit: the body limit refuses it before the handler (the server may
    // close the connection while the client is still sending).
    big.resize(1024 * 1024, 0);
    assert!(ada.set_member_picture(&big).is_err());
    // Nobody pushes a member op, a picture included.
    let device = team_device(&t.ada.0);
    {
        let mut store = device.lock().unwrap();
        store
            .execute(Command::CreateMember {
                member: NewMember {
                    id: t.ada.0.clone(),
                    name: "Ada".into(),
                    ..NewMember::default()
                },
            })
            .unwrap();
    }
    assert!(sync(&ada.team(), &device).is_err());
    // Without a token, or with one of no member, there is no picture to set.
    assert!(matches!(
        Client::new(&t.url, None).set_member_picture(&webp(2)),
        Err(ClientError::Unauthorized(_))
    ));
    let stranger = t.state.tokens.add("ci", Scope::Sync).unwrap();
    assert!(matches!(
        Client::new(&t.url, Some(stranger)).set_member_picture(&webp(2)),
        Err(ClientError::Unauthorized(_))
    ));
    assert!(ada.set_member_picture(&webp(3)).is_ok());
}

// ---------------------------------------------------------------------------------------
// Boards (ADR 043, W5)

fn run(device: &Mutex<Store>, command: Command) -> Changes {
    device.lock().unwrap().execute(command).unwrap()
}

fn element(kind: ElementKind) -> NewBoardElement {
    NewBoardElement {
        id: Some(new_id()),
        ..NewBoardElement::new(kind, 0.0, 0.0, 100.0, 100.0)
    }
}

fn update(board: &Board, id: &Id, change: ElementChange) -> Command {
    Command::UpdateBoardElements {
        board_id: board.id.clone(),
        updates: vec![BoardElementUpdate {
            id: id.clone(),
            changes: vec![change],
        }],
    }
}

fn on_board(device: &Mutex<Store>, board: &Board) -> Vec<BoardElement> {
    device
        .lock()
        .unwrap()
        .board_elements(&board.id)
        .unwrap()
        .elements
}

#[test]
fn two_members_edit_one_board() {
    let t = team_server();
    let (ada, bob) = (
        Client::new(&t.url, Some(t.ada.1.clone())).team(),
        Client::new(&t.url, Some(t.bob.1.clone())).team(),
    );
    let (ada_team, bob_team) = (team_device(&t.ada.0), team_device(&t.bob.0));
    let board = run(
        &ada_team,
        Command::CreateBoard {
            board: NewBoard::default(),
        },
    )
    .boards
    .remove(0);
    let (sticky, frame, inside) = (
        element(ElementKind::Sticky),
        element(ElementKind::Frame),
        element(ElementKind::Sticky),
    );
    let connector = NewBoardElement {
        from: Some(ConnectorEnd {
            id: sticky.id.clone().unwrap(),
            anchor: Anchor::Right,
        }),
        to: Some(ConnectorEnd {
            id: inside.id.clone().unwrap(),
            anchor: Anchor::Left,
        }),
        ..element(ElementKind::Connector)
    };
    let [sticky_id, frame_id, inside_id, connector_id] =
        [&sticky, &frame, &inside, &connector].map(|e| e.id.clone().unwrap());
    run(
        &ada_team,
        Command::AddBoardElements {
            board_id: board.id.clone(),
            elements: vec![sticky, frame, inside, connector],
        },
    );
    sync(&ada, &ada_team).unwrap();
    sync(&bob, &bob_team).unwrap();
    assert_eq!(on_board(&bob_team, &board).len(), 4);
    let head = bob_team
        .lock()
        .unwrap()
        .board_elements(&board.id)
        .unwrap()
        .head;

    // Apart: Ada moves and Bob recolours one sticky; Ada deletes a frame Bob puts another
    // sticky in, and Bob deletes a sticky Ada's connector is on.
    run(
        &ada_team,
        update(&board, &sticky_id, ElementChange::X(50.0)),
    );
    run(
        &ada_team,
        Command::DeleteBoardElements {
            board_id: board.id.clone(),
            ids: vec![frame_id.clone()],
        },
    );
    run(
        &ada_team,
        update(
            &board,
            &connector_id,
            ElementChange::To(Some(ConnectorEnd {
                id: inside_id.clone(),
                anchor: Anchor::Top,
            })),
        ),
    );
    run(
        &bob_team,
        update(
            &board,
            &sticky_id,
            ElementChange::FillColor(Some("pink".into())),
        ),
    );
    run(
        &bob_team,
        update(
            &board,
            &sticky_id,
            ElementChange::FrameId(Some(frame_id.clone())),
        ),
    );
    run(
        &bob_team,
        Command::DeleteBoardElements {
            board_id: board.id.clone(),
            ids: vec![inside_id.clone()],
        },
    );
    let first = sync(&ada, &ada_team).unwrap();
    let second = sync(&bob, &bob_team).unwrap();
    sync(&ada, &ada_team).unwrap();
    assert_eq!(
        (first.repairs, second.repairs),
        (0, 0),
        "only the server repairs the team's boards"
    );

    let ada_sees = on_board(&ada_team, &board);
    assert_eq!(ada_sees, on_board(&bob_team, &board));
    assert_eq!(
        ada_sees,
        t.state
            .team
            .as_ref()
            .unwrap()
            .store()
            .board_elements(&board.id)
            .unwrap()
            .elements
    );
    let find = |id: &Id| ada_sees.iter().find(|e| e.id == *id);
    let moved = find(&sticky_id).unwrap();
    assert_eq!(
        (moved.x, moved.fill_color.as_deref(), &moved.frame_id),
        (50.0, Some("pink"), &None),
        "both edits survive, and the deleted frame is left"
    );
    assert!(find(&frame_id).is_none() && find(&inside_id).is_none());
    let line = find(&connector_id).unwrap();
    assert_eq!((&line.from_id, &line.to_id), (&Some(sticky_id), &None));
    assert!(line.points.is_some(), "its free end stays where it was");

    // Bob's open board catches up with what changed, not with everything.
    let since = bob_team
        .lock()
        .unwrap()
        .board_changes(&board.id, head)
        .unwrap();
    assert_eq!(since.elements.len(), 4, "deleted ones included");
    assert!(since.head > head);
    let quiet = bob_team
        .lock()
        .unwrap()
        .board_changes(&board.id, since.head)
        .unwrap();
    assert!(quiet.elements.is_empty());
}

#[test]
fn a_finished_edit_is_announced_at_once() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone())).team();
    let bob = Client::new(&t.url, Some(t.bob.1.clone())).team();
    let ada_team = team_device(&t.ada.0);
    let bob_team = team_device(&t.bob.0);
    let board = run(
        &ada_team,
        Command::CreateBoard {
            board: NewBoard::default(),
        },
    )
    .boards
    .remove(0);
    sync(&ada, &ada_team).unwrap();
    let head = sync(&bob, &bob_team).unwrap().head;

    let (heads, announced) = channel();
    let watcher = bob.clone();
    std::thread::spawn(move || watcher.watch(|h| heads.send(h).is_ok()));
    assert_eq!(
        announced.recv_timeout(Duration::from_secs(5)).unwrap(),
        head,
        "the stream starts with the head"
    );
    run(
        &ada_team,
        Command::AddBoardElements {
            board_id: board.id.clone(),
            elements: vec![element(ElementKind::Sticky)],
        },
    );
    let start = Instant::now();
    sync(&ada, &ada_team).unwrap();
    let next = announced.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(next > head);
    sync(&bob, &bob_team).unwrap();
    assert_eq!(on_board(&bob_team, &board).len(), 1);
    println!("pushed, announced and pulled in {:?}", start.elapsed());
}

// ---------------------------------------------------------------------------------------
// The live layer (ADR 043, W6)

/// A team board the server knows.
fn live_board(t: &Team) -> Board {
    let device = team_device(&t.ada.0);
    let board = run(
        &device,
        Command::CreateBoard {
            board: NewBoard::default(),
        },
    )
    .boards
    .remove(0);
    let ada = Client::new(&t.url, Some(t.ada.1.clone())).team();
    sync(&ada, &device).unwrap();
    board
}

/// Joins a board in the background; what its stream says, until the receiver is dropped.
fn join(client: &Client, board: &Id, peer: &str) -> Receiver<LiveEvent> {
    let (events, received) = channel();
    let (client, board, peer) = (client.clone(), board.clone(), peer.to_owned());
    std::thread::spawn(move || client.watch_live(&board, &peer, |e| events.send(e).is_ok()));
    received
}

/// The next roster, as the members' ids with their devices.
fn roster(events: &Receiver<LiveEvent>) -> Vec<(String, String)> {
    loop {
        match events.recv_timeout(Duration::from_secs(10)).unwrap() {
            LiveEvent::Roster(peers) => {
                return peers.into_iter().map(|p| (p.peer, p.user)).collect();
            }
            LiveEvent::Frames(_) | LiveEvent::Alive => {}
        }
    }
}

fn frames(events: &Receiver<LiveEvent>) -> LiveFrames {
    loop {
        match events.recv_timeout(Duration::from_secs(10)).unwrap() {
            LiveEvent::Frames(frames) => return frames,
            LiveEvent::Roster(_) | LiveEvent::Alive => {}
        }
    }
}

fn post(peer: &str, frames: Vec<serde_json::Value>) -> LivePost {
    LivePost {
        peer: peer.into(),
        frames,
        leave: false,
    }
}

#[test]
fn members_see_each_other_on_a_board() {
    let t = team_server();
    let board = live_board(&t);
    let ada = Client::new(&t.url, Some(t.ada.1.clone()));
    let bob = Client::new(&t.url, Some(t.bob.1.clone()));
    let (pa, pb) = (
        ("pa".to_owned(), t.ada.0.clone()),
        ("pb".to_owned(), t.bob.0.clone()),
    );

    let ada_sees = join(&ada, &board.id, "pa");
    assert_eq!(roster(&ada_sees), std::slice::from_ref(&pa));
    let bob_sees = join(&bob, &board.id, "pb");
    assert_eq!(roster(&bob_sees), [pa.clone(), pb.clone()]);
    assert_eq!(roster(&ada_sees), [pa.clone(), pb]);

    // The server says who sent them, and the sender does not hear its own.
    let cursor = serde_json::json!({"t": "cursor", "x": 1.5, "y": -2});
    ada.live_send(&board.id, &post("pa", vec![cursor.clone()]))
        .unwrap();
    let got = frames(&bob_sees);
    assert_eq!((got.peer.as_str(), &got.user), ("pa", &t.ada.0));
    assert_eq!(got.frames, [cursor]);
    bob.live_send(
        &board.id,
        &post("pb", vec![serde_json::json!({"t": "bob"})]),
    )
    .unwrap();
    assert_eq!(frames(&ada_sees).peer, "pb");

    // Nobody speaks through another's device, or without one.
    for (peer, client) in [("pa", &bob), ("nobody", &ada)] {
        let refused = client.live_send(&board.id, &post(peer, vec![serde_json::json!(1)]));
        assert!(
            matches!(
                refused,
                Err(ClientError::Unauthorized(_) | ClientError::Http(410, _))
            ),
            "{refused:?}"
        );
    }

    // Closing the board says so at once.
    let leave = LivePost {
        leave: true,
        ..post("pb", Vec::new())
    };
    bob.live_send(&board.id, &leave).unwrap();
    assert_eq!(roster(&ada_sees), [pa]);
}

#[test]
fn the_live_layer_is_for_members_and_their_boards() {
    let t = team_server();
    let board = live_board(&t);
    let ada = Client::new(&t.url, Some(t.ada.1.clone()));
    let nobody = t.state.tokens.add("plain", Scope::Sync).unwrap();
    for client in [Client::new(&t.url, None), Client::new(&t.url, Some(nobody))] {
        let refused = client.watch_live(&board.id, "p", |_| true);
        assert!(matches!(refused, Err(ClientError::Unauthorized(_))));
        let refused = client.live_send(&board.id, &post("p", Vec::new()));
        assert!(matches!(refused, Err(ClientError::Unauthorized(_))));
    }
    let unknown = ada.watch_live(&new_id(), "p", |_| true);
    assert!(matches!(unknown, Err(ClientError::Http(404, _))));
    let odd = ada.watch_live(&board.id, "a%20b", |_| true);
    assert!(matches!(odd, Err(ClientError::Http(400, _))));

    // Too much in one go, or too often.
    let _events = join(&ada, &board.id, "pa");
    while t.state.live.open_boards() == 0 {
        std::thread::sleep(Duration::from_millis(5));
    }
    let big = serde_json::json!({"t": "x".repeat(LIVE_MAX_BYTES)});
    let refused = ada.live_send(&board.id, &post("pa", vec![big]));
    assert!(
        matches!(refused, Err(ClientError::Http(413, _))),
        "{refused:?}"
    );
    let refused = (0..60)
        .map(|i| ada.live_send(&board.id, &post("pa", vec![serde_json::json!(i)])))
        .find_map(|r| r.err());
    assert!(
        matches!(refused, Some(ClientError::Http(429, _))),
        "{refused:?}"
    );
}

#[test]
fn a_removed_member_stops_hearing_a_board() {
    let t = team_server();
    let board = live_board(&t);
    let bob = Client::new(&t.url, Some(t.bob.1.clone()));
    let events = join(&bob, &board.id, "pb");
    roster(&events);
    t.state.tokens.remove_user(&t.bob.0).unwrap();
    let start = Instant::now();
    while events.recv_timeout(Duration::from_secs(10)).is_ok() {
        assert!(start.elapsed() < Duration::from_secs(10), "still listening");
    }
    assert_eq!(t.state.live.open_boards(), 0);
}

/// Five members moving at 14 a second each: what the plan asks of one board.
#[test]
fn five_members_move_at_once() {
    const MEMBERS: usize = 5;
    const SENT: usize = 42;
    let t = team_server();
    let board = live_board(&t);
    let clients: Vec<Client> = (0..MEMBERS)
        .map(|i| {
            let user = t.state.tokens.add_user(&format!("Member {i}")).unwrap();
            let token = t
                .state
                .tokens
                .add_for(&format!("device-{i}"), Scope::Sync, Some(&user.id))
                .unwrap();
            Client::new(&t.url, Some(token))
        })
        .collect();
    let streams: Vec<_> = clients
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let events = join(c, &board.id, &format!("p{i}"));
            roster(&events);
            events
        })
        .collect();

    let start = Instant::now();
    let senders: Vec<_> = clients
        .iter()
        .cloned()
        .enumerate()
        .map(|(i, client)| {
            let board = board.id.clone();
            std::thread::spawn(move || {
                for _ in 0..SENT {
                    let at = u64::try_from(start.elapsed().as_micros()).unwrap();
                    let frame = serde_json::json!({"t": "cursor", "at": at});
                    client
                        .live_send(&board, &post(&format!("p{i}"), vec![frame]))
                        .unwrap();
                    std::thread::sleep(Duration::from_millis(70));
                }
            })
        })
        .collect();
    let readers: Vec<_> = streams
        .into_iter()
        .map(|events| {
            std::thread::spawn(move || {
                (0..SENT * (MEMBERS - 1))
                    .map(|_| {
                        let sent = frames(&events).frames[0]["at"].as_u64().unwrap();
                        let now = u64::try_from(start.elapsed().as_micros()).unwrap();
                        now - sent
                    })
                    .collect::<Vec<u64>>()
            })
        })
        .collect();
    for sender in senders {
        sender.join().unwrap();
    }
    let mut took: Vec<u64> = readers
        .into_iter()
        .flat_map(|r| r.join().unwrap())
        .collect();
    took.sort_unstable();
    assert_eq!(took.len(), MEMBERS * (MEMBERS - 1) * SENT, "none was lost");
    let at = |part: usize| took[(took.len() - 1) * part / 100];
    println!(
        "{} frames: median {} µs, p95 {} µs, max {} µs",
        took.len(),
        at(50),
        at(95),
        at(100)
    );
    assert!(at(95) < 150_000, "a cursor within 150 ms");
}

/// An op as a tampered app would push it, stamped now.
fn forged(
    member: &str,
    entity: &str,
    entity_id: &str,
    kind: &str,
    patch: serde_json::Value,
) -> SyncOp {
    SyncOp {
        op_id: new_id(),
        device_id: "forger".into(),
        hlc: format!("{:013}-00000-forger", now_ms()),
        entity: entity.into(),
        entity_id: entity_id.into(),
        kind: kind.into(),
        patch: patch.as_object().unwrap().clone(),
        batch_id: None,
        author_id: Some(member.into()),
    }
}

fn push_ops(
    client: &Client,
    device: &Mutex<Store>,
    ops: Vec<SyncOp>,
) -> Result<PushResult, ClientError> {
    let schema_version = device.lock().unwrap().schema_version().unwrap();
    client.push(&PushRequest {
        schema_version,
        ops,
    })
}

#[test]
fn the_servers_calendar_is_not_a_members() {
    use taskmaster_core::calendar::{CaldavCredentials, CalendarRunner, EventRange, RunnerRequest};
    let t = team_server();
    // Whoever runs the server hands its calendar to the server, with a token of no user.
    let owner = t.state.tokens.add("owner", Scope::Sync).unwrap();
    let owner = Client::new(&t.url, Some(owner));
    owner
        .calendar_runner(&RunnerRequest {
            runner: CalendarRunner::Server,
            device_id: "owner-laptop".into(),
            credentials: None,
            caldav: Some(CaldavCredentials {
                server_url: "https://caldav.example".into(),
                username: "owner".into(),
                password: "owner-secret".into(),
                home_url: Some("https://caldav.example/owner/".into()),
            }),
            ics_feeds: Vec::new(),
        })
        .unwrap();
    assert!(owner.calendar_status().unwrap().caldav.is_some());

    let bob = Client::new(&t.url, Some(t.bob.1.clone()));
    // Taking the calendar back would answer with the password.
    let took = bob.calendar_runner(&RunnerRequest {
        runner: CalendarRunner::ThisDevice,
        device_id: "bob-laptop".into(),
        credentials: None,
        caldav: None,
        ics_feeds: Vec::new(),
    });
    assert!(
        matches!(took, Err(ClientError::Unauthorized(_))),
        "{:?}",
        took.map(|t| t.caldav.map(|c| c.password))
    );
    // Bob's app sees no server runner, so it keeps his calendar on his device.
    let status = bob.calendar_status().unwrap();
    assert_eq!(status.runner, CalendarRunner::ThisDevice);
    assert!(status.caldav.is_none() && status.sources.is_empty());
    assert!(matches!(
        bob.calendar_events(&EventRange {
            from: 0,
            to: 86_400_000,
            from_date: "1970-01-01".into(),
            to_date: "1970-01-02".into(),
        }),
        Err(ClientError::Unauthorized(_))
    ));
    assert!(matches!(
        bob.calendar_sync(),
        Err(ClientError::Unauthorized(_))
    ));
    assert!(matches!(
        bob.calendar_shown("cal", false),
        Err(ClientError::Unauthorized(_))
    ));
    assert!(matches!(
        bob.calendar_feeds(),
        Err(ClientError::Unauthorized(_))
    ));
    assert!(matches!(
        bob.create_calendar_feed(&taskmaster_core::calendar::NewCalendarFeedLink {
            label: "Bob's".into(),
            private_titles: false,
        }),
        Err(ClientError::Unauthorized(_))
    ));
    assert!(matches!(
        bob.calendar_add_ics(&taskmaster_core::calendar::IcsFeedInput {
            url: "https://example.org/holidays.ics".into(),
            name: "Holidays".into(),
            color: None,
        }),
        Err(ClientError::Unauthorized(_))
    ));
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .into();
    for path in ["/roadmap.svg", "/roadmap.png"] {
        let status = agent
            .get(format!("{}{path}", t.url))
            .header("authorization", format!("Bearer {}", t.bob.1))
            .call()
            .unwrap()
            .status()
            .as_u16();
        assert_eq!(status, 403, "{path}");
    }
    // The server still runs the calendar.
    assert_eq!(
        owner.calendar_status().unwrap().runner,
        CalendarRunner::Server
    );

    // Each member's devices take turns on their own calendar, not on the server's or on
    // another member's.
    let ada = Client::new(&t.url, Some(t.ada.1.clone()));
    assert!(ada.calendar_lease("ada-laptop", false).unwrap());
    assert!(!ada.calendar_lease("ada-desktop", false).unwrap());
    assert!(bob.calendar_lease("bob-laptop", false).unwrap());
    assert!(ada.calendar_lease("ada-laptop", true).unwrap());
    assert!(ada.calendar_lease("ada-desktop", false).unwrap());
}

#[test]
fn a_member_cannot_rewrite_or_delete_anothers_comment() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone())).team();
    let bob = Client::new(&t.url, Some(t.bob.1.clone())).team();
    let adev = team_device(&t.ada.0);
    let task = add_task(&adev, "shared");
    let comment = run(
        &adev,
        Command::CreateComment {
            comment: NewComment {
                id: None,
                task_id: task.id.clone(),
                body: "ship it".into(),
            },
        },
    )
    .comments[0]
        .id
        .clone();
    sync(&ada, &adev).unwrap();
    let bdev = team_device(&t.bob.0);
    sync(&bob, &bdev).unwrap();

    let now = now_ms();
    for (kind, patch) in [
        (
            "update",
            serde_json::json!({ "body": "do NOT ship it", "updated_at": now }),
        ),
        (
            "delete",
            serde_json::json!({ "deleted_at": now, "updated_at": now }),
        ),
        // A create under the same id overwrites the row.
        (
            "create",
            serde_json::json!({ "task_id": task.id, "body": "mine now", "author_id": t.bob.0,
                                "created_at": now, "updated_at": now }),
        ),
    ] {
        match push_ops(
            &bob,
            &bdev,
            vec![forged(&t.bob.0, "comment", &comment, kind, patch)],
        ) {
            Err(ClientError::Http(400, message)) => {
                assert!(message.contains("someone else wrote"), "{kind}: {message}");
            }
            other => panic!("{kind}: expected a refusal, got {other:?}"),
        }
    }
    sync(&ada, &adev).unwrap();
    let seen = adev.lock().unwrap().snapshot().unwrap().comments;
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].body, "ship it");
    assert_eq!(seen[0].author_id.as_deref(), Some(t.ada.0.as_str()));

    // Bob's own comment, made and edited in one push, goes through.
    run(
        &bdev,
        Command::CreateComment {
            comment: NewComment {
                id: None,
                task_id: task.id.clone(),
                body: "first".into(),
            },
        },
    );
    let mine = bdev
        .lock()
        .unwrap()
        .snapshot()
        .unwrap()
        .comments
        .into_iter()
        .find(|c| c.body == "first")
        .unwrap()
        .id;
    run(
        &bdev,
        Command::UpdateComment {
            id: mine,
            body: "second".into(),
        },
    );
    sync(&bob, &bdev).unwrap();
    sync(&ada, &adev).unwrap();
    let bodies: Vec<String> = adev
        .lock()
        .unwrap()
        .snapshot()
        .unwrap()
        .comments
        .into_iter()
        .map(|c| c.body)
        .collect();
    assert_eq!(bodies, ["ship it", "second"]);
}

#[test]
fn a_member_cannot_write_as_another() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone())).team();
    let bob = Client::new(&t.url, Some(t.bob.1.clone())).team();
    let adev = team_device(&t.ada.0);
    let task = add_task(&adev, "shared");
    let board = run(
        &adev,
        Command::CreateBoard {
            board: NewBoard::default(),
        },
    )
    .boards
    .remove(0);
    sync(&ada, &adev).unwrap();
    let bdev = team_device(&t.bob.0);
    sync(&bob, &bdev).unwrap();

    let now = now_ms();
    let as_ada = [
        (
            "comment",
            serde_json::json!({ "task_id": task.id, "body": "I approve (not really Ada)",
                                "author_id": t.ada.0, "created_at": now, "updated_at": now }),
        ),
        (
            "board_comment",
            serde_json::json!({ "board_id": board.id, "x": 0.0, "y": 0.0, "body": "Ada says",
                                "author_id": t.ada.0, "created_at": now, "updated_at": now }),
        ),
        (
            "board_element",
            serde_json::json!({ "board_id": board.id, "kind": "sticky", "rank": "m", "x": 0.0,
                                "y": 0.0, "w": 10.0, "h": 10.0, "author_id": t.ada.0,
                                "created_at": now, "updated_at": now }),
        ),
    ];
    for (entity, patch) in as_ada {
        match push_ops(
            &bob,
            &bdev,
            vec![forged(&t.bob.0, entity, &new_id(), "create", patch)],
        ) {
            Err(ClientError::Http(400, message)) => {
                assert!(message.contains("another author"), "{entity}: {message}");
            }
            other => panic!("{entity}: expected a refusal, got {other:?}"),
        }
    }
    sync(&ada, &adev).unwrap();
    let store = adev.lock().unwrap();
    assert!(store.snapshot().unwrap().comments.is_empty());
    let content = store.board_elements(&board.id).unwrap();
    assert!(content.elements.is_empty() && content.comments.is_empty());
}

#[test]
fn anyone_resolves_a_board_thread_but_only_its_author_edits_it() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone())).team();
    let bob = Client::new(&t.url, Some(t.bob.1.clone())).team();
    let adev = team_device(&t.ada.0);
    let board = run(
        &adev,
        Command::CreateBoard {
            board: NewBoard::default(),
        },
    )
    .boards
    .remove(0);
    let thread = run(
        &adev,
        Command::CreateBoardComment {
            comment: NewBoardComment {
                board_id: board.id.clone(),
                x: Some(10.0),
                y: Some(10.0),
                body: "Which colour?".into(),
                ..NewBoardComment::default()
            },
        },
    )
    .board_comments[0]
        .id
        .clone();
    sync(&ada, &adev).unwrap();
    let bdev = team_device(&t.bob.0);
    sync(&bob, &bdev).unwrap();

    run(
        &bdev,
        Command::UpdateBoardComment {
            id: thread.clone(),
            changes: vec![BoardCommentChange::Resolved(true)],
        },
    );
    sync(&bob, &bdev).unwrap();

    let edit = forged(
        &t.bob.0,
        "board_comment",
        &thread,
        "update",
        serde_json::json!({ "body": "Blue, said Ada", "updated_at": now_ms() }),
    );
    assert!(matches!(
        push_ops(&bob, &bdev, vec![edit]),
        Err(ClientError::Http(400, _))
    ));

    sync(&ada, &adev).unwrap();
    let comments = adev
        .lock()
        .unwrap()
        .board_elements(&board.id)
        .unwrap()
        .comments;
    assert_eq!(comments[0].body, "Which colour?");
    assert!(
        comments[0].resolved_at.is_some(),
        "Bob's resolve went through"
    );
}

/// A server restored from a backup: the device sees the server behind its cursor and
/// resends its whole log, with the members and others' ops it once pulled.
#[test]
fn a_team_device_resends_everything_after_a_server_reset() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone())).team();
    let bob = Client::new(&t.url, Some(t.bob.1.clone())).team();
    let bdev = team_device(&t.bob.0);
    add_task(&bdev, "Bob's");
    sync(&bob, &bdev).unwrap();
    let adev = team_device(&t.ada.0);
    add_task(&adev, "Ada's");
    sync(&ada, &adev).unwrap();

    adev.lock().unwrap().restart_sync().unwrap();
    sync(&ada, &adev).unwrap();
    add_task(&adev, "after");
    sync(&ada, &adev).unwrap();
    assert_eq!(titles(&adev), ["Ada's", "Bob's", "after"]);
    sync(&bob, &bdev).unwrap();
    assert_eq!(titles(&bdev), ["Ada's", "Bob's", "after"]);
}

/// Ops of a teammate the server lacks (lost in a restore) are taken in from any member's
/// device: it may hold the only copy left. One that breaks a rule (a comment in someone
/// else's words) is left out without refusing the rest.
#[test]
fn a_teammates_lost_ops_are_taken_in() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone())).team();
    let adev = team_device(&t.ada.0);
    add_task(&adev, "Ada's");
    let task = add_task(&adev, "Bob's");
    let mut ops = adev.lock().unwrap().outbox(100).unwrap().ops;
    for op in ops.iter_mut().filter(|op| op.entity_id == task.id) {
        op.author_id = Some(t.bob.0.clone());
    }
    // As Bob's, a comment in Ada's name: not his to write.
    let mut words = ops[0].clone();
    words.op_id = new_id();
    words.entity = "comment".into();
    words.entity_id = new_id();
    words.kind = "create".into();
    words.author_id = Some(t.bob.0.clone());
    words.patch = serde_json::json!({
        "task_id": task.id, "body": "Ada agrees", "author_id": t.ada.0,
        "created_at": 1, "updated_at": 1,
    })
    .as_object()
    .unwrap()
    .clone();
    ops.push(words);
    let pushed = push_ops(&ada, &adev, ops).unwrap();
    assert_eq!(pushed.skipped, 0);
    let team = t.state.team.as_ref().unwrap();
    let mut on_server: Vec<String> = team
        .store()
        .snapshot()
        .unwrap()
        .tasks
        .into_iter()
        .map(|t| t.title)
        .collect();
    on_server.sort();
    assert_eq!(on_server, ["Ada's", "Bob's"]);
    assert!(team.store().snapshot().unwrap().comments.is_empty());
}

/// Bob's task, as Ada's device pulled it before the server was restored from a backup that
/// lacks it.
fn bobs_lost_task(t: &Team) -> (Mutex<Store>, Mutex<Store>, Task) {
    let bdev = team_device(&t.bob.0);
    let task = add_task(&bdev, "Bob's");
    let adev = team_device(&t.ada.0);
    let bobs = bdev.lock().unwrap().outbox(100).unwrap().ops;
    adev.lock().unwrap().apply_remote(bobs, None).unwrap();
    (adev, bdev, task)
}

fn titles_on_server(t: &Team) -> Vec<String> {
    let team = t.state.team.as_ref().unwrap();
    let mut titles: Vec<String> = team
        .store()
        .snapshot()
        .unwrap()
        .tasks
        .into_iter()
        .map(|t| t.title)
        .collect();
    titles.sort();
    titles
}

/// After a restore, Ada's device sends again Bob's task it pulled, with her edit to it:
/// both land without Bob's device, which may never come back.
#[test]
fn a_restore_is_repaired_by_any_members_device() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone())).team();
    let (adev, _bdev, task) = bobs_lost_task(&t);
    run(
        &adev,
        Command::UpdateTask {
            id: task.id.clone(),
            changes: vec![TaskChange::Title("Bob's, edited by Ada".into())],
        },
    );
    // What noticing the restore does: everything it holds goes again.
    adev.lock().unwrap().restart_sync().unwrap();
    assert_eq!(sync(&ada, &adev).unwrap().waiting, 0);
    assert_eq!(titles_on_server(&t), ["Bob's, edited by Ada"]);
    let team = t.state.team.as_ref().unwrap();
    let activity = team.store().task_activity(&task.id, 5).unwrap();
    assert!(
        activity
            .iter()
            .any(|a| a.author_id.as_deref() == Some(t.bob.0.as_str())),
        "the create is still Bob's"
    );
}

/// An edit to a row the server lacks, from a device that does not hold its create, waits
/// for it without holding back the rest.
#[test]
fn an_edit_to_a_row_the_server_lacks_waits_without_blocking() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone())).team();
    let bob = Client::new(&t.url, Some(t.bob.1.clone())).team();
    let (adev, bdev, task) = bobs_lost_task(&t);
    run(
        &adev,
        Command::UpdateTask {
            id: task.id.clone(),
            changes: vec![TaskChange::Title("Bob's, edited by Ada".into())],
        },
    );
    add_task(&adev, "Ada's");
    // Bob's create is not in Ada's outbox (no restart): her edit has no row yet.
    assert_eq!(sync(&ada, &adev).unwrap().waiting, 1);
    assert_eq!(titles_on_server(&t), ["Ada's"]);
    sync(&bob, &bdev).unwrap();
    assert_eq!(sync(&ada, &adev).unwrap().waiting, 0);
    assert_eq!(titles_on_server(&t), ["Ada's", "Bob's, edited by Ada"]);
    assert!(adev.lock().unwrap().outbox(10).unwrap().ops.is_empty());
}

/// Deletes always win: a create sent again never brings back a deleted task, and a delete
/// of a row the server lacks waits for it and then applies.
#[test]
fn deletes_stick_through_a_restore() {
    // Bob deleted his task; Ada's device sends its create again first, then Bob's syncs.
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone())).team();
    let bob = Client::new(&t.url, Some(t.bob.1.clone())).team();
    let (adev, bdev, task) = bobs_lost_task(&t);
    run(
        &bdev,
        Command::DeleteTask {
            id: task.id.clone(),
        },
    );
    adev.lock().unwrap().restart_sync().unwrap();
    sync(&ada, &adev).unwrap();
    assert_eq!(titles_on_server(&t), ["Bob's"]);
    sync(&bob, &bdev).unwrap();
    assert!(titles_on_server(&t).is_empty());
    // Ada's device resending its whole log once more changes nothing; it sees the delete.
    adev.lock().unwrap().restart_sync().unwrap();
    sync(&ada, &adev).unwrap();
    assert!(titles_on_server(&t).is_empty());
    assert!(titles(&adev).is_empty());

    // Ada deletes Bob's lost task: sent again with its create, the task ends deleted.
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone())).team();
    let (adev, _bdev, task) = bobs_lost_task(&t);
    run(
        &adev,
        Command::DeleteTask {
            id: task.id.clone(),
        },
    );
    adev.lock().unwrap().restart_sync().unwrap();
    sync(&ada, &adev).unwrap();
    assert!(titles_on_server(&t).is_empty());

    // Without its create in Ada's outbox, the delete waits for it, then applies.
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone())).team();
    let bob = Client::new(&t.url, Some(t.bob.1.clone())).team();
    let (adev, bdev, task) = bobs_lost_task(&t);
    run(
        &adev,
        Command::DeleteTask {
            id: task.id.clone(),
        },
    );
    assert_eq!(sync(&ada, &adev).unwrap().waiting, 1);
    sync(&bob, &bdev).unwrap();
    assert_eq!(titles_on_server(&t), ["Bob's"]);
    sync(&ada, &adev).unwrap();
    assert!(titles_on_server(&t).is_empty());
    sync(&bob, &bdev).unwrap();
    assert!(titles(&bdev).is_empty(), "Bob's device sees it deleted too");
}

/// A removed member's share links stop opening with their tokens: an edit link would
/// otherwise go on writing in the team space in their name.
#[test]
fn a_removed_members_share_links_stop_opening() {
    let t = team_server();
    let device = team_device(&t.ada.0);
    let board = run(
        &device,
        Command::CreateBoard {
            board: NewBoard::default(),
        },
    )
    .boards
    .remove(0);
    let ada = Client::new(&t.url, Some(t.ada.1.clone()));
    sync(&ada.team(), &device).unwrap();
    let issued = ada
        .create_share_link(&NewShareLink {
            board_id: board.id.clone(),
            mode: ShareMode::Edit,
            expires_at: None,
        })
        .unwrap();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .into();
    let auth = format!("Bearer {}", issued.token);
    let read = || {
        agent
            .get(format!("{}/share/board", t.url))
            .header("authorization", &auth)
            .call()
            .unwrap()
            .status()
            .as_u16()
    };
    assert_eq!(read(), 200);

    // The last admin stays (ADR 048): Bob takes over first.
    t.state
        .tokens
        .set_role(&t.bob.0, MemberRole::Admin)
        .unwrap();
    t.state.tokens.remove_user(&t.ada.0).unwrap();
    assert_eq!(read(), 401);
    let body = serde_json::json!({ "commands": [{ "op": "add", "elements": [{
        "kind": "sticky", "x": 0.0, "y": 0.0, "w": 10.0, "h": 10.0, "text": "after removal",
    }] }] });
    let wrote = agent
        .post(format!("{}/share/board/execute", t.url))
        .header("authorization", &auth)
        .header("content-type", "application/json")
        .send(serde_json::to_vec(&body).unwrap().as_slice())
        .unwrap()
        .status()
        .as_u16();
    assert_eq!(wrote, 401);
    let team = t.state.team.as_ref().unwrap();
    assert!(
        team.store()
            .board_elements(&board.id)
            .unwrap()
            .elements
            .is_empty()
    );
}

/// A comment out of sight (deleted, or on a deleted task that anyone may restore) still
/// belongs to its author: nobody else revives it with their words under its author's name.
#[test]
fn a_hidden_comment_stays_its_authors() {
    let t = team_server();
    let ada = Client::new(&t.url, Some(t.ada.1.clone())).team();
    let bob = Client::new(&t.url, Some(t.bob.1.clone())).team();
    let adev = team_device(&t.ada.0);
    let task = add_task(&adev, "shared");
    let comment = |body: &str| NewComment {
        id: None,
        task_id: task.id.clone(),
        body: body.into(),
    };
    let gone = run(
        &adev,
        Command::CreateComment {
            comment: comment("deleted later"),
        },
    )
    .comments[0]
        .id
        .clone();
    run(&adev, Command::DeleteComment { id: gone.clone() });
    sync(&ada, &adev).unwrap();
    let bdev = team_device(&t.bob.0);
    sync(&bob, &bdev).unwrap();

    let revive = forged(
        &t.bob.0,
        "comment",
        &gone,
        "update",
        serde_json::json!({ "deleted_at": null, "body": "Ada never said this", "updated_at": now_ms() }),
    );
    match push_ops(&bob, &bdev, vec![revive]) {
        Err(ClientError::Http(400, message)) => {
            assert!(message.contains("someone else wrote"), "{message}")
        }
        other => panic!("expected a refusal, got {other:?}"),
    }

    // Bob brings back his own deleted comment with undo: his to do.
    let mine = run(
        &bdev,
        Command::CreateComment {
            comment: comment("Bob's"),
        },
    )
    .comments[0]
        .id
        .clone();
    sync(&bob, &bdev).unwrap();
    run(&bdev, Command::DeleteComment { id: mine.clone() });
    sync(&bob, &bdev).unwrap();
    bdev.lock().unwrap().undo().unwrap().unwrap();
    sync(&bob, &bdev).unwrap();
    sync(&ada, &adev).unwrap();
    let bodies: Vec<String> = adev
        .lock()
        .unwrap()
        .snapshot()
        .unwrap()
        .comments
        .into_iter()
        .map(|c| c.body)
        .collect();
    assert_eq!(bodies, ["Bob's"]);
}
