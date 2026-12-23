//! One's own server and a team's at the same time (ADR 055): a device with a connection to
//! each. What one server does or fails to do stays with its own space, neither hears of the
//! other, and edits a team never got are not deleted with its copy.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};

use axum::extract::Request;
use axum::http::StatusCode;
use axum::middleware::{Next, from_fn};
use axum::response::IntoResponse;
use taskmaster_client::engine::{Engine, Host, JoinMode, SyncAccount, SyncStatus};
use taskmaster_client::{Client, Replica};
use taskmaster_core::*;
use taskmaster_server::auth::{Scope, Tokens};
use taskmaster_server::config::Config;
use taskmaster_server::{AppState, router};

fn temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("tm-two-{label}-{}", new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A server that can be made to fail, and remembers every token it was shown.
struct Server {
    url: String,
    state: Arc<AppState>,
    dir: PathBuf,
    down: Arc<AtomicBool>,
    seen: Arc<Mutex<Vec<String>>>,
}

impl Server {
    fn start(team: bool) -> Self {
        let dir = temp_dir(if team { "team" } else { "own" });
        let config = Config {
            data_dir: dir.clone(),
            auth: AuthMode::Token,
            team,
            team_name: "Platform".into(),
            ..Config::default()
        };
        let store = Store::open(dir.join("tasks.sqlite")).unwrap();
        let state = AppState::new(config, store, Tokens::open_in_memory().unwrap());
        let down = Arc::new(AtomicBool::new(false));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (d, s) = (down.clone(), seen.clone());
        let app = router(state.clone()).layer(from_fn(move |request: Request, next: Next| {
            let (down, seen) = (d.clone(), s.clone());
            async move {
                if let Some(auth) = request.headers().get("authorization") {
                    let auth = auth.to_str().unwrap().replace("Bearer ", "");
                    seen.lock().unwrap().push(auth);
                }
                if down.load(Ordering::SeqCst) {
                    return StatusCode::BAD_GATEWAY.into_response();
                }
                next.run(request).await
            }
        }));
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                use axum::serve::Listener;
                let listener = taskmaster_server::listen("127.0.0.1:0").await.unwrap();
                tx.send(listener.local_addr().unwrap()).unwrap();
                axum::serve(listener, app).await.unwrap();
            });
        });
        Self {
            url: format!("http://{}", rx.recv().unwrap()),
            state,
            dir,
            down,
            seen,
        }
    }

    fn member(&self, name: &str) -> (String, String) {
        let user = self.state.tokens.add_user(name).unwrap();
        let token = format!("{name}-laptop");
        let token = (self.state.tokens)
            .add_for(&token, Scope::Sync, Some(&user.id))
            .unwrap();
        (user.id, token)
    }

    /// Members whose personal space this server made.
    fn personal_spaces(&self) -> usize {
        std::fs::read_dir(self.dir.join("spaces")).map_or(0, |entries| {
            entries
                .filter(|e| {
                    let name = e.as_ref().unwrap().file_name();
                    name.to_string_lossy().starts_with("user-")
                })
                .count()
        })
    }

    fn set_down(&self, down: bool) {
        self.down.store(down, Ordering::SeqCst);
    }

    fn was_shown(&self, token: &str) -> bool {
        self.seen.lock().unwrap().iter().any(|t| t == token)
    }
}

/// A device with a store and an account for each space, as the desktop keeps them.
struct Device {
    dir: PathBuf,
    own: Mutex<Store>,
    team: Mutex<Option<Store>>,
    accounts: [Mutex<Option<SyncAccount>>; 2],
    /// Backups cannot be written.
    full_disk: AtomicBool,
    own_sync: Engine,
    team_sync: Engine,
}

