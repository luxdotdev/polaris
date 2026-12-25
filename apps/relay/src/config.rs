//! The relay's settings, from the environment (apps/relay/README.md: Limits). The same
//! variables, defaults and refusals as the TypeScript relay's `config.ts`.

use std::fmt::Display;
use std::num::NonZeroU32;
use std::str::FromStr;

use crate::limits::GateLimits;
use crate::wire;

#[derive(Clone, Debug)]
pub struct PushConfig {
    /// The push service's full URL, e.g. `https://polaris.lux.dev/api/push`.
    pub url: reqwest::Url,
    pub secret: String,
}

#[derive(Clone, Debug)]
pub struct Config {
    pub port: u16,
    pub hostname: String,
    /// Read the client's address from `client_ip_header`, which the proxy in front sets.
    pub trust_proxy: bool,
    /// The header, lowercase, whose last hop is the client's address behind a trusted proxy.
    pub client_ip_header: String,
    pub gate: GateLimits,
    /// The origins parties dial this relay at; with any, it asks for proofs bound to them.
    pub origins: Vec<String>,
    /// Take a proof that names no relay, as parties older than bound proofs make it.
    pub unbound_proofs: bool,
    pub max_peers: usize,
    pub messages_per_second: u32,
    pub bytes_per_second: u32,
    pub auth_timeout_ms: u64,
    /// How long a socket may take from its accept to its upgrade, plain requests included.
    pub handshake_timeout_ms: u64,
    /// Seconds without traffic (pongs count) before a socket is closed.
    pub idle_timeout_seconds: u64,
    /// Bytes queued to a slow receiver before the relay closes it.
    pub backpressure_limit_bytes: usize,
    /// The push service and its shared secret; without both the relay forwards no wakes.
    pub push: Option<PushConfig>,
    pub wakes_per_minute: f64,
    pub wake_burst: f64,
    /// Wakes waiting on the push service at once, across all hosts.
    pub max_wakes_in_flight: usize,
    pub max_live_activities: usize,
    /// Routine Live Activity updates one host may cause, across its activities.
    pub live_updates_per_minute: f64,
    pub live_update_burst: f64,
    /// How long a host's socket may be gone before its Live Activity slices leave.
    pub live_host_gone_ms: u64,
    /// Threads that serve sockets; one per core, up to eight, when unset.
    pub workers: Option<usize>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            port: 8080,
            hostname: "0.0.0.0".into(),
            trust_proxy: false,
            client_ip_header: "x-real-ip".into(),
            gate: GateLimits {
                max_connections: 10_000,
                max_connections_per_ip: 32,
                connects_per_second_per_ip: 1.0,
                connect_burst_per_ip: 20.0,
                gateway_keys: Vec::new(),
                max_connections_per_gateway: 1_024,
            },
            origins: Vec::new(),
            unbound_proofs: true,
            max_peers: 64,
            messages_per_second: 500,
            bytes_per_second: 8 * 1024 * 1024,
            auth_timeout_ms: 10_000,
            handshake_timeout_ms: 30_000,
            idle_timeout_seconds: 60,
            backpressure_limit_bytes: 16 * 1024 * 1024,
            push: None,
            wakes_per_minute: 60.0,
            wake_burst: 20.0,
            max_wakes_in_flight: 256,
            max_live_activities: 10_000,
            live_updates_per_minute: 120.0,
            live_update_burst: 30.0,
            live_host_gone_ms: 120_000,
            workers: None,
        }
    }
}

impl Config {
    /// The header the client's address is read from, or none when the proxy is not trusted.
    pub fn client_ip_header(&self) -> Option<&str> {
        self.trust_proxy.then_some(self.client_ip_header.as_str())
    }
}

/// Whether `name` is an HTTP field name (RFC 9110's token).
fn is_header_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte))
}

