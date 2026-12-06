# Post-quantum inventory (ENG-1228)

Every place Polaris agrees on keys, encrypts or signs, read at `10fde0e0c` (0.13.1) on
2026-12-05, with a verdict for each. The relay handshake's change is ADR 0127 (ENG-1215).

## How each item was judged

A large quantum computer breaks X25519, P-256, Ed25519, ECDSA and RSA (Shor). It only halves
the strength of symmetric ciphers, MACs and hashes (Grover), so AES-256, ChaCha20-Poly1305,
HMAC-SHA256, BLAKE2b and SHA-256 stand, and so does a random 256-bit bearer token.

- **Harvest now, decrypt later** applies to key agreement only: someone records ciphertext
  today and opens it once the key agreement can be broken. It needs (a) a path an outside
  party can record and (b) content still worth reading years later.
- **Signatures and key proofs** can't be attacked in hindsight. Forging one needs the quantum
  computer while the signature is still accepted. They wait until one is near.
- **At rest**, the question is the cipher, not the network. Everything Polaris stores is under
  a symmetric key, an OS keystore or file permissions.

Verdicts: **this release** (the one that carries ENG-1215), **follow-up** (an issue is named), or
**not needed** (with the reason).

## Summary

| # | Where | Primitive | Recordable | Verdict |
|---|---|---|---|---|
| 1 | Relay end-to-end channel | Noise IK, X25519 | Yes | **This release**: ADR 0127 |
| 2 | Sealed pushes and Live Activity slices | HPKE, DHKEM(P-256) | Yes | **Follow-up**: X-Wing HPKE |
| 3 | SSH to Hosts | The user's OpenSSH | Yes | **Not needed** in code; hybrid by default since OpenSSH 9.0 |
| 4 | TLS to the relay, gateway, Account Server, site | The provider's edge | Yes | **Not needed**: already `X25519MLKEM768`; one **follow-up** for the relay's own client |
| 5 | Remote Access (Tailscale) | WireGuard, Curve25519; plus ML-KEM-768 when both peers run Tailscale v1.106+ | Only with a peer older than v1.106 | **Not needed**: Tailscale's to change |
| 6 | Relay key proofs, gateway key, push and live tickets | Ed25519 | Signature | **Not needed** yet |
| 7 | Account statements, Remote Agent and registration tokens | EdDSA JWT | Signature | **Not needed** yet |
| 8 | Linking a device (link string) | 256-bit secret, keyed BLAKE2b | Symmetric | **Not needed** |
| 9 | Extension pairing strings, MCP and other tokens | Random 256-bit, SHA-256, HMAC | Symmetric | **Not needed** |
| 10 | Shared Sessions | Items 1 and 7 | See those | Covered by 1 |
| 11 | Secret storage, the gateway's link keys at rest | Keychain, DPAPI, AES-256-GCM, KMS | At rest | **Not needed** |
| 12 | Updates and releases | Apple code signing, SHA-256 manifests, npm provenance | Signature | **Not needed** yet; two classical gaps noted |
| 13 | Everything else | Hashes, PKCE, git signing, APNs JWT | — | **Not needed** |

One item changes now, one gets a follow-up of its own, and the rest are either already hybrid
through someone else's work, symmetric, or signatures that can wait.

## 1. The relay end-to-end channel

- **Where**: `packages/protocol/src/relay/party/channel.ts`; contract in `apps/relay/README.md`.
  Started by the Mobile App and the Desktop App (`packages/client/src/relay`), and by the
  Polaris Gateway's links (`apps/gateway/src/links/link.ts`); answered by the Daemon
  (`apps/daemon/src/linkedDevices/link.ts`), for Linked Devices and for Teammates' devices.
- **Primitive**: `Noise_IK_25519_ChaChaPoly_BLAKE2b`, prologue `polaris-relay-e2e/2`,
  `noise-handshake` 4.2.0 on libsodium. Static X25519 keys are long-lived; ephemerals per
  handshake.
- **Protects**: everything a Client and a Daemon say to each other off the Host's own machine
  or tailnet: session content, commands, file contents, `request_secret` values, the Desktop
  App's user key in `hello`, a Remote Agent's token and its MCP traffic.
