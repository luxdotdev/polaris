//! A relay party for the load generator: proves its key and exchanges data frames
//! (apps/relay/README.md is the contract).

use std::sync::LazyLock;
use std::time::Instant;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use bytes::{BufMut, Bytes, BytesMut};
use ed25519_dalek::{Signer, SigningKey};
use futures_util::{SinkExt, StreamExt};
use sha2::{Digest, Sha256};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::http::Uri;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

pub type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

pub type Failure = Box<dyn std::error::Error + Send + Sync>;

static EPOCH: LazyLock<Instant> = LazyLock::new(Instant::now);

/// Nanoseconds since the load generator started; every latency is a difference of two.
pub fn now_ns() -> u64 {
    EPOCH.elapsed().as_nanos() as u64
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Host,
    Device,
}

impl Role {
    fn name(self) -> &'static str {
        match self {
            Role::Host => "host",
            Role::Device => "device",
        }
    }

    fn byte(self) -> u8 {
        match self {
            Role::Host => 1,
            Role::Device => 2,
        }
    }
}

/// A party's relay identity: an Ed25519 key and the address derived from it.
pub struct Identity {
    key: SigningKey,
    pub address: String,
}

impl Identity {
    pub fn generate() -> Self {
        let key = SigningKey::from_bytes(&rand::random::<[u8; 32]>());
        let digest = Sha256::digest(key.verifying_key().as_bytes());

        Self { key, address: URL_SAFE_NO_PAD.encode(&digest[..16]) }
    }

    /// The `auth` message answering the nonce of the relay dialled at `url`: bound to its
    /// origin when the nonce asks for that, as every party signs (README: Bound proofs).
    fn auth(
        &self,
        nonce: &[u8],
        role: Role,
        url: &str,
        peers: Option<&[String]>,
    ) -> Result<String, Failure> {
        if nonce.len() != NONCE_BYTES {
            return Err("the relay's nonce is not 32 bytes".into());
        }

        let relay = nonce.starts_with(BOUND_NONCE_PREFIX).then(|| origin(url)).transpose()?;

        let mut message = match &relay {
            Some(_) => b"polaris-relay/1 bound-auth\0".to_vec(),
            None => b"polaris-relay/1 auth\0".to_vec(),
        };

        message.extend_from_slice(nonce);
        message.push(role.byte());
        message.extend_from_slice(relay.as_deref().unwrap_or_default().as_bytes());
        let signature = self.key.sign(&message);

        let mut auth = serde_json::json!({
            "t": "auth",
            "role": role.name(),
            "key": URL_SAFE_NO_PAD.encode(self.key.verifying_key().as_bytes()),
            "sig": URL_SAFE_NO_PAD.encode(signature.to_bytes()),
        });

        if let Some(relay) = relay {
            auth["relay"] = serde_json::json!(relay);
        }

        if let Some(peers) = peers {
            auth["peers"] = serde_json::json!(peers);
        }

        Ok(auth.to_string())
    }
}

const NONCE_BYTES: usize = 32;

/// How the nonce of a relay that takes bound proofs starts.
const BOUND_NONCE_PREFIX: &[u8] = b"PLRBIND1";

/// The origin a party dialled: `wss://host[:port]`, lowercase, without the scheme's own port.
fn origin(url: &str) -> Result<String, Failure> {
    let uri: Uri = url.parse()?;
    let scheme = uri.scheme_str().ok_or("the relay's URL has no scheme")?.to_ascii_lowercase();
    let host = uri.host().ok_or("the relay's URL has no host")?.to_ascii_lowercase();
    let default = if scheme == "wss" { 443 } else { 80 };

    Ok(match uri.port_u16().filter(|port| *port != default) {
        Some(port) => format!("{scheme}://{host}:{port}"),
        None => format!("{scheme}://{host}"),
    })
}

/// A well-formed relay address nobody holds the key for.
pub fn random_address() -> String {
    URL_SAFE_NO_PAD.encode(rand::random::<[u8; 16]>())
}

async fn next_control(ws: &mut Ws, kind: &str) -> Result<serde_json::Value, Failure> {
    loop {
        let message = ws.next().await.ok_or("the relay closed the socket")??;

        let Message::Text(text) = message else {
            if let Message::Close(frame) = message {
                return Err(format!("the relay closed the socket: {frame:?}").into());
            }

            continue;
        };

        let value: serde_json::Value = serde_json::from_str(text.as_str())?;

        if value["t"] == kind {
            return Ok(value);
        }
    }
}

/// Opens a socket, proves `identity` as `role` and waits for `ready`.
pub async fn connect(
    url: &str,
    role: Role,
    identity: &Identity,
    peers: Option<&[String]>,
) -> Result<Ws, Failure> {
    let (mut ws, _) = tokio_tungstenite::connect_async_with_config(url, None, true).await?;
    let challenge = next_control(&mut ws, "challenge").await?;
    let nonce = URL_SAFE_NO_PAD.decode(challenge["nonce"].as_str().ok_or("no nonce")?)?;
    ws.send(Message::text(identity.auth(&nonce, role, url, peers)?)).await?;
    next_control(&mut ws, "ready").await?;

    Ok(ws)
}