/// Parses comma-separated `ed25519:<base64url>` public keys; blanks between commas are skipped.
fn gateway_keys(list: &str) -> Result<Vec<[u8; 32]>, String> {
    list.split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(|item| {
            wire::parse_gateway_key(item)
                .filter(|key| ed25519_dalek::VerifyingKey::from_bytes(key).is_ok())
                .ok_or_else(|| format!("{item:?} is not an ed25519:<base64url> public key"))
        })
        .collect()
}

/// Parses comma-separated relay origins into the form parties sign: `wss://host[:port]`.
fn origins(list: &str) -> Result<Vec<String>, String> {
    list.split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(|item| {
            reqwest::Url::parse(item)
                .ok()
                .filter(|url| matches!(url.scheme(), "wss" | "ws"))
                .filter(|url| {
                    url.path() == "/" && url.query().is_none() && url.fragment().is_none()
                })
                .filter(|url| url.username().is_empty() && url.password().is_none())
                .map(|url| url.origin().ascii_serialization())
                .ok_or_else(|| format!("{item:?} is not an origin such as wss://relay.example.com"))
        })
        .collect()
}

/// Reads variables; an empty value counts as unset, as it does for the TypeScript relay.
pub struct Env<F: Fn(&str) -> Option<String>>(pub F);

impl<F: Fn(&str) -> Option<String>> Env<F> {
    fn get(&self, name: &str) -> Option<String> {
        (self.0)(name).filter(|value| !value.is_empty())
    }

    fn parsed<T: FromStr>(&self, name: &str, fallback: T) -> Result<T, String>
    where
        T::Err: Display,
    {
        match self.get(name) {
            Some(value) => value.trim().parse().map_err(|error| format!("{name}: {error}")),
            None => Ok(fallback),
        }
    }

    /// A whole number from 1: an update over a budget of none would wait forever.
    fn at_least_one(&self, name: &str, fallback: f64) -> Result<f64, String> {
        match self.get(name) {
            Some(value) => value
                .trim()
                .parse::<NonZeroU32>()
                .map(|value| f64::from(value.get()))
                .map_err(|error| format!("{name}: {error}")),
            None => Ok(fallback),
        }
    }

    fn boolean(&self, name: &str, fallback: bool) -> Result<bool, String> {
        match self.get(name).as_deref() {
            None => Ok(fallback),
            Some("true" | "yes" | "on" | "1" | "y") => Ok(true),
            Some("false" | "no" | "off" | "0" | "n") => Ok(false),
            Some(other) => Err(format!("{name}: expected a boolean, got {other:?}")),
        }
    }

    /// Both variables or neither: a URL without its secret, or the reverse, is a mistake.
    fn push(&self) -> Result<Option<PushConfig>, String> {
        let url = self.get("POLARIS_RELAY_PUSH_URL");
        let secret = self.get("POLARIS_RELAY_PUSH_SECRET");

        match (url, secret) {
            (None, None) => Ok(None),
            (Some(url), Some(secret)) => {
                let url = reqwest::Url::parse(&url)
                    .map_err(|error| format!("POLARIS_RELAY_PUSH_URL: {error}"))?;

                Ok(Some(PushConfig { url, secret }))
            }
            _ => {
                Err("Set both POLARIS_RELAY_PUSH_URL and POLARIS_RELAY_PUSH_SECRET, or neither"
                    .into())
            }
        }
    }

    /// `take` or `refuse`. Refusing needs origins: with none, no party can make a bound proof.
    fn unbound_proofs(&self, origins: &[String]) -> Result<bool, String> {
        match self.get("POLARIS_RELAY_UNBOUND_PROOFS").as_deref().map(str::trim) {
            None | Some("take") => Ok(true),
            Some("refuse") if origins.is_empty() => {
                Err("POLARIS_RELAY_UNBOUND_PROOFS: refuse needs POLARIS_RELAY_ORIGINS".into())
            }
            Some("refuse") => Ok(false),
            Some(other) => {
                Err(format!("POLARIS_RELAY_UNBOUND_PROOFS: expected take or refuse, got {other:?}"))
            }
        }
    }

