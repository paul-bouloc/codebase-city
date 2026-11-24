//! Sign-in routes, the session read from the cookie, and the `Origin` check
//! on requests that change something.

use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{FromRequestParts, Query, Request, State};
use axum::http::header::{CACHE_CONTROL, LOCATION, ORIGIN, SET_COOKIE};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use super::{ApiError, AppState};
use crate::auth::cookies::{self, SignInAttempt};
use crate::auth::return_to::ReturnTo;
use crate::auth::secret::RandomToken;
use crate::auth::{self as sign_in, CALLBACK_PATH};
use crate::store::users::{self, Session};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/auth/github", get(start))
        .route(CALLBACK_PATH.trim_start_matches("/api"), get(callback))
        .route("/auth/signout", post(sign_out))
        .route("/me", get(me))
}

/// What the session middleware found, for the [`SignedIn`] extractor.
#[derive(Debug, Clone)]
enum Lookup {
    Found(Session),
    Absent,
    /// The database did not answer: neither signed in nor signed out.
    Failed,
}

/// Reads the session of every API request. A session last pushed back
/// more than a day ago is pushed back again, with a fresh cookie; a cookie
/// that opens no session is cleared.
pub async fn sessions(State(state): State<AppState>, mut request: Request, next: Next) -> Response {
    let token = cookies::read(request.headers(), cookies::SESSION).map(RandomToken::parse);
    let (lookup, set_cookie) = match token {
        None => (Lookup::Absent, None),
        Some(None) => (Lookup::Absent, Some(cookies::clear_session())),
        Some(Some(token)) => match users::find_session(&state.pool, &token.hash()).await {
            Ok(Some(session)) if session.stale => {
                match users::refresh_session(&state.pool, &session).await {
                    Ok(()) => (Lookup::Found(session), Some(cookies::session(&token))),
                    Err(error) => {
                        // Still good for its remaining days.
                        tracing::warn!(%error, "could not refresh a session");
                        (Lookup::Found(session), None)
                    }
                }
            }
            Ok(Some(session)) => (Lookup::Found(session), None),
            Ok(None) => (Lookup::Absent, Some(cookies::clear_session())),
            Err(error) => {
                tracing::warn!(%error, "could not read a session");
                (Lookup::Failed, None)
            }
        },
    };
    request.extensions_mut().insert(lookup);
    let mut response = next.run(request).await;
    if let Some(cookie) = set_cookie {
        // A route that sets the session cookie itself has the last word.
        if !response.headers().contains_key(SET_COOKIE) {
            let headers = response.headers_mut();
            headers.append(SET_COOKIE, cookie);
            // A response that carries a session is never shared by a cache,
            // whatever the route asked for.
            headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
        }
    }
    response
}

/// Refuses a request that changes something unless it comes from the
/// site itself. `SameSite=Lax` already keeps the cookie off cross-site
/// posts; this also refuses posts from same-site neighbours.
pub async fn check_origin(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let safe = matches!(
        *request.method(),
        Method::GET | Method::HEAD | Method::OPTIONS
    );
    let same_origin = request
        .headers()
        .get(ORIGIN)
        .is_some_and(|origin| origin.as_bytes() == state.auth.origin().as_bytes());
    if safe || same_origin {
        next.run(request).await
    } else {
        ApiError {
            code: "bad_origin",
            message: "Requests that change something must come from this site.",
            status: StatusCode::FORBIDDEN,
        }
        .into_response()
    }
}

/// The signed-in user's session; 401 without one.
#[derive(Debug, Clone)]
pub struct SignedIn(pub Session);

impl<S: Send + Sync> FromRequestParts<S> for SignedIn {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        match parts.extensions.get::<Lookup>() {
            Some(Lookup::Found(session)) => Ok(Self(session.clone())),
            Some(Lookup::Failed) => Err(unavailable()),
            Some(Lookup::Absent) | None => Err(ApiError {
                code: "signed_out",
                message: "Sign in to do this.",
                status: StatusCode::UNAUTHORIZED,
            }),
        }
    }
}

fn unavailable() -> ApiError {
    ApiError {
        code: "unavailable",
        message: "The service is unavailable. Try again in a moment.",
        status: StatusCode::SERVICE_UNAVAILABLE,
    }
}

#[derive(Deserialize)]
struct StartParams {
    return_to: Option<String>,
}