- **Exposure**: the highest in Polaris. The relay, Railway and every network on both sides see
  the records, and the content is source code and credentials.
- **Change**: ML-KEM-768 mixed into the handshake (`Noise_IKhfs_25519+MLKEM768_…`, prologue
  `/3`). ADR 0127 has the construction, sizes and rollout.
- **Cost**: 2,304 bytes and one to two milliseconds per handshake on a desktop, tens on a phone;
  one new dependency; every party updates together. No relay change, no re-linking.
- **Verdict**: **this release** (ENG-1215).

Sessions already recorded under `/1` and `/2` stay exposed. Nothing can change that.

## 2. Sealed pushes and Live Activity slices

- **Where**: the Daemon seals with `@hpke/core` 1.9.0 (`apps/daemon/src/push/seal.ts`,
  `push/live.ts`); the Notification Service Extension and the widget open with CryptoKit
  (`apps/mobile/targets/notification-service/PushOpener.swift`, `targets/widgets/LiveSlices.swift`).
  Constants in `packages/protocol/src/relay/push.ts`.
- **Primitive**: HPKE base mode (RFC 9180), DHKEM(P-256, HKDF-SHA256), HKDF-SHA256,
  AES-256-GCM. The device's P-256 push key is long-lived; each push has a fresh sender key.
- **Protects**: a notification's title, subtitle and body (up to 880 characters: what an agent
  asks to approve, a Turn's last words) and a Live Activity's slices.
- **Exposure**: real. The sealed payload passes the relay, the push service on Vercel and
  Apple's APNs, and the device's key never rotates, so one broken key opens every push ever
  sent to that device. The content is short and less sensitive than a session, but it is
  session content.
- **Change**: HPKE with the X-Wing KEM (ML-KEM-768 with X25519): `@hpke/hybridkem-x-wing` on
  the Daemon, CryptoKit's `XWingMLKEM768X25519` suite on the device. `PushKey` grows from 65
  to 1,216 bytes and `enc` from 65 to 1,120.
- **Cost**: not small. (a) CryptoKit has X-Wing from iOS 26 only, and the app's extensions
  target iOS 17, so either the floor rises or two suites run side by side, chosen by the key
  the device registers. (b) APNs caps a payload at 4 KB and `MAX_WAKE_PAYLOAD_CHARS` is 3,000;
  1,055 more bytes are 1,407 more base64 characters, which leaves about half the room for the
  message, and a Live Activity merges several Hosts' slices into one payload, each with its
  own `enc`. (c) Every device registers a new push key. All three need design, not a constant.
- **Verdict**: **follow-up** (ENG-1233). It is the only other harvestable item we control.

## 3. SSH to Hosts

- **Where**: `packages/client/src/ssh.ts`. Polaris runs the system `ssh` and sets no `Ciphers`,
  `KexAlgorithms`, `HostKeyAlgorithms` or `MACs`; algorithms come from OpenSSH's defaults and
  the user's `~/.ssh/config`. Host keys are the user's (`StrictHostKeyChecking=yes`,
  `UpdateHostKeys=no`); Polaris never writes `known_hosts`.
- **Protects**: the whole Client to Daemon stream for SSH Hosts, and Daemon installs.
- **Exposure**: yes, on whatever network lies between. But OpenSSH has used a hybrid key
  exchange by default since 9.0 (April 2022, `sntrup761x25519-sha512`) and
  `mlkem768x25519-sha256` since 10.0. This Mac's `ssh` is 10.6 and offers both. A connection is
  classical only when one end is older than 9.0 or the user's config says so.
- **Change**: none in Polaris. Forcing `KexAlgorithms` would break old servers and override
  the user's configuration, which Polaris deliberately doesn't. OpenSSH 10.1 and later warn by
  themselves when a connection isn't post-quantum.
- **Verdict**: **not needed**. Host keys and user keys are signatures; see item 6's reasoning.

## 4. TLS edges

