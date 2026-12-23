//! The phone's two accounts (ADR 055): `account.json` for the server its own tasks sync with,
//! `team-account.json` for the team's. Neither needs the other, and both may name one server.
//!
//! Before the team had a connection of its own, `account.json` served both spaces. The team's
//! file says that this was looked at: without it the phone may still have to give a member's
//! one account to both ([`Accounts::split`]); `null` in it means there is no team, so a team
//! left later stays left.

use std::path::Path;

use serde::Serialize;
use serde::de::DeserializeOwned;
use taskmaster_client::engine::SyncAccount;
use taskmaster_core::Space;

const OWN: &str = "account.json";
const TEAM: &str = "team-account.json";

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct Accounts {
    own: Option<SyncAccount>,
    team: Option<SyncAccount>,
    /// `own` has been looked at for a member's account.
    split: bool,
    /// `team-account.json` is there.
    split_saved: bool,
}

/// What a file holds; `None` without one. One that cannot be read is an error, never "none".
fn read<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| format!("the saved account is unreadable: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Written beside, then renamed: a crash never leaves half an account.
fn write(dir: &Path, name: &str, value: &impl Serialize) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{name}.tmp"));
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, dir.join(name)).map_err(|e| e.to_string())
}

impl Accounts {
    pub fn load(dir: &Path) -> Result<Self, String> {
        let team: Option<Option<SyncAccount>> = read(&dir.join(TEAM))?;
        Ok(Self {
            own: read(&dir.join(OWN))?,
            split: team.is_some(),
            split_saved: team.is_some(),
            team: team.flatten(),
        })
    }

    pub fn of(&self, space: Space) -> Option<&SyncAccount> {
        match space {
            Space::Personal => self.own.as_ref(),
            Space::Team => self.team.as_ref(),
        }
    }

    /// The token the other connection has for the server at `url`.
    pub fn known_token(&self, space: Space, url: &str) -> Option<String> {
        let other = match space {
            Space::Personal => Space::Team,
            Space::Team => Space::Personal,
        };
        self.of(other).filter(|a| a.url == url)?.token.clone()
    }

    /// Whether the one account may still have to go to both.
    pub fn unsplit(&self) -> bool {
        !self.split
    }

    /// No connection is left for a copy of the team space.
    pub fn no_team(&self) -> bool {
        self.split && self.team.is_none()
    }

    /// Gives the account of a team member, from when it served both spaces, to both, once (as
    /// the desktop's `AppConfig::split_accounts`). `member`: whether its token is known to be
    /// a member's; `None` before the server said so. Returns whether that is settled now; kept
    /// in memory until [`Accounts::save_split`].
    pub fn split(&mut self, member: Option<bool>) -> bool {
        if self.split {
            return false;
        }
        if let Some(account) = &self.own {
            let Some(member) = member.filter(|_| account.joined) else {
                return false;
            };
            if member {
                // Without its token the copy would be signed out for good.
                if account.token.is_none() {
                    return false;
                }
                self.team = Some(account.clone());
            }
        }
        self.split = true;
        true
    }

    /// Writes down that the accounts are split, when they are and no file says so.
    pub fn save_split(&mut self, dir: &Path) -> Result<(), String> {
        if self.split && !self.split_saved {
            write(dir, TEAM, &self.team)?;
            self.split_saved = true;
        }
        Ok(())
    }

