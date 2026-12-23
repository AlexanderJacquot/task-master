//! Who may call the server: bearer tokens made on the server (stored hashed in
//! `server.sqlite`), and OpenID Connect sign-in that trades a provider's ID token for one.

use std::fmt::Write as _;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use jsonwebtoken::jwk::JwkSet;
use jsonwebtoken::{Algorithm, DecodingKey, Validation};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use taskmaster_core::{INVITE_PREFIX, MemberRole, TeamDevice, TeamInvite, new_id, now_ms};

/// What a token may do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Scope {
    /// Devices: push, pull, events, attachment content.
    Sync,
    /// Read the API (M14).
    ApiRead,
    /// Read and write the API (M14).
    ApiWrite,
}

impl Scope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sync => "sync",
            Self::ApiRead => "api:read",
            Self::ApiWrite => "api:write",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "sync" => Self::Sync,
            "api:read" => Self::ApiRead,
            "api:write" => Self::ApiWrite,
            _ => return None,
        })
    }

    /// Whether a token with this scope may do what `needed` covers.
    pub fn allows(self, needed: Self) -> bool {
        self == needed || (self == Self::ApiWrite && needed == Self::ApiRead)
    }
}

/// A token as `token list` shows it (never the token itself).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TokenInfo {
    pub name: String,
    pub scope: String,
    pub created_at: i64,
    pub last_used_at: Option<i64>,
    /// The user it belongs to (team mode, ADR 033), by name.
    pub user: Option<String>,
}

/// What a valid token grants.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Grant {
    pub scope: Scope,
    /// The user it belongs to (ADR 033); `None` for a token made without `--user`.
    pub user: Option<User>,
}

/// A person of the team (ADR 033). Their id is their member id in the team space.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct User {
    pub id: String,
    pub name: String,
    /// What they may do in the team space (ADR 048). An unknown one counts as a viewer.
    pub role: MemberRole,
    pub created_at: i64,
    /// Set by `user remove`: the member leaves the team; their tokens are revoked.
    pub removed_at: Option<i64>,
}

/// An invite to make (ADR 048).
#[derive(Debug, Clone)]
pub struct InviteSpec<'a> {
    pub name: &'a str,
    pub role: MemberRole,
    pub expires_at: i64,
    /// Adds a device to this user instead of a new user.
    pub for_user: Option<&'a str>,
    /// The admin (or the user themself, for a device) who makes it; `None` from the CLI.
    pub created_by: Option<&'a str>,
}

/// Why an invite does not open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InviteError {
    /// Unknown (or revoked), used or expired: says which.
    Gone(String),
    /// Something the people involved can settle.
    Refused(String),
    Internal(String),
}

impl From<rusqlite::Error> for InviteError {
    fn from(e: rusqlite::Error) -> Self {
        Self::Internal(e.to_string())
    }
}

/// What redeeming an invite gives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Joined {
    pub user_id: String,
    pub token: String,
    pub token_name: String,
}

/// The token table, in `<data>/server.sqlite` (separate from the replicated data).
pub struct Tokens {
    conn: Mutex<Connection>,
}

fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .fold(String::with_capacity(64), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        })
}

/// 256 random bits in hex after `prefix`.
fn random_token(prefix: &str) -> Result<String, String> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| format!("no randomness: {e}"))?;
    Ok(bytes.iter().fold(String::from(prefix), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    }))
}

impl Tokens {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> rusqlite::Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> rusqlite::Result<Self> {
        conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
        conn.execute_batch(
            "PRAGMA busy_timeout = 5000;
             CREATE TABLE IF NOT EXISTS tokens (
               name TEXT PRIMARY KEY,
               hash TEXT NOT NULL UNIQUE,
               scope TEXT NOT NULL,
               created_at INTEGER NOT NULL,
               last_used_at INTEGER
             );
             CREATE TABLE IF NOT EXISTS users (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               created_at INTEGER NOT NULL,
               removed_at INTEGER,
               role TEXT NOT NULL DEFAULT 'member'
             );
             CREATE UNIQUE INDEX IF NOT EXISTS users_live_name ON users(name COLLATE NOCASE)
               WHERE removed_at IS NULL;
             CREATE TABLE IF NOT EXISTS invites (
               id TEXT PRIMARY KEY,
               hash TEXT NOT NULL UNIQUE,
               name TEXT NOT NULL,
               role TEXT NOT NULL,
               user_id TEXT,
               created_by TEXT,
               created_at INTEGER NOT NULL,
               expires_at INTEGER NOT NULL,
               redeemed_at INTEGER
             );",
        )?;
        // Roles (ADR 048): everyone could do everything before them, so nobody loses a
        // right by the update; an admin lowers whoever should have fewer.
        if !has_column(&conn, "users", "role")? {
            conn.execute_batch(
                "BEGIN;
                 ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member';
                 UPDATE users SET role = 'admin';
                 COMMIT;",
            )?;
        }
        // Team mode (ADR 033): a token may belong to a user.
        if !has_column(&conn, "tokens", "user_id")? {
            conn.execute_batch("ALTER TABLE tokens ADD COLUMN user_id TEXT")?;
        }
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Makes a token named `name` (replacing one with that name). The token is returned
    /// once; only its hash is kept.
    pub fn add(&self, name: &str, scope: Scope) -> Result<String, String> {
        self.add_for(name, scope, None)
    }

