//! The server side of RFC 6455: the opening handshake's accept key, frame headers, and
//! unmasking in place. No extensions: the relay's payloads are ciphertext, so it never
//! negotiates compression.

use sha1::{Digest, Sha1};

use crate::wire::to_base64;

pub const OP_CONTINUATION: u8 = 0x0;
pub const OP_TEXT: u8 = 0x1;
pub const OP_BINARY: u8 = 0x2;
pub const OP_CLOSE: u8 = 0x8;
pub const OP_PING: u8 = 0x9;
pub const OP_PONG: u8 = 0xA;

/// Standard close codes the relay sends for protocol faults.
pub const CLOSE_PROTOCOL_ERROR: u16 = 1002;
pub const CLOSE_INVALID_DATA: u16 = 1007;
pub const CLOSE_TOO_BIG: u16 = 1009;
/// What a close without a status reads as, and what a dropped connection reads as.
pub const CLOSE_NO_STATUS: u16 = 1005;
pub const CLOSE_ABNORMAL: u16 = 1006;

/// The longest header a client frame has: 2 bytes, an 8-byte length and a 4-byte mask.
pub const MAX_HEAD_BYTES: usize = 14;

/// The longest header a server frame has: 2 bytes and an 8-byte length.
pub const MAX_SERVER_HEAD_BYTES: usize = 10;

