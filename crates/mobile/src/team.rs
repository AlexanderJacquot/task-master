//! The team space on the phone (ADR 033, ADR 040): a second database beside the personal
//! one, opened when the team's server says this phone's token there belongs to a member, synced
//! over a connection of its own (ADR 055), and closed (its copy deleted) when the membership ends.
//!
//! Every read and write goes through the core's [`Spaces`]: reads see both spaces as one,
//! the way the desktop merges them, and a write lands in the space that owns its rows.

use std::collections::HashSet;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::Weak;

use taskmaster_core::{
    ATTACHMENTS_DIR, Changes, Command, Id, Member, Snapshot, Space, Spaces, SpacesHistory, Status,
    Store, Task, TeamInfo, now_ms, workflow_of,
};

use crate::accounts::Accounts;
use crate::{AppError, AppResult, BACKUPS, DATABASE, Inner, lock};

/// The team space's folder inside the app's, holding its database and attachments.
const TEAM_DIR: &str = "team";
/// Who this copy of the team space writes as, so it opens offline at the next start.
const TEAM_MEMBER: &str = "member.json";

pub(crate) type Borrowed<'a> = Spaces<&'a mut Store, &'a mut Store, &'a mut SpacesHistory>;

/// Both spaces' live rows as one snapshot, as the desktop merges them: the team's tasks,
/// projects, epics, tags, attachments, notes and comments next to the personal ones, team
/// tasks carrying this person's Today picks. Statuses are the personal workflow's plus
/// any the team added (the defaults share their ids in every space).
pub(crate) struct Data {
    pub snapshot: Snapshot,
    /// Ids of the rows that live in the team space.
    pub team_ids: HashSet<Id>,
    /// The team's statuses, in its order; empty without a team.
    pub team_statuses: Vec<Status>,
    /// Statuses only the team has (left out of personal boards and pickers).
    pub team_only_statuses: HashSet<Id>,
    pub members: Vec<Member>,
    /// The team, and the member this phone writes as; `None` without a team.
    pub team: Option<TeamInfo>,
}

impl Deref for Data {
    type Target = Snapshot;
    fn deref(&self) -> &Snapshot {
        &self.snapshot
    }
}

impl Data {
    pub fn is_team(&self, id: &str) -> bool {
        self.team_ids.contains(id)
    }

    /// The member this phone writes as in the team space.
    pub fn me(&self) -> Option<&str> {
        self.team
            .as_ref()
            .and_then(|t| t.me.as_ref())
            .map(|m| m.id.as_str())
    }

    pub fn member_name(&self, id: &str) -> Option<String> {
        self.members
            .iter()
            .find(|m| m.id == id)
            .map(|m| m.name.clone())
    }

    /// The columns a task can take: its project's own (board steps), else the global ones,
    /// of the team for a team task.
    pub fn statuses_for(&self, task: &Task) -> Vec<&Status> {
        self.columns_of(self.is_team(&task.id), task.project_id.as_deref())
    }

    /// The columns of a project (none: the global ones) in the team or personal space.
    pub fn columns_of(&self, team: bool, project_id: Option<&str>) -> Vec<&Status> {
        if team {
            workflow_of(&self.team_statuses, project_id)
        } else {
            workflow_of(&self.snapshot.statuses, project_id)
                .into_iter()
                .filter(|s| !self.team_only_statuses.contains(&s.id))
                .collect()
        }
    }
}

fn merge<T>(mine: &mut Vec<T>, theirs: Vec<T>, id: impl Fn(&T) -> &str, ids: &mut HashSet<Id>) {
    let team: HashSet<String> = theirs.iter().map(|t| id(t).to_owned()).collect();
    mine.retain(|t| !team.contains(id(t)));
    ids.extend(team);
    mine.extend(theirs);
}

