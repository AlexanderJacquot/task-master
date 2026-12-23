//! Desktop shell. Commands here are thin wrappers over `taskmaster_core`; the IPC surface
//! stays small (plan, section 5): new features add `Command` variants, not endpoints.

use std::path::PathBuf;
use std::sync::Mutex;

mod agents;
mod backups;
mod calendar_sync;
mod config;
mod google;
mod image_size;
mod jira_sync;
mod keychain;
mod live;
mod relaunch;
mod scribe;
mod server_sync;

use backups::BackupStatus;
use config::{AppConfig, ConfigView, RemoteInput, RemoteView};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use taskmaster_core::{
    Activity, Capture, Changed, Changes, Command, ExportFile, Id, ImportSummary, RenderedImage,
    RoadmapImage, Snapshot, Space, Spaces, SpacesHistory, Store, clean_file_name, mime_for,
};
use tauri::http::{HeaderValue, Request, Response, StatusCode, header};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_opener::OpenerExt;
use tauri_specta::{Builder, Event, collect_commands, collect_events};

/// Path of the generated TypeScript bindings, relative to this crate.
#[cfg(any(debug_assertions, test))]
const BINDINGS_PATH: &str = "../src/bindings.ts";

const DB_FILE: &str = "task-master.sqlite";
const CONFIG_FILE: &str = "config.json";

/// Label of the small always-on-top window opened by the quick-capture hotkey
/// (`tauri.conf.json`). It loads the same UI, which renders only the capture box there.
const CAPTURE_WINDOW: &str = "capture";
const MAIN_WINDOW: &str = "main";

/// `Ctrl+Shift+Space` (plan section 6).
fn capture_shortcut() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space)
}

/// Sent to the capture window each time it is shown, so it clears and focuses its input.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, Event)]
pub struct CaptureOpened;

struct AppState {
    /// The personal space: today's database.
    store: Mutex<Store>,
    /// The team space, while this device is on a team (ADR 033). Locked after `store`.
    team: Mutex<Option<Store>>,
    /// Undo across both spaces. Locked before `store`.
    history: Mutex<SpacesHistory>,
    /// The folder holding the database and `backups/`.
    data_dir: PathBuf,
    /// The database file (the MCP server of agent sessions opens it too).
    db_path: PathBuf,
    agents: agents::AgentRunner,
    /// Meeting recordings on this device (ADR 025, M19).
    scribe: scribe::ScribeRuntime,
    config_path: PathBuf,
    config: Mutex<AppConfig>,
    backup: Mutex<BackupStatus>,
    calendar: calendar_sync::CalendarRuntime,
    jira: jira_sync::JiraRuntime,
    /// The personal space's connection and the team's (ADR 055).
    sync: server_sync::SyncRuntime,
    team_sync: server_sync::SyncRuntime,
    live: live::LiveRuntime,
}

/// Error returned to the UI by every command.
#[derive(Debug, Serialize, specta::Type)]
pub struct CommandError {
    /// `invalid`, `not_found` or `internal`.
    pub kind: String,
    pub message: String,
}

impl From<taskmaster_core::Error> for CommandError {
    fn from(err: taskmaster_core::Error) -> Self {
        Self {
            kind: err.kind().to_owned(),
            message: err.to_string(),
        }
    }
}

/// Emitted after every committed batch, whoever wrote it.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, Event)]
pub struct StoreChanged(pub Changed);

type CommandResult<T> = Result<T, CommandError>;

fn with_store<T>(
    state: &AppState,
    f: impl FnOnce(&mut Store) -> taskmaster_core::Result<T>,
) -> CommandResult<T> {
    let mut store = lock(&state.store);
    f(&mut store).map_err(Into::into)
}

/// Runs `f` over both spaces (ADR 033), locking history, then the personal store, then the
/// team's: the one order every caller keeps.
fn with_spaces<T>(
    state: &AppState,
    f: impl FnOnce(
        &mut Spaces<&mut Store, &mut Store, &mut SpacesHistory>,
    ) -> taskmaster_core::Result<T>,
) -> CommandResult<T> {
    let mut history = lock(&state.history);
    let mut store = lock(&state.store);
    let mut team = lock(&state.team);
    let mut spaces = Spaces::borrowed(&mut store, team.as_mut(), &mut history);
    f(&mut spaces).map_err(Into::into)
}

/// Runs `f` on the store holding attachment `id`: the personal space's, else the team's.
fn with_attachment_store<T>(
    state: &AppState,
    id: &str,
    f: impl Fn(&Store) -> taskmaster_core::Result<T>,
) -> CommandResult<T> {
    let personal = with_store_ref(state, |s| {
        s.attachment(id)?;
        f(s)
    });
    if personal.is_ok() {
        return personal;
    }
    let team = lock(&state.team);
    match team.as_ref() {
        Some(t) if t.attachment(id).is_ok() => f(t).map_err(Into::into),
        _ => personal,
    }
}

/// Locks a space or its history even when an earlier command panicked while holding it.
/// A panic inside a write rolls its SQLite transaction back, and the store's per-call flags
/// (`linked`, `revive`) are taken when its write starts, so what it holds is still
/// consistent: refusing every later command ("lock poisoned") until a restart would only
/// turn one bad input into a dead app.
fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn internal(message: impl Into<String>) -> CommandError {
    CommandError {
        kind: "internal".into(),
        message: message.into(),
    }
}

fn invalid(message: impl Into<String>) -> CommandError {
    CommandError {
        kind: "invalid".into(),
        message: message.into(),
    }
}

#[tauri::command]
#[specta::specta]
fn ping() -> String {
    taskmaster_core::ping()
}

/// Every live entity, to hydrate the UI store.
#[tauri::command]
#[specta::specta]
fn snapshot(state: State<'_, AppState>) -> CommandResult<Snapshot> {
    with_spaces(&state, |s| s.snapshot())
}

/// The team space's live entities (ADR 033); `null` when the server runs no team.
#[tauri::command]
#[specta::specta]
fn team_snapshot(state: State<'_, AppState>) -> CommandResult<Option<Snapshot>> {
    with_spaces(&state, |s| s.team_snapshot())
}

/// Runs the commands atomically as one undoable batch. `space` names where rows without a
/// container go (ADR 033); everything else follows the rows it names.
#[tauri::command]
#[specta::specta]
fn execute(
    state: State<'_, AppState>,
    commands: Vec<Command>,
    space: Option<Space>,
) -> CommandResult<Changes> {
    with_spaces(&state, |s| s.execute(commands, space))
}

