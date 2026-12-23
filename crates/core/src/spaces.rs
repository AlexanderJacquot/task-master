//! Spaces (docs/adr/033-team-spaces.md): the personal database and, when the server runs
//! with `TM_TEAM=on`, the team's. Each is a whole [`Store`] (its own ops log, clocks and
//! sync cursors); this layer routes commands to the space that owns their rows, merges
//! reads, and keeps one undo history across both.
//!
//! Without a team it is a pass-through over the personal store.
//!
//! Rules:
//! - Every row lives in exactly one space. A personal row may point at a team row (a time
//!   block, an agent session, a meeting, a note or a terminal session on a team task); a
//!   team row never points at a personal one.
//! - A team task's Today pick is personal: front ends write `today_on` on any task, and
//!   for a team task it becomes a [`TaskMark`] in the personal space. Front ends read it
//!   back as the task's `today_on`.
//! - Each command writes one space. A batch whose commands belong to both is run as one
//!   batch per space (team first, so personal rows can point at rows it creates), and
//!   undone together.

use std::borrow::{Borrow, BorrowMut};
use std::collections::{BTreeMap, HashMap, HashSet};

use crate::boards::{
    Board, BoardCard, BoardComment, BoardCommentChange, BoardContent, BoardHit, BoardOwner,
    BoardTemplate, ConnectorEnd, ElementKind, NewBoard, NewBoardComment, NewBoardElement,
};
use crate::commands::{
    Command, NewAttachment, NewEpic, NewProject, NewStatus, NewTag, NewTask, TaskChange,
};
use crate::error::{Error, Result};
use crate::model::{Id, Snapshot, Space, Status, StatusCategory, Task};
use crate::notes::NewNote;
use crate::store::{Changes, Store};

/// The spaces' shared undo history: which spaces each undoable action wrote. Adapters
/// that keep their stores apart (each behind its own lock) keep one of these next to them
/// and build a borrowed [`Spaces`] for each call.
#[derive(Debug, Default)]
pub struct SpacesHistory {
    /// Oldest first; one entry per action.
    undo: Vec<Vec<Space>>,
    redo: Vec<Vec<Space>>,
}

impl SpacesHistory {
    /// Forgets the team's part of every action (the team space is gone).
    pub fn forget_team(&mut self) {
        for stack in [&mut self.undo, &mut self.redo] {
            for action in stack.iter_mut() {
                action.retain(|s| *s == Space::Personal);
            }
            stack.retain(|a| !a.is_empty());
        }
    }
}

/// The user's spaces: owned stores ([`Spaces::new`]), or stores an adapter holds and lends
/// for one call ([`Spaces::borrowed`]).
pub struct Spaces<P = Store, T = Store, H = SpacesHistory> {
    personal: P,
    team: Option<T>,
    history: H,
}

impl Spaces {
    pub fn new(personal: Store) -> Self {
        Self {
            personal,
            team: None,
            history: SpacesHistory::default(),
        }
    }
}

impl<'a> Spaces<&'a mut Store, &'a mut Store, &'a mut SpacesHistory> {
    /// Spaces over stores the caller holds (locked) for the length of one call.
    pub fn borrowed(
        personal: &'a mut Store,
        team: Option<&'a mut Store>,
        history: &'a mut SpacesHistory,
    ) -> Self {
        Self {
            personal,
            team,
            history,
        }
    }
}

