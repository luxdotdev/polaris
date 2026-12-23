---
status: proposed (ENG-1215)
amends: ADR 0080, ADR 0083
---

# The relay handshake is hybrid: X25519 and ML-KEM-768

## Context

The end-to-end channel between a device and a Daemon is `Noise_IK_25519_ChaChaPoly_BLAKE2b`
(ADR 0080, `apps/relay/README.md`). Its records cross the Polaris Relay and the networks on
both sides of it, so anyone on that path can keep them. X25519 falls to a large quantum
computer: records kept today could then be opened. That is the one place in Polaris where
session content, commands, file contents and secrets a user types travel under a key agreement
an outside party can record (`docs/research/post-quantum-inventory.md`).

Authentication is a different matter: forging a key proof needs the quantum computer at the
time of the handshake, not later. This ADR changes confidentiality only.

## Decision

The handshake becomes Noise IK with the **hfs** modifier (Perrin, "KEM-based Hybrid Forward
Secrecy for Noise", revision 1, unofficial) and ML-KEM-768 (FIPS 203) as the KEM. The device
sends a one-time ML-KEM encapsulation key in its init; the Host encapsulates to it in its
reply; the KEM's shared secret is mixed into Noise's chaining key between the X25519 results.
The transport keys depend on every X25519 result **and** the ML-KEM secret, so a session stays
confidential while either primitive holds. This is the shape of PQXDH and PQ3: a classical
agreement with a KEM secret mixed in, authenticated classically.

### Construction

```
protocol name  Noise_IKhfs_25519+MLKEM768_ChaChaPoly_BLAKE2b      (45 bytes)
prologue       polaris-relay-e2e/3

<- s
...
-> e, es, e1, s, ss        device → Host, record type 1
<- e, ee, ekem1, se        Host → device, record type 2
```

Everything the hfs spec leaves open is fixed here:

- **Hash and KDF** are unchanged: BLAKE2b-512 (`HASHLEN` 64) and Noise's HKDF over
  HMAC-BLAKE2b, as `noise-handshake`'s `symmetric-state` implements them.
- **Start.** `h` = the protocol name followed by 19 zero bytes (it is shorter than `HASHLEN`);
  `ck = h`; `MixHash(prologue)`; `MixHash(rs)`, the Host's static key (the pre-message).
- **`e1`.** The sender makes an ML-KEM-768 key pair with `ML-KEM.KeyGen_internal(d, z)` from 64
  fresh random bytes `d ‖ z`, and writes `EncryptAndHash(ek)`.
- **`ekem1`.** The sender runs `ML-KEM.Encaps_internal(ek, m)` with 32 fresh random bytes `m`,
  writes `EncryptAndHash(ct)`, then calls `MixKey(K)` with the 32-byte shared secret. The
  receiver decrypts `ct`, runs `ML-KEM.Decaps(dk, ct)` and calls `MixKey(K)`.
- **`MixKey(ikm)`** is Noise's for every token: `(ck, k) = HKDF(ck, ikm)`, `k` truncated to 32
  bytes, nonce reset to 0. The KEM secret gets no label and no separate combiner: its place in
  the chain is fixed by the pattern, and `h` already holds `ek` and `ct` (as ciphertexts).
- **Split** and the key directions are as in `/2`: the first key encrypts device → Host.
  `handshakeHash` is `h` after the reply, still 64 bytes, and now covers `ek` and `ct`.

Order of work, with the nonce of each AEAD call under the current key:

| Step | Device, init | Host, reply |
|---|---|---|
| 1 | `e`: write 32 bytes, `MixHash` | `e`: write 32 bytes, `MixHash` |
| 2 | `es`: `MixKey(X25519(e, rs))` | `ee`: `MixKey(X25519(e, re))` |
| 3 | `e1`: `EncryptAndHash(ek)`, n = 0 | `ekem1`: `EncryptAndHash(ct)`, n = 0, then `MixKey(K)` |
| 4 | `s`: `EncryptAndHash(s)`, n = 1 | `se`: `MixKey(X25519(e, rs))`, `rs` the device's static |
| 5 | `ss`: `MixKey(X25519(s, rs))` | payload: `EncryptAndHash(empty)`, n = 0 |
| 6 | payload: `EncryptAndHash(payload)`, n = 0 | `Split` |

The Host reads the whole init and calls `isLinked(deviceStatic, payload)` **before** step 3 of
its reply, as today: a device it refuses costs it two X25519 operations and no KEM work, and
gets no reply.

### Sizes

ML-KEM-768: `ek` 1,184 bytes, `ct` 1,088 bytes, `K` 32 bytes. The device keeps `dk` (noble's
2,400-byte form, or the 64-byte seed) in memory until `finish` and never stores it.

```
init body  = e:32  enc(ek):1200  enc(s):48  enc(payload):len+16      = 1,296 + len   (was 96 + len)
             offsets 0, 32, 1232, 1280
reply body = e:32  enc(ct):1104  enc(empty):16                       = 1,152         (was 48)
             offsets 0, 32, 1136
record     = type:1  tag:8  body        init 1,305 + len, reply 1,161
```

The handshake grows by 2,304 bytes, once per session. Data records (type 3) are unchanged.

**The relay needs no change.** It forwards payloads up to `MAX_RECORD_BYTES` (65,544) and reads
only the 25-byte header (`apps/relay/src/wire.rs`, `forward_peer`); a 1.3 KB record is far under
that, under the 16 KB HTTP head limit that applies only before the upgrade, and under the
per-socket rates (500 messages and 8 MiB a second). No Rust code, relay configuration or relay
deployment is part of this change; `apps/relay/README.md` is updated because it is the contract.
An init's payload may be at most 65,535 − 1,296 = 64,239 bytes; the largest today is a
Teammate's, capped at 1,024.

### What is and isn't protected

| | Against a recording opened later by a quantum computer |
|---|---|
| Every data record (the session) | Protected: the keys need the ML-KEM secret. |
| The init's payload, the device's static key, `ek` | Not protected: encrypted under `es` and `ss` only. |
| Who talks to whom, when, how much | Never hidden from the relay (ADR 0080). |
| Impersonating a Host or device | Needs the quantum computer during the handshake. Out of scope. |

The init's payload is a link request (the device's relay address, its name and a keyed
BLAKE2b proof of a secret that expired five minutes after it was made) or a Teammate's
`{issuer, personId}`. None of it is content, and the relay already sees the addresses.
Protecting it would need a long-lived ML-KEM key for the Host inside the QR code (1,184 bytes
in a code that holds a 32-byte key today) and a re-link of every device. Not done.

