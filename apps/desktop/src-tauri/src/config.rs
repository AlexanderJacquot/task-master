//! Per-device configuration kept outside the database (`<app config>/config.json`): where
//! the data lives, and the optional remote backup target. Readable by the user only.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// An S3-compatible bucket that receives the daily backups.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteBackup {
    pub enabled: bool,
    /// e.g. `https://s3.example.com` (path-style requests).
    pub endpoint: String,
    pub bucket: String,
    /// e.g. `us-east-1`; Garage's default region is `garage`.
    pub region: String,
    pub access_key: String,
    pub secret_key: String,
    /// Object key prefix, e.g. `task-master`. Objects land at `<prefix>/<device>/<file>`.
    pub prefix: String,
}

/// The Google account the calendar syncs with (ADR 014): the user's own OAuth client and,
/// once signed in, a refresh token.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GoogleAccount {
    pub client_id: String,
    pub client_secret: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub runner: taskmaster_core::calendar::CalendarRunner,
}

/// Classic Outlook on this PC (ADR 030): no credentials, Outlook's own profile is used.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutlookAccount {
    /// The mailbox of the main calendar, as Outlook names it.
    pub mailbox: String,
}

/// A CalDAV account (ADR 037: iCloud, Fastmail, Nextcloud…). The password is in the OS
/// keychain ([`crate::keychain`]), never in this file.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CaldavConfig {
    /// As entered or picked from a preset, e.g. `https://caldav.icloud.com`.
    pub server_url: String,
    pub username: String,
    /// The calendar home found when connecting (saves the discovery on each start).
    #[serde(default)]
    pub home_url: Option<String>,
    #[serde(default)]
    pub runner: taskmaster_core::calendar::CalendarRunner,
}

/// The Jira Cloud site this device syncs with (ADR 049). The API token is in the OS
/// keychain ([`crate::keychain`]), never in this file.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct JiraConfig {
    /// e.g. `https://acme.atlassian.net`.
    pub site: String,
    /// The Atlassian account's email (Basic auth with the token).
    pub email: String,
    #[serde(default)]
    pub display_name: String,
    /// Minutes between syncs; 0 syncs only on "Sync now".
    #[serde(default = "default_jira_minutes")]
    pub interval_minutes: u32,
}

pub fn default_jira_minutes() -> u32 {
    15
}

pub use taskmaster_client::engine::SyncAccount;

/// How this device runs agents for agent sessions (ADR 017, ADR 052).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct AgentSettings {
    /// Which agent CLI/app new sessions use (`claude` or `antigravity`, ADR 052).
    #[serde(default)]
    pub provider: taskmaster_core::AgentProvider,
    #[serde(default)]
    pub runtime: taskmaster_core::AgentRuntime,
    /// WSL distribution (`wsl.exe -d`); the default one when `None`.
    #[serde(default)]
    pub wsl_distro: Option<String>,
    /// `claude`, or an absolute path (as the runtime sees it) when it is not on the PATH
    /// a GUI app or `wsl.exe --exec` gets.
    #[serde(default = "default_claude")]
    pub claude_path: String,
    /// `agy`, or an absolute path (as the runtime sees it) for Antigravity sessions.
    #[serde(default = "default_antigravity")]
    pub antigravity_path: String,
    /// Linux only: the terminal command that runs what follows it, e.g. `kitty` or
    /// `gnome-terminal --`. `$TERMINAL -e`, else `x-terminal-emulator -e`, when `None`.
    #[serde(default)]
    pub terminal: Option<String>,
    /// Default permission mode for new sessions.
    #[serde(default = "default_permission_mode")]
    pub permission_mode: String,
    /// `--model` for Claude sessions; Claude Code's default when `None`.
    #[serde(default)]
    pub model: Option<String>,
    /// `--model` for Antigravity sessions; Antigravity's default when `None`.
    #[serde(default)]
    pub antigravity_model: Option<String>,
    /// Where a task goes when it is sent to an agent; In progress when `None`.
    #[serde(default)]
    pub started_status_id: Option<taskmaster_core::Id>,
    /// Where a task goes when the agent reports it done; Review when `None`.
    #[serde(default)]
    pub done_status_id: Option<taskmaster_core::Id>,
    /// Standing instructions for every agent this device starts, appended to each new
    /// session's system prompt after the app's own rules; none when `None`.
    #[serde(default)]
    pub directive: Option<String>,
    /// May agents edit the user's own tasks (title, description, priority, prerequisites,
    /// any status)? When off, only the status of a session's task and its subtasks.
    #[serde(default = "default_true")]
    pub edit_user_tasks: bool,
    /// Spending the user allows agents, shown against what they cost on the Agents page;
    /// "Send to agent" asks before going over one.
    #[serde(default)]
    pub limits: SpendLimits,
    /// Read the Claude Code sessions run in a terminal (their transcripts, where agents
    /// run) so their cost and time count on the Agents page (M21, ADR 028).
    #[serde(default = "default_true")]
    pub import_terminal_sessions: bool,
}

