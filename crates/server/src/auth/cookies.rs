//! The two cookies of the site: the session, and a short one that lives
//! only while GitHub asks the user to sign in. There is no other.

use std::time::Duration;

use axum::http::header::{COOKIE, HeaderMap, HeaderValue};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;

use super::return_to::ReturnTo;
use super::secret::RandomToken;
use crate::store::users::SESSION_LIFETIME;

/// `__Host-`, for both: the browser only accepts them secure, for the whole
/// site, and set by this host alone. A neighbour on the same domain cannot
/// plant a sign-in attempt of its own and sign the user in as someone else.
pub const SESSION: &str = "__Host-cc_session";
pub const SIGN_IN: &str = "__Host-cc_signin";
/// How long the user has to answer GitHub.
pub const SIGN_IN_LIFETIME: Duration = Duration::from_secs(10 * 60);

/// The value of a cookie of the request. The first one wins when a name
/// comes twice. Read as bytes: another cookie of the domain holding UTF-8
/// must not hide ours.
pub fn read<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(COOKIE)
        .iter()
        .flat_map(|value| value.as_bytes().split(|&byte| byte == b';'))
        .filter_map(|pair| {
            let pair = pair.trim_ascii();
            let equals = pair.iter().position(|&byte| byte == b'=')?;
            Some((&pair[..equals], &pair[equals + 1..]))
        })
        .find(|(key, _)| *key == name.as_bytes())
        .and_then(|(_, value)| std::str::from_utf8(value).ok())
}

fn set_cookie(name: &str, value: &str, path: &str, max_age: Duration) -> HeaderValue {
    let cookie = format!(
        "{name}={value}; Max-Age={}; Path={path}; HttpOnly; Secure; SameSite=Lax",
        max_age.as_secs()
    );
    // Names, paths and values are all base64 or ASCII written here.
    let mut value = HeaderValue::try_from(cookie).unwrap_or(HeaderValue::from_static(""));
    value.set_sensitive(true);
    value
}

pub fn session(token: &RandomToken) -> HeaderValue {
    set_cookie(SESSION, token.as_str(), "/", SESSION_LIFETIME)
}

pub fn clear_session() -> HeaderValue {
    set_cookie(SESSION, "", "/", Duration::ZERO)
}

pub fn sign_in(attempt: &SignInAttempt) -> HeaderValue {
    set_cookie(SIGN_IN, &attempt.encode(), "/", SIGN_IN_LIFETIME)
}

pub fn clear_sign_in() -> HeaderValue {
    set_cookie(SIGN_IN, "", "/", Duration::ZERO)
}

/// What the sign-in cookie carries across the trip to GitHub.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignInAttempt {
    /// Must come back from GitHub unchanged: the answer belongs to this
    /// browser's request.
    pub state: RandomToken,
    /// Proves to GitHub that the code is exchanged by whoever asked for it.
    pub verifier: RandomToken,
    /// Seconds since the Unix epoch, checked as well as the cookie's own end.
    pub started_at: u64,
    pub return_to: ReturnTo,
}

impl SignInAttempt {
    /// `state.verifier.started_at.return_to`, the path in base64 so it holds
    /// no character a cookie refuses.
    fn encode(&self) -> String {
        format!(
            "{}.{}.{}.{}",
            self.state.as_str(),
            self.verifier.as_str(),
            self.started_at,
            URL_SAFE_NO_PAD.encode(self.return_to.as_str())
        )
    }

    pub fn decode(value: &str) -> Option<Self> {
        let mut parts = value.split('.');
        let state = RandomToken::parse(parts.next()?)?;
        let verifier = RandomToken::parse(parts.next()?)?;
        let started_at = parts.next()?.parse().ok()?;
        let path = String::from_utf8(URL_SAFE_NO_PAD.decode(parts.next()?).ok()?).ok()?;
        if parts.next().is_some() {
            return None;
        }
        Some(Self {
            state,
            verifier,
            started_at,
            return_to: ReturnTo::parse(Some(&path)),
        })
    }

    /// Started more than [`SIGN_IN_LIFETIME`] before `now`, or in the future.
    pub fn is_expired(&self, now: u64) -> bool {
        now < self.started_at || now - self.started_at > SIGN_IN_LIFETIME.as_secs()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(cookies: &[&str]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for cookie in cookies {
            headers.append(COOKIE, cookie.parse().unwrap());
        }
        headers
    }

    #[test]
    fn cookies_are_read_from_every_cookie_header() {
        let headers = headers(&["a=1; b=2", "c=3;d=", "a=4"]);
        assert_eq!(read(&headers, "a"), Some("1"));
        assert_eq!(read(&headers, "b"), Some("2"));
        assert_eq!(read(&headers, "c"), Some("3"));
        assert_eq!(read(&headers, "d"), Some(""));
        assert_eq!(read(&headers, "e"), None);
        assert_eq!(read(&HeaderMap::new(), "a"), None);
    }

    #[test]
    fn a_cookie_in_utf8_does_not_hide_the_others() {
        let mut headers = HeaderMap::new();
        let value = HeaderValue::from_bytes("theme=caf\u{e9}; a=1".as_bytes()).unwrap();
        headers.append(COOKIE, value);
        assert_eq!(read(&headers, "a"), Some("1"));
        assert_eq!(read(&headers, "theme"), Some("caf\u{e9}"));
    }

    #[test]
    fn cookies_are_http_only_secure_and_lax() {
        let token = RandomToken::generate().unwrap();
        let cookie = session(&token);
        assert_eq!(
            cookie.to_str().unwrap(),
            format!(
                "__Host-cc_session={}; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax",
                token.as_str()
            )
        );
        assert!(cookie.is_sensitive());
        assert_eq!(
            clear_sign_in().to_str().unwrap(),
            "__Host-cc_signin=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax"
        );
    }

    fn attempt(path: &str) -> SignInAttempt {
        SignInAttempt {
            state: RandomToken::generate().unwrap(),
            verifier: RandomToken::generate().unwrap(),
            started_at: 1_700_000_000,
            return_to: ReturnTo::parse(Some(path)),
        }
    }

    #[test]
    fn an_attempt_reads_back_from_its_cookie() {
        let attempt = attempt("/acme/harbor?x=1;y#f");
        let encoded = attempt.encode();
        assert!(
            encoded
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
        );
        assert_eq!(SignInAttempt::decode(&encoded), Some(attempt));
    }

    #[test]
    fn a_tampered_attempt_is_refused_or_sent_home() {
        let encoded = attempt("/").encode();
        assert_eq!(SignInAttempt::decode(""), None);
        assert_eq!(SignInAttempt::decode(&format!("{encoded}.x")), None);
        assert_eq!(SignInAttempt::decode(&encoded[1..]), None);
        let (head, _) = encoded.rsplit_once('.').unwrap();
        let hostile = format!("{head}.{}", URL_SAFE_NO_PAD.encode("//evil.example"));
        let decoded = SignInAttempt::decode(&hostile).unwrap();
        assert_eq!(decoded.return_to, ReturnTo::home());
    }

    #[test]
    fn an_attempt_lasts_ten_minutes() {
        let attempt = attempt("/");
        let start = attempt.started_at;
        assert!(!attempt.is_expired(start));
        assert!(!attempt.is_expired(start + 600));
        assert!(attempt.is_expired(start + 601));
        assert!(attempt.is_expired(start - 1));
    }
}
