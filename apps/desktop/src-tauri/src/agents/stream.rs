//! Claude Code and Antigravity `--output-format stream-json` output, one JSON object per
//! line, read into what the app shows: a live activity line, permission denials, and the
//! final result. Unknown lines and fields are ignored, so newer versions keep working.

use serde_json::Value;

/// The end of a run (`"type": "result"` or Antigravity `"event": "result"`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunResult {
    pub is_error: bool,
    /// `success`, `error_max_turns`, `error_during_execution`, …
    pub subtype: String,
    /// The agent's final message.
    pub text: Option<String>,
    pub cost_usd_micros: Option<i64>,
    pub turns: Option<i64>,
    /// How long the run took, in ms.
    pub duration_ms: Option<i64>,
    /// Tools refused because the permission mode needed an approval nobody could give, each
    /// with the start of its command or its file (see [`refused`]).
    pub denials: Vec<String>,
    /// The conversation id reported on the terminal result event (Antigravity).
    pub conversation_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// The session started (`system/init`), with Claude Code's session id.
    Started {
        session_id: String,
    },
    /// What the agent is doing now, for the status line.
    Activity(String),
    /// A tool was refused.
    Denied {
        tool: String,
    },
    Finished(RunResult),
    /// Anything else.
    Other,
}

/// Longest activity line, in characters.
const ACTIVITY_CHARS: usize = 90;

/// Words kept of a refused command.
const REFUSED_WORDS: usize = 4;

pub fn parse_line(line: &str) -> Event {
    let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
        return Event::Other;
    };
    let text = |key: &str| value.get(key).and_then(Value::as_str);
    // Claude Code stream-json uses `"type"`; Antigravity uses `"event"` or envelope keys
    // (`init`, `step_update`, `result`).
    match (text("type"), text("subtype")) {
        (Some("system"), Some("init")) => match text("session_id") {
            Some(id) => Event::Started {
                session_id: id.to_owned(),
            },
            None => Event::Other,
        },
        (Some("system"), Some("permission_denied")) => Event::Denied {
            tool: text("tool_name").unwrap_or("a tool").to_owned(),
        },
        (Some("assistant"), _) => assistant(&value),
        (Some("result"), _) => Event::Finished(result(&value)),
        _ => parse_antigravity(&value),
    }
}

/// Parses an Antigravity CLI (`agy --output-format stream-json`) NDJSON line.
fn parse_antigravity(value: &Value) -> Event {
    let event = value.get("event").and_then(Value::as_str);
    if event == Some("init") || value.get("init").is_some_and(Value::is_object) {
        let id = value
            .get("conversation_id")
            .and_then(Value::as_str)
            .or_else(|| {
                value
                    .pointer("/init/conversation_id")
                    .and_then(Value::as_str)
            })
            .filter(|id| !id.is_empty());
        return match id {
            Some(session_id) => Event::Started {
                session_id: session_id.to_owned(),
            },
            None => Event::Other,
        };
    }
    if event == Some("step_update") || value.get("step_update").is_some_and(Value::is_object) {
        let step = value.get("step_update").unwrap_or(value);
        let step_type = step.get("step_type").and_then(Value::as_str).unwrap_or("");
        if let Some(tool) = step.get("tool_name").and_then(Value::as_str)
            && !tool.is_empty()
        {
            let input = step
                .get("tool_input")
                .or_else(|| step.get("tool_info"))
                .unwrap_or(&Value::Null);
            return Event::Activity(clip(&describe_tool(tool, input)));
        }
        if step_type == "agent_response" {
            let line = step
                .get("text_delta")
                .or_else(|| step.get("text"))
                .and_then(Value::as_str)
                .and_then(|t| t.lines().map(str::trim).find(|l| !l.is_empty()));
            if let Some(line) = line
                && line.len() >= 12
            {
                return Event::Activity(clip(line));
            }
        }
        return Event::Other;
    }
    if event == Some("result") || value.get("result").is_some_and(Value::is_object) {
        let body = value
            .get("result")
            .filter(|v| v.is_object())
            .unwrap_or(value);
        return Event::Finished(antigravity_result(value, body));
    }
    Event::Other
}