/// What teammates did for this member since op `after` (mentions, assignments), newest
/// first (ADR 033). Empty without a team.
#[tauri::command]
#[specta::specta]
fn team_notices(
    state: State<'_, AppState>,
    after: i64,
    limit: u32,
) -> CommandResult<Vec<taskmaster_core::Notice>> {
    let team = lock(&state.team);
    match team.as_ref() {
        Some(store) => store.notices(after, limit).map_err(Into::into),
        None => Ok(Vec::new()),
    }
}

/// Moves a personal project to the team space (ADR 033), as one undoable action.
#[tauri::command]
#[specta::specta]
fn share_project(state: State<'_, AppState>, project_id: Id) -> CommandResult<Changes> {
    with_spaces(&state, |s| s.share_project(&project_id))
}

/// Moves a personal board to the team space (ADR 043), with the projects of its cards the
/// user chose.
#[tauri::command]
#[specta::specta]
fn share_board(
    state: State<'_, AppState>,
    board_id: Id,
    project_ids: Vec<Id>,
) -> CommandResult<Changes> {
    with_spaces(&state, |s| s.share_board(&board_id, &project_ids))
}

#[tauri::command]
#[specta::specta]
fn undo(state: State<'_, AppState>) -> CommandResult<Option<Changes>> {
    with_spaces(&state, |s| s.undo())
}

#[tauri::command]
#[specta::specta]
fn redo(state: State<'_, AppState>) -> CommandResult<Option<Changes>> {
    with_spaces(&state, |s| s.redo())
}

/// Live task ids matching every word of `text`, best first.
#[tauri::command]
#[specta::specta]
fn search(state: State<'_, AppState>, text: String, limit: u32) -> CommandResult<Vec<Id>> {
    with_spaces(&state, |s| s.search(&text, limit))
}

/// A meeting's transcript, in time order (Scribe; not part of the snapshot).
#[tauri::command]
#[specta::specta]
fn meeting_transcript(
    state: State<'_, AppState>,
    meeting_id: Id,
) -> CommandResult<Vec<taskmaster_core::TranscriptSegment>> {
    with_store(&state, |s| s.transcript(&meeting_id))
}

/// Transcript lines of live meetings matching every word of `text`, best first.
#[tauri::command]
#[specta::specta]
fn search_transcripts(
    state: State<'_, AppState>,
    text: String,
    limit: u32,
) -> CommandResult<Vec<taskmaster_core::TranscriptHit>> {
    with_store(&state, |s| s.search_transcripts(&text, limit))
}

/// Live notes matching every word of `text` in their title or body, best first (ADR 032).
#[tauri::command]
#[specta::specta]
fn search_notes(
    state: State<'_, AppState>,
    text: String,
    limit: u32,
) -> CommandResult<Vec<taskmaster_core::NoteHit>> {
    with_spaces(&state, |s| s.search_notes(&text, limit))
}

/// Live boards matching every word of `text`, by title, then by an element's text (ADR 043).
#[tauri::command]
#[specta::specta]
fn search_boards(
    state: State<'_, AppState>,
    text: String,
    limit: u32,
) -> CommandResult<Vec<taskmaster_core::BoardHit>> {
    with_spaces(&state, |s| s.search_boards(&text, limit))
}

/// Everything on a board (ADR 043; not part of the snapshot).
#[tauri::command]
#[specta::specta]
fn board_elements(
    state: State<'_, AppState>,
    board_id: Id,
) -> CommandResult<taskmaster_core::BoardContent> {
    with_spaces(&state, |s| s.board_elements(&board_id))
}

/// The live boards with a card of a task or a note (ADR 043).
#[tauri::command]
#[specta::specta]
fn boards_showing(
    state: State<'_, AppState>,
    ref_id: Id,
) -> CommandResult<Vec<taskmaster_core::BoardCard>> {
    with_spaces(&state, |s| s.boards_showing(&ref_id))
}

/// What changed on a board since `after_seq`, the `head` of an earlier read (deleted
/// elements and comments included).
#[tauri::command]
#[specta::specta]
fn board_changes(
    state: State<'_, AppState>,
    board_id: Id,
    after_seq: i64,
) -> CommandResult<taskmaster_core::BoardContent> {
    with_spaces(&state, |s| s.board_changes(&board_id, after_seq))
}

/// A task's change history, newest first (read from the ops log).
#[tauri::command]
#[specta::specta]
fn task_activity(
    state: State<'_, AppState>,
    task_id: Id,
    limit: u32,
) -> CommandResult<Vec<Activity>> {
    with_spaces(&state, |s| s.task_activity(&task_id, limit))
}

/// Parses a quick-capture line and matches its names (read-only: saving goes through
/// `execute`). `today` is the user's local date, for relative due dates.
#[tauri::command]
#[specta::specta]
fn parse_capture(
    state: State<'_, AppState>,
    text: String,
    today: String,
) -> CommandResult<Capture> {
    with_store(&state, |s| s.parse_capture(&text, &today))
}

// ---------------------------------------------------------------------------------------
// Attachments (ADR 011): content goes in by hash here, then a `create_attachment` command
// through `execute` records it on a task. The UI reads files through the `tm:` protocol.

/// A file stored in the attachment folder, ready to be attached with `create_attachment`.
#[derive(Debug, Serialize, specta::Type)]
pub struct StoredUpload {
    pub hash: String,
    pub size: i64,
    /// Cleaned file name.
    pub name: String,
    pub mime: String,
    /// Of an image whose header says so.
    pub width: Option<u32>,
    pub height: Option<u32>,
}

fn files_dir(state: &AppState) -> CommandResult<taskmaster_core::FileStore> {
    with_store_ref(state, |s| s.files().cloned())
}

fn with_store_ref<T>(
    state: &AppState,
    f: impl FnOnce(&Store) -> taskmaster_core::Result<T>,
) -> CommandResult<T> {
    let store = lock(&state.store);
    f(&store).map_err(Into::into)
}