### Library

`@noble/post-quantum` 0.7.1 (MIT), pinned exactly in `packages/protocol`, on every Client and
the Daemon. One implementation everywhere, behind a three-function interface
(`keygen(seed)`, `encapsulate(ek, m)`, `decapsulate(ct, dk)`) in
`packages/protocol/src/relay/party/kem.ts`, so a native backend can replace it per platform.

Measured on an Apple M2 Max, 2,000 runs each, median (script and raw numbers in the inventory):

| ML-KEM-768 | noble, Bun 1.4.4 | Web Crypto, Bun 1.4.4 | noble, Node 24.22 | noble, Node `--jitless` |
|---|---|---|---|---|
| keygen | 495 µs | 25 µs | 309 µs | 13.8 ms |
| encapsulate | 640 µs | 8 µs | 410 µs | 16.8 ms |
| decapsulate | 835 µs | 12 µs | 488 µs | 18.3 ms |

Web Crypto is 20 to 80 times faster, and it doesn't matter: a handshake happens once per
connection, costs the device a keygen and a decapsulation (1.3 ms) and the Host an encapsulation
(0.6 ms), and sits behind a relay round trip of tens of milliseconds. Against that, Web Crypto
is asynchronous, which would turn `RelayInitiator`'s constructor and `acceptHandshake` into
promises through every caller; it is absent on Hermes, so two implementations would have to
agree; and Node marks it experimental. noble's output opened under Bun's Web Crypto in the same
run, so the swap stays possible. Minified, the ML-KEM-768 code is 18 KB (7 KB gzipped).

The `--jitless` column stands in for Hermes, which interprets: about 32 ms for the device's
share on this machine. That is a proxy, not a phone. See Verification.

Randomness comes from libsodium's `randombytes_buf`, passed in as `d ‖ z` and `m`, never from
noble's default: one generator on every platform, no `crypto.getRandomValues` polyfill on
Hermes, and a handshake that tests can make deterministic.

noble does not claim constant-time execution and has had no independent audit. The exposure is
bounded: each ML-KEM key decapsulates exactly once and is discarded, so there is no long-lived
key to recover by timing; a wrong KEM secret alone still leaves the X25519 results in the
chain; and FIPS 203's input checks (the encapsulation key's length and modulus check) are
noble's and are kept. A Host that gets an `ek` failing them answers nothing (`malformed`).

### Code