/// Spend limits in millionths of a dollar, over all devices' sessions; none when `None`.
/// A day, week (from Monday) and month are the user's local calendar periods.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct SpendLimits {
    #[serde(default)]
    pub day_usd_micros: Option<i64>,
    #[serde(default)]
    pub week_usd_micros: Option<i64>,
    #[serde(default)]
    pub month_usd_micros: Option<i64>,
}

impl SpendLimits {
    /// A zero or negative limit means none.
    fn normalized(self) -> Self {
        let positive = |v: Option<i64>| v.filter(|m| *m > 0);
        Self {
            day_usd_micros: positive(self.day_usd_micros),
            week_usd_micros: positive(self.week_usd_micros),
            month_usd_micros: positive(self.month_usd_micros),
        }
    }
}

fn default_true() -> bool {
    true
}

fn default_claude() -> String {
    "claude".into()
}

fn default_antigravity() -> String {
    "agy".into()
}

fn default_permission_mode() -> String {
    "acceptEdits".into()
}

impl Default for AgentSettings {
    fn default() -> Self {
        Self {
            provider: taskmaster_core::AgentProvider::Claude,
            runtime: taskmaster_core::AgentRuntime::Native,
            wsl_distro: None,
            claude_path: default_claude(),
            antigravity_path: default_antigravity(),
            terminal: None,
            permission_mode: default_permission_mode(),
            model: None,
            antigravity_model: None,
            started_status_id: None,
            done_status_id: None,
            directive: None,
            edit_user_tasks: true,
            limits: SpendLimits::default(),
            import_terminal_sessions: true,
        }
    }
}

impl AgentSettings {
    /// Executable path configured for `provider`.
    pub fn cli_path(&self, provider: taskmaster_core::AgentProvider) -> &str {
        match provider {
            taskmaster_core::AgentProvider::Claude => &self.claude_path,
            taskmaster_core::AgentProvider::Antigravity => &self.antigravity_path,
        }
    }

    /// Returns a copy with `provider`'s executable path replaced.
    pub fn with_cli_path(&self, provider: taskmaster_core::AgentProvider, path: String) -> Self {
        let mut next = self.clone();
        match provider {
            taskmaster_core::AgentProvider::Claude => next.claude_path = path,
            taskmaster_core::AgentProvider::Antigravity => next.antigravity_path = path,
        }
        next
    }

    /// Default `--model` configured for `provider`.
    pub fn default_model(&self, provider: taskmaster_core::AgentProvider) -> Option<&str> {
        match provider {
            taskmaster_core::AgentProvider::Claude => self.model.as_deref(),
            taskmaster_core::AgentProvider::Antigravity => self.antigravity_model.as_deref(),
        }
    }

    /// The statuses a user's task moves to as an agent works on it (ADR 017).
    pub fn workflow(&self) -> taskmaster_core::AgentWorkflow {
        taskmaster_core::AgentWorkflow {
            started_status_id: self.started_status_id.clone(),
            done_status_id: self.done_status_id.clone(),
        }
    }

    /// Trims fields and checks the permission mode.
    pub fn normalized(mut self) -> Result<Self, String> {
        let blank_to_none =
            |v: Option<String>| v.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
        self.wsl_distro = blank_to_none(self.wsl_distro);
        self.terminal = blank_to_none(self.terminal);
        self.model = blank_to_none(self.model);
        self.antigravity_model = blank_to_none(self.antigravity_model);
        self.started_status_id = blank_to_none(self.started_status_id);
        self.done_status_id = blank_to_none(self.done_status_id);
        self.directive = blank_to_none(self.directive);
        self.limits = self.limits.normalized();
        self.claude_path = self.claude_path.trim().to_owned();
        if self.claude_path.is_empty() {
            self.claude_path = default_claude();
        }
        self.antigravity_path = self.antigravity_path.trim().to_owned();
        if self.antigravity_path.is_empty() {
            self.antigravity_path = default_antigravity();
        }
        if !taskmaster_core::PERMISSION_MODES.contains(&self.permission_mode.as_str()) {
            return Err(format!(
                "unknown permission mode '{}'",
                self.permission_mode
            ));
        }
        Ok(self)
    }
}

