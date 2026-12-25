# Polaris Relay

The Polaris Relay (`@polaris/relay`) lets a Linked Device reach a Host on another network
(ADR 0080). A Host's Daemon and the user's Linked Devices both dial out to it over WSS. It
forwards frames between a device and the Hosts that link it and can read none of them: they
are end-to-end encrypted with Noise between device and Daemon, with keys exchanged at link
time.

It is a service written in Rust and shipped as a container (ADRs 0104 and 0105). Ours runs
on Railway, and anyone can run their own.

This README is the contract for the Daemon side (R2) and the Mobile App (R4). The shared code
lives in `packages/protocol`:

| Import | What | Native code |
|---|---|---|
| `@polaris/protocol/relay` | Wire format: control messages, data frames, close codes, addresses, `verifyEd25519` | none (WebCrypto) |
| `@polaris/protocol/relay/party` | A party's key proof (`generateRelayIdentity`, `proveToRelay`, a gateway's `proveGatewayKey`) and the end-to-end channel (`RelayInitiator`, `acceptHandshake`, `RelaySession`) | libsodium (`sodium-universal`) |

The relay has its own Rust copy of the first (`src/wire.rs`) and nothing of the second, so
the end-to-end code and keys never enter it.

## Keys

Each party has two key pairs, made once and kept by the party:

- **Relay identity**: Ed25519. It proves the party to the relay. The party's **relay address**
  is derived from it: base64url (no padding) of the first 16 bytes of SHA-256 over the 32-byte
  public key, always 22 characters. The relay knows parties only by this address.
- **Noise static key**: X25519, for the end-to-end channel. The relay never sees it.

At link time the Desktop App's QR code carries the Host's relay address and Noise static
public key to the device. The device sends its own address and Noise static public key back
to the Daemon, which adds the device to its linked devices. The link flow itself belongs to
R2/R4. All the relay needs is that the Host lists the device's address (see `peers` below).

## Connection

1. The party opens `wss://<relay>/v1`. Anything else is 404; `GET /healthz` answers `ok`.
2. The relay sends a `challenge`: a fresh 32-byte nonce and its limits. A party closes the
   socket on a nonce of any other length and signs nothing.
3. The party answers with `auth`, signing the nonce and its role with its relay identity, bound
   to this relay when the nonce asks for it (see Bound proofs). A host also sends its linked devices in `peers`; a device must not send `peers`.
   A gateway's socket may add a `gateway` proof (see Gateways).
4. The relay checks the signature and replies `ready` with the party's address. Until then
   the party sends nothing else: a message while the proof is being checked closes the socket.
5. The relay then sends `presence` for every linked peer already online.

```
party                                  relay
  ── WebSocket upgrade /v1 ───────────▶
  ◀── {"t":"challenge","v":1,"nonce":"<b64url 32B>","limits":{…}}
  ── {"t":"auth","role":"host","key":"<b64url Ed25519 pub>","sig":"<b64url 64B>","peers":["<addr>",…]} ─▶
  ◀── {"t":"ready","address":"<addr>"}
  ◀── {"t":"presence","peer":"<addr>","online":true}       (one per linked peer online)
```

## Bound proofs

A proof that names no relay is good at any relay for the same nonce, so a malicious relay can
pass on another's challenge and sign in there with the answer. A bound proof names the relay it
is for (ADR 0154).

| | Nonce | Signed bytes | `auth.relay` |
|---|---|---|---|
| Bound | `"PLRBIND1"` ‖ 24 random bytes | `"polaris-relay/1 bound-auth\0" ‖ nonce ‖ role ‖ origin` | the origin |
| Unbound | 32 random bytes | `"polaris-relay/1 auth\0" ‖ nonce ‖ role` | absent |

`role` is one byte: `1` host, `2` device. `origin` is what the party dialled, as ASCII:
`wss://host`, with `:port` unless it is the scheme's default, in lowercase, with no path. It comes
from the party's own URL, never from anything the relay says.

- **The relay** asks for bound proofs when `POLARIS_RELAY_ORIGINS` lists its origins,
  comma-separated: every name parties dial it at. It can't learn them from the `Host` header,
  which the attacker writes. A proof whose `relay` isn't listed is closed with `4401 other-relay`.
- **The offer is the nonce's first 8 bytes**, not a field, so a relay passing the challenge on
  can't take it out: a changed nonce is no use at the relay that made it.
- **A party** that sees the prefix signs only the bound form, whichever relay sent it
  (`proveToRelay` in `@polaris/protocol/relay/party`). Without it, it signs the unbound one, or
  nothing when it is told to refuse (`unbound: "refuse"`; `UNBOUND_PROOFS` is the default, `sign`
  today): it closes the socket instead.
- **Older parties and relays** keep working. An older party signs any nonce unbound, and the
  relay takes an `auth` without `relay` until it is told to refuse them
  (`POLARIS_RELAY_UNBOUND_PROOFS=refuse`, close `4401 unbound-proof`). An older relay's nonce has
  no prefix (a random one has it once in 2⁶⁴).