/// Sends the browser to GitHub, with a short cookie that remembers the
/// attempt and where to come back.
async fn start(State(state): State<AppState>, Query(params): Query<StartParams>) -> Response {
    let Some(github) = state.auth.github() else {
        return ApiError {
            code: "sign_in_unavailable",
            message: "Signing in is not set up on this server.",
            status: StatusCode::SERVICE_UNAVAILABLE,
        }
        .into_response();
    };
    let (Ok(state_token), Ok(verifier)) = (RandomToken::generate(), RandomToken::generate()) else {
        tracing::error!("no randomness for a sign-in");
        return unavailable().into_response();
    };
    let url = github.authorize_url(
        &state.auth.redirect_uri(),
        state_token.as_str(),
        &verifier.pkce_challenge(),
    );
    let attempt = SignInAttempt {
        state: state_token,
        verifier,
        started_at: now(),
        return_to: ReturnTo::parse(params.return_to.as_deref()),
    };
    redirect(&url, [cookies::sign_in(&attempt)])
}

#[derive(Deserialize)]
struct CallbackParams {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

/// Where GitHub sends the browser back. Every outcome clears the short
/// cookie and goes back to the page the user left, with `signin=cancelled`
/// or `signin=failed` when no session came out of it.
async fn callback(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(params): Query<CallbackParams>,
) -> Response {
    let cleared = cookies::clear_sign_in();
    let Some(attempt) = cookies::read(&headers, cookies::SIGN_IN).and_then(SignInAttempt::decode)
    else {
        tracing::info!("sign-in: no attempt in progress");
        return redirect(&ReturnTo::home().with_outcome("failed"), [cleared]);
    };
    let failed = |reason: &str| {
        tracing::info!(reason, "sign-in failed");
        redirect(
            &attempt.return_to.with_outcome("failed"),
            [cookies::clear_sign_in()],
        )
    };
    if attempt.is_expired(now()) {
        return failed("attempt expired");
    }
    if !params
        .state
        .is_some_and(|answered| attempt.state.matches(&answered))
    {
        return failed("state mismatch");
    }
    if let Some(error) = params.error {
        return if error == "access_denied" {
            redirect(&attempt.return_to.with_outcome("cancelled"), [cleared])
        } else {
            failed("refused by GitHub")
        };
    }
    let (Some(code), Some(github)) = (params.code, state.auth.github()) else {
        return failed("no code");
    };
    match sign_in::complete_sign_in(&state.pool, &state.auth, github, &code, &attempt.verifier)
        .await
    {
        Ok(session) => {
            // The browser's previous session, replaced by this one.
            let previous = cookies::read(&headers, cookies::SESSION).and_then(RandomToken::parse);
            if let Some(previous) = previous
                && let Err(error) = users::sign_out(&state.pool, &previous.hash()).await
            {
                tracing::warn!(%error, "could not end the previous session");
            }
            redirect(
                attempt.return_to.as_str(),
                [cleared, cookies::session(&session)],
            )
        }
        Err(error) => {
            tracing::warn!(%error, "sign-in failed");
            redirect(&attempt.return_to.with_outcome("failed"), [cleared])
        }
    }
}

/// Ends the session of this browser, if any.
async fn sign_out(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let token = cookies::read(&headers, cookies::SESSION).and_then(RandomToken::parse);
    if let Some(token) = token
        && let Err(error) = users::sign_out(&state.pool, &token.hash()).await
    {
        tracing::warn!(%error, "could not end a session");
        return unavailable().into_response();
    }
    (
        StatusCode::NO_CONTENT,
        [(SET_COOKIE, cookies::clear_session())],
    )
        .into_response()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Me {
    github_id: i64,
    login: String,
    avatar_url: Option<String>,
    member_since: String,
}

/// Who is signed in. Personal: no cache keeps it.
async fn me(SignedIn(session): SignedIn) -> impl IntoResponse {
    let user = session.user;
    (
        [(CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        Json(Me {
            github_id: user.github_id,
            login: user.login,
            avatar_url: user.avatar_url,
            member_since: user.created_at,
        }),
    )
}

/// A 303 that no cache keeps, with its cookies.
fn redirect<const N: usize>(location: &str, set_cookies: [HeaderValue; N]) -> Response {
    let mut response = StatusCode::SEE_OTHER.into_response();
    let headers = response.headers_mut();
    match HeaderValue::try_from(location) {
        Ok(location) => headers.insert(LOCATION, location),
        Err(_) => headers.insert(LOCATION, HeaderValue::from_static("/")),
    };
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    for cookie in set_cookies {
        headers.append(SET_COOKIE, cookie);
    }
    response
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}
