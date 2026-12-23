//! Syncing on the phone (ADR 055): two connections, one for the person's own tasks and one for
//! the team's, each with its account, engine and state. Neither knows of the other, except
//! that a token for one server need not be typed twice, and that leaving a team whose server
//! has one's own tasks too ends both.

use taskmaster_client::engine::{self, Engine, EngineError, Host, SyncAccount};
use taskmaster_client::{Client, Files, Replica};
use taskmaster_core::{MemberRole, Space, Store, TeamInfo};

use crate::{AppError, AppResult, Core, Inner, lock};

/// Minutes between periodic rounds while the app is open.
const SYNC_MINUTES: u32 = 5;

/// Which of the phone's two connections: each syncs one space.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SyncSpace {
    /// One's own tasks (Settings → Sync).
    Personal,
    /// The team's (Settings → Team).
    Team,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum AuthMode {
    None,
    Token,
    Oidc,
}

/// How this phone starts syncing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum JoinMode {
    /// Keep the phone's data and add the server's.
    Merge,
    /// Back up the phone's data, empty it, then take the server's.
    Replace,
}

/// Which side must be updated before syncing works again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum UpdateNeeded {
    /// The server runs a newer database version: update the app ("update to sync").
    App,
    /// The app is ahead: update the server.
    Server,
}

/// What a connection's page offers next.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SyncStep {
    /// No server yet: ask for its address (or, for a team, an invite link).
    Address,
    /// The server has not said yet how one signs in (it was not reached since the start).
    Asking,
    /// It wants a token.
    Token,
    /// It wants a sign-in with its identity provider.
    SignIn,
    /// One's own tasks: choose how to start (merge, or replace this phone's data).
    Start,
    Syncing,
    /// The team's: connected, but its server no longer counts this person in.
    NotOnTeam,
}

fn step_of(space: SyncSpace, s: &engine::SyncStatus) -> SyncStep {
    use taskmaster_core::AuthMode::{None as Open, Oidc, Token};
    if !s.configured {
        return SyncStep::Address;
    }
    match s.auth {
        _ if s.signed_in => {}
        Some(Token) => return SyncStep::Token,
        Some(Oidc) => return SyncStep::SignIn,
        None if !s.joined => return SyncStep::Asking,
        Some(Open) | None => {}
    }
    if !s.joined {
        return SyncStep::Start;
    }
    let left = s.team.is_none() && !s.syncing && s.last_sync_at.is_some();
    if space == SyncSpace::Team && left {
        SyncStep::NotOnTeam
    } else {
        SyncStep::Syncing
    }
}

/// What the sync and team screens show of their connection.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SyncStatus {
    pub step: SyncStep,
    pub configured: bool,
    pub url: String,
    pub device_name: String,
    /// What the server asks for; unknown until it was reached.
    pub auth: Option<AuthMode>,
    pub signed_in: bool,
    /// Whether the server held no data when this phone connected.
    pub server_empty: Option<bool>,
    pub joined: bool,
    pub syncing: bool,
    pub last_sync_at: Option<i64>,
    pub last_error: Option<String>,
    /// Local changes not on the server yet (counted up to 1000).
    pub pending: u32,
    /// The phone's clock is more than a minute off (sync corrects for it).
    pub clock_warning: bool,
    /// Set when the last round failed because the database versions differ. The phone
    /// keeps working offline meanwhile.
    pub update: Option<UpdateNeeded>,
    /// The team this connection's token is on: for the team's, the one whose space is open
    /// here (ADR 033); for one's own, a team its server happens to run.
    pub team_name: Option<String>,
    /// Who that token belongs to in that team.
    pub team_member: Option<String>,
    /// The team the server runs, whoever this phone is there: known before it signs in, and
    /// still when it is no longer a member (ADR 048).
    pub server_team: Option<String>,
    /// Something worth knowing that the next round does not undo: where edits the team never
    /// got were kept when its space closed.
    pub notice: Option<String>,
}