impl Device {
    fn new() -> Self {
        let own = Store::open_in_memory()
            .unwrap()
            .with_files(temp_dir("files"));
        Self {
            dir: temp_dir("device"),
            own: Mutex::new(own),
            team: Mutex::new(None),
            accounts: [Mutex::new(None), Mutex::new(None)],
            full_disk: AtomicBool::new(false),
            own_sync: Engine::new().0,
            team_sync: Engine::new().0,
        }
    }

    fn own(&self) -> Connection<'_> {
        Connection(self, Space::Personal)
    }
    fn team(&self) -> Connection<'_> {
        Connection(self, Space::Team)
    }

    fn connect_own(&self, server: &Server, token: &str) {
        self.own_sync.connect(&self.own(), &server.url).unwrap();
        self.own_sync.set_token(&self.own(), token).unwrap();
        self.own_sync.join(&self.own(), JoinMode::Merge).unwrap();
    }
    fn connect_team(&self, server: &Server, token: &str) {
        self.team_sync.connect(&self.team(), &server.url).unwrap();
        let status = self.team_sync.set_token(&self.team(), token).unwrap();
        assert!(status.joined, "a team has nothing to choose");
    }

    fn sync_own(&self) -> SyncStatus {
        self.own_sync.sync_now(&self.own())
    }
    fn sync_team(&self) -> SyncStatus {
        self.team_sync.sync_now(&self.team())
    }

    fn add_own(&self, title: &str) {
        self.own.lock().unwrap().execute(task(title)).unwrap();
    }
    fn add_team(&self, title: &str) -> Id {
        let mut team = self.team.lock().unwrap();
        let store = team.as_mut().expect("the team space is open");
        store.execute(task(title)).unwrap().tasks.remove(0).id
    }
    fn team_titles(&self) -> Option<Vec<String>> {
        self.team.lock().unwrap().as_ref().map(titles)
    }

    fn backups(&self) -> Vec<PathBuf> {
        std::fs::read_dir(self.dir.join("backups")).map_or(Vec::new(), |entries| {
            entries
                .map(|e| e.unwrap().path())
                .filter(|p| p.is_file())
                .collect()
        })
    }
}

struct Connection<'a>(&'a Device, Space);

impl Connection<'_> {
    fn saved(&self, space: Space) -> &Mutex<Option<SyncAccount>> {
        &self.0.accounts[usize::from(space == Space::Team)]
    }
}

impl Host for Connection<'_> {
    fn space(&self) -> Space {
        self.1
    }
    fn store(&self) -> &dyn Replica {
        match self.1 {
            Space::Personal => &self.0.own,
            Space::Team => &self.0.team,
        }
    }
    fn account(&self) -> Option<SyncAccount> {
        self.saved(self.1).lock().unwrap().clone()
    }
    fn save_account(&self, account: Option<SyncAccount>) -> Result<(), String> {
        *self.saved(self.1).lock().unwrap() = account;
        Ok(())
    }
    fn known_token(&self, url: &str) -> Option<String> {
        let other = match self.1 {
            Space::Personal => Space::Team,
            Space::Team => Space::Personal,
        };
        let account = self.saved(other).lock().unwrap().clone()?;
        account.token.filter(|_| account.url == url)
    }
    fn sync_minutes(&self) -> u32 {
        0
    }
    fn status_changed(&self, _status: &SyncStatus) {}
    fn backup_before_replace(&self, _store: &mut Store) -> Result<()> {
        Ok(())
    }
    fn device_name(&self) -> String {
        "desktop".into()
    }
    fn open_team(&self, info: &TeamInfo) -> Result<(), String> {
        let mut team = self.0.team.lock().unwrap();
        if team.is_none() {
            let mut store = Store::open_in_memory()
                .unwrap()
                .with_files(temp_dir("team-files"));
            store.set_author(info.me.as_ref().map(|m| m.id.clone()));
            store.set_repairs(false);
            *team = Some(store);
        }
        Ok(())
    }
    fn close_team(&self) -> Result<Option<String>, String> {
        let mut team = self.0.team.lock().unwrap();
        let path = self.0.dir.join(format!("backups/{}.sqlite", new_id()));
        let mut kept = false;
        if let Some(store) = team.as_ref() {
            if self.0.full_disk.load(Ordering::SeqCst) {
                return Err("no space left".into());
            }
            kept = store.backup_unsent(&path).map_err(|e| e.to_string())?;
        }
        *team = None;
        Ok(kept.then(|| path.display().to_string()))
    }
}

