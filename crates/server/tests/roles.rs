//! Team management over HTTP (ADR 048): what a viewer may send, the admin routes, and
//! joining with an invite link through the client and the engine a device uses.

use std::path::PathBuf;
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use taskmaster_client::engine::{Engine, Host, SyncAccount, SyncStatus, TeamRound, team_round};
use taskmaster_client::{Client, Error as ClientError, Files, LiveEvent, Replica, sync};
use taskmaster_core::*;
use taskmaster_server::auth::{Scope, Tokens};
use taskmaster_server::config::Config;
use taskmaster_server::{AppState, router};

fn temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("tm-roles-{label}-{}", new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

struct Team {
    url: String,
    state: Arc<AppState>,
    /// An admin, and a member: id and token.
    ada: (String, String),
    bob: (String, String),
}

impl Team {
    fn ada(&self) -> Client {
        Client::new(&self.url, Some(self.ada.1.clone()))
    }
    fn bob(&self) -> Client {
        Client::new(&self.url, Some(self.bob.1.clone()))
    }
    fn make_bob(&self, role: MemberRole) {
        self.ada()
            .change_person(
                &self.bob.0,
                &TeamPersonChange {
                    role: Some(role),
                    ..TeamPersonChange::default()
                },
            )
            .unwrap();
    }
    fn tasks(&self) -> Vec<String> {
        let team = self.state.team.as_ref().unwrap();
        let mut out: Vec<String> = (team.store().snapshot().unwrap().tasks.into_iter())
            .map(|t| t.title)
            .collect();
        out.sort();
        out
    }
}

fn team_with(tweak: impl FnOnce(&mut Config)) -> Team {
    let dir = temp_dir("data");
    let tokens = Tokens::open_in_memory().unwrap();
    let ada = tokens.add_user("Ada").unwrap();
    let bob = tokens.add_user("Bob").unwrap();
    let token = |name: &str, id: &str| tokens.add_for(name, Scope::Sync, Some(id)).unwrap();
    let ada = (ada.id.clone(), token("ada-laptop", &ada.id));
    let bob = (bob.id.clone(), token("bob-laptop", &bob.id));
    let mut config = Config {
        data_dir: dir.clone(),
        auth: AuthMode::Token,
        team: true,
        team_name: "Platform".into(),
        ..Config::default()
    };
    tweak(&mut config);
    let store = Store::open(dir.join("tasks.sqlite")).unwrap();
    let state = AppState::new(config, store, tokens);
    let app = router(state.clone());
    let (tx, rx) = channel();
    std::thread::spawn(move || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::serve::Listener;
            let listener = taskmaster_server::listen("127.0.0.1:0").await.unwrap();
            tx.send(listener.local_addr().unwrap()).unwrap();
            axum::serve(listener, app).await.unwrap();
        });
    });
    Team {
        url: format!("http://{}", rx.recv().unwrap()),
        state,
        ada,
        bob,
    }
}

fn team() -> Team {
    team_with(|_| {})
}

/// A device's copy of the team space, as the desktop keeps it (it may be closed).
fn copy(member: &str) -> Mutex<Option<Store>> {
    let mut store = Store::open_in_memory()
        .unwrap()
        .with_files(temp_dir("files"));
    store.set_author(Some(member.into()));
    store.set_repairs(false);
    Mutex::new(Some(store))
}

fn run(device: &Mutex<Option<Store>>, command: Command) -> Changes {
    let mut store = device.lock().unwrap();
    store.as_mut().unwrap().execute(command).unwrap()
}

