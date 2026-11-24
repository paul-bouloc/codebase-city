//! Signing in with the GitHub App: GitHub's web flow, used only to learn
//! who the user is. The user's token is revoked as soon as it has been
//! read, and never written anywhere.

use std::fmt;
use std::time::Duration;

use reqwest::header::{ACCEPT, HeaderValue};
use reqwest::{StatusCode, Url};
use serde::Deserialize;

use crate::store::users::Identity;

const WEB_URL: &str = "https://github.com";
const API_URL: &str = "https://api.github.com";
const USER_AGENT: &str = concat!("codebase-city/", env!("CARGO_PKG_VERSION"));
/// One try each: a code is good for one exchange, and the user is waiting.
const TIMEOUT: Duration = Duration::from_secs(10);

/// The GitHub App's OAuth credentials.
#[derive(Clone)]
pub struct GithubApp {
    pub client_id: String,
    pub client_secret: String,
}

impl fmt::Debug for GithubApp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("GithubApp")
            .field("client_id", &self.client_id)
            .field("client_secret", &"..")
            .finish()
    }
}

/// Where GitHub lives; tests point both at a local fake.
#[derive(Debug, Clone)]
pub struct OauthEndpoints {
    /// Where the browser is sent, and where codes are exchanged.
    pub web: String,
    pub api: String,
}

impl Default for OauthEndpoints {
    fn default() -> Self {
        Self {
            web: WEB_URL.to_owned(),
            api: API_URL.to_owned(),
        }
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum OauthError {
    /// GitHub refused the exchange, with its error code: the user's code
    /// (`bad_verification_code`) or the App's set-up
    /// (`incorrect_client_credentials`, `redirect_uri_mismatch`).
    #[error("GitHub refused the sign-in: {0}")]
    Refused(String),
    #[error("GitHub did not answer")]
    Unavailable,
    #[error("unexpected answer from GitHub: {0}")]
    Unexpected(String),
}

/// A user's token. Its value never appears in `Debug` output.
pub struct AccessToken(String);

impl fmt::Debug for AccessToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("AccessToken(..)")
    }
}

#[derive(Debug, Clone)]
pub struct OauthClient {
    http: reqwest::Client,
    app: GithubApp,
    endpoints: OauthEndpoints,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
    error: Option<String>,
}

#[derive(Deserialize)]
struct UserResponse {
    id: i64,
    login: String,
    avatar_url: Option<String>,
}

impl OauthClient {
    pub fn new(app: GithubApp, endpoints: OauthEndpoints) -> Result<Self, OauthError> {
        // rustls needs a process-wide crypto provider; an error only means one
        // is installed already.
        let _ = rustls::crypto::ring::default_provider().install_default();
        let http = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(TIMEOUT)
            .connect_timeout(TIMEOUT)
            .build()
            .map_err(|error| OauthError::Unexpected(error.to_string()))?;
        Ok(Self {
            http,
            app,
            endpoints,
        })
    }

    /// The GitHub page that asks the user to sign in.
    pub fn authorize_url(&self, redirect_uri: &str, state: &str, challenge: &str) -> String {
        let base = format!("{}/login/oauth/authorize", self.endpoints.web);
        let params = [
            ("client_id", self.app.client_id.as_str()),
            ("redirect_uri", redirect_uri),
            ("state", state),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
        ];
        Url::parse_with_params(&base, params).map_or(base, String::from)
    }

    /// Trades the code GitHub sent back for the user's token.
    pub async fn exchange(
        &self,
        code: &str,
        redirect_uri: &str,
        verifier: &str,
    ) -> Result<AccessToken, OauthError> {
        let url = format!("{}/login/oauth/access_token", self.endpoints.web);
        let form = [
            ("client_id", self.app.client_id.as_str()),
            ("client_secret", self.app.client_secret.as_str()),
            ("code", code),
            ("redirect_uri", redirect_uri),
            ("code_verifier", verifier),
        ];
        let request = self
            .http
            .post(url)
            .header(ACCEPT, "application/json")
            .form(&form);
        let body = read(request).await?;
        let answer: TokenResponse = serde_json::from_slice(&body)
            .map_err(|_| OauthError::Unexpected("unreadable token answer".into()))?;
        // GitHub answers 200 with an `error` field for a bad code.
        match (answer.access_token, answer.error) {
            (Some(token), None) if !token.is_empty() => Ok(AccessToken(token)),
            (_, Some(error)) => Err(OauthError::Refused(error_code(&error))),
            _ => Err(OauthError::Unexpected("no token in the answer".into())),
        }
    }