impl SyncStatus {
    fn new(space: SyncSpace, s: engine::SyncStatus, app_schema: u32) -> Self {
        let update = s.server_schema.map(|server| {
            if server > app_schema {
                UpdateNeeded::App
            } else {
                UpdateNeeded::Server
            }
        });
        Self {
            step: step_of(space, &s),
            configured: s.configured,
            url: s.url,
            device_name: s.device_name,
            auth: s.auth.map(|a| match a {
                taskmaster_core::AuthMode::None => AuthMode::None,
                taskmaster_core::AuthMode::Token => AuthMode::Token,
                taskmaster_core::AuthMode::Oidc => AuthMode::Oidc,
            }),
            signed_in: s.signed_in,
            server_empty: s.server_empty,
            joined: s.joined,
            syncing: s.syncing,
            last_sync_at: s.last_sync_at,
            // Told once, as the notice.
            last_error: s.last_error.filter(|e| Some(e) != s.notice.as_ref()),
            pending: s.pending,
            clock_warning: s.clock_warning,
            update,
            team_name: s.team.as_ref().map(|t| t.name.clone()),
            team_member: s.team.and_then(|t| t.me).map(|m| m.name),
            server_team: s.server_team,
            notice: s.notice,
        }
    }
}

/// Both connections at a glance, for the one sync button.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SyncHealth {
    /// Neither syncs.
    Off,
    /// A server or the app must be updated first.
    UpdateNeeded,
    /// The last round of one failed.
    Failed,
    Syncing,
    UpToDate,
}

/// What the sync button shows: the connection that needs looking at most. One that is not
/// set up does not count beside one that is.
#[uniffi::export]
pub fn sync_health(own: SyncStatus, team: SyncStatus) -> SyncHealth {
    let any = |f: fn(&SyncStatus) -> bool| [&own, &team].into_iter().any(|s| s.joined && f(s));
    if any(|s| s.update.is_some()) {
        SyncHealth::UpdateNeeded
    } else if any(|s| s.last_error.is_some()) {
        SyncHealth::Failed
    } else if any(|s| s.syncing) {
        SyncHealth::Syncing
    } else if any(|_| true) {
        SyncHealth::UpToDate
    } else {
        SyncHealth::Off
    }
}

/// What someone may do on their team (ADR 048).
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum TeamRole {
    /// Also invites people, changes roles and removes people.
    Admin,
    /// Edits everything of the team.
    Member,
    /// Reads everything and comments.
    Viewer,
}

impl From<MemberRole> for TeamRole {
    fn from(role: MemberRole) -> Self {
        match role {
            MemberRole::Admin => Self::Admin,
            MemberRole::Member => Self::Member,
            MemberRole::Viewer => Self::Viewer,
        }
    }
}

/// What an invite link offers (ADR 048), before it is used.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct InviteOffer {
    pub server: String,
    pub team: String,
    /// Who made it; `None` when it was made on the server itself.
    pub invited_by: Option<String>,
    /// Who joins with it.
    pub name: String,
    pub role: TeamRole,
    pub expires_at: i64,
    /// It adds a device to someone already on the team.
    pub for_device: bool,
    /// What this phone calls itself, unless the user picks another name.
    pub device_name: String,
}

/// This phone's place in the team whose space is open here.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TeamMembership {
    pub team: String,
    pub member: String,
    pub role: TeamRole,
    /// A team keeps an admin: this one cannot leave before making someone else one.
    pub only_admin: bool,
    /// One's own tasks sync with the team's server too: leaving ends that.
    pub own_tasks_there: bool,
}

/// The phone as its personal connection's engine sees it.
pub(crate) struct Personal<'a>(pub &'a Inner);

/// The phone as the team connection's engine sees it.
pub(crate) struct OnTeam<'a>(pub &'a Inner);