impl<P, T, H> Spaces<P, T, H>
where
    P: BorrowMut<Store>,
    T: BorrowMut<Store>,
    H: BorrowMut<SpacesHistory>,
{
    pub fn personal(&self) -> &Store {
        self.personal.borrow()
    }

    pub fn personal_mut(&mut self) -> &mut Store {
        self.personal.borrow_mut()
    }

    pub fn team(&self) -> Option<&Store> {
        self.team.as_ref().map(Borrow::borrow)
    }

    pub fn team_mut(&mut self) -> Option<&mut Store> {
        self.team.as_mut().map(BorrowMut::borrow_mut)
    }

    pub fn has_team(&self) -> bool {
        self.team.is_some()
    }

    fn hist(&self) -> &SpacesHistory {
        self.history.borrow()
    }

    fn hist_mut(&mut self) -> &mut SpacesHistory {
        self.history.borrow_mut()
    }

    /// The store of `space`; an error for the team when there is none.
    pub fn store(&self, space: Space) -> Result<&Store> {
        match space {
            Space::Personal => Ok(self.personal()),
            Space::Team => self.team().ok_or_else(no_team),
        }
    }

    pub fn store_mut(&mut self, space: Space) -> Result<&mut Store> {
        match space {
            Space::Personal => Ok(self.personal_mut()),
            Space::Team => self.team_mut().ok_or_else(no_team),
        }
    }

    /// Adds the team space (its database opened by the adapter).
    pub fn attach_team(&mut self, team: T) {
        self.team = Some(team);
    }

    /// Removes the team space (the user left the team, or the server turned it off), and
    /// forgets its part of the undo history.
    pub fn detach_team(&mut self) -> Option<T> {
        self.hist_mut().forget_team();
        self.team.take()
    }

    /// The space whose database holds the row `id`, preferring a live copy (a row shared
    /// to the team stays deleted in the personal space under the same id).
    pub fn space_of(&self, id: &str) -> Result<Option<Space>> {
        if let Some(team) = self.team() {
            if team.holds(id, true)? {
                return Ok(Some(Space::Team));
            }
            if self.personal().holds(id, true)? {
                return Ok(Some(Space::Personal));
            }
            if team.holds(id, false)? {
                return Ok(Some(Space::Team));
            }
        }
        Ok(self.personal().holds(id, false)?.then_some(Space::Personal))
    }

    // -----------------------------------------------------------------------------------
    // Reads

    /// The personal space's live entities. Without a team this is [`Store::snapshot`];
    /// with one, time blocks and agent sessions on team tasks are kept while the task is
    /// live there.
    pub fn snapshot(&self) -> Result<Snapshot> {
        let Some(team) = self.team() else {
            return self.personal().snapshot();
        };
        let mut snapshot = self.personal().snapshot_keeping_task_rows()?;
        let mut live: HashSet<Id> = snapshot.tasks.iter().map(|t| t.id.clone()).collect();
        live.extend(team.live_task_ids()?);
        snapshot.time_blocks.retain(|b| live.contains(&b.task_id));
        snapshot
            .agent_sessions
            .retain(|s| live.contains(&s.task_id));
        Ok(snapshot)
    }

    /// The team space's live entities, team tasks carrying this person's Today picks.
    /// `None` without a team.
    pub fn team_snapshot(&self) -> Result<Option<Snapshot>> {
        let Some(team) = self.team() else {
            return Ok(None);
        };
        let mut snapshot = team.snapshot()?;
        let marks = self.marks()?;
        for task in &mut snapshot.tasks {
            task.today_on = marks.get(&task.id).cloned().flatten();
        }
        // Personal entities never live in the team space.
        snapshot.time_blocks.clear();
        snapshot.agent_sessions.clear();
        snapshot.meetings.clear();
        snapshot.terminal_sessions.clear();
        snapshot.views.clear();
        Ok(Some(snapshot))
    }

    /// Live task ids matching `text`, personal ones first.
    pub fn search(&self, text: &str, limit: u32) -> Result<Vec<Id>> {
        let mut ids = self.personal().search(text, limit)?;
        if let Some(team) = self.team() {
            ids.extend(team.search(text, limit)?);
            ids.truncate(limit as usize);
        }
        Ok(ids)
    }

    /// Notes matching `text` in both spaces, personal ones first.
    pub fn search_notes(&self, text: &str, limit: u32) -> Result<Vec<crate::notes::NoteHit>> {
        let mut hits = self.personal().search_notes(text, limit)?;
        if let Some(team) = self.team() {
            hits.extend(team.search_notes(text, limit)?);
            hits.truncate(limit as usize);
        }
        Ok(hits)
    }

    /// Everything live on a board, from the space that owns it.
    pub fn board_elements(&self, board_id: &str) -> Result<BoardContent> {
        let space = self.space_of(board_id)?.unwrap_or_default();
        self.known_refs(self.store(space)?.board_elements(board_id)?)
    }

    /// What changed on a board since an earlier read, from the space that owns it.
    pub fn board_changes(&self, board_id: &str, after_seq: i64) -> Result<BoardContent> {
        let space = self.space_of(board_id)?.unwrap_or_default();
        self.known_refs(self.store(space)?.board_changes(board_id, after_seq)?)
    }

    /// Takes the rows another space has out of `unknown_refs`.
    fn known_refs(&self, mut content: BoardContent) -> Result<BoardContent> {
        let mut unknown = Vec::new();
        for id in std::mem::take(&mut content.unknown_refs) {
            if self.space_of(&id)?.is_none() {
                unknown.push(id);
            }
        }
        content.unknown_refs = unknown;
        Ok(content)
    }

    /// Boards matching `text` in both spaces, personal ones first.
    pub fn search_boards(&self, text: &str, limit: u32) -> Result<Vec<BoardHit>> {
        let mut hits = self.personal().search_boards(text, limit)?;
        if let Some(team) = self.team() {
            hits.extend(team.search_boards(text, limit)?);
            hits.truncate(limit as usize);
        }
        Ok(hits)
    }

    /// The boards of both spaces with a card of a task or a note: a personal board may show
    /// the team's.
    pub fn boards_showing(&self, ref_id: &str) -> Result<Vec<BoardCard>> {
        let mut cards = self.personal().boards_showing(ref_id)?;
        if let Some(team) = self.team() {
            cards.extend(team.boards_showing(ref_id)?);
        }
        Ok(cards)
    }

    /// A task's activity, from the space that owns it.
    pub fn task_activity(&self, task_id: &str, limit: u32) -> Result<Vec<crate::Activity>> {
        let space = self.space_of(task_id)?.unwrap_or(Space::Personal);
        self.store(space)?.task_activity(task_id, limit)
    }

    /// This person's Today picks on team tasks, by task id.
    fn marks(&self) -> Result<HashMap<Id, Option<String>>> {
        Ok(self
            .personal()
            .task_marks()?
            .into_iter()
            .map(|m| (m.id, m.today_on))
            .collect())
    }

    // -----------------------------------------------------------------------------------
    // Writes

    /// Runs `commands` as one undoable action. `space` says where commands that create
    /// rows without a container go (a tag, a status, a top-level project, note or board
    /// folder, a board, an Inbox task); `None` is the personal space. Everything else follows the rows it
    /// names.
    pub fn execute(&mut self, commands: Vec<Command>, space: Option<Space>) -> Result<Changes> {
        if self.team.is_none() {
            let team_only = commands.iter().any(|c| {
                matches!(
                    c,
                    Command::CreateMember { .. }
                        | Command::UpdateMember { .. }
                        | Command::DeleteMember { .. }
                )
            });
            if space == Some(Space::Team) || team_only {
                return Err(no_team());
            }
            let changes = self.personal_mut().execute_all(commands)?;
            self.record(&[(Space::Personal, &changes)]);
            return Ok(changes);
        }
        let (team_cmds, personal_cmds) = self.split(commands, space.unwrap_or_default())?;
        self.check_role(&team_cmds)?;
        let mut written = Vec::new();
        if !team_cmds.is_empty() {
            // Files are stored in the personal space's folder first; a team attachment's
            // content goes along to the team's (content-addressed, so a copy is the same).
            self.copy_files_to_team(&team_cmds)?;
            let changes = mark_team(self.store_mut(Space::Team)?.execute_all(team_cmds)?);
            written.push((Space::Team, changes));
        }
        if !personal_cmds.is_empty() {
            let linked = self.linked_rows(&personal_cmds)?;
            match self.personal_mut().execute_linked(personal_cmds, linked) {
                Ok(changes) => written.push((Space::Personal, changes)),
                Err(e) => {
                    // Keep the action whole: take back the team part already written.
                    if let Some((Space::Team, changes)) = written.first()
                        && changes.batch_id.is_some()
                        && let Some(team) = self.team_mut()
                    {
                        team.undo()?;
                    }
                    return Err(e);
                }
            }
        }
        let parts: Vec<(Space, &Changes)> = written.iter().map(|(s, c)| (*s, c)).collect();
        self.record(&parts);
        let merged = merge(written.into_iter().map(|(_, c)| c));
        self.present(merged)
    }

    /// Whether this person only reads the team space and comments (ADR 048).
    pub fn team_read_only(&self) -> bool {
        self.team()
            .and_then(Store::author_role)
            .is_some_and(|role| !role.can_edit())
    }

    /// Refuses what the server would refuse from a viewer (ADR 048), before it is written:
    /// an edit it never takes would sit in the outbox and stop the team's sync. The server
    /// stays the one that enforces roles; this only spares a device a dead end.
    fn check_role(&self, team_cmds: &[Command]) -> Result<()> {
        if team_cmds.is_empty() || !self.team_read_only() {
            return Ok(());
        }
        for command in team_cmds {
            let allowed = match command {
                // The store lets only its author change or delete a comment.
                Command::CreateComment { .. }
                | Command::UpdateComment { .. }
                | Command::DeleteComment { .. }
                | Command::CreateBoardComment { .. }
                | Command::DeleteBoardComment { .. } => true,
                // Members resolve anyone's thread; a viewer, their own.
                Command::UpdateBoardComment { id, .. } => {
                    let team = self.store(Space::Team)?;
                    team.board_comment_author(id)?.as_deref() == team.author()
                }
                _ => false,
            };
            if !allowed {
                return Err(viewer_only());
            }
        }
        Ok(())
    }

    fn copy_files_to_team(&self, commands: &[Command]) -> Result<()> {
        let (Some(team), Ok(from)) = (self.team(), self.personal().files()) else {
            return Ok(());
        };
        let Ok(to) = team.files() else {
            return Ok(());
        };
        for command in commands {
            if let Command::CreateAttachment { attachment } = command
                && !to.contains(&attachment.hash)
                && from.contains(&attachment.hash)
            {
                to.put_file(from.path(&attachment.hash)?)?;
            }
        }
        Ok(())
    }

    /// Undoes the last action, in every space it wrote. `None` when there is none.
    pub fn undo(&mut self) -> Result<Option<Changes>> {
        self.step(true)
    }

    /// Re-applies the last undone action.
    pub fn redo(&mut self) -> Result<Option<Changes>> {
        self.step(false)
    }

    pub fn can_undo(&self) -> bool {
        !self.hist().undo.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.hist().redo.is_empty()
    }

    fn step(&mut self, undo: bool) -> Result<Option<Changes>> {
        let action = if undo {
            self.hist_mut().undo.pop()
        } else {
            self.hist_mut().redo.pop()
        };
        let Some(action) = action else {
            // The stores may hold history this layer did not record (none yet with a team).
            if self.team.is_none() {
                return if undo {
                    self.personal_mut().undo()
                } else {
                    self.personal_mut().redo()
                };
            }
            return Ok(None);
        };
        if action.contains(&Space::Team)
            && self.team_read_only()
            && !self.store(Space::Team)?.next_step_is_comments(undo)?
        {
            // Their role changed since. It can never apply now: the team's part is dropped,
            // or every later step would stop on it.
            self.store_mut(Space::Team)?.drop_next_step(undo);
            let rest: Vec<Space> = action.into_iter().filter(|s| *s != Space::Team).collect();
            if !rest.is_empty() {
                let history = self.hist_mut();
                if undo {
                    history.undo.push(rest);
                } else {
                    history.redo.push(rest);
                }
            }
            return Err(viewer_only());
        }
        let mut done = Vec::new();
        let mut parts = Vec::new();
        for (at, space) in action.iter().enumerate().rev() {
            let store = self.store_mut(*space)?;
            let changes = match if undo { store.undo() } else { store.redo() } {
                Ok(changes) => changes,
                Err(e) => {
                    self.restore_after(undo, &action, at, &parts, &e);
                    return Err(e);
                }
            };
            let changes = changes.map(|c| {
                if *space == Space::Team {
                    mark_team(c)
                } else {
                    c
                }
            });
            if let Some(changes) = changes {
                parts.push(*space);
                done.push(changes);
            }
        }
        if done.is_empty() {
            return Ok(None);
        }
        if undo {
            self.hist_mut().redo.push(parts);
        } else {
            self.hist_mut().undo.push(parts);
        }
        self.present(merge(done)).map(Some)
    }

    /// After the part `action[failed]` could not be undone (or redone): puts back the
    /// parts already done, so nothing of the action half-applies, and keeps on the stack
    /// every space whose store still holds its part: those not reached yet, those put back,
    /// and the failed one unless its store dropped it (a refusal, [`Error::Invalid`]).
    /// Otherwise the team's part of a refused action would lose its redo, or stay in its
    /// store's history with no entry here.
    fn restore_after(
        &mut self,
        undo: bool,
        action: &[Space],
        failed: usize,
        done: &[Space],
        error: &Error,
    ) {
        let mut kept: Vec<Space> = action[..failed].to_vec();
        for space in done.iter().rev() {
            let Ok(store) = self.store_mut(*space) else {
                continue;
            };
            match if undo { store.redo() } else { store.undo() } {
                Ok(_) => kept.push(*space),
                Err(e) => eprintln!("cannot put back the {space:?} part of a step: {e}"),
            }
        }
        if !matches!(error, Error::Invalid(_)) {
            kept.push(action[failed]);
        }
        let kept: Vec<Space> = action
            .iter()
            .copied()
            .filter(|s| kept.contains(s))
            .collect();
        if !kept.is_empty() {
            if undo {
                self.hist_mut().undo.push(kept);
            } else {
                self.hist_mut().redo.push(kept);
            }
        }
    }

    fn record(&mut self, parts: &[(Space, &Changes)]) {
        let spaces: Vec<Space> = parts
            .iter()
            .filter(|(_, c)| c.batch_id.is_some())
            .map(|(s, _)| *s)
            .collect();
        if !spaces.is_empty() {
            self.hist_mut().undo.push(spaces);
            self.hist_mut().redo.clear();
        }
    }

    /// Sorts commands into the team's and the personal space's, turning Today picks on team
    /// tasks into personal marks.
    fn split(
        &self,
        commands: Vec<Command>,
        default: Space,
    ) -> Result<(Vec<Command>, Vec<Command>)> {
        let mut team = Vec::new();
        let mut personal = Vec::new();
        // A tag made in the same batch as the team task it goes on is the team's.
        let mut team_tags: HashSet<Id> = HashSet::new();
        for command in &commands {
            match command {
                Command::TagTask { tag_id, .. } if self.route(command, default)? == Space::Team => {
                    team_tags.insert(tag_id.clone());
                }
                Command::CreateTask { task } if self.route(command, default)? == Space::Team => {
                    team_tags.extend(task.tag_ids.iter().cloned());
                }
                _ => {}
            }
        }
        // What goes on a board made in the same batch goes where the board does.
        let mut new_boards: HashMap<Id, Space> = HashMap::new();
        for command in commands {
            let space = match &command {
                Command::CreateBoard { board } | Command::CreateBoardFromTemplate { board, .. } => {
                    let space = self.route(&command, default)?;
                    if let Some(id) = &board.id {
                        new_boards.insert(id.clone(), space);
                    }
                    space
                }
                Command::AddBoardElements { board_id, .. }
                | Command::UpdateBoardElements { board_id, .. }
                | Command::DeleteBoardElements { board_id, .. }
                    if new_boards.contains_key(board_id) =>
                {
                    new_boards[board_id]
                }
                Command::CreateTag { tag }
                    if tag.id.as_ref().is_some_and(|id| team_tags.contains(id)) =>
                {
                    Space::Team
                }
                _ => self.route(&command, default)?,
            };
            match (space, command) {
                (Space::Team, Command::UpdateTask { id, changes }) => {
                    let (today, rest): (Vec<_>, Vec<_>) = changes
                        .into_iter()
                        .partition(|c| matches!(c, TaskChange::TodayOn(_)));
                    if !rest.is_empty() {
                        team.push(Command::UpdateTask {
                            id: id.clone(),
                            changes: rest,
                        });
                    }
                    for change in today {
                        if let TaskChange::TodayOn(today_on) = change {
                            personal.push(Command::SetTaskMark {
                                task_id: id.clone(),
                                today_on,
                            });
                        }
                    }
                }
                (Space::Team, Command::CreateTask { mut task }) => {
                    let today_on = task.today_on.take();
                    if today_on.is_some() {
                        let id = task.id.get_or_insert_with(crate::clock::new_id).clone();
                        team.push(Command::CreateTask { task });
                        personal.push(Command::SetTaskMark {
                            task_id: id,
                            today_on,
                        });
                    } else {
                        team.push(Command::CreateTask { task });
                    }
                }
                (Space::Team, command) => team.push(command),
                (Space::Personal, command) => personal.push(command),
            }
        }
        Ok((team, personal))
    }

    /// The project whose own column `id` is; `None` for a global one.
    fn status_project(&self, id: &str) -> Result<Option<Id>> {
        for store in self.team().into_iter().chain([self.personal()]) {
            if let Some(status) = store.status(id)? {
                return Ok(status.project_id);
            }
        }
        Ok(None)
    }

    /// The space a command writes.
    fn route(&self, command: &Command, default: Space) -> Result<Space> {
        use Command as C;
        let follow = |id: Option<&Id>| -> Result<Space> {
            match id {
                Some(id) => Ok(self.space_of(id)?.unwrap_or(default)),
                None => Ok(default),
            }
        };
        Ok(match command {
            // Entities that only ever live in the personal space.
            C::CreateTimeBlock { .. }
            | C::UpdateTimeBlock { .. }
            | C::DeleteTimeBlock { .. }
            | C::CreateAgentSession { .. }
            | C::UpdateAgentSession { .. }
            | C::DeleteAgentSession { .. }
            | C::AddAgentNote { .. }
            | C::CreateMeeting { .. }
            | C::UpdateMeeting { .. }
            | C::DeleteMeeting { .. }
            | C::SetTranscript { .. }
            | C::UpdateSegment { .. }
            | C::SplitSegment { .. }
            | C::DeleteSegment { .. }
            | C::ReassignSpeaker { .. }
            | C::RecordTerminalSessions { .. }
            | C::UpdateTerminalSession { .. }
            | C::DeleteTerminalSession { .. }
            | C::CreateView { .. }
            | C::UpdateView { .. }
            | C::DeleteView { .. }
            | C::SetTaskMark { .. } => Space::Personal,
            // Members only live in the team space.
            C::CreateMember { .. } | C::UpdateMember { .. } | C::DeleteMember { .. } => Space::Team,
            C::CreateTask { task } => follow(
                task.parent_id
                    .as_ref()
                    .or(task.epic_id.as_ref())
                    .or(task.project_id.as_ref()),
            )?,
            C::CreateProject { project } => follow(project.parent_id.as_ref())?,
            C::CreateEpic { epic } => follow(epic.project_id.as_ref())?,
            // The default statuses have the same fixed ids in every database: a status
            // command follows the space the front end names. Custom project statuses follow
            // their project's space.
            C::CreateStatus { status } if status.project_id.is_some() => {
                follow(status.project_id.as_ref())?
            }
            C::ResetProjectWorkflow { project_id } => follow(Some(project_id))?,
            C::UpdateStatus { id, .. } | C::DeleteStatus { id } => {
                follow(self.status_project(id)?.as_ref())?
            }
            C::CreateStatus { .. } => default,
            // A folder inside another one lives where its parent does (ADR 042).
            C::CreateNoteFolder { folder } if folder.parent_id.is_some() => {
                follow(folder.parent_id.as_ref())?
            }
            C::CreateBoardFolder { folder } => follow(folder.parent_id.as_ref())?,
            C::CreateTag { .. } | C::CreateNoteFolder { .. } => default,
            C::CreateBoard { board } => follow(board.folder_id.as_ref())?,
            // A copy of a board is made where that one is.
            C::CreateBoardFromTemplate { template, board } => match template {
                BoardTemplate::Board(id) => follow(Some(id))?,
                BoardTemplate::BuiltIn(_) => follow(board.folder_id.as_ref())?,
            },
            C::AddBoardElements { board_id, .. }
            | C::UpdateBoardElements { board_id, .. }
            | C::DeleteBoardElements { board_id, .. } => follow(Some(board_id))?,
            C::CreateBoardComment { comment } => follow(Some(&comment.board_id))?,
            C::CreateNote { note } => follow(note.folder_id.as_ref())?,
            C::CreateAttachment { attachment } => follow(
                attachment
                    .task_id
                    .as_ref()
                    .or(attachment.meeting_id.as_ref())
                    .or(attachment.note_id.as_ref())
                    .or(attachment.board_id.as_ref()),
            )?,
            C::TagTask { task_id, .. } | C::UntagTask { task_id, .. } => follow(Some(task_id))?,
            C::CreateComment { comment } => follow(Some(&comment.task_id))?,
            C::UpdateComment { id, .. } | C::DeleteComment { id } => follow(Some(id))?,
            C::UpdateTask { id, .. }
            | C::MoveTask { id, .. }
            | C::SetParent { id, .. }
            | C::DeleteTask { id }
            | C::UpdateProject { id, .. }
            | C::DeleteProject { id }
            | C::UpdateEpic { id, .. }
            | C::DeleteEpic { id }
            | C::UpdateTag { id, .. }
            | C::DeleteTag { id }
            | C::UpdateAttachment { id, .. }
            | C::DeleteAttachment { id }
            | C::UpdateNote { id, .. }
            | C::DeleteNote { id }
            | C::UpdateNoteFolder { id, .. }
            | C::DeleteNoteFolder { id }
            | C::UpdateBoardFolder { id, .. }
            | C::DeleteBoardFolder { id }
            | C::UpdateBoard { id, .. }
            | C::DeleteBoard { id }
            | C::UpdateBoardComment { id, .. }
            | C::DeleteBoardComment { id } => follow(Some(id))?,
        })
    }

    /// Team rows that personal commands point at and that are live there.
    fn linked_rows(&self, commands: &[Command]) -> Result<HashSet<Id>> {
        use crate::boards::{BoardChange, ElementChange};
        use crate::commands::MeetingChange;
        use crate::notes::NoteChange;
        use crate::terminal::TerminalSessionChange;
        let Some(team) = self.team() else {
            return Ok(HashSet::new());
        };
        let mut refs: Vec<Id> = Vec::new();
        let mut linked = HashSet::new();
        // Tasks and notes shown as cards on a personal board.
        let mut card = |id: &Id| -> Result<()> {
            if team.is_live_card(id, false)? || team.is_live_card(id, true)? {
                linked.insert(id.clone());
            }
            Ok(())
        };
        for command in commands {
            match command {
                Command::CreateBoard { board } => {
                    refs.extend(board.owner.iter().map(|o| o.id().clone()));
                }
                Command::CreateBoardFromTemplate { template, board } => {
                    refs.extend(board.owner.iter().map(|o| o.id().clone()));
                    if let BoardTemplate::Board(id) = template
                        && let Ok(content) = self.personal().board_elements(id)
                    {
                        for e in (content.elements.iter()).filter(|e| e.kind != ElementKind::Image)
                        {
                            if let Some(id) = &e.ref_id {
                                card(id)?;
                            }
                        }
                    }
                }
                Command::UpdateBoard { changes, .. } => {
                    for change in changes {
                        if let BoardChange::Owner(Some(owner)) = change {
                            refs.push(owner.id().clone());
                        }
                    }
                }
                Command::AddBoardElements { elements, .. } => {
                    for e in elements.iter().filter(|e| e.kind != ElementKind::Image) {
                        if let Some(id) = &e.ref_id {
                            card(id)?;
                        }
                    }
                }
                Command::UpdateBoardElements { updates, .. } => {
                    for change in updates.iter().flat_map(|u| &u.changes) {
                        if let ElementChange::RefId(id) = change {
                            card(id)?;
                        }
                    }
                }
                Command::CreateTimeBlock { block } => refs.push(block.task_id.clone()),
                Command::CreateAgentSession { session } => refs.push(session.task_id.clone()),
                Command::AddAgentNote { note } => {
                    if let Ok(session) = self.personal().agent_session(&note.session_id) {
                        refs.push(session.task_id);
                    }
                }
                Command::CreateMeeting { meeting } => refs.extend(
                    [&meeting.project_id, &meeting.epic_id, &meeting.task_id]
                        .into_iter()
                        .flatten()
                        .cloned(),
                ),
                Command::UpdateMeeting { changes, .. } => {
                    for change in changes {
                        match change {
                            MeetingChange::ProjectId(Some(id))
                            | MeetingChange::EpicId(Some(id))
                            | MeetingChange::TaskId(Some(id)) => refs.push(id.clone()),
                            _ => {}
                        }
                    }
                }
                Command::CreateNote { note } => refs.extend(note.task_id.clone()),
                Command::UpdateNote { changes, .. } => {
                    for change in changes {
                        if let NoteChange::TaskId(Some(id)) = change {
                            refs.push(id.clone());
                        }
                    }
                }
                Command::UpdateTerminalSession { changes, .. } => {
                    for change in changes {
                        match change {
                            TerminalSessionChange::ProjectId(Some(id))
                            | TerminalSessionChange::TaskId(Some(id)) => refs.push(id.clone()),
                            _ => {}
                        }
                    }
                }
                Command::SetTaskMark { task_id, .. } => refs.push(task_id.clone()),
                _ => {}
            }
        }
        for id in refs {
            if team.is_live_container(&id)? {
                linked.insert(id);
            }
        }
        Ok(linked)
    }

    /// Changes as front ends see them: team tasks carry this person's Today picks, and a
    /// changed mark shows as its task.
    fn present(&self, mut changes: Changes) -> Result<Changes> {
        let Some(team) = self.team() else {
            return Ok(changes);
        };
        let marks = self.marks()?;
        let mut seen: HashSet<Id> = HashSet::new();
        for task in &mut changes.tasks {
            if team.holds(&task.id, true)? {
                task.today_on = marks.get(&task.id).cloned().flatten();
            }
            seen.insert(task.id.clone());
        }
        for mark in std::mem::take(&mut changes.task_marks) {
            if seen.contains(&mark.id) {
                continue;
            }
            if let Ok(mut task) = team.task(&mark.id) {
                task.today_on = if mark.deleted_at.is_none() {
                    mark.today_on.clone()
                } else {
                    None
                };
                seen.insert(task.id.clone());
                changes.team_ids.push(task.id.clone());
                changes.tasks.push(task);
            }
            changes.task_marks.push(mark);
        }
        Ok(changes)
    }

    // -----------------------------------------------------------------------------------
    // Share to team

    /// Moves a personal project to the team space (ADR 033): the project with its areas'
    /// children, epics, tasks (and subtasks), tag links, attachments, the notes attached
    /// to its tasks and the boards any of them owns are created in the team space under the
    /// same ids, then deleted here. Time blocks, agent sessions, meetings and Today picks
    /// stay personal and keep pointing at the moved tasks. One undoable action.
    pub fn share_project(&mut self, project_id: &str) -> Result<Changes> {
        self.share(&[project_id.to_owned()], None)
    }

    /// Moves a personal board to the team space (ADR 043), as [`Spaces::share_project`] does
    /// for a project: what is on it and its images go along under the same ids. The projects
    /// of `project_ids` are shared with it. A card of a task or note that stays personal
    /// becomes a sticky with its title. One undoable action.
    pub fn share_board(&mut self, board_id: &str, project_ids: &[Id]) -> Result<Changes> {
        self.share(project_ids, Some(board_id))
    }

    fn share(&mut self, project_ids: &[Id], board_id: Option<&str>) -> Result<Changes> {
        let Some(team) = self.team() else {
            return Err(no_team());
        };
        if self.team_read_only() {
            return Err(viewer_only());
        }
        for (what, id) in project_ids
            .iter()
            .map(|id| ("personal project", id.as_str()))
            .chain(board_id.map(|id| ("personal board", id)))
        {
            if self.space_of(id)? != Some(Space::Personal) {
                return Err(Error::not_found(what, id));
            }
        }
        let snapshot = self.personal().snapshot()?;
        let team_snap = team.snapshot()?;
        let mut plan = SharePlan::new(&snapshot, &team_snap, project_ids)?;
        plan.add_boards(self.personal(), &snapshot, &team_snap, board_id)?;

        // Attachment content goes along (content-addressed: a copy is the same file).
        if let (Ok(from), Ok(to)) = (self.personal().files(), team.files()) {
            for attachment in &plan.attachments {
                if !to.contains(&attachment.hash)
                    && let Ok(path) = from.path(&attachment.hash)
                    && path.is_file()
                {
                    to.put_file(&path)?;
                }
            }
        }

        let team_cmds = plan.team_commands();
        let personal_cmds = plan.personal_commands();
        let team_changes = mark_team(self.store_mut(Space::Team)?.execute_sharing(team_cmds)?);
        let mut cmds: Vec<Command> = Vec::new();
        for task in &plan.tasks {
            if task.today_on.is_some() {
                cmds.push(Command::SetTaskMark {
                    task_id: task.id.clone(),
                    today_on: task.today_on.clone(),
                });
            }
        }
        cmds.extend(personal_cmds);
        let linked: HashSet<Id> = plan.tasks.iter().map(|t| t.id.clone()).collect();
        let personal_changes = match self.personal_mut().execute_linked(cmds, linked) {
            Ok(c) => c,
            Err(e) => {
                if team_changes.batch_id.is_some()
                    && let Some(team) = self.team_mut()
                {
                    team.undo()?;
                }
                return Err(e);
            }
        };
        self.record(&[
            (Space::Team, &team_changes),
            (Space::Personal, &personal_changes),
        ]);
        self.present(merge([team_changes, personal_changes]))
    }
}