    /// Like [`Tokens::add`], for a user (by id; ADR 033).
    pub fn add_for(&self, name: &str, scope: Scope, user: Option<&str>) -> Result<String, String> {
        if let Some(user) = user
            && self.user(user)?.is_none_or(|u| u.removed_at.is_some())
        {
            return Err(format!("no user '{user}'"));
        }
        let name = name.trim();
        if name.is_empty() {
            return Err("a token needs a name".into());
        }
        let token = random_token("tm_")?;
        self.conn()
            .execute(
                "INSERT INTO tokens (name, hash, scope, created_at, user_id)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (name) DO UPDATE SET hash = excluded.hash, scope = excluded.scope,
                   created_at = excluded.created_at, last_used_at = NULL,
                   user_id = excluded.user_id",
                rusqlite::params![name, sha256_hex(&token), scope.as_str(), now_ms(), user],
            )
            .map_err(|e| e.to_string())?;
        Ok(token)
    }

    pub fn list(&self) -> Result<Vec<TokenInfo>, String> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(
                "SELECT t.name, t.scope, t.created_at, t.last_used_at, u.name FROM tokens t
                 LEFT JOIN users u ON u.id = t.user_id ORDER BY t.name",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(TokenInfo {
                    name: r.get(0)?,
                    scope: r.get(1)?,
                    created_at: r.get(2)?,
                    last_used_at: r.get(3)?,
                    user: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())
    }

    /// Whether a token with that name existed.
    pub fn revoke(&self, name: &str) -> Result<bool, String> {
        self.conn()
            .execute("DELETE FROM tokens WHERE name = ?1", [name.trim()])
            .map(|n| n > 0)
            .map_err(|e| e.to_string())
    }