impl Host for Personal<'_> {
    fn store(&self) -> &dyn Replica {
        &self.0.store
    }

    fn account(&self) -> Option<SyncAccount> {
        self.0.account(Space::Personal)
    }

    fn save_account(&self, account: Option<SyncAccount>) -> Result<(), String> {
        self.0.save_account(Space::Personal, account)
    }

    fn known_token(&self, url: &str) -> Option<String> {
        lock(&self.0.accounts).known_token(Space::Personal, url)
    }

    fn sync_minutes(&self) -> u32 {
        SYNC_MINUTES
    }

    fn status_changed(&self, status: &engine::SyncStatus) {
        self.0.announce(SyncSpace::Personal, status);
    }

    fn backup_before_replace(&self, store: &mut Store) -> taskmaster_core::Result<()> {
        store.backup_to(self.0.backup_path("pre-replace"))
    }

    fn device_name(&self) -> String {
        self.0.device_name.clone()
    }

    /// Attachments are fetched when opened, not with every round.
    fn files(&self) -> Files {
        Files::OnDemand
    }

    fn synced(&self, client: &Client) {
        self.0.split_accounts(client);
        self.0.refresh_calendar(client, false);
    }
}

impl Host for OnTeam<'_> {
    fn space(&self) -> Space {
        Space::Team
    }

    fn store(&self) -> &dyn Replica {
        &self.0.team
    }

    fn account(&self) -> Option<SyncAccount> {
        self.0.account(Space::Team)
    }

    fn save_account(&self, account: Option<SyncAccount>) -> Result<(), String> {
        self.0.save_account(Space::Team, account)
    }

    fn known_token(&self, url: &str) -> Option<String> {
        lock(&self.0.accounts).known_token(Space::Team, url)
    }

    fn sync_minutes(&self) -> u32 {
        SYNC_MINUTES
    }

    fn status_changed(&self, status: &engine::SyncStatus) {
        self.0.announce(SyncSpace::Team, status);
    }

    fn backup_before_replace(&self, _store: &mut Store) -> taskmaster_core::Result<()> {
        Ok(())
    }

    fn device_name(&self) -> String {
        self.0.device_name.clone()
    }

    fn files(&self) -> Files {
        Files::OnDemand
    }

    fn open_team(&self, info: &TeamInfo) -> Result<(), String> {
        self.0.open_team(info).map_err(|e| e.to_string())
    }

    fn close_team(&self) -> Result<Option<String>, String> {
        self.0.close_team().map_err(|e| e.to_string())
    }
}

/// Runs `$body` with the engine and host of `$space`: the two hosts are types of their own.
macro_rules! on {
    ($inner:expr, $space:expr, |$engine:ident, $host:ident| $body:expr) => {
        match $space {
            SyncSpace::Personal => {
                let ($engine, $host): (&Engine, _) = (&$inner.engine, &Personal($inner));
                $body
            }
            SyncSpace::Team => {
                let ($engine, $host): (&Engine, _) = (&$inner.team_engine, &OnTeam($inner));
                $body
            }
        }
    };
}

impl Inner {
    fn account(&self, space: Space) -> Option<SyncAccount> {
        lock(&self.accounts).of(space).cloned()
    }

    fn save_account(&self, space: Space, account: Option<SyncAccount>) -> Result<(), String> {
        lock(&self.accounts).save(&self.dir, space, account)
    }

    fn sync_status(&self, space: SyncSpace) -> SyncStatus {
        let status = on!(self, space, |engine, host| engine.status(host));
        SyncStatus::new(space, status, self.app_schema)
    }

    fn announce(&self, space: SyncSpace, status: &engine::SyncStatus) {
        if let Some(listener) = self.listener() {
            let status = SyncStatus::new(space, status.clone(), self.app_schema);
            listener.sync_changed(space, status);
        }
    }