/// Stores a file from disk (picked in a dialog or dropped on the window). The store lock
/// is not held while copying.
#[tauri::command]
#[specta::specta]
fn store_file(state: State<'_, AppState>, path: String) -> CommandResult<StoredUpload> {
    let files = files_dir(&state)?;
    let stored = files.put_file(&path)?;
    let name = clean_file_name(
        &std::path::Path::new(&path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
    );
    let (width, height) = image_size::of_file(std::path::Path::new(&path)).unzip();
    Ok(StoredUpload {
        hash: stored.hash,
        size: stored.size,
        mime: mime_for(&name).to_owned(),
        name,
        width,
        height,
    })
}

/// Stores pasted content (base64), e.g. a screenshot from the clipboard. `mime` is what
/// the clipboard reported; empty means unknown.
#[tauri::command]
#[specta::specta]
fn store_data(
    state: State<'_, AppState>,
    name: String,
    mime: String,
    base64: String,
) -> CommandResult<StoredUpload> {
    if base64.len() as i64 > taskmaster_core::MAX_ATTACHMENT_BYTES / 3 * 4 + 4 {
        return Err(invalid(format!(
            "attachments are limited to {} MB",
            taskmaster_core::MAX_ATTACHMENT_BYTES / 1_048_576
        )));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64.as_bytes())
        .map_err(|e| invalid(format!("the pasted data is not valid base64: {e}")))?;
    let files = files_dir(&state)?;
    let stored = files.put_bytes(&bytes)?;
    let name = clean_file_name(&name);
    let mime = if mime.contains('/') {
        mime
    } else {
        mime_for(&name).to_owned()
    };
    let (width, height) = image_size::of_bytes(&bytes).unzip();
    Ok(StoredUpload {
        hash: stored.hash,
        size: stored.size,
        name,
        mime,
        width,
        height,
    })
}

/// A copy of the attachment under its own name in a temporary folder, so other apps
/// recognize the type and edits there never touch the stored content.
fn named_copy(state: &AppState, id: &str) -> CommandResult<PathBuf> {
    let (source, name) = with_attachment_store(state, id, |s| {
        Ok((s.attachment_path(id)?, s.attachment(id)?.name))
    })?;
    let dir = std::env::temp_dir().join("task-master").join(id);
    std::fs::create_dir_all(&dir).map_err(|e| internal(e.to_string()))?;
    let target = dir.join(clean_file_name(&name));
    std::fs::copy(&source, &target).map_err(|e| internal(format!("cannot copy: {e}")))?;
    Ok(target)
}

/// File types the system would run rather than show: programs, scripts, installers and
/// shortcuts. An attachment's name and content can come from a teammate, an import or an
/// agent, and the copy opened carries no "downloaded" mark, so a click would run it.
const RUNS_CODE: &[&str] = &[
    "app",
    "appimage",
    "apk",
    "applescript",
    "bat",
    "cmd",
    "com",
    "command",
    "cpl",
    "deb",
    "desktop",
    "dmg",
    "exe",
    "gadget",
    "hta",
    "inf",
    "ins",
    "isp",
    "jar",
    "js",
    "jse",
    "ksh",
    "lnk",
    "mpkg",
    "msc",
    "msi",
    "msix",
    "msp",
    "pif",
    "pkg",
    "ps1",
    "psm1",
    "reg",
    "rpm",
    "run",
    "scf",
    "scr",
    "sct",
    "sh",
    "shb",
    "terminal",
    "tool",
    "url",
    "vb",
    "vbe",
    "vbs",
    "workflow",
    "ws",
    "wsc",
    "wsf",
    "wsh",
];

/// Whether opening a file of this name would run code (see [`RUNS_CODE`]).
fn runs_code(name: &str) -> bool {
    let name = name.trim_end_matches(['.', ' ']);
    name.rsplit_once('.')
        .is_some_and(|(_, ext)| RUNS_CODE.contains(&ext.to_ascii_lowercase().as_str()))
}

/// Opens the attachment with the system's default app for its type. Programs and scripts
/// are refused: they can still be saved and checked first.
#[tauri::command]
#[specta::specta]
fn open_attachment(app: AppHandle, state: State<'_, AppState>, id: Id) -> CommandResult<()> {
    let name = with_attachment_store(&state, &id, |s| Ok(s.attachment(&id)?.name))?;
    if runs_code(&name) {
        return Err(invalid(format!(
            "{name} is a program or script: task-master does not open those. Save it and \
             check it before you run it."
        )));
    }
    let path = named_copy(&state, &id)?;
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| internal(format!("cannot open the file: {e}")))
}

/// Opens a link from a task description in the default browser or mail app. Only
/// `http`, `https` and `mailto` links: the description is user text, not trusted code.
#[tauri::command]
#[specta::specta]
fn open_url(app: AppHandle, url: String) -> CommandResult<()> {
    let parsed = url::Url::parse(&url).map_err(|e| invalid(format!("not a link: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https" | "mailto") {
        return Err(invalid(format!(
            "{}: links are not opened",
            parsed.scheme()
        )));
    }
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|e| internal(format!("cannot open the link: {e}")))
}

/// Saves a copy of the attachment to `path` (chosen in a save dialog).
#[tauri::command]
#[specta::specta]
fn save_attachment(state: State<'_, AppState>, id: Id, path: String) -> CommandResult<()> {
    let source = with_attachment_store(&state, &id, |s| s.attachment_path(&id))?;
    std::fs::copy(&source, &path)
        .map(|_| ())
        .map_err(|e| internal(format!("cannot write {path}: {e}")))
}

// ---------------------------------------------------------------------------------------
// Roadmap images (ADR 034): the core draws the SVG, the UI rasterizes PNG and copies it.

/// Draws a roadmap as SVG from the rows the Roadmap page shows (read-only).
#[tauri::command]
#[specta::specta]
fn roadmap_svg(image: RoadmapImage) -> CommandResult<RenderedImage> {
    Ok(taskmaster_core::render_roadmap(&image)?)
}

/// Exported images are at most this large (a PNG twice the size of a wide roadmap).
const MAX_IMAGE_BYTES: usize = 64 * 1_048_576;

/// Writes an exported image where the user chose in the save dialog: an `.svg` (text) or a
/// `.png` (base64 bytes, rasterized by the UI). Other names are refused.
#[tauri::command]
#[specta::specta]
fn save_image(path: String, data: String) -> CommandResult<()> {
    let lower = path.to_ascii_lowercase();
    let bytes = if lower.ends_with(".svg") {
        data.into_bytes()
    } else if lower.ends_with(".png") {
        if data.len() > MAX_IMAGE_BYTES / 3 * 4 + 4 {
            return Err(invalid("the image is too large"));
        }
        base64::engine::general_purpose::STANDARD
            .decode(data.as_bytes())
            .map_err(|e| invalid(format!("the image is not valid base64: {e}")))?
    } else {
        return Err(invalid("an image is saved as .png or .svg"));
    };
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(invalid("the image is too large"));
    }
    std::fs::write(&path, bytes).map_err(|e| internal(format!("cannot write {path}: {e}")))
}