/// A board being shared, as the team will have it.
struct SharedBoard {
    board: Board,
    owner: Option<BoardOwner>,
    elements: Vec<NewBoardElement>,
    /// Threads before their replies.
    comments: Vec<BoardComment>,
}

/// Longest text of a sticky made from a card, in characters.
const MAX_TITLE: usize = crate::boards::MAX_ELEMENT_TEXT_CHARS;

/// What sharing moves, read from both snapshots.
struct SharePlan {
    /// The shared projects: they go to the team's top level.
    roots: HashSet<Id>,
    projects: Vec<crate::model::Project>,
    epics: Vec<crate::model::Epic>,
    /// Parents before children.
    tasks: Vec<Task>,
    attachments: Vec<crate::model::Attachment>,
    notes: Vec<crate::model::Note>,
    boards: Vec<SharedBoard>,
    /// Columns of the projects' own (board steps): they move along under the same ids.
    columns: Vec<Status>,
    /// Personal status id → team status id.
    statuses: HashMap<Id, Id>,
    /// Personal tag id → (team tag id, its name, created here when new).
    tags: BTreeMap<Id, (Id, String, Option<String>, bool)>,
}

impl SharePlan {
    fn new(personal: &Snapshot, team: &Snapshot, roots: &[Id]) -> Result<Self> {
        let mut projects = Vec::new();
        let roots: HashSet<Id> = roots.iter().cloned().collect();
        for id in &roots {
            let root = personal
                .projects
                .iter()
                .find(|p| p.id == *id)
                .ok_or_else(|| Error::not_found("project", id))?;
            if personal
                .projects
                .iter()
                .any(|p| Some(&p.id) == root.parent_id.as_ref())
            {
                return Err(Error::invalid(
                    "share the area this project sits in, or move the project out of it first",
                ));
            }
        }
        // Parents before children, in the order they are listed.
        projects.extend(
            personal
                .projects
                .iter()
                .filter(|p| roots.contains(&p.id))
                .cloned(),
        );
        projects.extend(
            personal
                .projects
                .iter()
                .filter(|p| p.parent_id.as_ref().is_some_and(|id| roots.contains(id)))
                .cloned(),
        );
        let project_ids: HashSet<&str> = projects.iter().map(|p| p.id.as_str()).collect();
        let epics: Vec<_> = personal
            .epics
            .iter()
            .filter(|e| {
                e.project_id
                    .as_deref()
                    .is_some_and(|p| project_ids.contains(p))
            })
            .cloned()
            .collect();
        let epic_ids: HashSet<&str> = epics.iter().map(|e| e.id.as_str()).collect();

        // Tasks of the projects (or their epics), with every subtask at any depth.
        let mut chosen: HashSet<Id> = personal
            .tasks
            .iter()
            .filter(|t| {
                t.project_id
                    .as_deref()
                    .is_some_and(|p| project_ids.contains(p))
                    || t.epic_id.as_deref().is_some_and(|e| epic_ids.contains(e))
            })
            .map(|t| t.id.clone())
            .collect();
        loop {
            let before = chosen.len();
            for t in &personal.tasks {
                if t.parent_id.as_ref().is_some_and(|p| chosen.contains(p)) {
                    chosen.insert(t.id.clone());
                }
            }
            if chosen.len() == before {
                break;
            }
        }
        // Parents first.
        let mut tasks: Vec<Task> = Vec::new();
        let mut placed: HashSet<Id> = HashSet::new();
        let mut pending: Vec<&Task> = personal
            .tasks
            .iter()
            .filter(|t| chosen.contains(&t.id))
            .collect();
        while !pending.is_empty() {
            let before = pending.len();
            pending.retain(|t| {
                let ready = t
                    .parent_id
                    .as_ref()
                    .is_none_or(|p| placed.contains(p) || !chosen.contains(p));
                if ready {
                    placed.insert(t.id.clone());
                    tasks.push((*t).clone());
                }
                !ready
            });
            if pending.len() == before {
                return Err(Error::invalid("the project's subtasks form a cycle"));
            }
        }
        let attachments = personal
            .attachments
            .iter()
            .filter(|a| a.task_id.as_ref().is_some_and(|t| chosen.contains(t)))
            .cloned()
            .collect();
        let notes = personal
            .notes
            .iter()
            .filter(|n| n.task_id.as_ref().is_some_and(|t| chosen.contains(t)))
            .cloned()
            .collect();

        // The projects' own columns go along; the global ones become the team's: its first
        // of the same category, else its first.
        let columns: Vec<Status> = personal
            .statuses
            .iter()
            .filter(|s| {
                s.project_id
                    .as_deref()
                    .is_some_and(|p| project_ids.contains(p))
            })
            .cloned()
            .collect();
        let team_statuses = crate::workflow::workflow_of(&team.statuses, None);
        let mut statuses: HashMap<Id, Id> = columns
            .iter()
            .map(|s| (s.id.clone(), s.id.clone()))
            .collect();
        let first_team = *team_statuses
            .first()
            .ok_or_else(|| Error::invalid("the team space has no status"))?;
        for status in &personal.statuses {
            if statuses.contains_key(&status.id) {
                continue;
            }
            let target = *team_statuses
                .iter()
                .find(|s| {
                    s.name.eq_ignore_ascii_case(&status.name) && s.category == status.category
                })
                .or_else(|| team_statuses.iter().find(|s| s.category == status.category))
                .or_else(|| {
                    (status.category == StatusCategory::InProgress)
                        .then(|| {
                            team_statuses
                                .iter()
                                .find(|s| s.category == StatusCategory::Todo)
                        })
                        .flatten()
                })
                .unwrap_or(&first_team);
            statuses.insert(status.id.clone(), target.id.clone());
        }

        // Tags by name; missing ones are created in the team space.
        let mut tags = BTreeMap::new();
        let used: HashSet<&Id> = tasks.iter().flat_map(|t| t.tag_ids.iter()).collect();
        for tag in personal.tags.iter().filter(|t| used.contains(&t.id)) {
            match team
                .tags
                .iter()
                .find(|t| t.name.eq_ignore_ascii_case(&tag.name))
            {
                Some(existing) => {
                    tags.insert(
                        tag.id.clone(),
                        (existing.id.clone(), existing.name.clone(), None, false),
                    );
                }
                None => {
                    tags.insert(
                        tag.id.clone(),
                        (
                            crate::clock::new_id(),
                            tag.name.clone(),
                            tag.color.clone(),
                            true,
                        ),
                    );
                }
            }
        }
        Ok(Self {
            roots,
            projects,
            epics,
            tasks,
            attachments,
            notes,
            boards: Vec::new(),
            columns,
            statuses,
            tags,
        })
    }

