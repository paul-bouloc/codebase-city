//! Random tokens, their hashes, and PKCE.

use std::fmt;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ring::digest::{SHA256, digest};
use ring::rand::{SecureRandom, SystemRandom};

use crate::store::users::TokenHash;

/// 32 random bytes, written in URL-safe base64 (43 characters). Its value
/// never appears in `Debug` output.
#[derive(Clone, PartialEq, Eq)]
pub struct RandomToken(String);

#[derive(Debug, thiserror::Error)]
#[error("the system's random generator failed")]
pub struct RandomFailed;

impl RandomToken {
    pub fn generate() -> Result<Self, RandomFailed> {
        let mut bytes = [0u8; 32];
        SystemRandom::new()
            .fill(&mut bytes)
            .map_err(|_| RandomFailed)?;
        Ok(Self(URL_SAFE_NO_PAD.encode(bytes)))
    }

    /// Reads a token back from a cookie: exactly 43 base64 characters.
    pub fn parse(value: &str) -> Option<Self> {
        let decoded = URL_SAFE_NO_PAD.decode(value).ok()?;
        (decoded.len() == 32).then(|| Self(value.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The SHA-256 of the token's text, which is what the database keeps.
    pub fn hash(&self) -> TokenHash {
        sha256(self.0.as_bytes())
    }

    /// The PKCE challenge of this token used as a verifier (S256).
    pub fn pkce_challenge(&self) -> String {
        URL_SAFE_NO_PAD.encode(sha256(self.0.as_bytes()))
    }

    /// Compares in constant time, so a guessed `state` learns nothing from
    /// how long the comparison took.
    pub fn matches(&self, other: &str) -> bool {
        let (a, b) = (self.0.as_bytes(), other.as_bytes());
        a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
    }
}

impl fmt::Debug for RandomToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("RandomToken(..)")
    }
}

fn sha256(bytes: &[u8]) -> TokenHash {
    let mut hash = [0u8; 32];
    hash.copy_from_slice(digest(&SHA256, bytes).as_ref());
    hash
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_43_url_safe_characters_and_differ() {
        let a = RandomToken::generate().unwrap();
        let b = RandomToken::generate().unwrap();
        assert_eq!(a.as_str().len(), 43);
        assert!(
            a.as_str()
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        );
        assert_ne!(a, b);
        assert_ne!(a.hash(), b.hash());
    }

    #[test]
    fn a_token_reads_back_and_rejects_anything_else() {
        let token = RandomToken::generate().unwrap();
        assert_eq!(RandomToken::parse(token.as_str()), Some(token));
        for invalid in ["", "abc", "a=b", &"A".repeat(44), &"+".repeat(43)] {
            assert_eq!(RandomToken::parse(invalid), None, "{invalid}");
        }
    }

    #[test]
    fn the_pkce_challenge_follows_rfc_7636() {
        // The example of RFC 7636, appendix B.
        let verifier = RandomToken("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk".into());
        assert_eq!(
            verifier.pkce_challenge(),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn tokens_match_only_themselves() {
        let token = RandomToken::generate().unwrap();
        assert!(token.matches(token.as_str()));
        assert!(!token.matches(""));
        assert!(!token.matches(&token.as_str()[1..]));
        let mut other = token.as_str().to_owned();
        other.replace_range(0..1, if other.starts_with('A') { "B" } else { "A" });
        assert!(!token.matches(&other));
    }

    #[test]
    fn the_token_never_shows_in_debug_output() {
        let token = RandomToken::generate().unwrap();
        assert!(!format!("{token:?}").contains(token.as_str()));
    }
}
