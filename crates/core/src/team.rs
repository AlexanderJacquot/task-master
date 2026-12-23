//! What devices and the server exchange to run a team (docs/adr/048-team-management.md):
//! its people with their roles and devices, and the invites that let someone in.

use serde::{Deserialize, Serialize};

use crate::model::{Id, MemberRole, Timestamp};

/// Invite tokens start with this, device tokens with `tm_`, share links with `tms_`.
pub const INVITE_PREFIX: &str = "tmi_";
/// How long an invite may stay open at most.
pub const MAX_INVITE_MS: i64 = 30 * 24 * 3_600_000;
/// How long the link for one's own other device works.
pub const DEVICE_INVITE_MS: i64 = 3_600_000;

/// A device of a person: one token on the server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct TeamDevice {
    pub name: String,
    pub created_at: Timestamp,
    pub last_used_at: Option<Timestamp>,
    /// The device asking.
    pub this_device: bool,
}

/// A person as an admin sees them (`GET /team/admin/members`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct TeamPerson {
    pub id: Id,
    pub name: String,
    pub role: MemberRole,
    pub created_at: Timestamp,
    pub devices: Vec<TeamDevice>,
}

/// `PATCH /team/admin/members/{id}`: what is absent stays.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct TeamPersonChange {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<MemberRole>,
}

/// An invite to make (`POST /team/admin/invites`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct NewTeamInvite {
    /// What the team will call them; an admin may rename them later.
    pub name: String,
    pub role: MemberRole,
    pub expires_at: Timestamp,
}

/// An invite nobody used yet (never its token, which only its hash is kept of).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct TeamInvite {
    pub id: Id,
    pub name: String,
    pub role: MemberRole,
    /// Who made it, by name.
    pub invited_by: String,
    pub created_at: Timestamp,
    pub expires_at: Timestamp,
    /// It adds a device to this person instead of a new person.
    pub user_id: Option<Id>,
}

/// An invite just made, with its token: shown once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct IssuedTeamInvite {
    pub invite: TeamInvite,
    pub token: String,
    /// The link, when the server knows its public address (`TM_PUBLIC_URL`); otherwise the
    /// device builds it from the server's address.
    pub url: Option<String>,
}

/// What an invite says to whoever holds it (`GET /team/invite`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct InvitePreview {
    pub team: String,
    pub invited_by: String,
    pub name: String,
    pub role: MemberRole,
    pub expires_at: Timestamp,
    /// It adds a device to someone already on the team.
    pub for_device: bool,
}

/// `POST /team/join`, with the invite's token. Answered with an [`crate::IssuedToken`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TeamJoin {
    /// Shown with the person's devices (e.g. the computer's name).
    pub device_name: String,
}

/// The server and token of an invite link: `https://<server>/join/#tmi_…`.
pub fn parse_invite_link(link: &str) -> Option<(String, String)> {
    let (page, token) = link.trim().split_once('#')?;
    let server = page.trim_end_matches('/').strip_suffix("/join")?;
    let scheme_ok = server.starts_with("https://") || server.starts_with("http://");
    let host_ok = server.split_once("://").is_some_and(|(_, h)| !h.is_empty());
    let token_ok = token
        .strip_prefix(INVITE_PREFIX)
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_hexdigit()));
    (scheme_ok && host_ok && token_ok).then(|| (server.to_owned(), token.to_owned()))
}

/// The link of an invite token on `server`.
pub fn invite_link(server: &str, token: &str) -> String {
    format!("{}/join/#{token}", server.trim_end_matches('/'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_names_its_server_and_token() {
        let link = invite_link("https://tasks.example.org/", "tmi_00ff");
        assert_eq!(link, "https://tasks.example.org/join/#tmi_00ff");
        let read = ("https://tasks.example.org".into(), "tmi_00ff".into());
        assert_eq!(parse_invite_link(&format!("  {link}\n")), Some(read));
        // A server under a path, and a link without the page's slash.
        assert_eq!(
            parse_invite_link("http://10.0.0.2:8080/tm/join#tmi_ab"),
            Some(("http://10.0.0.2:8080/tm".into(), "tmi_ab".into()))
        );
        for bad in [
            "",
            "https://tasks.example.org",
            "https://tasks.example.org/join/",
            "https://tasks.example.org/b/#tms_00ff",
            "https://tasks.example.org/join/#tm_00ff",
            "https://tasks.example.org/join/#tmi_",
            "https://tasks.example.org/join/#tmi_00ff/../x",
            "ftp://tasks.example.org/join/#tmi_00ff",
            "https:///join/#tmi_00ff",
        ] {
            assert_eq!(parse_invite_link(bad), None, "{bad}");
        }
    }
}