    /// The name of a valid token (who made a share link).
    pub fn token_name(&self, token: &str) -> Option<String> {
        self.conn()
            .query_row(
                "SELECT name FROM tokens WHERE hash = ?1",
                [sha256_hex(token)],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten()
    }

    /// The scope of a valid token (and records its use).
    pub fn check(&self, token: &str) -> Option<Scope> {
        self.grant(token).map(|g| g.scope)
    }

    /// What a valid token grants, with its user (and records its use). A token of a
    /// removed user grants nothing.
    pub fn grant(&self, token: &str) -> Option<Grant> {
        let conn = self.conn();
        let hash = sha256_hex(token);
        let row: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT scope, user_id FROM tokens WHERE hash = ?1",
                [&hash],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .ok()
            .flatten();
        let (scope, user_id) = row?;
        let scope = Scope::parse(&scope)?;
        let user = match user_id {
            Some(id) => {
                let user = user_row(&conn, &id).ok().flatten()?;
                if user.removed_at.is_some() {
                    return None;
                }
                Some(user)
            }
            None => None,
        };
        // At most once a minute: a board's live layer alone asks 15 times a second, and each
        // write is a commit.
        let now = now_ms();
        let _ = conn.execute(
            "UPDATE tokens SET last_used_at = ?1
             WHERE hash = ?2 AND (last_used_at IS NULL OR last_used_at < ?1 - 60000)",
            rusqlite::params![now, hash],
        );
        Some(Grant { scope, user })
    }

    // -----------------------------------------------------------------------------------
    // Users (team mode, ADR 033)

    /// Adds a user named `name` (unique among current users). Their id is a new UUIDv7.
    /// They are a member, or an admin when the team has none yet.
    pub fn add_user(&self, name: &str) -> Result<User, String> {
        self.add_user_as(name, None)
    }

    /// As [`Tokens::add_user`], with a role.
    pub fn add_user_as(&self, name: &str, role: Option<MemberRole>) -> Result<User, String> {
        let name = clean_user_name(name)?;
        let id = new_id();
        let conn = self.conn();
        let role = match role {
            Some(role) => role,
            None if live_admins(&conn).map_err(|e| e.to_string())? == 0 => MemberRole::Admin,
            None => MemberRole::Member,
        };
        insert_user(&conn, &id, &name, role).map_err(|e| name_taken(e, &name))?;
        user_row(&conn, &id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "the user was not saved".into())
    }

    /// Changes what a user may do. The last admin stays one. The open invites of someone
    /// who no longer may invite are closed.
    pub fn set_role(&self, id: &str, role: MemberRole) -> Result<User, String> {
        self.change_user(id, None, Some(role))
    }

    /// Changes a user's name, role or both, as one write.
    pub fn change_user(
        &self,
        id: &str,
        name: Option<&str>,
        role: Option<MemberRole>,
    ) -> Result<User, String> {
        let name = name.map(clean_user_name).transpose()?;
        let mut conn = self.conn();
        // Immediate: the check and the write are one, for the CLI's process too.
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let user = live_user(&tx, id)?;
        if let Some(name) = &name {
            tx.execute("UPDATE users SET name = ?2 WHERE id = ?1", [id, name])
                .map_err(|e| name_taken(e, name))?;
        }
        if let Some(role) = role
            && role != user.role
        {
            keep_an_admin(&tx, &user)?;
            let demoted = user.role == MemberRole::Admin;
            tx.execute(
                "UPDATE users SET role = ?2 WHERE id = ?1",
                [id, role.as_str()],
            )
            .and_then(|_| match demoted {
                true => tx.execute(
                    "DELETE FROM invites WHERE created_by = ?1 AND user_id IS NULL
                       AND redeemed_at IS NULL",
                    [id],
                ),
                false => Ok(0),
            })
            .map_err(|e| e.to_string())?;
        }
        let user = live_user(&tx, id)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(user)
    }

    /// A user's devices (their tokens), by name. `current`: the token asking.
    pub fn devices(&self, user_id: &str, current: Option<&str>) -> Result<Vec<TeamDevice>, String> {
        let current = current.map(sha256_hex);
        let conn = self.conn();
        let mut stmt = conn
            .prepare(
                "SELECT name, created_at, last_used_at, hash FROM tokens
                 WHERE user_id = ?1 ORDER BY name",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([user_id], |r| {
                Ok(TeamDevice {
                    name: r.get(0)?,
                    created_at: r.get(1)?,
                    last_used_at: r.get(2)?,
                    this_device: current.as_deref() == Some(r.get::<_, String>(3)?.as_str()),
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())
    }

    /// Revokes one of a user's devices. Whether they had one of that name.
    pub fn revoke_device(&self, user_id: &str, name: &str) -> Result<bool, String> {
        self.conn()
            .execute(
                "DELETE FROM tokens WHERE user_id = ?1 AND name = ?2",
                [user_id, name],
            )
            .map(|n| n > 0)
            .map_err(|e| e.to_string())
    }

    // -----------------------------------------------------------------------------------
    // Invites (ADR 048)

    /// Makes an invite; its token is returned once, only its hash is kept.
    pub fn add_invite(&self, spec: &InviteSpec<'_>) -> Result<(TeamInvite, String), String> {
        let name = clean_user_name(spec.name)?;
        let token = random_token(INVITE_PREFIX)?;
        let id = new_id();
        let conn = self.conn();
        if spec.for_user.is_none() && name_in_use(&conn, &name).map_err(|e| e.to_string())? {
            return Err(format!(
                "there is already someone named '{name}' in the team"
            ));
        }
        // Those that can no longer be used say nothing of use after a while.
        let now = now_ms();
        conn.execute(
            "DELETE FROM invites WHERE expires_at < ?1",
            [now - INVITE_KEPT_MS],
        )
        .and_then(|_| {
            conn.execute(
                "INSERT INTO invites
                   (id, hash, name, role, user_id, created_by, created_at, expires_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                rusqlite::params![
                    id,
                    sha256_hex(&token),
                    name,
                    spec.role.as_str(),
                    spec.for_user,
                    spec.created_by,
                    now,
                    spec.expires_at,
                ],
            )
        })
        .map_err(|e| e.to_string())?;
        let (invite, _) = invite_where(&conn, "i.id = ?1", &id)
            .map_err(|e| e.to_string())?
            .ok_or("the invite was not saved")?;
        Ok((invite, token))
    }

    /// Invites that still open, newest first.
    pub fn open_invites(&self) -> Result<Vec<TeamInvite>, String> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {INVITE_COLS} WHERE i.redeemed_at IS NULL AND i.expires_at > ?1
                 ORDER BY i.created_at DESC, i.id DESC"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([now_ms()], |r| read_invite(r).map(|(invite, _)| invite))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())
    }

    /// Whether an open invite with that id existed.
    pub fn revoke_invite(&self, id: &str) -> Result<bool, String> {
        self.conn()
            .execute(
                "DELETE FROM invites WHERE id = ?1 AND redeemed_at IS NULL",
                [id],
            )
            .map(|n| n > 0)
            .map_err(|e| e.to_string())
    }

    /// The invite a token opens, if it still does.
    pub fn invite(&self, token: &str) -> Result<TeamInvite, InviteError> {
        open_invite(&self.conn(), token)
    }

    /// Uses an invite, once: makes its user (or finds the one it is for) and a `sync` token
    /// for the device. All of it or nothing.
    pub fn redeem(&self, token: &str, device: &str) -> Result<Joined, InviteError> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let invite = open_invite(&tx, token)?;
        let user = match &invite.user_id {
            Some(id) => live_user(&tx, id).map_err(|_| {
                InviteError::Gone("the person this link is for left the team".into())
            })?,
            None => {
                let id = new_id();
                insert_user(&tx, &id, &invite.name, invite.role)
                    .map_err(|e| InviteError::Refused(name_taken(e, &invite.name)))?;
                live_user(&tx, &id).map_err(InviteError::Internal)?
            }
        };
        let issued = random_token("tm_").map_err(InviteError::Internal)?;
        // Never the name of a token there is: replacing it would sign that device out.
        let base = format!("{}@{}", user.name, clean_device_name(device));
        let mut token_name = base.clone();
        let mut n = 2;
        while tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM tokens WHERE name = ?1)",
            [&token_name],
            |r| r.get::<_, bool>(0),
        )? {
            token_name = format!("{base} {n}");
            n += 1;
        }
        let now = now_ms();
        tx.execute(
            "INSERT INTO tokens (name, hash, scope, created_at, user_id)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![
                token_name,
                sha256_hex(&issued),
                Scope::Sync.as_str(),
                now,
                user.id
            ],
        )?;
        tx.execute(
            "UPDATE invites SET redeemed_at = ?2 WHERE id = ?1",
            rusqlite::params![invite.id, now],
        )?;
        tx.commit()?;
        Ok(Joined {
            user_id: user.id,
            token: issued,
            token_name,
        })
    }

    /// A user by id or (current users only) by name.
    pub fn find_user(&self, id_or_name: &str) -> Result<Option<User>, String> {
        if let Some(user) = self.user(id_or_name)? {
            return Ok(Some(user));
        }
        let conn = self.conn();
        let id: Option<String> = conn
            .query_row(
                "SELECT id FROM users WHERE name = ?1 COLLATE NOCASE AND removed_at IS NULL",
                [id_or_name.trim()],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        match id {
            Some(id) => user_row(&conn, &id).map_err(|e| e.to_string()),
            None => Ok(None),
        }
    }

    pub fn user(&self, id: &str) -> Result<Option<User>, String> {
        user_row(&self.conn(), id).map_err(|e| e.to_string())
    }

    /// Every user, removed ones included, by name.
    pub fn users(&self) -> Result<Vec<User>, String> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(
                "SELECT id, name, created_at, removed_at, role FROM users
                 ORDER BY name COLLATE NOCASE, id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], read_user).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())
    }

    pub fn rename_user(&self, id: &str, name: &str) -> Result<User, String> {
        self.change_user(id, Some(name), None)
    }

    /// Removes a user from the team, revokes their tokens and closes the invites they made.
    /// Their id stays, so tasks they made or were assigned keep naming them. The last admin
    /// stays.
    pub fn remove_user(&self, id: &str) -> Result<(), String> {
        let mut conn = self.conn();
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let user = live_user(&tx, id)?;
        keep_an_admin(&tx, &user)?;
        tx.execute(
            "UPDATE users SET removed_at = ?2 WHERE id = ?1",
            rusqlite::params![id, now_ms()],
        )
        .and_then(|_| tx.execute("DELETE FROM tokens WHERE user_id = ?1", [id]))
        .and_then(|_| {
            tx.execute(
                "DELETE FROM invites WHERE (created_by = ?1 OR user_id = ?1)
                   AND redeemed_at IS NULL",
                [id],
            )
        })
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }
}