/// Bytes a data frame spends before the record: version, op, length and a 22-byte address.
pub const FRAME_HEADER_BYTES: usize = 3 + 22;

/// Bytes of a record the load generator fills: send time, class and sequence number.
pub const STAMP_BYTES: usize = 8 + 1 + 4;

/// A forward to `peer` whose record is `size` bytes, stamped with now, `class` and `seq`.
pub fn stamped_frame(peer: &str, size: usize, class: u8, seq: u32) -> Bytes {
    let size = size.max(STAMP_BYTES);
    let mut frame = BytesMut::zeroed(FRAME_HEADER_BYTES + size);
    frame[0] = 1;
    frame[1] = 1;
    frame[2] = peer.len() as u8;
    frame[3..FRAME_HEADER_BYTES].copy_from_slice(peer.as_bytes());
    let mut stamp = &mut frame[FRAME_HEADER_BYTES..FRAME_HEADER_BYTES + STAMP_BYTES];
    stamp.put_u64_le(now_ns());
    stamp.put_u8(class);
    stamp.put_u32_le(seq);

    frame.freeze()
}

/// What a received data frame says about itself.
pub struct Stamp {
    pub sent_ns: u64,
    pub class: u8,
    pub seq: u32,
}

/// Reads the stamp of a frame made by `stamped_frame`; none when it is not one.
pub fn read_stamp(frame: &[u8]) -> Option<Stamp> {
    let record = frame.get(FRAME_HEADER_BYTES..FRAME_HEADER_BYTES + STAMP_BYTES)?;

    Some(Stamp {
        sent_ns: u64::from_le_bytes(record[..8].try_into().ok()?),
        class: record[8],
        seq: u32::from_le_bytes(record[9..13].try_into().ok()?),
    })
}

#[cfg(test)]
mod tests {
    use ed25519_dalek::Verifier;

    use super::*;

    fn nonce(bound: bool) -> Vec<u8> {
        let mut nonce = vec![7; NONCE_BYTES];

        if bound {
            nonce[..BOUND_NONCE_PREFIX.len()].copy_from_slice(BOUND_NONCE_PREFIX);
        }

        nonce
    }

    /// Whether `auth`'s signature is `identity`'s over `message`.
    fn signed(identity: &Identity, auth: &serde_json::Value, message: &[u8]) -> bool {
        let signature = URL_SAFE_NO_PAD.decode(auth["sig"].as_str().unwrap()).unwrap();
        let signature = ed25519_dalek::Signature::from_slice(&signature).unwrap();

        identity.key.verifying_key().verify(message, &signature).is_ok()
    }

    #[test]
    fn a_nonce_that_asks_for_it_is_signed_for_the_relay_dialled_and_no_other() {
        let identity = Identity::generate();
        let nonce = nonce(true);
        let auth = identity.auth(&nonce, Role::Device, "WSS://Relay.Example.com:443/v1", None);
        let auth: serde_json::Value = serde_json::from_str(&auth.unwrap()).unwrap();

        let message = |origin: &str| {
            [b"polaris-relay/1 bound-auth\0".as_slice(), &nonce, &[2], origin.as_bytes()].concat()
        };

        assert_eq!(auth["relay"], "wss://relay.example.com");
        assert!(signed(&identity, &auth, &message("wss://relay.example.com")));
        assert!(!signed(&identity, &auth, &message("wss://relay.example.net")));
    }

    #[test]
    fn a_nonce_that_does_not_ask_is_signed_as_older_relays_take_it() {
        let identity = Identity::generate();
        let nonce = nonce(false);
        let auth = identity.auth(&nonce, Role::Host, "ws://127.0.0.1:8080/v1", None).unwrap();
        let auth: serde_json::Value = serde_json::from_str(&auth).unwrap();

        assert!(auth.get("relay").is_none());
        assert!(signed(
            &identity,
            &auth,
            &[b"polaris-relay/1 auth\0".as_slice(), &nonce, &[1]].concat()
        ));
    }

    #[test]
    fn a_nonce_of_any_other_length_is_not_signed() {
        let identity = Identity::generate();

        for length in [0, 31, 33, 64] {
            assert!(identity.auth(&vec![7; length], Role::Device, "ws://relay/v1", None).is_err());
        }
    }

    #[test]
    fn an_origin_keeps_a_port_that_is_not_the_schemes_own() {
        assert_eq!(origin("ws://127.0.0.1:8080/v1").unwrap(), "ws://127.0.0.1:8080");
        assert_eq!(origin("ws://relay.example.com:80/v1").unwrap(), "ws://relay.example.com");
        assert_eq!(origin("wss://relay.example.com:8443").unwrap(), "wss://relay.example.com:8443");
    }
}