type Result<T, E = Error> = std::result::Result<T, E>;

fn task(title: &str) -> Command {
    Command::CreateTask {
        task: NewTask {
            title: title.into(),
            ..NewTask::default()
        },
    }
}

fn titles(store: &Store) -> Vec<String> {
    let tasks = store.snapshot().unwrap().tasks;
    let mut out: Vec<String> = tasks.into_iter().map(|t| t.title).collect();
    out.sort();
    out
}

fn on_team(server: &Server) -> Vec<String> {
    titles(&server.state.team.as_ref().unwrap().store())
}

/// Both servers, and a device connected to each.
fn both() -> (Server, Server, Device, String, String) {
    let (own, team) = (Server::start(false), Server::start(true));
    let mine = own.state.tokens.add("laptop", Scope::Sync).unwrap();
    team.member("Ada"); // the admin the team keeps
    let (_, theirs) = team.member("Cy");
    let device = Device::new();
    device.connect_own(&own, &mine);
    device.connect_team(&team, &theirs);
    assert_eq!(device.sync_own().last_error, None);
    assert_eq!(device.sync_team().last_error, None);
    (own, team, device, mine, theirs)
}

#[test]
fn each_space_goes_to_its_own_server_and_neither_hears_of_the_other() {
    let (own, team, device, mine, theirs) = both();
    device.add_own("Mine");
    device.add_team("Ours");
    assert_eq!(device.sync_own().pending, 0);
    let status = device.sync_team();
    assert_eq!(status.pending, 0);
    assert_eq!(status.team.unwrap().name, "Platform");
    assert_eq!(titles(&own.state.store()), ["Mine"]);
    assert_eq!(on_team(&team), ["Ours"]);

    // Restarted, asked what the server needs, connected again: still no space of theirs
    // on the team's server, where whoever runs it could read it.
    device.team_sync.refresh(&device.team());
    let (again, _kicks) = Engine::new();
    assert_eq!(again.refresh(&device.team()).last_error, None);
    again.connect(&device.team(), &team.url).unwrap();
    assert_eq!(team.personal_spaces(), 0);

    assert!(own.was_shown(&mine) && !own.was_shown(&theirs));
    assert!(team.was_shown(&theirs) && !team.was_shown(&mine));
}

#[test]
fn a_server_that_is_down_stops_only_its_own_space() {
    let (own, team, device, ..) = both();
    device.add_own("Mine");
    device.add_team("Ours");
    own.set_down(true);
    let status = device.sync_own();
    assert!(status.last_error.is_some() && status.pending > 0);
    let status = device.sync_team();
    assert_eq!((status.last_error, status.pending), (None, 0));
    assert_eq!(on_team(&team), ["Ours"]);

    own.set_down(false);
    team.set_down(true);
    device.add_team("Later");
    let status = device.sync_team();
    assert!(status.last_error.is_some() && status.pending > 0);
    assert_eq!(device.sync_own().last_error, None);
    assert_eq!(titles(&own.state.store()), ["Mine"]);
    assert_eq!(device.team_titles().unwrap(), ["Later", "Ours"]);

    team.set_down(false);
    assert_eq!(device.sync_team().last_error, None);
    assert_eq!(on_team(&team), ["Later", "Ours"]);
}

