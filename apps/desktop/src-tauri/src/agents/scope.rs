//! What each permission mode lets a session do (ADR 045). A background run has nobody to
//! approve a tool, so anything the mode does not settle up front is lost: every mode comes
//! with the rules that make it usable, as a Claude Code settings file passed with
//! `--settings`. They add to the user's and the project's own Claude Code settings, whose
//! deny rules still win.
//!
//! Every mode also turns off the advisor (`advisorModel`), which a user may have set for their
//! own sessions: each call resends the whole conversation to another model, uncached, and a
//! short background run calls it about once, so it came to a quarter of what those runs used.

use serde_json::{Value, json};
use taskmaster_core::AgentProvider;

/// Looking without touching: web search, and the git and GitHub reads Claude Code does not
/// already allow by itself. Only commands with no option that writes or runs something, and
/// no `WebFetch`: these are the modes for a folder one does not trust, and a page address
/// can carry what was read there.
const READ_RULES: &[&str] = &[
    "WebSearch",
    "Bash(git ls-tree *)",
    "Bash(git worktree list *)",
    "Bash(gh issue list *)",
    "Bash(gh issue view *)",
    "Bash(gh pr checks *)",
    "Bash(gh pr diff *)",
    "Bash(gh pr list *)",
    "Bash(gh pr view *)",
    "Bash(gh release list *)",
    "Bash(gh release view *)",
    "Bash(gh repo view *)",
    "Bash(gh run list *)",
    "Bash(gh run view *)",
];

/// Doing the work: any command (git, gh, package managers, scripts), and reads anywhere (a
/// session that moved into a worktree still reads the main checkout). Single commands
/// cannot be listed: real ones are pipelines, loops and scripts.
const WORK_RULES: &[&str] = &["Bash", "Read", "WebFetch", "WebSearch"];

/// What a working session still never does. Guardrails against a slip, not a boundary:
/// rules match how a command is written, and a script can do the same.
const GUARD_RULES: &[&str] = &[
    "Bash(sudo *)",
    "Bash(gh repo delete *)",
    "Bash(git push --force *)",
    "Bash(git push -f *)",
    "Bash(git push * --force)",
    "Bash(git push * --force *)",
    "Bash(git push * -f)",
    "Bash(git push * -f *)",
];

/// Antigravity read-only allow rules (`plan` and `default` modes, ADR 052).
const AGY_READ_RULES: &[&str] = &[
    "mcp(task-master/*)",
    "mcp(task-master)",
    "command(git ls-tree)",
    "command(git worktree list)",
    "command(gh issue list)",
    "command(gh issue view)",
    "command(gh pr checks)",
    "command(gh pr diff)",
    "command(gh pr list)",
    "command(gh pr view)",
    "command(gh release list)",
    "command(gh release view)",
    "command(gh repo view)",
    "command(gh run list)",
    "command(gh run view)",
];

/// Antigravity work allow rules (`acceptEdits` mode): task-master MCP, commands, reads.
const AGY_WORK_RULES: &[&str] = &[
    "mcp(task-master/*)",
    "mcp(task-master)",
    "command(*)",
    "read_file(*)",
    "read_url(*)",
];

/// Antigravity guardrails matching [`GUARD_RULES`] for `acceptEdits`.
const AGY_GUARD_RULES: &[&str] = &[
    "command(sudo)",
    "command(gh repo delete)",
    "command(regex:^git\\s+push\\b.*\\s(-f|--force)(\\s|$))",
];

/// The Antigravity `--settings` JSON of a session in `mode` (ADR 052).
pub fn antigravity_settings(mode: &str) -> String {
    let settings: Value = match mode {
        "acceptEdits" => json!({
            "permissions": { "allow": AGY_WORK_RULES, "deny": AGY_GUARD_RULES },
        }),
        "plan" | "default" => json!({
            "permissions": { "allow": AGY_READ_RULES },
        }),
        _ => json!({}),
    };
    format!("{settings:#}\n")
}

/// The Claude Code settings of a session in `mode`.
pub fn claude_settings(mode: &str) -> String {
    let mut settings: Value = match mode {
        "acceptEdits" => json!({
            "permissions": { "allow": WORK_RULES, "deny": GUARD_RULES },
        }),
        "plan" => json!({
            // Otherwise, where auto mode is available, its classifier approves commands
            // during planning, writes included: a plan-only run could commit.
            "useAutoModeDuringPlan": false,
            "permissions": { "allow": READ_RULES },
        }),
        "default" => json!({ "permissions": { "allow": READ_RULES } }),
        // "Everything" asks for nothing, and unknown modes get nothing.
        _ => json!({}),
    };
    // An empty model turns the advisor off; leaving the key out keeps the user's.
    settings["advisorModel"] = json!("");
    format!("{settings:#}\n")
}