/// Serves attachment content to the UI: `tm://localhost/<attachment id>` (on Windows
/// `http://tm.localhost/<id>`). Only ids of attachments resolve, never paths. Meeting
/// audio is `meeting-audio/<meeting id>/<track>` (ADR 025).
fn serve_attachment(app: &AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let empty = |status: StatusCode| {
        Response::builder()
            .status(status)
            .body(Vec::new())
            .unwrap_or_default()
    };
    // `convertFileSrc` percent-encodes the path, so `meeting-audio/<id>/mic` arrives as
    // `meeting-audio%2F<id>%2Fmic`; wry passes it on encoded.
    let Some(path) = percent_decode(request.uri().path()) else {
        return empty(StatusCode::NOT_FOUND);
    };
    let id = path.trim_start_matches('/');
    if let Some(rest) = id.strip_prefix("meeting-audio/") {
        return scribe::serve(app, request, rest);
    }
    let Some(state) = app.try_state::<AppState>() else {
        return empty(StatusCode::SERVICE_UNAVAILABLE);
    };
    if let Some(hash) = id.strip_prefix("member-picture/") {
        return serve_member_picture(&state, hash);
    }
    let found = with_attachment_store(&state, id, |s| {
        Ok((s.attachment(id)?, s.attachment_path(id)?))
    });
    let Ok((attachment, path)) = found else {
        return empty(StatusCode::NOT_FOUND);
    };
    let Ok(body) = std::fs::read(&path) else {
        return empty(StatusCode::NOT_FOUND);
    };
    let mut response = Response::builder()
        .status(StatusCode::OK)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        // An id always names the same content.
        .header(header::CACHE_CONTROL, "max-age=31536000, immutable")
        .header(header::VARY, "Origin");
    // The app's page may read its images back from a canvas, to export a board (ADR 043).
    let origin = request.headers().get(header::ORIGIN);
    if let Some(origin) = origin.filter(|o| attachment.mime.starts_with("image/") && is_app(o)) {
        response = response.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
    }
    response
        .header(header::CONTENT_TYPE, attachment.mime)
        .body(body)
        .unwrap_or_else(|_| empty(StatusCode::INTERNAL_SERVER_ERROR))
}