    /// Saves (or forgets) the account of `space`.
    pub fn save(
        &mut self,
        dir: &Path,
        space: Space,
        account: Option<SyncAccount>,
    ) -> Result<(), String> {
        match space {
            Space::Personal => {
                // Another account is the user's choice for their own tasks only, whatever was
                // still to be found out about the one before.
                let url = |a: &Option<SyncAccount>| a.as_ref().map(|a| a.url.clone());
                self.split |= url(&self.own) != url(&account);
                self.save_split(dir)?;
                match &account {
                    Some(account) => write(dir, OWN, account)?,
                    None => match std::fs::remove_file(dir.join(OWN)) {
                        Ok(()) => {}
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                        Err(e) => return Err(e.to_string()),
                    },
                }
                self.own = account;
            }
            Space::Team => {
                write(dir, TEAM, &account)?;
                self.team = account;
                self.split = true;
                self.split_saved = true;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("tm-accounts-{}", taskmaster_core::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn account(url: &str, token: Option<&str>) -> SyncAccount {
        SyncAccount {
            url: url.into(),
            token: token.map(Into::into),
            device_name: "Phone".into(),
            joined: true,
        }
    }

    /// A phone from before the team had an account of its own.
    fn old_phone(dir: &Path, account: &SyncAccount) -> Accounts {
        write(dir, OWN, account).unwrap();
        Accounts::load(dir).unwrap()
    }

    #[test]
    fn a_members_one_account_goes_to_both_connections_once() {
        let dir = temp_dir();
        let one = account("https://team.example.org", Some("tm_ada"));
        let mut accounts = old_phone(&dir, &one);
        // Not known to be a member's yet: asked again after the first round.
        assert!(!accounts.split(None) && accounts.unsplit());
        assert!(accounts.split(Some(true)));
        assert_eq!(accounts.of(Space::Team), Some(&one));
        // Another process that only reads leaves no trace; the app writes it down.
        assert!(Accounts::load(&dir).unwrap().unsplit());
        accounts.save_split(&dir).unwrap();
        assert_eq!(Accounts::load(&dir).unwrap(), accounts);
        // Leaving the team later is not undone at the next start.
        accounts.save(&dir, Space::Team, None).unwrap();
        let mut again = Accounts::load(&dir).unwrap();
        assert!(!again.split(Some(true)) && again.no_team());
        assert_eq!(again.of(Space::Personal), Some(&one));
    }

    #[test]
    fn an_own_servers_account_stays_personal() {
        let dir = temp_dir();
        let mut own = old_phone(&dir, &account("https://own.example.org", Some("tm_x")));
        assert!(own.split(Some(false)) && own.no_team());
        // Nor does a server that asks for no token leave the question open.
        let mut open = old_phone(&dir, &account("https://own.example.org", None));
        assert!(open.split(Some(false)) && open.no_team());
    }

    #[test]
    fn a_member_without_a_token_is_split_once_it_has_one() {
        let dir = temp_dir();
        let url = "https://team.example.org";
        let mut accounts = old_phone(&dir, &account(url, None));
        assert!(!accounts.split(Some(true)) && accounts.unsplit());
        // Signing in again to the same server leaves the question open.
        let signed_in = account(url, Some("tm_ada"));
        accounts
            .save(&dir, Space::Personal, Some(signed_in.clone()))
            .unwrap();
        assert!(accounts.unsplit());
        assert!(accounts.split(Some(true)));
        assert_eq!(accounts.of(Space::Team), Some(&signed_in));
    }

    #[test]
    fn connecting_after_the_update_is_a_choice_for_ones_own_tasks() {
        let dir = temp_dir();
        let mut accounts = Accounts::load(&dir).unwrap();
        let own = account("https://team.example.org", Some("tm_ada"));
        accounts.save(&dir, Space::Personal, Some(own)).unwrap();
        let mut again = Accounts::load(&dir).unwrap();
        assert!(!again.split(Some(true)) && again.no_team());
        let url = "https://team.example.org";
        let token = again.known_token(Space::Team, url);
        assert_eq!(token.as_deref(), Some("tm_ada"));
        assert_eq!(again.known_token(Space::Team, "https://other.org"), None);
        assert_eq!(again.known_token(Space::Personal, url), None);
    }

    #[test]
    fn an_unreadable_team_account_is_not_no_team() {
        let dir = temp_dir();
        std::fs::write(dir.join(TEAM), "{half").unwrap();
        assert!(Accounts::load(&dir).is_err());
    }
}