    /// After an update, a phone that kept no copy of a team learns from its server whether its
    /// one account is a member's, which then goes to both connections.
    fn split_accounts(&self, client: &Client) {
        if !lock(&self.accounts).unsplit() {
            return;
        }
        let Ok(info) = client.info() else {
            return;
        };
        let member = info.team.and_then(|t| t.me).is_some();
        let mut accounts = lock(&self.accounts);
        if accounts.split(Some(member)) {
            if let Err(e) = accounts.save_split(&self.dir) {
                eprintln!("cannot save the accounts: {e}");
            }
            drop(accounts);
            self.team_engine.kick();
        }
    }

    /// Ends an account step: its engine's answer, as the phone shows it.
    fn stepped(
        &self,
        space: SyncSpace,
        done: Result<engine::SyncStatus, EngineError>,
    ) -> AppResult<SyncStatus> {
        Ok(SyncStatus::new(space, done?, self.app_schema))
    }

    fn disconnect(&self, space: SyncSpace) -> AppResult<SyncStatus> {
        let status = self.stepped(
            space,
            on!(self, space, |engine, host| engine.disconnect(host)),
        )?;
        if space == SyncSpace::Personal {
            self.forget_calendar();
        }
        Ok(status)
    }

    pub(crate) fn finish_sign_in(
        &self,
        space: SyncSpace,
        server: &str,
        id_token: &str,
    ) -> AppResult<SyncStatus> {
        self.stepped(
            space,
            on!(self, space, |engine, host| {
                engine.finish_sign_in(host, server, id_token)
            }),
        )
    }

    pub(crate) fn sign_in_target(&self, space: SyncSpace) -> AppResult<(String, String, String)> {
        Ok(on!(self, space, |engine, host| engine.sign_in_target(host))?)
    }

    /// The client of one's own server, once this phone syncs with it.
    pub(crate) fn own_client(&self) -> Option<Client> {
        let account = self.account(Space::Personal).filter(|a| a.joined)?;
        Some(Client::new(&account.url, account.token))
    }
}

#[uniffi::export]
impl Core {
    pub fn sync_status(&self, space: SyncSpace) -> SyncStatus {
        self.inner.sync_status(space)
    }

    /// The status, after asking the server what it needs when that is not known yet
    /// (after a restart). Uses the network.
    pub fn sync_refresh(&self, space: SyncSpace) -> SyncStatus {
        let inner = &*self.inner;
        let status = on!(inner, space, |engine, host| engine.refresh(host));
        SyncStatus::new(space, status, inner.app_schema)
    }

    /// Saves the server's address after asking it how it authenticates. A server the other
    /// connection is signed in to needs no second token. Uses the network.
    pub fn sync_connect(&self, space: SyncSpace, url: String) -> AppResult<SyncStatus> {
        let inner = &*self.inner;
        inner.stepped(
            space,
            on!(inner, space, |engine, host| engine.connect(host, &url)),
        )
    }

    /// Saves a token made on the server, after checking it. A team syncs from there: it has
    /// nothing to merge. Uses the network.
    pub fn sync_set_token(&self, space: SyncSpace, token: String) -> AppResult<SyncStatus> {
        let inner = &*self.inner;
        inner.stepped(
            space,
            on!(inner, space, |engine, host| {
                engine.set_token(host, &token)
            }),
        )
    }

    /// Starts syncing one's own tasks. Uses the network.
    pub fn sync_join(&self, mode: JoinMode) -> AppResult<SyncStatus> {
        let mode = match mode {
            JoinMode::Merge => engine::JoinMode::Merge,
            JoinMode::Replace => engine::JoinMode::Replace,
        };
        let inner = &*self.inner;
        inner.stepped(
            SyncSpace::Personal,
            inner.engine.join(&Personal(inner), mode),
        )
    }

    /// Asks the background loops for a round soon (the app came to the front).
    pub fn sync_kick(&self) {
        self.inner.engine.kick();
        self.inner.team_engine.kick();
    }

    /// Syncs one space now and returns when done. Blocks on the network: never call it on the
    /// main thread.
    pub fn sync_now(&self, space: SyncSpace) -> SyncStatus {
        let inner = &*self.inner;
        let status = on!(inner, space, |engine, host| engine.sync_now(host));
        SyncStatus::new(space, status, inner.app_schema)
    }