    fn client_ip_header(&self, fallback: String) -> Result<String, String> {
        match self.get("POLARIS_RELAY_CLIENT_IP_HEADER") {
            None => Ok(fallback),
            Some(name) if is_header_name(name.trim()) => Ok(name.trim().to_ascii_lowercase()),
            Some(other) => Err(format!(
                "POLARIS_RELAY_CLIENT_IP_HEADER: expected a header name, got {other:?}"
            )),
        }
    }

    pub fn config(&self) -> Result<Config, String> {
        let d = Config::default();

        let origins = self
            .get("POLARIS_RELAY_ORIGINS")
            .map(|list| origins(&list))
            .transpose()
            .map_err(|error| format!("POLARIS_RELAY_ORIGINS: {error}"))?
            .unwrap_or(d.origins);

        Ok(Config {
            port: self.parsed("PORT", d.port)?,
            hostname: self.get("POLARIS_RELAY_HOSTNAME").unwrap_or(d.hostname),
            trust_proxy: self.boolean("POLARIS_RELAY_TRUST_PROXY", d.trust_proxy)?,
            client_ip_header: self.client_ip_header(d.client_ip_header)?,
            gate: GateLimits {
                max_connections: self
                    .parsed("POLARIS_RELAY_MAX_CONNECTIONS", d.gate.max_connections)?,
                max_connections_per_ip: self.parsed(
                    "POLARIS_RELAY_MAX_CONNECTIONS_PER_IP",
                    d.gate.max_connections_per_ip,
                )?,
                connects_per_second_per_ip: f64::from(
                    self.parsed::<u32>("POLARIS_RELAY_CONNECTS_PER_SECOND_PER_IP", 1)?,
                ),
                connect_burst_per_ip: f64::from(
                    self.parsed::<u32>("POLARIS_RELAY_CONNECT_BURST_PER_IP", 20)?,
                ),
                gateway_keys: self
                    .get("POLARIS_RELAY_GATEWAY_KEYS")
                    .map(|list| gateway_keys(&list))
                    .transpose()
                    .map_err(|error| format!("POLARIS_RELAY_GATEWAY_KEYS: {error}"))?
                    .unwrap_or(d.gate.gateway_keys),
                max_connections_per_gateway: self.parsed(
                    "POLARIS_RELAY_MAX_CONNECTIONS_PER_GATEWAY",
                    d.gate.max_connections_per_gateway,
                )?,
            },
            unbound_proofs: self.unbound_proofs(&origins)?,
            origins,
            max_peers: self.parsed("POLARIS_RELAY_MAX_PEERS", d.max_peers)?,
            messages_per_second: self
                .parsed("POLARIS_RELAY_MESSAGES_PER_SECOND", d.messages_per_second)?,
            bytes_per_second: self.parsed("POLARIS_RELAY_BYTES_PER_SECOND", d.bytes_per_second)?,
            auth_timeout_ms: self.parsed("POLARIS_RELAY_AUTH_TIMEOUT_MS", d.auth_timeout_ms)?,
            handshake_timeout_ms: self
                .parsed("POLARIS_RELAY_HANDSHAKE_TIMEOUT_MS", d.handshake_timeout_ms)?,
            idle_timeout_seconds: self
                .parsed("POLARIS_RELAY_IDLE_TIMEOUT_SECONDS", d.idle_timeout_seconds)?,
            backpressure_limit_bytes: self
                .parsed("POLARIS_RELAY_BACKPRESSURE_LIMIT_BYTES", d.backpressure_limit_bytes)?,
            push: self.push()?,
            wakes_per_minute: f64::from(self.parsed::<u32>("POLARIS_RELAY_WAKES_PER_MINUTE", 60)?),
            wake_burst: f64::from(self.parsed::<u32>("POLARIS_RELAY_WAKE_BURST", 20)?),
            max_wakes_in_flight: self
                .parsed("POLARIS_RELAY_MAX_WAKES_IN_FLIGHT", d.max_wakes_in_flight)?,
            max_live_activities: self
                .parsed("POLARIS_RELAY_MAX_LIVE_ACTIVITIES", d.max_live_activities)?,
            live_updates_per_minute: self
                .at_least_one("POLARIS_RELAY_LIVE_UPDATES_PER_MINUTE", d.live_updates_per_minute)?,
            live_update_burst: self
                .at_least_one("POLARIS_RELAY_LIVE_UPDATE_BURST", d.live_update_burst)?,
            live_host_gone_ms: self
                .parsed("POLARIS_RELAY_LIVE_HOST_GONE_MS", d.live_host_gone_ms)?,
            workers: self.get("POLARIS_RELAY_WORKERS").map(|v| v.parse()).transpose().map_err(
                |error: std::num::ParseIntError| format!("POLARIS_RELAY_WORKERS: {error}"),
            )?,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn config(pairs: &[(&str, &str)]) -> Result<Config, String> {
        let vars: HashMap<String, String> =
            pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();

        Env(move |name: &str| vars.get(name).cloned()).config()
    }

    #[test]
    fn an_empty_environment_gives_the_documented_defaults() {
        let c = config(&[]).unwrap();

        assert_eq!((c.port, c.hostname.as_str(), c.trust_proxy), (8080, "0.0.0.0", false));
        assert_eq!((c.gate.max_connections, c.gate.max_connections_per_ip), (10_000, 32));
        assert_eq!((c.gate.gateway_keys.len(), c.gate.max_connections_per_gateway), (0, 1_024));
        assert_eq!((c.max_peers, c.messages_per_second, c.bytes_per_second), (64, 500, 8_388_608));
        assert_eq!((c.auth_timeout_ms, c.idle_timeout_seconds), (10_000, 60));
        assert_eq!(c.handshake_timeout_ms, 30_000);
        assert_eq!(c.backpressure_limit_bytes, 16 * 1024 * 1024);
        assert!(c.push.is_none());
        // Railway's edge sets X-Real-IP; it is only read once the proxy is trusted.
        assert_eq!((c.client_ip_header.as_str(), c.client_ip_header()), ("x-real-ip", None));
    }

    #[test]
    fn variables_override_defaults_and_empty_ones_count_as_unset() {
        let c = config(&[
            ("PORT", "9000"),
            ("POLARIS_RELAY_TRUST_PROXY", "yes"),
            ("POLARIS_RELAY_MAX_PEERS", "4"),
            ("POLARIS_RELAY_HOSTNAME", ""),
            ("POLARIS_RELAY_CLIENT_IP_HEADER", " X-Forwarded-For "),
        ])
        .unwrap();

        assert_eq!(c.client_ip_header(), Some("x-forwarded-for"));

        assert_eq!(
            (c.port, c.trust_proxy, c.max_peers, c.hostname.as_str()),
            (9000, true, 4, "0.0.0.0")
        );
    }

    #[test]
    fn a_value_that_is_not_what_its_variable_holds_stops_the_relay() {
        assert!(config(&[("POLARIS_RELAY_MAX_PEERS", "many")]).is_err());
        assert!(config(&[("POLARIS_RELAY_TRUST_PROXY", "maybe")]).is_err());
        assert!(config(&[("POLARIS_RELAY_CLIENT_IP_HEADER", "X-Real-IP: 1")]).is_err());
        assert!(config(&[("PORT", "70000")]).is_err());
        assert!(config(&[("POLARIS_RELAY_LIVE_UPDATES_PER_MINUTE", "0")]).is_err());
        assert!(config(&[("POLARIS_RELAY_LIVE_UPDATE_BURST", "0")]).is_err());
        assert!(config(&[("POLARIS_RELAY_GATEWAY_KEYS", "203.0.113.7")]).is_err());
        // A key without its algorithm, or with one the relay doesn't know, stops it too.
        let bare = wire::to_base64url(&[7; 32]);
        assert!(config(&[("POLARIS_RELAY_GATEWAY_KEYS", &bare)]).is_err());
        assert!(config(&[("POLARIS_RELAY_GATEWAY_KEYS", &format!("ml-dsa-65:{bare}"))]).is_err());
        // 32 bytes, but not a point on the curve.
        let mut not_a_point = [0u8; 32];
        not_a_point[0] = 2;
        let not_a_point = format!("ed25519:{}", wire::to_base64url(&not_a_point));
        assert!(config(&[("POLARIS_RELAY_GATEWAY_KEYS", &not_a_point)]).is_err());
    }

    #[test]
    fn gateway_keys_and_their_cap_come_from_the_environment() {
        let key = |seed: u8| ed25519_dalek::SigningKey::from_bytes(&[seed; 32]).verifying_key();
        let list = format!(
            " ed25519:{}, ,ed25519:{}",
            wire::to_base64url(key(1).as_bytes()),
            wire::to_base64url(key(2).as_bytes())
        );
        let c = config(&[
            ("POLARIS_RELAY_GATEWAY_KEYS", &list),
            ("POLARIS_RELAY_MAX_CONNECTIONS_PER_GATEWAY", "4096"),
        ])
        .unwrap();

        assert_eq!(c.gate.gateway_keys, [*key(1).as_bytes(), *key(2).as_bytes()]);
        assert_eq!(c.gate.max_connections_per_gateway, 4096);
    }

    #[test]
    fn unbound_proofs_are_taken_unless_refused_and_refusing_needs_origins() {
        let taken = |pairs: &[(&str, &str)]| config(pairs).map(|c| c.unbound_proofs);
        let origins = ("POLARIS_RELAY_ORIGINS", "wss://relay.example.com");

        assert_eq!(taken(&[]), Ok(true));
        assert_eq!(taken(&[origins]), Ok(true));
        assert_eq!(taken(&[origins, ("POLARIS_RELAY_UNBOUND_PROOFS", "take")]), Ok(true));
        assert_eq!(taken(&[origins, ("POLARIS_RELAY_UNBOUND_PROOFS", "refuse")]), Ok(false));
        assert!(taken(&[("POLARIS_RELAY_UNBOUND_PROOFS", "refuse")]).is_err());
        assert!(taken(&[origins, ("POLARIS_RELAY_UNBOUND_PROOFS", "false")]).is_err());
    }

    #[test]
    fn origins_are_kept_as_parties_sign_them_and_anything_else_stops_the_relay() {
        let listed = |list: &str| config(&[("POLARIS_RELAY_ORIGINS", list)]).map(|c| c.origins);

        assert_eq!(listed("").unwrap(), Vec::<String>::new());
        assert_eq!(
            listed(" WSS://Relay.Example.com:443/, ,ws://127.0.0.1:8080").unwrap(),
            ["wss://relay.example.com", "ws://127.0.0.1:8080"]
        );

        for bad in [
            "relay.example.com",
            "https://relay.example.com",
            "wss://relay.example.com/v1",
            "wss://relay.example.com?a=b",
            "wss://user@relay.example.com",
        ] {
            assert!(listed(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_push_service_needs_both_its_url_and_its_secret() {
        let url = ("POLARIS_RELAY_PUSH_URL", "https://polaris.lux.dev/api/push");
        let secret = ("POLARIS_RELAY_PUSH_SECRET", "s3cret");

        assert!(config(&[url]).unwrap_err().contains("or neither"));
        assert!(config(&[secret]).unwrap_err().contains("or neither"));
        assert!(config(&[("POLARIS_RELAY_PUSH_URL", "not a url"), secret]).is_err());
        let push = config(&[url, secret]).unwrap().push.unwrap();
        assert_eq!((push.url.path(), push.secret.as_str()), ("/api/push", "s3cret"));
    }
}
