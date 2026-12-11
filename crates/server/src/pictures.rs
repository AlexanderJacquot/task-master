//! Member pictures (ADR 047). `PUT /team/members/me/picture` takes the image itself (the
//! desktop sends a 128×128 WebP), stores it as a file of the team space and writes the
//! caller's member with its hash; `DELETE` on the same path removes it. Members stay
//! written by the server alone, and each member sets only their own picture. Devices then
//! pull the member op and download the file as they do an attachment's.

use std::sync::Arc;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::put;
use taskmaster_core::{Command, MAX_PICTURE_BYTES, Member, MemberChange, Space, image_mime};

use crate::{ApiError, ApiResult, AppState, blocking, replica, require_sync};

pub(crate) fn routes(state: &Arc<AppState>) -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/team/members/me/picture",
            put(set_picture).delete(remove_picture),
        )
        // Room for a little more than the limit, so an image just over it gets a clear
        // refusal from the handler rather than the bare 413 of the body limit.
        .layer(DefaultBodyLimit::max(MAX_PICTURE_BYTES + 1024))
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            require_sync,
        ))
}

async fn set_picture(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Json<Member>> {
    if body.len() > MAX_PICTURE_BYTES {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("a picture is limited to {} KB", MAX_PICTURE_BYTES / 1024),
        ));
    }
    if image_mime(&body).is_none() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "a picture must be a WebP, PNG or JPEG image",
        ));
    }
    write_picture(state, headers, Some(body)).await
}

async fn remove_picture(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<Member>> {
    write_picture(state, headers, None).await
}

/// Stores `bytes` (if any) and points the caller's member at them, or clears the picture.
async fn write_picture(
    state: Arc<AppState>,
    headers: HeaderMap,
    bytes: Option<Bytes>,
) -> ApiResult<Json<Member>> {
    let (team, user) = replica(&state, &headers, Space::Team)?;
    let Some(user) = user else {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "only a member of the team has a picture",
        ));
    };
    let shared = state.clone();
    let target = team.clone();
    let member = blocking(move || {
        // A user added since the last reconcile is a member before their picture is set.
        shared
            .reconcile_members()
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let mut store = target.store();
        let picture = match bytes {
            Some(bytes) => Some(store.files()?.put_bytes(&bytes)?.hash),
            None => None,
        };
        let changes = store.execute_without_undo(vec![Command::UpdateMember {
            id: user.id.clone(),
            changes: vec![MemberChange::Picture(picture)],
        }])?;
        let member = match changes.members.into_iter().next() {
            Some(member) => member,
            // Unchanged: the same picture again, or none to remove.
            None => store
                .members()?
                .into_iter()
                .find(|m| m.id == user.id)
                .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "not a member"))?,
        };
        Ok(member)
    })
    .await?;
    team.announce();
    Ok(Json(member))
}