    /// Syncs both spaces now and returns when done (pull to refresh, background refresh), one
    /// server's slowness not holding the other's space up. The listener hears how each went.
    /// Blocks on the network: never call it on the main thread.
    pub fn sync_all(&self) {
        if lock(&self.inner.accounts).unsplit() {
            // The first round may find the account to be the team's too.
            self.sync_now(SyncSpace::Personal);
            self.sync_now(SyncSpace::Team);
            return;
        }
        std::thread::scope(|s| {
            s.spawn(|| self.sync_now(SyncSpace::Team));
            self.sync_now(SyncSpace::Personal);
        });
    }

    /// Stops syncing a space and forgets its server. One's own tasks stay on the phone. The
    /// team's copy goes, once edits its server never got are kept; one stays on the team.
    pub fn sync_disconnect(&self, space: SyncSpace) -> AppResult<SyncStatus> {
        self.inner.disconnect(space)
    }

    // -----------------------------------------------------------------------------------
    // The team (ADR 048)

    /// What an invite link offers. Uses nothing but the network.
    pub fn preview_invite(&self, link: String) -> AppResult<InviteOffer> {
        let inner = &*self.inner;
        let offer = (inner.team_engine).preview_invite(&OnTeam(inner), &link)?;
        let invite = offer.invite;
        Ok(InviteOffer {
            server: offer.server,
            team: invite.team,
            invited_by: Some(invite.invited_by).filter(|by| by != "the server"),
            name: invite.name,
            role: invite.role.into(),
            expires_at: invite.expires_at,
            for_device: invite.for_device,
            device_name: offer.device_name,
        })
    }

    /// Joins a team with an invite link, as `device_name` (empty: this phone's name). One's own
    /// tasks and the server they sync with, if any, are left alone. Uses the network.
    pub fn join_team(&self, link: String, device_name: String) -> AppResult<SyncStatus> {
        let inner = &*self.inner;
        let joined = (inner.team_engine).join_team(&OnTeam(inner), &link, &device_name);
        inner.stepped(SyncSpace::Team, joined)
    }

    /// Leaves the team: the server takes this member out, which signs out every device of
    /// theirs, then this phone's copy goes. One's own tasks stay on the phone; when they synced
    /// with the same server that ends too, its token being gone. Uses the network.
    pub fn leave_team(&self) -> AppResult<SyncStatus> {
        let inner = &*self.inner;
        if lock(&inner.team).is_none() {
            return Err(AppError::Invalid {
                message: "this phone is not on a team".into(),
            });
        }
        let own_too = engine::leave_team(
            (&inner.team_engine, &OnTeam(inner)),
            (&inner.engine, &Personal(inner)),
        )?;
        let status = inner.disconnect(SyncSpace::Team);
        if own_too {
            inner.disconnect(SyncSpace::Personal)?;
        }
        status
    }