/// How often the background workers run on this device, in minutes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct Schedule {
    /// Local backup check and remote upload retry (5 to 1440).
    #[serde(default = "default_backup_minutes")]
    pub backup_minutes: u32,
    /// Periodic sync round with the server (1 to 1440); 0 syncs only after edits, server
    /// announcements, focus and "Sync now".
    #[serde(default = "default_sync_minutes")]
    pub sync_minutes: u32,
}

fn default_backup_minutes() -> u32 {
    15
}

fn default_sync_minutes() -> u32 {
    5
}

impl Default for Schedule {
    fn default() -> Self {
        Self {
            backup_minutes: default_backup_minutes(),
            sync_minutes: default_sync_minutes(),
        }
    }
}

impl Schedule {
    pub fn validated(self) -> Result<Self, String> {
        if !(5..=1440).contains(&self.backup_minutes) {
            return Err("backup interval must be between 5 minutes and 24 hours".into());
        }
        if self.sync_minutes > 1440 {
            return Err("sync interval must be at most 24 hours".into());
        }
        Ok(self)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default)]
    pub schedule: Schedule,
    #[serde(default)]
    pub agents: AgentSettings,
    #[serde(default)]
    pub scribe: crate::scribe::ScribeSettings,
    /// A data folder chosen in settings; the OS app-data folder when `None`.
    #[serde(default)]
    pub data_dir: Option<PathBuf>,
    #[serde(default)]
    pub remote: Option<RemoteBackup>,
    #[serde(default)]
    pub google: Option<GoogleAccount>,
    /// Classic Outlook on this PC (ADR 030), instead of Google: one at a time.
    #[serde(default)]
    pub outlook: Option<OutlookAccount>,
    /// A CalDAV account (ADR 037), instead of Google or Outlook.
    #[serde(default)]
    pub caldav: Option<CaldavConfig>,
    /// Subscribed read-only iCalendar (`.ics` / `webcal://`) feeds (additive alongside any account).
    #[serde(default)]
    pub ics_feeds: Vec<taskmaster_core::calendar::IcsFeedConfig>,
    /// The server the personal space syncs with (ADR 015).
    #[serde(default)]
    pub sync: Option<SyncAccount>,
    /// The team's server, for the team space (ADR 055). May be the same one.
    #[serde(default)]
    pub team_sync: Option<SyncAccount>,
    /// `sync` has been looked at for a team member's account, from when it served both
    /// spaces: done once, so a team left later stays left ([`AppConfig::split_accounts`]).
    #[serde(default)]
    pub accounts_split: bool,
    /// Jira Cloud (ADR 049).
    #[serde(default)]
    pub jira: Option<JiraConfig>,
}

impl AppConfig {
    /// Gives the account of a team member, from before the team had a connection of its own,
    /// to both (ADR 055), once. `member`: whether its token is known to be a member's; `None`
    /// before the server said so. Returns whether something changed that must be saved.
    pub fn split_accounts(&mut self, member: Option<bool>) -> bool {
        if self.accounts_split {
            return false;
        }
        let Some(account) = &self.sync else {
            // Goes to the file with the first account.
            self.accounts_split = true;
            return false;
        };
        let Some(member) = member.filter(|_| account.joined) else {
            return false;
        };
        // Without its token (the keychain is locked) the copy would be signed out for good.
        if member && account.token.is_none() {
            return false;
        }
        if member && self.team_sync.is_none() {
            self.team_sync = Some(account.clone());
        }
        self.accounts_split = true;
        true
    }

    /// A missing file gives the defaults. A file that does not parse whole (a newer
    /// version's setting, a hand-edit typo) keeps every section that still parses, so the
    /// data folder, sync account and the rest survive one bad value; the file itself is
    /// copied aside first, since the next save rewrites it.
    pub fn load(path: &Path) -> Self {
        Self::load_with(path, vault())
    }

    /// Reads the file, then fills each secret it leaves blank from `vault`. Secrets still in
    /// the file (written before they moved to the keychain, or while it was unavailable)
    /// move there now.
    fn load_with(path: &Path, vault: &dyn Vault) -> Self {
        let mut config = Self::read(path);
        let mut in_file = false;
        for key in SECRETS {
            let name = entry_name(path, key);
            let Some(mut slot) = slot(&mut config, key) else {
                continue;
            };
            if slot.get().is_some() {
                in_file = true;
                continue;
            }
            match vault.get(&name) {
                Ok(Some(secret)) => slot.put(secret),
                Ok(None) => {}
                Err(e) => {
                    // Locked or missing keychain: run without it, and never delete it on
                    // the next save, which would lose it for good.
                    eprintln!("{key}: {e}");
                    unreadable().insert(name);
                }
            }
        }
        if in_file && let Err(e) = config.save_with(path, vault) {
            eprintln!("cannot move secrets out of {}: {e}", path.display());
        }
        config
    }