#[test]
fn someone_removed_loses_the_team_only_and_their_unsent_edits_are_kept() {
    let (own, team, device, ..) = both();
    device.add_own("Mine");
    let id = device.add_team("Never sent");
    {
        let mut open = device.team.lock().unwrap();
        let store = open.as_mut().unwrap();
        let file = store.files().unwrap().put_bytes(b"a photo").unwrap();
        let attachment = NewAttachment {
            id: None,
            task_id: Some(id),
            meeting_id: None,
            note_id: None,
            board_id: None,
            hash: file.hash,
            name: "photo.png".into(),
            mime: None,
            size: file.size,
        };
        store
            .execute(Command::CreateAttachment { attachment })
            .unwrap();
    }
    let users = team.state.tokens.users().unwrap();
    let me = users.iter().find(|u| u.name == "Cy").unwrap();
    team.state.tokens.remove_user(&me.id).unwrap();

    // Nothing is deleted while the copy cannot be saved.
    device.full_disk.store(true, Ordering::SeqCst);
    let status = device.sync_team();
    assert!(status.last_error.unwrap().contains("no space left"));
    assert_eq!(device.team_titles().unwrap(), ["Never sent"]);
    device.full_disk.store(false, Ordering::SeqCst);

    let status = device.sync_team();
    assert_eq!(device.team_titles(), None);
    assert!(status.team.is_none() && status.joined);
    let [backup] = &device.backups()[..] else {
        panic!("{:?}", device.backups());
    };
    let notice = status.notice.unwrap();
    assert!(notice.contains(&*backup.to_string_lossy()), "{notice}");
    assert_eq!(status.last_error.as_ref(), Some(&notice));
    let kept = Store::open(backup).unwrap();
    assert_eq!(titles(&kept), ["Never sent"]);
    let hash = &kept.snapshot().unwrap().attachments[0].hash;
    assert!(kept.files().unwrap().contains(hash), "with its file");

    // The next round has nothing to complain of, and where the copy is stays known.
    let status = device.sync_team();
    assert_eq!(status.last_error, None);
    assert_eq!(status.notice.as_ref(), Some(&notice));
    let status = device.team_sync.disconnect(&device.team()).unwrap();
    assert_eq!(status.notice, Some(notice), "nor does clearing the way");
    assert_eq!(device.sync_own().last_error, None);
    assert_eq!(titles(&own.state.store()), ["Mine"]);
}

#[test]
fn disconnecting_from_the_team_keeps_only_what_it_never_got() {
    let (_own, team, device, _, theirs) = both();
    device.add_team("Sent");
    device.sync_team();
    let status = device.team_sync.disconnect(&device.team()).unwrap();
    assert!(!status.configured && status.notice.is_none());
    assert_eq!(device.team_titles(), None);
    assert!(device.backups().is_empty(), "the server has all of it");
    assert!(device.sync_own().joined);

    device.connect_team(&team, &theirs);
    device.sync_team();
    assert_eq!(device.team_titles().unwrap(), ["Sent"]);
    device.add_team("Unsent");
    let status = device.team_sync.disconnect(&device.team()).unwrap();
    assert!(!status.configured && status.notice.is_some());
    assert_eq!(device.backups().len(), 1);
}

#[test]
fn a_missing_token_is_not_taken_for_leaving_the_team() {
    let (_own, _team, device, ..) = both();
    device.add_team("Ours");
    // As when the keychain is locked at start.
    let saved = &device.accounts[1];
    saved.lock().unwrap().as_mut().unwrap().token = None;
    let status = device.sync_team();
    assert!(status.last_error.unwrap().contains("token"));
    assert_eq!(device.team_titles().unwrap(), ["Ours"]);
}

