//! The analyses the signed-in user launched, for their account page.

use axum::Router;
use axum::extract::rejection::QueryRejection;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::get;
use serde::{Deserialize, Serialize};

use super::auth::SignedIn;
use super::{AppState, error, failed, no_store};
use crate::store::history::{self, Entry};

pub fn routes() -> Router<AppState> {
    Router::new().route("/me/analyses", get(list))
}

#[derive(Deserialize)]
struct ListParams {
    before: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    total: i64,
    used_this_month: i64,
    analyses: Vec<EntryJson>,
    next: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct EntryJson {
    id: i64,
    repo: String,
    queued_at: String,
    state: String,
    cost: i32,
    /// An admin's retry: it took nothing from them.
    free: bool,
}

/// A page of the signed-in user's history, newest first: the first one, or
/// the one after the analysis `before`, as the last page's `next` says.
/// Personal: no cache keeps it.
async fn list(
    State(state): State<AppState>,
    SignedIn(session): SignedIn,
    params: Result<Query<ListParams>, QueryRejection>,
) -> Response {
    let before = match params {
        Ok(Query(ListParams { before: None })) => None,
        Ok(Query(ListParams {
            before: Some(before),
        })) if before > 0 => Some(before),
        _ => {
            return error(
                StatusCode::BAD_REQUEST,
                "invalid_page",
                "Expected the next page as a positive number.",
            );
        }
    };
    match history::page(&state.pool, session.user.id, before).await {
        Ok(page) => no_store(
            StatusCode::OK,
            Listed {
                total: page.total,
                used_this_month: page.used_this_month,
                analyses: page.entries.into_iter().map(entry_json).collect(),
                next: page.next,
            },
        ),
        Err(error) => failed(&error),
    }
}

fn entry_json(entry: Entry) -> EntryJson {
    EntryJson {
        id: entry.id,
        repo: format!("{}/{}", entry.owner, entry.name),
        queued_at: entry.queued_at,
        state: entry.state,
        cost: entry.cost,
        free: entry.free,
    }
}