TLS ends at Railway's edge for the relay (`relay.polaris.lux.dev`), the Polaris Gateway
(`mcp.polaris.lux.dev`) and the Account Server (`auth.polaris.lux.dev`), and at Vercel's for
the site (`polaris.lux.dev`). No certificate is pinned anywhere; the Desktop App only refuses
a list of distrusted CA keys (ADR 0074). Every `ws://` is loopback.

Measured on 2026-12-05 with OpenSSL 4.0.3, offering `X25519MLKEM768:X25519`:

| Edge | Negotiated group |
|---|---|
| `polaris.lux.dev` (Vercel) | `X25519MLKEM768` |
| `auth.polaris.lux.dev` (Railway) | `X25519MLKEM768` |
| `relay.polaris.lux.dev` (Railway) | `X25519MLKEM768` |
| `mcp.polaris.lux.dev` (Railway) | `X25519MLKEM768` |

And the clients, against a local `openssl s_server`: Bun 1.4.4's and Node 24.22's `fetch` both
offer `X25519MLKEM768` first. Chromium (the Desktop App's `net.fetch`, ADR 0053) has offered it
by default since Chrome 131. So the Daemon, the Desktop App and the gateway already reach
these edges under a hybrid key exchange, with no work from us.

What isn't hybrid:

- **The Mobile App** on iOS before 26: `URLSession` offers the hybrid group from iOS 26.
  Not measured here. What it carries to the relay is already end-to-end encrypted (item 1).
- **The relay's own HTTPS client** (`apps/relay/Cargo.toml`: reqwest on rustls 0.23 with the
  `ring` provider, which has no ML-KEM), used for `POST /api/push`. It carries the APNs token
  and a payload that is sealed anyway (item 2). Switching to the `aws-lc-rs` provider with
  `prefer-post-quantum` is a dependency change in one file. **Follow-up** (ENG-1231), low.
- **A Remote Agent's client** to `mcp.polaris.lux.dev`: the gateway reads that traffic by
  design (ADR 0124), so TLS is all that protects it on the way in. The edge offers the hybrid
  group; whether it is used is the agent vendor's client's choice.
- **Third parties**: `api.github.com` negotiated a classical group in the same test; Deepgram
  (voice) and AWS KMS were not tested. Theirs to change.
- **Certificates** are RSA and ECDSA everywhere: signatures, so not harvestable.

- **Verdict**: **not needed** beyond the relay client follow-up. Check again when a provider
  or a runtime changes; the commands are in Method.

## 5. Remote Access over Tailscale

- **Where**: ADR 0076. The Daemon's gateway listens on `127.0.0.1:7477` behind
  `tailscale serve --https=443`; Extensions and `@polaris/sdk` dial
  `wss://<machine>.<tailnet>.ts.net/polaris/rpc`.
- **Primitive**: WireGuard (Curve25519, ChaCha20-Poly1305) under TLS to Tailscale's own
  certificate. Neither is ours. From Tailscale v1.106 (released 2026-12-02) the tunnel's
  handshake adds an ephemeral ML-KEM-768 key agreement to WireGuard's own, automatically,
  **when both peers run v1.106 or later**; if either runs an earlier version the connection
  falls back to the standard, classical WireGuard handshake
  (tailscale.com/blog/pqc-key-exchange, 2026-12-03; read, not tested here).
- **Exposure**: none for the tunnel's content between two peers on v1.106 or later, while
  either WireGuard or ML-KEM-768 holds. Yes for any pair with an older peer, where tailnet
  traffic crosses the internet or a DERP relay, and for everything recorded before both
  updated. The post doesn't say what else is covered (the control plane, authentication).
- **Change**: none in Polaris: keep Tailscale at v1.106 or later on the Host and on every
  device that reaches it. An end-to-end channel inside the tailnet would duplicate item 1 for
  a route the user chose because Tailscale secures it.
- **Verdict**: **not needed**; hybrid once both peers are on Tailscale v1.106, classical
  until then. Tailscale's to change.

## 6. Relay key proofs and tickets

- **Where**: `packages/protocol/src/relay/party/identity.ts` (libsodium `crypto_sign`);
  verified in `apps/relay/src/wire.rs` with ed25519-dalek `verify_strict`.