#[test]
fn ones_own_tasks_reach_the_teams_server_only_when_asked() {
    let (own, team) = (Server::start(false), Server::start(true));
    let (_, theirs) = team.member("Cy");
    let device = Device::new();
    device.add_own("Mine");
    device.connect_team(&team, &theirs);
    device.sync_team();
    assert!(!device.sync_own().configured);
    assert_eq!(team.personal_spaces(), 0);

    // "Use your team's server": its token is known, how to start is still asked.
    let sync = &device.own_sync;
    let status = sync.connect(&device.own(), &team.url).unwrap();
    assert!(status.signed_in && !status.joined);
    assert_eq!(status.server_team.as_deref(), Some("Platform"));
    sync.join(&device.own(), JoinMode::Merge).unwrap();
    assert_eq!(device.sync_own().pending, 0);
    assert_eq!(team.personal_spaces(), 1);

    // Moving home: disconnect, connect there, merge. The team stays.
    let mine = own.state.tokens.add("laptop", Scope::Sync).unwrap();
    sync.disconnect(&device.own()).unwrap();
    device.connect_own(&own, &mine);
    assert_eq!(device.sync_own().last_error, None);
    assert_eq!(titles(&own.state.store()), ["Mine"]);
    assert!(device.team_titles().is_some());
    assert!(!own.was_shown(&theirs));
}

#[test]
fn a_members_token_for_ones_own_tasks_does_not_join_the_team() {
    let team = Server::start(true);
    let (_, theirs) = team.member("Cy");
    let device = Device::new();
    device.connect_own(&team, &theirs);
    let status = device.sync_own();
    // The page says so, and can open it: connecting there needs no second sign-in.
    assert_eq!(status.team.unwrap().me.unwrap().name, "Cy");
    assert!(!device.sync_team().configured && device.team_titles().is_none());
    let status = (device.team_sync)
        .connect(&device.team(), &team.url)
        .unwrap();
    assert!(status.joined);
    device.sync_team();
    assert!(device.team_titles().is_some());
}

#[test]
fn the_team_page_takes_only_a_teams_server_and_a_members_token() {
    let (own, team) = (Server::start(false), Server::start(true));
    let device = Device::new();
    let sync = &device.team_sync;
    let err = sync.connect(&device.team(), &own.url).unwrap_err();
    assert!(err.message.contains("runs no team"), "{err}");
    sync.connect(&device.team(), &team.url).unwrap();
    let operator = team.state.tokens.add("server", Scope::Sync).unwrap();
    let err = sync.set_token(&device.team(), &operator).unwrap_err();
    assert!(err.message.contains("no team member"), "{err}");
    assert!(!sync.status(&device.team()).signed_in);
    let err = sync.join(&device.team(), JoinMode::Merge).unwrap_err();
    assert_eq!(err.kind, "invalid");
}

#[test]
fn a_refusal_that_is_not_the_servers_word_keeps_the_team() {
    // A proxy whose own sign-in broke refuses the team's routes, while the server still
    // counts this person in.
    let real = Server::start(true);
    let (_, token) = real.member("Cy");
    let shut = Arc::new(AtomicBool::new(false));
    let s = shut.clone();
    let app = router(real.state.clone()).layer(from_fn(move |request: Request, next: Next| {
        let refuse = s.load(Ordering::SeqCst) && request.uri().path().starts_with("/team/");
        async move {
            if refuse {
                return StatusCode::UNAUTHORIZED.into_response();
            }
            next.run(request).await
        }
    }));
    let (tx, rx) = channel();
    std::thread::spawn(move || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            tx.send(listener.local_addr().unwrap()).unwrap();
            axum::serve(listener, app).await.unwrap();
        });
    });
    let proxy = Server {
        url: format!("http://{}", rx.recv().unwrap()),
        ..real
    };
    let device = Device::new();
    device.connect_team(&proxy, &token);
    device.sync_team();
    shut.store(true, Ordering::SeqCst);
    assert!(device.sync_team().last_error.is_some());
    assert!(device.team_titles().is_some());
    // Known to be a member all the same.
    let info = Client::new(&proxy.url, Some(token)).info().unwrap();
    assert!(info.team.unwrap().me.is_some());
}