/// How long an invite that can no longer be used is remembered, to say why.
const INVITE_KEPT_MS: i64 = 30 * 24 * 3_600_000;

fn has_column(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [table, column],
        |r| r.get(0),
    )
}

fn insert_user(conn: &Connection, id: &str, name: &str, role: MemberRole) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO users (id, name, created_at, role) VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![id, name, now_ms(), role.as_str()],
    )
    .map(|_| ())
}

/// Names are unique among current users: says so, or what else went wrong.
fn name_taken(e: rusqlite::Error, name: &str) -> String {
    match e {
        rusqlite::Error::SqliteFailure(f, _)
            if f.code == rusqlite::ErrorCode::ConstraintViolation =>
        {
            format!("there is already a user named '{name}'")
        }
        other => other.to_string(),
    }
}

fn name_in_use(conn: &Connection, name: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM users
                        WHERE name = ?1 COLLATE NOCASE AND removed_at IS NULL)",
        [name],
        |r| r.get(0),
    )
}

fn live_admins(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM users WHERE removed_at IS NULL AND role = 'admin'",
        [],
        |r| r.get(0),
    )
}

fn live_user(conn: &Connection, id: &str) -> Result<User, String> {
    user_row(conn, id)
        .map_err(|e| e.to_string())?
        .filter(|u| u.removed_at.is_none())
        .ok_or_else(|| format!("no user '{id}'"))
}