- **What**: each party's relay identity signs the relay's challenge nonce; the gateway key
  signs nonce and address (ADR 0126); a device signs a push ticket and a live ticket for one
  Host, environment and APNs token. A relay address is the first 16 bytes of SHA-256 over the
  public key.
- **Protects**: routing and abuse limits. The relay is not trusted with who may act on a Host
  (ADR 0083): a forged relay identity gets frames delivered, not decrypted.
- **Exposure**: none in hindsight. A forger with a quantum computer could take an address or
  wake a phone; it could not read or act.
- **Change, later**: ML-DSA-65 keys and proofs (1,952-byte keys, 3,309-byte signatures). The
  gateway key is already written `ed25519:<key>` so another algorithm can join. Tickets ride
  in every `wake`, so their size matters. The 128-bit address leaves about 2⁶⁴ quantum work
  for a second preimage, each step an Ed25519 key generation: far from the weakest point.
- **Verdict**: **not needed** yet.

The Noise static keys authenticate the end-to-end channel the same way; ADR 0127 says why
that stays classical for now.

## 7. Account statements and tokens

- **Where**: the Account Server signs with Better Auth 1.7.25's JWT plugin
  (`apps/accounts/src/auth/index.ts`: EdDSA, Ed25519, rotated every 30 days, 7 days' grace).
  The Daemon verifies statements (`apps/daemon/src/shares/statement.ts`, `jwks.ts`, Web Crypto)
  and Remote Agent tokens (`remoteAgents/admission.ts`); the gateway verifies with `jose`
  6.2.12 (`apps/gateway/src/auth/tokens.ts`). Keys come only from the pinned issuer's JWKS.
- **What**: Account statements binding a person to a Noise key (15 minutes), Remote Agent
  access tokens (15 minutes), Host registration tokens (5 minutes).
- **At rest**: the signing key is in Postgres, encrypted by Better Auth with
  XChaCha20-Poly1305 under a key derived from `BETTER_AUTH_SECRET`. Symmetric.
- **Exposure**: none in hindsight; every token is dead within 15 minutes.
- **Change, later**: ML-DSA once Better Auth's JWKS plugin, `jose` and Web Crypto on every
  verifier support it; the 30-day rotation makes the switch a configuration change then.
- **Verdict**: **not needed** yet.

Sign-in itself (PKCE S256, device codes, session and OAuth tokens stored as SHA-256) is hashes
and random values over TLS: item 4.

## 8. Linking a device

- **Where**: `packages/protocol/src/linkedDevices.ts`, `relay/party/link.ts`, ADR 0083.
- **What**: the link string (QR code) holds the Host's relay address, its X25519 Noise key and
  a 32-byte secret valid five minutes. The secret gives a throwaway relay identity (keyed
  BLAKE2b into an Ed25519 seed) and a keyed BLAKE2b proof over the device's Noise key and
  address, sent inside the handshake init.
- **Exposure**: the QR code is shown on a screen, not sent. The proof is a MAC under a secret
  that has expired; learning it later gives nothing. The init that carries it is encrypted
  classically even after ADR 0127, which says why that is acceptable.
- **Verdict**: **not needed**.

## 9. Pairing strings and tokens

All of these are random values or MACs. A quantum computer does not help against them.

| Token | Where | Form |
|---|---|---|
| Extension pairing (`polaris-pair:v1:`) | `packages/sdk/src/pairing.ts`, `apps/daemon/src/extensions/pairings.ts` | 32 random bytes; SHA-256 stored; until revoked; over the local socket or item 5 |
| MCP binding | `apps/daemon/src/mcp/tokens.ts` | 32 random bytes in a loopback URL; SHA-256 stored |
| Trace endpoint | `apps/daemon/src/traces/tokens.ts` | HMAC-SHA256 under a 0600 seed; loopback |
| Desktop user key (ADR 0100) | `apps/desktop/src/main/userKey.ts` | HMAC-SHA256 of a 32-byte master per Host; digest stored on the Host |
| Local gateway identity | `apps/daemon/src/gateway/identity.ts` | HMAC-SHA256 challenge and response; loopback |
| Push service requests | `apps/relay/src/push.rs`, `packages/protocol/src/relay/push.ts` | HMAC-SHA256 with timestamp and nonce |
| Share host capability | `apps/accounts/src/invites/index.ts` | 32 random bytes; SHA-256 stored; over item 4 |
| Browser relay, Harness hooks, language identity, local update feed | various | random or HMAC, loopback |

- **Verdict**: **not needed**. A token is as private as the channel it travels on; the two
  that leave the machine travel on items 1, 4 and 5.

One classical note: `packages/sdk/src/pairing.ts` accepts a pairing whose URL is `ws://` to
any host, while the Daemon only issues loopback `ws://` and Tailscale `wss://`. A hand-made
pairing string could send the token in the clear. **Follow-up** (ENG-1232), not post-quantum.

## 10. Shared Sessions

No cryptography of their own (ADR 0112, ADR 0113). A Teammate's device is admitted by an
Account statement (item 7) that names its Noise key, then talks to the Host over the relay
channel (item 1) as a guest; its init payload is `{issuer, personId}`. Comments are events in
the session's log. The Account Server carries invites and statements, never session content.

- **Verdict**: covered by item 1, **this release**. Guests get the hybrid handshake with
  everyone else.

## 11. Storage at rest

| What | Where | How |
|---|---|---|
| HostSecrets: provider keys, relay identity and Noise key, Share capabilities | `apps/daemon/src/secrets/index.ts` (ADR 0079) | macOS login Keychain; elsewhere a 0600 file, not encrypted |
| `request_secret` values (ADR 0089) | `apps/daemon/src/secrets/sessionFiles.ts` | 0600 file, deleted after 24 hours |
| Desktop App: GitHub and Account tokens, user key, relay device keys | `apps/desktop/src/main/secure/` (ADR 0044) | Electron `safeStorage`: Keychain, DPAPI, libsecret; a 0600 file on Linux without a keyring |
| Mobile App: relay keys, Account tokens | `apps/mobile/src/relay/store.ts`, `accounts/keychain.ts` | Keychain, this device only, when unlocked |
| Mobile App: the P-256 push key (ADR 0090) | `modules/polaris-push/ios/` | Keychain and an App Group file, excluded from backup |
| Gateway: each link's keys | `apps/gateway/src/keys/awsKms.ts`, `local.ts` | AES-256-GCM under a KMS data key (symmetric CMK) or a 32-byte environment key |
| Daemon stores | `~/.polaris/*.sqlite`, `*.json` | 0600; hashes and public keys only |

- **Exposure**: none over a network. Stolen storage is protected by symmetric ciphers, OS
  keystores or file permissions, none of which a quantum computer weakens meaningfully. The
  gateway reaches KMS over AWS's TLS with SigV4 (HMAC).
- **Verdict**: **not needed**. The stored X25519 and P-256 private keys become worthless to
  an attacker only through items 1 and 2, not through storage.

## 12. Updates and releases

- **macOS app** (ADR 0116, `apps/desktop/src/main/updates/verify.ts`): the downloaded app must
  pass `codesign --verify --deep --strict` against the running app's designated requirement.
  The root of trust is Apple's code signing and notarization (`tooling/release/sign.py`,
  ADR 0057), in Apple's algorithms.