fn antigravity_result(outer: &Value, body: &Value) -> RunResult {
    let status = body
        .get("status")
        .or_else(|| outer.get("status"))
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let is_error = body
        .get("is_error")
        .and_then(Value::as_bool)
        .unwrap_or_else(|| !status.eq_ignore_ascii_case("success"));
    let text = body
        .get("response")
        .or_else(|| body.get("error"))
        .or_else(|| body.get("message"))
        .or_else(|| outer.get("response"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_owned);
    let duration_ms = body
        .get("duration_ms")
        .and_then(Value::as_i64)
        .filter(|ms| *ms >= 0)
        .or_else(|| {
            body.get("duration_seconds")
                .and_then(Value::as_f64)
                .filter(|s| s.is_finite() && *s >= 0.0)
                .map(|s| (s * 1000.0).round() as i64)
        });
    let conversation_id = body
        .get("conversation_id")
        .or_else(|| outer.get("conversation_id"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_owned);
    RunResult {
        is_error,
        subtype: status.to_ascii_lowercase(),
        text,
        cost_usd_micros: body
            .get("total_cost_usd")
            .and_then(Value::as_f64)
            .filter(|c| c.is_finite() && *c >= 0.0)
            .map(|c| (c * 1_000_000.0).round() as i64),
        turns: body
            .get("num_turns")
            .or_else(|| body.get("turns"))
            .and_then(Value::as_i64),
        duration_ms,
        denials: Vec::new(),
        conversation_id,
    }
}

/// One stream line as readable text for the run log a "Watch in terminal" window follows:
/// Claude's words, each tool it uses, refusals, and the end. Empty for anything else.
pub fn readable(line: &str) -> Vec<String> {
    let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
        return Vec::new();
    };
    let text = |key: &str| value.get(key).and_then(Value::as_str);
    match (text("type"), text("subtype")) {
        (Some("system"), Some("init")) => {
            let mut started = String::from("● Agent started");
            if let Some(model) = text("model") {
                started.push_str(&format!(" ({model})"));
            }
            vec![started]
        }
        (Some("system"), Some("permission_denied")) => {
            vec![format!(
                "  ✗ Not allowed: {}",
                text("tool_name").unwrap_or("a tool")
            )]
        }
        (Some("assistant"), _) => {
            let content = value
                .pointer("/message/content")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or_default();
            let mut out = Vec::new();
            for item in content {
                match item["type"].as_str() {
                    Some("text") => {
                        let said = item["text"].as_str().unwrap_or_default().trim();
                        if !said.is_empty() {
                            out.push(String::new());
                            out.extend(said.lines().map(str::to_owned));
                        }
                    }
                    Some("tool_use") => {
                        let name = item["name"].as_str().unwrap_or("a tool");
                        out.push(format!("  → {}", describe_tool(name, &item["input"])));
                    }
                    _ => {}
                }
            }
            out
        }
        (Some("result"), _) => {
            let r = result(&value);
            let mut end = format!("● Finished ({})", r.subtype.replace('_', " "));
            if let Some(turns) = r.turns {
                end.push_str(&format!(" · {turns} turns"));
            }
            if let Some(micros) = r.cost_usd_micros {
                end.push_str(&format!(" · ${:.4}", micros as f64 / 1_000_000.0));
            }
            vec![String::new(), end]
        }
        _ => readable_antigravity(&value),
    }
}

fn readable_antigravity(value: &Value) -> Vec<String> {
    let event = value.get("event").and_then(Value::as_str);
    if event == Some("init") || value.get("init").is_some_and(Value::is_object) {
        let mut started = String::from("● Agent started");
        if let Some(model) = value
            .pointer("/init/model")
            .or_else(|| value.get("model"))
            .and_then(Value::as_str)
            .filter(|m| !m.is_empty())
        {
            started.push_str(&format!(" ({model})"));
        }
        return vec![started];
    }
    if event == Some("step_update") || value.get("step_update").is_some_and(Value::is_object) {
        let step = value.get("step_update").unwrap_or(value);
        if let Some(tool) = step.get("tool_name").and_then(Value::as_str)
            && !tool.is_empty()
            && step.get("state").and_then(Value::as_str) != Some("DONE")
        {
            let input = step
                .get("tool_input")
                .or_else(|| step.get("tool_info"))
                .unwrap_or(&Value::Null);
            return vec![format!("  → {}", describe_tool(tool, input))];
        }
        if let Some(said) = step
            .get("text_delta")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|t| !t.is_empty())
        {
            return said.lines().map(str::to_owned).collect();
        }
        return Vec::new();
    }
    if event == Some("result") || value.get("result").is_some_and(Value::is_object) {
        let body = value
            .get("result")
            .filter(|v| v.is_object())
            .unwrap_or(value);
        let r = antigravity_result(value, body);
        let mut end = format!("● Finished ({})", r.subtype.replace('_', " "));
        if let Some(turns) = r.turns {
            end.push_str(&format!(" · {turns} turns"));
        }
        return vec![String::new(), end];
    }
    Vec::new()
}

