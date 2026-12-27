//! Read-only iCalendar (`.ics` / `webcal://`) feed subscriptions: URL normalization,
//! conditional HTTP fetching (`ETag` / `Last-Modified`), RFC 5545 parsing & recurrence
//! expansion, and syncing into `Store`'s `ics:…` calendar sources.

use std::collections::HashMap;
use std::time::Duration;

use taskmaster_core::calendar::{
    CalendarSource, EVENTS_AHEAD_MS, EVENTS_PAST_MS, ICS_PREFIX, IcsFeedConfig, IcsFeedStatus,
    RemoteEvent, StoreAccess,
};
use url::Url;

use crate::ical;

/// Hard response cap (16 MiB) so a misconfigured URL cannot exhaust memory.
const MAX_FEED_BYTES: u64 = 16 * 1024 * 1024;

/// Normalizes a feed address: `webcal://` and `webcals://` become `https://`; only
/// `http://` and `https://` with a host are accepted.
pub fn normalize_feed_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("enter an iCalendar (.ics or webcal://) URL".into());
    }
    let lowered = trimmed.to_ascii_lowercase();
    let rewritten = if lowered.starts_with("webcal://") {
        format!("https://{}", &trimmed[9..])
    } else if lowered.starts_with("webcals://") {
        format!("https://{}", &trimmed[10..])
    } else {
        trimmed.to_owned()
    };
    let parsed = Url::parse(&rewritten).map_err(|e| format!("not a valid calendar URL: {e}"))?;
    if !matches!(parsed.scheme(), "https" | "http") || parsed.host_str().is_none() {
        return Err("the feed URL must start with https://, http://, or webcal://".into());
    }
    Ok(parsed.into())
}

/// Safe preview of a feed URL for the UI and logs: keeps scheme + host and masks query
/// parameters and path segments that often carry private feed tokens (Proton, Outlook…).
pub fn display_url(url: &str) -> String {
    let Ok(parsed) = Url::parse(url) else {
        return "calendar feed".into();
    };
    let scheme = parsed.scheme();
    let host = parsed.host_str().unwrap_or("");
    let port = parsed.port().map_or(String::new(), |p| format!(":{p}"));
    let has_extra = parsed.query().is_some() || parsed.path().len() > 1;
    if has_extra {
        format!("{scheme}://{host}{port}/…")
    } else {
        format!("{scheme}://{host}{port}")
    }
}

/// Outcome of fetching one `.ics` feed.
#[derive(Debug)]
pub enum FeedFetch {
    NotModified {
        etag: Option<String>,
        last_modified: Option<String>,
    },
    Updated {
        events: Vec<RemoteEvent>,
        default_name: Option<String>,
        etag: Option<String>,
        last_modified: Option<String>,
    },
}

/// Fetches and parses one `.ics` feed over HTTP(S), expanding recurring events in
/// `[from, to)` (Unix ms). Uses `If-None-Match` and `If-Modified-Since` when supplied.
pub fn fetch_feed(
    url: &str,
    etag: Option<&str>,
    last_modified: Option<&str>,
    from: i64,
    to: i64,
) -> Result<FeedFetch, String> {
    let safe = display_url(url);
    let agent: ureq::Agent = crate::http_config()
        .timeout_connect(Some(Duration::from_secs(10)))
        .timeout_global(Some(Duration::from_secs(30)))
        .http_status_as_error(false)
        .build()
        .into();
    let mut req = agent
        .get(url)
        .header("accept", "text/calendar, text/plain;q=0.8, */*;q=0.1");
    if let Some(tag) = etag.filter(|s| !s.trim().is_empty()) {
        req = req.header("if-none-match", tag);
    }
    if let Some(lm) = last_modified.filter(|s| !s.trim().is_empty()) {
        req = req.header("if-modified-since", lm);
    }
    let mut response = req
        .call()
        .map_err(|e| format!("could not reach {safe}: {e}"))?;
    let status = response.status().as_u16();
    let header_str = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
    };
    let next_etag = header_str("etag").or_else(|| etag.map(str::to_owned));
    let next_lm = header_str("last-modified").or_else(|| last_modified.map(str::to_owned));
    if status == 304 {
        return Ok(FeedFetch::NotModified {
            etag: next_etag,
            last_modified: next_lm,
        });
    }
    if !(200..300).contains(&status) {
        return Err(format!("{safe} answered HTTP {status}"));
    }
    let body = response
        .body_mut()
        .with_config()
        .limit(MAX_FEED_BYTES)
        .read_to_string()
        .map_err(|e| format!("could not read {safe}: {e}"))?;
    let calendars = ical::parse(&body)
        .map_err(|_| format!("{safe} did not return a valid iCalendar (.ics) file"))?;
    if !calendars.iter().any(|c| c.name == "VCALENDAR") {
        return Err(format!(
            "{safe} did not return a valid iCalendar (.ics) file"
        ));
    }
    let default_name = ical::calendar_name(&calendars);
    let parsed = ical::events(&calendars);
    let mut events = Vec::new();
    for (idx, occ) in ical::expand(&parsed, from, to).into_iter().enumerate() {
        let ev = occ.event;
        let base_id = if ev.uid.is_empty() {
            format!("event-{idx}")
        } else {
            ev.uid.clone()
        };
        let id = match &occ.instance {
            Some(inst) => format!("{base_id}#{inst}"),
            None => base_id,
        };
        events.push(RemoteEvent {
            id,
            cancelled: false,
            title: ev.summary.clone().unwrap_or_else(|| "(No title)".into()),
            when: Some(occ.when),
            updated: ev.last_modified.map_or(0, |t| t.timestamp_millis()),
            key: None,
            location: ev.location.clone(),
            link: ev.url.clone(),
            show_as: Some(ical::show_as(ev, None)),
            private: Some(ical::is_private(ev)),
        });
    }
    Ok(FeedFetch::Updated {
        events,
        default_name,
        etag: next_etag,
        last_modified: next_lm,
    })
}

