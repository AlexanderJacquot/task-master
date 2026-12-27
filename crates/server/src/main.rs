//! `task-master-server`: runs the sync server, or manages its tokens (docs/server.md).

use std::process::ExitCode;

use taskmaster_core::{MemberRole, invite_link, now_ms, utc_date};
use taskmaster_server::auth::{InviteSpec, Scope, Tokens};
use taskmaster_server::config::Config;
use taskmaster_server::{AppState, TOKENS_FILE, backup, serve};

const USAGE: &str = "usage:
  task-master-server [serve]                      run the server
  task-master-server health                       exit 0 when the local server answers
  task-master-server token add <name> [--scope sync|api:read|api:write] [--user <user>]
  task-master-server token list
  task-master-server token revoke <name>
  task-master-server user add <name> [--role admin|member|viewer]
                                                  a team member (TM_TEAM=on); the first one
                                                  is an admin
  task-master-server user list
  task-master-server user rename <user> <name>
  task-master-server user role <user> admin|member|viewer
  task-master-server user remove <user>           leaves the team; their tokens are revoked
  task-master-server invite add <name> [--role admin|member|viewer] [--days <n>]
                                                  a link that lets them join from the app
  task-master-server invite list
  task-master-server invite revoke <id>
  task-master-server calendar-feed add <label> [--private-titles]
  task-master-server calendar-feed list
  task-master-server calendar-feed revoke <id>
  task-master-server version

Configuration comes from TM_* environment variables (docs/server.md).";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let config = match Config::from_env() {
        Ok(c) => c,
        Err(e) => return fail(&e),
    };
    let result = match args.as_slice() {
        [] | ["serve"] => run(config),
        ["health"] => health(&config),
        ["token", rest @ ..] => token(&config, rest),
        ["user", rest @ ..] => user(&config, rest),
        ["invite", rest @ ..] => invite(&config, rest),
        ["calendar-feed", rest @ ..] => calendar_feed(&config, rest),
        ["version" | "--version" | "-V"] => {
            println!("task-master-server {}", taskmaster_core::VERSION);
            Ok(())
        }
        ["help" | "--help" | "-h"] => {
            println!("{USAGE}");
            Ok(())
        }
        _ => Err(USAGE.to_owned()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => fail(&e),
    }
}

fn fail(message: &str) -> ExitCode {
    eprintln!("{message}");
    ExitCode::FAILURE
}

fn run(config: Config) -> Result<(), String> {
    let state = AppState::open(config)?;
    backup::spawn(state.clone());
    tokio::runtime::Runtime::new()
        .map_err(|e| e.to_string())?
        .block_on(serve(state))
}

/// Asks the server on this machine for `/health` (the container image has no curl).
fn health(config: &Config) -> Result<(), String> {
    let port = config.listen.rsplit(':').next().unwrap_or("8080");
    let url = format!("http://127.0.0.1:{port}/health");
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(5)))
        .build()
        .into();
    agent
        .get(&url)
        .call()
        .map(|_| ())
        .map_err(|e| format!("{url}: {e}"))
}