    fn read(path: &Path) -> Self {
        let Ok(text) = std::fs::read_to_string(path) else {
            return Self::default();
        };
        match serde_json::from_str(&text) {
            Ok(config) => config,
            Err(err) => {
                let aside =
                    path.with_extension(format!("json.unreadable-{}", taskmaster_core::now_ms()));
                let _ = std::fs::copy(path, &aside);
                eprintln!(
                    "{} does not parse ({err}); kept the sections that do, copy in {}",
                    path.display(),
                    aside.display()
                );
                Self::salvage(&text)
            }
        }
    }

    /// The defaults, with each top-level section of `text` that parses on its own.
    fn salvage(text: &str) -> Self {
        let Ok(serde_json::Value::Object(sections)) = serde_json::from_str(text) else {
            return Self::default();
        };
        let Ok(mut merged) = serde_json::to_value(Self::default()) else {
            return Self::default();
        };
        for (key, value) in sections {
            let before = merged.get(&key).cloned();
            merged[&key] = value;
            if serde_json::from_value::<Self>(merged.clone()).is_err() {
                match before {
                    Some(v) => merged[&key] = v,
                    None => {
                        if let Some(map) = merged.as_object_mut() {
                            map.remove(&key);
                        }
                    }
                }
            }
        }
        serde_json::from_value(merged).unwrap_or_default()
    }

    /// Written atomically, and only readable by the user. Its secrets go to the OS
    /// keychain; the file keeps one only where the keychain refused it.
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        self.save_with(path, vault())
    }

    fn save_with(&self, path: &Path, vault: &dyn Vault) -> std::io::Result<()> {
        let mut written = self.clone();
        for key in SECRETS {
            let name = entry_name(path, key);
            match slot(&mut written, key).and_then(|mut s| s.take().map(|v| (s, v))) {
                Some((mut slot, secret)) => match vault.set(&name, &secret) {
                    Ok(()) => {
                        unreadable().remove(&name);
                    }
                    Err(e) => {
                        warn_once(&e);
                        slot.put(secret);
                    }
                },
                // Gone (disconnected, signed out): so is its entry, unless it could not be
                // read at start and is only missing from memory.
                None if unreadable().contains(&name) => {}
                None => {
                    let _ = vault.delete(&name);
                }
            }
        }
        written.write(path)
    }

    fn write(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        let _ = std::fs::remove_file(&tmp);
        let mut file = std::fs::OpenOptions::new();
        file.write(true).create_new(true);
        // Private from its creation, not after: there is no moment others may read it.
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut file, 0o600);
        std::io::Write::write_all(
            &mut file.open(&tmp)?,
            serde_json::to_string_pretty(self)?.as_bytes(),
        )?;
        std::fs::rename(tmp, path)
    }
}

// ---------------------------------------------------------------------------------------
// Secrets in the OS keychain (ADR 007): the backup bucket's secret key, the Google OAuth
// client secret and refresh token, and the sync servers' tokens. The rest of the app sees
// them in `AppConfig` as before; only the file goes without.

const SECRETS: [&str; 5] = [
    "remote.secret_key",
    "google.client_secret",
    "google.refresh_token",
    "sync.token",
    "team.token",
];

/// Where secrets are kept: the OS keychain, or a stand-in in tests.
trait Vault: Sync {
    fn get(&self, name: &str) -> Result<Option<String>, String>;
    fn set(&self, name: &str, secret: &str) -> Result<(), String>;
    fn delete(&self, name: &str) -> Result<(), String>;
}

/// The OS keychain, remembering what it holds so a save that changes no secret (most do:
/// a calendar status, a setting) does not write to it.
#[cfg_attr(test, allow(dead_code))]
struct Keychain(std::sync::Mutex<std::collections::HashMap<String, Option<String>>>);

#[cfg_attr(test, allow(dead_code))]
impl Keychain {
    fn known(
        &self,
    ) -> std::sync::MutexGuard<'_, std::collections::HashMap<String, Option<String>>> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

impl Vault for Keychain {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        let secret = crate::keychain::get(name)?;
        self.known().insert(name.to_owned(), secret.clone());
        Ok(secret)
    }
    fn set(&self, name: &str, secret: &str) -> Result<(), String> {
        if self.known().get(name) == Some(&Some(secret.to_owned())) {
            return Ok(());
        }
        crate::keychain::set(name, secret)?;
        self.known()
            .insert(name.to_owned(), Some(secret.to_owned()));
        Ok(())
    }
    fn delete(&self, name: &str) -> Result<(), String> {
        if self.known().get(name) == Some(&None) {
            return Ok(());
        }
        crate::keychain::delete(name)?;
        self.known().insert(name.to_owned(), None);
        Ok(())
    }
}

