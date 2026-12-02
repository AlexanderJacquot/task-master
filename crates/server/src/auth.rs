//! Who may call the server: bearer tokens made on the server (stored hashed in
//! `server.sqlite`), and OpenID Connect sign-in that trades a provider's ID token for one.

use std::fmt::Write as _;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use jsonwebtoken::jwk::JwkSet;
use jsonwebtoken::{Algorithm, DecodingKey, Validation};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use taskmaster_core::now_ms;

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
    pub created_at: i64,
    /// Set by `user remove`: the member leaves the team; their tokens are revoked.
    pub removed_at: Option<i64>,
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
               removed_at INTEGER
             );
             CREATE UNIQUE INDEX IF NOT EXISTS users_live_name ON users(name COLLATE NOCASE)
               WHERE removed_at IS NULL;",
        )?;
        // Team mode (ADR 033): a token may belong to a user.
        let has_user: bool = conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM pragma_table_info('tokens') WHERE name = 'user_id')",
            [],
            |r| r.get(0),
        )?;
        if !has_user {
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
        let mut bytes = [0_u8; 32];
        getrandom::fill(&mut bytes).map_err(|e| format!("no randomness: {e}"))?;
        let token = bytes.iter().fold(String::from("tm_"), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        });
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
    pub fn add_user(&self, name: &str) -> Result<User, String> {
        let name = clean_user_name(name)?;
        let id = taskmaster_core::new_id();
        self.conn()
            .execute(
                "INSERT INTO users (id, name, created_at) VALUES (?1, ?2, ?3)",
                rusqlite::params![id, name, now_ms()],
            )
            .map_err(|e| match e {
                rusqlite::Error::SqliteFailure(f, _)
                    if f.code == rusqlite::ErrorCode::ConstraintViolation =>
                {
                    format!("there is already a user named '{name}'")
                }
                other => other.to_string(),
            })?;
        self.user(&id)?
            .ok_or_else(|| "the user was not saved".into())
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
                "SELECT id, name, created_at, removed_at FROM users
                 ORDER BY name COLLATE NOCASE, id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], read_user).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())
    }

    pub fn rename_user(&self, id: &str, name: &str) -> Result<User, String> {
        let name = clean_user_name(name)?;
        let changed = self
            .conn()
            .execute(
                "UPDATE users SET name = ?2 WHERE id = ?1 AND removed_at IS NULL",
                rusqlite::params![id, name],
            )
            .map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err(format!("no user '{id}'"));
        }
        self.user(id)?.ok_or_else(|| format!("no user '{id}'"))
    }

    /// Removes a user from the team and revokes their tokens. Their id stays, so tasks
    /// they made or were assigned keep naming them.
    pub fn remove_user(&self, id: &str) -> Result<(), String> {
        let conn = self.conn();
        let changed = conn
            .execute(
                "UPDATE users SET removed_at = ?2 WHERE id = ?1 AND removed_at IS NULL",
                rusqlite::params![id, now_ms()],
            )
            .map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err(format!("no user '{id}'"));
        }
        conn.execute("DELETE FROM tokens WHERE user_id = ?1", [id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

fn read_user(r: &rusqlite::Row<'_>) -> rusqlite::Result<User> {
    Ok(User {
        id: r.get(0)?,
        name: r.get(1)?,
        created_at: r.get(2)?,
        removed_at: r.get(3)?,
    })
}

fn user_row(conn: &Connection, id: &str) -> rusqlite::Result<Option<User>> {
    conn.query_row(
        "SELECT id, name, created_at, removed_at FROM users WHERE id = ?1",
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
