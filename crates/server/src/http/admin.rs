//! The admin's API, under `/api/admin`. Anyone but an administrator gets
//! the answer of an unknown route: nothing tells that the admin exists.

use axum::extract::rejection::{JsonRejection, QueryRejection};
use axum::extract::{FromRequestParts, OptionalFromRequestParts, Query, State};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::response::Response;
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use super::auth::SignedIn;
use super::{ApiError, AppState, error, failed, no_store, not_found};
use crate::settings::{self, SaveError, Settings};
use crate::store::audit::Person;
use crate::store::users::Session;
use crate::store::{admin, audit};

/// Longest search, action or login a filter takes.
pub(super) const MAX_FILTER_CHARS: usize = 100;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/admin/me", get(me))
        .route("/admin/audit", get(audit_page))
        .route("/admin/settings", get(read_settings).put(save_settings))
}

/// The session of an administrator. Anyone else, signed in or not, gets
/// the answer of an unknown route; so does everyone while the database does
/// not answer, as an unknown route would.
#[derive(Debug, Clone)]
pub struct Admin(pub Session);

impl FromRequestParts<AppState> for Admin {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        match <SignedIn as OptionalFromRequestParts<AppState>>::from_request_parts(parts, state)
            .await
        {
            Ok(Some(SignedIn(session))) if state.auth.is_admin(session.user.github_id) => {
                Ok(Self(session))
            }
            _ => Err(not_found()),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Me {
    login: String,
    avatar_url: Option<String>,
    users: i64,
    building: i64,
    cities: i64,
}

/// Who administers, and the numbers of the navigation.
async fn me(State(state): State<AppState>, Admin(session): Admin) -> Response {
    match admin::counts(&state.pool).await {
        Ok(counts) => no_store(
            StatusCode::OK,
            Me {
                login: session.user.login,
                avatar_url: session.user.avatar_url,
                users: counts.users,
                building: counts.building,
                cities: counts.cities,
            },
        ),
        Err(error) => failed(&error),
    }
}

#[derive(Deserialize)]
struct AuditParams {
    search: Option<String>,
    action: Option<String>,
    /// `@system`, or a login; anyone without it.
    by: Option<String>,
    days: Option<i32>,
    page: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AuditJson {
    total: i64,
    page: i64,
    page_size: i64,
    lines: Vec<LineJson>,
    actors: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LineJson {
    id: i64,
    at: String,
    /// `None` for the system.
    by: Option<String>,
    action: String,
    target: Option<String>,
    user: Option<String>,
    before: Option<String>,
    after: Option<String>,
    detail: Option<String>,
    note: Option<String>,
}

/// The filter the parameters ask for, if they make sense.
fn audit_filter(params: AuditParams) -> Option<audit::Filter> {
    let short = |text: &Option<String>| {
        text.as_ref()
            .is_none_or(|text| text.chars().count() <= MAX_FILTER_CHARS)
    };
    if !(short(&params.search) && short(&params.action) && short(&params.by)) {
        return None;
    }
    let days = params.days.unwrap_or(7);
    let page = params.page.unwrap_or(1);
    if !matches!(days, 7 | 30 | 365) || page < 1 {
        return None;
    }
    let by = match params.by.as_deref() {
        None | Some("") => audit::By::Anyone,
        // No GitHub login holds an @: "system" stays a login.
        Some("@system") => audit::By::System,
        Some(login) => audit::By::Login(login.to_owned()),
    };
    Some(audit::Filter {
        search: params.search,
        action: params.action.filter(|action| !action.is_empty()),
        by,
        days,
        page,
    })
}

/// A page of the audit log, newest first.
async fn audit_page(
    State(state): State<AppState>,
    _admin: Admin,
    params: Result<Query<AuditParams>, QueryRejection>,
) -> Response {
    let Some(filter) = params.ok().and_then(|Query(params)| audit_filter(params)) else {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_filter",
            "Expected a period of 7, 30 or 365 days and a page from 1.",
        );
    };
    match audit::page(&state.pool, &filter).await {
        Ok(page) => no_store(
            StatusCode::OK,
            AuditJson {
                total: page.total,
                page: page.page,
                page_size: audit::PAGE_SIZE,
                lines: page
                    .lines
                    .into_iter()
                    .map(|line| LineJson {
                        id: line.id,
                        at: line.at,
                        by: line.actor_login,
                        action: line.action,
                        target: line.target,
                        user: line.user_login,
                        before: line.before,
                        after: line.after,
                        detail: line.detail,
                        note: line.note,
                    })
                    .collect(),
                actors: page.actors,
            },
        ),
        Err(error) => failed(&error),
    }
}

/// The settings in force.
async fn read_settings(State(state): State<AppState>, _admin: Admin) -> Response {
    match settings::read(&state.pool).await {
        Ok(settings) => no_store(StatusCode::OK, settings),
        Err(error) => failed(&error),
    }
}

/// Why settings were not saved: a message for each field to fix, none for a
/// body that is not settings at all.
#[derive(Debug, Serialize)]
struct Refused {
    code: &'static str,
    message: &'static str,
    fields: settings::Errors,
}

fn refused(fields: settings::Errors) -> Response {
    no_store(
        StatusCode::BAD_REQUEST,
        Refused {
            code: "invalid_settings",
            message: "Some settings break their rules: nothing was saved.",
            fields,
        },
    )
}

/// Saves every setting at once, and answers the settings now in force.
async fn save_settings(
    State(state): State<AppState>,
    Admin(session): Admin,
    body: Result<Json<Settings>, JsonRejection>,
) -> Response {
    let Ok(Json(wanted)) = body else {
        return refused(settings::Errors::new());
    };
    let actor = Person {
        id: session.user.id,
        login: &session.user.login,
    };
    match settings::save(&state.pool, actor, &wanted).await {
        Ok((saved, changes)) => {
            if !changes.is_empty() {
                tracing::info!(changes = changes.len(), "settings saved");
            }
            no_store(StatusCode::OK, saved)
        }
        Err(SaveError::Invalid(fields)) => refused(fields),
        Err(SaveError::Database(error)) => failed(&error),
    }
}
