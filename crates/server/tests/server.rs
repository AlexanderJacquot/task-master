//! End to end: the real server on a local port, desktop-like stores syncing through
//! `taskmaster_client`, and a fake OpenID provider for sign-in.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;
use taskmaster_client::{Client, Error as ClientError, sync};
use taskmaster_core::*;
use taskmaster_server::auth::{Scope, Tokens};
use taskmaster_server::config::Config;
use taskmaster_server::{AppState, router};

/// A throwaway Ed25519 key for the fake provider (tests only).
/// PKCS#8 DER of `MC4CAQAwBQYDK2VwBCIEIPxEEwQa3utR2MdSoLU2YrEbhPM5cIVr288M6Ib4g+4n`.
const TEST_KEY: &[u8] = &[
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
    0xfc, 0x44, 0x13, 0x04, 0x1a, 0xde, 0xeb, 0x51, 0xd8, 0xc7, 0x52, 0xa0, 0xb5, 0x36, 0x62, 0xb1,
    0x1b, 0x84, 0xf3, 0x39, 0x70, 0x85, 0x6b, 0xdb, 0xcf, 0x0c, 0xe8, 0x86, 0xf8, 0x83, 0xee, 0x27,
];
const TEST_KEY_X: &str = "LYbn8iymhGTR8x_Hr0137BqXp6T9nSZtku3zkSwS1f8";

