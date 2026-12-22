//! Everything on the calendar for a run of days, for the Calendar widget: what the
//! desktop's calendar draws (ADR 013, ADR 014, ADR 025), in the order of its month view.

use taskmaster_core::{MeetingState, Snapshot, Task, TaskOwner, Timestamp};

use crate::calendar::EventItem;
use crate::plan::{MINUTE_MS, block_item};
use crate::{AppResult, Core, Outcome, is_open};

/// A meeting without an end lasts at least this long.
const OPEN_MEETING_MS: i64 = 15 * MINUTE_MS;

/// A day to read, with its bounds: the phone's calendar knows where a day starts, also
/// past a change of clocks.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct DaySpan {
    /// `YYYY-MM-DD`.
    pub date: String,
    /// Unix ms: this day's midnight and the next one's.
    pub start_at: i64,
    pub end_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum AgendaKind {
    /// An event of a shown calendar; all-day when it has no times.
    Event,
    /// A meeting recorded or planned on the desktop.
    Meeting,
    /// Time planned for a task.
    Block,
    /// A task picked for that day, with no time planned on it.
    Planned,
    /// An open task due that day, not picked for it.
    Due,
}

/// One thing on a day of the calendar.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct AgendaItem {
    /// Unique within the day.
    pub key: String,
    pub kind: AgendaKind,
    pub title: String,
    /// `#rrggbb`: the calendar's, or the project's.
    pub color: Option<String>,
    /// Unix ms; `None` for an all-day event and for a task without a time.
    pub start_at: Option<i64>,
    /// `None` too for a meeting being recorded: it is on until it stops.
    pub end_at: Option<i64>,
    /// The task it opens.
    pub task_id: Option<String>,
    /// Behind us whatever the time: a completed task, a block done, missed or cancelled.
    pub closed: bool,
    /// Started on an earlier day. A month shows what has a time on its first day only, and
    /// an all-day event on each of its days.
    pub continues: bool,
}

/// A day and what is on it: all-day events, then what has a time by start, then the tasks
/// planned for the day, then those due.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct AgendaDay {
    pub date: String,
    pub items: Vec<AgendaItem>,
}

fn project_color(id: Option<&str>, s: &Snapshot) -> Option<String> {
    s.projects
        .iter()
        .find(|p| Some(p.id.as_str()) == id)
        .and_then(|p| p.color.clone())
}

fn event_item(e: EventItem, day: &DaySpan) -> AgendaItem {
    let continues = match (e.start_at, &e.start_date) {
        (Some(at), _) => at < day.start_at,
        (None, Some(first)) => first < &day.date,
        _ => false,
    };
    AgendaItem {
        key: format!("event:{}:{}", e.calendar_id, e.id),
        kind: AgendaKind::Event,
        title: e.title,
        color: e.color,
        start_at: e.start_at,
        end_at: e.end_at,
        task_id: None,
        closed: false,
        continues,
    }
}

fn task_item(task: &Task, kind: AgendaKind, s: &Snapshot) -> AgendaItem {
    let name = if kind == AgendaKind::Due {
        "due"
    } else {
        "plan"
    };
    AgendaItem {
        key: format!("{name}:{}", task.id),
        kind,
        title: task.title.clone(),
        color: project_color(task.project_id.as_deref(), s),
        start_at: None,
        end_at: None,
        task_id: Some(task.id.clone()),
        closed: !is_open(task, s),
        continues: false,
    }
}

fn overlaps(start: Timestamp, end: Timestamp, day: &DaySpan) -> bool {
    start < day.end_at && end > day.start_at
}

fn read_day(day: &DaySpan, events: Vec<EventItem>, now: i64, s: &Snapshot) -> Vec<AgendaItem> {
    let (all_day, timed): (Vec<_>, Vec<_>) = events.into_iter().partition(|e| e.start_at.is_none());
    let mut items: Vec<AgendaItem> = all_day.into_iter().map(|e| event_item(e, day)).collect();

    let mut with_time: Vec<AgendaItem> = timed.into_iter().map(|e| event_item(e, day)).collect();
    for m in &s.meetings {
        let end = m
            .ended_at
            .unwrap_or_else(|| now.max(m.started_at + OPEN_MEETING_MS));
        if overlaps(m.started_at, end, day) {
            with_time.push(AgendaItem {
                key: format!("meeting:{}", m.id),
                kind: AgendaKind::Meeting,
                title: m.title.clone(),
                color: project_color(m.project_id.as_deref(), s),
                start_at: Some(m.started_at),
                end_at: (m.ended_at.is_some() || m.state != MeetingState::Recording).then_some(end),
                task_id: None,
                closed: false,
                continues: m.started_at < day.start_at,
            });
        }
    }
    for b in &s.time_blocks {
        if overlaps(b.start_at, b.end_at, day) {
            let block = block_item(b, s);
            with_time.push(AgendaItem {
                key: format!("block:{}", block.id),
                kind: AgendaKind::Block,
                title: block.title,
                color: block.project_color,
                start_at: Some(block.start_at),
                end_at: Some(block.end_at),
                task_id: Some(block.task_id),
                closed: block.outcome != Outcome::Planned,
                continues: block.start_at < day.start_at,
            });
        }
    }
    with_time.sort_by(|a, b| (a.start_at, a.end_at, &a.key).cmp(&(b.start_at, b.end_at, &b.key)));

    // A task with time planned that day is there already.
    let has_block = |id: &str| {
        with_time
            .iter()
            .any(|i| i.kind == AgendaKind::Block && i.task_id.as_deref() == Some(id))
    };
    let mut planned: Vec<&Task> = Vec::new();
    let mut due: Vec<&Task> = Vec::new();
    // Agent tasks stay on the desktop's Agents page.
    for t in s.tasks.iter().filter(|t| t.owner == TaskOwner::Me) {
        if has_block(&t.id) {
            continue;
        }
        if t.today_on.as_deref() == Some(&day.date) {
            planned.push(t);
        } else if t.due_date.as_deref() == Some(&day.date) && is_open(t, s) {
            due.push(t);
        }
    }
    // What is left to do first, then as ordered in their lists.
    planned.sort_by(|a, b| (!is_open(a, s), &a.rank).cmp(&(!is_open(b, s), &b.rank)));
    due.sort_by(|a, b| a.rank.cmp(&b.rank));

    items.extend(with_time);
    items.extend(planned.iter().map(|t| task_item(t, AgendaKind::Planned, s)));
    items.extend(due.iter().map(|t| task_item(t, AgendaKind::Due, s)));
    items
}

#[uniffi::export]
impl Core {
    /// What the calendar holds on `days`: events, meetings, time blocks, planned and due
    /// tasks. `now` (Unix ms) ends a meeting still going on. One read of the database for
    /// all the days, and the phone's copy of the events: never the network.
    pub fn agenda(&self, days: Vec<DaySpan>, now: i64) -> AppResult<Vec<AgendaDay>> {
        let data = self.inner.data()?;
        Ok(days
            .into_iter()
            .map(|day| {
                let events = self
                    .inner
                    .events_between(&day.date, day.start_at, day.end_at);
                AgendaDay {
                    items: read_day(&day, events, now, &data),
                    date: day.date,
                }
            })
            .collect())
    }
}