    /// Adds the boards owned by what moves, and `shared`, with what is on them.
    fn add_boards(
        &mut self,
        store: &Store,
        personal: &Snapshot,
        team: &Snapshot,
        shared: Option<&str>,
    ) -> Result<()> {
        let moved: HashSet<Id> = (self.projects.iter().map(|p| &p.id))
            .chain(self.epics.iter().map(|e| &e.id))
            .chain(self.tasks.iter().map(|t| &t.id))
            .cloned()
            .collect();
        // What a team board may point at: what moves now, and what the team has already.
        let mut owners = moved.clone();
        owners.extend(team.projects.iter().map(|p| p.id.clone()));
        owners.extend(team.epics.iter().map(|e| e.id.clone()));
        owners.extend(team.tasks.iter().map(|t| t.id.clone()));
        let tasks: HashSet<&Id> = (self.tasks.iter().chain(&team.tasks))
            .map(|t| &t.id)
            .collect();
        let notes: HashSet<&Id> = (self.notes.iter().chain(&team.notes))
            .map(|n| &n.id)
            .collect();
        let titles: HashMap<&Id, &str> = (personal.tasks.iter().map(|t| (&t.id, t.title.as_str())))
            .chain(personal.notes.iter().map(|n| (&n.id, n.title.as_str())))
            .collect();

        for board in &personal.boards {
            let owner = [
                board.project_id.clone().map(BoardOwner::Project),
                board.epic_id.clone().map(BoardOwner::Epic),
                board.task_id.clone().map(BoardOwner::Task),
            ]
            .into_iter()
            .flatten()
            .next();
            let goes = owner.as_ref().is_some_and(|o| moved.contains(o.id()));
            if !goes && shared != Some(board.id.as_str()) {
                continue;
            }
            let images: Vec<_> = personal
                .attachments
                .iter()
                .filter(|a| a.board_id.as_ref() == Some(&board.id))
                .cloned()
                .collect();
            let content = store.board_elements(&board.id)?;
            let live = content.elements;
            let mut elements: Vec<NewBoardElement> = Vec::new();
            for e in &live {
                let mut new = NewBoardElement::from(e);
                let known = match (e.kind, &e.ref_id) {
                    (ElementKind::Image, Some(id)) => images.iter().any(|a| a.id == *id),
                    // Nothing to show: the core would refuse the whole board.
                    (ElementKind::Image, None) => false,
                    (ElementKind::Stroke, _) => e.points.is_some(),
                    _ => true,
                };
                if !known {
                    continue;
                }
                let card = match (e.kind, &e.ref_id) {
                    (ElementKind::Task, id) => Some((id, &tasks, "Deleted task")),
                    (ElementKind::Note, id) => Some((id, &notes, "Deleted note")),
                    _ => None,
                };
                if let Some((id, shown, gone)) = card
                    && id.as_ref().is_none_or(|id| !shown.contains(id))
                {
                    let title = id.as_ref().and_then(|id| titles.get(id).copied());
                    new.kind = ElementKind::Sticky;
                    new.ref_id = None;
                    new.text = Some(title.unwrap_or(gone).chars().take(MAX_TITLE).collect());
                }
                elements.push(new);
            }
            let ids: HashSet<Id> = elements.iter().filter_map(|e| e.id.clone()).collect();
            let frames: HashSet<Id> = elements
                .iter()
                .filter(|e| e.kind == ElementKind::Frame)
                .filter_map(|e| e.id.clone())
                .collect();
            elements.retain_mut(|e| {
                e.frame_id = e.frame_id.take().filter(|id| frames.contains(id));
                let here = |end: &Option<ConnectorEnd>| {
                    end.as_ref().is_none_or(|end| ids.contains(&end.id))
                };
                // A connector to something left out has no place for that end any more.
                here(&e.from) && here(&e.to)
            });
            // What is pointed at first, so a sync page that ends inside needs no repair.
            elements.sort_by_key(|e| match e.kind {
                ElementKind::Frame => 0,
                ElementKind::Connector => 2,
                _ => 1,
            });
            // A thread on an element that was left out is left out too.
            let on_board: HashSet<&Id> = elements.iter().filter_map(|e| e.id.as_ref()).collect();
            let (threads, replies): (Vec<_>, Vec<_>) = (content.comments.into_iter())
                .filter(|c| c.element_id.as_ref().is_none_or(|id| on_board.contains(id)))
                .partition(|c| c.parent_id.is_none());
            let roots: HashSet<Id> = threads.iter().map(|c| c.id.clone()).collect();
            let replies = (replies.into_iter())
                .filter(|c| c.parent_id.as_ref().is_some_and(|id| roots.contains(id)));
            let comments = threads.into_iter().chain(replies).collect();
            self.attachments.extend(images);
            self.boards.push(SharedBoard {
                board: board.clone(),
                owner: owner.filter(|o| owners.contains(o.id())),
                elements,
                comments,
            });
        }
        Ok(())
    }