- **Daemon** (ADR 0043, `packages/client/src/install/`): each archive and file is checked
  against SHA-256 values in the manifest bundled in the signed app. No signature of its own.
- **`@polaris/sdk`**: `npm publish --provenance` over OIDC (Sigstore).
- **Mobile App**: Apple's signing; libsodium is pinned by SHA-256 (`scripts/buildSodium.ts`).
- **Exposure**: none in hindsight. Forging an update needs to break Apple's or Sigstore's
  signatures at the time, and when that is possible Apple and npm will have moved. SHA-256
  manifests are unaffected.
- **Verdict**: **not needed**; nothing here is ours to change.

Two classical gaps turned up, neither post-quantum, both in ENG-1232:

- **Windows updates** are checked by size and SHA-1 from a `RELEASES` file over HTTPS, and the
  build is unsigned (the workflow says experimental). TLS is the only real check.
- **Daemon downloads with `wget`** (`install/remote.ts`) lack the https-only flags the `curl`
  path has. The SHA-256 check afterwards still holds.

## 13. Everything else

| What | Why it needs nothing |
|---|---|
| APNs provider tokens (`apps/site/app/api/push`, Vercel KMS) | ES256 because Apple requires it; one hour |
| Git commit signing (ADR 0068) | The Host's own `gpg` or `ssh` program and keys |
| GitHub sign-in (device flow), AWS from the site (Vercel OIDC, ADR 0018) | The provider's protocol over TLS |
| Content hashes: attachments, file versions, snapshots, line origins, ETags | SHA-256 for identity and deduplication |
| Download checks: language tooling, prediction models, vendored visualization libraries | SHA-256 pins |
| The relay's WebSocket accept (SHA-1) | The WebSocket protocol's, not a security check |
| Voice (Deepgram, ADR 0077) | TLS to a third party from the Daemon |

