//! Running the team from the app (ADR 048): an admin sees people and their devices, changes
//! names and roles, removes people and makes invite links; whoever holds a link joins with
//! it. Everything here is about users and tokens (`server.sqlite`); the team space only
//! hears of it through its members, which [`AppState::reconcile_members`] writes.
//!
//! An invite's token rides in the link's fragment (`/join/#tmi_…`), which browsers never
//! send, so it stays out of access logs. It has 256 random bits and works once: the two
//! routes it opens need no rate limit, as those of share links.

use std::sync::Arc;

use axum::Json;
use axum::Router;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{delete, get, patch, post};
use taskmaster_core::{
    DEVICE_INVITE_MS, InvitePreview, IssuedTeamInvite, IssuedToken, MAX_INVITE_MS, MemberRole,
    NewTeamInvite, Space, TeamInvite, TeamJoin, TeamPerson, TeamPersonChange, invite_link, now_ms,
};

use crate::auth::{InviteError, InviteSpec, User};
use crate::{ApiError, ApiResult, AppState, bearer, blocking, internal, replica, require_sync};

pub(crate) fn routes(state: &Arc<AppState>) -> Router<Arc<AppState>> {
    let members = Router::new()
        .route("/team/admin/members", get(people))
        .route(
            "/team/admin/members/{id}",
            patch(change_person).delete(remove_person),
        )
        .route(
            "/team/admin/members/{id}/devices/{name}",
            delete(revoke_device),
        )
        .route("/team/admin/invites", get(invites).post(create_invite))
        .route("/team/admin/invites/{id}", delete(revoke_invite))
        .route("/team/devices/invite", post(invite_device))
        .route("/team/members/me", delete(leave))
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            require_sync,
        ));
    Router::new()
        .merge(members)
        // With the invite's token: whoever holds it has no account yet.
        .route("/team/invite", get(preview))
        .route("/team/join", post(join))
}

impl From<InviteError> for ApiError {
    fn from(e: InviteError) -> Self {
        match e {
            InviteError::Gone(why) => Self::new(StatusCode::GONE, why),
            InviteError::Refused(why) => Self::new(StatusCode::BAD_REQUEST, why),
            InviteError::Internal(why) => Self::new(StatusCode::INTERNAL_SERVER_ERROR, why),
        }
    }
}

/// The member a request comes from.
fn member(state: &AppState, headers: &HeaderMap) -> ApiResult<User> {
    let (_, user) = replica(state, headers, Space::Team)?;
    user.ok_or_else(|| ApiError::new(StatusCode::FORBIDDEN, "not a team member"))
}

/// The admin a request comes from.
fn admin(state: &AppState, headers: &HeaderMap) -> ApiResult<User> {
    let user = member(state, headers)?;
    if user.role != MemberRole::Admin {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "only an admin of the team can do this",
        ));
    }
    Ok(user)
}

/// The current user with this id.
fn person(state: &AppState, id: &str) -> ApiResult<User> {
    state
        .tokens
        .user(id)
        .map_err(internal)?
        .filter(|u| u.removed_at.is_none())
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "no such person in the team"))
}

/// A refusal of the token store ("the only admin", "already a user named…"): something the
/// admin can act on.
fn refused(why: String) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, why)
}

fn shown(state: &AppState, user: User, headers: &HeaderMap) -> ApiResult<TeamPerson> {
    let devices = state
        .tokens
        .devices(&user.id, bearer(headers))
        .map_err(internal)?;
    Ok(TeamPerson {
        id: user.id,
        name: user.name,
        role: user.role,
        created_at: user.created_at,
        devices,
    })
}

