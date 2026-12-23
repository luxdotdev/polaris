# Linked Devices and the Relay route

A Linked Device (the Mobile App) reaches this Host through the Polaris Relay (ADR 0080) with
Client power, once its Noise key is linked here (ADR 0083). The relay's contract is
`apps/relay/README.md`; the shared code is `@polaris/protocol/relay` and `relay/party`.

| File | What |
|---|---|
| `route.ts` | `RelayRoute`: the setting, the Host's keys, open links, `admit` (which handshakes get a session) and the RPCs behind `relayRoute.*` and `devices.*`. |
| `link.ts` | `RelayLink`: the socket to the relay. Key proof, `peers` on every connect and change, handshakes, reconnect with backoff and full jitter. |
| `session.ts` | `DeviceSession`: one device's Noise session as the ByteTransport the server's Wire runs over. |
| `pacer.ts` | Keeps sends under the rates the relay announced, so a large reply is slowed, not closed with 4429. |
| `store.ts` | `LinkedDevices`: `~/.polaris/linked-devices.sqlite` (0600), public keys only; unlinking keeps the row and deletes its push registration. |
| `keys.ts` | The Host's Ed25519 relay identity and X25519 Noise static key, in HostSecrets. |
| `settings.ts` | `~/.polaris/relay-route.json` (0600): on or off and the relay URL. No file is off. |
| `connection.ts` | `ConnectionDevice`: the server annotates a relay connection with its device; `actorOf` and `hello` read it. |
| `selftest.ts` | `polaris selftest`'s libsodium line. |
| `device.testing.ts` | A test device and a real relay process for tests; also a reference for the Mobile App. |

## Who gets in