/// A team member's picture (ADR 047): `tm://localhost/member-picture/<hash>`. Only a hash
/// a live member of the team space names resolves; 404 until its file has arrived.
fn serve_member_picture(state: &AppState, hash: &str) -> Response<Vec<u8>> {
    let empty = |status: StatusCode| {
        Response::builder()
            .status(status)
            .body(Vec::new())
            .unwrap_or_default()
    };
    let path = lock(&state.team)
        .as_ref()
        .map(|t| t.member_picture_path(hash));
    let Some(Ok(path)) = path else {
        return empty(StatusCode::NOT_FOUND);
    };
    let Ok(body) = std::fs::read(&path) else {
        return empty(StatusCode::NOT_FOUND);
    };
    let Some(mime) = taskmaster_core::image_mime(&body) else {
        return empty(StatusCode::NOT_FOUND);
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        // A hash always names the same content.
        .header(header::CACHE_CONTROL, "max-age=31536000, immutable")
        .header(header::CONTENT_TYPE, mime)
        .body(body)
        .unwrap_or_else(|_| empty(StatusCode::INTERNAL_SERVER_ERROR))
}

/// Whether a request's origin is the app's own page (on Windows `http(s)://tauri.localhost`).
fn is_app(origin: &HeaderValue) -> bool {
    let own: &[&[u8]] = &[
        b"tauri://localhost",
        b"http://tauri.localhost",
        b"https://tauri.localhost",
    ];
    let dev: &[u8] = b"http://localhost:1420";
    own.contains(&origin.as_bytes()) || (cfg!(debug_assertions) && origin.as_bytes() == dev)
}

/// Decodes `%XX` escapes in a URL path. `None` for a malformed escape or a path that is
/// not UTF-8 once decoded.
fn percent_decode(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes.get(i + 1..i + 3)?;
            if !hex.iter().all(u8::is_ascii_hexdigit) {
                return None;
            }
            out.push(u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

// ---------------------------------------------------------------------------------------
// Settings: data folder, backups, export and import

fn config_view(state: &AppState) -> CommandResult<ConfigView> {
    let config = state
        .config
        .lock()
        .map_err(|_| internal("config lock poisoned"))?;
    Ok(ConfigView {
        data_dir: state.data_dir.display().to_string(),
        custom_data_dir: config.data_dir.is_some(),
        remote: config.remote.as_ref().map(RemoteView::from),
        schedule: config.schedule,
        managed_by: std::env::current_exe()
            .ok()
            .and_then(|exe| config::managed_by(&exe)),
    })
}

/// Where the data lives and the remote backup settings (without the secret).
#[tauri::command]
#[specta::specta]
fn get_config(state: State<'_, AppState>) -> CommandResult<ConfigView> {
    config_view(&state)
}

/// Saves how often backups and sync rounds run; they apply right away.
#[tauri::command]
#[specta::specta]
fn set_schedule(
    state: State<'_, AppState>,
    schedule: config::Schedule,
) -> CommandResult<ConfigView> {
    let schedule = schedule.validated().map_err(invalid)?;
    {
        let mut config = state
            .config
            .lock()
            .map_err(|_| internal("config lock poisoned"))?;
        config.schedule = schedule;
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    }
    // Wakes the sync loops so they re-read their interval.
    server_sync::kick(&state);
    config_view(&state)
}

/// Saves the remote backup settings. An empty secret keeps the stored one.
#[tauri::command]
#[specta::specta]
fn set_remote_backup(state: State<'_, AppState>, input: RemoteInput) -> CommandResult<ConfigView> {
    {
        let mut config = state
            .config
            .lock()
            .map_err(|_| internal("config lock poisoned"))?;
        let remote = input.into_remote(config.remote.as_ref());
        config.remote = Some(remote);
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    }
    config_view(&state)
}

/// Writes a small probe object with these settings, without saving them.
#[tauri::command]
#[specta::specta]
fn test_remote_backup(state: State<'_, AppState>, input: RemoteInput) -> CommandResult<()> {
    let (remote, device_id) = {
        let config = state
            .config
            .lock()
            .map_err(|_| internal("config lock poisoned"))?;
        let store = lock(&state.store);
        (
            input.into_remote(config.remote.as_ref()),
            store.device_id().to_owned(),
        )
    };
    backups::test_remote(&remote, &device_id).map_err(invalid)
}

#[tauri::command]
#[specta::specta]
fn backup_status(state: State<'_, AppState>) -> CommandResult<BackupStatus> {
    Ok(state
        .backup
        .lock()
        .map_err(|_| internal("backup lock poisoned"))?
        .clone())
}

/// Runs a backup cycle now (today's backup if missing) and uploads the newest backup.
#[tauri::command]
#[specta::specta]
fn backup_now(state: State<'_, AppState>) -> CommandResult<BackupStatus> {
    backup_cycle(&state, true);
    backup_status(state)
}

/// One cycle: local daily backup, then (if enabled) upload of the newest one. The store
/// lock is released before the network call.
fn backup_cycle(state: &AppState, force_upload: bool) {
    let (newest, device_id, files) = {
        let store = lock(&state.store);
        let Ok(mut status) = state.backup.lock() else {
            return;
        };
        let newest = backups::local_cycle(&store, &state.data_dir, &mut status);
        (
            newest,
            store.device_id().to_owned(),
            store.files().ok().cloned(),
        )
    };
    let remote = state
        .config
        .lock()
        .ok()
        .and_then(|c| c.remote.clone())
        .filter(|r| r.enabled);
    if let (Some(remote), Some(file)) = (remote, newest) {
        let mut status = state.backup.lock().map(|s| s.clone()).unwrap_or_default();
        backups::upload(&remote, &device_id, &file, &mut status, force_upload);
        if let (Some(files), None) = (&files, &status.remote_error) {
            let dir = backups::backup_dir(&state.data_dir);
            backups::upload_files(&remote, files, &dir, &mut status);
        }
        if let Ok(mut shared) = state.backup.lock() {
            *shared = status;
        }
    }
}

/// The attachment folder that goes with an export file: `tasks.json` → `tasks-attachments/`.
fn export_files_dir(path: &str) -> PathBuf {
    let path = std::path::Path::new(path);
    let stem = path
        .file_stem()
        .map_or_else(|| "export".into(), |s| s.to_string_lossy());
    path.with_file_name(format!("{stem}-attachments"))
}

/// Writes every user table to a JSON file, and the attachment files to a folder beside it.
#[tauri::command]
#[specta::specta]
fn export_to(state: State<'_, AppState>, path: String) -> CommandResult<()> {
    let file = with_store(&state, |s| s.export())?;
    let text = serde_json::to_string_pretty(&file).map_err(|e| internal(e.to_string()))?;
    std::fs::write(&path, text).map_err(|e| internal(format!("cannot write {path}: {e}")))?;
    let has_files = file
        .tables
        .get("attachments")
        .and_then(|t| t.as_array())
        .is_some_and(|rows| !rows.is_empty());
    if has_files {
        with_store(&state, |s| s.export_files_to(export_files_dir(&path)))?;
    }
    Ok(())
}

/// Replaces all data with an export file, after saving a backup of the current data.
#[tauri::command]
#[specta::specta]
fn import_from(state: State<'_, AppState>, path: String) -> CommandResult<ImportSummary> {
    let text =
        std::fs::read_to_string(&path).map_err(|e| invalid(format!("cannot read {path}: {e}")))?;
    let file: ExportFile = serde_json::from_str(&text)
        .map_err(|e| invalid(format!("not a task-master export file: {e}")))?;
    let backup = backups::backup_dir(&state.data_dir)
        .join(format!("pre-import-{}.sqlite", taskmaster_core::now_ms()));
    let files_dir = export_files_dir(&path);
    with_store(&state, |s| {
        s.backup_to(&backup)?;
        if files_dir.is_dir() {
            s.import_files_from(&files_dir)?;
        }
        s.import(&file)
    })
}

/// Moves the data to `path` (or back to the OS default when `None`) and restarts. An
/// existing database there is used as is; otherwise the current one is copied over.
#[tauri::command]
#[specta::specta]
fn set_data_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    path: Option<String>,
) -> CommandResult<()> {
    let target_dir = match &path {
        Some(p) => PathBuf::from(p),
        None => default_data_dir(&app).map_err(|e| internal(e.to_string()))?,
    };
    if target_dir == state.data_dir {
        return Ok(());
    }
    let target = target_dir.join(DB_FILE);
    if !target.exists() {
        with_store(&state, |s| s.backup_to(&target))?;
    }
    {
        let mut config = state
            .config
            .lock()
            .map_err(|_| internal("config lock poisoned"))?;
        config.data_dir = path.map(PathBuf::from);
        config
            .save(&state.config_path)
            .map_err(|e| internal(format!("cannot save settings: {e}")))?;
    }
    relaunch::restart(&app);
    Ok(())
}

fn default_data_dir(app: &AppHandle) -> tauri::Result<PathBuf> {
    app.path().app_data_dir()
}

/// Logical size of the capture window when it opens (as in `tauri.conf.json`). Shift+Enter
/// there grows it into a task editor (`CaptureWindow.tsx`), so each opening starts small.
/// The height just holds the box: the preview sits beside the pickers and the "Create …?"
/// question takes the footer's line (`CaptureBox.tsx`); the pickers' lists open beside
/// their pills so as not to need more.
const CAPTURE_SIZE: (f64, f64) = (660.0, 220.0);

/// Top-left (physical pixels) that centres a window of `size` in `work_area`, given as
/// `(x, y, width, height)`.
fn centered_in(work_area: (i32, i32, u32, u32), size: (u32, u32)) -> (i32, i32) {
    let (x, y, width, height) = work_area;
    (
        x + (width as i32 - size.0 as i32) / 2,
        y + (height as i32 - size.1 as i32) / 2,
    )
}

/// Centres the capture window on the screen the pointer is on. Tauri's `center()` is
/// `NSWindow.center` on macOS, which Apple defines as slightly above the middle (so the
/// box sat high), and on the screen the window was last on rather than the one in use.
/// Falls back to `center()` when the pointer or its screen can't be read.
fn center_capture(app: &AppHandle, window: &tauri::WebviewWindow) {
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten());
    let Some(monitor) = monitor else {
        let _ = window.center();
        return;
    };
    let scale = monitor.scale_factor();
    let size = (
        (CAPTURE_SIZE.0 * scale).round() as u32,
        (CAPTURE_SIZE.1 * scale).round() as u32,
    );
    let area = monitor.work_area();
    let (x, y) = centered_in(
        (
            area.position.x,
            area.position.y,
            area.size.width,
            area.size.height,
        ),
        size,
    );
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
}

fn show_capture(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(CAPTURE_WINDOW) {
        let _ = window.set_resizable(false);
        let _ = window.set_size(tauri::LogicalSize::new(CAPTURE_SIZE.0, CAPTURE_SIZE.1));
        center_capture(app, &window);
        let _ = window.show();
        // On macOS the window is a non-activating panel (`taskmaster_macos_panel`): `show`
        // already makes it key, and `set_focus` would activate the app, which pulls the
        // user off a full-screen app's Space onto the main window's.
        #[cfg(not(target_os = "macos"))]
        let _ = window.set_focus();
        // `set_resizable` above changes the style mask, and tao then gives the keyboard to
        // its own view under the page: the input would show no cursor and take no typing.
        // Focusing the webview (its `makeFirstResponder`) hands it back without
        // activating the app.
        #[cfg(target_os = "macos")]
        let _ = AsRef::<tauri::Webview>::as_ref(&window).set_focus();
        let _ = CaptureOpened.emit_to(app, CAPTURE_WINDOW);
    }
}

/// Every IPC command and event the UI can use. New ones are registered here only.
fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            ping,
            snapshot,
            team_snapshot,
            team_notices,
            share_project,
            share_board,
            execute,
            undo,
            redo,
            search,
            meeting_transcript,
            search_transcripts,
            search_notes,
            search_boards,
            board_elements,
            board_changes,
            boards_showing,
            task_activity,
            parse_capture,
            get_config,
            set_remote_backup,
            set_schedule,
            test_remote_backup,
            backup_status,
            backup_now,
            export_to,
            import_from,
            set_data_dir,
            store_file,
            store_data,
            open_attachment,
            save_attachment,
            roadmap_svg,
            save_image,
            open_url,
            calendar_sync::calendar_status,
            calendar_sync::set_calendar_runner,
            calendar_sync::google_connect,
            calendar_sync::google_disconnect,
            calendar_sync::caldav_connect,
            calendar_sync::caldav_disconnect,
            calendar_sync::outlook_connect,
            calendar_sync::outlook_disconnect,
            calendar_sync::outlook_open_event,
            calendar_sync::set_calendar_shown,
            calendar_sync::calendar_sync_now,
            calendar_sync::calendar_events,
            jira_sync::jira_status,
            jira_sync::jira_connect,
            jira_sync::jira_disconnect,
            jira_sync::jira_refresh_projects,
            jira_sync::jira_set_project,
            jira_sync::jira_set_status,
            jira_sync::jira_set_interval,
            jira_sync::jira_sync_now,
            jira_sync::jira_issue_types,
            jira_sync::jira_send_task,
            server_sync::sync_status,
            server_sync::sync_connect,
            server_sync::sync_set_token,
            server_sync::sync_sign_in,
            server_sync::sync_join,
            server_sync::sync_now,
            server_sync::files_overview,
            server_sync::purge_files,
            server_sync::share_links,
            server_sync::create_share_link,
            server_sync::set_member_picture,
            server_sync::revoke_share_link,
            server_sync::preview_invite,
            server_sync::join_team,
            server_sync::team_people,
            server_sync::change_team_person,
            server_sync::remove_team_person,
            server_sync::revoke_team_device,
            server_sync::team_invites,
            server_sync::create_team_invite,
            server_sync::invite_own_device,
            server_sync::revoke_team_invite,
            server_sync::leave_team,
            server_sync::sync_disconnect,
            live::live_join,
            live::live_send,
            live::live_leave,
            agents::agent_start,
            agents::agent_send,
            agents::agent_cancel,
            agents::agent_open_terminal,
            agents::agent_open_desktop,
            agents::agent_live,
            agents::agent_brief,
            agents::agent_notes,
            agents::agent_settings,
            agents::set_agent_settings,
            agents::detect_claude,
            agents::claude_plan_usage,
            agents::list_wsl_distros,
            agents::mcp_setup,
            agents::agent_device,
            agents::project_folders,
            agents::set_project_folder,
            agents::project_git,
            agents::terminal::scan_terminal_sessions,
            scribe::scribe_status,
            scribe::scribe_devices,
            scribe::scribe_settings,
            scribe::set_scribe_settings,
            scribe::scribe_start,
            scribe::scribe_stop,
            scribe::scribe_audio,
            scribe::scribe_recover,
            scribe::scribe_purge_audio,
            scribe::scribe_audio_usage,
            scribe::transcribe::scribe_models,
            scribe::transcribe::scribe_download_model,
            scribe::transcribe::scribe_cancel_download,
            scribe::transcribe::scribe_delete_model,
            scribe::transcribe::scribe_process,
            scribe::transcribe::scribe_cancel_process
        ])
        .events(collect_events![
            StoreChanged,
            CaptureOpened,
            calendar_sync::CalendarSynced,
            jira_sync::JiraSynced,
            server_sync::SyncChanged,
            live::LiveUpdate,
            agents::AgentActivity,
            scribe::ScribeLevels,
            scribe::ScribeChanged,
            scribe::transcribe::ScribeProgress,
            scribe::transcribe::ScribeModelProgress
        ])
        // Timestamps (Unix ms) and op sequence numbers stay far below 2^53.
        .dangerously_cast_bigints_to_number()
}