/// The last tool use of an assistant message, else the start of its text.
fn assistant(value: &Value) -> Event {
    let content = value
        .pointer("/message/content")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let tool = content.iter().rev().find(|c| c["type"] == "tool_use");
    if let Some(tool) = tool {
        let name = tool["name"].as_str().unwrap_or("a tool");
        return Event::Activity(clip(&describe_tool(name, &tool["input"])));
    }
    let said = content
        .iter()
        .filter(|c| c["type"] == "text")
        .filter_map(|c| c["text"].as_str())
        .flat_map(str::lines)
        .map(str::trim)
        .find(|l| !l.is_empty());
    match said {
        Some(line) => Event::Activity(clip(line)),
        None => Event::Other,
    }
}

fn result(value: &Value) -> RunResult {
    let denials = value["permission_denials"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|d| Some(refused(d["tool_name"].as_str()?, &d["tool_input"])))
                .collect()
        })
        .unwrap_or_default();
    RunResult {
        is_error: value["is_error"].as_bool().unwrap_or(false),
        subtype: value["subtype"].as_str().unwrap_or("unknown").to_owned(),
        text: value["result"]
            .as_str()
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(str::to_owned),
        cost_usd_micros: value["total_cost_usd"]
            .as_f64()
            .filter(|c| c.is_finite() && *c >= 0.0)
            .map(|c| (c * 1_000_000.0).round() as i64),
        turns: value["num_turns"].as_i64(),
        duration_ms: value["duration_ms"].as_i64().filter(|ms| *ms >= 0),
        denials,
        conversation_id: value
            .get("session_id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .map(str::to_owned),
    }
}

/// A refused tool, with enough to recognize it: "Bash (`git push -f origin`)", "Write
/// (notes.txt)". This is kept with the session and synced, so a command is cut to its first
/// words, without assignments (they may hold secrets).
fn refused(tool: &str, input: &Value) -> String {
    let field = |key: &str| input[key].as_str().unwrap_or_default();
    let command = field("command")
        .split_whitespace()
        .filter(|word| !word.contains('='))
        .take(REFUSED_WORDS)
        .collect::<Vec<_>>()
        .join(" ");
    let file = ["file_path", "notebook_path"]
        .into_iter()
        .map(field)
        .find(|path| !path.is_empty())
        .and_then(|path| path.rsplit(['/', '\\']).next())
        .unwrap_or_default();
    match (tool, command.as_str(), file) {
        ("Bash", command, _) if !command.is_empty() => format!("{tool} (`{}`)", clip(command)),
        (_, _, "") => tool.to_owned(),
        (_, _, file) => format!("{tool} ({file})"),
    }
}

/// "Editing store.rs", "Running `cargo test`", …
fn describe_tool(name: &str, input: &Value) -> String {
    let field = |key: &str| input.get(key).and_then(Value::as_str).unwrap_or_default();
    let file = |key: &str| {
        let path = field(key);
        path.rsplit(['/', '\\']).next().unwrap_or(path).to_owned()
    };
    if let Some(tool) = name
        .strip_prefix("mcp__task-master__")
        .or_else(|| name.strip_prefix("task-master/"))
        .or_else(|| name.strip_prefix("task-master:"))
    {
        return match tool {
            "add_note" => format!("Noting: {}", field("body")),
            "create_task" => format!("Planning: {}", field("title")),
            "update_task" => "Updating a task".into(),
            "complete_session" => "Writing the summary".into(),
            _ => "Reading tasks".into(),
        };
    }
    match name {
        "Bash" | "run_command" => {
            let cmd = field("command");
            let cmd = if cmd.is_empty() {
                field("CommandLine")
            } else {
                cmd
            };
            let command = cmd.lines().next().unwrap_or_default();
            if command.is_empty() {
                "Running command".into()
            } else {
                format!("Running `{command}`")
            }
        }
        "Edit"
        | "MultiEdit"
        | "Write"
        | "NotebookEdit"
        | "edit_file"
        | "write_file"
        | "replace_file_content"
        | "multi_replace_file_content"
        | "write_to_file" => {
            let key = if name == "NotebookEdit" {
                "notebook_path"
            } else if !field("file_path").is_empty() {
                "file_path"
            } else if !field("Path").is_empty() {
                "Path"
            } else {
                "TargetFile"
            };
            let target = file(key);
            if target.is_empty() {
                "Editing files".into()
            } else {
                format!("Editing {target}")
            }
        }
        "Read" | "read_file" | "view_file" => {
            let key = if !field("file_path").is_empty() {
                "file_path"
            } else if !field("Path").is_empty() {
                "Path"
            } else {
                "AbsolutePath"
            };
            let target = file(key);
            if target.is_empty() {
                "Reading files".into()
            } else {
                format!("Reading {target}")
            }
        }
        "Grep" | "Glob" | "grep_search" | "find_by_name" => {
            let pat = field("pattern");
            let pat = if pat.is_empty() { field("Query") } else { pat };
            if pat.is_empty() {
                "Searching".into()
            } else {
                format!("Searching for {pat}")
            }
        }
        "WebFetch" | "WebSearch" | "search_web" | "read_url_content" => "Browsing the web".into(),
        "Task" | "Agent" | "invoke_subagent" => {
            let desc = field("description");
            let desc = if desc.is_empty() { field("Role") } else { desc };
            if desc.is_empty() {
                "Delegating".into()
            } else {
                format!("Delegating: {desc}")
            }
        }
        "TodoWrite" | "update_steps" => "Planning".into(),
        "ToolSearch" => "Loading tools".into(),
        "call_mcp_tool" => {
            let server = field("ServerName");
            let tool = field("ToolName");
            if server == "task-master" && !tool.is_empty() {
                describe_tool(&format!("mcp__task-master__{tool}"), &input["Arguments"])
            } else if !server.is_empty() && !tool.is_empty() {
                format!("Using {server}: {tool}")
            } else {
                "Using MCP tool".into()
            }
        }
        other => match other.strip_prefix("mcp__") {
            Some(rest) => format!("Using {}", rest.replace("__", ": ")),
            None => format!("Using {other}"),
        },
    }
}