/// The `Sec-WebSocket-Accept` value for a client's `Sec-WebSocket-Key`.
pub fn accept_key(key: &[u8]) -> String {
    let mut hash = Sha1::new();
    hash.update(key);
    hash.update(b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11");

    to_base64(&hash.finalize())
}

/// A client frame's header.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Head {
    pub fin: bool,
    pub opcode: u8,
    pub mask: [u8; 4],
    /// Bytes the header itself takes; the payload follows.
    pub head_len: usize,
    pub payload_len: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Parsed {
    /// The header is not all here yet.
    Incomplete,
    Head(Head),
    /// The frame breaks the protocol; the connection ends with 1002.
    Invalid,
    /// The payload is longer than the relay accepts; the connection ends with 1009.
    TooBig,
}

/// Reads one frame header from the start of `bytes`. `max_payload` bounds a single frame.
pub fn parse_head(bytes: &[u8], max_payload: usize) -> Parsed {
    let [first, second, rest @ ..] = bytes else { return Parsed::Incomplete };
    let opcode = first & 0x0F;
    let fin = first & 0x80 != 0;
    let control = opcode >= OP_CLOSE;

    // No extension is negotiated, so reserved bits are a fault; a client always masks.
    if first & 0x70 != 0 || second & 0x80 == 0 || !known(opcode) {
        return Parsed::Invalid;
    }

    let (payload_len, length_bytes) = match second & 0x7F {
        126 => match rest {
            [a, b, ..] => (u64::from(u16::from_be_bytes([*a, *b])), 2),
            _ => return Parsed::Incomplete,
        },
        127 => match rest.first_chunk::<8>() {
            Some(length) => (u64::from_be_bytes(*length), 8),
            None => return Parsed::Incomplete,
        },
        short => (u64::from(short), 0),
    };

    // A control frame is at most 125 bytes and never fragmented.
    if control && (length_bytes != 0 || !fin) {
        return Parsed::Invalid;
    }

    if payload_len > max_payload as u64 {
        return Parsed::TooBig;
    }

    let Some(mask) = rest.get(length_bytes..).and_then(|r| r.first_chunk::<4>()) else {
        return Parsed::Incomplete;
    };

    Parsed::Head(Head {
        fin,
        opcode,
        mask: *mask,
        head_len: 2 + length_bytes + 4,
        payload_len: payload_len as usize,
    })
}

fn known(opcode: u8) -> bool {
    matches!(opcode, OP_CONTINUATION | OP_TEXT | OP_BINARY | OP_CLOSE | OP_PING | OP_PONG)
}

/// Removes a client's mask from `payload` in place, eight bytes at a time.
pub fn unmask(payload: &mut [u8], mask: [u8; 4]) {
    let wide = u64::from_ne_bytes([
        mask[0], mask[1], mask[2], mask[3], mask[0], mask[1], mask[2], mask[3],
    ]);

    let (chunks, rest) = payload.as_chunks_mut::<8>();

    for chunk in chunks {
        *chunk = (u64::from_ne_bytes(*chunk) ^ wide).to_ne_bytes();
    }

    for (index, byte) in rest.iter_mut().enumerate() {
        *byte ^= mask[index & 3];
    }
}

/// Writes the header of a whole, unmasked server frame into `out`; returns its length.
pub fn write_head(opcode: u8, payload_len: usize, out: &mut [u8; MAX_SERVER_HEAD_BYTES]) -> usize {
    out[0] = 0x80 | opcode;

    if payload_len < 126 {
        out[1] = payload_len as u8;

        2
    } else if payload_len <= usize::from(u16::MAX) {
        out[1] = 126;
        out[2..4].copy_from_slice(&(payload_len as u16).to_be_bytes());

        4
    } else {
        out[1] = 127;
        out[2..10].copy_from_slice(&(payload_len as u64).to_be_bytes());

        10
    }
}

/// Appends a whole server frame to `out`.
pub fn push_frame(out: &mut Vec<u8>, opcode: u8, payload: &[u8]) {
    let mut head = [0u8; MAX_SERVER_HEAD_BYTES];
    let head_len = write_head(opcode, payload.len(), &mut head);
    out.extend_from_slice(&head[..head_len]);
    out.extend_from_slice(payload);
}

/// Appends a close frame carrying `code` and `reason`.
pub fn push_close(out: &mut Vec<u8>, code: u16, reason: &str) {
    // A control frame's payload is at most 125 bytes: two for the code, the rest reason.
    let reason = &reason.as_bytes()[..reason.len().min(123)];
    let mut payload = Vec::with_capacity(2 + reason.len());
    payload.extend_from_slice(&code.to_be_bytes());
    payload.extend_from_slice(reason);
    push_frame(out, OP_CLOSE, &payload);
}

/// The status code of a close frame's payload: 1005 when it carries none.
pub fn close_code(payload: &[u8]) -> u16 {
    match payload {
        [a, b, ..] => u16::from_be_bytes([*a, *b]),
        _ => CLOSE_NO_STATUS,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A masked client frame, as a browser or Bun sends it.
    fn client_frame(first: u8, payload: &[u8], mask: [u8; 4]) -> Vec<u8> {
        let mut frame = vec![first];

        match payload.len() {
            n if n < 126 => frame.push(0x80 | n as u8),
            n if n <= 65_535 => {
                frame.push(0x80 | 126);
                frame.extend_from_slice(&(n as u16).to_be_bytes());
            }
            n => {
                frame.push(0x80 | 127);
                frame.extend_from_slice(&(n as u64).to_be_bytes());
            }
        }

        frame.extend_from_slice(&mask);
        frame.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i & 3]));

        frame
    }

    #[test]
    fn the_accept_key_is_rfc_6455_s_example() {
        assert_eq!(accept_key(b"dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    }

    #[test]
    fn frames_of_every_length_form_parse_and_unmask_to_what_was_sent() {
        for size in [0usize, 1, 7, 8, 9, 125, 126, 65_535, 65_536, 65_611] {
            let payload: Vec<u8> = (0..size).map(|i| (i * 7 % 251) as u8).collect();
            let mut frame = client_frame(0x82, &payload, [0x12, 0x34, 0x56, 0x78]);
            let Parsed::Head(head) = parse_head(&frame, 65_611) else {
                panic!("a {size}-byte frame did not parse");
            };

            assert_eq!((head.fin, head.opcode, head.payload_len), (true, OP_BINARY, size));
            assert_eq!(head.head_len + head.payload_len, frame.len());
            unmask(&mut frame[head.head_len..], head.mask);
            assert_eq!(&frame[head.head_len..], &payload[..]);
        }
    }

    #[test]
    fn a_header_cut_anywhere_is_incomplete_not_a_fault() {
        let frame = client_frame(0x82, &[0u8; 70_000], [1, 2, 3, 4]);

        for cut in 0..14 {
            assert_eq!(parse_head(&frame[..cut], 100_000), Parsed::Incomplete, "cut at {cut}");
        }
    }

    #[test]
    fn faults_and_oversize_frames_are_told_apart() {
        let mask = [1, 2, 3, 4];
        // Unmasked, a reserved bit, an unknown opcode, a fragmented ping, a 126-byte ping.
        assert_eq!(parse_head(&[0x82, 0x01, 0x00], 100), Parsed::Invalid);
        assert_eq!(parse_head(&client_frame(0xC2, b"x", mask), 100), Parsed::Invalid);
        assert_eq!(parse_head(&client_frame(0x83, b"x", mask), 100), Parsed::Invalid);
        assert_eq!(parse_head(&client_frame(0x09, b"x", mask), 100), Parsed::Invalid);
        assert_eq!(parse_head(&client_frame(0x89, &[0u8; 126], mask), 1000), Parsed::Invalid);
        assert_eq!(parse_head(&client_frame(0x82, &[0u8; 101], mask), 100), Parsed::TooBig);
    }

    #[test]
    fn server_frames_use_the_shortest_length_form() {
        let mut out = Vec::new();
        push_frame(&mut out, OP_TEXT, b"hi");
        assert_eq!(out, [0x81, 2, b'h', b'i']);

        let mut head = [0u8; MAX_SERVER_HEAD_BYTES];
        assert_eq!(write_head(OP_BINARY, 126, &mut head), 4);
        assert_eq!(head[..4], [0x82, 126, 0, 126]);
        assert_eq!(write_head(OP_BINARY, 65_536, &mut head), 10);
        assert_eq!(head, [0x82, 127, 0, 0, 0, 0, 0, 1, 0, 0]);
    }

    #[test]
    fn a_close_frame_carries_its_code_and_reason() {
        let mut out = Vec::new();
        push_close(&mut out, 4401, "auth-failed");
        assert_eq!(out[..2], [0x88, 13]);
        assert_eq!(close_code(&out[2..]), 4401);
        assert_eq!(&out[4..], b"auth-failed");
        assert_eq!(close_code(&[]), CLOSE_NO_STATUS);
    }
}

#[cfg(test)]
mod prop_tests {
    use tear_pbt::prelude::*;

    use super::*;

    fn encode_masked(fin: bool, opcode: u8, mask: [u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut frame = vec![if fin { 0x80 } else { 0 } | (opcode & 0x0F)];

        match payload.len() {
            n if n < 126 => frame.push(0x80 | n as u8),
            n if n <= 65_535 => {
                frame.push(0x80 | 126);
                frame.extend_from_slice(&(n as u16).to_be_bytes());
            }
            n => {
                frame.push(0x80 | 127);
                frame.extend_from_slice(&(n as u64).to_be_bytes());
            }
        }

        frame.extend_from_slice(&mask);
        frame.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i & 3]));
        frame
    }

    /// Independent RFC 6455 client-frame header oracle.
    fn oracle_parse_head(bytes: &[u8], max_payload: usize) -> Parsed {
        if bytes.len() < 2 {
            return Parsed::Incomplete;
        }
        let b0 = bytes[0];
        let b1 = bytes[1];
        let rsv = b0 & 0x70;
        let fin = (b0 & 0x80) != 0;
        let opcode = b0 & 0x0F;
        let masked = (b1 & 0x80) != 0;
        let known_op = matches!(opcode, 0x0 | 0x1 | 0x2 | 0x8 | 0x9 | 0xA);
        if rsv != 0 || !masked || !known_op {
            return Parsed::Invalid;
        }
        let is_control = opcode >= 0x8;
        let short = b1 & 0x7F;
        let (len, ext): (u64, usize) = match short {
            0..=125 => (u64::from(short), 0),
            126 => {
                if bytes.len() < 4 {
                    return Parsed::Incomplete;
                }
                (u64::from(u16::from_be_bytes([bytes[2], bytes[3]])), 2)
            }
            _ => {
                if bytes.len() < 10 {
                    return Parsed::Incomplete;
                }
                let mut arr = [0u8; 8];
                arr.copy_from_slice(&bytes[2..10]);
                (u64::from_be_bytes(arr), 8)
            }
        };
        if is_control && (ext != 0 || !fin) {
            return Parsed::Invalid;
        }
        if len > max_payload as u64 {
            return Parsed::TooBig;
        }
        let head_len = 2 + ext + 4;
        if bytes.len() < head_len {
            return Parsed::Incomplete;
        }
        let mut mask = [0u8; 4];
        mask.copy_from_slice(&bytes[2 + ext..head_len]);
        Parsed::Head(Head { fin, opcode, mask, head_len, payload_len: len as usize })
    }

    #[tear_pbt::test]
    fn parse_head_never_panics_and_matches_oracle_on_arbitrary_bytes() {
        let raw_bytes = r#gen::bytes_len(0..=20);
        // Also bias toward masked, zero-RSV headers so TooBig and Head paths get heavy coverage.
        let near_valid = r#gen::tuple((
            r#gen::constant_from([
                0x00u8, 0x01, 0x02, 0x80, 0x81, 0x82, 0x88, 0x89, 0x8A, 0x09, 0xC2,
            ]),
            r#gen::constant_from([0x80u8, 0x85, 0xFD, 0xFE, 0xFF, 0x05]),
            r#gen::bytes_len(0..=14),
        ))
        .map(|(b0, b1, mut rest)| {
            let mut v = Vec::with_capacity(2 + rest.len());
            v.push(b0);
            v.push(b1);
            v.append(&mut rest);
            v
        });
        let bytes_gen = r#gen::frequency([(2, raw_bytes), (3, near_valid)]);
        let max_gen = r#gen::frequency([
            (3, r#gen::usize_range(0..=200)),
            (1, r#gen::usize_range(65_530..=65_620)),
        ]);

        property((bytes_gen, max_gen), |cx, (bytes, max_payload)| {
            let got = parse_head(&bytes, max_payload);
            let want = oracle_parse_head(&bytes, max_payload);
            cx.collect(match got {
                Parsed::Incomplete => "incomplete",
                Parsed::Head(_) => "head",
                Parsed::Invalid => "invalid",
                Parsed::TooBig => "too-big",
            });
            prop_assert_eq!(got, want, "parse-head-oracle");
        })
        .runs(200)
        .failure_dir("none")
        .check();
    }

    #[tear_pbt::test]
    fn parse_head_and_unmask_round_trip_valid_frames_and_prefix_cuts() {
        let opcode_gen =
            r#gen::constant_from([OP_CONTINUATION, OP_TEXT, OP_BINARY, OP_CLOSE, OP_PING, OP_PONG]);
        let mask_gen = r#gen::tuple((
            r#gen::u8_range(0..=255),
            r#gen::u8_range(0..=255),
            r#gen::u8_range(0..=255),
            r#gen::u8_range(0..=255),
        ))
        .map(|(a, b, c, d)| [a, b, c, d]);
        let size_gen = r#gen::frequency([
            (5, r#gen::usize_range(0..=32)),
            (2, r#gen::usize_range(124..=130)),
            (1, r#gen::usize_range(65_534..=65_540)),
        ]);

        property(
            (r#gen::bool(), opcode_gen, mask_gen, size_gen),
            |cx, (fin, opcode, mask, size)| {
                let is_control = opcode >= OP_CLOSE;
                let fin = if is_control { true } else { fin };
                let payload_len = if is_control { size.min(125) } else { size };
                let payload: Vec<u8> = (0..payload_len)
                    .map(|i| ((i * 31 + usize::from(mask[i & 3])) & 0xFF) as u8)
                    .collect();
                let mut frame = encode_masked(fin, opcode, mask, &payload);

                let Parsed::Head(head) = parse_head(&frame, 70_000) else {
                    prop_assert!(false, "valid-frame-must-parse");
                    return;
                };

                cx.collect(match head.head_len {
                    6 => "short-head",
                    8 => "u16-head",
                    14 => "u64-head",
                    _ => "other-head",
                });

                prop_assert_eq!(head.fin, fin, "roundtrip-fin");
                prop_assert_eq!(head.opcode, opcode, "roundtrip-opcode");
                prop_assert_eq!(head.mask, mask, "roundtrip-mask");
                prop_assert_eq!(head.payload_len, payload_len, "roundtrip-len");
                prop_assert_eq!(
                    head.head_len + head.payload_len,
                    frame.len(),
                    "roundtrip-total-len"
                );

                for cut in 0..head.head_len {
                    prop_assert_eq!(
                        parse_head(&frame[..cut], 70_000),
                        Parsed::Incomplete,
                        "prefix-cut-incomplete: cut={cut}"
                    );
                }

                unmask(&mut frame[head.head_len..], head.mask);
                prop_assert_eq!(&frame[head.head_len..], &payload[..], "unmask-recovers-payload");
            },
        )
        .failure_dir("none")
        .check();
    }

    #[tear_pbt::test]
    fn unmask_matches_byte_xor_oracle_and_is_an_involution() {
        let mask_gen = r#gen::tuple((
            r#gen::u8_range(0..=255),
            r#gen::u8_range(0..=255),
            r#gen::u8_range(0..=255),
            r#gen::u8_range(0..=255),
        ))
        .map(|(a, b, c, d)| [a, b, c, d]);

        property((r#gen::bytes_len(0..=64), mask_gen), |_cx, (payload, mask)| {
            let expected: Vec<u8> =
                payload.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]).collect();

            let mut buf = payload.clone();
            unmask(&mut buf, mask);
            prop_assert_eq!(&buf, &expected, "unmask-matches-xor-oracle");

            unmask(&mut buf, mask);
            prop_assert_eq!(&buf, &payload, "unmask-is-involution");
        })
        .failure_dir("none")
        .check();
    }

    #[tear_pbt::test]
    fn write_head_uses_minimal_encoding_and_round_trips_through_parse_head() {
        let opcode_gen = r#gen::constant_from([OP_TEXT, OP_BINARY, OP_CLOSE, OP_PING, OP_PONG]);
        let len_gen = r#gen::frequency([
            (3, r#gen::usize_range(0..=130)),
            (2, r#gen::usize_range(65_530..=65_550)),
            (1, r#gen::usize_range(65_551..=100_000)),
        ]);

        property((opcode_gen, len_gen), |cx, (opcode, raw_len)| {
            let len = if opcode >= OP_CLOSE { raw_len.min(125) } else { raw_len };
            let mut head = [0u8; MAX_SERVER_HEAD_BYTES];
            let n = write_head(opcode, len, &mut head);

            let want_n = if len < 126 {
                2
            } else if len <= usize::from(u16::MAX) {
                4
            } else {
                10
            };
            prop_assert_eq!(n, want_n, "write-head-minimal-len");
            prop_assert_eq!(head[0], 0x80 | opcode, "write-head-first-byte");
            prop_assert_eq!(head[1] & 0x80, 0, "write-head-unmasked");

            // Convert server header into a masked client header to round-trip through parse_head.
            let mut client_head = head[..n].to_vec();
            client_head[1] |= 0x80;
            let mask = [0xAA, 0x55, 0x11, 0x22];
            client_head.extend_from_slice(&mask);

            let Parsed::Head(parsed) = parse_head(&client_head, 100_000) else {
                prop_assert!(false, "write-head-parse-roundtrip");
                return;
            };
            prop_assert!(parsed.fin, "write-head-fin");
            prop_assert_eq!(parsed.opcode, opcode, "write-head-opcode");
            prop_assert_eq!(parsed.payload_len, len, "write-head-payload-len");
            prop_assert_eq!(parsed.head_len, n + 4, "write-head-len");
            cx.collect(match n {
                2 => "2b",
                4 => "4b",
                _ => "10b",
            });
        })
        .failure_dir("none")
        .check();
    }
}
