//! Who the user is: signing in with the GitHub App, and sessions. The HTTP
//! side lives in `http::auth`.

pub mod cookies;
pub mod oauth;
pub mod return_to;
pub mod secret;

use sqlx::PgPool;

use self::oauth::{OauthClient, OauthError};
use self::secret::{RandomFailed, RandomToken};
use crate::store::users;

/// Where the browser comes back from GitHub, under the public origin.
pub const CALLBACK_PATH: &str = "/api/auth/github/callback";

/// What signing in needs.
#[derive(Debug, Clone)]
pub struct Auth {
    /// `scheme://host[:port]` the browser sees: the base of the callback,
    /// and the only `Origin` accepted on requests that change something.
    origin: String,
    /// `None` without the GitHub App's credentials: nobody can sign in.
    github: Option<OauthClient>,
}

impl Auth {
    pub fn new(origin: String, github: Option<OauthClient>) -> Self {
        Self { origin, github }
    }

    pub fn origin(&self) -> &str {
        &self.origin
    }

    pub fn github(&self) -> Option<&OauthClient> {
        self.github.as_ref()
    }

    pub fn redirect_uri(&self) -> String {
        format!("{}{CALLBACK_PATH}", self.origin)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum SignInError {
    #[error(transparent)]
    Github(#[from] OauthError),
    #[error("could not record the sign-in: {0}")]
    Store(#[from] sqlx::Error),
    #[error(transparent)]
    Random(#[from] RandomFailed),
}

/// Ends a sign-in GitHub sent back: learns who the user is, lets go of
/// their token, and opens a session. Returns the session's token, for the
/// cookie.
pub async fn complete_sign_in(
    pool: &PgPool,
    auth: &Auth,
    github: &OauthClient,
    code: &str,
    verifier: &RandomToken,
) -> Result<RandomToken, SignInError> {
    let token = github
        .exchange(code, &auth.redirect_uri(), verifier.as_str())
        .await?;
    let identity = github.user(&token).await;
    // Revoked whatever the answer: the token is never needed again.
    if let Err(error) = github.revoke(&token).await {
        // It ends by itself within eight hours.
        tracing::warn!(%error, "could not revoke a user's GitHub token");
    }
    let identity = identity?;
    let session = RandomToken::generate()?;
    users::sign_in(pool, &identity, &session.hash()).await?;
    Ok(session)
}