#[cfg(any(debug_assertions, test))]
fn export_bindings(builder: &Builder<tauri::Wry>) {
    builder
        .export(specta_typescript::Typescript::default(), BINDINGS_PATH)
        .expect("failed to export TypeScript bindings");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = specta_builder();

    #[cfg(debug_assertions)]
    export_bindings(&builder);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // Opens attachments in their default app (from Rust only; no JS permission).
        .plugin(tauri_plugin_opener::init())
        // File reads happen off the main thread so a large image never stalls the UI.
        .register_asynchronous_uri_scheme_protocol("tm", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            std::thread::spawn(move || responder.respond(serve_attachment(&app, &request)));
        })
        // In-app updates (ADR 009): signed releases from GitHub, then a relaunch.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state == ShortcutState::Pressed && *shortcut == capture_shortcut() {
                        show_capture(app);
                    }
                })
                .build(),
        )
        .invoke_handler(builder.invoke_handler())
        // Closing the main window quits, even though the hidden capture window still
        // exists (otherwise the app would linger without a window or a way to quit).
        .on_window_event(|window, event| {
            if window.label() == MAIN_WINDOW && matches!(event, tauri::WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
            // Coming back to the app: pick up what other devices did meanwhile.
            if window.label() == MAIN_WINDOW
                && matches!(event, tauri::WindowEvent::Focused(true))
                && let Some(state) = window.app_handle().try_state::<AppState>()
            {
                server_sync::kick(&state);
                state.calendar.kick();
            }
        })
        .setup(move |app| {
            builder.mount_events(app);

            // Not fatal: some desktops (Wayland sessions, locked-down machines) refuse
            // global hotkeys. `n` inside the app still captures.
            if let Err(err) = app.global_shortcut().register(capture_shortcut()) {
                eprintln!("quick capture hotkey unavailable: {err}");
            }
            // Over full-screen apps and on every Space (ADR 027).
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window(CAPTURE_WINDOW)
                && let Err(err) = taskmaster_macos_panel::make_panel(&window)
            {
                eprintln!("quick capture panel unavailable: {err}");
            }
            // Native macOS two-finger trackpad swipe back/forward gestures.
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window(MAIN_WINDOW)
                && let Err(err) = taskmaster_macos_panel::enable_swipe_navigation(&window)
            {
                eprintln!("macOS swipe navigation unavailable: {err}");
            }

            let config_path = app.path().app_config_dir()?.join(CONFIG_FILE);
            // Debug builds can keep their settings apart as well (with `TASK_MASTER_DB`, a
            // test profile that never touches the installed app's sync, calendar or Jira).
            #[cfg(debug_assertions)]
            let config_path: PathBuf =
                std::env::var_os("TASK_MASTER_CONFIG").map_or(config_path, Into::into);
            let config = AppConfig::load(&config_path);
            let data_dir = match &config.data_dir {
                Some(dir) => dir.clone(),
                None => default_data_dir(app.handle())?,
            };
            let path = data_dir.join(DB_FILE);
            // Debug builds can open another database, e.g. one filled by the core's `seed`
            // example for performance checks.
            #[cfg(debug_assertions)]
            let path: PathBuf = std::env::var_os("TASK_MASTER_DB").map_or(path, Into::into);
            let data_dir = path.parent().map_or(data_dir, PathBuf::from);
            let mut store = Store::open(&path)?;
            // No run of a previous start survives it (ADR 017).
            if let Err(e) = store.interrupt_running_sessions() {
                eprintln!("cannot mark old agent sessions interrupted: {e}");
            }
            let changes = store.subscribe();
            let handle = app.handle().clone();
            let (calendar, kicks) = calendar_sync::CalendarRuntime::new();
            let (jira, jira_kicks) = jira_sync::JiraRuntime::new();
            let (sync, sync_kicks) = server_sync::SyncRuntime::new();
            let (team_sync, team_kicks) = server_sync::SyncRuntime::new();
            std::thread::Builder::new()
                .name("store-events".into())
                .spawn(move || {
                    for changed in changes {
                        // Local edits go to the sync server soon (ADR 015).
                        if let Some(state) = handle.try_state::<AppState>() {
                            state.sync.local_change();
                            // Linked tasks go to Jira soon (ADR 049).
                            state.jira.local_change(&changed.entities);
                        }
                        // Pushed items changed: sync the calendar soon.
                        if calendar_sync::CalendarRuntime::wants(&changed.entities)
                            && let Some(state) = handle.try_state::<AppState>()
                        {
                            state.calendar.kick();
                        }
                        let _ = StoreChanged(changed).emit(&handle);
                    }
                })?;
            app.manage(AppState {
                store: Mutex::new(store),
                team: Mutex::new(None),
                history: Mutex::new(SpacesHistory::default()),
                data_dir,
                db_path: path,
                agents: agents::AgentRunner::default(),
                scribe: scribe::ScribeRuntime::default(),
                config_path,
                config: Mutex::new(config),
                backup: Mutex::new(BackupStatus::default()),
                calendar,
                jira,
                sync,
                team_sync,
                live: live::LiveRuntime::default(),
            });

            // The team space this device keeps, if any, opens with the app (ADR 033).
            server_sync::open_saved_team(app.handle());

            // Finished terminal sessions close even across a restart (ADR 017).
            agents::watch_terminals(app.handle());
            // Claude Code sessions run outside the app count too (M21, ADR 028).
            agents::terminal::run(app.handle());

            // Interrupted recordings are repaired for "keep", cut-short encodings and
            // transcriptions resume; audio past its retention is deleted every hour.
            scribe::resume(app.handle());
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("scribe-transcribe".into())
                .spawn(move || scribe::transcribe::worker(handle))?;
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("scribe-expiry".into())
                .spawn(move || scribe::transcribe::expiry_loop(handle))?;

            // Local tools share this database but have their own SQLite connection.
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("external-writes".into())
                .spawn(move || {
                    loop {
                        std::thread::sleep(std::time::Duration::from_secs(2));
                        let state = handle.state::<AppState>();
                        if let Err(e) = with_store(&state, |s| s.refresh_external_changes()) {
                            eprintln!("cannot check external writes: {}", e.message);
                        }
                    }
                })?;

            // Server sync (ADR 015, ADR 055), one connection per space: each idle until it
            // is set up in settings.
            for (space, kicks, round, stream) in [
                (Space::Personal, sync_kicks, "server-sync", "server-events"),
                (Space::Team, team_kicks, "team-sync", "team-events-stream"),
            ] {
                let handle = app.handle().clone();
                std::thread::Builder::new()
                    .name(round.into())
                    .spawn(move || server_sync::run(handle, space, kicks))?;
                let handle = app.handle().clone();
                std::thread::Builder::new()
                    .name(stream.into())
                    .spawn(move || server_sync::watch(handle, space))?;
            }

            // Calendar sync (ADR 014): idle until a Google account is connected.
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("calendar-sync".into())
                .spawn(move || calendar_sync::run(handle, kicks))?;

            // Jira sync (ADR 049): idle until a site is connected.
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("jira-sync".into())
                .spawn(move || jira_sync::run(handle, jira_kicks))?;

            // Daily backups and remote uploads, every 15 minutes from shortly after start.
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("backups".into())
                .spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(20));
                    loop {
                        backup_cycle(&handle.state::<AppState>(), false);
                        // Wake every 30 s so a changed interval applies soon.
                        let started = std::time::Instant::now();
                        loop {
                            std::thread::sleep(std::time::Duration::from_secs(30));
                            let minutes = handle
                                .state::<AppState>()
                                .config
                                .lock()
                                .map_or(backups::DEFAULT_MINUTES, |c| c.schedule.backup_minutes);
                            let due = std::time::Duration::from_secs(60 * u64::from(minutes));
                            if started.elapsed() >= due {
                                break;
                            }
                        }
                    }
                })?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building task-master")
        .run(|app, event| {
            // Agent runs are children of the app: stop them, marked interrupted.
            if let tauri::RunEvent::Exit = event {
                scribe::shutdown(app);
                agents::shutdown(app);
            }
            // Last: on macOS a restart exits here (no second Dock icon).
            relaunch::on_run_event(app, &event);
        });
}