fn token(config: &Config, args: &[&str]) -> Result<(), String> {
    std::fs::create_dir_all(&config.data_dir).map_err(|e| e.to_string())?;
    let tokens = Tokens::open(&config.data_dir.join(TOKENS_FILE)).map_err(|e| e.to_string())?;
    match args {
        ["add", name, rest @ ..] => {
            let mut scope = Scope::Sync;
            let mut user = None;
            let mut rest = rest;
            while let [flag, value, more @ ..] = rest {
                match *flag {
                    "--scope" => {
                        scope = Scope::parse(value).ok_or_else(|| {
                            format!("unknown scope '{value}': sync, api:read or api:write")
                        })?;
                    }
                    "--user" => {
                        let found = tokens
                            .find_user(value)?
                            .filter(|u| u.removed_at.is_none())
                            .ok_or_else(|| format!("no user '{value}' (user add <name>)"))?;
                        user = Some(found);
                    }
                    _ => return Err(USAGE.to_owned()),
                }
                rest = more;
            }
            if !rest.is_empty() {
                return Err(USAGE.to_owned());
            }
            let token = tokens.add_for(name, scope, user.as_ref().map(|u| u.id.as_str()))?;
            println!("{token}");
            let owner = user.map(|u| format!(" for {}", u.name)).unwrap_or_default();
            eprintln!(
                "token '{}' ({}){owner} created; it is shown only once",
                name.trim(),
                scope.as_str()
            );
            Ok(())
        }
        ["list"] => {
            let list = tokens.list()?;
            if list.is_empty() {
                println!("no tokens");
            }
            for t in list {
                let used = t.last_used_at.map_or_else(
                    || "never used".to_owned(),
                    |ms| format!("last used {}", taskmaster_core::utc_date(ms)),
                );
                let user = t.user.map(|u| format!("\tuser {u}")).unwrap_or_default();
                println!(
                    "{}\t{}\tcreated {}\t{used}{user}",
                    t.name,
                    t.scope,
                    taskmaster_core::utc_date(t.created_at)
                );
            }
            Ok(())
        }
        ["revoke", name] => {
            if tokens.revoke(name)? {
                println!("revoked '{}'", name.trim());
                Ok(())
            } else {
                Err(format!("no token named '{}'", name.trim()))
            }
        }
        _ => Err(USAGE.to_owned()),
    }
}

/// Team members (ADR 033). The running server writes them into the team space at its next
/// team request.
fn user(config: &Config, args: &[&str]) -> Result<(), String> {
    std::fs::create_dir_all(&config.data_dir).map_err(|e| e.to_string())?;
    let tokens = Tokens::open(&config.data_dir.join(TOKENS_FILE)).map_err(|e| e.to_string())?;
    if !config.team {
        eprintln!("note: TM_TEAM is off; users only matter on a team server");
    }
    let find = |who: &str| {
        tokens
            .find_user(who)?
            .filter(|u| u.removed_at.is_none())
            .ok_or_else(|| format!("no user '{who}'"))
    };
    match args {
        ["add", name, rest @ ..] => {
            let role = match rest {
                [] => None,
                ["--role", role] => Some(parse_role(role)?),
                _ => return Err(USAGE.to_owned()),
            };
            let user = tokens.add_user_as(name, role)?;
            println!("{}", user.id);
            eprintln!(
                "user '{}' added as {}; give them a token: token add <device> --user '{}'",
                user.name,
                user.role.as_str(),
                user.name
            );
            Ok(())
        }
        ["list"] => {
            let users = tokens.users()?;
            if users.is_empty() {
                println!("no users");
            }
            for u in users {
                let state = u.removed_at.map_or_else(
                    || u.role.as_str().to_owned(),
                    |ms| format!("removed {}", taskmaster_core::utc_date(ms)),
                );
                println!("{}\t{}\t{state}", u.id, u.name);
            }
            Ok(())
        }
        ["rename", who, name] => {
            let user = tokens.rename_user(&find(who)?.id, name)?;
            println!("renamed to '{}'", user.name);
            Ok(())
        }
        ["role", who, role] => {
            let user = tokens.set_role(&find(who)?.id, parse_role(role)?)?;
            println!("'{}' is now {}", user.name, user.role.as_str());
            Ok(())
        }
        ["remove", who] => {
            let user = find(who)?;
            tokens.remove_user(&user.id)?;
            println!("removed '{}' and revoked their tokens", user.name);
            Ok(())
        }
        _ => Err(USAGE.to_owned()),
    }
}

fn parse_role(role: &str) -> Result<MemberRole, String> {
    MemberRole::parse(role).ok_or_else(|| format!("unknown role '{role}': admin, member or viewer"))
}