/// Refuses to take the last admin away from the team (`user` is about to stop being one).
fn keep_an_admin(conn: &Connection, user: &User) -> Result<(), String> {
    if user.role == MemberRole::Admin && live_admins(conn).map_err(|e| e.to_string())? <= 1 {
        return Err(format!(
            "{} is the team's only admin: make someone else an admin first",
            user.name
        ));
    }
    Ok(())
}

const INVITE_COLS: &str = "i.id, i.name, i.role, u.name, i.created_at, i.expires_at, \
                           i.user_id, i.redeemed_at \
                           FROM invites i LEFT JOIN users u ON u.id = i.created_by";

/// An invite and when it was used.
fn read_invite(r: &rusqlite::Row<'_>) -> rusqlite::Result<(TeamInvite, Option<i64>)> {
    let role: String = r.get(2)?;
    Ok((
        TeamInvite {
            id: r.get(0)?,
            name: r.get(1)?,
            role: MemberRole::parse(&role).unwrap_or(MemberRole::Viewer),
            invited_by: r
                .get::<_, Option<String>>(3)?
                .unwrap_or_else(|| "the server".into()),
            created_at: r.get(4)?,
            expires_at: r.get(5)?,
            user_id: r.get(6)?,
        },
        r.get(7)?,
    ))
}

fn invite_where(
    conn: &Connection,
    condition: &str,
    value: &str,
) -> rusqlite::Result<Option<(TeamInvite, Option<i64>)>> {
    conn.query_row(
        &format!("SELECT {INVITE_COLS} WHERE {condition}"),
        [value],
        read_invite,
    )
    .optional()
}

fn open_invite(conn: &Connection, token: &str) -> Result<TeamInvite, InviteError> {
    let found = invite_where(conn, "i.hash = ?1", &sha256_hex(token))?;
    let gone = |why: &str| Err(InviteError::Gone(why.to_owned()));
    match found {
        None => gone("this invite was revoked or never existed; ask for a new one"),
        Some((_, Some(_))) => gone("this invite was already used; ask for a new one"),
        Some((invite, None)) if invite.expires_at <= now_ms() => {
            gone("this invite has expired; ask for a new one")
        }
        Some((invite, None)) => Ok(invite),
    }
}

/// A device's name for the token list, from what the device says.
pub(crate) fn clean_device_name(name: &str) -> String {
    let name: String = name.chars().filter(|c| !c.is_control()).take(64).collect();
    match name.trim() {
        "" => "device".into(),
        name => name.into(),
    }
}

fn read_user(r: &rusqlite::Row<'_>) -> rusqlite::Result<User> {
    Ok(User {
        id: r.get(0)?,
        name: r.get(1)?,
        created_at: r.get(2)?,
        removed_at: r.get(3)?,
        role: MemberRole::parse(&r.get::<_, String>(4)?).unwrap_or(MemberRole::Viewer),
    })
}

fn user_row(conn: &Connection, id: &str) -> rusqlite::Result<Option<User>> {
    conn.query_row(
        "SELECT id, name, created_at, removed_at, role FROM users WHERE id = ?1",
        [id],
        read_user,
    )
    .optional()
}

fn clean_user_name(name: &str) -> Result<String, String> {
    let name: String = name
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    if name.is_empty() {
        return Err("a user needs a name".into());
    }
    Ok(name)
}

/// Claims read from an ID token.
#[derive(Debug, Clone, Deserialize)]
pub struct Claims {
    pub sub: String,
    #[serde(default)]
    pub preferred_username: Option<String>,
    #[serde(default)]
    pub groups: Vec<String>,
}

/// Checks ID tokens from one OpenID provider: signature (keys from its discovery
/// document), issuer, audience and expiry, then the allowed groups.
pub struct Oidc {
    issuer: String,
    client_id: String,
    allowed_groups: Vec<String>,
    keys: Mutex<Option<(JwkSet, Instant)>>,
    agent: ureq::Agent,
}

/// Asymmetric algorithms only: an HMAC token signed with a public key must never pass.
const ALGORITHMS: &[Algorithm] = &[
    Algorithm::RS256,
    Algorithm::RS384,
    Algorithm::RS512,
    Algorithm::PS256,
    Algorithm::PS384,
    Algorithm::PS512,
    Algorithm::ES256,
    Algorithm::ES384,
    Algorithm::EdDSA,
];