fn clip(text: &str) -> String {
    let text = text.trim();
    match text.char_indices().nth(ACTIVITY_CHARS) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A real run (Claude Code 2.1.318), trimmed: Bash allowed, Write denied.
    const RUN: &str = include_str!("fixtures/run.jsonl");

    #[test]
    fn a_recorded_run_reads_as_a_log_to_watch() {
        let log: Vec<String> = RUN.lines().flat_map(readable).collect();
        assert_eq!(log[0], "● Agent started (claude-haiku-5-5)");
        assert!(
            log.contains(&"  → Running `echo hello`".to_owned()),
            "{log:#?}"
        );
        assert!(
            log.contains(&"  → Editing notes.txt".to_owned()),
            "{log:#?}"
        );
        assert!(
            log.contains(&"  ✗ Not allowed: Write".to_owned()),
            "{log:#?}"
        );
        assert!(
            log.last().unwrap().starts_with("● Finished (success)"),
            "{log:#?}"
        );
        // Tool results and other noise stay out.
        assert!(!log.iter().any(|l| l.contains("tool_result")), "{log:#?}");
        assert!(readable("not json").is_empty());
    }

    #[test]
    fn a_recorded_run_reads_as_status_updates_and_a_result() {
        let events: Vec<Event> = RUN
            .lines()
            .map(parse_line)
            .filter(|e| *e != Event::Other)
            .collect();
        assert_eq!(
            events[..4],
            [
                Event::Started {
                    session_id: "0199a000-0000-7000-8000-00000000abcd".into()
                },
                Event::Activity("Running `echo hello`".into()),
                Event::Activity("Editing notes.txt".into()),
                Event::Denied {
                    tool: "Write".into()
                },
            ]
        );
        let Some(Event::Finished(result)) = events.last() else {
            panic!("no result in {events:?}");
        };
        assert!(!result.is_error);
        assert_eq!(result.subtype, "success");
        assert_eq!(result.turns, Some(3));
        assert_eq!(result.cost_usd_micros, Some(3127));
        assert_eq!(result.duration_ms, Some(4414));
        assert_eq!(result.denials, ["Write (notes.txt)"]);
        assert!(
            result
                .text
                .as_deref()
                .unwrap()
                .starts_with("The shell command printed")
        );
        assert!(
            matches!(&events[events.len() - 2], Event::Activity(t) if t.starts_with("The shell"))
        );
    }

    #[test]
    fn refused_tools_say_what_they_tried() {
        let bash = |command: &str| refused("Bash", &serde_json::json!({ "command": command }));
        assert_eq!(
            bash("git push -f origin main"),
            "Bash (`git push -f origin`)"
        );
        assert_eq!(bash("TOKEN=abc gh  api\nuser"), "Bash (`gh api user`)");
        assert_eq!(bash(" "), "Bash");
        assert_eq!(
            refused("Edit", &serde_json::json!({ "file_path": r"C:\dev\a.rs" })),
            "Edit (a.rs)"
        );
        assert_eq!(refused("WebSearch", &Value::Null), "WebSearch");
    }

    #[test]
    fn tools_are_described_briefly() {
        let describe = |name: &str, input: Value| describe_tool(name, &input);
        assert_eq!(
            describe(
                "Read",
                serde_json::json!({ "file_path": r"C:\dev\src\lib.rs" })
            ),
            "Reading lib.rs"
        );
        assert_eq!(
            describe(
                "Bash",
                serde_json::json!({ "command": "cargo test\n--quiet" })
            ),
            "Running `cargo test`"
        );
        assert_eq!(
            describe(
                "mcp__task-master__add_note",
                serde_json::json!({ "body": "Found it" })
            ),
            "Noting: Found it"
        );
        assert_eq!(
            describe("mcp__github__create_pr", serde_json::json!({})),
            "Using github: create_pr"
        );
        assert_eq!(describe("Frobnicate", Value::Null), "Using Frobnicate");
        let long = clip(&"x".repeat(200));
        assert_eq!(long.chars().count(), ACTIVITY_CHARS + 1);
    }

    #[test]
    fn errors_and_noise_are_handled() {
        let failed = parse_line(
            r#"{"type":"result","subtype":"error_max_turns","is_error":true,"num_turns":6,"total_cost_usd":0.5}"#,
        );
        assert_eq!(
            failed,
            Event::Finished(RunResult {
                is_error: true,
                subtype: "error_max_turns".into(),
                text: None,
                cost_usd_micros: Some(500_000),
                turns: Some(6),
                duration_ms: None,
                denials: Vec::new(),
                conversation_id: None,
            })
        );
        assert_eq!(parse_line("not json"), Event::Other);
        assert_eq!(parse_line(""), Event::Other);
        assert_eq!(parse_line(r#"{"type":"rate_limit_event"}"#), Event::Other);
        assert_eq!(
            parse_line(r#"{"type":"assistant","message":{"content":[{"type":"thinking"}]}}"#),
            Event::Other
        );
    }

    #[test]
    fn antigravity_stream_events_parse_into_started_activity_and_result() {
        let init = r#"{"event":"init","conversation_id":"c3b66b04-872b-4fbe-a3a4-058a026ef20a","init":{"cwd":"/work","tools":["run_command"]}}"#;
        assert_eq!(
            parse_line(init),
            Event::Started {
                session_id: "c3b66b04-872b-4fbe-a3a4-058a026ef20a".into()
            }
        );
        assert_eq!(readable(init), vec!["● Agent started"]);

        // Both with and without the outer `"event"` key.
        let tool = r#"{"step_update":{"conversation_id":"c3b66b04-872b-4fbe-a3a4-058a026ef20a","step_index":1,"state":"ACTIVE","step_type":"tool","tool_name":"run_command","tool_input":{"CommandLine":"cargo test"}}}"#;
        assert_eq!(
            parse_line(tool),
            Event::Activity("Running `cargo test`".into())
        );
        assert_eq!(readable(tool), vec!["  → Running `cargo test`"]);

        let mcp = r#"{"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"call_mcp_tool","tool_input":{"ServerName":"task-master","ToolName":"add_note","Arguments":{"body":"Tests pass"}}}}"#;
        assert_eq!(
            parse_line(mcp),
            Event::Activity("Noting: Tests pass".into())
        );

        let done = r#"{"event":"result","result":{"conversation_id":"c3b66b04-872b-4fbe-a3a4-058a026ef20a","status":"SUCCESS","response":"All fixed.","num_turns":4,"duration_seconds":12.5}}"#;
        assert_eq!(
            parse_line(done),
            Event::Finished(RunResult {
                is_error: false,
                subtype: "success".into(),
                text: Some("All fixed.".into()),
                cost_usd_micros: None,
                turns: Some(4),
                duration_ms: Some(12_500),
                denials: Vec::new(),
                conversation_id: Some("c3b66b04-872b-4fbe-a3a4-058a026ef20a".into()),
            })
        );

        let failed = r#"{"event":"result","status":"ERROR","error":"Quota exceeded"}"#;
        assert_eq!(
            parse_line(failed),
            Event::Finished(RunResult {
                is_error: true,
                subtype: "error".into(),
                text: Some("Quota exceeded".into()),
                cost_usd_micros: None,
                turns: None,
                duration_ms: None,
                denials: Vec::new(),
                conversation_id: None,
            })
        );
    }
}