Looked for and not found: certificate pinning, webhook signature checks, password hashing
(scrypt, Argon2, PBKDF2), an SSH library, TweetNaCl, keytar, electron-updater.

## Library measurement for ADR 0127

`@noble/post-quantum` 0.7.1 against Web Crypto's ML-KEM-768, Apple M2 Max, 200 warm-up runs
then 2,000 timed (300 for `--jitless`), each a single operation.

| | noble, Bun 1.4.4 | Web Crypto, Bun 1.4.4 | noble, Node 24.22.1 | Web Crypto, Node 24.22.1 | noble, Node `--jitless` |
|---|---|---|---|---|---|
| keygen, median (p99) | 495 µs (2.3 ms) | 25 µs (138 µs) | 309 µs (663 µs) | 51 µs (100 µs) | 13.8 ms (25.5 ms) |
| encapsulate | 640 µs (2.1 ms) | 8 µs (40 µs) | 410 µs (602 µs) | 37 µs (82 µs) | 16.8 ms (128.6 ms) |
| decapsulate | 835 µs (2.5 ms) | 12 µs (28 µs) | 488 µs (1.0 ms) | 43 µs (81 µs) | 18.3 ms (26.8 ms) |
| all three | 2.0 ms (3.4 ms) | 54 µs (366 µs), with key export and import | 1.2 ms (2.8 ms) | 169 µs (592 µs) | 47.0 ms (86.2 ms) |

- Sizes from both: encapsulation key 1,184 bytes, ciphertext 1,088, shared secret 32.
- Interoperation: a ciphertext noble made for a Web Crypto key decapsulated in Web Crypto to
  the same secret, on Bun and on Node.
- Node prints an `ExperimentalWarning` for ML-KEM in Web Crypto; Bun does not.
- The ML-KEM-768 code alone, minified for a browser: 18,280 bytes, 7,281 gzipped.
- noble's README: no independent audit; no constant-time claim for a JavaScript engine.

**Not measured**: Hermes on a phone (`--jitless` is an interpreter, but V8's, on a desktop
core) and a Raspberry Pi 4 (`lucas-rpi` did not answer). ADR 0127 makes both part of the
implementation's verification, with a budget for the phone.

## Method

- A sweep of the repository for every cryptographic library, primitive name and key store,
  then a read of each hit; the relay channel, its limits and `noise-handshake`'s source were
  read line by line. ADRs 0017 through 0126 were checked for decisions on any of it.
- TLS: `openssl s_client -connect <host>:443 -groups X25519MLKEM768:X25519`, reading
  `Negotiated TLS1.3 group`; and `openssl s_server -groups X25519MLKEM768:X25519 -www` on
  loopback, fetched from Bun and Node, reading `Supported groups`.
- SSH: `ssh -V` and `ssh -Q kex`.
- The benchmark is a 50-line script timing `ml_kem768.keygen`, `encapsulate` and
  `decapsulate` against `crypto.subtle.generateKey`, `encapsulateBits` and `decapsulateBits`
  with `performance.now()`. It was run from a scratch directory and is not committed.

Taken from documentation, not tested here: OpenSSH's default key exchanges by version,
Chromium's and iOS's TLS defaults, CryptoKit's X-Wing and ML-KEM availability, ML-DSA sizes,
and whether Better Auth hashes OAuth tokens in Polaris's configuration.