/// Refetch the provider's keys at most this often when a token names an unknown key.
const KEY_REFRESH: Duration = Duration::from_secs(60);

impl Oidc {
    pub fn new(issuer: &str, client_id: &str, allowed_groups: Vec<String>) -> Self {
        Self {
            issuer: issuer.trim_end_matches('/').to_owned(),
            client_id: client_id.to_owned(),
            allowed_groups,
            keys: Mutex::new(None),
            agent: ureq::Agent::config_builder()
                .timeout_global(Some(Duration::from_secs(15)))
                .build()
                .into(),
        }
    }

    fn get_json(&self, url: &str) -> Result<serde_json::Value, String> {
        let mut resp = self
            .agent
            .get(url)
            .call()
            .map_err(|e| format!("cannot read {url}: {e}"))?;
        let text = resp
            .body_mut()
            .read_to_string()
            .map_err(|e| format!("cannot read {url}: {e}"))?;
        serde_json::from_str(&text).map_err(|e| format!("{url} is not JSON: {e}"))
    }

    fn fetch_keys(&self) -> Result<JwkSet, String> {
        let discovery =
            self.get_json(&format!("{}/.well-known/openid-configuration", self.issuer))?;
        let jwks_uri = discovery
            .get("jwks_uri")
            .and_then(|u| u.as_str())
            .ok_or("the provider's discovery document has no jwks_uri")?;
        serde_json::from_value(self.get_json(jwks_uri)?)
            .map_err(|e| format!("the provider's keys are unreadable: {e}"))
    }

    /// The key for `kid`, fetching (or refreshing) the provider's key set when needed.
    fn key(&self, kid: Option<&str>) -> Result<jsonwebtoken::jwk::Jwk, String> {
        let mut cache = self.keys.lock().unwrap_or_else(PoisonError::into_inner);
        let find = |set: &JwkSet| match kid {
            Some(kid) => set.find(kid).cloned(),
            None if set.keys.len() == 1 => set.keys.first().cloned(),
            None => None,
        };
        if let Some((set, _)) = cache.as_ref()
            && let Some(key) = find(set)
        {
            return Ok(key);
        }
        let stale = cache
            .as_ref()
            .is_none_or(|(_, at)| at.elapsed() >= KEY_REFRESH);
        if stale {
            *cache = Some((self.fetch_keys()?, Instant::now()));
        }
        cache
            .as_ref()
            .and_then(|(set, _)| find(set))
            .ok_or_else(|| "the token is signed with a key the provider does not list".into())
    }

    /// Checks the signature (a key the provider lists, asymmetric algorithms only), the
    /// issuer, `audience` and expiry, then the allowed groups. Blocking (it may fetch the
    /// provider's keys).
    fn decode<T: serde::de::DeserializeOwned + HasGroups>(
        &self,
        token: &str,
        audience: &str,
        check_header: impl FnOnce(&jsonwebtoken::Header) -> Result<(), String>,
    ) -> Result<T, String> {
        let header =
            jsonwebtoken::decode_header(token).map_err(|e| format!("not a valid token: {e}"))?;
        if !ALGORITHMS.contains(&header.alg) {
            return Err(format!(
                "tokens signed with {:?} are not accepted",
                header.alg
            ));
        }
        check_header(&header)?;
        let jwk = self.key(header.kid.as_deref())?;
        let key = DecodingKey::from_jwk(&jwk).map_err(|e| format!("unusable key: {e}"))?;
        let mut validation = Validation::new(header.alg);
        validation.set_issuer(&[&self.issuer]);
        validation.set_audience(&[audience]);
        validation.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
        let claims = jsonwebtoken::decode::<T>(token, &key, &validation)
            .map_err(|e| format!("sign-in refused: {e}"))?
            .claims;
        if !self.allowed_groups.is_empty()
            && !claims
                .groups()
                .iter()
                .any(|g| self.allowed_groups.contains(g))
        {
            return Err("your account is not in a group allowed on this server".into());
        }
        Ok(claims)
    }

    /// Verifies an ID token (desktop sign-in). Blocking.
    pub fn verify(&self, id_token: &str) -> Result<Claims, String> {
        self.decode(id_token, &self.client_id, |_| Ok(()))
    }

    /// Verifies an OAuth access token for `resource` (the remote MCP, ADR 024): an RFC 9068
    /// JWT (`typ: at+jwt`, so an ID token never passes) whose audience includes `resource`,
    /// issued to one of `clients`. Blocking.
    pub fn verify_access(
        &self,
        token: &str,
        resource: &str,
        clients: &[String],
    ) -> Result<AccessClaims, String> {
        let claims: AccessClaims = self.decode(token, resource, |header| {
            let typ = header
                .typ
                .as_deref()
                .unwrap_or_default()
                .to_ascii_lowercase();
            if typ == "at+jwt" || typ == "application/at+jwt" {
                Ok(())
            } else {
                Err("not an access token (typ must be at+jwt)".into())
            }
        })?;
        if !clients.contains(&claims.client_id) {
            return Err(format!(
                "tokens issued to client '{}' are not accepted here",
                claims.client_id
            ));
        }
        Ok(claims)
    }
}