- A handshake init is answered only when `admit` accepts it: its proven Noise key is a linked
  device's **and** it came from the relay address stored with that key, or it came from an
  open link's address and its payload carries a valid link proof. Anything else gets no reply,
  unless `RelayGuests` (a Teammate's device, `../shares/`) admits the key, the address and the
  init's payload.
- An accepted device gets a new connection on the same RPC server as the Unix socket, as a
  token-less Client annotated with `ConnectionDevice`; ADR 0078's token-less rule never grants
  anything on this route by itself.
- What that connection may call is an allowlist, `DEVICE_RPCS` and `DEVICE_COMMANDS` in
  `@polaris/protocol` (`deviceGrants.ts`): the Mobile App's own surface, exhaustive over the
  RPCs and Commands so a new one is refused until it is added. Unknown tags are refused.
  `StartSession` is also decided on its decoded payload (RX3-1): any PermissionMode, including
  `full-access` (ENG-458), no `origin`, effort or service tier, in place
  or a new Worktree off the default base. The check names every field, so a new one fails
  typecheck until it is decided; a payload that doesn't decode as a Command is refused.
- `devices.unlink` marks the device unlinked, sends `peers` without it and ends its session:
  the Wire's input ends and the connection's finalizers run. A phone can target only a browser;
  a browser cannot call it successfully, even on its own id.
- `devices.unlinkSelf` takes its caller from the connection. For a browser, the Host blocks the
  key immediately but keeps its relay address until the Wire writes that request's reply and
  closes the session. A feed arriving during that write cannot withdraw the address.

## Presence

`devices.list` and `devices.watch` give each device's `connectedSince`: when its open relay
session began, or null. The route records it when a session is served and clears it when the
session ends (`RelayLink`'s `ended`), and `devices.watch` sends the list again on each change,
link and unlink. Nothing polls: the relay's `presence` and the socket end sessions.

Push to Linked Devices (`devices.registerPush`, `wake`) is in `../push/README.md`.

## Linking

1. The Desktop App calls `devices.link` (needs the route on) and shows `linkString` as a QR
   code, then waits on `devices.awaitLink`.
2. The device decodes it (`decodeLinkString`), dials the relay with `linkIdentity(secret)`
   and starts a handshake to `hostNoiseKey` whose init payload is `encodeLinkRequest({ v: 1,
   address, name, proof: linkProof(secret, deviceNoiseKey, address) })`.
3. The Daemon checks the proof, replies, then stores the device and swaps the link's address
   for the device's in `peers`. `devices.awaitLink` returns the device. Storing it and
   closing the link (cancel, expiry, a newer link) take one lock, and storing happens only
   while the link is still open: a link that ends first links nothing.
4. The device closes that socket and dials as itself; from then on it handshakes normally.

A link is spent once the whole handshake succeeds: an init with a valid proof but a bad ML-KEM
key gets no reply and leaves it open. It is used once and expires after five minutes (`LINK_TTL_MS`). `devices.add` links a
device another Host already linked, from its relay address and Noise key.

## Web App access (ADR 0148)

`webApp/index.ts` owns one optional binding per Host. With the Relay route on, a Desktop App
with User access calls `webAppAccess.prepare`, posts the signed registration to the Account
Server, and passes `webAppAccess.enable` the Account and Host capability. Only the capability
goes in HostSecrets. On restart or a relay change, the Host re-registers with `PUT`. Each
retry signs a fresh registration. Replacing the binding, changing relays or disabling access
cancels the old request and its backoff.

Disable closes every browser locally without waiting for the Account Server. In the same
SQLite transaction as disabling or switching Accounts, the Host queues the old binding and
Host ID for removal. `webApp/removals.ts` retries `DELETE` with that binding's own capability
from HostSecrets, including after a restart. Success, 404 or 401 ends the remote work. Only
then does the Host discard the capability; failed local cleanup retries separately and cannot
undo a committed switch. A new capability for the same Account retires only the old secret.

`POST` creates a listing, never replaces one. Before returning a signature, `prepare` finishes
pending removals or reports that the old listing could not be removed. The Desktop App then
has nothing new to roll back. Listing retries back off from one second to one minute.

`webApp/issuer.ts` keeps one conditional long-poll for browser addresses and passkeys. The
addresses only let the relay deliver frames. A browser must prove its Noise key and present a
signed statement in its init. `webApp/statement.ts` verifies it synchronously against the pinned
issuer's cached JWKS. A miss refuses the handshake and schedules a bounded refetch. After the
hybrid handshake succeeds, `webApp/browsers.ts` records the browser and starts a Linked Device
connection. Only a later statement for that same connection can extend its deadline. The
connection never gets User access and cannot acknowledge announcements, call `shares.*` or
register push or Live Activity targets. A pinned issuer's 401 or 404 on the browser poll ends
all browser sessions, removes their relay peers and stops the feed, verifier and listing PUT.
`webAppAccess.status` keeps the configured Account with `connected: false` and
`needsAttention: "binding-gone"` until explicit disable or re-enablement, even across restarts.

`webApp/store.ts` keeps browsers apart from permanent links in the same SQLite file. First
admission and each passkey change (including all passkeys at binding) enqueue announcements
for Desktop and Mobile Apps. Only acknowledgement clears a browser arrival. At 128 pending
arrivals, new admissions wait for an acknowledgement; existing browsers can still renew.
Sealed arrival pushes are limited to three per rolling minute per issuer and person on this Host,
including across restarts. Passkey pushes do not spend that allowance.

The device list keeps at most the 16 most recent removals for 14 days, pruned on removal or
list without a timer. One compact record per restricted key outlives that history. Explicit unlink permanently blocks the
Noise key on the Host, even across bindings. After 14 days unused, the key can return only
with a passkey ceremony later than that deadline. Disable alone does not block a key.

With Web App access off there is no polling. Only a pending removal can wake the Host for
cleanup; without one there is no issuer traffic or timer. While on there is one JWKS refresh
timer, one long-poll with backoff, one timer for the next idle expiry and one per open statement.
Suspending the Relay route stops the feed, JWKS refresh and registration, not expiry or cleanup.
`webApp/model.tear.ts` checks SQLite against the model in `packages/spec/web-app-access.qnt`;
`webApp.slow.test.ts` exercises real relay handshakes and RPCs with an in-process Account Server.

## Lifecycle and cost

The route is off by default and costs nothing then: no socket, no timers, keys not read.
When on, the Daemon holds one WebSocket. Idle, it sends nothing: the relay pings and Bun
answers. A reconnect timer exists only while disconnected; a link's expiry timer only while
it is open. Sessions end with the socket, on `presence {online: false}`, on unlink and when
the same device handshakes again. A Linked Device has one session; a guest has one for each
identity it connects as, and a new handshake replaces only that identity's session.

## libsodium in the compiled Daemon

`noise-handshake` runs on `sodium-native`, whose loader resolves its prebuild from disk.
`patches/sodium-native@5.2.0.patch` requires each shipped platform's prebuild literally, so
`bun build --compile` embeds exactly one; `polaris selftest` checks it (`libsodium: ok`),
and runs the hybrid handshake's known answer on it and the bundled ML-KEM-768 (`ml-kem: ok`, ADR 0127).
