//! Identity and time: UUIDv7 ids, Unix-ms timestamps, ISO dates and the hybrid logical clock.

use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::{Error, Result};

/// A new UUIDv7: sortable by creation time and safe to merge across devices.
pub fn new_id() -> String {
    uuid::Uuid::now_v7().to_string()
}

/// Accepts a client-provided id (the UI generates ids for optimistic writes).
pub(crate) fn check_id(id: &str) -> Result<()> {
    uuid::Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| Error::invalid(format!("'{id}' is not a valid UUID")))
}

/// Current time in Unix milliseconds, UTC.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

/// Checks a calendar date is a real `YYYY-MM-DD` date.
pub(crate) fn check_date(field: &str, value: &str) -> Result<()> {
    let bad = || Error::invalid(format!("{field} must be a YYYY-MM-DD date, got '{value}'"));
    let b = value.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return Err(bad());
    }
    let num = |range: std::ops::Range<usize>| -> Result<u32> {
        let s = &value[range];
        if s.bytes().all(|c| c.is_ascii_digit()) {
            s.parse().map_err(|_| bad())
        } else {
            Err(bad())
        }
    };
    let (year, month, day) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let days_in_month = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return Err(bad()),
    };
    if day == 0 || day > days_in_month {
        return Err(bad());
    }
    Ok(())
}

/// Largest counter that fits the five digits of the encoding.
const MAX_COUNTER: u32 = 99_999;

/// Hybrid logical clock: wall time + counter + device.
///
/// Encoded as `{wall_ms:013}-{counter:05}-{device_id}` so string order is clock order.
/// It costs nothing now and enables field-level last-writer-wins sync later.
#[derive(Debug, Clone)]
pub(crate) struct Hlc {
    wall: i64,
    counter: u32,
    device_id: String,
}

impl Hlc {
    /// Starts after `last_seen` (the highest HLC already stored), if any.
    pub(crate) fn new(device_id: String, last_seen: Option<&str>) -> Self {
        let (wall, counter) = last_seen.and_then(Self::parse).unwrap_or((0, 0));
        Self {
            wall,
            counter,
            device_id,
        }
    }

    /// Reads a clock of the padded shape only: an unpadded one (`5-0-x`) would sort after
    /// every real clock and win every field it touched. A counter wider than five digits,
    /// which older versions could write, still reads.
    pub(crate) fn parse(hlc: &str) -> Option<(i64, u32)> {
        let mut parts = hlc.splitn(3, '-');
        let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
        let wall = parts.next().filter(|w| w.len() == 13 && digits(w))?;
        let counter = parts.next().filter(|c| c.len() >= 5 && digits(c))?;
        parts.next().filter(|device| !device.is_empty())?;
        Some((wall.parse().ok()?, counter.parse().ok()?))
    }

    /// Receive rule: moves the clock to `seen` (another replica's or another process's
    /// timestamp) if it is ahead, so the next tick is later than it.
    pub(crate) fn observe(&mut self, seen: &str) {
        if let Some((wall, counter)) = Self::parse(seen)
            && (wall, counter) > (self.wall, self.counter)
        {
            self.wall = wall;
            self.counter = counter;
        }
    }

    /// Next timestamp, strictly greater than every previous one from this clock.
    pub(crate) fn tick(&mut self, now: i64) -> String {
        if now > self.wall {
            self.wall = now;
            self.counter = 0;
        } else if self.counter < MAX_COUNTER {
            self.counter += 1;
        } else {
            // Five digits used up (a peer's clock far ahead, many writes): the next
            // millisecond, so the string keeps its width and its order.
            self.wall += 1;
            self.counter = 0;
        }
        format!("{:013}-{:05}-{}", self.wall, self.counter, self.device_id)
    }
}

/// The UTC calendar date of a Unix-ms timestamp, `YYYY-MM-DD` (names daily backups).
pub fn utc_date(ms: crate::model::Timestamp) -> String {
    crate::parse::dates::to_iso(ms.div_euclid(86_400_000))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates() {
        for ok in ["2026-11-04", "2024-02-29", "2000-02-29", "1999-12-31"] {
            assert!(check_date("d", ok).is_ok(), "{ok}");
        }
        for bad in [
            "2026-2-04",
            "2026-13-01",
            "2026-00-10",
            "2026-04-31",
            "2023-02-29",
            "1900-02-29",
            "2026-11-04T10:00",
            "abcd-ef-gh",
            "",
        ] {
            assert!(check_date("d", bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn hlc_is_monotonic_even_if_wall_clock_goes_back() {
        let mut clock = Hlc::new("dev".into(), None);
        let a = clock.tick(1_000);
        let b = clock.tick(1_000);
        let c = clock.tick(500);
        let d = clock.tick(2_000);
        assert!(a < b && b < c && c < d, "{a} {b} {c} {d}");
    }

    #[test]
    fn hlc_resumes_after_last_seen() {
        let mut first = Hlc::new("dev".into(), None);
        let stored = first.tick(5_000);
        let mut resumed = Hlc::new("dev".into(), Some(&stored));
        assert!(resumed.tick(1_000) > stored);
    }

    #[test]
    fn hlc_observe_moves_past_a_later_clock_only() {
        let mut clock = Hlc::new("a".into(), None);
        let own = clock.tick(1_000);
        let mut other = Hlc::new("b".into(), None);
        let remote = other.tick(9_000);
        clock.observe(&remote);
        let next = clock.tick(2_000);
        assert!(next[..19] > remote[..19], "{next} {remote}");
        clock.observe(&own); // older: ignored
        assert!(clock.tick(2_000) > next);
        clock.observe("garbage");
        assert_eq!(Hlc::parse(&remote), Some((9_000, 0)));
    }

    #[test]
    fn hlc_stays_ordered_when_the_counter_runs_out() {
        // A peer far ahead: every local tick counts up until real time catches up.
        let mut clock = Hlc::new("d".into(), None);
        clock.observe("9000000000000-99998-x");
        let a = clock.tick(1);
        let b = clock.tick(1);
        let c = clock.tick(1);
        assert!(a < b && b < c, "{a} {b} {c}");
        assert_eq!(b.len(), a.len(), "the counter keeps its width: {b}");
    }

    #[test]
    fn hlc_parse_wants_the_padded_shape() {
        assert_eq!(Hlc::parse("0000000009000-00000-b"), Some((9_000, 0)));
        // An unpadded clock would sort after every real one.
        for bad in [
            "5-0-x",
            "9000-00000-x",
            "0000000009000-0-x",
            "0000000009000-00000-",
            "garbage",
        ] {
            assert_eq!(Hlc::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn ids() {
        let id = new_id();
        assert!(check_id(&id).is_ok());
        assert!(check_id("nope").is_err());
        assert!(new_id() > id, "UUIDv7 sorts by creation time");
    }
}