    fn team_commands(&self) -> Vec<Command> {
        use crate::commands::{EpicChange, ProjectChange};
        let mut out = Vec::new();
        for (team_id, name, color, create) in self.tags.values() {
            if *create {
                out.push(Command::CreateTag {
                    tag: NewTag {
                        id: Some(team_id.clone()),
                        name: name.clone(),
                        color: color.clone(),
                    },
                });
            }
        }
        for p in &self.projects {
            out.push(Command::CreateProject {
                project: NewProject {
                    id: Some(p.id.clone()),
                    name: p.name.clone(),
                    parent_id: p.parent_id.clone().filter(|_| !self.roots.contains(&p.id)),
                    color: p.color.clone(),
                    icon: p.icon.clone(),
                    rank: Some(p.rank.clone()),
                },
            });
            if p.archived_at.is_some() {
                out.push(Command::UpdateProject {
                    id: p.id.clone(),
                    changes: vec![ProjectChange::Archived(true)],
                });
            }
        }
        for s in &self.columns {
            out.push(Command::CreateStatus {
                status: NewStatus {
                    id: Some(s.id.clone()),
                    project_id: s.project_id.clone(),
                    name: s.name.clone(),
                    category: s.category,
                    color: s.color.clone(),
                    rank: Some(s.rank.clone()),
                    wip_limit: s.wip_limit,
                },
            });
        }
        for e in &self.epics {
            out.push(Command::CreateEpic {
                epic: NewEpic {
                    id: Some(e.id.clone()),
                    name: e.name.clone(),
                    color: e.color.clone(),
                    icon: e.icon.clone(),
                    project_id: e.project_id.clone(),
                    description: e.description.clone(),
                    target_date: e.target_date.clone(),
                    rank: Some(e.rank.clone()),
                },
            });
            if e.state != crate::model::EpicState::Active {
                out.push(Command::UpdateEpic {
                    id: e.id.clone(),
                    changes: vec![EpicChange::State(e.state)],
                });
            }
        }
        let moved: HashSet<&Id> = self.tasks.iter().map(|t| &t.id).collect();
        let epic_ids: HashSet<&Id> = self.epics.iter().map(|e| &e.id).collect();
        for t in &self.tasks {
            out.push(Command::CreateTask {
                task: NewTask {
                    id: Some(t.id.clone()),
                    title: t.title.clone(),
                    description: t.description.clone(),
                    owner: t.owner,
                    project_id: t.project_id.clone(),
                    epic_id: t.epic_id.clone().filter(|e| epic_ids.contains(e)),
                    parent_id: t.parent_id.clone().filter(|p| moved.contains(p)),
                    status_id: self.statuses.get(&t.status_id).cloned(),
                    priority: t.priority,
                    due_date: t.due_date.clone(),
                    today_on: None,
                    estimate_min: t.estimate_min,
                    rank: Some(t.rank.clone()),
                    tag_ids: t
                        .tag_ids
                        .iter()
                        .filter_map(|id| self.tags.get(id).map(|(team_id, ..)| team_id.clone()))
                        .collect(),
                    assignee_id: None,
                    // Shown on the team's copy; Jira sync keeps to the personal space.
                    jira_key: t.jira_key.clone(),
                    milestone: t.milestone,
                },
            });
        }
        for t in &self.tasks {
            let deps: Vec<Id> = t
                .dependency_ids
                .iter()
                .filter(|d| moved.contains(d))
                .cloned()
                .collect();
            if !deps.is_empty() {
                out.push(Command::UpdateTask {
                    id: t.id.clone(),
                    changes: vec![TaskChange::DependencyIds(deps)],
                });
            }
        }
        for b in &self.boards {
            out.push(Command::CreateBoard {
                board: NewBoard {
                    id: Some(b.board.id.clone()),
                    title: b.board.title.clone(),
                    folder_id: None,
                    owner: b.owner.clone(),
                    background: Some(b.board.background),
                    is_template: b.board.is_template,
                    rank: None,
                },
            });
        }
        for a in &self.attachments {
            out.push(Command::CreateAttachment {
                attachment: NewAttachment {
                    id: Some(a.id.clone()),
                    task_id: a.task_id.clone(),
                    meeting_id: None,
                    note_id: None,
                    board_id: a.board_id.clone(),
                    hash: a.hash.clone(),
                    name: a.name.clone(),
                    mime: Some(a.mime.clone()),
                    size: a.size,
                },
            });
        }
        for n in &self.notes {
            out.push(Command::CreateNote {
                note: NewNote {
                    id: Some(n.id.clone()),
                    title: n.title.clone(),
                    body: n.body.clone(),
                    folder_id: None,
                    task_id: n.task_id.clone(),
                    rank: Some(n.rank.clone()),
                },
            });
        }
        // Last: cards point at the tasks and notes.
        for b in self.boards.iter().filter(|b| !b.elements.is_empty()) {
            out.push(Command::AddBoardElements {
                board_id: b.board.id.clone(),
                elements: b.elements.clone(),
            });
        }
        for c in self.boards.iter().flat_map(|b| &b.comments) {
            out.push(Command::CreateBoardComment {
                comment: NewBoardComment {
                    id: Some(c.id.clone()),
                    board_id: c.board_id.clone(),
                    element_id: c.element_id.clone(),
                    x: c.x,
                    y: c.y,
                    parent_id: c.parent_id.clone(),
                    body: c.body.clone(),
                },
            });
            if c.resolved_at.is_some() {
                out.push(Command::UpdateBoardComment {
                    id: c.id.clone(),
                    changes: vec![BoardCommentChange::Resolved(true)],
                });
            }
        }
        out
    }

