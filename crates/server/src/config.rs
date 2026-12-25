//! Configuration read from the environment and validated at startup.
//!
//! Error messages name the variable but never echo its value, so a
//! misconfigured secret cannot leak into the logs.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;

use axum::http::HeaderName;
use reqwest::Url;

use crate::auth::oauth::GithubApp;
use crate::github::Token;
use crate::rate_limit::ClientIp;

const DEFAULT_PORT: u16 = 8080;
const DEFAULT_PUBLIC_URL: &str = "http://localhost:8080";
const DEFAULT_WEB_DIR: &str = "web/dist";

#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub addr: SocketAddr,
    pub log_format: LogFormat,
    pub web_dir: PathBuf,
    /// Raises GitHub's limits; anonymous without it.
    pub github_token: Option<Token>,
    /// `scheme://host[:port]` the browser sees, from `PUBLIC_URL`.
    pub public_origin: String,
    /// Nobody can sign in without it.
    pub github_app: Option<GithubApp>,
    /// Where rate limits read the client's address, from `CLIENT_IP_HEADER`.
    pub client_ip: ClientIp,
    /// GitHub's numeric ids of the administrators, from `ADMIN_GITHUB_IDS`:
    /// a login can be renamed, then taken by someone else. Nobody without it.
    pub admin_github_ids: Vec<i64>,
    /// Size in bytes of the volume the database is on, from
    /// `DATABASE_VOLUME_GB`: the database cannot tell. Unknown without it.
    pub database_volume: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogFormat {
    Text,
    Json,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ConfigError {
    #[error("missing required environment variable {0}")]
    Missing(&'static str),
    #[error("invalid environment variable {name}: expected {expected}")]
    Invalid {
        name: &'static str,
        expected: &'static str,
    },
}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    /// Builds the configuration from any variable source, so tests do not
    /// have to mutate the process environment.
    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let var = |name: &str| lookup(name).filter(|value| !value.is_empty());

        let database_url = var("DATABASE_URL").ok_or(ConfigError::Missing("DATABASE_URL"))?;

        let host = match var("HOST") {
            Some(value) => value.parse().map_err(|_| ConfigError::Invalid {
                name: "HOST",
                expected: "an IP address",
            })?,
            None => IpAddr::V4(Ipv4Addr::LOCALHOST),
        };

        let port = match var("PORT") {
            Some(value) => value.parse().map_err(|_| ConfigError::Invalid {
                name: "PORT",
                expected: "a port number",
            })?,
            None => DEFAULT_PORT,
        };

        let log_format = match var("LOG_FORMAT").as_deref() {
            None | Some("text") => LogFormat::Text,
            Some("json") => LogFormat::Json,
            Some(_) => {
                return Err(ConfigError::Invalid {
                    name: "LOG_FORMAT",
                    expected: "text or json",
                });
            }
        };

        let web_dir = var("WEB_DIR").map_or_else(|| PathBuf::from(DEFAULT_WEB_DIR), PathBuf::from);

        let github_token = var("GITHUB_TOKEN").map(Token::new);

        let public_origin = origin(var("PUBLIC_URL").as_deref().unwrap_or(DEFAULT_PUBLIC_URL))
            .ok_or(ConfigError::Invalid {
                name: "PUBLIC_URL",
                expected: "an http(s) URL without a path, like https://example.com",
            })?;

        // Both or neither: one alone is a mistake, not a choice.
        let github_app = match (var("GITHUB_APP_CLIENT_ID"), var("GITHUB_APP_CLIENT_SECRET")) {
            (Some(client_id), Some(client_secret)) => Some(GithubApp {
                client_id,
                client_secret,
            }),
            (None, None) => None,
            (Some(_), None) => return Err(ConfigError::Missing("GITHUB_APP_CLIENT_SECRET")),
            (None, Some(_)) => return Err(ConfigError::Missing("GITHUB_APP_CLIENT_ID")),
        };

        // A header is trusted only when named: a client can send any header.
        let client_ip = match var("CLIENT_IP_HEADER") {
            Some(name) => {
                ClientIp::Header(HeaderName::from_bytes(name.trim().as_bytes()).map_err(|_| {
                    ConfigError::Invalid {
                        name: "CLIENT_IP_HEADER",
                        expected: "a header name, like X-Real-IP",
                    }
                })?)
            }
            None => ClientIp::Connection,
        };

        let admin_github_ids = match var("ADMIN_GITHUB_IDS") {
            Some(ids) => github_ids(&ids).ok_or(ConfigError::Invalid {
                name: "ADMIN_GITHUB_IDS",
                expected: "GitHub's numeric user ids, separated by commas",
            })?,
            None => Vec::new(),
        };

        let database_volume = match var("DATABASE_VOLUME_GB") {
            Some(size) => Some(volume_bytes(&size).ok_or(ConfigError::Invalid {
                name: "DATABASE_VOLUME_GB",
                expected: "a whole number of gigabytes, like 5",
            })?),
            None => None,
        };

        Ok(Self {
            database_url,
            addr: SocketAddr::new(host, port),
            log_format,
            web_dir,
            github_token,
            public_origin,
            github_app,
            client_ip,
            admin_github_ids,
            database_volume,
        })
    }
}