/// The OS keychain; in unit tests, none (secrets stay in the file, as without a keychain),
/// so tests never touch the real one.
fn vault() -> &'static dyn Vault {
    #[cfg(not(test))]
    {
        static KEYCHAIN: std::sync::LazyLock<Keychain> =
            std::sync::LazyLock::new(|| Keychain(Default::default()));
        &*KEYCHAIN
    }
    #[cfg(test)]
    {
        &tests::NoKeychain
    }
}

/// Entries that failed to read at start: kept, not deleted, by later saves.
fn unreadable() -> std::sync::MutexGuard<'static, std::collections::BTreeSet<String>> {
    static SET: std::sync::Mutex<std::collections::BTreeSet<String>> =
        std::sync::Mutex::new(std::collections::BTreeSet::new());
    SET.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn warn_once(error: &str) {
    static WARNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if !WARNED.swap(true, std::sync::atomic::Ordering::Relaxed) {
        eprintln!("secrets stay in the config file (readable by this user only): {error}");
    }
}

/// `config:<file>:<key>`, the file named by a short hash of its path: a debug build's
/// settings (`TASK_MASTER_CONFIG`) keep their own secrets.
fn entry_name(path: &Path, key: &str) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(path.to_string_lossy().as_bytes());
    let file: String = digest[..4].iter().map(|b| format!("{b:02x}")).collect();
    format!("config:{file}:{key}")
}

/// A secret field of the config, when its section is there.
enum Slot<'a> {
    Text(&'a mut String),
    Optional(&'a mut Option<String>),
}

impl Slot<'_> {
    fn get(&self) -> Option<&str> {
        match self {
            Slot::Text(s) => Some(s.as_str()),
            Slot::Optional(s) => s.as_deref(),
        }
        .filter(|s| !s.is_empty())
    }
    fn take(&mut self) -> Option<String> {
        let value = match self {
            Slot::Text(s) => std::mem::take(*s),
            Slot::Optional(s) => s.take().unwrap_or_default(),
        };
        (!value.is_empty()).then_some(value)
    }
    fn put(&mut self, value: String) {
        match self {
            Slot::Text(s) => **s = value,
            Slot::Optional(s) => **s = Some(value),
        }
    }
}

fn slot<'a>(config: &'a mut AppConfig, key: &str) -> Option<Slot<'a>> {
    Some(match key {
        "remote.secret_key" => Slot::Text(&mut config.remote.as_mut()?.secret_key),
        "google.client_secret" => Slot::Text(&mut config.google.as_mut()?.client_secret),
        "google.refresh_token" => Slot::Optional(&mut config.google.as_mut()?.refresh_token),
        "sync.token" => Slot::Optional(&mut config.sync.as_mut()?.token),
        "team.token" => Slot::Optional(&mut config.team_sync.as_mut()?.token),
        _ => return None,
    })
}

/// What the settings screen shows: never the secret itself.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct ConfigView {
    /// The folder in use now.
    pub data_dir: String,
    /// Whether it was chosen in settings (vs the OS default).
    pub custom_data_dir: bool,
    pub remote: Option<RemoteView>,
    pub schedule: Schedule,
    /// Set when a system package manager owns this install (ADR 018): the in-app updater
    /// then stays off and the text names where updates come from.
    pub managed_by: Option<String>,
}

/// The package manager that owns this install, from the marker a distribution package
/// puts at `<prefix>/share/task-master/managed-by` next to `<prefix>/bin/<exe>` (the AUR
/// package, ADR 018). Release bundles (AppImage, .deb, .rpm) ship no marker.
pub fn managed_by(exe: &Path) -> Option<String> {
    let prefix = exe.parent()?.parent()?;
    let text = std::fs::read_to_string(prefix.join("share/task-master/managed-by")).ok()?;
    let line = text.lines().next()?.trim();
    (!line.is_empty()).then(|| line.chars().take(200).collect())
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct RemoteView {
    pub enabled: bool,
    pub endpoint: String,
    pub bucket: String,
    pub region: String,
    pub access_key: String,
    pub prefix: String,
    pub has_secret: bool,
}

/// What the settings screen sends. An empty `secret_key` keeps the stored one.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct RemoteInput {
    pub enabled: bool,
    pub endpoint: String,
    pub bucket: String,
    pub region: String,
    pub access_key: String,
    pub secret_key: String,
    pub prefix: String,
}