    /// This phone's place in the team; `None` while no team is open here.
    pub fn team_membership(&self) -> AppResult<Option<TeamMembership>> {
        let inner = &*self.inner;
        let data = inner.data()?;
        let Some((team, me)) = data.team.as_ref().and_then(|t| Some((t, t.me.as_ref()?))) else {
            return Ok(None);
        };
        // The team's own row is newer than what the server said at the last round.
        let row = data.members.iter().find(|m| m.id == me.id);
        let role = row.map_or(me.role, |m| m.role);
        let mut admins = data.members.iter().filter(|m| m.role == MemberRole::Admin);
        let only_admin = role == MemberRole::Admin && admins.all(|m| m.id == me.id);
        let own = inner.account(Space::Personal).filter(|a| a.joined);
        Ok(Some(TeamMembership {
            team: team.name.clone(),
            member: row.map_or_else(|| me.name.clone(), |m| m.name.clone()),
            role: role.into(),
            only_admin,
            own_tasks_there: own.is_some_and(|own| {
                inner
                    .account(Space::Team)
                    .is_some_and(|team| team.url == own.url)
            }),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(joined: bool) -> SyncStatus {
        let status = engine::SyncStatus {
            joined,
            ..engine::SyncStatus::default()
        };
        SyncStatus::new(SyncSpace::Personal, status, 17)
    }

    #[test]
    fn the_older_side_is_the_one_to_update() {
        let update = |server| {
            SyncStatus::new(
                SyncSpace::Personal,
                engine::SyncStatus {
                    server_schema: server,
                    ..engine::SyncStatus::default()
                },
                17,
            )
            .update
        };
        assert_eq!(update(None), None);
        assert_eq!(update(Some(18)), Some(UpdateNeeded::App));
        assert_eq!(update(Some(16)), Some(UpdateNeeded::Server));
    }

    #[test]
    fn the_sync_button_shows_the_connection_that_needs_looking_at() {
        let (off, on) = (status(false), status(true));
        let failed = SyncStatus {
            last_error: Some("down".into()),
            ..on.clone()
        };
        let syncing = SyncStatus {
            syncing: true,
            ..on.clone()
        };
        let behind = SyncStatus {
            update: Some(UpdateNeeded::Server),
            ..failed.clone()
        };
        let health = |own: &SyncStatus, team: &SyncStatus| {
            let one = sync_health(own.clone(), team.clone());
            assert_eq!(one, sync_health(team.clone(), own.clone()));
            one
        };
        assert_eq!(health(&off, &off), SyncHealth::Off);
        // Only on a team, or only with a server of one's own.
        assert_eq!(health(&off, &on), SyncHealth::UpToDate);
        assert_eq!(health(&on, &syncing), SyncHealth::Syncing);
        assert_eq!(health(&syncing, &failed), SyncHealth::Failed);
        assert_eq!(health(&failed, &behind), SyncHealth::UpdateNeeded);
    }

    #[test]
    fn each_page_offers_its_next_step() {
        use taskmaster_core::AuthMode as Auth;
        let mut s = engine::SyncStatus::default();
        let both = |s: &engine::SyncStatus| {
            [SyncSpace::Personal, SyncSpace::Team].map(|space| step_of(space, s))
        };
        assert_eq!(both(&s), [SyncStep::Address; 2]);
        s.configured = true;
        assert_eq!(both(&s), [SyncStep::Asking; 2]);
        s.auth = Some(Auth::Oidc);
        assert_eq!(both(&s), [SyncStep::SignIn; 2]);
        s.auth = Some(Auth::Token);
        assert_eq!(both(&s), [SyncStep::Token; 2]);
        s.signed_in = true;
        assert_eq!(step_of(SyncSpace::Personal, &s), SyncStep::Start);
        s.joined = true;
        assert_eq!(
            both(&s),
            [SyncStep::Syncing; 2],
            "the first round is to come"
        );
        s.last_sync_at = Some(1);
        assert_eq!(both(&s), [SyncStep::Syncing, SyncStep::NotOnTeam]);
        // Started again offline: nothing is known of the server, and nothing needed.
        s.auth = None;
        s.last_sync_at = None;
        assert_eq!(both(&s), [SyncStep::Syncing; 2]);
        // Its token went missing.
        s.signed_in = false;
        s.auth = Some(Auth::Token);
        assert_eq!(both(&s), [SyncStep::Token; 2]);
        // A server that asks for nothing.
        s.auth = Some(Auth::None);
        s.joined = false;
        assert_eq!(step_of(SyncSpace::Personal, &s), SyncStep::Start);
    }

    #[test]
    fn a_notice_is_not_told_twice() {
        let told = engine::SyncStatus {
            last_error: Some("kept in backups/x".into()),
            notice: Some("kept in backups/x".into()),
            ..engine::SyncStatus::default()
        };
        let shown = SyncStatus::new(SyncSpace::Team, told, 17);
        assert!(shown.last_error.is_none() && shown.notice.is_some());
    }
}