/// What the session is told about its mode, for its system prompt / opening message.
pub fn rules(mode: &str) -> &'static str {
    rules_for(AgentProvider::Claude, mode)
}

/// What a session for `provider` is told about its permission mode.
pub fn rules_for(provider: AgentProvider, mode: &str) -> &'static str {
    match mode {
        "acceptEdits" => {
            "You may edit files in the folder and run any command without approval: git, gh, \
             package managers, tests, scripts. Put git worktrees inside the folder, where git \
             ignores them (add the path to .git/info/exclude if needed): files elsewhere can \
             be read, but not edited with the edit tools. sudo, forced \
             pushes (--force-with-lease is fine) and deleting a repository are refused."
        }
        "plan" => {
            "You may only look: read files, read-only git and gh commands, web search. Changing \
             anything is refused; end with a plan."
        }
        "default" => match provider {
            AgentProvider::Claude => {
                "You may read files, use read-only git and gh commands and search the web. Edits \
                 and other commands are refused unless the user's Claude Code settings allow them."
            }
            AgentProvider::Antigravity => {
                "You may read files, use read-only git and gh commands and search the web. Edits \
                 and other commands are refused unless the user's Antigravity settings allow them."
            }
        },
        _ => "You may edit files and run any command without approval.",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(mode: &str) -> Value {
        serde_json::from_str(&claude_settings(mode)).unwrap()
    }

    fn list(value: &Value) -> Vec<&str> {
        value
            .as_array()
            .map(|rules| rules.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default()
    }

    #[test]
    fn edit_mode_runs_any_command_but_a_few() {
        let s = settings("acceptEdits");
        let allow = list(&s["permissions"]["allow"]);
        assert!(allow.contains(&"Bash") && allow.contains(&"Read"));
        assert!(
            !allow.contains(&"Edit") && !allow.contains(&"Write"),
            "edits stay in the folder"
        );
        let deny = list(&s["permissions"]["deny"]);
        assert!(deny.contains(&"Bash(sudo *)") && deny.contains(&"Bash(git push -f *)"));
        assert!(!deny.iter().any(|r| r.contains("lease")));
    }

    #[test]
    fn the_other_modes_only_read() {
        for mode in ["plan", "default"] {
            let s = settings(mode);
            let allow = list(&s["permissions"]["allow"]);
            assert!(allow.contains(&"Bash(gh pr view *)"));
            assert!(!allow.contains(&"Bash"), "{mode}: {allow:?}");
            assert!(!allow.contains(&"WebFetch"), "{mode}: {allow:?}");
            for word in ["push", "commit", "git *", "gh *", "create", "merge", "api"] {
                assert!(!allow.iter().any(|r| r.contains(word)), "{mode}: {word}");
            }
        }
        assert_eq!(settings("plan")["useAutoModeDuringPlan"], false);
    }

    #[test]
    fn everything_adds_no_rules() {
        assert_eq!(settings("bypassPermissions"), json!({ "advisorModel": "" }));
        assert_eq!(settings("yolo"), json!({ "advisorModel": "" }));
    }

    #[test]
    fn no_mode_calls_the_advisor() {
        for mode in taskmaster_core::PERMISSION_MODES {
            assert_eq!(settings(mode)["advisorModel"], "", "{mode}");
        }
    }

    #[test]
    fn every_mode_is_explained_to_the_session() {
        let told: Vec<_> = taskmaster_core::PERMISSION_MODES
            .iter()
            .map(|mode| rules(mode))
            .collect();
        for (i, text) in told.iter().enumerate() {
            assert!(!told[..i].contains(text), "{text}");
        }
    }

    #[test]
    fn antigravity_settings_match_each_permission_mode() {
        let edit: Value = serde_json::from_str(&antigravity_settings("acceptEdits")).unwrap();
        let allow = list(&edit["permissions"]["allow"]);
        let deny = list(&edit["permissions"]["deny"]);
        assert!(allow.contains(&"mcp(task-master/*)"));
        assert!(allow.contains(&"command(*)"));
        assert!(deny.contains(&"command(sudo)"));
        assert!(deny.contains(&"command(gh repo delete)"));

        for mode in ["plan", "default"] {
            let s: Value = serde_json::from_str(&antigravity_settings(mode)).unwrap();
            let allow = list(&s["permissions"]["allow"]);
            assert!(allow.contains(&"mcp(task-master/*)"));
            assert!(!allow.contains(&"command(*)"));
        }
        assert_eq!(
            serde_json::from_str::<Value>(&antigravity_settings("bypassPermissions")).unwrap(),
            json!({})
        );
        assert!(rules_for(AgentProvider::Antigravity, "default").contains("Antigravity"));
    }
}