/// Syncs every configured `.ics` feed into `store`, updating conditional cache headers on
/// `feeds` and recording per-feed errors without failing the rest. Returns whether any
/// feed's `etag`/`last_modified`/`name` changed (so callers can persist config).
pub fn sync_feeds<S: StoreAccess>(
    store: &S,
    feeds: &mut [IcsFeedConfig],
    errors: &mut HashMap<String, String>,
    now: i64,
) -> bool {
    let keep: Vec<String> = feeds.iter().map(|f| f.id.clone()).collect();
    let _ = store.with(|s| s.prune_ics_sources(&keep));
    errors.retain(|id, _| keep.contains(id));
    let (from, to) = (now - EVENTS_PAST_MS, now + EVENTS_AHEAD_MS);
    let mut config_changed = false;
    for feed in feeds.iter_mut() {
        let name = if feed.name.trim().is_empty() {
            display_url(&feed.url)
        } else {
            feed.name.clone()
        };
        let _ =
            store.with(|s| s.upsert_ics_source(&feed.id, &name, feed.color.as_deref(), feed.shown));
        if !feed.shown {
            errors.remove(&feed.id);
            continue;
        }
        match fetch_feed(
            &feed.url,
            feed.etag.as_deref(),
            feed.last_modified.as_deref(),
            from,
            to,
        ) {
            Ok(FeedFetch::NotModified {
                etag,
                last_modified,
            }) => {
                if feed.etag != etag || feed.last_modified != last_modified {
                    feed.etag = etag;
                    feed.last_modified = last_modified;
                    config_changed = true;
                }
                let _ = store.with(|s| s.touch_ics_synced(&feed.id, now));
                errors.remove(&feed.id);
            }
            Ok(FeedFetch::Updated {
                events,
                default_name,
                etag,
                last_modified,
            }) => {
                if feed.name.trim().is_empty()
                    && let Some(cal_name) = default_name
                {
                    feed.name = cal_name.clone();
                    let _ = store.with(|s| {
                        s.upsert_ics_source(&feed.id, &cal_name, feed.color.as_deref(), feed.shown)
                    });
                    config_changed = true;
                }
                if feed.etag != etag || feed.last_modified != last_modified {
                    feed.etag = etag;
                    feed.last_modified = last_modified;
                    config_changed = true;
                }
                let _ = store.with(|s| s.replace_ics_events(&feed.id, &events, now));
                errors.remove(&feed.id);
            }
            Err(err) => {
                errors.insert(feed.id.clone(), err);
            }
        }
    }
    config_changed
}