    /// The personal copies, deleted: boards with their images, notes, then tasks (each with
    /// its subtasks), epics and projects (children first).
    fn personal_commands(&self) -> Vec<Command> {
        let mut out = Vec::new();
        for a in self.attachments.iter().filter(|a| a.board_id.is_some()) {
            out.push(Command::DeleteAttachment { id: a.id.clone() });
        }
        for b in &self.boards {
            out.push(Command::DeleteBoard {
                id: b.board.id.clone(),
            });
        }
        for n in &self.notes {
            out.push(Command::DeleteNote { id: n.id.clone() });
        }
        let moved: HashSet<&Id> = self.tasks.iter().map(|t| &t.id).collect();
        for t in self
            .tasks
            .iter()
            .filter(|t| t.parent_id.as_ref().is_none_or(|p| !moved.contains(p)))
        {
            out.push(Command::DeleteTask { id: t.id.clone() });
        }
        for e in &self.epics {
            out.push(Command::DeleteEpic { id: e.id.clone() });
        }
        for p in self.projects.iter().rev() {
            out.push(Command::DeleteProject { id: p.id.clone() });
        }
        out
    }
}

/// Changes of several batches as one (the last batch's id).
fn merge(parts: impl IntoIterator<Item = Changes>) -> Changes {
    let mut out = Changes::default();
    for c in parts {
        if c.batch_id.is_none() {
            continue;
        }
        out.batch_id = c.batch_id;
        out.op_seq = c.op_seq;
        out.tasks.extend(c.tasks);
        out.projects.extend(c.projects);
        out.epics.extend(c.epics);
        out.tags.extend(c.tags);
        out.views.extend(c.views);
        out.statuses.extend(c.statuses);
        out.attachments.extend(c.attachments);
        out.time_blocks.extend(c.time_blocks);
        out.agent_sessions.extend(c.agent_sessions);
        out.agent_notes.extend(c.agent_notes);
        out.meetings.extend(c.meetings);
        out.transcript_segments.extend(c.transcript_segments);
        out.terminal_sessions.extend(c.terminal_sessions);
        out.note_folders.extend(c.note_folders);
        out.notes.extend(c.notes);
        out.task_marks.extend(c.task_marks);
        out.members.extend(c.members);
        out.comments.extend(c.comments);
        out.board_folders.extend(c.board_folders);
        out.boards.extend(c.boards);
        out.board_elements.extend(c.board_elements);
        out.board_comments.extend(c.board_comments);
        out.team_ids.extend(c.team_ids);
    }
    out
}

/// Lists every entity of a team batch's changes in `team_ids`.
fn mark_team(mut changes: Changes) -> Changes {
    let ids: Vec<Id> = changes
        .tasks
        .iter()
        .map(|e| e.id.clone())
        .chain(changes.projects.iter().map(|e| e.id.clone()))
        .chain(changes.epics.iter().map(|e| e.id.clone()))
        .chain(changes.tags.iter().map(|e| e.id.clone()))
        .chain(changes.statuses.iter().map(|e| e.id.clone()))
        .chain(changes.attachments.iter().map(|e| e.id.clone()))
        .chain(changes.notes.iter().map(|e| e.id.clone()))
        .chain(changes.note_folders.iter().map(|e| e.id.clone()))
        .chain(changes.members.iter().map(|e| e.id.clone()))
        .chain(changes.comments.iter().map(|e| e.id.clone()))
        .chain(changes.board_folders.iter().map(|e| e.id.clone()))
        .chain(changes.boards.iter().map(|e| e.id.clone()))
        .collect();
    changes.team_ids.extend(ids);
    changes
}

fn viewer_only() -> Error {
    Error::invalid("you are a viewer in this team: you can read everything and comment")
}

fn no_team() -> Error {
    Error::invalid("this app is not connected to a team")
}