#[cfg(test)]
mod tests {
    #[test]
    fn programs_and_scripts_are_not_opened() {
        for name in [
            "setup.EXE",
            "invoice.hta",
            "a.bat",
            "x.js",
            "run.command",
            "y.lnk",
            "z.vbs.",
        ] {
            assert!(super::runs_code(name), "{name}");
        }
        for name in [
            "report.pdf",
            "photo.png",
            "notes",
            "exe",
            "archive.tar.gz",
            "page.html",
        ] {
            assert!(!super::runs_code(name), "{name}");
        }
    }

    #[test]
    fn capture_is_centred_in_the_work_area_of_its_screen() {
        // A 1320x440 window (660x220 at 2x) on a 3024x1964 screen with a 75 px menu bar.
        assert_eq!(
            super::centered_in((0, 75, 3024, 1889), (1320, 440)),
            (852, 799)
        );
        // A second screen to the left has negative coordinates.
        assert_eq!(
            super::centered_in((-1920, 0, 1920, 1080), (660, 220)),
            (-1290, 430)
        );
    }

    #[test]
    fn only_the_apps_page_may_read_images_back() {
        let ours = |o: &'static str| super::is_app(&super::HeaderValue::from_static(o));
        assert!(ours("tauri://localhost") && ours("http://tauri.localhost"));
        for other in [
            "null",
            "http://localhost",
            "http://tauri.localhost.example.org",
            "tm://localhost",
        ] {
            assert!(!ours(other), "{other}");
        }
    }