/// Invite links (ADR 048), for a team with no admin at a desktop yet.
fn invite(config: &Config, args: &[&str]) -> Result<(), String> {
    std::fs::create_dir_all(&config.data_dir).map_err(|e| e.to_string())?;
    let tokens = Tokens::open(&config.data_dir.join(TOKENS_FILE)).map_err(|e| e.to_string())?;
    match args {
        ["add", name, rest @ ..] => {
            let mut role = MemberRole::Member;
            let mut days = 7;
            let mut rest = rest;
            while let [flag, value, more @ ..] = rest {
                match *flag {
                    "--role" => role = parse_role(value)?,
                    "--days" => {
                        days = value
                            .parse::<i64>()
                            .ok()
                            .filter(|d| (1..=30).contains(d))
                            .ok_or("--days is a number from 1 to 30")?;
                    }
                    _ => return Err(USAGE.to_owned()),
                }
                rest = more;
            }
            if !rest.is_empty() {
                return Err(USAGE.to_owned());
            }
            let (invite, token) = tokens.add_invite(&InviteSpec {
                name,
                role,
                expires_at: now_ms() + days * 24 * 3_600_000,
                for_user: None,
                created_by: None,
            })?;
            let server = config.public_url.as_deref();
            println!(
                "{}",
                invite_link(server.unwrap_or("https://<server>"), &token)
            );
            eprintln!(
                "'{}' can join as {} until {}; the link works once and is shown only now",
                invite.name,
                invite.role.as_str(),
                utc_date(invite.expires_at)
            );
            if server.is_none() {
                eprintln!("TM_PUBLIC_URL is not set: put the server's address in the link");
            }
            Ok(())
        }
        ["list"] => {
            let open = tokens.open_invites()?;
            if open.is_empty() {
                println!("no open invites");
            }
            for i in open {
                let what = match i.user_id {
                    Some(_) => "another device",
                    None => i.role.as_str(),
                };
                println!(
                    "{}\t{}\t{what}\tby {}\tuntil {}",
                    i.id,
                    i.name,
                    i.invited_by,
                    utc_date(i.expires_at)
                );
            }
            Ok(())
        }
        ["revoke", id] => {
            if tokens.revoke_invite(id)? {
                println!("revoked");
                Ok(())
            } else {
                Err(format!("no open invite '{id}'"))
            }
        }
        _ => Err(USAGE.to_owned()),
    }
}

fn calendar_feed(config: &Config, args: &[&str]) -> Result<(), String> {
    std::fs::create_dir_all(&config.data_dir).map_err(|e| e.to_string())?;
    let feeds =
        taskmaster_server::calendar_feed::CalendarFeeds::open(&config.data_dir.join(TOKENS_FILE))
            .map_err(|e| e.to_string())?;
    match args {
        ["add", label, rest @ ..] => {
            let mut private_titles = false;
            for flag in rest {
                if *flag == "--private-titles" {
                    private_titles = true;
                } else {
                    return Err(USAGE.to_owned());
                }
            }
            let (link, token) = feeds.add(label, private_titles, "cli")?;
            let base = config
                .public_url
                .as_deref()
                .unwrap_or("https://<server>")
                .trim_end_matches('/');
            println!("{base}/calendar/feed/{token}.ics");
            eprintln!(
                "calendar feed '{}' ({}) created; the URL is shown only once",
                link.label, link.id
            );
            if config.public_url.is_none() {
                eprintln!("TM_PUBLIC_URL is not set: put the server's address in the URL");
            }
            Ok(())
        }
        ["list"] => {
            let list = feeds.list()?;
            if list.is_empty() {
                println!("no calendar feed links");
            }
            for f in list {
                let used = f.last_used_at.map_or_else(
                    || "never used".to_owned(),
                    |ms| format!("last used {}", utc_date(ms)),
                );
                let priv_flag = if f.private_titles {
                    "\tprivate-titles"
                } else {
                    ""
                };
                println!(
                    "{}\t{}\tcreated {}\t{used}{priv_flag}",
                    f.id,
                    f.label,
                    utc_date(f.created_at)
                );
            }
            Ok(())
        }
        ["revoke", id] => {
            if feeds.revoke(id)? {
                println!("revoked");
                Ok(())
            } else {
                Err(format!("no calendar feed '{id}'"))
            }
        }
        _ => Err(USAGE.to_owned()),
    }
}