- `packages/protocol/src/relay/party/hfs.ts`: the handshake state, a class over
  `noise-handshake/symmetric-state` (`mixHash`, `mixKey`, `mixKeyNormal` for the KEM secret,
  `encryptAndHash`, `split`) with the two messages above written out. `noise-handshake`'s own
  `Noise` class has a closed token table and can't express `e1`. We still write no primitives.
- `channel.ts` keeps its interface: `RelayInitiator`, `acceptHandshake`, `RelaySession`,
  `RelayChannelError` and its reasons. No caller's code changes.
- The exported `RelayInitiator` and `acceptHandshake` take no randomness: they always draw it.
  Fixed values go in only through `handshake.ts` (`InitiatorWithRandomness`,
  `acceptWithRandomness`), which the package does not export and only `knownAnswer.ts` uses: a
  connection made with the published vector's seed or `m` would have no post-quantum secrecy.
- A handshake's one-time secrets (the decapsulation key, the seed, `m`, the ephemeral X25519
  keys, each X25519 and KEM result, `ck` and `k`) are zeroed when `finish` or `reply` returns
  or throws, when `init` throws, and by `dispose()`, which callers run on an init that gets no
  reply. One call to `finish` ends the handshake, whatever the record was.
- `noise-handshake` replaces `ck` and `k` on every MixKey without clearing the old buffers, so
  `hfs.ts` does each X25519 itself and mixes through `mixKeyNormal`, zeroing the input and the
  HKDF output the mix replaced, and the halves Split leaves beside the two session keys. Out
  of reach without patching the library: HKDF's extracted key. HMAC zeroes its own pads, and the
  Mobile App's `sodium-universal` shim zeroes the joined copy it hashes them from (ENG-1256).
- The two transport keys live as long as their session: `RelaySession.dispose()` zeroes them and
  refuses further records. The Daemon, the gateway and the device's session transport each call
  it when the session ends, whoever ended it, and on a session that only answered a link request.
- `vendor.d.ts` declares `noise-handshake/symmetric-state`. `THIRD_PARTY_NOTICES.md` and
  `bun run licenses:check` take the new dependency.
- `polaris selftest` gains an ML-KEM line next to `libsodium: ok`.
- The Quint spec is untouched: record order, limits and what the layer above sees are the same.

### Rollout

`/2` is dropped, not negotiated, by every party that answers and by every device. A `/3` party and a `/2` party fail at the handshake: the Host
can't decrypt the init and stays silent, and the device reports that the Host did not answer.
There is no fallback, so there is nothing to downgrade to. The user base is small and known
(ADR 0126 made the same call), and Noise keys, relay identities, link strings and the
Daemon's stores are unchanged: **no device re-links and nothing migrates.**

Every party that runs the handshake ships in one release:

| Party | Role | What changes |
|---|---|---|
| Daemon | answers (`linkedDevices/link.ts`, guests in `shares/`) | New `@polaris/protocol`; `selftest`. Pure JS, so no new prebuild in the compiled binary. |
| Mobile App (Hermes) | starts (`packages/client/src/relay`) | Metro must resolve noble's ESM exports; `sodium/noiseCheck.ts` gains the vectors and a timing. New TestFlight build. |
| Desktop App | starts, as a relay device (`main/relayDevice.ts`) | New `@polaris/protocol`, in the main process. |
| Polaris Gateway links | starts (`apps/gateway/src/links/link.ts`) | New `@polaris/protocol`. It also starts a `/2` handshake beside the `/3` one for a transition (below), so it can deploy before or after any Host updates. Its fake Host (`testing/host.ts`) speaks either. |
| `packages/client` | the device's session and link code | No code change; tests use the new sizes. |
| `@polaris/sdk`, Extensions (Raycast, Even G2) | none | They reach a Host over its local socket or its Tailscale gateway, never the relay channel, and don't import `relay/party`. No change. |
| Polaris Relay | carrier | None. |

Order: the TestFlight build is out when the Daemon and Desktop App release is cut. A Host
updated before its phone (or the reverse) can't be reached from that phone until both are on
the release; say so in the release notes.

**The gateway's links are the one exception** (amended while implementing, ENG-1215). The
gateway deploys on its own schedule and serves every Host, so dropping `/2` there would cut
Remote Agents off from each Host until it updated, or from each updated Host until the gateway
deployed. Its links send two inits together, `/3` and `/2`, with separate tags, and use the
session of whichever the Host answers (`apps/gateway/src/links/classic.ts`). This is not a
fallback an attacker can force: a Host on `/3` refuses a `/2` init without a reply, so no
session with an updated Host is ever classical, whatever is dropped or replayed on the way.
A Host still on the old release gets the classical session it has today, and no better one
exists for it. The extra init exposes nothing new: it carries the link's static key and an
empty payload under `es` and `ss`, as the `/3` init's classical part does. It costs a Host two
X25519 operations per link. The gateway logs which handshake each link used; the `/2` init is
removed once no Host answers it (ENG-1242).