impl RemoteInput {
    /// Merges with the stored settings (keeping the secret when none was typed).
    pub fn into_remote(self, previous: Option<&RemoteBackup>) -> RemoteBackup {
        let secret_key = if self.secret_key.is_empty() {
            previous.map(|p| p.secret_key.clone()).unwrap_or_default()
        } else {
            self.secret_key
        };
        RemoteBackup {
            enabled: self.enabled,
            endpoint: self.endpoint.trim().trim_end_matches('/').to_owned(),
            bucket: self.bucket.trim().to_owned(),
            region: if self.region.trim().is_empty() {
                "garage".into()
            } else {
                self.region.trim().to_owned()
            },
            access_key: self.access_key.trim().to_owned(),
            secret_key,
            prefix: self.prefix.trim().trim_matches('/').to_owned(),
        }
    }
}

impl From<&RemoteBackup> for RemoteView {
    fn from(r: &RemoteBackup) -> Self {
        Self {
            enabled: r.enabled,
            endpoint: r.endpoint.clone(),
            bucket: r.bucket.clone(),
            region: r.region.clone(),
            access_key: r.access_key.clone(),
            prefix: r.prefix.clone(),
            has_secret: !r.secret_key.is_empty(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_empty_secret_keeps_the_stored_one_and_fields_are_normalized() {
        let stored = RemoteBackup {
            secret_key: "s3cret".into(),
            ..RemoteBackup::default()
        };
        let input = RemoteInput {
            enabled: true,
            endpoint: " https://s3.example.org/ ".into(),
            bucket: "tm".into(),
            region: String::new(),
            access_key: "key".into(),
            secret_key: String::new(),
            prefix: "/task-master/".into(),
        };
        let merged = input.into_remote(Some(&stored));
        assert_eq!(merged.secret_key, "s3cret");
        assert_eq!(merged.endpoint, "https://s3.example.org");
        assert_eq!(merged.region, "garage");
        assert_eq!(merged.prefix, "task-master");
        assert!(RemoteView::from(&merged).has_secret);
    }

    #[test]
    fn schedule_defaults_and_limits() {
        assert_eq!(Schedule::default().validated().unwrap().backup_minutes, 15);
        let cfg: AppConfig = serde_json::from_str(r#"{"schedule":{"sync_minutes":1}}"#).unwrap();
        assert_eq!(cfg.schedule.backup_minutes, 15);
        assert_eq!(cfg.schedule.sync_minutes, 1);
        let bad = |b, s| {
            Schedule {
                backup_minutes: b,
                sync_minutes: s,
            }
            .validated()
            .is_err()
        };
        assert!(bad(1, 5) && bad(15, 2000));
        assert!(!bad(5, 0));
    }

    #[test]
    fn the_package_marker_names_who_manages_updates() {
        let prefix = std::env::temp_dir().join(format!("tm-prefix-{}", taskmaster_core::new_id()));
        let exe = prefix.join("bin/taskmaster-desktop");
        assert_eq!(managed_by(&exe), None);

        let marker = prefix.join("share/task-master/managed-by");
        std::fs::create_dir_all(marker.parent().unwrap()).unwrap();
        std::fs::write(&marker, "  the AUR package task-master-bin \nignored\n").unwrap();
        assert_eq!(
            managed_by(&exe).as_deref(),
            Some("the AUR package task-master-bin")
        );

        std::fs::write(&marker, "\n").unwrap();
        assert_eq!(managed_by(&exe), None);
        std::fs::remove_dir_all(prefix).unwrap();
    }

    #[test]
    fn spend_limits_of_zero_or_less_mean_none() {
        let settings = AgentSettings {
            limits: SpendLimits {
                day_usd_micros: Some(0),
                week_usd_micros: Some(-5),
                month_usd_micros: Some(20_000_000),
            },
            ..AgentSettings::default()
        }
        .normalized()
        .unwrap();
        assert_eq!(
            settings.limits,
            SpendLimits {
                month_usd_micros: Some(20_000_000),
                ..SpendLimits::default()
            }
        );
        // Settings saved before limits existed still load.
        let old: AgentSettings = serde_json::from_str(r#"{"runtime":"native"}"#).unwrap();
        assert_eq!(old.limits, SpendLimits::default());
        // Agents may edit the user's tasks unless the setting says otherwise.
        assert!(old.edit_user_tasks);
        let off: AgentSettings =
            serde_json::from_str(r#"{"runtime":"native","edit_user_tasks":false}"#).unwrap();
        assert!(!off.edit_user_tasks);
    }

    /// No keychain (Linux without a Secret Service): every call fails.
    pub(super) struct NoKeychain;
    impl Vault for NoKeychain {
        fn get(&self, _: &str) -> Result<Option<String>, String> {
            Err("no keychain".into())
        }
        fn set(&self, _: &str, _: &str) -> Result<(), String> {
            Err("no keychain".into())
        }
        fn delete(&self, _: &str) -> Result<(), String> {
            Err("no keychain".into())
        }
    }

    #[derive(Default)]
    struct Memory(std::sync::Mutex<std::collections::HashMap<String, String>>);
    impl Vault for Memory {
        fn get(&self, name: &str) -> Result<Option<String>, String> {
            Ok(self.0.lock().unwrap().get(name).cloned())
        }
        fn set(&self, name: &str, secret: &str) -> Result<(), String> {
            self.0.lock().unwrap().insert(name.into(), secret.into());
            Ok(())
        }
        fn delete(&self, name: &str) -> Result<(), String> {
            self.0.lock().unwrap().remove(name);
            Ok(())
        }
    }

    fn with_secrets() -> AppConfig {
        AppConfig {
            remote: Some(RemoteBackup {
                secret_key: "s3cret".into(),
                ..RemoteBackup::default()
            }),
            google: Some(GoogleAccount {
                client_id: "id".into(),
                client_secret: "gsecret".into(),
                refresh_token: Some("1//refresh".into()),
                runner: Default::default(),
            }),
            sync: Some(SyncAccount {
                url: "https://tasks.example.org".into(),
                token: Some("tm_abc".into()),
                device_name: "Laptop".into(),
                joined: true,
            }),
            team_sync: Some(SyncAccount {
                url: "https://team.example.org".into(),
                token: Some("tm_team".into()),
                device_name: "Laptop".into(),
                joined: true,
            }),
            accounts_split: true,
            ..AppConfig::default()
        }
    }

    /// As a version before two connections wrote it.
    fn one_account() -> AppConfig {
        AppConfig {
            team_sync: None,
            accounts_split: false,
            ..with_secrets()
        }
    }

    #[test]
    fn a_members_one_account_goes_to_both_connections_once() {
        let mut config = one_account();
        // Not known to be a member's yet: asked again after the first round.
        assert!(!config.split_accounts(None));
        assert!(config.split_accounts(Some(true)));
        assert_eq!(config.team_sync, config.sync);
        // Leaving the team later is not undone at the next start.
        config.team_sync = None;
        assert!(!config.split_accounts(Some(true)));
        assert_eq!(config.team_sync, None);

        let mut own = one_account();
        assert!(own.split_accounts(Some(false)));
        assert_eq!(own.team_sync, None);

        // Nor does a server that asks for no token leave the question open.
        let mut open = one_account();
        open.sync.as_mut().unwrap().token = None;
        assert!(open.split_accounts(Some(false)));
        assert!(open.accounts_split);

        // Without an account there is nothing to split, now or once there is one.
        let mut new = AppConfig::default();
        assert!(!new.split_accounts(None));
        new.sync = one_account().sync;
        assert!(!new.split_accounts(Some(true)));
        assert_eq!(new.team_sync, None);
    }

    #[test]
    fn the_accounts_are_not_split_while_the_keychain_is_locked() {
        let (dir, path) = temp_config();
        let vault = Memory::default();
        one_account().save_with(&path, &vault).unwrap();
        let mut locked = AppConfig::load_with(&path, &NoKeychain);
        assert!(!locked.split_accounts(Some(true)));
        assert_eq!(locked.team_sync, None);
        let mut open = AppConfig::load_with(&path, &vault);
        assert!(open.split_accounts(Some(true)));
        open.save_with(&path, &vault).unwrap();
        let team = AppConfig::load_with(&path, &vault).team_sync.unwrap();
        assert_eq!(team.token.as_deref(), Some("tm_abc"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn temp_config() -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("tm-config-{}", taskmaster_core::new_id()));
        let path = dir.join("config.json");
        (dir, path)
    }

    #[test]
    fn secrets_live_in_the_keychain_not_the_file() {
        let (dir, path) = temp_config();
        let vault = Memory::default();
        let config = with_secrets();
        config.save_with(&path, &vault).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        for secret in ["s3cret", "gsecret", "1//refresh", "tm_abc", "tm_team"] {
            assert!(!text.contains(secret), "{secret} is in the file");
        }
        assert_eq!(vault.0.lock().unwrap().len(), 5);
        assert_eq!(AppConfig::load_with(&path, &vault), config);

        // Signing out of Google removes its entries.
        let mut out = config.clone();
        out.google = None;
        out.save_with(&path, &vault).unwrap();
        assert_eq!(vault.0.lock().unwrap().len(), 3);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn secrets_in_an_old_file_move_to_the_keychain() {
        let (dir, path) = temp_config();
        with_secrets().save_with(&path, &NoKeychain).unwrap();
        assert!(std::fs::read_to_string(&path).unwrap().contains("tm_abc"));
        let vault = Memory::default();
        assert_eq!(AppConfig::load_with(&path, &vault), with_secrets());
        assert!(!std::fs::read_to_string(&path).unwrap().contains("tm_abc"));
        assert_eq!(AppConfig::load_with(&path, &vault), with_secrets());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_unreadable_keychain_keeps_its_secrets() {
        let (dir, path) = temp_config();
        let vault = Memory::default();
        with_secrets().save_with(&path, &vault).unwrap();
        // Locked at start: the app runs without the token, and a save must not delete it.
        let loaded = AppConfig::load_with(&path, &NoKeychain);
        assert_eq!(loaded.sync.as_ref().unwrap().token, None);
        loaded.save_with(&path, &vault).unwrap();
        assert_eq!(AppConfig::load_with(&path, &vault), with_secrets());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_config_with_one_bad_value_keeps_the_rest() {
        let dir = std::env::temp_dir().join(format!("tm-config-{}", taskmaster_core::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        // As a newer version writes it: an agent provider this one does not know.
        let text = r#"{
            "data_dir": "/data/tasks",
            "sync": {"url": "https://tasks.example.org", "token": "tm_abc",
                     "device_name": "Laptop", "joined": true},
            "agents": {"runtime": "native", "provider": "from-the-future"}
        }"#;
        std::fs::write(&path, text).unwrap();
        let config = AppConfig::load(&path);
        assert_eq!(config.data_dir, Some(PathBuf::from("/data/tasks")));
        assert_eq!(config.sync.unwrap().token.as_deref(), Some("tm_abc"));
        assert_eq!(config.agents, AgentSettings::default());
        let kept = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .any(|e| e.file_name().to_string_lossy().contains("unreadable"));
        assert!(kept, "the original was not copied aside");
        assert_eq!(AppConfig::salvage("not json"), AppConfig::default());
    }

    #[test]
    fn config_roundtrips_through_its_file() {
        let dir = std::env::temp_dir().join(format!("tm-config-{}", taskmaster_core::new_id()));
        let path = dir.join("config.json");
        assert_eq!(AppConfig::load(&path), AppConfig::default());
        let config = AppConfig {
            schedule: Schedule {
                backup_minutes: 60,
                sync_minutes: 0,
            },
            agents: AgentSettings {
                runtime: taskmaster_core::AgentRuntime::Wsl,
                wsl_distro: Some("Ubuntu".into()),
                directive: Some("Reply in French.\nRun the tests.".into()),
                limits: SpendLimits {
                    month_usd_micros: Some(50_000_000),
                    ..SpendLimits::default()
                },
                ..AgentSettings::default()
            },
            scribe: crate::scribe::ScribeSettings {
                mic_device: Some("wasapi:{0.0.1}".into()),
                capture_system: false,
                model: Some("small".into()),
                retention_days: 3,
                ..crate::scribe::ScribeSettings::default()
            },
            data_dir: Some(dir.join("data")),
            remote: Some(RemoteBackup {
                enabled: true,
                ..RemoteBackup::default()
            }),
            google: Some(GoogleAccount {
                client_id: "id.apps.googleusercontent.com".into(),
                client_secret: "secret".into(),
                refresh_token: Some("1//token".into()),
                runner: Default::default(),
            }),
            outlook: Some(OutlookAccount {
                mailbox: "me@company.example".into(),
            }),
            caldav: Some(CaldavConfig {
                server_url: "https://caldav.icloud.com/".into(),
                username: "me@icloud.com".into(),
                home_url: Some("https://p42-caldav.icloud.com/123/calendars/".into()),
                runner: Default::default(),
            }),
            ics_feeds: vec![taskmaster_core::calendar::IcsFeedConfig {
                id: "feed-1".into(),
                url: "https://example.org/holidays.ics".into(),
                name: "Holidays".into(),
                color: Some("#2f9e44".into()),
                shown: true,
                etag: Some("\"v1\"".into()),
                last_modified: None,
            }],
            sync: Some(SyncAccount {
                url: "https://tasks.example.org".into(),
                token: Some("tm_abc".into()),
                device_name: "Laptop".into(),
                joined: true,
            }),
            team_sync: None,
            accounts_split: true,
            jira: Some(JiraConfig {
                site: "https://acme.atlassian.net".into(),
                email: "me@acme.com".into(),
                display_name: "Me".into(),
                interval_minutes: 30,
            }),
        };
        config.save(&path).unwrap();
        assert_eq!(AppConfig::load(&path), config);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
