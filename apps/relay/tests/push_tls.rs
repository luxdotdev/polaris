//! The TLS the push client offers the push service (README.md: Push). It is here and not in
//! `src`, whose code never names a cipher (contract/relay.test.ts).

use polaris_relay::config::PushConfig;
use polaris_relay::push::PushClient;
use polaris_relay::wire::WakeOutcome;
use tokio::io::AsyncReadExt;

/// The extension `wanted` in a TLS record holding a ClientHello (RFC 8446, 4.1.2).
fn client_hello_extension(record: &[u8], wanted: u16) -> Option<&[u8]> {
    let u16_at = |at: usize| Some(u16::from_be_bytes(record.get(at..at + 2)?.try_into().ok()?));
    // Record and handshake headers, version and random; then three length-prefixed lists.
    let mut at = 5 + 4 + 2 + 32;
    at += 1 + usize::from(*record.get(at)?);
    at += 2 + usize::from(u16_at(at)?);
    at += 1 + usize::from(*record.get(at)?);
    at += 2;

    loop {
        let (kind, len) = (u16_at(at)?, usize::from(u16_at(at + 2)?));

        if kind == wanted {
            return record.get(at + 4..at + 4 + len);
        }

        at += 4 + len;
    }
}

#[tokio::test]
async fn the_push_service_is_offered_the_hybrid_group_first_with_a_key_for_it() {
    const SUPPORTED_GROUPS: u16 = 10;
    const KEY_SHARE: u16 = 51;
    const X25519MLKEM768: [u8; 2] = [0x11, 0xec];

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("https://{}/api/push", listener.local_addr().unwrap());
    let config = PushConfig { url: url.parse().unwrap(), secret: "s".to_owned() };
    let client = PushClient::new(&config).unwrap();

    // The service reads the ClientHello and hangs up.
    let hello = async {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut record = vec![0; 5];
        stream.read_exact(&mut record).await.unwrap();
        let len = usize::from(u16::from_be_bytes([record[3], record[4]]));
        record.resize(5 + len, 0);
        stream.read_exact(&mut record[5..]).await.unwrap();

        record
    };

    let (outcome, hello) = tokio::join!(client.deliver("{}".to_owned(), 0), hello);
    let groups = client_hello_extension(&hello, SUPPORTED_GROUPS).unwrap();
    let shares = client_hello_extension(&hello, KEY_SHARE).unwrap();

    assert_eq!(outcome, WakeOutcome::Unavailable);
    // Each list follows its two-byte length.
    assert_eq!((&groups[2..4], &shares[2..4]), (&X25519MLKEM768[..], &X25519MLKEM768[..]));
}