fn temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("tm-server-{label}-{}", new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Serves `app` on a free local port from its own thread; returns its base URL.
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

fn server(config: Config) -> (String, Arc<AppState>) {
    let dir = temp_dir("data");
    let store = Store::open(dir.join("tasks.sqlite")).unwrap();
    let state = AppState::new(
        Config {
            data_dir: dir,
            ..config
        },
        store,
        Tokens::open_in_memory().unwrap(),
    );
    (spawn_app(router(state.clone())), state)
}

/// A device: an in-memory store with an attachment folder, as the desktop holds it.
fn device() -> Mutex<Store> {
    Mutex::new(
        Store::open_in_memory()
            .unwrap()
            .with_files(temp_dir("files")),
    )
}

fn add_task(device: &Mutex<Store>, title: &str) -> String {
    let task = NewTask {
        title: title.into(),
        ..NewTask::default()
    };
    device
        .lock()
        .unwrap()
        .execute(Command::CreateTask { task })
        .unwrap()
        .tasks[0]
        .id
        .clone()
}

fn titles(device: &Mutex<Store>) -> Vec<String> {
    let mut t: Vec<String> = device
        .lock()
        .unwrap()
        .snapshot()
        .unwrap()
        .tasks
        .into_iter()
        .map(|t| t.title)
        .collect();
    t.sort();
    t
}

#[test]
fn two_devices_sync_through_the_server() {
    let (url, state) = server(Config::default());
    let client = Client::new(&url, None);
    let (a, b) = (device(), device());

    add_task(&a, "from a");
    let report = sync(&client, &a).unwrap();
    assert!(report.pushed > 0);
    add_task(&b, "from b");
    taskmaster_client::sync(&client, &b).unwrap();
    taskmaster_client::sync(&client, &a).unwrap();

    assert_eq!(titles(&a), ["from a", "from b"]);
    assert_eq!(titles(&b), ["from a", "from b"]);
    assert_eq!(
        state.store().snapshot().unwrap().tasks.len(),
        2,
        "the server holds both"
    );

    // Nothing new: a round moves nothing.
    let quiet = sync(&client, &a).unwrap();
    assert_eq!((quiet.pushed, quiet.pulled), (0, 0));
}

#[test]
fn a_server_that_lost_its_data_is_refilled_by_the_devices() {
    let (old_url, _) = server(Config::default());
    let a = device();
    add_task(&a, "kept safe on a");
    sync(&Client::new(&old_url, None), &a).unwrap();

    // The server is replaced by an empty one (lost disk, restore from an old backup).
    let (new_url, state) = server(Config::default());
    let report = sync(&Client::new(&new_url, None), &a).unwrap();
    assert!(report.server_reset);
    assert!(report.pushed > 0);
    assert_eq!(state.store().snapshot().unwrap().tasks.len(), 1);

    let b = device();
    sync(&Client::new(&new_url, None), &b).unwrap();
    assert_eq!(titles(&b), ["kept safe on a"]);
    assert!(!sync(&Client::new(&new_url, None), &a).unwrap().server_reset);
}

#[test]
fn many_ops_go_in_pages() {
    let (url, _) = server(Config::default());
    let client = Client::new(&url, None);
    let (a, b) = (device(), device());
    for i in 0..(taskmaster_client::PAGE + 20) {
        add_task(&a, &format!("t{i}"));
    }
    taskmaster_client::sync(&client, &a).unwrap();
    let report = sync(&client, &b).unwrap();
    assert!(report.pulled > taskmaster_client::PAGE);
    assert_eq!(titles(&b).len(), taskmaster_client::PAGE as usize + 20);
}

#[test]
fn attachments_travel_by_hash() {
    let (url, _) = server(Config::default());
    let client = Client::new(&url, None);
    let (a, b) = (device(), device());
    let task_id = add_task(&a, "with a file");
    {
        let mut store = a.lock().unwrap();
        let stored = store
            .files()
            .unwrap()
            .put_bytes(b"hello attachments")
            .unwrap();
        store
            .execute(Command::CreateAttachment {
                attachment: NewAttachment {
                    id: None,
                    task_id: Some(task_id),
                    meeting_id: None,
                    note_id: None,
                    board_id: None,
                    hash: stored.hash.clone(),
                    name: "hello.txt".into(),
                    mime: None,
                    size: stored.size,
                },
            })
            .unwrap();
    }
    let up = sync(&client, &a).unwrap();
    assert_eq!(up.files_up, 1);
    let down = sync(&client, &b).unwrap();
    assert_eq!(down.files_down, 1);
    let store = b.lock().unwrap();
    let attachment = &store.snapshot().unwrap().attachments[0];
    let path = store.files().unwrap().path(&attachment.hash).unwrap();
    assert_eq!(std::fs::read(path).unwrap(), b"hello attachments");
    drop(store);

    // A device that fetches on demand (the phone) gets the row but not the content,
    // until it asks for it.
    let c = device();
    let hash = attachment.hash.clone();
    let down =
        taskmaster_client::sync_with(&client, &c, taskmaster_client::Files::OnDemand).unwrap();
    assert_eq!(down.files_down, 0);
    assert_eq!(c.lock().unwrap().snapshot().unwrap().attachments.len(), 1);
    assert!(!c.lock().unwrap().files().unwrap().contains(&hash));
    assert!(taskmaster_client::fetch_file(&client, &c, &hash).unwrap());
    assert!(c.lock().unwrap().files().unwrap().contains(&hash));
    assert!(
        taskmaster_client::fetch_file(&client, &c, &hash).unwrap(),
        "already here"
    );
    let unknown = attachment_hash_of(b"never uploaded");
    assert!(!taskmaster_client::fetch_file(&client, &c, &unknown).unwrap());

    // A wrong body for a hash is refused.
    let err = client
        .put_blob(&attachment_hash_of(b"something else"), b"not that")
        .unwrap_err();
    assert!(matches!(err, ClientError::Http(400, _)), "{err}");
}

fn attachment_hash_of(bytes: &[u8]) -> String {
    let files = FileStore::new(temp_dir("hash"));
    files.put_bytes(bytes).unwrap().hash
}

#[test]
fn token_mode_checks_tokens_and_scopes() {
    let (url, state) = server(Config {
        auth: AuthMode::Token,
        ..Config::default()
    });
    let info = Client::new(&url, None).info().unwrap();
    assert_eq!(info.auth, AuthMode::Token);
    assert!(info.oidc_issuer.is_none());

    let a = device();
    add_task(&a, "secret");
    let err = sync(&Client::new(&url, None), &a).unwrap_err();
    assert!(matches!(err, ClientError::Unauthorized(_)), "{err}");
    let err = sync(&Client::new(&url, Some("tm_wrong".into())), &a).unwrap_err();
    assert!(matches!(err, ClientError::Unauthorized(_)), "{err}");

    let read_only = state.tokens.add("dashboard", Scope::ApiRead).unwrap();
    let err = sync(&Client::new(&url, Some(read_only)), &a).unwrap_err();
    assert!(matches!(err, ClientError::Unauthorized(m) if m.contains("api:read")));

    let laptop = state.tokens.add("laptop", Scope::Sync).unwrap();
    sync(&Client::new(&url, Some(laptop.clone())), &a).unwrap();
    state.tokens.revoke("laptop").unwrap();
    let err = sync(&Client::new(&url, Some(laptop)), &a).unwrap_err();
    assert!(matches!(err, ClientError::Unauthorized(_)));
}

#[test]
fn a_different_schema_is_refused() {
    let (url, _) = server(Config::default());
    let client = Client::new(&url, None);
    let a = device();
    add_task(&a, "x");
    let ops = a.lock().unwrap().outbox(10).unwrap().ops;
    let schema = a.lock().unwrap().schema_version().unwrap();
    let err = client
        .push(&PushRequest {
            schema_version: schema + 1,
            ops,
        })
        .unwrap_err();
    assert!(
        matches!(err, ClientError::Schema { ref message, .. } if message.contains("update")),
        "{err}"
    );
}

#[test]
fn events_announce_new_ops() {
    let (url, _) = server(Config::default());
    let client = Client::new(&url, None);
    let (heads_tx, heads_rx) = std::sync::mpsc::channel();
    let watcher = client.clone();
    std::thread::spawn(move || {
        let _ = watcher.watch(|head| heads_tx.send(head).is_ok());
    });
    let first = heads_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(first, 0, "the current head on connect");

    let a = device();
    add_task(&a, "ping");
    let report = sync(&client, &a).unwrap();
    let next = heads_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(next, report.head);
    assert!(next > 0);
}

#[test]
fn the_device_clock_is_corrected_from_the_server() {
    let (url, _) = server(Config::default());
    let a = device();
    // Pretend this device runs a minute behind: sync measures the real offset (~0) and
    // resets it.
    a.lock().unwrap().set_clock_offset(-60_000);
    let report = sync(&Client::new(&url, None), &a).unwrap();
    assert_eq!(report.clock_offset_ms, 0);
    let created = a.lock().unwrap().execute(Command::CreateTask {
        task: NewTask {
            title: "now".into(),
            ..NewTask::default()
        },
    });
    let at = created.unwrap().tasks[0].created_at;
    assert!((now_ms() - at).abs() < 5_000);
}

/// A clock far ahead (or not of the padded shape, which sorts after every real one) would
/// win its fields against every later edit, everywhere: the server refuses such an op.
#[test]
fn ops_stamped_in_the_future_are_refused() {
    let (url, state) = server(Config::default());
    let a = device();
    let id = add_task(&a, "one");
    let client = Client::new(&url, None);
    sync(&client, &a).unwrap();
    let schema_version = a.lock().unwrap().schema_version().unwrap();
    let op = |hlc: String| SyncOp {
        op_id: new_id(),
        device_id: "evil".into(),
        hlc,
        entity: "task".into(),
        entity_id: id.clone(),
        kind: "update".into(),
        patch: json!({ "title": "frozen" }).as_object().unwrap().clone(),
        batch_id: None,
        author_id: None,
    };
    for hlc in ["9999999999998-00000-evil".to_owned(), "9-0-evil".to_owned()] {
        match client.push(&PushRequest {
            schema_version,
            ops: vec![op(hlc.clone())],
        }) {
            Err(ClientError::Http(400, message)) => assert!(message.contains("clock"), "{message}"),
            other => panic!("{hlc}: expected a refusal, got {other:?}"),
        }
    }
    // Two days ahead is refused; a few hours ahead is a date briefly wrong: let through.
    let days = format!("{:013}-00000-far", now_ms() + 2 * 24 * 3_600_000);
    assert!(matches!(
        client.push(&PushRequest {
            schema_version,
            ops: vec![op(days)]
        }),
        Err(ClientError::Http(400, _))
    ));
    let soon = format!("{:013}-00000-ok", now_ms() + 3 * 3_600_000);
    client
        .push(&PushRequest {
            schema_version,
            ops: vec![op(soon)],
        })
        .unwrap();
    let titles: Vec<String> = state
        .store()
        .snapshot()
        .unwrap()
        .tasks
        .into_iter()
        .map(|t| t.title)
        .collect();
    assert_eq!(titles, ["frozen"]);

    // A log that took in a future clock before this check: every replica's clock moved
    // there, and their next writes still go through.
    let year = 365 * 24 * 3_600_000;
    let ahead = now_ms() + year;
    state
        .store()
        .apply_remote(vec![op(format!("{ahead:013}-00000-past"))], None)
        .unwrap();
    client
        .push(&PushRequest {
            schema_version,
            ops: vec![op(format!("{ahead:013}-00001-next"))],
        })
        .unwrap();
}

// ---------------------------------------------------------------------------------------
// OpenID Connect

/// A provider that publishes the test key; returns its issuer URL.
fn fake_provider() -> String {
    let issuer = Arc::new(Mutex::new(String::new()));
    let for_routes = issuer.clone();
    let app = axum::Router::new()
        .route(
            "/.well-known/openid-configuration",
            axum::routing::get(move || {
                let issuer = for_routes.lock().unwrap().clone();
                async move {
                    axum::Json(json!({ "issuer": issuer, "jwks_uri": format!("{issuer}/jwks") }))
                }
            }),
        )
        .route(
            "/jwks",
            axum::routing::get(|| async {
                axum::Json(json!({ "keys": [{
                    "kty": "OKP", "crv": "Ed25519", "x": TEST_KEY_X,
                    "kid": "test", "alg": "EdDSA", "use": "sig"
                }]}))
            }),
        );
    let url = spawn_app(app);
    *issuer.lock().unwrap() = url.clone();
    url
}

fn id_token(issuer: &str, audience: &str, groups: &[&str], expires_in: i64) -> String {
    let mut header = jsonwebtoken::Header::new(jsonwebtoken::Algorithm::EdDSA);
    header.kid = Some("test".into());
    let now = now_ms() / 1000;
    let claims = json!({
        "iss": issuer, "aud": audience, "sub": "u-123", "preferred_username": "alex",
        "groups": groups, "iat": now, "exp": now + expires_in,
    });
    let key = jsonwebtoken::EncodingKey::from_ed_der(TEST_KEY);
    jsonwebtoken::encode(&header, &claims, &key).unwrap()
}

#[test]
fn oidc_sign_in_gives_a_device_token() {
    let issuer = fake_provider();
    let (url, state) = server(Config {
        auth: AuthMode::Oidc,
        oidc_issuer: Some(issuer.clone()),
        oidc_allowed_groups: vec!["family".into()],
        ..Config::default()
    });
    let anonymous = Client::new(&url, None);
    let info = anonymous.info().unwrap();
    assert_eq!(info.auth, AuthMode::Oidc);
    assert_eq!(info.oidc_issuer.as_deref(), Some(issuer.as_str()));
    assert_eq!(info.oidc_client_id.as_deref(), Some("task-master"));

    let issued = anonymous
        .oidc_exchange(
            &id_token(&issuer, "task-master", &["family"], 300),
            "Laptop",
        )
        .unwrap();
    assert_eq!(issued.name, "alex@Laptop");
    assert_eq!(state.tokens.check(&issued.token), Some(Scope::Sync));
    let a = device();
    add_task(&a, "signed in");
    sync(&Client::new(&url, Some(issued.token)), &a).unwrap();

    // Refused: another audience, an expired token, a group not allowed, a bad signature.
    for (token, why) in [
        (
            id_token(&issuer, "someone-else", &["family"], 300),
            "audience",
        ),
        (
            id_token(&issuer, "task-master", &["family"], -3_600),
            "expired",
        ),
        (id_token(&issuer, "task-master", &["guests"], 300), "group"),
        (
            id_token("https://evil.example", "task-master", &["family"], 300),
            "issuer",
        ),
    ] {
        let err = anonymous.oidc_exchange(&token, "x").unwrap_err();
        assert!(matches!(err, ClientError::Unauthorized(_)), "{why}: {err}");
    }
    let mut forged = id_token(&issuer, "task-master", &["family"], 300);
    forged.replace_range(forged.len() - 4.., "AAAA");
    assert!(anonymous.oidc_exchange(&forged, "x").is_err());
}

#[test]
fn oidc_sign_in_on_a_team_server_makes_a_member() {
    let issuer = fake_provider();
    let (url, state) = server(Config {
        auth: AuthMode::Oidc,
        oidc_issuer: Some(issuer.clone()),
        team: true,
        team_name: "Platform".into(),
        ..Config::default()
    });
    let anonymous = Client::new(&url, None);
    let sign_in = |device: &str| {
        anonymous
            .oidc_exchange(&id_token(&issuer, "task-master", &[], 300), device)
            .unwrap()
            .token
    };
    // The first sign-in makes the user; the next device is the same member.
    let laptop = state.tokens.grant(&sign_in("Laptop")).unwrap();
    let alex = laptop.user.expect("a member's token");
    assert_eq!(alex.name, "alex");
    let phone = state.tokens.grant(&sign_in("Phone")).unwrap();
    assert_eq!(phone.user.map(|u| u.id), Some(alex.id.clone()));
    // Removed from the team (someone else is an admin by then, ADR 048): signing in again
    // does not bring them back.
    let other = state.tokens.add_user("Sam").unwrap();
    state
        .tokens
        .set_role(&other.id, taskmaster_core::MemberRole::Admin)
        .unwrap();
    state.tokens.remove_user(&alex.id).unwrap();
    let err = anonymous
        .oidc_exchange(&id_token(&issuer, "task-master", &[], 300), "Laptop")
        .unwrap_err();
    assert!(matches!(err, ClientError::Unauthorized(_)), "{err}");
}

#[test]
fn oidc_exchange_is_off_in_other_modes() {
    let (url, _) = server(Config::default());
    let err = Client::new(&url, None)
        .oidc_exchange("whatever", "x")
        .unwrap_err();
    assert!(matches!(err, ClientError::Http(404, _)));
}

#[test]
fn backup_cycle_writes_a_daily_copy() {
    let (_, state) = server(Config::default());
    let uploaded = taskmaster_server::backup::cycle(&state).unwrap();
    assert!(uploaded.is_empty(), "no bucket configured");
    let names: Vec<String> = std::fs::read_dir(state.backup_dir())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(names.iter().any(|n| n.starts_with("daily-")), "{names:?}");
}

#[test]
fn backups_and_attachment_content_upload_to_the_bucket_once() {
    // A fake S3 endpoint that records the keys PUT to it.
    let keys = Arc::new(Mutex::new(Vec::<String>::new()));
    let recorded = keys.clone();
    let s3 = spawn_app(axum::Router::new().route(
        "/{*key}",
        axum::routing::put(
            // Reads the whole body, as S3 does (replying early breaks the upload's pipe).
            move |axum::extract::Path(key): axum::extract::Path<String>,
                  body: axum::body::Bytes| {
                assert!(!body.is_empty());
                recorded.lock().unwrap().push(key);
                async { axum::http::StatusCode::OK }
            },
        ),
    ));
    let (_, state) = server(Config {
        backup: Some(taskmaster_server::config::S3Backup {
            endpoint: s3,
            region: "garage".into(),
            bucket: "tm".into(),
            access_key: "GK1".into(),
            secret_key: "secret".into(),
            prefix: "nightly".into(),
        }),
        ..Config::default()
    });
    let hash = state
        .store()
        .files()
        .unwrap()
        .put_bytes(b"photo")
        .unwrap()
        .hash;

    let first = taskmaster_server::backup::cycle(&state).unwrap();
    assert_eq!(first.len(), 2, "{first:?}");
    assert!(first.iter().any(|k| k.starts_with("nightly/server/daily-")));
    assert!(first.contains(&format!("nightly/attachments/{hash}")));
    let stored = keys.lock().unwrap().clone();
    assert!(
        stored.iter().all(|k| k.starts_with("tm/nightly/")),
        "{stored:?}"
    );

    assert!(
        taskmaster_server::backup::cycle(&state).unwrap().is_empty(),
        "uploaded once"
    );
}

#[test]
fn health_answers() {
    let (url, _) = server(Config::default());
    let started = Instant::now();
    let agent: ureq::Agent = ureq::Agent::config_builder().build().into();
    let body = agent
        .get(format!("{url}/health"))
        .call()
        .unwrap()
        .body_mut()
        .read_to_string()
        .unwrap();
    assert_eq!(body, "ok");
    assert!(started.elapsed() < Duration::from_secs(2));
}

#[test]
fn a_surviving_replica_restores_other_devices_work() {
    let (url, _) = server(Config::default());
    let a = device();
    let b = device();
    let task_id = add_task(&a, "created on a");
    sync(&Client::new(&url, None), &a).unwrap();
    sync(&Client::new(&url, None), &b).unwrap();
    b.lock()
        .unwrap()
        .execute(Command::UpdateTask {
            id: task_id,
            changes: vec![TaskChange::Title("edited on b".into())],
        })
        .unwrap();
    sync(&Client::new(&url, None), &b).unwrap();

    // Only b survives. Its received create must precede its own update on the new server.
    let (url, state) = server(Config::default());
    sync(&Client::new(&url, None), &b).unwrap();
    assert_eq!(
        state.store().snapshot().unwrap().tasks[0].title,
        "edited on b"
    );
    let c = device();
    sync(&Client::new(&url, None), &c).unwrap();
    assert_eq!(titles(&c), ["edited on b"]);
}

#[test]
fn skipped_pushes_remain_pending() {
    let (url, _) = server(Config::default());
    let server_client = Client::new(&url, None);
    let schema = device().lock().unwrap().schema_version().unwrap();
    let fake = spawn_app(
        axum::Router::new()
            .route(
                "/info",
                axum::routing::get(move || {
                    let info = server_client.info().unwrap();
                    async move { axum::Json(info) }
                }),
            )
            .route(
                "/sync/push",
                axum::routing::post(|| async {
                    axum::Json(PushResult {
                        skipped: 1,
                        ..PushResult::default()
                    })
                }),
            )
            .route(
                "/sync/pull",
                axum::routing::get(|| async { axum::Json(PullPage::default()) }),
            ),
    );
    let a = device();
    add_task(&a, "must stay pending");
    assert_eq!(a.lock().unwrap().schema_version().unwrap(), schema);
    // The round goes on (it pulls); the op waits in the outbox, sent again next round.
    let report = sync(&Client::new(&fake, None), &a).unwrap();
    assert_eq!((report.waiting, report.pushed), (1, 0));
    assert_eq!(a.lock().unwrap().outbox(10).unwrap().ops.len(), 1);
    assert!(a.lock().unwrap().unsent(10).unwrap().ops.is_empty());
    assert_eq!(sync(&Client::new(&fake, None), &a).unwrap().waiting, 1);
}

#[test]
fn a_restored_server_that_caught_up_is_noticed() {
    let (old_url, _) = server(Config::default());
    let a = device();
    add_task(&a, "only on a");
    sync(&Client::new(&old_url, None), &a).unwrap();
    let cursor = a.lock().unwrap().sync_cursor().unwrap();

    // Restored from an older backup, then other devices pushed past a's cursor.
    let (new_url, state) = server(Config::default());
    let c = device();
    while state.store().last_seq().unwrap() <= cursor {
        add_task(&c, "from c");
        sync(&Client::new(&new_url, None), &c).unwrap();
    }
    let report = sync(&Client::new(&new_url, None), &a).unwrap();
    assert!(
        report.server_reset,
        "the server's op at a's cursor is another"
    );
    assert!(titles(&a).contains(&"from c".to_owned()));
    let on_server: Vec<String> = state
        .store()
        .snapshot()
        .unwrap()
        .tasks
        .into_iter()
        .map(|t| t.title)
        .collect();
    assert!(on_server.contains(&"only on a".to_owned()));
    assert!(!sync(&Client::new(&new_url, None), &a).unwrap().server_reset);
}

#[allow(dead_code)]
#[path = "../../core/tests/support/calendar.rs"]
mod calendar_fake;

#[test]
fn calendar_handoff_relinks_without_duplicates_and_google_edits_sync_back() {
    use taskmaster_core::calendar::*;
    let (url, state) = server(Config::default());
    let client = Client::new(&url, None);
    let a = device();
    let b = device();
    let id = add_task(&a, "calendar handoff");
    let now = now_ms();
    a.lock()
        .unwrap()
        .execute(Command::CreateTimeBlock {
            block: NewTimeBlock {
                id: None,
                task_id: id,
                start_at: now + 3_600_000,
                end_at: now + 7_200_000,
                outcome: None,
            },
        })
        .unwrap();
    let mut google = calendar_fake::FakeServer::with_primary();
    taskmaster_core::calendar::sync(&a, &mut google, now, &utc_date(now)).unwrap();
    let target = google.target();
    let event_id = google.live(&target)[0].id.clone();
    taskmaster_client::sync(&client, &a).unwrap();
    let a_id = a.lock().unwrap().device_id().to_owned();
    let credentials = GoogleCredentials {
        client_id: "client".into(),
        client_secret: "secret".into(),
        refresh_token: "refresh".into(),
    };
    assert!(client.calendar_lease(&a_id, false).unwrap());
    let transfer = client
        .calendar_runner(&RunnerRequest {
            caldav: None,
            runner: CalendarRunner::Server,
            device_id: a_id.clone(),
            credentials: Some(credentials.clone()),
            ics_feeds: Vec::new(),
        })
        .unwrap();
    assert!(
        transfer.credentials.is_none(),
        "server selection never returns credentials"
    );
    assert!(!client.calendar_lease(&a_id, false).unwrap());
    google.writes.clear();
    taskmaster_server::calendar::cycle_with(&state, &mut google).unwrap();
    assert!(
        !google
            .writes
            .iter()
            .any(|w| w.starts_with("insert") || w.starts_with("create_calendar")),
        "handoff relinks existing events: {:?}",
        google.writes
    );
    assert_eq!(google.live(&target).len(), 1);

    google.user_edit(&target, &event_id, |event| {
        event.when = Some(When::Timed {
            start_at: now + 10_800_000,
            end_at: now + 14_400_000,
        })
    });
    taskmaster_server::calendar::cycle_with(&state, &mut google).unwrap();
    taskmaster_client::sync(&client, &b).unwrap();
    assert_eq!(
        b.lock().unwrap().snapshot().unwrap().time_blocks[0].start_at,
        now + 10_800_000
    );
    assert!(client.calendar_status().unwrap().last_sync_at.is_some());
    google.user_add(
        "me@example.com",
        "External meeting",
        When::Timed {
            start_at: now + 1000,
            end_at: now + 2000,
        },
    );
    client.calendar_shown("me@example.com", true).unwrap();
    taskmaster_server::calendar::cycle_with(&state, &mut google).unwrap();
    let visible = client
        .calendar_events(&EventRange {
            from: now,
            to: now + 86_400_000,
            from_date: utc_date(now),
            to_date: utc_date(now + 86_400_000),
        })
        .unwrap();
    assert!(
        visible
            .iter()
            .any(|event| event.title == "External meeting")
    );

    // The selection and credentials survive a server restart, with owner-only file mode.
    let reopened = AppState::open(state.config.clone()).unwrap();
    let reopened_client = Client::new(&spawn_app(router(reopened)), None);
    assert_eq!(
        reopened_client.calendar_status().unwrap().runner,
        CalendarRunner::Server
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(state.config.data_dir.join("calendar.json"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }
    let b_id = b.lock().unwrap().device_id().to_owned();
    let transfer = client
        .calendar_runner(&RunnerRequest {
            caldav: None,
            runner: CalendarRunner::ThisDevice,
            device_id: b_id.clone(),
            credentials: None,
            ics_feeds: Vec::new(),
        })
        .unwrap();
    assert!(transfer.credentials == Some(credentials));
    assert!(client.calendar_lease(&b_id, false).unwrap());
    assert!(!client.calendar_lease(&a_id, false).unwrap());
    assert!(
        client
            .calendar_runner(&RunnerRequest {
                caldav: None,
                runner: CalendarRunner::Server,
                device_id: a_id.clone(),
                credentials: None,
                ics_feeds: Vec::new(),
            })
            .is_err()
    );
    google.writes.clear();
    taskmaster_server::calendar::cycle_with(&state, &mut google).unwrap();
    assert!(
        google.writes.is_empty(),
        "server stops after transfer to a desktop"
    );
    taskmaster_core::calendar::sync(&b, &mut google, now_ms(), &utc_date(now_ms())).unwrap();
    assert_eq!(google.live(&target).len(), 1);
    assert!(client.calendar_lease(&b_id, true).unwrap());
    assert!(client.calendar_lease(&a_id, false).unwrap());
}

#[test]
fn calendar_controls_require_a_sync_token_and_do_not_expose_credentials() {
    use taskmaster_core::calendar::*;
    let (url, state) = server(Config {
        auth: AuthMode::Token,
        ..Config::default()
    });
    let anonymous = Client::new(&url, None);
    assert!(matches!(
        anonymous.calendar_status(),
        Err(ClientError::Unauthorized(_))
    ));
    assert!(matches!(
        anonymous.calendar_lease("device", false),
        Err(ClientError::Unauthorized(_))
    ));
    let read = state.tokens.add("read", Scope::ApiRead).unwrap();
    assert!(Client::new(&url, Some(read)).calendar_status().is_err());
    let token = state.tokens.add("device", Scope::Sync).unwrap();
    let client = Client::new(&url, Some(token));
    client
        .calendar_runner(&RunnerRequest {
            caldav: None,
            runner: CalendarRunner::Server,
            device_id: "device".into(),
            credentials: Some(GoogleCredentials {
                client_id: "id".into(),
                client_secret: "private-secret".into(),
                refresh_token: "private-refresh".into(),
            }),
            ics_feeds: Vec::new(),
        })
        .unwrap();
    let status = serde_json::to_string(&client.calendar_status().unwrap()).unwrap();
    assert!(!status.contains("private-secret") && !status.contains("private-refresh"));
    assert!(
        client
            .calendar_lease("other", false)
            .is_ok_and(|granted| !granted)
    );
}

#[test]
fn calendar_handoff_waits_for_the_active_google_round() {
    use taskmaster_core::calendar::*;
    let (url, state) = server(Config::default());
    let client = Client::new(&url, None);
    client
        .calendar_runner(&RunnerRequest {
            caldav: None,
            runner: CalendarRunner::Server,
            device_id: "a".into(),
            credentials: Some(GoogleCredentials {
                client_id: "id".into(),
                client_secret: "secret".into(),
                refresh_token: "refresh".into(),
            }),
            ics_feeds: Vec::new(),
        })
        .unwrap();
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let (continue_tx, continue_rx) = std::sync::mpsc::channel();
    let mut google = calendar_fake::FakeServer::with_primary();
    google.before_calendars = Some(Box::new(move || {
        started_tx.send(()).unwrap();
        continue_rx.recv().unwrap();
    }));
    let running = state.clone();
    let round = std::thread::spawn(move || {
        taskmaster_server::calendar::cycle_with(&running, &mut google).unwrap()
    });
    started_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    let transfer = std::thread::spawn(move || {
        let result = client.calendar_runner(&RunnerRequest {
            caldav: None,
            runner: CalendarRunner::ThisDevice,
            device_id: "b".into(),
            credentials: None,
            ics_feeds: Vec::new(),
        });
        done_tx.send(result.is_ok()).unwrap();
    });
    assert!(
        done_rx.recv_timeout(Duration::from_millis(100)).is_err(),
        "handoff must wait for the active provider"
    );
    continue_tx.send(()).unwrap();
    assert!(done_rx.recv_timeout(Duration::from_secs(5)).unwrap());
    round.join().unwrap();
    transfer.join().unwrap();
}

// ---------------------------------------------------------------------------------------
// The sync engine shared by the desktop and the phone (taskmaster_client::engine)

use taskmaster_client::Replica;
use taskmaster_client::engine::{Engine, Host, JoinMode, SyncAccount, SyncStatus};

/// A shell reduced to what the engine asks of it.
struct TestHost {
    store: Mutex<Store>,
    account: Mutex<Option<SyncAccount>>,
    statuses: Mutex<Vec<SyncStatus>>,
    backups: Mutex<u32>,
    name: &'static str,
}

impl TestHost {
    fn new(name: &'static str) -> Self {
        Self {
            store: device(),
            account: Mutex::new(None),
            statuses: Mutex::new(Vec::new()),
            backups: Mutex::new(0),
            name,
        }
    }
}

impl Host for TestHost {
    fn store(&self) -> &dyn Replica {
        &self.store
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
    fn status_changed(&self, status: &SyncStatus) {
        self.statuses.lock().unwrap().push(status.clone());
    }
    fn backup_before_replace(&self, _store: &mut Store) -> taskmaster_core::Result<()> {
        *self.backups.lock().unwrap() += 1;
        Ok(())
    }
    fn device_name(&self) -> String {
        self.name.into()
    }
}

#[test]
fn the_engine_connects_joins_and_syncs_two_devices() {
    let (url, _) = server(Config::default());
    let (a, b) = (TestHost::new("a"), TestHost::new("b"));
    let (engine_a, _kicks_a) = Engine::new();
    let (engine_b, _kicks_b) = Engine::new();

    // Nothing happens before a device has joined.
    assert!(!engine_a.sync_now(&a).configured);
    assert!(engine_a.sync_blocking(&a).is_err());

    // The address is typed without its scheme's default and with a trailing slash.
    let status = engine_a.connect(&a, &format!("{url}/")).unwrap();
    assert_eq!(status.url, url);
    assert_eq!(status.auth, Some(AuthMode::None));
    assert_eq!(status.server_empty, Some(true));
    assert_eq!(status.device_name, "a");
    assert!(!status.joined);

    add_task(&a.store, "from a");
    assert!(engine_a.join(&a, JoinMode::Merge).unwrap().joined);
    let status = engine_a.sync_now(&a);
    assert!(status.last_pushed > 0 && status.pending == 0);
    assert!(status.last_error.is_none() && status.last_sync_at.is_some());
    let seen = a.statuses.lock().unwrap();
    assert!(
        seen.iter().any(|s| s.syncing),
        "a round announces its start"
    );
    assert!(!seen.last().unwrap().syncing);
    drop(seen);

    // The second device keeps its own task and merges.
    let status = engine_b.connect(&b, &url).unwrap();
    assert_eq!(status.server_empty, Some(false));
    add_task(&b.store, "from b");
    engine_b.join(&b, JoinMode::Merge).unwrap();
    engine_b.sync_now(&b);
    engine_a.sync_blocking(&a).unwrap();
    assert_eq!(titles(&a.store), ["from a", "from b"]);
    assert_eq!(titles(&b.store), ["from a", "from b"]);

    // Disconnecting forgets the server; the data stays.
    let status = engine_b.disconnect(&b).unwrap();
    assert!(!status.configured && !status.joined);
    assert!(b.account().is_none());
    assert_eq!(titles(&b.store).len(), 2);
}

#[test]
fn joining_with_replace_backs_up_then_takes_the_servers_data() {
    let (url, _) = server(Config::default());
    let (a, b) = (TestHost::new("a"), TestHost::new("b"));
    let (engine_a, _ka) = Engine::new();
    let (engine_b, _kb) = Engine::new();
    engine_a.connect(&a, &url).unwrap();
    add_task(&a.store, "kept");
    engine_a.join(&a, JoinMode::Merge).unwrap();
    engine_a.sync_now(&a);

    add_task(&b.store, "dropped");
    engine_b.connect(&b, &url).unwrap();
    engine_b.join(&b, JoinMode::Replace).unwrap();
    assert_eq!(*b.backups.lock().unwrap(), 1);
    engine_b.sync_now(&b);
    assert_eq!(titles(&b.store), ["kept"]);
    engine_a.sync_now(&a);
    assert_eq!(titles(&a.store), ["kept"]);
}

#[test]
fn the_engine_asks_for_a_token_and_checks_it() {
    let (url, state) = server(Config {
        auth: AuthMode::Token,
        ..Config::default()
    });
    let a = TestHost::new("a");
    let (engine, _kicks) = Engine::new();
    assert!(engine.set_token(&a, "tm_x").is_err(), "no server yet");
    let status = engine.connect(&a, &url).unwrap();
    assert_eq!(status.auth, Some(AuthMode::Token));
    assert_eq!(status.server_empty, None, "not checked without a token");

    let err = engine.join(&a, JoinMode::Merge).unwrap_err();
    assert_eq!(err.kind, "invalid");
    assert_eq!(engine.set_token(&a, "  ").unwrap_err().kind, "invalid");
    let err = engine.set_token(&a, "tm_wrong").unwrap_err();
    assert_eq!(err.kind, "invalid", "{err}");
    assert!(!engine.status(&a).signed_in, "a refused token is not saved");

    let token = state.tokens.add("phone", Scope::Sync).unwrap();
    let status = engine.set_token(&a, &format!(" {token}\n")).unwrap();
    assert!(status.signed_in);
    assert_eq!(status.server_empty, Some(true));
    add_task(&a.store, "with a token");
    engine.join(&a, JoinMode::Merge).unwrap();
    assert_eq!(engine.sync_now(&a).pending, 0);

    // Connecting to the same server again keeps the token and the join choice.
    let status = engine.connect(&a, &url).unwrap();
    assert!(status.signed_in && status.joined);

    // A revoked token shows as the round's error; the status keeps the account.
    state.tokens.revoke("phone").unwrap();
    add_task(&a.store, "after revocation");
    let status = engine.sync_now(&a);
    assert!(status.last_error.is_some());
    assert!(status.pending > 0);
}

#[test]
fn the_engine_finishes_an_oidc_sign_in() {
    let issuer = fake_provider();
    let (url, _) = server(Config {
        auth: AuthMode::Oidc,
        oidc_issuer: Some(issuer.clone()),
        oidc_allowed_groups: vec!["family".into()],
        ..Config::default()
    });
    let a = TestHost::new("Phone");
    let (engine, _kicks) = Engine::new();
    assert!(engine.sign_in_target(&a).is_err(), "no server yet");
    engine.connect(&a, &url).unwrap();
    let (server_url, found_issuer, client_id) = engine.sign_in_target(&a).unwrap();
    assert_eq!(
        (
            server_url.as_str(),
            found_issuer.as_str(),
            client_id.as_str()
        ),
        (url.as_str(), issuer.as_str(), "task-master")
    );

    let stale = engine.finish_sign_in(&a, "https://elsewhere.example", "x");
    assert_eq!(stale.unwrap_err().kind, "invalid");
    let refused = engine.finish_sign_in(
        &a,
        &url,
        &id_token(&issuer, "task-master", &["guests"], 300),
    );
    assert_eq!(refused.unwrap_err().kind, "invalid");

    let status = engine
        .finish_sign_in(
            &a,
            &url,
            &id_token(&issuer, "task-master", &["family"], 300),
        )
        .unwrap();
    assert!(status.signed_in);
    add_task(&a.store, "signed in");
    engine.join(&a, JoinMode::Merge).unwrap();
    assert_eq!(engine.sync_now(&a).pending, 0);
}

#[test]
fn the_engines_loops_carry_an_edit_to_another_device() {
    let (url, _) = server(Config::default());
    let hosts = [Arc::new(TestHost::new("a")), Arc::new(TestHost::new("b"))];
    let mut engines = Vec::new();
    for host in &hosts {
        let (engine, kicks) = Engine::new();
        let engine = Arc::new(engine);
        engine.connect(&**host, &url).unwrap();
        engine.join(&**host, JoinMode::Merge).unwrap();
        let (e, h) = (engine.clone(), host.clone());
        std::thread::spawn(move || e.run(&*h, &kicks));
        let (e, h) = (engine.clone(), host.clone());
        std::thread::spawn(move || e.watch(&*h));
        engines.push(engine);
    }
    // Let both watchers connect, then edit on a: its loop pushes after the settle pause,
    // the server announces it, and b's watcher wakes b's loop.
    std::thread::sleep(Duration::from_secs(1));
    add_task(&hosts[0].store, "travels alone");
    engines[0].local_change();
    let deadline = Instant::now() + Duration::from_secs(20);
    while titles(&hosts[1].store) != ["travels alone"] {
        assert!(Instant::now() < deadline, "the edit never reached b");
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn attach(device: &Mutex<Store>, task_id: &str, bytes: &[u8]) -> Attachment {
    let mut store = device.lock().unwrap();
    let stored = store.files().unwrap().put_bytes(bytes).unwrap();
    store
        .execute(Command::CreateAttachment {
            attachment: NewAttachment {
                id: None,
                task_id: Some(task_id.into()),
                meeting_id: None,
                note_id: None,
                board_id: None,
                hash: stored.hash,
                name: "file.bin".into(),
                mime: None,
                size: stored.size,
            },
        })
        .unwrap()
        .attachments
        .remove(0)
}

fn holds(device: &Mutex<Store>, hash: &str) -> bool {
    device.lock().unwrap().files().unwrap().contains(hash)
}

#[test]
fn a_purge_removes_content_from_the_server_and_every_device() {
    let (url, state) = server(Config::default());
    let client = Client::new(&url, None);
    let (a, b) = (device(), device());
    let task_id = add_task(&a, "with files");
    let old = attach(&a, &task_id, b"an old large file");
    let kept = attach(&a, &task_id, b"a file still used");
    sync(&client, &a).unwrap();
    sync(&client, &b).unwrap();
    assert!(holds(&b, &old.hash) && holds(&b, &kept.hash));

    let list = client.list_blobs().unwrap().unwrap();
    assert_eq!(list.files.len(), 2);
    assert!(list.purged.is_empty());

    // The server refuses to purge content a live attachment uses.
    assert!(!client.delete_blob(&old.hash).unwrap());
    assert!(state.store().files().unwrap().contains(&old.hash));

    // Device A deletes the attachment and purges its file: gone here at once, from the
    // server at the next round, from B at its next round.
    a.lock()
        .unwrap()
        .execute(Command::DeleteAttachment { id: old.id.clone() })
        .unwrap();
    let report = a
        .lock()
        .unwrap()
        .purge_files(std::slice::from_ref(&old.hash))
        .unwrap();
    assert_eq!(report.removed, 1);
    assert!(!holds(&a, &old.hash));
    let round = sync(&client, &a).unwrap();
    assert_eq!(round.files_purged, 1);
    assert!(
        a.lock()
            .unwrap()
            .files()
            .unwrap()
            .purged()
            .unwrap()
            .is_empty()
    );
    assert!(!state.store().files().unwrap().contains(&old.hash));
    let list = client.list_blobs().unwrap().unwrap();
    assert_eq!(list.purged, vec![old.hash.clone()]);
    assert_eq!(list.files.len(), 1);

    let round = sync(&client, &b).unwrap();
    assert_eq!(round.files_dropped, 1);
    assert!(!holds(&b, &old.hash));
    assert!(holds(&b, &kept.hash), "content in use stays everywhere");

    // Attaching the same content again brings it back on the server.
    attach(&b, &task_id, b"an old large file");
    sync(&client, &b).unwrap();
    assert!(state.store().files().unwrap().contains(&old.hash));
    assert!(client.list_blobs().unwrap().unwrap().purged.is_empty());
    sync(&client, &a).unwrap();
    assert!(
        holds(&a, &old.hash),
        "A downloads it again for the new attachment"
    );
}

#[test]
fn a_purge_made_while_another_device_still_uses_the_file_keeps_it() {
    let (url, state) = server(Config::default());
    let client = Client::new(&url, None);
    let (a, b) = (device(), device());
    let task_id = add_task(&a, "shared");
    let first = attach(&a, &task_id, b"same content");
    sync(&client, &a).unwrap();
    sync(&client, &b).unwrap();
    // B attaches the same content to the task too, and syncs.
    attach(&b, &task_id, b"same content");
    sync(&client, &b).unwrap();

    // A has not pulled B's attachment: locally nothing uses the file, so it purges.
    a.lock()
        .unwrap()
        .execute(Command::DeleteAttachment { id: first.id })
        .unwrap();
    a.lock()
        .unwrap()
        .purge_files(std::slice::from_ref(&first.hash))
        .unwrap();
    let round = sync(&client, &a).unwrap();
    assert_eq!(
        round.files_purged, 0,
        "the server kept it for B's attachment"
    );
    assert!(state.store().files().unwrap().contains(&first.hash));
    assert!(
        holds(&a, &first.hash),
        "A pulled B's attachment and downloaded it again"
    );
    assert!(holds(&b, &first.hash));
}

// ---------------------------------------------------------------------------------------
// Remote MCP (ADR 024)

const MCP_CLIENT: &str = "task-master-claude";

/// An RFC 9068 access token from the fake provider.
fn access_token(
    issuer: &str,
    audience: &str,
    client_id: &str,
    groups: &[&str],
    expires_in: i64,
    typ: &str,
) -> String {
    let mut header = jsonwebtoken::Header::new(jsonwebtoken::Algorithm::EdDSA);
    header.kid = Some("test".into());
    header.typ = Some(typ.into());
    let now = now_ms() / 1000;
    let claims = json!({
        "iss": issuer, "aud": [audience], "sub": "u-123", "client_id": client_id,
        "scope": "openid profile groups", "groups": groups, "iat": now, "exp": now + expires_in,
        "jti": new_id(),
    });
    let key = jsonwebtoken::EncodingKey::from_ed_der(TEST_KEY);
    jsonwebtoken::encode(&header, &claims, &key).unwrap()
}

struct Answer {
    status: u16,
    www_authenticate: Option<String>,
    body: serde_json::Value,
}

fn http() -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(10)))
        .build()
        .into()
}

/// One JSON-RPC request to `/mcp`, as Claude sends it (stateless Streamable HTTP).
fn mcp(url: &str, token: Option<&str>, method: &str, params: serde_json::Value) -> Answer {
    let mut request = http()
        .post(format!("{url}/mcp"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .header("MCP-Protocol-Version", "2025-06-18");
    if let Some(token) = token {
        request = request.header("Authorization", &format!("Bearer {token}"));
    }
    let message = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
    let mut response = request.send(message.to_string()).unwrap();
    let status = response.status().as_u16();
    let www_authenticate = response
        .headers()
        .get("www-authenticate")
        .map(|v| v.to_str().unwrap().to_owned());
    let text = response.body_mut().read_to_string().unwrap();
    // A JSON body, or server-sent events whose `data:` line holds the answer.
    let json_text = text
        .lines()
        .find_map(|l| l.strip_prefix("data:"))
        .map_or(text.as_str(), str::trim)
        .to_owned();
    Answer {
        status,
        www_authenticate,
        body: serde_json::from_str(&json_text).unwrap_or(serde_json::Value::Null),
    }
}

fn initialize(url: &str, token: Option<&str>) -> Answer {
    mcp(
        url,
        token,
        "initialize",
        json!({
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": { "name": "test", "version": "1" }
        }),
    )
}

/// An OIDC server with the MCP endpoint on; returns its URL, state and the issuer. The
/// public URL is the local one, so the resource is `<url>/mcp`.
fn mcp_server(groups: &[&str]) -> (String, Arc<AppState>, String) {
    let issuer = fake_provider();
    let dir = temp_dir("mcp");
    let store = Store::open(dir.join("tasks.sqlite")).unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    let state = AppState::new(
        Config {
            data_dir: dir,
            auth: AuthMode::Oidc,
            oidc_issuer: Some(issuer.clone()),
            oidc_allowed_groups: groups.iter().map(|g| (*g).to_owned()).collect(),
            public_url: Some(url.clone()),
            mcp: true,
            ..Config::default()
        },
        store,
        Tokens::open_in_memory().unwrap(),
    );
    let app = router(state.clone());
    let addr = url.trim_start_matches("http://").to_owned();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async move {
            let listener = tokio::net::TcpListener::bind(addr).await.unwrap();
            tx.send(()).unwrap();
            axum::serve(listener, app).await.unwrap();
        });
    });
    rx.recv().unwrap();
    (url, state, issuer)
}

#[test]
fn mcp_without_a_token_points_claude_to_the_sign_in() {
    let (url, _, issuer) = mcp_server(&[]);
    let answer = initialize(&url, None);
    assert_eq!(answer.status, 401);
    let metadata_url = format!("{url}/.well-known/oauth-protected-resource/mcp");
    assert_eq!(
        answer.www_authenticate.as_deref(),
        Some(format!(r#"Bearer resource_metadata="{metadata_url}""#).as_str())
    );

    for path in [
        metadata_url,
        format!("{url}/.well-known/oauth-protected-resource"),
    ] {
        let metadata: serde_json::Value = serde_json::from_str(
            &http()
                .get(&path)
                .call()
                .unwrap()
                .body_mut()
                .read_to_string()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(metadata["resource"], format!("{url}/mcp"));
        assert_eq!(metadata["authorization_servers"], json!([issuer]));
    }
}

#[test]
fn mcp_with_an_access_token_reads_and_writes_tasks_that_sync() {
    let (url, state, issuer) = mcp_server(&["family"]);
    let token = access_token(
        &issuer,
        &format!("{url}/mcp"),
        MCP_CLIENT,
        &["family"],
        300,
        "at+jwt",
    );

    let answer = initialize(&url, Some(&token));
    assert_eq!(answer.status, 200, "{}", answer.body);
    assert_eq!(answer.body["result"]["serverInfo"]["name"], "task-master");

    let tools = mcp(&url, Some(&token), "tools/list", json!({}));
    let names: Vec<&str> = tools.body["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert!(
        names.contains(&"create_task") && names.contains(&"list_tasks"),
        "{names:?}"
    );

    // A desktop watching for changes hears about the MCP write.
    let watcher = Client::new(&url, Some(state.tokens.add("laptop", Scope::Sync).unwrap()));
    let (heads_tx, heads_rx) = std::sync::mpsc::channel();
    let watching = watcher.clone();
    std::thread::spawn(move || {
        let _ = watching.watch(|head| heads_tx.send(head).is_ok());
    });
    assert_eq!(heads_rx.recv_timeout(Duration::from_secs(5)).unwrap(), 0);

    let created = mcp(
        &url,
        Some(&token),
        "tools/call",
        json!({ "name": "create_task", "arguments": { "title": "from my phone" } }),
    );
    assert_eq!(created.status, 200);
    assert_ne!(
        created.body["result"]["isError"],
        json!(true),
        "{}",
        created.body
    );
    assert!(heads_rx.recv_timeout(Duration::from_secs(5)).unwrap() > 0);

    // The desktop pulls it.
    let laptop = device();
    sync(&watcher, &laptop).unwrap();
    assert!(titles(&laptop).contains(&"from my phone".to_owned()));
}

#[test]
fn mcp_refuses_tokens_that_are_not_ours() {
    let (url, _, issuer) = mcp_server(&["family"]);
    let resource = format!("{url}/mcp");
    let id = |aud: &str| id_token(&issuer, aud, &["family"], 300);
    for (token, why) in [
        // An ID token, even for the right audience: wrong `typ`.
        (id(&resource), "an ID token"),
        (id("task-master"), "the desktop's ID token"),
        (
            access_token(
                &issuer,
                "https://other.example/mcp",
                MCP_CLIENT,
                &["family"],
                300,
                "at+jwt",
            ),
            "audience",
        ),
        (
            access_token(
                &issuer,
                &resource,
                "some-other-app",
                &["family"],
                300,
                "at+jwt",
            ),
            "client",
        ),
        (
            access_token(
                &issuer,
                &resource,
                MCP_CLIENT,
                &["family"],
                -3_600,
                "at+jwt",
            ),
            "expired",
        ),
        (
            access_token(&issuer, &resource, MCP_CLIENT, &["guests"], 300, "at+jwt"),
            "group",
        ),
        (
            access_token(
                "https://evil.example",
                &resource,
                MCP_CLIENT,
                &["family"],
                300,
                "at+jwt",
            ),
            "issuer",
        ),
        ("tm_not_a_token".into(), "unknown server token"),
        ("garbage".into(), "not a JWT"),
    ] {
        let answer = initialize(&url, Some(&token));
        assert_eq!(answer.status, 401, "{why}: {}", answer.body);
        let header = answer.www_authenticate.unwrap_or_default();
        assert!(
            header.contains("resource_metadata=") && header.contains(r#"error="invalid_token""#),
            "{why}: {header}"
        );
    }
    let mut forged = access_token(&issuer, &resource, MCP_CLIENT, &["family"], 300, "at+jwt");
    forged.replace_range(forged.len() - 4.., "AAAA");
    assert_eq!(
        initialize(&url, Some(&forged)).status,
        401,
        "a bad signature"
    );
}

#[test]
fn mcp_takes_server_tokens_with_api_write_only() {
    let (url, state, _) = mcp_server(&[]);
    let write = state.tokens.add("claude-code", Scope::ApiWrite).unwrap();
    assert_eq!(initialize(&url, Some(&write)).status, 200);
    for scope in [Scope::Sync, Scope::ApiRead] {
        let token = state.tokens.add(scope.as_str(), scope).unwrap();
        let answer = initialize(&url, Some(&token));
        assert_eq!(answer.status, 403, "{scope:?}");
        assert!(
            answer
                .www_authenticate
                .unwrap()
                .contains("insufficient_scope")
        );
    }
}

#[test]
fn mcp_is_off_unless_asked_for() {
    let (url, _) = server(Config {
        auth: AuthMode::Token,
        ..Config::default()
    });
    assert_eq!(initialize(&url, None).status, 404);
    let status = http()
        .get(format!("{url}/.well-known/oauth-protected-resource"))
        .call()
        .unwrap()
        .status();
    assert_eq!(status.as_u16(), 404);
}

#[test]
fn an_anonymous_upload_is_refused_before_its_body_is_read() {
    let (url, _) = server(Config {
        auth: AuthMode::Token,
        ..Config::default()
    });
    // 8 MB, announced up front: refused at once by the token check, not after a full
    // read (the body limit is 64 MB) or a JSON error.
    let body = vec![b'x'; 8 * 1024 * 1024];
    for (method, path) in [
        ("POST", "/sync/push"),
        ("PUT", &*format!("/blobs/{}", "a".repeat(64))),
    ] {
        let request = match method {
            "POST" => http().post(format!("{url}{path}")),
            _ => http().put(format!("{url}{path}")),
        }
        .header("Content-Type", "application/json");
        let status = request.send(&body[..]).map(|r| r.status().as_u16());
        // Either the 401 arrives, or the server closes the connection before reading it all.
        assert!(
            matches!(status, Ok(401) | Err(_)),
            "{method} {path}: {status:?}"
        );
    }
}

/// `GET /roadmap.svg` with an optional token: status, content type, body.
fn roadmap_svg(url: &str, token: Option<&str>, query: &str) -> (u16, String, String) {
    let mut request = http().get(format!("{url}/roadmap.svg{query}"));
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    let mut response = request.call().unwrap();
    let kind = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let body = response.body_mut().read_to_string().unwrap();
    (response.status().as_u16(), kind, body)
}

#[test]
fn roadmap_svg_draws_saved_views_and_queries_for_api_and_sync_tokens() {
    let (url, state) = server(Config {
        auth: AuthMode::Token,
        ..Config::default()
    });
    // Data as a device would have pushed it: two epics, tasks that wait on each other.
    let (epic, view, list_view) = {
        let mut store = state.store();
        let project = store
            .execute(Command::CreateProject {
                project: NewProject {
                    name: "Apollo".into(),
                    ..NewProject::default()
                },
            })
            .unwrap()
            .projects[0]
            .id
            .clone();
        let mut epic_of = |name: &str, target: &str| {
            store
                .execute(Command::CreateEpic {
                    epic: NewEpic {
                        name: name.into(),
                        project_id: Some(project.clone()),
                        target_date: Some(target.into()),
                        ..NewEpic::default()
                    },
                })
                .unwrap()
                .epics[0]
                .id
                .clone()
        };
        let launch = epic_of("Launch & <go>", "2026-12-18");
        epic_of("Docs", "2026-12-04");
        let design = store
            .execute(Command::CreateTask {
                task: NewTask {
                    title: "Design".into(),
                    epic_id: Some(launch.clone()),
                    due_date: Some("2026-11-27".into()),
                    estimate_min: Some(960),
                    ..NewTask::default()
                },
            })
            .unwrap()
            .tasks[0]
            .id
            .clone();
        let build = store
            .execute(Command::CreateTask {
                task: NewTask {
                    title: "Build".into(),
                    epic_id: Some(launch.clone()),
                    due_date: Some("2026-12-11".into()),
                    ..NewTask::default()
                },
            })
            .unwrap()
            .tasks[0]
            .id
            .clone();
        store
            .execute(Command::UpdateTask {
                id: build,
                changes: vec![TaskChange::DependencyIds(vec![design.clone()])],
            })
            .unwrap();
        let mut spec = default_roadmap_spec(Some(launch.clone()));
        let roadmap = spec.roadmap.as_deref_mut().unwrap();
        roadmap.starts.insert(design, "2026-11-16".into());
        let view = store
            .execute(Command::CreateView {
                view: NewView {
                    id: None,
                    name: "Launch plan".into(),
                    spec,
                    rank: None,
                },
            })
            .unwrap()
            .views[0]
            .id
            .clone();
        let list = store
            .execute(Command::CreateView {
                view: NewView {
                    id: None,
                    name: "A list".into(),
                    spec: ViewSpec {
                        roadmap: None,
                        ..default_roadmap_spec(None)
                    },
                    rank: None,
                },
            })
            .unwrap()
            .views[0]
            .id
            .clone();
        (launch, view, list)
    };

    // Tokens: none is refused; api:read, api:write and sync may read it.
    assert_eq!(roadmap_svg(&url, None, "").0, 401);
    assert_eq!(roadmap_svg(&url, Some("tm_wrong"), "").0, 401);
    let read = state.tokens.add("wiki", Scope::ApiRead).unwrap();
    let write = state.tokens.add("bot", Scope::ApiWrite).unwrap();
    let sync = state.tokens.add("laptop", Scope::Sync).unwrap();

    // The roadmap of epics, from the query.
    let (status, kind, svg) = roadmap_svg(&url, Some(&read), "?today=2026-11-21&theme=dark");
    assert_eq!(status, 200, "{svg}");
    assert_eq!(kind, "image/svg+xml; charset=utf-8");
    assert!(svg.starts_with("<svg"), "{svg}");
    assert!(svg.contains("Launch &amp; &lt;go&gt;"), "names are escaped");
    assert!(svg.contains("Docs"));
    assert!(svg.contains("Epics across projects · 2 epics · Nov 21, 2026"));
    assert!(svg.contains("#0e0e10"), "the dark theme's canvas");
    for token in [&write, &sync] {
        assert_eq!(roadmap_svg(&url, Some(token), "?zoom=quarter").0, 200);
    }

    // A saved view: its name, its epic's tasks, its starts.
    let (status, _, svg) = roadmap_svg(&url, Some(&read), &format!("?view={view}&zoom=day"));
    assert_eq!(status, 200, "{svg}");
    assert!(svg.contains("Launch plan"));
    assert!(svg.contains("The tasks of Launch &amp; &lt;go&gt; · 2 tasks"));
    assert!(svg.contains("Design") && svg.contains("Build"));
    assert!(!svg.contains("Docs"), "only the epic's tasks");

    // An epic's timeline from the query; filters that do not go together are refused.
    let (status, _, svg) = roadmap_svg(&url, Some(&read), &format!("?epic={epic}&subtasks=false"));
    assert_eq!(status, 200, "{svg}");
    assert!(svg.contains("Epic timeline · 2 tasks"));
    for (query, expected) in [
        (format!("?view={view}&epic={epic}"), 400),
        (format!("?view={view}&projects=none"), 400),
        (format!("?epic={epic}&projects=none"), 400),
        ("?tags=none".to_owned(), 400),
        ("?zoom=year".to_owned(), 400),
        ("?theme=neon".to_owned(), 400),
        ("?today=tomorrow".to_owned(), 400),
        ("?colour=red".to_owned(), 400),
        ("?completion=ready&projects=none".to_owned(), 400), // nothing scheduled
        (format!("?view={list_view}"), 400),
        ("?view=01ea0000-0000-7000-8000-000000000000".to_owned(), 404),
        ("?epic=01ea0000-0000-7000-8000-000000000000".to_owned(), 404),
    ] {
        let (status, _, body) = roadmap_svg(&url, Some(&read), &query);
        assert_eq!(status, expected, "{query}: {body}");
        assert!(body.contains("\"error\""), "{query}: {body}");
    }
}

/// `GET /roadmap.png`: status, content type, bytes.
fn roadmap_png(url: &str, token: Option<&str>, query: &str) -> (u16, String, Vec<u8>) {
    let mut request = http().get(format!("{url}/roadmap.png{query}"));
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    let mut response = request.call().unwrap();
    let kind = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let body = response.body_mut().read_to_vec().unwrap();
    (response.status().as_u16(), kind, body)
}

/// The `width="…" height="…"` of an SVG's root.
fn svg_size(svg: &str) -> (u32, u32) {
    let attr = |name: &str| {
        let from = svg.find(&format!(" {name}=\"")).unwrap() + name.len() + 3;
        svg[from..svg[from..].find('"').unwrap() + from]
            .parse()
            .unwrap()
    };
    (attr("width"), attr("height"))
}

#[test]
fn roadmap_png_draws_the_svg_at_twice_its_size() {
    let (url, state) = server(Config {
        auth: AuthMode::Token,
        ..Config::default()
    });
    state
        .store()
        .execute(Command::CreateEpic {
            epic: NewEpic {
                name: "Launch".into(),
                target_date: Some("2026-12-18".into()),
                ..NewEpic::default()
            },
        })
        .unwrap();
    let read = state.tokens.add("chat", Scope::ApiRead).unwrap();
    let query = "?today=2026-11-21&theme=light";
    let (_, _, svg) = roadmap_svg(&url, Some(&read), query);
    let (w, h) = svg_size(&svg);

    let (status, kind, png) = roadmap_png(&url, Some(&read), query);
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&png));
    assert_eq!(kind, "image/png");
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    let size = |png: &[u8]| {
        let at = |i: usize| u32::from_be_bytes(png[i..i + 4].try_into().unwrap());
        (at(16), at(20))
    };
    assert_eq!(size(&png), (w * 2, h * 2));
    let (status, _, one) = roadmap_png(&url, Some(&read), &format!("{query}&scale=1"));
    assert_eq!(status, 200);
    assert_eq!(size(&one), (w, h));

    assert_eq!(roadmap_png(&url, None, "").0, 401);
    for bad in ["?scale=4", "?scale=0.5", "?scale=big", "?tags=none"] {
        assert_eq!(roadmap_png(&url, Some(&read), bad).0, 400, "{bad}");
    }
    assert_eq!(
        roadmap_svg(&url, Some(&read), "?scale=2").0,
        400,
        "scale is PNG only"
    );
}

#[test]
fn roadmap_svg_is_open_on_a_server_without_auth() {
    let (url, state) = server(Config::default());
    state
        .store()
        .execute(Command::CreateEpic {
            epic: NewEpic {
                name: "Launch".into(),
                target_date: Some("2026-12-18".into()),
                ..NewEpic::default()
            },
        })
        .unwrap();
    let (status, _, svg) = roadmap_svg(&url, None, "?projects=none&group=none");
    assert_eq!(status, 200, "{svg}");
    assert!(svg.contains("Epics of No project · 1 epic"));
}

#[test]
fn a_caldav_account_moves_to_the_server_and_back_with_its_password() {
    use taskmaster_core::calendar::*;
    let (url, _state) = server(Config::default());
    let client = Client::new(&url, None);
    let a = device();
    let a_id = a.lock().unwrap().device_id().to_owned();
    let account = CaldavCredentials {
        server_url: "https://caldav.icloud.com".into(),
        username: "me@icloud.com".into(),
        password: "abcd-efgh-ijkl-mnop".into(),
        home_url: Some("https://p42-caldav.icloud.com/123/calendars/".into()),
    };
    let incomplete = client.calendar_runner(&RunnerRequest {
        runner: CalendarRunner::Server,
        device_id: a_id.clone(),
        credentials: None,
        caldav: Some(CaldavCredentials {
            password: String::new(),
            ..account.clone()
        }),
        ics_feeds: Vec::new(),
    });
    assert!(incomplete.is_err(), "a CalDAV account needs its password");

    let transfer = client
        .calendar_runner(&RunnerRequest {
            runner: CalendarRunner::Server,
            device_id: a_id.clone(),
            credentials: None,
            caldav: Some(account.clone()),
            ics_feeds: Vec::new(),
        })
        .unwrap();
    assert!(transfer.caldav.is_none() && transfer.credentials.is_none());
    let status = client.calendar_status().unwrap();
    assert!(status.connected);
    assert_eq!(status.runner, CalendarRunner::Server);
    assert_eq!(status.caldav, Some(account.info()));

    let back = client
        .calendar_runner(&RunnerRequest {
            runner: CalendarRunner::ThisDevice,
            device_id: a_id,
            credentials: None,
            caldav: None,
            ics_feeds: Vec::new(),
        })
        .unwrap();
    let returned = back.caldav.expect("the account comes back");
    assert!(returned == account, "with its password and home");
    assert!(back.credentials.is_none());
}

#[test]
fn calendar_status_surfaces_active_lease_and_disconnect_clears_server_runner() {
    use taskmaster_core::calendar::*;
    let (url, state) = server(Config::default());
    let client = Client::new(&url, None);
    let a = device();
    let a_id = a.lock().unwrap().device_id().to_owned();

    // Active desktop lease is surfaced on /calendar/status and cleared on release.
    assert!(client.calendar_status().unwrap().active_device_id.is_none());
    assert!(client.calendar_lease(&a_id, false).unwrap());
    assert_eq!(
        client
            .calendar_status()
            .unwrap()
            .active_device_id
            .as_deref(),
        Some(a_id.as_str())
    );
    assert!(client.calendar_lease(&a_id, true).unwrap());
    assert!(client.calendar_status().unwrap().active_device_id.is_none());

    // Move Google to Server, then disconnect in one step.
    client
        .calendar_runner(&RunnerRequest {
            runner: CalendarRunner::Server,
            device_id: a_id,
            credentials: Some(GoogleCredentials {
                client_id: "cid".into(),
                client_secret: "secret-should-disappear".into(),
                refresh_token: "rt".into(),
            }),
            caldav: None,
            ics_feeds: Vec::new(),
        })
        .unwrap();
    let before = client.calendar_status().unwrap();
    assert_eq!(before.runner, CalendarRunner::Server);
    assert!(before.connected);
    assert!(before.active_device_id.is_none());

    let after = client.calendar_disconnect().unwrap();
    assert_eq!(after.runner, CalendarRunner::ThisDevice);
    assert!(!after.connected);
    assert!(after.sources.is_empty());
    let file = std::fs::read_to_string(state.config.data_dir.join("calendar.json")).unwrap();
    assert!(!file.contains("secret-should-disappear"), "{file}");
}

#[test]
fn outbound_private_ics_feed_serves_valid_ical_honors_etag_privacy_and_revocation() {
    use taskmaster_core::calendar::*;
    let (url, state) = server(Config {
        auth: AuthMode::Token,
        public_url: Some("https://tasks.example.org".into()),
        ..Config::default()
    });
    let sync_token = state.tokens.add("laptop", Scope::Sync).unwrap();
    let client = Client::new(&url, Some(sync_token));

    // Seed a task + time block + skipped task on the server store.
    let now = now_ms();
    let today = utc_date(now);
    {
        let mut store = state.store();
        let t = store
            .execute(Command::CreateTask {
                task: NewTask {
                    title: "Board presentation".into(),
                    today_on: Some(today.clone()),
                    due_date: Some(today.clone()),
                    ..NewTask::default()
                },
            })
            .unwrap()
            .tasks
            .remove(0);
        store
            .execute(Command::CreateTimeBlock {
                block: NewTimeBlock {
                    id: None,
                    task_id: t.id,
                    start_at: now,
                    end_at: now + 3_600_000,
                    outcome: None,
                },
            })
            .unwrap();
        let skipped = store
            .execute(Command::CreateTask {
                task: NewTask {
                    title: "Hidden draft".into(),
                    today_on: Some(today),
                    ..NewTask::default()
                },
            })
            .unwrap()
            .tasks
            .remove(0);
        store
            .execute(Command::UpdateTask {
                id: skipped.id,
                changes: vec![TaskChange::PlanSkipCalendar(true)],
            })
            .unwrap();
    }

    // Create a normal feed link and a private-titles feed link.
    let issued = client
        .create_calendar_feed(&NewCalendarFeedLink {
            label: "Proton".into(),
            private_titles: false,
        })
        .unwrap();
    assert!(issued.token.starts_with("tmc_"));
    assert_eq!(
        issued.url.as_deref(),
        Some(
            format!(
                "https://tasks.example.org/calendar/feed/{}.ics",
                issued.token
            )
            .as_str()
        )
    );
    let redacted = client
        .create_calendar_feed(&NewCalendarFeedLink {
            label: "Work Outlook".into(),
            private_titles: true,
        })
        .unwrap();
    assert_eq!(client.calendar_feeds().unwrap().len(), 2);

    // Fetch unauthenticated with path token -> valid RFC 5545 + ETag -> 304 on repeat.
    let http: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .into();
    let feed_url = format!("{url}/calendar/feed/{}.ics", issued.token);
    let mut resp = http.get(&feed_url).call().unwrap();
    assert_eq!(resp.status().as_u16(), 200);
    assert!(
        resp.headers()
            .get("content-type")
            .unwrap()
            .to_str()
            .unwrap()
            .contains("text/calendar")
    );
    let etag = resp
        .headers()
        .get("etag")
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    let body = resp.body_mut().read_to_string().unwrap();
    let parsed = taskmaster_client::ical::parse(&body).unwrap();
    let events = taskmaster_client::ical::events(&parsed);
    let titles: Vec<&str> = events.iter().filter_map(|e| e.summary.as_deref()).collect();
    assert!(titles.contains(&"Board presentation"), "{titles:?}");
    assert!(!titles.contains(&"Hidden draft"), "{titles:?}");

    let not_mod = http
        .get(&feed_url)
        .header("if-none-match", &etag)
        .call()
        .unwrap();
    assert_eq!(not_mod.status().as_u16(), 304);

    // Private-titles link hides task titles.
    let priv_body = http
        .get(&format!("{url}/calendar/feed/{}.ics", redacted.token))
        .call()
        .unwrap()
        .body_mut()
        .read_to_string()
        .unwrap();
    assert!(!priv_body.contains("Board presentation"), "{priv_body}");
    assert!(priv_body.contains("SUMMARY:Focus block"), "{priv_body}");

    // Revoking immediately returns 404.
    client.revoke_calendar_feed(&issued.link.id).unwrap();
    let gone = http.get(&feed_url).call().unwrap();
    assert_eq!(gone.status().as_u16(), 404);
}

#[test]
fn server_subscribes_updates_and_removes_inbound_ics_feeds() {
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use taskmaster_core::calendar::*;

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let now = now_ms();
    let today = utc_date(now);
    let date_compact = today.replace('-', "");
    let ics = format!(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Team Holidays\r\n\
         BEGIN:VEVENT\r\nUID:hol-1\r\nDTSTART;VALUE=DATE:{date_compact}\r\n\
         TRANSP:TRANSPARENT\r\nSUMMARY:Company Day\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
    );
    let feed_server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                break;
            }
        }
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/calendar\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ics}",
            ics.len()
        );
        let _ = stream.write_all(resp.as_bytes());
    });

    let (url, _state) = server(Config::default());
    let client = Client::new(&url, None);
    let status = client
        .calendar_add_ics(&IcsFeedInput {
            url: format!("http://127.0.0.1:{port}/holidays.ics"),
            name: String::new(),
            color: Some("#2f9e44".into()),
        })
        .unwrap();
    feed_server.join().unwrap();
    assert_eq!(status.ics_feeds.len(), 1);
    assert_eq!(status.ics_feeds[0].name, "Team Holidays");
    let feed_id = status.ics_feeds[0].id.clone();

    let events = client
        .calendar_events(&EventRange {
            from: now - 86_400_000,
            to: now + 2 * 86_400_000,
            from_date: today.clone(),
            to_date: utc_date(now + 2 * 86_400_000),
        })
        .unwrap();
    assert!(events.iter().any(|e| e.title == "Company Day"));

    let updated = client
        .calendar_update_ics(
            &feed_id,
            &IcsFeedUpdate {
                name: Some("Holidays".into()),
                color: None,
                shown: Some(false),
            },
        )
        .unwrap();
    assert_eq!(updated.ics_feeds[0].name, "Holidays");
    assert!(!updated.ics_feeds[0].shown);

    let removed = client.calendar_remove_ics(&feed_id).unwrap();
    assert!(removed.ics_feeds.is_empty());
}
