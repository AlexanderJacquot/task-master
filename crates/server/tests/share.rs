//! Board share links (ADR 046) end to end: the owner's routes with a device token, the
//! guest's with the link's token, and the guest page.

use std::io::Read as _;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use taskmaster_client::{Client, sync};
use taskmaster_core::*;
use taskmaster_server::auth::{Scope, Tokens};
use taskmaster_server::config::Config;
use taskmaster_server::{AppState, router};

fn temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("tm-share-{label}-{}", new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn spawn_app(app: axum::Router) -> String {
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

/// A server that needs tokens, with one device token; and its board "Plan" with a sticky.
struct Setup {
    url: String,
    state: Arc<AppState>,
    device_token: String,
    board: Board,
}

fn setup(config: Config) -> Setup {
    let dir = temp_dir("data");
    let store = Store::open(dir.join("tasks.sqlite")).unwrap();
    let state = AppState::new(
        Config {
            data_dir: dir,
            auth: AuthMode::Token,
            ..config
        },
        store,
        Tokens::open_in_memory().unwrap(),
    );
    let device_token = state.tokens.add("laptop", Scope::Sync).unwrap();
    let board = {
        let mut store = state.store();
        let board = NewBoard {
            title: "Plan".into(),
            ..NewBoard::default()
        };
        let board = store
            .execute(Command::CreateBoard { board })
            .unwrap()
            .boards[0]
            .clone();
        store
            .execute(Command::AddBoardElements {
                board_id: board.id.clone(),
                elements: vec![NewBoardElement {
                    text: Some("first".into()),
                    ..NewBoardElement::new(ElementKind::Sticky, 0.0, 0.0, 200.0, 100.0)
                }],
            })
            .unwrap();
        board
    };
    Setup {
        url: spawn_app(router(state.clone())),
        state,
        device_token,
        board,
    }
}

/// An HTTP call with a bearer token: the status and the JSON answer (`Null` when none).
fn call(method: &str, url: &str, token: Option<&str>, body: Option<Value>) -> (u16, Value) {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .into();
    let auth = token.map(|t| format!("Bearer {t}"));
    let mut resp = match (method, body) {
        ("GET", _) => {
            let mut req = agent.get(url);
            if let Some(auth) = &auth {
                req = req.header("authorization", auth);
            }
            req.call().unwrap()
        }
        ("DELETE", _) => {
            let mut req = agent.delete(url);
            if let Some(auth) = &auth {
                req = req.header("authorization", auth);
            }
            req.call().unwrap()
        }
        (_, body) => {
            let mut req = agent.post(url).header("content-type", "application/json");
            if let Some(auth) = &auth {
                req = req.header("authorization", auth);
            }
            req.send(
                serde_json::to_vec(&body.unwrap_or(Value::Null))
                    .unwrap()
                    .as_slice(),
            )
            .unwrap()
        }
    };
    let status = resp.status().as_u16();
    let text = resp.body_mut().read_to_string().unwrap_or_default();
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

fn make_link(s: &Setup, mode: &str) -> (Value, String) {
    let (status, issued) = call(
        "POST",
        &format!("{}/share/links", s.url),
        Some(&s.device_token),
        Some(json!({ "board_id": s.board.id, "mode": mode })),
    );
    assert_eq!(status, 200, "{issued}");
    let token = issued["token"].as_str().unwrap().to_owned();
    assert!(token.starts_with("tms_"));
    (issued, token)
}

fn sticky(text: &str) -> Value {
    json!({
        "id": new_id(), "kind": "sticky", "x": 300.0, "y": 0.0, "w": 200.0, "h": 100.0,
        "text": text,
    })
}

#[test]
fn a_view_link_shows_the_board_and_writes_nothing() {
    let s = setup(Config::default());
    let (issued, token) = make_link(&s, "view");
    assert!(issued["url"].is_null(), "no TM_PUBLIC_URL, no url");

    let (status, board) = call("GET", &format!("{}/share/board", s.url), Some(&token), None);
    assert_eq!(status, 200, "{board}");
    assert_eq!(board["title"], "Plan");
    assert_eq!(board["mode"], "view");
    assert_eq!(board["elements"][0]["text"], "first");

    let (status, _) = call(
        "POST",
        &format!("{}/share/board/execute", s.url),
        Some(&token),
        Some(json!({ "commands": [{ "op": "add", "elements": [sticky("no")] }] })),
    );
    assert_eq!(status, 403);
    assert_eq!(
        s.state
            .store()
            .board_elements(&s.board.id)
            .unwrap()
            .elements
            .len(),
        1
    );
}

#[test]
fn a_link_token_opens_nothing_else_and_a_device_token_no_board() {
    let s = setup(Config::default());
    let (_, token) = make_link(&s, "edit");
    for path in ["/sync/pull?after=0", "/share/links", "/blobs"] {
        let (status, _) = call("GET", &format!("{}{path}", s.url), Some(&token), None);
        assert_eq!(status, 401, "{path} with a share token");
    }
    let (status, _) = call(
        "GET",
        &format!("{}/share/board", s.url),
        Some(&s.device_token),
        None,
    );
    assert_eq!(status, 401, "a device token is no share token");
    let (status, _) = call("GET", &format!("{}/share/board", s.url), None, None);
    assert_eq!(status, 401);
}

#[test]
fn an_edit_link_writes_what_devices_then_sync() {
    let s = setup(Config::default());
    let (_, token) = make_link(&s, "edit");
    let (status, changed) = call(
        "POST",
        &format!("{}/share/board/execute", s.url),
        Some(&token),
        Some(json!({ "commands": [{ "op": "add", "elements": [sticky("from a phone")] }] })),
    );
    assert_eq!(status, 200, "{changed}");
    assert_eq!(changed["elements"][0]["text"], "from a phone");

    // A desktop syncing with the server gets it like any edit.
    let device = Mutex::new(
        Store::open_in_memory()
            .unwrap()
            .with_files(temp_dir("files")),
    );
    sync(&Client::new(&s.url, Some(s.device_token.clone())), &device).unwrap();
    let texts: Vec<_> = device
        .lock()
        .unwrap()
        .board_elements(&s.board.id)
        .unwrap()
        .elements
        .into_iter()
        .filter_map(|e| e.text)
        .collect();
    assert_eq!(texts, ["first", "from a phone"]);

    // Cards are the owner's rows: refused.
    let (status, refused) = call(
        "POST",
        &format!("{}/share/board/execute", s.url),
        Some(&token),
        Some(json!({ "commands": [{ "op": "add", "elements": [{
            "kind": "task", "x": 0.0, "y": 0.0, "w": 240.0, "h": 120.0, "ref_id": new_id(),
        }] }] })),
    );
    assert_eq!(status, 400, "{refused}");
}

#[test]
fn the_owner_lists_and_revokes_links() {
    let s = setup(Config {
        public_url: Some("https://tasks.example.org".into()),
        ..Config::default()
    });
    let (issued, token) = make_link(&s, "edit");
    assert_eq!(
        issued["url"],
        format!("https://tasks.example.org/b/#{token}")
    );
    assert_eq!(issued["link"]["created_by"], "laptop");

    let client = Client::new(&s.url, Some(s.device_token.clone()));
    let links = client.share_links(Some(&s.board.id)).unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].mode, ShareMode::Edit);
    assert!(client.share_links(Some(&new_id())).unwrap().is_empty());
    // Opening it records its use.
    call("GET", &format!("{}/share/board", s.url), Some(&token), None);
    assert!(client.share_links(None).unwrap()[0].last_used_at.is_some());

    client.revoke_share_link(&links[0].id).unwrap();
    let (status, _) = call("GET", &format!("{}/share/board", s.url), Some(&token), None);
    assert_eq!(status, 401);
    assert!(client.revoke_share_link(&links[0].id).is_err());
    assert!(client.share_links(None).unwrap().is_empty());
}

#[test]
fn links_expire_and_need_a_board_the_server_has() {
    let s = setup(Config::default());
    let client = Client::new(&s.url, Some(s.device_token.clone()));
    let past = client.create_share_link(&NewShareLink {
        board_id: s.board.id.clone(),
        mode: ShareMode::View,
        expires_at: Some(now_ms() - 1),
    });
    assert!(past.is_err());
    let unknown = client.create_share_link(&NewShareLink {
        board_id: new_id(),
        mode: ShareMode::View,
        expires_at: None,
    });
    assert!(unknown.unwrap_err().to_string().contains("sync first"));

    let soon = client
        .create_share_link(&NewShareLink {
            board_id: s.board.id.clone(),
            mode: ShareMode::View,
            expires_at: Some(now_ms() + 300),
        })
        .unwrap();
    let url = format!("{}/share/board", s.url);
    assert_eq!(call("GET", &url, Some(&soon.token), None).0, 200);
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(call("GET", &url, Some(&soon.token), None).0, 401);

    // Without a token, nobody makes links.
    let (status, _) = call(
        "POST",
        &format!("{}/share/links", s.url),
        None,
        Some(json!({ "board_id": s.board.id, "mode": "edit" })),
    );
    assert_eq!(status, 401);
}

#[test]
fn a_guest_stream_starts_with_the_head() {
    let s = setup(Config::default());
    let (_, token) = make_link(&s, "view");
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(5)))
        .build()
        .into();
    let mut resp = agent
        .get(format!("{}/share/board/events", s.url))
        .header("authorization", format!("Bearer {token}"))
        .call()
        .unwrap();
    let mut reader = resp.body_mut().as_reader();
    let mut seen = Vec::new();
    let mut byte = [0_u8; 1];
    while !String::from_utf8_lossy(&seen).contains("\n\n") {
        reader.read_exact(&mut byte).unwrap();
        seen.push(byte[0]);
    }
    let text = String::from_utf8_lossy(&seen);
    assert!(text.contains("event: head"), "{text}");
}