fn create_task(title: &str) -> Command {
    Command::CreateTask {
        task: NewTask {
            title: title.into(),
            ..NewTask::default()
        },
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

/// An op as a tampered app would push it, stamped now.
fn forged(author: &str, entity: &str, id: &str, kind: &str, patch: serde_json::Value) -> SyncOp {
    SyncOp {
        op_id: new_id(),
        device_id: "forger".into(),
        hlc: format!("{:013}-00000-forger", now_ms()),
        entity: entity.into(),
        entity_id: id.into(),
        kind: kind.into(),
        patch: patch.as_object().unwrap().clone(),
        batch_id: None,
        author_id: Some(author.into()),
    }
}

fn push(t: &Team, client: &Client, ops: Vec<SyncOp>) -> Result<PushResult, ClientError> {
    let schema_version = t.state.store().schema_version().unwrap();
    client.team().push(&PushRequest {
        schema_version,
        ops,
    })
}

fn is_forbidden<T: std::fmt::Debug>(result: Result<T, ClientError>) {
    assert!(
        matches!(result, Err(ClientError::Unauthorized(_))),
        "{result:?}"
    );
}

fn http<T: std::fmt::Debug>(result: Result<T, ClientError>, code: u16, word: &str) {
    match result {
        Err(ClientError::Http(got, message)) if got == code => {
            assert!(message.contains(word), "{message}");
        }
        other => panic!("wanted HTTP {code}: {other:?}"),
    }
}

// ---------------------------------------------------------------------------------------
// A viewer

#[test]
fn a_viewer_reads_and_comments_and_the_server_takes_nothing_else() {
    let t = team();
    let ada = copy(&t.ada.0);
    let task = run(&ada, create_task("Ship")).tasks.remove(0);
    sync(&t.ada().team(), &ada).unwrap();
    t.make_bob(MemberRole::Viewer);
    let me = t.bob().info().unwrap().team.unwrap().me.unwrap();
    assert_eq!(me.role, MemberRole::Viewer);

    // Their device reads everything, knows its role, and its comment reaches the others.
    let bob = copy(&t.bob.0);
    run_round(&t, &bob);
    assert_eq!(
        bob.lock().unwrap().as_ref().unwrap().author_role(),
        Some(MemberRole::Viewer)
    );
    run(&bob, comment(&task.id, "Looks good"));
    run_round(&t, &bob);
    sync(&t.ada().team(), &ada).unwrap();
    let snapshot = ada.lock().unwrap().as_ref().unwrap().snapshot().unwrap();
    assert_eq!(snapshot.comments[0].body, "Looks good");

    // Whatever their app sends besides: refused, and not as a lost membership (401, 403),
    // which would make the device delete its copy.
    let rename = serde_json::json!({ "title": "Mine now" });
    let own = forged(&t.bob.0, "task", &task.id, "update", rename.clone());
    http(push(&t, &t.bob(), vec![own]), 400, "viewer");
    // Under a teammate's name: left out.
    let as_ada = forged(&t.ada.0, "task", &task.id, "update", rename);
    assert_eq!(push(&t, &t.bob(), vec![as_ada]).unwrap().applied, 0);
    assert_eq!(t.tasks(), ["Ship"]);

    // Files neither come nor go.
    let bytes = b"a file";
    let hash = {
        let team = t.state.team.as_ref().unwrap();
        let store = team.store();
        store.files().unwrap().put_bytes(bytes).unwrap().hash
    };
    http(t.bob().team().put_blob(&hash, bytes), 400, "viewer");
    assert!(!t.bob().team().delete_blob(&hash).unwrap());
    assert_eq!(t.bob().team().get_blob(&hash).unwrap(), bytes);

    // Made a member again, they edit.
    t.make_bob(MemberRole::Member);
    run_round(&t, &bob);
    run(&bob, create_task("From Bob"));
    run_round(&t, &bob);
    assert_eq!(t.tasks(), ["From Bob", "Ship"]);
}

fn run_round(t: &Team, device: &Mutex<Option<Store>>) {
    let done = team_round(&t.bob(), device, Files::All).unwrap();
    assert!(matches!(done, TeamRound::Done(_)), "{done:?}");
}

#[test]
fn edits_waiting_when_the_role_changed_do_not_stop_sync_for_good() {
    let t = team();
    let bob = copy(&t.bob.0);
    run_round(&t, &bob);
    run(&bob, create_task("Made offline"));
    t.make_bob(MemberRole::Viewer);

    let round = team_round(&t.bob(), &bob, Files::All).unwrap();
    let TeamRound::Demoted(info) = round else {
        panic!("{round:?}");
    };
    assert_eq!(info.me.unwrap().role, MemberRole::Viewer);
    // What a shell does then: a new copy, which syncs.
    let again = copy(&t.bob.0);
    run_round(&t, &again);
    assert!(t.tasks().is_empty());

    // A round that fails for another reason stays an error, and a removed member leaves.
    t.ada().remove_person(&t.bob.0).unwrap();
    let left = team_round(&t.bob(), &again, Files::All).unwrap();
    assert_eq!(left, TeamRound::Left);
}

#[test]
fn a_viewer_resolves_only_their_own_threads() {
    let t = team();
    let ada = copy(&t.ada.0);
    let board = NewBoard::default();
    let board = run(&ada, Command::CreateBoard { board }).boards.remove(0);
    let thread = |device: &Mutex<Option<Store>>| {
        let comment = NewBoardComment {
            board_id: board.id.clone(),
            body: "Why?".into(),
            x: Some(1.0),
            y: Some(1.0),
            ..NewBoardComment::default()
        };
        run(device, Command::CreateBoardComment { comment })
            .board_comments
            .remove(0)
            .id
    };
    let adas = thread(&ada);
    sync(&t.ada().team(), &ada).unwrap();
    t.make_bob(MemberRole::Viewer);
    let bob = copy(&t.bob.0);
    run_round(&t, &bob);
    let bobs = thread(&bob);
    run_round(&t, &bob);

    let resolve = |id: &str| {
        let patch = serde_json::json!({ "resolved_at": now_ms() });
        vec![forged(&t.bob.0, "board_comment", id, "update", patch)]
    };
    assert_eq!(push(&t, &t.bob(), resolve(&bobs)).unwrap().applied, 1);
    http(push(&t, &t.bob(), resolve(&adas)), 400, "someone else");
}

#[test]
fn a_viewers_links_and_live_frames_edit_nothing() {
    let t = team();
    let bob = copy(&t.bob.0);
    let board = NewBoard::default();
    let board = run(&bob, Command::CreateBoard { board }).boards.remove(0);
    run_round(&t, &bob);
    let new = |mode| NewShareLink {
        board_id: board.id.clone(),
        mode,
        expires_at: None,
    };
    let mine = t.bob().create_share_link(&new(ShareMode::Edit)).unwrap();
    let adas = t.ada().create_share_link(&new(ShareMode::View)).unwrap();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .into();
    let guest_draws = || {
        let body = serde_json::json!({ "commands": [{ "op": "add", "elements": [{
            "kind": "sticky", "x": 0.0, "y": 0.0, "w": 10.0, "h": 10.0, "text": "hi",
        }] }] });
        agent
            .post(format!("{}/share/board/execute", t.url))
            .header("authorization", format!("Bearer {}", mine.token))
            .header("content-type", "application/json")
            .send(serde_json::to_vec(&body).unwrap().as_slice())
            .unwrap()
            .status()
            .as_u16()
    };
    assert_eq!(guest_draws(), 200);
    t.make_bob(MemberRole::Viewer);
    assert_eq!(
        guest_draws(),
        403,
        "a guest has the rights of the link's maker"
    );
    is_forbidden(t.bob().create_share_link(&new(ShareMode::View)));
    is_forbidden(t.bob().revoke_share_link(&adas.link.id));
    t.bob().revoke_share_link(&mine.link.id).unwrap();

    // Others see their cursor, not a drawing the server would refuse.
    let (tx, seen) = channel();
    let (ada, id) = (t.ada(), board.id.clone());
    std::thread::spawn(move || ada.watch_live(&id, "pa", |e| tx.send(e).is_ok()));
    let (tx, joined) = channel();
    let (watcher, id) = (t.bob(), board.id.clone());
    std::thread::spawn(move || watcher.watch_live(&id, "pb", |e| tx.send(e).is_ok()));
    joined.recv_timeout(Duration::from_secs(10)).unwrap();
    let cursor = serde_json::json!({ "t": "cursor", "at": [1, 2] });
    let post = LivePost {
        peer: "pb".into(),
        frames: vec![
            serde_json::json!({ "t": "put", "els": [] }),
            cursor.clone(),
            serde_json::json!({ "t": "drop", "ids": ["x"] }),
        ],
        leave: false,
    };
    // Ada may join a moment later: say it until she hears.
    let heard = (0..50).find_map(|_| {
        t.bob().live_send(&board.id, &post).unwrap();
        std::thread::sleep(Duration::from_millis(100));
        seen.try_iter().find_map(|e| match e {
            LiveEvent::Frames(f) => Some(f.frames),
            _ => None,
        })
    });
    assert_eq!(heard, Some(vec![cursor]));
}

// ---------------------------------------------------------------------------------------
// The admin routes

#[test]
fn an_admin_runs_the_team_and_others_do_not() {
    let t = team();
    let invite = NewTeamInvite {
        name: "Cy".into(),
        role: MemberRole::Member,
        expires_at: now_ms() + 60_000,
    };
    for role in [MemberRole::Member, MemberRole::Viewer] {
        t.make_bob(role);
        is_forbidden(t.bob().team_people());
        is_forbidden(t.bob().team_invites());
        is_forbidden(t.bob().create_invite(&invite));
        is_forbidden(t.bob().remove_person(&t.ada.0));
        is_forbidden(
            t.bob()
                .change_person(&t.bob.0, &TeamPersonChange::default()),
        );
        is_forbidden(t.bob().revoke_device(&t.ada.0, "ada-laptop"));
    }

    let people = t.ada().team_people().unwrap();
    let names: Vec<_> = people.iter().map(|p| (p.name.as_str(), p.role)).collect();
    assert_eq!(
        names,
        [("Ada", MemberRole::Admin), ("Bob", MemberRole::Viewer)]
    );
    assert!(people[0].devices[0].this_device && !people[1].devices[0].this_device);

    let rename = TeamPersonChange {
        name: Some("Robert".into()),
        role: Some(MemberRole::Member),
    };
    assert_eq!(
        t.ada().change_person(&t.bob.0, &rename).unwrap().name,
        "Robert"
    );
    let members = t.state.team.as_ref().unwrap().store().members().unwrap();
    let bob = members.iter().find(|m| m.id == t.bob.0).unwrap();
    assert_eq!(
        (bob.name.as_str(), bob.role),
        ("Robert", MemberRole::Member),
        "the devices hear of it"
    );

    // The last admin stays.
    let lower = TeamPersonChange {
        role: Some(MemberRole::Viewer),
        ..TeamPersonChange::default()
    };
    http(t.ada().change_person(&t.ada.0, &lower), 400, "only admin");
    http(t.ada().remove_person(&t.ada.0), 400, "only admin");
    http(t.ada().remove_person("nobody"), 404, "no such person");

    // One device, whatever its name; then the person.
    let odd = "Bob's Mac / 50% off?";
    let token = (t.state.tokens)
        .add_for(odd, Scope::Sync, Some(&t.bob.0))
        .unwrap();
    http(t.ada().revoke_device(&t.ada.0, odd), 404, "no such device");
    t.ada().revoke_device(&t.bob.0, odd).unwrap();
    assert!(t.state.tokens.grant(&token).is_none());
    assert!(t.bob().info().unwrap().team.unwrap().me.is_some());
    t.ada().remove_person(&t.bob.0).unwrap();
    is_forbidden(t.bob().team().pull(0, 1));
    assert_eq!(t.ada().team_people().unwrap().len(), 1);
}

// ---------------------------------------------------------------------------------------
// Invites

/// A shell's team connection, reduced to what the engine asks of it.
struct Device {
    team: Mutex<Option<Store>>,
    account: Mutex<Option<SyncAccount>>,
}

impl Device {
    fn new() -> Self {
        Self {
            team: Mutex::new(None),
            account: Mutex::new(None),
        }
    }
    fn client(&self) -> Client {
        let account = self.account().unwrap();
        Client::new(&account.url, account.token)
    }
    fn is_open(&self) -> bool {
        self.team.lock().unwrap().is_some()
    }
}

impl Host for Device {
    fn space(&self) -> Space {
        Space::Team
    }
    fn store(&self) -> &dyn Replica {
        &self.team
    }
    fn account(&self) -> Option<SyncAccount> {
        self.account.lock().unwrap().clone()
    }
    fn save_account(&self, account: Option<SyncAccount>) -> Result<(), String> {
        *self.account.lock().unwrap() = account;
        Ok(())
    }
    fn sync_minutes(&self) -> u32 {
        0
    }
    fn status_changed(&self, _status: &SyncStatus) {}
    fn backup_before_replace(&self, _store: &mut Store) -> taskmaster_core::Result<()> {
        Ok(())
    }
    fn device_name(&self) -> String {
        "desktop".into()
    }
    fn open_team(&self, info: &TeamInfo) -> Result<(), String> {
        let mut team = self.team.lock().unwrap();
        if team.is_none() {
            let me = info.me.as_ref().unwrap();
            *team = copy(&me.id).into_inner().unwrap();
        }
        Ok(())
    }
    fn close_team(&self) -> Result<Option<String>, String> {
        *self.team.lock().unwrap() = None;
        Ok(None)
    }
}

fn invite(t: &Team, name: &str, role: MemberRole) -> IssuedTeamInvite {
    t.ada()
        .create_invite(&NewTeamInvite {
            name: name.into(),
            role,
            expires_at: now_ms() + 60_000,
        })
        .unwrap()
}

#[test]
fn someone_new_joins_with_a_link_and_syncs() {
    let t = team_with(|c| c.public_url = Some("https://tasks.example.org".into()));
    let issued = invite(&t, "Cy", MemberRole::Viewer);
    assert_eq!(
        issued.url.unwrap(),
        format!("https://tasks.example.org/join/#{}", issued.token)
    );
    assert_eq!(t.ada().team_invites().unwrap(), [issued.invite]);
    // It opens nothing but the way in.
    is_forbidden(
        Client::new(&t.url, Some(issued.token.clone()))
            .team()
            .pull(0, 1),
    );

    let link = invite_link(&t.url, &issued.token);
    let (engine, _kicks) = Engine::new();
    let cy = Device::new();
    let offer = engine.preview_invite(&cy, &link).unwrap();
    assert_eq!(offer.server, t.url);
    assert_eq!(offer.device_name, "desktop");
    let i = &offer.invite;
    assert_eq!(
        (i.team.as_str(), i.invited_by.as_str(), i.name.as_str()),
        ("Platform", "Ada", "Cy")
    );
    assert!(cy.account().is_none(), "looking uses nothing");

    let status = engine.join_team(&cy, &link, "Cy's laptop").unwrap();
    assert!(status.signed_in && status.joined, "nothing to choose");
    assert_eq!(
        cy.client().info().unwrap().team.unwrap().me.unwrap().role,
        MemberRole::Viewer
    );
    let status = engine.sync_now(&cy);
    assert_eq!(status.last_error, None);
    assert_eq!(status.team.unwrap().me.unwrap().name, "Cy");
    assert!(cy.is_open());
    assert!(t.ada().team_invites().unwrap().is_empty());
    let people = t.ada().team_people().unwrap();
    let person = people.iter().find(|p| p.name == "Cy").unwrap();
    assert_eq!(person.devices[0].name, "Cy@Cy's laptop");

    // Once; and a device on a team already keeps it.
    let again = engine.preview_invite(&Device::new(), &link).unwrap_err();
    assert!(again.message.contains("already used"), "{again}");
    let joined = engine.preview_invite(&cy, &link).unwrap_err();
    assert!(joined.message.contains("disconnect"), "{joined}");
}

#[test]
fn anyone_leaves_the_team_on_all_their_devices() {
    let t = team();
    let issued = invite(&t, "Cy", MemberRole::Viewer);
    let (engine, _kicks) = Engine::new();
    let cy = Device::new();
    assert_eq!(engine.status(&cy).server_team, None);
    let link = invite_link(&t.url, &issued.token);
    let status = engine.join_team(&cy, &link, "laptop").unwrap();
    assert_eq!(status.server_team.as_deref(), Some("Platform"));
    assert_eq!(engine.sync_now(&cy).last_error, None);
    // A second device of theirs goes with the first.
    let phone = (cy.client().invite_device().unwrap()).token;
    let phone = Client::new(&t.url, Some(phone)).join_team("phone").unwrap();
    let phone = Client::new(&t.url, Some(phone.token));
    assert!(phone.info().unwrap().team.unwrap().me.is_some());

    cy.client().leave_team().unwrap();
    is_forbidden(phone.pull(0, 1));
    is_forbidden(cy.client().leave_team());
    let names: Vec<_> = (t.ada().team_people().unwrap().into_iter())
        .map(|p| p.name)
        .collect();
    assert_eq!(names, ["Ada", "Bob"]);
    let status = engine.disconnect(&cy).unwrap();
    assert!(!status.configured && status.server_team.is_none());
    assert!(!cy.is_open());

    // The team keeps an admin; one of two may go.
    http(t.ada().leave_team(), 400, "only admin");
    t.make_bob(MemberRole::Admin);
    t.ada().leave_team().unwrap();
    assert_eq!(t.bob().team_people().unwrap().len(), 1);
}

#[test]
fn two_devices_of_the_same_name_both_stay_signed_in() {
    let t = team();
    let (engine, _kicks) = Engine::new();
    let first = Device::new();
    let link = invite_link(&t.url, &invite(&t, "Cy", MemberRole::Member).token);
    engine.join_team(&first, &link, "").unwrap();

    // Their own link for the second device: the same person, one hour.
    let issued = first.client().invite_device().unwrap();
    assert!(issued.invite.user_id.is_some());
    assert!(issued.invite.expires_at <= now_ms() + DEVICE_INVITE_MS);
    let link = invite_link(&t.url, &issued.token);
    let second = Device::new();
    assert!(
        engine
            .preview_invite(&second, &link)
            .unwrap()
            .invite
            .for_device
    );
    engine.join_team(&second, &link, "").unwrap();

    let me = |d: &Device| d.client().info().unwrap().team.unwrap().me.unwrap().id;
    assert_eq!(me(&first), me(&second));
    let people = t.ada().team_people().unwrap();
    let cy = people.iter().find(|p| p.name == "Cy").unwrap();
    let names: Vec<_> = cy.devices.iter().map(|d| d.name.as_str()).collect();
    assert_eq!(names, ["Cy@desktop", "Cy@desktop 2"]);
}

#[test]
fn an_invite_that_cannot_work_is_not_used_up() {
    let t = team();
    let (engine, _kicks) = Engine::new();
    let device = Device::new();
    let issued = invite(&t, "Cy", MemberRole::Member);
    let link = invite_link(&t.url, &issued.token);
    let refused = |link: &str, word: &str| {
        let err = engine.join_team(&device, link, "x").unwrap_err();
        assert!(err.message.contains(word), "{err}");
        assert!(device.account().is_none());
    };
    refused("https://tasks.example.org/b/#tms_00", "not an invite link");
    refused(&invite_link(&t.url, "tmi_00"), "revoked");
    // Someone took the name meanwhile: it opens again once that is settled.
    let other = t.state.tokens.add_user("Cy").unwrap();
    refused(&link, "already a user named");
    t.state.tokens.remove_user(&other.id).unwrap();
    t.ada().revoke_invite(&issued.invite.id).unwrap();
    refused(&link, "revoked");

    // Bad ones are not made at all.
    let make = |name: &str, expires_at| {
        t.ada().create_invite(&NewTeamInvite {
            name: name.into(),
            role: MemberRole::Member,
            expires_at,
        })
    };
    let soon = now_ms() + 60_000;
    http(make("Bob", soon), 400, "already someone named");
    http(make(" ", soon), 400, "needs a name");
    http(make("Di", now_ms() - 1), 400, "30 days");
    http(make("Di", soon + MAX_INVITE_MS), 400, "30 days");
}

#[test]
fn a_personal_server_has_no_team_to_join() {
    let t = team_with(|c| c.team = false);
    let (engine, _kicks) = Engine::new();
    let err = engine
        .preview_invite(&Device::new(), &invite_link(&t.url, "tmi_00"))
        .unwrap_err();
    assert!(err.message.contains("runs no team"), "{err}");
}

#[test]
fn the_join_page_is_served_with_its_policy() {
    let web = temp_dir("web");
    std::fs::write(web.join("join.html"), "<!doctype html><title>Join</title>").unwrap();
    let t = team_with(|c| c.web_dir = Some(web));
    let mut page = ureq::get(format!("{}/join/", t.url)).call().unwrap();
    let policy = page.headers()["content-security-policy"].to_str().unwrap();
    assert!(policy.contains("default-src 'self'"));
    assert!(page.body_mut().read_to_string().unwrap().contains("Join"));
}