impl Inner {
    /// Runs `f` over both spaces, locking history, then the personal store, then the
    /// team's: the one order every caller keeps (the desktop's too).
    pub(crate) fn with_spaces<T>(
        &self,
        f: impl FnOnce(&mut Borrowed<'_>) -> AppResult<T>,
    ) -> AppResult<T> {
        let mut history = lock(&self.history);
        let mut store = lock(&self.store);
        let mut team = lock(&self.team);
        let mut spaces = Spaces::borrowed(&mut store, team.as_mut(), &mut history);
        f(&mut spaces)
    }

    /// Both spaces as one, for reading.
    pub(crate) fn data(&self) -> AppResult<Data> {
        let info = lock(&self.team_info).clone();
        self.with_spaces(|spaces| {
            let mut snapshot = spaces.snapshot()?;
            let mut data = Data {
                team_ids: HashSet::new(),
                team_statuses: Vec::new(),
                team_only_statuses: HashSet::new(),
                members: Vec::new(),
                team: None,
                snapshot: Snapshot::default(),
            };
            if let Some(team) = spaces.team_snapshot()? {
                let ids = &mut data.team_ids;
                merge(&mut snapshot.tasks, team.tasks, |t| &t.id, ids);
                merge(&mut snapshot.projects, team.projects, |t| &t.id, ids);
                merge(&mut snapshot.epics, team.epics, |t| &t.id, ids);
                merge(&mut snapshot.tags, team.tags, |t| &t.id, ids);
                merge(&mut snapshot.attachments, team.attachments, |t| &t.id, ids);
                merge(&mut snapshot.notes, team.notes, |t| &t.id, ids);
                merge(
                    &mut snapshot.note_folders,
                    team.note_folders,
                    |t| &t.id,
                    ids,
                );
                merge(&mut snapshot.comments, team.comments, |t| &t.id, ids);
                for status in &team.statuses {
                    if !snapshot.statuses.iter().any(|s| s.id == status.id) {
                        data.team_only_statuses.insert(status.id.clone());
                        snapshot.statuses.push(status.clone());
                    }
                }
                data.team_statuses = team.statuses;
                data.members = team.members;
                data.team = info;
            }
            data.snapshot = snapshot;
            Ok(data)
        })
    }

    /// Runs `commands` as one undoable edit in the spaces that own their rows. `space`
    /// says where rows without a container go (a tag, an Inbox task); `None` is personal.
    pub(crate) fn execute(
        &self,
        commands: Vec<Command>,
        space: Option<Space>,
    ) -> AppResult<Changes> {
        self.with_spaces(|spaces| Ok(spaces.execute(commands, space)?))
    }

    pub(crate) fn team_dir(&self) -> PathBuf {
        self.dir.join(TEAM_DIR)
    }

    /// The member this phone's saved copy of the team space writes as, if there is one.
    fn saved_team(&self) -> Option<TeamInfo> {
        let bytes = std::fs::read(self.team_dir().join(TEAM_MEMBER)).ok()?;
        serde_json::from_slice::<TeamInfo>(&bytes)
            .ok()
            .filter(|t| t.me.is_some())
    }

    /// Opens this phone's copy of the team space at start, before any server is reached,
    /// so team work is there offline. Nothing happens without a saved copy. A phone updated
    /// from when one account served both spaces is known by that copy to be a member's.
    pub(crate) fn open_saved_team(&self) {
        let Some(info) = self.saved_team() else {
            return;
        };
        let left_over = {
            let mut accounts = lock(&self.accounts);
            accounts.split(Some(true));
            accounts.no_team()
        };
        if left_over {
            return;
        }
        match self.open_team(&info) {
            Ok(()) => self.team_engine.set_team(Some(info)),
            Err(e) => eprintln!("cannot open the team space: {e}"),
        }
    }

    /// At the start of the process that syncs, which alone changes the accounts: writes down
    /// that they are split, and removes a copy of the team space no connection is left for (its
    /// closing was cut short).
    pub(crate) fn settle_accounts(&self) {
        let no_team = {
            let mut accounts = lock(&self.accounts);
            // Without an account there is nothing to split, now or later.
            accounts.split(None);
            if let Err(e) = accounts.save_split(&self.dir) {
                eprintln!("cannot save the accounts: {e}");
            }
            accounts.no_team()
        };
        if no_team && let Some(info) = self.saved_team() {
            // Opened first: edits the server never got are kept.
            if let Err(e) = self.open_team(&info).and_then(|()| self.close_team()) {
                eprintln!("cannot close the team space: {e}");
            }
        }
    }

    /// For a process that does not sync itself (a widget outlives many of the app's changes):
    /// opens the team space the app joined meanwhile, or lets go of the one it left.
    pub(crate) fn follow_app(&self) {
        if lock(&self.kicks).is_none() {
            return;
        }
        // As the app has them; unreadable for a moment, they stay as they were.
        if let Ok(accounts) = Accounts::load(&self.dir) {
            *lock(&self.accounts) = accounts;
        }
        let open = lock(&self.team).is_some();
        match (open, self.saved_team()) {
            (false, Some(_)) => self.open_saved_team(),
            (true, None) => {
                lock(&self.history).forget_team();
                *lock(&self.team) = None;
                *lock(&self.team_info) = None;
                self.team_engine.set_team(None);
            }
            _ => {}
        }
    }

    /// Keeps what the server said of the team and this member, for a start offline. Written
    /// only when it changed: widgets open the space too.
    fn save_team_info(&self, info: &TeamInfo) -> AppResult<()> {
        if self.saved_team().as_ref() == Some(info) {
            return Ok(());
        }
        let dir = self.team_dir();
        let json =
            serde_json::to_vec_pretty(info).map_err(|e| AppError::internal(e.to_string()))?;
        let tmp = dir.join(format!("{TEAM_MEMBER}.tmp"));
        std::fs::write(&tmp, json).map_err(|e| AppError::internal(e.to_string()))?;
        std::fs::rename(&tmp, dir.join(TEAM_MEMBER)).map_err(|e| AppError::internal(e.to_string()))
    }

    /// Opens this phone's copy of the team space as the member `info` names; when it is
    /// open already, only what the server says of them is kept.
    pub(crate) fn open_team(&self, info: &TeamInfo) -> AppResult<()> {
        let Some(me) = info.me.clone() else {
            return Ok(());
        };
        if lock(&self.team).is_some() {
            // The team may have been renamed, their role changed (ADR 048).
            let known = lock(&self.team_info).replace(info.clone());
            if known.as_ref() != Some(info) {
                self.save_team_info(info)?;
            }
            return Ok(());
        }
        let dir = self.team_dir();
        std::fs::create_dir_all(&dir).map_err(|e| AppError::internal(e.to_string()))?;
        let mut store = Store::open(dir.join(DATABASE))?.with_files(dir.join(ATTACHMENTS_DIR));
        self.save_team_info(info)?;
        store.set_author(Some(me.id));
        // Repairs are the personal space's job; the team space takes what the server has.
        store.set_repairs(false);
        let changes = store.subscribe();
        *lock(&self.team) = Some(store);
        *lock(&self.team_info) = Some(info.clone());
        let weak: Weak<Inner> = self.this.clone();
        std::thread::Builder::new()
            .name("team-events".into())
            .spawn(move || {
                for _changed in changes {
                    let Some(inner) = weak.upgrade() else { return };
                    inner.team_engine.local_change();
                    if let Some(listener) = inner.listener() {
                        listener.data_changed();
                    }
                }
            })
            .map_err(|e| AppError::internal(e.to_string()))?;
        if let Some(listener) = self.listener() {
            listener.data_changed();
        }
        Ok(())
    }

    /// Closes the team space and deletes this phone's copy: the server keeps the team's
    /// data, and joining again pulls it back. Edits it never got are first saved to
    /// `backups/`, whose file is returned; when that fails, the space stays open. The undo
    /// history forgets its part.
    pub(crate) fn close_team(&self) -> AppResult<Option<String>> {
        let (closed, kept) = {
            let mut history = lock(&self.history);
            let mut team = lock(&self.team);
            let backup = self.backup_path("team-unsent");
            let kept = match team.as_ref() {
                Some(store) => store.backup_unsent(&backup)?,
                None => false,
            };
            history.forget_team();
            (team.take(), kept.then(|| self.shown(&backup)))
        };
        *lock(&self.team_info) = None;
        if closed.is_none() {
            return Ok(None);
        }
        drop(closed); // closes the database before its folder goes
        let dir = self.team_dir();
        if let Err(e) = std::fs::remove_dir_all(&dir)
            && e.kind() != std::io::ErrorKind::NotFound
        {
            eprintln!("cannot delete {}: {e}", dir.display());
        }
        if let Some(listener) = self.listener() {
            listener.data_changed();
        }
        Ok(kept)
    }

    /// A new file in `backups/`.
    pub(crate) fn backup_path(&self, label: &str) -> PathBuf {
        self.dir
            .join(BACKUPS)
            .join(format!("{label}-{}.sqlite", now_ms()))
    }

    /// A file of the app's folder as the user reads it: the rest of the path means nothing on
    /// a phone.
    fn shown(&self, path: &Path) -> String {
        let inside = path.strip_prefix(&self.dir).unwrap_or(path);
        format!("this app's folder: {}", inside.display())
    }

    /// The attachment folder of a space (the team's for team rows).
    pub(crate) fn files(&self, team: bool) -> Option<taskmaster_core::FileStore> {
        if team {
            lock(&self.team).as_ref()?.files().ok().cloned()
        } else {
            lock(&self.store).files().ok().cloned()
        }
    }
}
