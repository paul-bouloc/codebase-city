//! The admin's users, under `/api/admin/users`: the list, one user's page
//! and history, and what the admin changes about them.

use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::admin::{Admin, MAX_FILTER_CHARS};
use super::{AppState, error, failed, no_store};
use crate::store::admin_users::{
    self, Block, Detail, Done, Filter, History, MAX_QUOTA, MAX_REASON_CHARS, Row, Sort, Status,
};
use crate::store::audit::Person;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/admin/users", get(list))
        .route("/admin/users/{user}", get(show))
        .route("/admin/users/{user}/analyses", get(history))
        .route("/admin/users/{user}/block", post(block))
        .route("/admin/users/{user}/unblock", post(unblock))
        .route("/admin/users/{user}/reset-usage", post(reset_usage))
        .route("/admin/users/{user}/quota", put(set_quota))
}

#[derive(Deserialize)]
struct ListParams {
    search: Option<String>,
    status: Option<String>,
    sort: Option<String>,
    order: Option<String>,
    page: Option<i64>,
}

/// The filter the parameters ask for, if they make sense. By default, the
/// users who launched the most today come first.
fn filter(params: ListParams) -> Option<Filter> {
    if params
        .search
        .as_ref()
        .is_some_and(|search| search.chars().count() > MAX_FILTER_CHARS)
    {
        return None;
    }
    let status = match params.status.as_deref() {
        None | Some("all") => Status::All,
        Some("active") => Status::Active,
        Some("blocked") => Status::Blocked,
        Some(_) => return None,
    };
    let sort = match params.sort.as_deref() {
        None => Sort::Today,
        Some(code) => Sort::parse(code)?,
    };
    let descending = match params.order.as_deref() {
        None | Some("desc") => true,
        Some("asc") => false,
        Some(_) => return None,
    };
    let page = params.page.unwrap_or(1);
    (page >= 1).then_some(Filter {
        search: params.search,
        status,
        sort,
        descending,
        page,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct UserJson {
    login: String,
    github_id: i64,
    avatar_url: Option<String>,
    signed_up_at: String,
    last_seen_at: String,
    today: i32,
    limit: i32,
    custom_quota: Option<i32>,
    total: i64,
    cpu_ms: i64,
    blocked: bool,
}

impl From<Row> for UserJson {
    fn from(row: Row) -> Self {
        Self {
            login: row.login,
            github_id: row.github_id,
            avatar_url: row.avatar_url,
            signed_up_at: row.signed_up_at,
            last_seen_at: row.last_seen_at,
            today: row.today,
            limit: row.limit,
            custom_quota: row.custom_quota,
            total: row.total,
            cpu_ms: row.cpu_ms,
            blocked: row.blocked,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ListJson {
    total: i64,
    page: i64,
    page_size: i64,
    users: Vec<UserJson>,
}

/// A page of users.
async fn list(
    State(state): State<AppState>,
    _admin: Admin,
    params: Result<Query<ListParams>, QueryRejection>,
) -> Response {
    let Some(filter) = params.ok().and_then(|Query(params)| filter(params)) else {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_filter",
            "Expected a known status, sort and order, and a page from 1.",
        );
    };
    match admin_users::list(&state.pool, &filter).await {
        Ok(page) => no_store(
            StatusCode::OK,
            ListJson {
                total: page.total,
                page: page.page,
                page_size: admin_users::PAGE_SIZE,
                users: page.rows.into_iter().map(UserJson::from).collect(),
            },
        ),
        Err(error) => failed(&error),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BlockJson {
    at: String,
    by: Option<String>,
    reason: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DetailJson {
    user: UserJson,
    default_quota: i32,
    block: Option<BlockJson>,
}

impl From<Detail> for DetailJson {
    fn from(detail: Detail) -> Self {
        Self {
            user: detail.row.into(),
            default_quota: detail.default_quota,
            block: detail
                .block
                .map(|Block { at, by, reason }| BlockJson { at, by, reason }),
        }
    }
}

fn no_such_user() -> Response {
    error(
        StatusCode::NOT_FOUND,
        "no_such_user",
        "No user with this login.",
    )
}

/// The user an address names, or the answer to give instead.
async fn found(
    state: &AppState,
    user: Result<Path<String>, PathRejection>,
) -> Result<i64, Box<Response>> {
    let Ok(Path(key)) = user else {
        return Err(Box::new(no_such_user()));
    };
    match admin_users::find(&state.pool, &key).await {
        Ok(Some(id)) => Ok(id),
        Ok(None) => Err(Box::new(no_such_user())),
        Err(error) => Err(Box::new(failed(&error))),
    }
}

/// One user's page.
async fn show(
    State(state): State<AppState>,
    _admin: Admin,
    user: Result<Path<String>, PathRejection>,
) -> Response {
    let id = match found(&state, user).await {
        Ok(id) => id,
        Err(answer) => return *answer,
    };
    let detail = match state.pool.acquire().await {
        Ok(mut conn) => admin_users::detail(&mut conn, id).await,
        Err(error) => Err(error),
    };
    match detail {
        Ok(Some(detail)) => no_store(StatusCode::OK, DetailJson::from(detail)),
        Ok(None) => no_such_user(),
        Err(error) => failed(&error),
    }
}

#[derive(Deserialize)]
struct HistoryParams {
    page: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LaunchedJson {
    id: i64,
    repo: String,
    sha: String,
    queued_at: String,
    state: String,
    error: Option<String>,
    duration_ms: Option<i64>,
    cost: i32,
    charged: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoryJson {
    total: i64,
    page: i64,
    page_size: i64,
    analyses: Vec<LaunchedJson>,
}

impl From<History> for HistoryJson {
    fn from(history: History) -> Self {
        Self {
            total: history.total,
            page: history.page,
            page_size: admin_users::PAGE_SIZE,
            analyses: history
                .analyses
                .into_iter()
                .map(|launched| LaunchedJson {
                    id: launched.id,
                    repo: format!("{}/{}", launched.owner, launched.name),
                    sha: launched.sha,
                    queued_at: launched.queued_at,
                    state: launched.state,
                    error: launched.error,
                    duration_ms: launched.duration_ms,
                    cost: launched.cost,
                    charged: launched.charged,
                })
                .collect(),
        }
    }
}

/// A page of the analyses a user launched, newest first.
async fn history(
    State(state): State<AppState>,
    _admin: Admin,
    user: Result<Path<String>, PathRejection>,
    params: Result<Query<HistoryParams>, QueryRejection>,
) -> Response {
    let page = match params {
        Ok(Query(HistoryParams { page: None })) => 1,
        Ok(Query(HistoryParams { page: Some(page) })) if page >= 1 => page,
        _ => {
            return error(
                StatusCode::BAD_REQUEST,
                "invalid_filter",
                "Expected a page from 1.",
            );
        }
    };
    let id = match found(&state, user).await {
        Ok(id) => id,
        Err(answer) => return *answer,
    };
    match admin_users::history(&state.pool, id, page).await {
        Ok(history) => no_store(StatusCode::OK, HistoryJson::from(history)),
        Err(error) => failed(&error),
    }
}

/// The user after an action: whether it changed anything, and how many
/// queued analyses a block cancelled.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ActedJson {
    #[serde(flatten)]
    detail: DetailJson,
    changed: bool,
    cancelled: u64,
}

fn acted(done: Result<Done, sqlx::Error>) -> Response {
    match done {
        Ok(Done::Unknown) => no_such_user(),
        Ok(Done::Unchanged(detail)) => no_store(
            StatusCode::OK,
            ActedJson {
                detail: detail.into(),
                changed: false,
                cancelled: 0,
            },
        ),
        Ok(Done::Changed { detail, cancelled }) => no_store(
            StatusCode::OK,
            ActedJson {
                detail: detail.into(),
                changed: true,
                cancelled,
            },
        ),
        Err(error) => failed(&error),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BlockBody {
    reason: String,
}

/// Blocks a user, with the reason only admins read.
async fn block(
    State(state): State<AppState>,
    Admin(session): Admin,
    user: Result<Path<String>, PathRejection>,
    body: Result<Json<BlockBody>, JsonRejection>,
) -> Response {
    let reason = match body {
        Ok(Json(BlockBody { reason })) => reason.trim().to_owned(),
        Err(_) => String::new(),
    };
    if reason.is_empty() || reason.chars().count() > MAX_REASON_CHARS {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_reason",
            "Write a reason of 1 to 500 characters.",
        );
    }
    let id = match found(&state, user).await {
        Ok(id) => id,
        Err(answer) => return *answer,
    };
    let actor = Person {
        id: session.user.id,
        login: &session.user.login,
    };
    let done = admin_users::block(&state.pool, actor, id, &reason).await;
    if let Ok(Done::Changed { cancelled, .. }) = &done {
        tracing::info!(cancelled, "user blocked");
        if *cancelled > 0 {
            state.queue.changed();
        }
    }
    acted(done)
}

async fn unblock(
    State(state): State<AppState>,
    Admin(session): Admin,
    user: Result<Path<String>, PathRejection>,
) -> Response {
    let id = match found(&state, user).await {
        Ok(id) => id,
        Err(answer) => return *answer,
    };
    let actor = Person {
        id: session.user.id,
        login: &session.user.login,
    };
    acted(admin_users::unblock(&state.pool, actor, id).await)
}

async fn reset_usage(
    State(state): State<AppState>,
    Admin(session): Admin,
    user: Result<Path<String>, PathRejection>,
) -> Response {
    let id = match found(&state, user).await {
        Ok(id) => id,
        Err(answer) => return *answer,
    };
    let actor = Person {
        id: session.user.id,
        login: &session.user.login,
    };
    acted(admin_users::reset_usage(&state.pool, actor, id).await)
}

/// The quota a body asks for: `{"quota": null}` for the default, or a
/// whole number from 0 to [`MAX_QUOTA`].
fn wanted_quota(body: &Value) -> Option<Option<i32>> {
    let object = body.as_object().filter(|object| object.len() == 1)?;
    match object.get("quota")? {
        Value::Null => Some(None),
        quota => {
            let quota = i32::try_from(quota.as_i64()?).ok()?;
            (0..=MAX_QUOTA).contains(&quota).then_some(Some(quota))
        }
    }
}

async fn set_quota(
    State(state): State<AppState>,
    Admin(session): Admin,
    user: Result<Path<String>, PathRejection>,
    body: Result<Json<Value>, JsonRejection>,
) -> Response {
    let Some(quota) = body.ok().and_then(|Json(body)| wanted_quota(&body)) else {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_quota",
            "Expected a quota from 0 to 200, or null for the default.",
        );
    };
    let id = match found(&state, user).await {
        Ok(id) => id,
        Err(answer) => return *answer,
    };
    let actor = Person {
        id: session.user.id,
        login: &session.user.login,
    };
    acted(admin_users::set_quota(&state.pool, actor, id, quota).await)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_quota_is_a_whole_number_within_its_bounds_or_null() {
        assert_eq!(wanted_quota(&json!({ "quota": null })), Some(None));
        assert_eq!(wanted_quota(&json!({ "quota": 0 })), Some(Some(0)));
        assert_eq!(wanted_quota(&json!({ "quota": 200 })), Some(Some(200)));
        assert_eq!(wanted_quota(&json!({ "quota": 201 })), None);
        assert_eq!(wanted_quota(&json!({ "quota": -1 })), None);
        assert_eq!(wanted_quota(&json!({ "quota": 2.5 })), None);
        assert_eq!(wanted_quota(&json!({ "quota": "25" })), None);
        assert_eq!(wanted_quota(&json!({})), None);
        assert_eq!(wanted_quota(&json!({ "quota": 5, "other": 1 })), None);
    }

    #[test]
    fn the_list_takes_known_values_only() {
        let params = |status: &str, sort: &str, order: &str, page: i64| ListParams {
            search: None,
            status: Some(status.to_owned()),
            sort: Some(sort.to_owned()),
            order: Some(order.to_owned()),
            page: Some(page),
        };
        assert!(filter(params("blocked", "cpu", "asc", 2)).is_some());
        assert!(filter(params("gone", "cpu", "asc", 1)).is_none());
        assert!(filter(params("all", "avatar", "asc", 1)).is_none());
        assert!(filter(params("all", "cpu", "up", 1)).is_none());
        assert!(filter(params("all", "cpu", "asc", 0)).is_none());
    }
}
