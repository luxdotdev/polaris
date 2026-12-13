//! Rust half of the TS↔Rust wire parity check (`apps/relay/contract/wireParity.slow.test.ts`).
//!
//! When `POLARIS_WIRE_PARITY_VECTORS` and `POLARIS_WIRE_PARITY_OUT` are set, evaluates
//! `wire::from_base64url` and `wire::verify_ed25519` on the JSON vectors written by the TS
//! test and writes the results back as JSON. Otherwise runs self-contained edge-case checks.

use std::env;
use std::fs;

use polaris_relay::wire::{from_base64url, verify_ed25519};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ed25519Vector {
    key_hex: String,
    msg_hex: String,
    sig_hex: String,
}

#[derive(Deserialize)]
struct InputBatch {
    #[serde(default)]
    base64url: Vec<String>,
    #[serde(default)]
    ed25519: Vec<Ed25519Vector>,
}

#[derive(Serialize)]
struct OutputBatch {
    base64url: Vec<Option<String>>,
    ed25519: Vec<bool>,
}

fn to_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[usize::from(b >> 4)] as char);
        out.push(HEX[usize::from(b & 0x0F)] as char);
    }
    out
}

fn from_hex(hex: &str) -> Vec<u8> {
    let (chunks, rest) = hex.as_bytes().as_chunks::<2>();
    assert!(rest.is_empty(), "odd hex length");
    chunks
        .iter()
        .map(|pair| {
            let s = std::str::from_utf8(pair).unwrap();
            u8::from_str_radix(s, 16).unwrap()
        })
        .collect()
}

#[test]
fn check_wire_parity_vectors() {
    let (Ok(in_path), Ok(out_path)) =
        (env::var("POLARIS_WIRE_PARITY_VECTORS"), env::var("POLARIS_WIRE_PARITY_OUT"))
    else {
        // Standalone sanity checks when run directly under `cargo test`.
        assert_eq!(from_base64url(""), Some(Vec::new()));
        assert_eq!(from_base64url("AQID"), Some(vec![1, 2, 3]));
        assert_eq!(from_base64url("A"), None);
        assert!(!verify_ed25519(&[0u8; 32], b"msg", &[0u8; 64]));
        return;
    };

    let raw = fs::read_to_string(&in_path).expect("read parity vectors");
    let batch: InputBatch = serde_json::from_str(&raw).expect("parse parity vectors");

    let base64url = batch
        .base64url
        .iter()
        .map(|text| from_base64url(text).map(|bytes| to_hex(&bytes)))
        .collect();

    let ed25519 = batch
        .ed25519
        .iter()
        .map(|v| {
            let key = from_hex(&v.key_hex);
            let msg = from_hex(&v.msg_hex);
            let sig = from_hex(&v.sig_hex);
            verify_ed25519(&key, &msg, &sig)
        })
        .collect();

    let out = serde_json::to_string(&OutputBatch { base64url, ed25519 }).unwrap();
    fs::write(&out_path, out).expect("write parity results");
}