### Verification

No published vectors exist for IKhfs with ML-KEM-768, so the implementation carries its own and
checks them two independent ways:

1. **Known-answer handshake.** `vectors/ikhfs-mlkem768.json`: fixed static keys, ephemeral
   keys, `d ‖ z`, `m`, tag, prologue and payloads, with the expected init, reply, handshake
   hash, both transport keys and two data records each way. Generated once, committed, and
   never regenerated to make a test pass.
2. **A second implementation in the test.** The same handshake written straight from the Noise
   and hfs specifications on other primitives (`@noble/curves` X25519, `@noble/ciphers`
   ChaCha20-Poly1305, `@noble/hashes` BLAKE2b and HMAC), with no code shared with `hfs.ts`,
   must produce the vector byte for byte. A wrong token order, nonce or `MixKey` input differs.
3. **The KEM against another implementation.** One NIST ACVP ML-KEM-768 keygen and one
   encapsulation vector; and, on Bun, noble's ciphertext decapsulated by Web Crypto to the same
   secret (BoringSSL's code, not noble's).
4. **Hybrid.** The reference with the KEM secret replaced by zeros must give other transport
   keys than the vector, and so must one with an X25519 result replaced: both inputs count.
   A reply whose `ct` was swapped for another valid one fails the device with `decrypt-failed`.
5. **Sizes.** An init is exactly 1,305 + payload bytes, a reply 1,161.
6. **`/2` is gone.** A plain `Noise_IK` initiator with prologue `/2` gets no reply. The existing
   cases (not linked, wrong Host key, tampered, replayed, another session's tag) stay.
7. **On the phone.** `noiseCheck.ts` runs the vector on Hermes over the native libsodium and
   reports the device's keygen plus decapsulation time. Budget: 100 ms on the oldest supported
   iPhone. Over it, the Mobile App gets a native ML-KEM behind `kem.ts` (CryptoKit has
   `MLKEM768` from iOS 26) before release, not after.
8. **On a Raspberry Pi 4.** One timing of the Host's encapsulation, for the record; it was not
   reachable when this was written.

## Consequences

- A session recorded from now on is safe from a later quantum computer unless ML-KEM-768 is
  also broken. Sessions recorded under `/1` and `/2` are not, and nothing can fix that.
- Each handshake is 2.3 KB larger and a millisecond or two slower on a desktop, tens of
  milliseconds on a phone.
- The relay E2E now rests on an unofficial Noise extension and a pure-JS ML-KEM without an
  independent audit. Both are additions on top of an unchanged Noise IK: if either is wrong, the
  session is as strong as `/2`, provided the implementation matches the reference.
- Authentication, the relay's key proofs, tickets and sealed pushes are still classical; the
  inventory gives each a verdict.

## Considered Options

- **A hybrid KEM as the DH function** (X-Wing in place of X25519 throughout IK): Noise's
  `es`, `ss` and `se` need a static-static agreement a KEM can't give, so the pattern would
  become a KEM-based one (PQNoise) with ML-KEM static keys: new Host keys, a QR code carrying
  1,184 bytes, every device linked again. It would add post-quantum authentication, which
  nothing here needs yet.
- **Mix the KEM secret in as a PSK** (`IKpsk2`, as WireGuard deployments do): the secret has
  to be agreed out of band or in a second exchange first. hfs is that exchange, inside the
  handshake.
- **A long-lived ML-KEM key for the Host**, so the init's payload is protected too: see What
  is and isn't protected.
- **ML-KEM-1024**: 3,136 bytes instead of 2,272 for a margin over a parameter set NIST rates
  as AES-192-equivalent. 768 is what PQXDH's peers, TLS (`X25519MLKEM768`) and SSH chose.
- **Web Crypto ML-KEM on the Daemon, noble on the phone**: see Library.
- **Answer `/2` for one release**: an updated device would still get `/3`, so it costs no
  confidentiality, but it keeps the classical path and its tests alive and needs a second
  release to remove. Not worth it for users who can be told to update.
- **A new record type for `/3`**: the relay doesn't read record types, and a Host can't
  authenticate a `/2` init's sender to answer it usefully. The prologue already separates them.