    /// The player's URL comes from `convertFileSrc`, which encodes the `/` of
    /// `meeting-audio/<id>/<track>`; the handler must see them as slashes again.
    #[test]
    fn protocol_paths_are_percent_decoded() {
        use super::percent_decode;
        assert_eq!(
            percent_decode("/meeting-audio%2F0193a1b2-c3d4%2Fmic").as_deref(),
            Some("/meeting-audio/0193a1b2-c3d4/mic")
        );
        assert_eq!(percent_decode("/a%2fb%20c").as_deref(), Some("/a/b c"));
        assert_eq!(
            percent_decode("/0193a1b2-c3d4").as_deref(),
            Some("/0193a1b2-c3d4")
        );
        assert_eq!(percent_decode("/caf%C3%A9").as_deref(), Some("/café"));
        assert_eq!(percent_decode("/bad%2"), None);
        assert_eq!(percent_decode("/bad%zz"), None);
        assert_eq!(percent_decode("/bad%+1"), None);
        assert_eq!(percent_decode("/bad%FF"), None);
    }

    /// `tauri.windows.conf.json` replaces the whole window list (JSON merge patch), so it
    /// must match `tauri.conf.json` except for the frameless main window (ADR 012).
    #[test]
    fn windows_config_only_drops_the_main_frame() {
        let read = |name: &str| -> serde_json::Value {
            let path = concat!(env!("CARGO_MANIFEST_DIR"), "/").to_owned() + name;
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
        };
        let base = read("tauri.conf.json")["app"]["windows"].clone();
        let mut windows = read("tauri.windows.conf.json")["app"]["windows"].clone();
        let main = windows[0].as_object_mut().unwrap();
        assert_eq!(main.remove("decorations"), Some(serde_json::json!(false)));
        assert_eq!(main.remove("shadow"), Some(serde_json::json!(true)));
        assert_eq!(windows, base);
    }

    /// Same for `tauri.linux.conf.json`: only the main window's frame goes (no shadow
    /// setting there, Tauri ignores it on Linux).
    #[test]
    fn linux_config_only_drops_the_main_frame() {
        let read = |name: &str| -> serde_json::Value {
            let path = concat!(env!("CARGO_MANIFEST_DIR"), "/").to_owned() + name;
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
        };
        let base = read("tauri.conf.json")["app"]["windows"].clone();
        let mut windows = read("tauri.linux.conf.json")["app"]["windows"].clone();
        let main = windows[0].as_object_mut().unwrap();
        assert_eq!(main.remove("decorations"), Some(serde_json::json!(false)));
        assert_eq!(windows, base);
    }

    /// Same for `tauri.macos.conf.json`: the main window keeps its frame but draws its
    /// content under an overlay title bar, with the traffic lights on the app's own strip.
    #[test]
    fn macos_config_only_overlays_the_main_title_bar() {
        let read = |name: &str| -> serde_json::Value {
            let path = concat!(env!("CARGO_MANIFEST_DIR"), "/").to_owned() + name;
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
        };
        let base = read("tauri.conf.json")["app"]["windows"].clone();
        let mut windows = read("tauri.macos.conf.json")["app"]["windows"].clone();
        let main = windows[0].as_object_mut().unwrap();
        assert_eq!(
            main.remove("titleBarStyle"),
            Some(serde_json::json!("Overlay"))
        );
        assert_eq!(main.remove("hiddenTitle"), Some(serde_json::json!(true)));
        assert!(main.remove("trafficLightPosition").is_some());
        assert_eq!(windows, base);
    }

    /// Regenerates `bindings.ts`. CI runs this and fails if the file changed.
    #[test]
    fn export_bindings() {
        super::export_bindings(&super::specta_builder());
    }
}
