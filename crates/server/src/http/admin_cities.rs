//! The admin's stored cities, under `/api/admin/cities`: the list, the
//! featured ones and their order, and what the admin does to a city: hide
//! it from the gallery, purge it, rebuild it.

use axum::Json;
use axum::Router;
use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, post, put};
use serde::{Deserialize, Serialize};

use super::admin::{Admin, MAX_FILTER_CHARS};
use super::repos::commit_sha;
use super::{AppState, error, failed, github_refused, no_store};
use crate::github::{GithubError, RepoName};
use crate::queue::{Rebuild, SubmitError, Submitted};
use crate::store::admin_cities::{self, Acted, Featured, Filter, Purge, Row, Shown};
use crate::store::audit::Person;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/admin/cities", get(list))
        .route(
            "/admin/cities/featured",
            get(read_featured).put(save_featured),
        )
        .route("/admin/cities/{owner}/{repo}/hidden", put(save_hidden))
        .route("/admin/cities/{owner}/{repo}/purge", post(purge))
        .route("/admin/cities/{owner}/{repo}/rebuild", post(rebuild))
}

#[derive(Deserialize)]
struct ListParams {
    shown: Option<String>,
    search: Option<String>,
    page: Option<i64>,
}

/// The filter the parameters ask for, if they make sense. By default, every
/// city.
fn filter(params: ListParams) -> Option<Filter> {
    if params
        .search
        .as_ref()
        .is_some_and(|text| text.chars().count() > MAX_FILTER_CHARS)
    {
        return None;
    }
    let shown = match params.shown.as_deref() {
        None => Shown::All,
        Some(code) => Shown::parse(code)?,
    };
    let page = params.page.unwrap_or(1);
    (page >= 1).then_some(Filter {
        shown,
        search: params.search,
        page,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CommitJson {
    sha: String,
    committed_at: String,
    bytes: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CityJson {
    repo: String,
    commits: Vec<CommitJson>,
    bytes: i64,
    views: i64,
    last_viewed_at: Option<String>,
    featured_rank: Option<i32>,
    hidden: bool,
}

impl From<Row> for CityJson {
    fn from(row: Row) -> Self {
        Self {
            repo: format!("{}/{}", row.owner, row.name),
            commits: row
                .commits
                .into_iter()
                .map(|commit| CommitJson {
                    sha: commit.sha,
                    committed_at: commit.committed_at,
                    bytes: commit.bytes,
                })
                .collect(),
            bytes: row.bytes,
            views: row.views,
            last_viewed_at: row.last_viewed_at,
            featured_rank: row.featured_rank,
            hidden: row.hidden,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ListJson {
    total: i64,
    page: i64,
    page_size: i64,
    cities: Vec<CityJson>,
    /// Every stored city, whatever the filter, and what they weigh.
    stored: i64,
    stored_bytes: i64,
}

/// A page of cities, the most viewed first.
async fn list(
    State(state): State<AppState>,
    _admin: Admin,
    params: Result<Query<ListParams>, QueryRejection>,
) -> Response {
    let Some(filter) = params.ok().and_then(|Query(params)| filter(params)) else {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_filter",
            "Expected all, featured or hidden, and a page from 1.",
        );
    };
    match admin_cities::list(&state.pool, &filter).await {
        Ok(page) => no_store(
            StatusCode::OK,
            ListJson {
                total: page.total,
                page: page.page,
                page_size: admin_cities::PAGE_SIZE,
                cities: page.rows.into_iter().map(CityJson::from).collect(),
                stored: page.cities,
                stored_bytes: page.bytes,
            },
        ),
        Err(cause) => failed(&cause),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FeaturedJson {
    featured: Vec<String>,
}

fn featured_json(featured: Vec<Featured>) -> Response {
    no_store(
        StatusCode::OK,
        FeaturedJson {
            featured: featured
                .into_iter()
                .map(|city| format!("{}/{}", city.owner, city.name))
                .collect(),
        },
    )
}

/// The featured cities, in their order.
async fn read_featured(State(state): State<AppState>, _admin: Admin) -> Response {
    let featured = match state.pool.acquire().await {
        Ok(mut conn) => admin_cities::featured(&mut conn).await,
        Err(cause) => Err(cause),
    };
    match featured {
        Ok(featured) => featured_json(featured),
        Err(cause) => failed(&cause),
    }
}

#[derive(Deserialize)]
struct FeaturedBody {
    order: Vec<String>,
}

/// The order of `names`, if each is a repository name, once.
fn order(names: &[String]) -> Option<Vec<RepoName>> {
    if names.len() > admin_cities::MAX_FEATURED {
        return None;
    }
    let mut order: Vec<RepoName> = Vec::with_capacity(names.len());
    for name in names {
        let repo = RepoName::parse(name).ok()?;
        let twice = order.iter().any(|other| {
            other.owner().eq_ignore_ascii_case(repo.owner())
                && other.name().eq_ignore_ascii_case(repo.name())
        });
        if twice {
            return None;
        }
        order.push(repo);
    }
    Some(order)
}

/// Makes the order given the featured cities, first to last.
async fn save_featured(
    State(state): State<AppState>,
    Admin(session): Admin,
    body: Result<Json<FeaturedBody>, JsonRejection>,
) -> Response {
    let Some(order) = body.ok().and_then(|Json(body)| order(&body.order)) else {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_order",
            "Expected each featured city once, as owner/repo.",
        );
    };
    let actor = Person {
        id: session.user.id,
        login: &session.user.login,
    };
    match admin_cities::set_featured(&state.pool, actor, &order).await {
        Ok(Acted::Unknown) => no_such_city(),
        Ok(Acted::Done(featured)) => featured_json(featured),
        Err(cause) => failed(&cause),
    }
}

fn no_such_city() -> Response {
    error(StatusCode::NOT_FOUND, "no_such_city", "No such city.")
}

fn repo_name(path: Result<Path<(String, String)>, PathRejection>) -> Option<RepoName> {
    let Path((owner, name)) = path.ok()?;
    RepoName::parse(&format!("{owner}/{name}")).ok()
}

#[derive(Deserialize)]
struct HiddenBody {
    hidden: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HiddenJson {
    hidden: bool,
}

/// Hides a city from the gallery, or shows it again.
async fn save_hidden(
    State(state): State<AppState>,
    Admin(session): Admin,
    path: Result<Path<(String, String)>, PathRejection>,
    body: Result<Json<HiddenBody>, JsonRejection>,
) -> Response {
    let Some(repo) = repo_name(path) else {
        return no_such_city();
    };
    let Ok(Json(body)) = body else {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_body",
            "Expected whether the city is hidden.",
        );
    };
    let actor = Person {
        id: session.user.id,
        login: &session.user.login,
    };
    match admin_cities::set_hidden(&state.pool, actor, &repo, body.hidden).await {
        Ok(Acted::Unknown) => no_such_city(),
        Ok(Acted::Done(hidden)) => no_store(StatusCode::OK, HiddenJson { hidden }),
        Err(cause) => failed(&cause),
    }
}

#[derive(Deserialize)]
struct PurgeBody {
    /// One commit; the whole city without it.
    commit: Option<String>,
    /// The city's name, typed again.
    confirm: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PurgedJson {
    bytes: i64,
    whole: bool,
}

/// Purges a commit of a city, or the whole city, once its name is typed
/// again.
async fn purge(
    State(state): State<AppState>,
    Admin(session): Admin,
    path: Result<Path<(String, String)>, PathRejection>,
    body: Result<Json<PurgeBody>, JsonRejection>,
) -> Response {
    let Some(repo) = repo_name(path) else {
        return no_such_city();
    };
    let Ok(Json(body)) = body else {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_body",
            "Expected the city's name typed again, and a commit or none.",
        );
    };
    if !body.confirm.trim().eq_ignore_ascii_case(&repo.to_string()) {
        return error(
            StatusCode::BAD_REQUEST,
            "not_confirmed",
            "Type the city's name to purge it.",
        );
    }
    let what = match body.commit.as_deref() {
        None => Purge::Repository,
        Some(sha) => match commit_sha(sha) {
            Some(sha) => Purge::Commit(sha),
            None => return super::repos::invalid_sha(),
        },
    };
    let actor = Person {
        id: session.user.id,
        login: &session.user.login,
    };
    match admin_cities::purge(&state.pool, actor, &repo, &what).await {
        Ok(Acted::Unknown) => no_such_city(),
        Ok(Acted::Done(None)) => error(
            StatusCode::NOT_FOUND,
            "no_such_commit",
            "This commit of the city is no longer stored.",
        ),
        Ok(Acted::Done(Some(purged))) => {
            tracing::info!(repo = %repo, bytes = purged.bytes, whole = purged.whole, "city purged by an admin");
            no_store(
                StatusCode::OK,
                PurgedJson {
                    bytes: purged.bytes,
                    whole: purged.whole,
                },
            )
        }
        Err(cause) => failed(&cause),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RebuiltJson {
    /// `queued`, `joined`, or `stored` when the city of the last commit is
    /// up to date.
    outcome: &'static str,
    sha: String,
    analysis: Option<i64>,
}

/// Rebuilds a city at the last commit of its default branch, at no cost to
/// anyone but counted in the site's cap.
async fn rebuild(
    State(state): State<AppState>,
    Admin(session): Admin,
    path: Result<Path<(String, String)>, PathRejection>,
) -> Response {
    let Some(repo) = repo_name(path) else {
        return no_such_city();
    };
    match admin_cities::stored(&state.pool, &repo).await {
        Ok(true) => {}
        Ok(false) => return no_such_city(),
        Err(cause) => return failed(&cause),
    }
    let (snapshot, submitted) = match state.queue.submit_as(&repo, &Rebuild).await {
        Ok(submitted) => submitted,
        // Said apart from an unknown route: the admin's page must not read it as one.
        Err(SubmitError::Github(GithubError::NotFound | GithubError::Empty)) => {
            return error(
                StatusCode::CONFLICT,
                "repo_unavailable",
                "GitHub no longer has this public repository, or it is empty.",
            );
        }
        Err(SubmitError::Github(github)) => return github_refused(&github),
        Err(SubmitError::Store(cause)) => return failed(&cause),
        Err(SubmitError::Database(cause)) => return failed(&cause),
    };
    let (outcome, analysis) = match submitted {
        Submitted::Ready => ("stored", None),
        Submitted::Queued(id) => ("queued", Some(id)),
        Submitted::Joined(id) => ("joined", Some(id)),
        Submitted::Refused(never) => match never {},
    };
    if let Some(id) = analysis {
        let actor = Person {
            id: session.user.id,
            login: &session.user.login,
        };
        let joined = outcome == "joined";
        if let Err(cause) = admin_cities::record_rebuild(
            &state.pool,
            actor,
            &snapshot.repo,
            &snapshot.sha,
            id,
            joined,
        )
        .await
        {
            tracing::warn!(error = %cause, "could not write the line of a rebuild");
        }
        tracing::info!(repo = %snapshot.repo, outcome, "city rebuilt by an admin");
    }
    no_store(
        StatusCode::OK,
        RebuiltJson {
            outcome,
            sha: snapshot.sha,
            analysis: analysis.map(|id| id.0),
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_takes_known_values_only() {
        let params = |shown: Option<&str>, page: i64| ListParams {
            shown: shown.map(str::to_owned),
            search: None,
            page: Some(page),
        };
        assert_eq!(filter(params(None, 1)).unwrap().shown, Shown::All);
        assert_eq!(
            filter(params(Some("hidden"), 2)).unwrap().shown,
            Shown::Hidden
        );
        assert!(filter(params(Some("starred"), 1)).is_none());
        assert!(filter(params(None, 0)).is_none());
    }

    #[test]
    fn an_order_names_each_city_once() {
        let names = |names: &[&str]| {
            names
                .iter()
                .map(|&name| name.to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(order(&names(&["a/b", "c/d"])).unwrap().len(), 2);
        assert!(order(&names(&[])).unwrap().is_empty());
        assert!(order(&names(&["a/b", "A/B"])).is_none());
        assert!(order(&names(&["not a repo"])).is_none());
        assert!(order(&vec!["a/b".to_owned(); 101]).is_none());
    }
}