    /// Who the token belongs to.
    pub async fn user(&self, token: &AccessToken) -> Result<Identity, OauthError> {
        let request = self
            .http
            .get(format!("{}/user", self.endpoints.api))
            .header(ACCEPT, "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .header(reqwest::header::AUTHORIZATION, bearer(token)?);
        let body = read(request).await?;
        let user: UserResponse = serde_json::from_slice(&body)
            .map_err(|_| OauthError::Unexpected("unreadable user".into()))?;
        if user.id <= 0 || !is_login(&user.login) {
            return Err(OauthError::Unexpected("unreadable user".into()));
        }
        Ok(Identity {
            github_id: user.id,
            login: user.login,
            // Loaded by the browser: only ever over HTTPS.
            avatar_url: user.avatar_url.filter(|url| url.starts_with("https://")),
        })
    }

    /// Revokes the token: it has served its only purpose.
    pub async fn revoke(&self, token: &AccessToken) -> Result<(), OauthError> {
        let url = format!(
            "{}/applications/{}/token",
            self.endpoints.api, self.app.client_id
        );
        let request = self
            .http
            .delete(url)
            .basic_auth(&self.app.client_id, Some(&self.app.client_secret))
            .header(ACCEPT, "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .json_body(&token.0);
        let response = request.send().await.map_err(|_| OauthError::Unavailable)?;
        match response.status() {
            StatusCode::NO_CONTENT | StatusCode::OK => Ok(()),
            status => Err(OauthError::Unexpected(format!("status {status}"))),
        }
    }
}

/// `{"access_token": "..."}` without the `json` feature of reqwest.
trait JsonBody {
    fn json_body(self, access_token: &str) -> Self;
}

impl JsonBody for reqwest::RequestBuilder {
    fn json_body(self, access_token: &str) -> Self {
        let body = serde_json::json!({ "access_token": access_token }).to_string();
        self.header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body)
    }
}

fn bearer(token: &AccessToken) -> Result<HeaderValue, OauthError> {
    let mut value = HeaderValue::try_from(format!("Bearer {}", token.0))
        .map_err(|_| OauthError::Unexpected("the token is not a valid header".into()))?;
    value.set_sensitive(true);
    Ok(value)
}

async fn read(request: reqwest::RequestBuilder) -> Result<bytes::Bytes, OauthError> {
    let response = request.send().await.map_err(|_| OauthError::Unavailable)?;
    match response.status() {
        StatusCode::OK => response.bytes().await.map_err(|_| OauthError::Unavailable),
        status if status.is_server_error() => Err(OauthError::Unavailable),
        status => Err(OauthError::Unexpected(format!("status {status}"))),
    }
}

/// GitHub's error code, kept for the logs only when it looks like one.
fn error_code(error: &str) -> String {
    let plain = (1..=64).contains(&error.len())
        && error
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_');
    if plain { error } else { "unreadable" }.to_owned()
}

/// GitHub logins: 1 to 39 letters, digits or hyphens.
fn is_login(login: &str) -> bool {
    (1..=39).contains(&login.len())
        && login
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client() -> OauthClient {
        let app = GithubApp {
            client_id: "Iv1.abc".into(),
            client_secret: "shh".into(),
        };
        OauthClient::new(app, OauthEndpoints::default()).unwrap()
    }

    #[test]
    fn the_authorize_url_carries_state_and_challenge() {
        let url = client().authorize_url("http://localhost:8080/cb?x", "st", "ch");
        assert_eq!(
            url,
            "https://github.com/login/oauth/authorize?client_id=Iv1.abc\
             &redirect_uri=http%3A%2F%2Flocalhost%3A8080%2Fcb%3Fx&state=st\
             &code_challenge=ch&code_challenge_method=S256"
        );
    }

    #[test]
    fn secrets_never_show_in_debug_output() {
        let client = client();
        assert!(!format!("{client:?}").contains("shh"));
        assert_eq!(
            format!("{:?}", AccessToken("gho_x".into())),
            "AccessToken(..)"
        );
    }

    #[test]
    fn only_plain_error_codes_reach_the_logs() {
        assert_eq!(error_code("redirect_uri_mismatch"), "redirect_uri_mismatch");
        for odd in ["", "a\nb", "Bad Code", &"a".repeat(65)] {
            assert_eq!(error_code(odd), "unreadable", "{odd:?}");
        }
    }

    #[test]
    fn logins_follow_github_rules() {
        assert!(is_login("octo-cat"));
        for invalid in ["", "a b", "a/b", "é", &"a".repeat(40)] {
            assert!(!is_login(invalid), "{invalid}");
        }
    }
}