/// Tokens whose `groups` claim the allowed groups are checked against.
pub trait HasGroups {
    fn groups(&self) -> &[String];
}

impl HasGroups for Claims {
    fn groups(&self) -> &[String] {
        &self.groups
    }
}

/// Claims read from an RFC 9068 access token.
#[derive(Debug, Clone, Deserialize)]
pub struct AccessClaims {
    pub sub: String,
    pub client_id: String,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub groups: Vec<String>,
}

impl HasGroups for AccessClaims {
    fn groups(&self) -> &[String] {
        &self.groups
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_stored_hashed_and_checked_by_scope() {
        let tokens = Tokens::open_in_memory().unwrap();
        let laptop = tokens.add("laptop", Scope::Sync).unwrap();
        assert!(laptop.starts_with("tm_") && laptop.len() == 67);
        assert_eq!(tokens.check(&laptop), Some(Scope::Sync));
        assert_eq!(tokens.check("tm_nope"), None);

        let stored: String = tokens
            .conn()
            .query_row("SELECT hash FROM tokens", [], |r| r.get(0))
            .unwrap();
        assert_ne!(stored, laptop, "only the hash is kept");

        // Same name: replaced, the old token stops working.
        let again = tokens.add("laptop", Scope::ApiRead).unwrap();
        assert_eq!(tokens.check(&laptop), None);
        assert_eq!(tokens.check(&again), Some(Scope::ApiRead));

        let list = tokens.list().unwrap();
        assert_eq!(list.len(), 1);
        assert!(list[0].last_used_at.is_some());
        assert!(tokens.revoke("laptop").unwrap());
        assert!(!tokens.revoke("laptop").unwrap());
        assert_eq!(tokens.check(&again), None);
        assert!(tokens.add("  ", Scope::Sync).is_err());
    }

    #[test]
    fn an_update_from_before_roles_makes_everyone_an_admin() {
        let path = std::env::temp_dir().join(format!("tm-roles-{}.sqlite", new_id()));
        let old = Connection::open(&path).unwrap();
        old.execute_batch(
            "CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL,
               created_at INTEGER NOT NULL, removed_at INTEGER);
             INSERT INTO users VALUES ('a', 'Ada', 1, NULL), ('b', 'Bob', 2, NULL);",
        )
        .unwrap();
        drop(old);
        let roles = |tokens: &Tokens| -> Vec<MemberRole> {
            tokens.users().unwrap().iter().map(|u| u.role).collect()
        };
        let tokens = Tokens::open(&path).unwrap();
        assert_eq!(roles(&tokens), [MemberRole::Admin, MemberRole::Admin]);
        // Once: a role given since is not raised again at the next start.
        tokens.set_role("b", MemberRole::Viewer).unwrap();
        drop(tokens);
        let tokens = Tokens::open(&path).unwrap();
        assert_eq!(roles(&tokens), [MemberRole::Admin, MemberRole::Viewer]);
        drop(tokens);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn the_first_user_is_the_admin_and_one_always_stays() {
        let tokens = Tokens::open_in_memory().unwrap();
        let ada = tokens.add_user("Ada").unwrap();
        let bob = tokens.add_user("Bob").unwrap();
        assert_eq!(
            (ada.role, bob.role),
            (MemberRole::Admin, MemberRole::Member)
        );
        for refused in [
            tokens.set_role(&ada.id, MemberRole::Viewer).unwrap_err(),
            tokens.remove_user(&ada.id).unwrap_err(),
        ] {
            assert!(refused.contains("only admin"), "{refused}");
        }
        tokens.set_role(&bob.id, MemberRole::Admin).unwrap();
        tokens.set_role(&ada.id, MemberRole::Viewer).unwrap();
        assert!(tokens.remove_user(&bob.id).is_err(), "now Bob is the last");
        tokens.remove_user(&ada.id).unwrap();
        // A rename onto someone's name changes nothing.
        let cy = tokens.add_user("Cy").unwrap();
        let err = tokens
            .change_user(&cy.id, Some("bob"), Some(MemberRole::Viewer))
            .unwrap_err();
        assert!(err.contains("already"), "{err}");
        assert_eq!(
            tokens.user(&cy.id).unwrap().unwrap().role,
            MemberRole::Member
        );
    }

    #[test]
    fn users_from_before_roles_become_admins_once() {
        let dir = std::env::temp_dir().join(format!("tm-auth-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("server.sqlite");
        Connection::open(&path)
            .unwrap()
            .execute_batch(
                "CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL,
                   created_at INTEGER NOT NULL, removed_at INTEGER);
                 INSERT INTO users VALUES ('a', 'Ada', 1, NULL), ('b', 'Bob', 2, NULL);",
            )
            .unwrap();
        let roles = |tokens: &Tokens| -> Vec<MemberRole> {
            tokens.users().unwrap().iter().map(|u| u.role).collect()
        };
        let tokens = Tokens::open(&path).unwrap();
        assert_eq!(roles(&tokens), [MemberRole::Admin, MemberRole::Admin]);
        tokens.set_role("b", MemberRole::Viewer).unwrap();
        drop(tokens);
        let again = Tokens::open(&path).unwrap();
        assert_eq!(roles(&again), [MemberRole::Admin, MemberRole::Viewer]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn invite(tokens: &Tokens, name: &str, expires_at: i64) -> String {
        let spec = InviteSpec {
            name,
            role: MemberRole::Member,
            expires_at,
            for_user: None,
            created_by: None,
        };
        tokens.add_invite(&spec).unwrap().1
    }

    #[test]
    fn an_invite_opens_once_and_not_after_it_expired() {
        let tokens = Tokens::open_in_memory().unwrap();
        let later = now_ms() + 60_000;
        let token = invite(&tokens, "Cy", later);
        assert!(token.starts_with("tmi_"));
        assert_eq!(tokens.grant(&token), None, "an invite signs nobody in");
        let joined = tokens.redeem(&token, "Laptop").unwrap();
        assert_eq!(joined.token_name, "Cy@Laptop");
        let grant = tokens.grant(&joined.token).unwrap();
        assert_eq!(grant.scope, Scope::Sync);
        assert_eq!(grant.user.unwrap().role, MemberRole::Member);

        let gone = |token: &str, word: &str| match tokens.redeem(token, "x").unwrap_err() {
            InviteError::Gone(why) => assert!(why.contains(word), "{why}"),
            other => panic!("{other:?}"),
        };
        gone(&token, "already used");
        gone(&invite(&tokens, "Di", now_ms() - 1), "expired");
        gone("tmi_00", "revoked");
        assert!(tokens.open_invites().unwrap().is_empty());
        assert_eq!(tokens.users().unwrap().len(), 1);
    }

    #[test]
    fn a_name_taken_meanwhile_leaves_the_invite_open() {
        let tokens = Tokens::open_in_memory().unwrap();
        let token = invite(&tokens, "Cy", now_ms() + 60_000);
        let other = tokens.add_user("cy").unwrap();
        assert!(matches!(
            tokens.redeem(&token, "x"),
            Err(InviteError::Refused(_))
        ));
        tokens.rename_user(&other.id, "Cyrus").unwrap();
        tokens.redeem(&token, "x").unwrap();
    }

    #[test]
    fn invites_go_with_the_right_to_make_them() {
        let tokens = Tokens::open_in_memory().unwrap();
        let ada = tokens.add_user("Ada").unwrap();
        let bob = tokens.add_user_as("Bob", Some(MemberRole::Admin)).unwrap();
        let by = |user: &User, name: &str, for_user: Option<&str>| {
            let spec = InviteSpec {
                name,
                role: MemberRole::Member,
                expires_at: now_ms() + 60_000,
                for_user,
                created_by: Some(&user.id),
            };
            tokens.add_invite(&spec).unwrap()
        };
        assert_eq!(by(&bob, "Cy", None).0.invited_by, "Bob");
        by(&bob, "Bob", Some(&bob.id));
        by(&ada, "Di", None);
        let names = || -> Vec<String> {
            let mut names: Vec<_> = (tokens.open_invites().unwrap().into_iter())
                .map(|i| i.name)
                .collect();
            names.sort();
            names
        };
        assert_eq!(names(), ["Bob", "Cy", "Di"]);
        tokens.set_role(&bob.id, MemberRole::Member).unwrap();
        assert_eq!(names(), ["Bob", "Di"], "their own device link stays");
        tokens.remove_user(&bob.id).unwrap();
        assert_eq!(names(), ["Di"]);
    }

    #[test]
    fn scopes() {
        assert!(Scope::ApiWrite.allows(Scope::ApiRead));
        assert!(!Scope::ApiRead.allows(Scope::ApiWrite));
        assert!(!Scope::ApiWrite.allows(Scope::Sync));
        assert!(!Scope::Sync.allows(Scope::ApiRead));
        for s in [Scope::Sync, Scope::ApiRead, Scope::ApiWrite] {
            assert_eq!(Scope::parse(s.as_str()), Some(s));
        }
    }
}