#[test]
fn the_guest_page_is_served_from_the_web_folder() {
    let web = temp_dir("web");
    std::fs::create_dir_all(web.join("assets")).unwrap();
    std::fs::write(
        web.join("index.html"),
        "<!doctype html><title>Board</title>",
    )
    .unwrap();
    std::fs::write(web.join("assets/guest-abc.js"), "console.log(1)").unwrap();
    std::fs::write(web.parent().unwrap().join("secret.txt"), "no").unwrap();

    let none = setup(Config::default());
    assert_eq!(call("GET", &format!("{}/b/", none.url), None, None).0, 404);

    let s = setup(Config {
        web_dir: Some(web),
        ..Config::default()
    });
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .into();
    let mut page = agent.get(format!("{}/b/", s.url)).call().unwrap();
    assert_eq!(page.status().as_u16(), 200);
    let csp = page.headers()["content-security-policy"]
        .to_str()
        .unwrap()
        .to_owned();
    assert!(csp.contains("default-src 'self'"));
    assert!(
        page.body_mut()
            .read_to_string()
            .unwrap()
            .contains("<title>Board")
    );

    let script = agent
        .get(format!("{}/b/assets/guest-abc.js", s.url))
        .call()
        .unwrap();
    assert_eq!(script.status().as_u16(), 200);
    assert!(
        script.headers()["content-type"]
            .to_str()
            .unwrap()
            .starts_with("text/javascript")
    );
    for path in [
        "/b/../secret.txt",
        "/b/%2e%2e/secret.txt",
        "/b/assets/../index.html",
        "/b/.env",
    ] {
        let status = agent
            .get(format!("{}{path}", s.url))
            .call()
            .unwrap()
            .status()
            .as_u16();
        assert_eq!(status, 404, "{path}");
    }
}

#[test]
fn a_deleted_board_stops_opening_through_its_links() {
    let s = setup(Config::default());
    let (_, view) = make_link(&s, "view");
    let (_, edit) = make_link(&s, "edit");
    assert_eq!(
        call("GET", &format!("{}/share/board", s.url), Some(&view), None).0,
        200
    );
    s.state
        .store()
        .execute(Command::DeleteBoard {
            id: s.board.id.clone(),
        })
        .unwrap();
    let (status, answer) = call("GET", &format!("{}/share/board", s.url), Some(&view), None);
    assert_eq!(status, 404, "{answer}");
    let (status, answer) = call(
        "POST",
        &format!("{}/share/board/execute", s.url),
        Some(&edit),
        Some(json!({ "commands": [{ "op": "add", "elements": [sticky("too late")] }] })),
    );
    assert_eq!(status, 404, "{answer}");
    // The stream is refused before it starts (bounded, so a regression fails, not hangs).
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(5)))
        .build()
        .into();
    let events = agent
        .get(format!("{}/share/board/events", s.url))
        .header("authorization", format!("Bearer {view}"))
        .call()
        .map(|r| r.status().as_u16());
    assert!(matches!(events, Ok(404)), "{events:?}");
}