- **Every party signs this way**: devices and the Web App (`packages/client`'s `RelaySocket`),
  Hosts (the Daemon's `RelayLink`), the Polaris Gateway's links and the load generator.

| Variable | Value |
|---|---|
| `POLARIS_RELAY_ORIGINS` | The origins parties dial, e.g. `wss://relay.example.com`. Default none: unbound proofs only. Anything that isn't a `wss://` or `ws://` origin stops the relay. |
| `POLARIS_RELAY_UNBOUND_PROOFS` | `take` (default) or `refuse`. `refuse` without `POLARIS_RELAY_ORIGINS`, or any other value, stops the relay. |

**List every name before setting it.** A new party that dialled a name left out is refused, while
older ones still get in, so watch `relay.connection` for `"endedBy":"other-relay"`. If the host
name isn't ASCII, give Hosts the relay's URL in its punycode form.

### Rolling it out

Relays, apps, Daemons and the Gateway update at different times. Every step keeps all of them
connected except step 4, which is the point of it, and each has a way back.

| Step | What changes | Who is protected after it | Way back |
|---|---|---|---|
| 1. Deploy this relay build, with neither variable | Nothing: no origins, so unbound proofs only | No one yet | Redeploy the build before |
| 2. Set `POLARIS_RELAY_ORIGINS` to every name parties dial | Nonces ask for bound proofs. Updated parties sign bound; older ones sign unbound and still get in | Updated parties, at this relay | Unset it: parties remember nothing about a relay |
| 3. Release apps, Daemons and the Gateway that sign bound | Any time, before or after steps 1 and 2: they sign unbound to a relay that doesn't ask | As step 2 | None needed |
| 4. Set `POLARIS_RELAY_UNBOUND_PROOFS=refuse` | Parties older than bound proofs are closed with `4401 unbound-proof` until they update | Every party, at this relay | Unset it |
| 5. Release parties with `UNBOUND_PROOFS` set to `refuse` | They no longer sign in to a relay that hasn't reached step 2, unless the user allows that relay | Updated parties, at every relay | Release with `sign` again |

- **Before step 2**, check each name in the list against the relay URLs Hosts and links hold. Then
  watch for `"endedBy":"other-relay"`: a name left out.
- **Before step 4**, count `relay.connection` lines with `"authenticated":true,"bound":false`:
  each is a party that would be closed. Go when they are few.
- **Before step 5**, every relay the release's users dial must be at step 2, ours first. A user
  who runs their own older relay must be able to allow it by name; that setting isn't built yet.
- Until step 4 a party older than bound proofs is as open as before at this relay, and until
  step 5 an updated party is at relays that haven't reached step 2 (ADR 0154 has the table). No
  step lets a relay in the middle talk an updated party out of a bound proof for a relay at step 2.

## Control messages

Text WebSocket messages of JSON. Schemas: `ClientControl` and `RelayControl` in
`packages/protocol/src/relay/wire.ts`.

| Message | Direction | Meaning |
|---|---|---|
| `challenge {v, nonce, limits}` | relay → party | First message on every socket. |
| `auth {role, key, sig, relay?, peers?, gateway?}` | party → relay | The key proof, the origin it is bound to (see Bound proofs), and a gateway's proof (see Gateways). Exactly once. |
| `ready {address}` | relay → party | Proof accepted; data may flow. |
| `peers {peers}` | host → relay | Replaces the host's linked devices. Devices may not send it. |
| `presence {peer, online}` | relay → party | A linked peer came online, went offline, or was unlinked. |
| `unreachable {peer}` | relay → party | A forward to `peer` was dropped: it is offline, or it and the sender are not linked. The relay does not say which. |
| `wake {id, peer, token, environment, ticket, payload}` | host → relay | Wake a device that gave this host a ticket, online or not (see Push). Devices may not send it. |
| `woken {id, outcome}` | relay → host | What became of that wake. |

A host and a device can reach each other only while the host lists the device and both are
online. Two hosts, or two devices, never can. The relay keeps the lists in memory only, and a
host's list goes when its socket closes; the Daemon sends it again on every connect.

## Data frames

Binary WebSocket messages:

```
data frame = version:u8 (1)  op:u8  peerLength:u8  peer:ascii  payload
op 1       = forward. Party → relay: peer is the destination. Relay → party: peer is the source.
```

The relay reads only the header. It checks that the sender may reach `peer`, swaps the
destination address for the sender's, and passes the payload on unchanged. Payloads are at
most 65,544 bytes (`MAX_RECORD_BYTES`); a whole message is at most `MAX_RELAY_MESSAGE_BYTES`.
Ops 2–255 and versions other than 1 are reserved and close the socket today.

The relay keeps nothing. A frame for a peer that is offline is dropped with `unreachable`.
There is no queue and no redelivery; recovering is the job of the end-to-end session and the
protocol on top of it.

## End-to-end records

Each data frame's payload is one end-to-end record. Records are independent of the carrier,
so a later direct path between device and Daemon (e.g. iroh, ADR 0080) carries the same
records and only the carrier changes.

```
record = type:u8  tag:8 bytes  body
type 1 = handshake init   body = Noise IKhfs message 1         device → host
type 2 = handshake reply  body = Noise IKhfs message 2         host → device
type 3 = data             body = one Noise transport message, AD = type ‖ tag

init body  = e:32  enc(ek):1200  enc(s):48  enc(payload):len+16     1,296 + len bytes
reply body = e:32  enc(ct):1104  enc(empty):16                      1,152 bytes
record     = 9-byte header + body: an init is 1,305 + len bytes, a reply 1,161
```

- **Construction**: `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_BLAKE2b`, prologue
  `polaris-relay-e2e/3` (ADR 0127): Noise IK with the hfs modifier (Perrin, "KEM-based Hybrid
  Forward Secrecy for Noise", revision 1) and ML-KEM-768 (FIPS 203) as the KEM.

  ```
  <- s
  ...
  -> e, es, e1, s, ss        e1:    EncryptAndHash(ek), a one-time ML-KEM-768 key
  <- e, ee, ekem1, se        ekem1: EncryptAndHash(ct), then MixKey(K)
  ```

  The transport keys depend on every X25519 result and the ML-KEM secret `K`, so a recorded
  session stays closed while either holds. BLAKE2b-512 and Noise's HKDF are as before;
  `MixKey(K)` is Noise's own, with no label. `h` starts as the 45-byte protocol name padded
  with zeros to 64. ML-KEM takes its randomness (`d ‖ z`, 64 bytes; `m`, 32 bytes) from
  libsodium's `randombytes_buf`.
- **Implemented by** `packages/protocol/src/relay/party/hfs.ts` over the symmetric state of
  [noise-handshake](https://github.com/holepunchto/noise-handshake) (Holepunch's handshake for
  Hyperswarm, Apache-2.0) and libsodium, with
  [@noble/post-quantum](https://github.com/paulmillr/noble-post-quantum) (MIT) for ML-KEM. We
  wrote no cryptographic primitives. `vectors/ikhfs-mlkem768.json` beside it is the known
  answer: a second implementation on other primitives must give it byte for byte.
- **What the KEM protects**: every data record. The init's payload, the device's static key
  and `ek` are encrypted under X25519 results only (`es`, `ss`), and authentication is
  classical; ADR 0127 says why.
- **Directions**: Split's first key encrypts device → host, as the Noise specification says.
- **Versions**: nothing is negotiated. A `/3` party and a `/2` party (plain
  `Noise_IK_25519_ChaChaPoly_BLAKE2b`) fail at the handshake: the Host can't open the init and
  stays silent, and both must update. Keys are unchanged, so links made under `/1` and `/2`
  keep working without re-pairing. One party sends both for a transition: the Polaris
  Gateway's links, which start a `/2` and a `/3` handshake together and use the one the Host
  answers ([apps/gateway](../gateway/README.md), The link). A `/3` Host never answers `/2`.
- **Refusals**: an init shorter than 1,305 bytes, a reply that is not 1,161, and an `ek` that
  fails FIPS 203's input checks are `malformed`; anything that fails authentication is
  `decrypt-failed`. The Host answers none of them.
- **Who starts**: the device always starts, with the Host's Noise static key from the QR code.
  IK hides the device's static key from everyone but the Host, and the Host proves its own
  key in the reply.
- **Linking**: `acceptHandshake` passes the device's proven static key to `isLinked` and
  refuses the device before replying, and before any ML-KEM work, when it is not linked. The Daemon should also check that
  the frame's source address is the one stored with that key.
- **Tag**: 8 random bytes the device picks per handshake. They tell a peer's sessions apart
  across reconnects. The tag is authenticated as associated data in every data record.
- **Plaintext**: the byte stream of ordinary `packages/protocol` frames (`encodeJsonFrame`,
  `encodeBlob`). `seal` splits it into records of at most 65,519 plaintext bytes, and the
  receiver feeds each `open` result to a `FrameDecoder`. RPC, blobs and resume work as on any
  other transport.
- **Order**: records must be opened in the order they were sealed. A lost, repeated or
  reordered record fails authentication; the session is then dead, and the device starts a
  new handshake. The relay keeps order on a socket, so this happens only across reconnects.
- **Limits**: a session refuses to seal or open past 2³²−1 records (Noise's nonce), which
  also needs a new handshake.
- `RelaySession.handshakeHash` is the same on both sides and can bind higher-level proofs to
  the session.

## Reconnecting

Relay sockets drop: networks change, the relay redeploys, phones sleep. Parties should:

- Reconnect with exponential backoff and full jitter (e.g. 0.5 s doubling to 30 s), prove the
  key again, and, as a host, send `peers` again in `auth`.
- Treat `presence {online: false}` and their own reconnects as the end of every session with
  that peer. The device starts a new handshake when it sees the host online. The host drops
  sessions it holds for a device that went offline or reconnected.
- Probe a socket that seems dead before dropping it: a forward to the party's own address,
  even an empty one, is always answered with `unreachable`. A Host that refuses a handshake is
  silent too, so silence alone doesn't prove the socket dead (ENG-968).
- Not resend records across sessions. The protocol layer above resumes (`packages/client`'s
  resume) as it does after any dropped connection.

A newer socket that proves the same key replaces the older one, which is closed with `4409`.
So a Daemon that restarts before its old socket times out takes over at once. Its linked
parties hear the replacement as `presence {online: false}` then `presence {online: true}`, so
they end their sessions with it and start new ones, as after any reconnect.

## Push

A phone that is asleep has no socket, so a host wakes it through APNs: it sends `wake` with
the device's APNs token and environment (`sandbox` for development builds, `production` for
TestFlight and the App Store), the device's **ticket**, and a payload sealed to the device
(HPKE, `relay/push.ts`). A host declares its own peers, so listing a device proves nothing;
the ticket does. The device signs it with its relay identity for one host:
Ed25519 over `"polaris-push-ticket/1\0" ‖ hostAddress ‖ "\0" ‖ environment ‖ "\0" ‖ token`
(`signPushTicket`), and hands it to that Host with its registration. The relay checks that the
ticket's key hashes to `peer` and signs this host's address, environment and token, so a
host can wake only devices that registered with it, at the token they gave it. It rate-limits
per host relay address (a reconnect doesn't refill the budget) and asks the push service
(`apps/site`'s `/api/push`) to deliver `{token, environment, payload}`. It answers `woken`:

| Outcome | Meaning |
|---|---|
| `sent` | APNs accepted it. |
| `unlinked` | No valid ticket from `peer` for this host; nothing was sent. |
| `rate-limited` | Over the host's wake rate, or APNs throttled it. |
| `unregistered` | APNs no longer knows the token: the host drops it until the device registers again. |
| `refused` | The push service refused it, e.g. a production token on a preview deployment. |
| `unavailable` | No push service configured, it is busy or down: try later. |

The relay sends `challenge {push: true}` only when a push service is configured.

**Requests to the push service** are `POST` with JSON `{token, environment, payload}` and three
headers: `x-polaris-timestamp` (Unix seconds), `x-polaris-nonce` (16 random bytes, base64url)
and `x-polaris-signature`, base64url HMAC-SHA256 under the shared secret over
`"polaris-push/1" \n method \n path \n timestamp \n nonce \n hex(SHA-256(body))`
(`signPushRequest` in `@polaris/protocol/relay`). The service refuses timestamps more than 60 s
off and nonces it has seen.

The relay's client offers `X25519MLKEM768` first (rustls on AWS-LC, `prefer-post-quantum`) and
plain X25519 beside it, so a recorded request, which carries the APNs token, stays closed to a later
quantum computer wherever the service's edge takes the hybrid group, as Vercel's does. An edge that
doesn't still connects.

**What it sees.** The relay sees the APNs token, the environment, the payload's size and when
wakes happen, and which host asked for which device. It cannot read the payload; it logs only
each wake's outcome and duration (`relay.wake`), never the token, payload or addresses. The push
service sees the token, environment and sealed payload, not who sent it.

### Live Activities (ADR 0088)

A host sends `live {peer, token, environment, ticket, slice, active, alert}` with its slice of a
device's Live Activity, sealed to the device; `slice: null` leaves the activity. The ticket is
the device's live ticket (`signLiveTicket`, context `polaris-live-ticket/1`), checked on every
frame; a bad one is answered `live-gone {token, outcome: "unlinked"}`. The relay keeps the
latest slice per (token, host) in memory only and sends the merged ContentState `{v: 1,
slices}`, ordered by host address, per (device, environment, token): a ticket from another
device for the same token makes another activity, so a host can't add to or evict a device's
slices. It sends that to the push service as `{token, environment, live: {event,
timestamp, state, alert}}`:

- routine updates at most once every 5 s per token (APNs priority 5), and within each host's
  update budget (below);
- a slice with `alert` (a new Needs You) at once, with the alert, spending the host's wake budget;
  over it, the slice goes as routine;
- past six hosts, the alerting host's slice is kept first, then those with `active` (work or
  Needs You), so an alert is never crowded out; the kept slices still go ordered by host address;
- a host's slice goes when it stops listing the device in `peers`, sends `slice: null`, or its
  socket has been gone `POLARIS_RELAY_LIVE_HOST_GONE_MS` (a sleeping host stops saying "working");
- APNs' `unregistered` ends the activity: every host with a slice in it hears
  `live-gone {token, outcome: "unregistered"}`.

**Update budget.** The 5 s interval is per activity, and a host can always make a new one: by
leaving and rejoining, or with a ticket for another token. So each routine update also spends one
from the budget of a host that changed the activity since its last push:
`POLARIS_RELAY_LIVE_UPDATES_PER_MINUTE` (120), with a burst of `POLARIS_RELAY_LIVE_UPDATE_BURST`
(30), per host relay address, so a reconnect doesn't refill it. 120 a minute is ten devices
updating every 5 s without a pause. It is apart from the wake budget, so a busy activity never
costs a host its notifications; alerts spend wakes, not this.

A host over its budget hears nothing: its slice is kept, and the update goes with whatever is
newest once a token is back (half a second at the default rate). Nothing is lost, so there is
nothing for a Daemon to do, and `live-gone` keeps its one meaning, that the token is no use. In an
activity with several hosts, any of those that changed it can pay, so one host over budget doesn't
hold the others back.

A host holds slices in at most `POLARIS_RELAY_MAX_PEERS` activities, and the relay in at most
`POLARIS_RELAY_MAX_LIVE_ACTIVITIES` (10,000). A host that disconnects keeps its slice for
`POLARIS_RELAY_LIVE_HOST_GONE_MS` (2 minutes), then the activity updates without it; a Daemon
that stops cleanly sends a last idle slice first. Slices are lost when the
relay restarts, and every host sends its slice again when it reconnects. The relay reads only
`active` and `alert`; each push logs `relay.live` with its outcome, host count and whether it
alerted, never the token or the slices.

| Variable | Value |
|---|---|
| `POLARIS_RELAY_PUSH_URL` | The push service, e.g. `https://polaris.lux.dev/api/push` |
| `POLARIS_RELAY_PUSH_SECRET` | The shared secret, the same value as the site's `POLARIS_PUSH_SECRET` for that environment: `openssl rand -base64 32` |
| `POLARIS_RELAY_WAKES_PER_MINUTE`, `POLARIS_RELAY_WAKE_BURST` | Per host relay address: 60 a minute, burst 20 |
| `POLARIS_RELAY_MAX_WAKES_IN_FLIGHT` | Wakes and Live Activity updates waiting on the service at once: 256 |
| `POLARIS_RELAY_MAX_LIVE_ACTIVITIES` | Live Activities the relay holds slices for at once: 10000 |
| `POLARIS_RELAY_LIVE_UPDATES_PER_MINUTE`, `POLARIS_RELAY_LIVE_UPDATE_BURST` | Routine Live Activity updates per host relay address: 120 a minute, burst 30. Each at least 1 |
| `POLARIS_RELAY_LIVE_HOST_GONE_MS` | How long a disconnected host's Live Activity slices stay: 120000 |

Set both push variables or neither; one without the other stops the relay at start.

## Gateways

A Polaris Gateway ([apps/gateway](../gateway/README.md)) holds a socket per active Host link,
each under the link's own relay identity, so a busy gateway needs far more than the 32 sockets
an address may hold. Its addresses can't be listed: Polaris Cloud's outbound addresses change
and are shared with other tenants. So a gateway proves a **gateway key** instead (ADR 0126).

- **Key**: an Ed25519 key pair today, apart from every relay identity. The gateway holds the private
  half (`POLARIS_GATEWAY_RELAY_KEY`); the relay lists the public half in
  `POLARIS_RELAY_GATEWAY_KEYS`, comma-separated, default none. A key is written with its
  algorithm, `ed25519:<base64url 32-byte public key>` (`gatewayKeyText`), so another algorithm
  (ML-DSA) can join later under its own prefix. Anything else in the list stops the relay.
- **Proof**: `auth` carries `gateway: {key, sig}`: the gateway key, written as in the list, and
  its base64url signature, by that key's algorithm, over
  `"polaris-relay/1 gateway\0" ‖ nonce ‖ address`, where `nonce` is this socket's challenge
  nonce and `address` the 22 ASCII bytes of the relay address `auth` proves
  (`proveGatewayKey` in `@polaris/protocol/relay/party`). The nonce is fresh per socket, so a
  proof is good on one socket only, and only with the party key that socket proved. A Host or
  device can't make one without the gateway's private key.
- **Cap**: a socket counts against its network address from its upgrade until `auth`. If its
  gateway proof is valid and the key is listed, it moves to that key's count, capped at
  `POLARIS_RELAY_MAX_CONNECTIONS_PER_GATEWAY` (1,024) whatever addresses its sockets come from,
  and frees its address slot.
- **Anything else is an ordinary client**: no proof, a key not listed or of an algorithm the
  relay doesn't know, a bad signature, a proof made for another socket's nonce or another
  address, or a key already at its cap. The socket stays on its address's count, and `auth`
  succeeds or fails on the party's own proof alone. A `gateway` field that isn't `{key, sig}`
  strings is malformed (`4400`).
- **Still per address**: new sockets per address (1/s, burst 20) are counted at the upgrade,
  before any proof, so they bind a gateway too; so do the per-socket rates, backpressure and
  sockets in all. While mid-handshake a gateway's sockets take address slots like anyone's.
- **Unchanged**: the party's relay identity, its address, routing and the end-to-end channel.
  The gateway key never touches Noise; the relay learns only that the socket belongs to a
  gateway it trusts.

`relay.connection` says `"gateway": true` for a socket counted under a gateway key. It never
logs the key.

## Limits and close codes

| Limit | Default | Env |
|---|---|---|
| Handshake timeout: accept to upgrade, plain requests included | 30 s | `POLARIS_RELAY_HANDSHAKE_TIMEOUT_MS` |
| Auth timeout | 10 s | `POLARIS_RELAY_AUTH_TIMEOUT_MS` |
| Idle timeout: no traffic, pongs included; the relay pings in between | 60 s | `POLARIS_RELAY_IDLE_TIMEOUT_SECONDS` |
| Messages per socket | 500/s, burst 1,000 | `POLARIS_RELAY_MESSAGES_PER_SECOND` |
| Bytes per socket | 8 MiB/s, burst 16 MiB | `POLARIS_RELAY_BYTES_PER_SECOND` |
| Largest message | 65,611 B | (wire format) |
| Linked devices per host | 64 | `POLARIS_RELAY_MAX_PEERS` |
| Bytes queued to a slow receiver before it is closed | 16 MiB | `POLARIS_RELAY_BACKPRESSURE_LIMIT_BYTES` |
| Sockets per network address, and mid-handshake per address without a trusted proxy | 32 | `POLARIS_RELAY_MAX_CONNECTIONS_PER_IP` |
| Sockets per gateway key, for sockets that proved it instead of the line above | 1,024 | `POLARIS_RELAY_MAX_CONNECTIONS_PER_GATEWAY` |
| New sockets per network address | 1/s, burst 20 | `POLARIS_RELAY_CONNECTS_PER_SECOND_PER_IP`, `…_CONNECT_BURST_PER_IP` |
| Sockets in all | 10,000 | `POLARIS_RELAY_MAX_CONNECTIONS` |

The idle timeout only drops dead sockets. The relay pings a quiet socket and any WebSocket client
answers, so an idle Daemon stays connected without sending anything itself (ADR 0080's
keepalive).

| Close code | Meaning |
|---|---|
| `4400` | Malformed or out-of-order message (the reason says which) |
| `4401` | Key proof failed (`auth-failed`), it was made for another relay (`other-relay`), or it names no relay and the relay refuses those (`unbound-proof`) |
| `4408` | No proof within the auth timeout |
| `4409` | Replaced by a newer socket with the same key |
| `4429` | Message or byte rate exceeded |
| `1009` | Message over the size limit |
| `1006` | Idle timeout, or the network dropped |

Refused upgrades get HTTP `429` (too many sockets, or too fast, from one address) or `503`
(the relay is full).

Sockets that have not upgraded are bounded too, before the relay has read a request:

- **In all**: as many may be mid-handshake as may be connected (`POLARIS_RELAY_MAX_CONNECTIONS`,
  at least 64). One more is closed unanswered and logged as `relay.refused` with `relay-full`.
- **Per network address**: `POLARIS_RELAY_MAX_CONNECTIONS_PER_IP`, counted apart from that
  address's open sockets, so one source can't fill the pool and keep everyone else out. One more is
  closed unanswered and logged with `too-many-connections`. This holds only without a trusted
  proxy: behind one, every socket comes from the proxy and the client's address isn't known until
  its request is read, so a share would throttle everyone at once.
- **In time**: a socket has 30 s (`POLARIS_RELAY_HANDSHAKE_TIMEOUT_MS`) from its accept to its
  upgrade, then it is closed. The one deadline covers every plain request it makes on the way, so a
  slow client can't renew its place request by request. A connection is also closed after 32 plain
  requests.

## Logging

One JSON line per socket on close (`relay.connection`): a random connection ID, role, whether
it authenticated, whether its proof was bound to this relay (`bound`), duration, frame and byte counts in and out, `unreachable` and `dropped`
counts, the close code and why the relay closed it. There are also `relay.start` and
`relay.refused {reason}` lines. Lines never contain payloads, relay addresses, keys or network
addresses. Network addresses are held in memory only while they have sockets open.

`endedBy` in `relay.connection` is `peer` when the party closed the socket, and otherwise
the relay's reason: `auth-failed`, `other-relay`, `unbound-proof`, `auth-timeout`, `rate-limited`, `replaced` or what was
malformed (the `44xx` codes above), `too-big` (1009), `protocol-error` (1002, a WebSocket
fault such as an unmasked frame), `idle` and `backpressure` (both dropped without a close
frame, 1006 to the party) or `shutdown` (1001, on SIGTERM). A line is written before its
close frame is sent.

## Running

```sh
cargo build --release                                      # from apps/relay: target/release/polaris-relay
PORT=8080 target/release/polaris-relay                     # PORT (default 8080), POLARIS_RELAY_HOSTNAME
docker build -f apps/relay/Dockerfile -t polaris-relay .   # from the repository root
docker run -p 8080:8080 polaris-relay
```

`rust-toolchain.toml` pins the toolchain, and rustup fetches it on the first build. AWS-LC is C and
assembly, so the build needs a C compiler too (no CMake, and no NASM on Windows).
`bun run --cwd apps/relay start` builds and runs it too. `PORT=0` binds a free port, reported
in `relay.start`.

| Variable | Value |
|---|---|
| `POLARIS_RELAY_WORKERS` | Threads that serve sockets, each its own event loop. Default: the machine's cores, at most 8. `1` serves everything on the main thread. |

TLS terminates in front of the relay: Railway's edge, or your own proxy. Behind a proxy, set
`POLARIS_RELAY_TRUST_PROXY=true` so per-address limits use the client's address from
`POLARIS_RELAY_CLIENT_IP_HEADER` (default `X-Real-IP`, which Railway's edge sets). Without that,
every client looks like the proxy. Without a proxy, leave it off: a client could then choose
its own address in that header.

| Variable | Value |
|---|---|
| `POLARIS_RELAY_TRUST_PROXY` | Read the client's address from the proxy's header. Default off. |
| `POLARIS_RELAY_CLIENT_IP_HEADER` | The header the proxy sets to the client's address. Default `x-real-ip`. |

The relay reads the header's last line and that line's last comma-separated hop, the one the
proxy wrote: name a header your proxy overwrites, or one it appends to (`X-Forwarded-For` behind
a proxy that appends). Never name one the proxy passes through untouched, or the client chooses
its own address. A missing header, or one whose last hop isn't an IP address, counts the
socket's peer address instead. The relay is one process with in-memory
state, so run a single replica; spreading parties across replicas needs shared routing (not
built).

Our Railway service builds `apps/relay/Dockerfile` from the repository root, health-checks
`/healthz`, and redeploys when `src/`, the Cargo files or the Dockerfile change. Those
settings (Dockerfile path, watch patterns, health check) live on the service: Railway reads
no file in this repository for them.

## Layout

One Cargo workspace: the relay (`polaris-relay`, `src/` and `tests/`) and its load generator
(`relay-bench`, `bench/`). `contract/` is the TypeScript suite that holds the relay to this
README (`@polaris/relay`).

| File | What |
|---|---|
| `wire.rs` | Addresses, the data frame header, control messages, key proofs and tickets. |
| `ws.rs`, `http.rs` | The WebSocket frame codec and the upgrade request. No WebSocket library. |
| `hub.rs` | Who is online and who may reach whom. |
| `conn.rs` | One socket's write side: its queue, direct writes, backpressure. |
| `session.rs` | One socket's read side: frames in, forwards out, control, timers, closing. |
| `server.rs` | Listening, the worker threads, admission, wakes and Live Activity deliveries. |
| `limits.rs` | Token buckets, push budgets per host, sockets mid-handshake, and the gate: sockets per address and per gateway key. |
| `live.rs`, `push.rs`, `events.rs`, `config.rs` | Live Activities, the push client, log lines, environment. |

## Tests

`bun run --cwd apps/relay test` runs the contract suite. Every test starts the release binary
as a process, configures it through this README's environment variables, and reads its log
lines from stdout. cargo builds the binary on first use (`contract/testing/binary.ts`), one
process at a time behind a lock the OS frees when its holder dies, since a first build may install the pinned toolchain;
`POLARIS_RELAY_BIN` names one built elsewhere, as CI does (turbo's `test` task passes it
through). The Daemon's and the Mobile App's relay tests start the same binary, so they need
cargo as well.

- `relay.test.ts`: two parties handshake and exchange protocol frames through a real relay
  socket, with checks that nothing they handed the relay and nothing it logged holds the
  plaintext or an identifier. Also linking, unlinking, presence, device and host reconnects,
  replacement, and the order of forwarded frames: mixed sizes in a burst, beside a refused
  forward, and before a party's `presence` offline. The hybrid handshake's records cross at
  their contract sizes (1,305 and 1,161 bytes), an init with the largest payload fills one
  record, and an init of the `/2` size is refused by the Host. The relay's clean `SIGTERM` exit
  is checked here too.
- `boundProof.test.ts`: old and new parties sign in to old and new relays in every pairing, as
  host and device. A relay in the middle that passes on another's challenge can't use a new
  party's answer there, and still can use an older party's or an older relay's, until the relay
  refuses unbound proofs or the party refuses to sign them.
- `push.test.ts`, `live.test.ts`: wakes and Live Activity updates reach a fake push service
  signed, only with the device's ticket for that host and within the rate (wakes across
  reconnects, Live Activity updates across tokens), and nothing they carry is logged.
- `abuse.slow.test.ts`: key proof failures, the auth timeout, malformed messages, size,
  message and byte rates, per-address socket caps, and gateway proofs: a valid one lifts the
  cap, a replayed, wrong-key or bad one doesn't, and each key has its own cap.
- `packages/protocol/src/relay`: the channel (tampering, replay, gaps, unlinked devices, wrong
  host key), the handshake (the known-answer vector on two implementations, ML-KEM-768 against
  NIST's ACVP vectors and Web Crypto, changed bits, a `/2` init) and the wire format.

`cargo test -p polaris-relay` runs the Rust tests: the units (wire, codec, hub, limits, Live
Activities), and in `tests/sockets.rs` what a WebSocket client library won't send: fragments,
frames cut across writes, protocol faults, pipelined HTTP and its bounds, a receiver that
stops reading, the idle ping and timeout, shutdown, and bound proofs: one made for another relay
is refused, and unbound ones are taken until the relay refuses them. `tests/push_tls.rs` reads the
ClientHello the push client sends. Property tests use the fixed seed in
`.cargo/config.toml`; `PBT_SEED` overrides it. CI's `relay` job runs them with `cargo fmt --check`
and clippy with warnings as errors.

`bun run licenses:check` judges every crate in `Cargo.lock` by `scripts/relay-licenses.json`, and
fails when the two name different crates: after a dependency change, run
`bun scripts/relayLicenses.ts audit`, then `bun run licenses`, from the repository root.

## The load generator

`relay-bench` starts a relay, drives it over its real wire protocol, and reports latency,
throughput, and the CPU and memory the relay process used. ADR 0104 has the measurements it
produced.

```sh
cargo build --release -p relay-bench
target/release/relay-bench list
target/release/relay-bench run --json results/relay.json
target/release/relay-bench compare results/before.json results/relay.json
```

`--target` is `relay` (this workspace's release binary, the default) or any command that
serves a relay on `$PORT`, run from the current directory. Each scenario starts a fresh relay
with the connection gate opened wide and its own origin listed, proves real Ed25519 keys bound to
it (unbound to a `--target` that doesn't ask), links pairs, and stamps every
frame with its send time; a frame lost, reordered or refused is a fault and fails the run.

| Scenario | Load | Answers |
|---|---|---|
| `interactive` | 200 pairs, 256 B at 20/s each way | The latency of ordinary traffic |
| `stream` | 40 pairs, 16 KiB at 120/s to the device, 64 B at 30/s back | Input latency beside a stream |
| `contend` | 100 pairs at 20/s beside 4 pairs flooding 64 KiB frames | Ordinary traffic's latency while bulk fills the relay's core |
| `storm` | 100 pairs at 20/s, 2,000 idle hosts, 300 parties a second connecting and leaving | Latency while the relay admits and drops sockets |
| `flood-small` | 32 pairs, 256 B as fast as they arrive | The frame-rate ceiling |
| `flood-large` | 8 pairs, 64 KiB as fast as they arrive | The byte-rate ceiling |
| `connect` | Sockets one at a time, then 64 at once | Socket open to `ready` |
| `idle` | 2,000 silent pairs | Memory per socket, idle CPU |

| Flag | What |
|---|---|
| `--scenario a,b` | Only these scenarios. |
| `--runs N` | N runs per scenario; each metric reports its median. |
| `--warm S` | S seconds of traffic before measuring. |
| `--threads N` | The load generator's threads (default 4). |
| `--quick` | Smaller sizes, for a smoke test. Not for numbers. |
| `--label`, `--json` | The result's name in tables, and where to write it. |

`relay_cpu_per_frame` is the relay process's user and system CPU time over the window, divided
by the frames it forwarded. `loadgen_cpu` near `--threads` × 100% means the load generator was
the limit, not the relay. The floods and `contend` run with the per-socket rates lifted, and a
load generator too slow to take what it floods is dropped at the backpressure limit, which the
run reports as faults: give it more cores than the relay.

### Getting numbers you can trust

Latency under load measures the machine as much as the relay. On a laptop with other work
running the percentiles swing by 10x between runs. What worked:

- A quiet Linux machine, the relay pinned to its own cores and the load generator to others:

  ```sh
  POLARIS_RELAY_WORKERS=1 taskset -c 2,3 ./relay-bench run --threads 2 --warm 15 \
    --target "taskset -c 0 ./polaris-relay" --label relay --json results/relay-1.json
  ```

- The builds under comparison interleaved over several rounds, and the median taken per
  metric, so drift in the machine falls on all of them.
- The same load generator binary and flags for every build.
- macOS is fine for throughput and CPU per frame, with one caveat: tokio registers sockets for
  write readiness as well as read, and kqueue wakes the relay for it where epoll would not, so
  the relay's CPU reads higher on a Mac than on Linux.

Linux arm64 binaries from a Mac:

```sh
docker run --rm -v "$PWD":/src -w /src -e CARGO_TARGET_DIR=/src/target/linux \
  rust:1-bookworm cargo build --release --workspace
```