async fn people(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<TeamPerson>>> {
    blocking(move || {
        admin(&state, &headers)?;
        let users = state.tokens.users().map_err(internal)?;
        users
            .into_iter()
            .filter(|u| u.removed_at.is_none())
            .map(|u| shown(&state, u, &headers))
            .collect::<ApiResult<Vec<_>>>()
            .map(Json)
    })
    .await
}

async fn change_person(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(change): Json<TeamPersonChange>,
) -> ApiResult<Json<TeamPerson>> {
    blocking(move || {
        admin(&state, &headers)?;
        person(&state, &id)?;
        let user = state
            .tokens
            .change_user(&id, change.name.as_deref(), change.role)
            .map_err(refused)?;
        state.reconcile_members().map_err(internal)?;
        shown(&state, user, &headers).map(Json)
    })
    .await
}

async fn remove_person(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    blocking(move || {
        admin(&state, &headers)?;
        person(&state, &id)?;
        state.tokens.remove_user(&id).map_err(refused)?;
        state.reconcile_members().map_err(internal)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

/// Whoever asks leaves the team, whatever their role: the only admin alone cannot.
async fn leave(State(state): State<Arc<AppState>>, headers: HeaderMap) -> ApiResult<StatusCode> {
    blocking(move || {
        let me = member(&state, &headers)?;
        state.tokens.remove_user(&me.id).map_err(refused)?;
        state.reconcile_members().map_err(internal)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

async fn revoke_device(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path((id, name)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    blocking(move || {
        admin(&state, &headers)?;
        if !state.tokens.revoke_device(&id, &name).map_err(internal)? {
            return Err(ApiError::new(
                StatusCode::NOT_FOUND,
                "this person has no such device",
            ));
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

async fn invites(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<TeamInvite>>> {
    blocking(move || {
        admin(&state, &headers)?;
        state.tokens.open_invites().map(Json).map_err(internal)
    })
    .await
}

fn issue(state: &AppState, spec: &InviteSpec<'_>) -> ApiResult<Json<IssuedTeamInvite>> {
    let (invite, token) = state.tokens.add_invite(spec).map_err(refused)?;
    let url = state
        .config
        .public_url
        .as_ref()
        .map(|base| invite_link(base, &token));
    Ok(Json(IssuedTeamInvite { invite, token, url }))
}

async fn create_invite(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(new): Json<NewTeamInvite>,
) -> ApiResult<Json<IssuedTeamInvite>> {
    blocking(move || {
        let by = admin(&state, &headers)?;
        let now = now_ms();
        if new.expires_at <= now || new.expires_at > now + MAX_INVITE_MS {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "an invite is valid for at most 30 days",
            ));
        }
        issue(
            &state,
            &InviteSpec {
                name: &new.name,
                role: new.role,
                expires_at: new.expires_at,
                for_user: None,
                created_by: Some(&by.id),
            },
        )
    })
    .await
}

/// A one-hour link that adds a device to whoever asks for it.
async fn invite_device(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<IssuedTeamInvite>> {
    blocking(move || {
        let me = member(&state, &headers)?;
        issue(
            &state,
            &InviteSpec {
                name: &me.name,
                role: me.role,
                expires_at: now_ms() + DEVICE_INVITE_MS,
                for_user: Some(&me.id),
                created_by: Some(&me.id),
            },
        )
    })
    .await
}

async fn revoke_invite(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    blocking(move || {
        admin(&state, &headers)?;
        if !state.tokens.revoke_invite(&id).map_err(internal)? {
            return Err(ApiError::new(StatusCode::NOT_FOUND, "no such open invite"));
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

// ---------------------------------------------------------------------------------------
// With the invite's token

fn invite_token(headers: &HeaderMap) -> ApiResult<&str> {
    bearer(headers)
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "this needs an invite's token"))
}

async fn preview(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<InvitePreview>> {
    blocking(move || {
        let invite = state.tokens.invite(invite_token(&headers)?)?;
        Ok(Json(InvitePreview {
            team: state.config.team_name.clone(),
            invited_by: invite.invited_by,
            name: invite.name,
            role: invite.role,
            expires_at: invite.expires_at,
            for_device: invite.user_id.is_some(),
        }))
    })
    .await
}

async fn join(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(request): Json<TeamJoin>,
) -> ApiResult<Json<IssuedToken>> {
    blocking(move || {
        let joined = state
            .tokens
            .redeem(invite_token(&headers)?, &request.device_name)?;
        // The invite is spent: the token goes out whatever happens here. The members are
        // written again at the next team request.
        if let Err(e) = state.reconcile_members() {
            eprintln!("cannot write the new member: {e}");
        }
        Ok(Json(IssuedToken {
            token: joined.token,
            name: joined.token_name,
        }))
    })
    .await
}