/// Whole gigabytes, from 1, in bytes.
fn volume_bytes(size: &str) -> Option<u64> {
    let gigabytes: u32 = size.trim().parse().ok()?;
    (gigabytes > 0).then(|| u64::from(gigabytes) * 1024 * 1024 * 1024)
}

/// Positive numbers separated by commas, spaces allowed around them.
fn github_ids(list: &str) -> Option<Vec<i64>> {
    list.split(',')
        .map(|id| {
            let id = id.trim();
            // `parse` would take a sign.
            id.bytes()
                .all(|b| b.is_ascii_digit())
                .then(|| id.parse::<i64>().ok())
                .flatten()
                .filter(|&id| id > 0)
        })
        .collect()
}

/// The origin of an http(s) URL that names nothing more: no path, query,
/// fragment or credentials. The default port is left out, as browsers do
/// in `Origin`.
fn origin(url: &str) -> Option<String> {
    let url = Url::parse(url).ok()?;
    let plain = matches!(url.scheme(), "http" | "https")
        && url.host().is_some()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none();
    plain.then(|| url.origin().ascii_serialization())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lookup<'a>(vars: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |name| {
            vars.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        }
    }

    #[test]
    fn defaults_apply_when_only_the_database_is_set() {
        let config = Config::from_lookup(lookup(&[("DATABASE_URL", "postgres://db")])).unwrap();
        assert_eq!(config.addr, "127.0.0.1:8080".parse().unwrap());
        assert_eq!(config.log_format, LogFormat::Text);
        assert_eq!(config.web_dir, PathBuf::from("web/dist"));
        assert!(config.github_token.is_none());
        assert_eq!(config.public_origin, "http://localhost:8080");
        assert!(config.github_app.is_none());
        assert_eq!(config.client_ip, ClientIp::Connection);
        assert!(config.admin_github_ids.is_empty());
        assert!(config.database_volume.is_none());
    }

    #[test]
    fn admins_are_read_as_github_ids() {
        let admins = |ids| {
            Config::from_lookup(lookup(&[
                ("DATABASE_URL", "postgres://db"),
                ("ADMIN_GITHUB_IDS", ids),
            ]))
            .map(|config| config.admin_github_ids)
        };
        assert_eq!(admins("583231").unwrap(), vec![583_231]);
        assert_eq!(admins(" 1, 42 ,7").unwrap(), vec![1, 42, 7]);
        for wrong in [
            "octocat",
            "1,,2",
            "1,",
            "-3",
            "+3",
            "0",
            "1.5",
            "99999999999999999999",
        ] {
            assert_eq!(
                admins(wrong).unwrap_err(),
                ConfigError::Invalid {
                    name: "ADMIN_GITHUB_IDS",
                    expected: "GitHub's numeric user ids, separated by commas",
                },
                "{wrong}"
            );
        }
    }

    #[test]
    fn the_volume_is_read_in_gigabytes() {
        let volume = |size| {
            Config::from_lookup(lookup(&[
                ("DATABASE_URL", "postgres://db"),
                ("DATABASE_VOLUME_GB", size),
            ]))
            .map(|config| config.database_volume)
        };
        assert_eq!(volume("5").unwrap(), Some(5 * 1024 * 1024 * 1024));
        for wrong in ["0", "-1", "5 GB", "0.5", "99999999999"] {
            assert_eq!(
                volume(wrong).unwrap_err(),
                ConfigError::Invalid {
                    name: "DATABASE_VOLUME_GB",
                    expected: "a whole number of gigabytes, like 5",
                },
                "{wrong}"
            );
        }
    }

    #[test]
    fn the_client_ip_header_is_read_when_named() {
        let client_ip = |name| {
            Config::from_lookup(lookup(&[
                ("DATABASE_URL", "postgres://db"),
                ("CLIENT_IP_HEADER", name),
            ]))
            .map(|config| config.client_ip)
        };
        assert_eq!(
            client_ip("X-Real-IP").unwrap(),
            ClientIp::Header(HeaderName::from_static("x-real-ip"))
        );
        assert_eq!(
            client_ip("not a header").unwrap_err(),
            ConfigError::Invalid {
                name: "CLIENT_IP_HEADER",
                expected: "a header name, like X-Real-IP",
            }
        );
    }

    #[test]
    fn the_public_url_gives_the_origin() {
        let origin = |url| {
            Config::from_lookup(lookup(&[
                ("DATABASE_URL", "postgres://db"),
                ("PUBLIC_URL", url),
            ]))
            .map(|config| config.public_origin)
        };
        assert_eq!(
            origin("https://city.example").unwrap(),
            "https://city.example"
        );
        assert_eq!(
            origin("https://city.example:443/").unwrap(),
            "https://city.example"
        );
        assert_eq!(
            origin("http://localhost:5173").unwrap(),
            "http://localhost:5173"
        );
        for invalid in [
            "city.example",
            "ftp://city.example",
            "https://city.example/app",
            "https://city.example/?x",
            "https://user@city.example",
        ] {
            assert!(
                matches!(
                    origin(invalid),
                    Err(ConfigError::Invalid {
                        name: "PUBLIC_URL",
                        ..
                    })
                ),
                "{invalid}"
            );
        }
    }

    #[test]
    fn the_github_app_needs_both_credentials_and_hides_its_secret() {
        let config = |vars: &[(&str, &str)]| {
            let mut all = vec![("DATABASE_URL", "postgres://db")];
            all.extend_from_slice(vars);
            Config::from_lookup(lookup(&all))
        };
        let app = config(&[
            ("GITHUB_APP_CLIENT_ID", "Iv1.abc"),
            ("GITHUB_APP_CLIENT_SECRET", "app_secret"),
        ])
        .unwrap();
        assert_eq!(app.github_app.as_ref().unwrap().client_id, "Iv1.abc");
        assert!(!format!("{app:?}").contains("app_secret"));
        assert_eq!(
            config(&[("GITHUB_APP_CLIENT_ID", "Iv1.abc")]).unwrap_err(),
            ConfigError::Missing("GITHUB_APP_CLIENT_SECRET")
        );
        assert_eq!(
            config(&[("GITHUB_APP_CLIENT_SECRET", "app_secret")]).unwrap_err(),
            ConfigError::Missing("GITHUB_APP_CLIENT_ID")
        );
    }

    #[test]
    fn the_github_token_is_read_but_never_shown() {
        let config = Config::from_lookup(lookup(&[
            ("DATABASE_URL", "postgres://db"),
            ("GITHUB_TOKEN", "ghp_secret"),
        ]))
        .unwrap();
        assert!(config.github_token.is_some());
        assert!(!format!("{config:?}").contains("ghp_secret"));
    }

    #[test]
    fn a_missing_database_url_is_refused() {
        let error = Config::from_lookup(lookup(&[])).unwrap_err();
        assert_eq!(error, ConfigError::Missing("DATABASE_URL"));
    }

    #[test]
    fn an_empty_variable_counts_as_missing() {
        let error = Config::from_lookup(lookup(&[("DATABASE_URL", "")])).unwrap_err();
        assert_eq!(error, ConfigError::Missing("DATABASE_URL"));
    }

    #[test]
    fn an_invalid_value_is_refused_without_echoing_it() {
        let error = Config::from_lookup(lookup(&[
            ("DATABASE_URL", "postgres://db"),
            ("PORT", "secret-looking-value"),
        ]))
        .unwrap_err();
        assert!(!error.to_string().contains("secret-looking-value"));
        assert_eq!(
            error,
            ConfigError::Invalid {
                name: "PORT",
                expected: "a port number"
            }
        );
    }

    #[test]
    fn overrides_are_read() {
        let config = Config::from_lookup(lookup(&[
            ("DATABASE_URL", "postgres://db"),
            ("HOST", "0.0.0.0"),
            ("PORT", "3000"),
            ("LOG_FORMAT", "json"),
            ("WEB_DIR", "/app/web"),
        ]))
        .unwrap();
        assert_eq!(config.addr, "0.0.0.0:3000".parse().unwrap());
        assert_eq!(config.log_format, LogFormat::Json);
        assert_eq!(config.web_dir, PathBuf::from("/app/web"));
    }
}