/// Builds the UI status list for subscribed `.ics` feeds by joining config, synced_at
/// timestamps from `sources`, and per-feed errors.
pub fn feed_statuses(
    feeds: &[IcsFeedConfig],
    sources: &[CalendarSource],
    errors: &HashMap<String, String>,
) -> Vec<IcsFeedStatus> {
    feeds
        .iter()
        .map(|f| {
            let source_id = format!("{ICS_PREFIX}{}", f.id);
            let synced_at = sources
                .iter()
                .find(|s| s.id == source_id)
                .and_then(|s| s.synced_at);
            IcsFeedStatus {
                id: f.id.clone(),
                name: f.name.clone(),
                url_display: display_url(&f.url),
                color: f.color.clone(),
                shown: f.shown,
                synced_at,
                last_error: errors.get(&f.id).cloned(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use taskmaster_core::calendar::EventRange;
    use taskmaster_core::{ShowAs, Store};

    fn serve_once_list(
        replies: Vec<(&'static str, &'static str)>,
    ) -> (String, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            let mut seen_headers = Vec::new();
            for (status_and_headers, body) in replies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut req_headers = String::new();
                loop {
                    let mut line = String::new();
                    let n = reader.read_line(&mut line).unwrap();
                    if n == 0 || line == "\r\n" {
                        break;
                    }
                    req_headers.push_str(&line);
                }
                seen_headers.push(req_headers);
                let resp = format!(
                    "{status_and_headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes());
            }
            seen_headers
        });
        (
            format!("http://127.0.0.1:{port}/secret-token/cal.ics?key=abc"),
            handle,
        )
    }

    #[test]
    fn normalizes_webcal_and_masks_secret_paths() {
        assert_eq!(
            normalize_feed_url("webcal://calendar.proton.me/api/v1/secret?token=123").unwrap(),
            "https://calendar.proton.me/api/v1/secret?token=123"
        );
        assert_eq!(
            normalize_feed_url("WEBCALS://example.org/feed.ics").unwrap(),
            "https://example.org/feed.ics"
        );
        assert!(normalize_feed_url("ftp://example.org/feed.ics").is_err());
        assert!(normalize_feed_url("   ").is_err());
        assert_eq!(
            display_url("https://calendar.proton.me/api/v1/secret?token=123"),
            "https://calendar.proton.me/…"
        );
    }

    #[test]
    fn fetches_feed_reads_calname_and_honors_304_not_modified() {
        let ics = "\
BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
X-WR-CALNAME:French Holidays\r\n\
BEGIN:VEVENT\r\n\
UID:h1\r\n\
DTSTART;VALUE=DATE:20261111\r\n\
TRANSP:TRANSPARENT\r\n\
SUMMARY:Armistice\r\n\
URL:https://holidays.example/armistice\r\n\
END:VEVENT\r\n\
BEGIN:VEVENT\r\n\
UID:m1\r\n\
DTSTART:20261105T100000Z\r\n\
DTEND:20261105T110000Z\r\n\
STATUS:TENTATIVE\r\n\
CLASS:PRIVATE\r\n\
SUMMARY:Doctor\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n";
        let (url, server) = serve_once_list(vec![
            (
                "HTTP/1.1 200 OK\r\nContent-Type: text/calendar\r\nETag: \"v1\"\r\n",
                ics,
            ),
            ("HTTP/1.1 304 Not Modified\r\nETag: \"v1\"\r\n", ""),
        ]);
        let store = RefCell::new(Store::open_in_memory().unwrap());
        let mut feeds = vec![IcsFeedConfig {
            id: "f1".into(),
            url,
            name: String::new(),
            color: Some("#2f9e44".into()),
            shown: true,
            etag: None,
            last_modified: None,
        }];
        let mut errors = HashMap::new();
        let now = 1_793_869_200_000; // 2026-11-05 09:00 UTC

        assert!(sync_feeds(&store, &mut feeds, &mut errors, now));
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(feeds[0].name, "French Holidays");
        assert_eq!(feeds[0].etag.as_deref(), Some("\"v1\""));

        let events = store
            .borrow()
            .calendar_events(&EventRange {
                from: now,
                to: now + 10 * 86_400_000,
                from_date: "2026-11-05".into(),
                to_date: "2026-11-15".into(),
            })
            .unwrap();
        assert_eq!(events.len(), 2);
        let doctor = events.iter().find(|e| e.title == "Doctor").unwrap();
        assert_eq!(doctor.show_as, ShowAs::Tentative);
        assert!(doctor.private);
        let holiday = events.iter().find(|e| e.title == "Armistice").unwrap();
        assert_eq!(holiday.show_as, ShowAs::Free);
        assert_eq!(
            holiday.link.as_deref(),
            Some("https://holidays.example/armistice")
        );

        // Second sync sends If-None-Match and keeps events on 304.
        sync_feeds(&store, &mut feeds, &mut errors, now + 60_000);
        assert!(errors.is_empty());
        let seen = server.join().unwrap();
        assert!(
            seen[1]
                .to_ascii_lowercase()
                .contains("if-none-match: \"v1\""),
            "{}",
            seen[1]
        );
        assert_eq!(
            store
                .borrow()
                .calendar_events(&EventRange {
                    from: now,
                    to: now + 10 * 86_400_000,
                    from_date: "2026-11-05".into(),
                    to_date: "2026-11-15".into(),
                })
                .unwrap()
                .len(),
            2
        );
    }

    #[test]
    fn rejects_non_ical_html_and_redacts_secret_url_in_errors() {
        let (url, server) = serve_once_list(vec![(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n",
            "<html><body>Sign in</body></html>",
        )]);
        let err = fetch_feed(&url, None, None, 0, 1_000).unwrap_err();
        server.join().unwrap();
        assert!(err.contains("did not return a valid iCalendar"), "{err}");
        assert!(!err.contains("secret-token"), "{err}");
        assert!(!err.contains("key=abc"), "{err}");
    }
}
