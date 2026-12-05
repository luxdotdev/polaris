---
status: proposed (ENG-1214)
amends: ADR 0124
---

# The relay lifts the gateway's socket cap for a proven gateway key, not an address

## Context

ADR 0124 left the relay unchanged, but a gateway holds a relay socket per active Host link, and
the relay caps sockets at 32 per network address. Task L exempted listed gateway addresses
(`POLARIS_RELAY_GATEWAY_ADDRESSES`). Polaris Cloud runs on Railway's Hobby plan: its outbound
addresses change and are shared with other tenants, so there is no address to list, and listing
a shared one would lift the cap for strangers too.

## Decision

- A gateway holds a **gateway key**, apart from every link's relay identity. On each link socket
  its `auth` carries `gateway: {key, sig}`: a signature over `"polaris-relay/1 gateway\0"`, the
  socket's challenge nonce and the relay address that `auth` proves. The nonce makes a proof good
  on one socket only; the address ties it to that link. A Host or device can't forge one.
- The relay lists trusted public keys (`POLARIS_RELAY_GATEWAY_KEYS`). A socket counts against
  its address until `auth`; a valid proof moves it to its key's count, capped at
  `POLARIS_RELAY_MAX_CONNECTIONS_PER_GATEWAY` (1,024) from any address. Anything else, including
  a full key, is an ordinary client. New sockets per address, per-socket rates and the relay's
  total still apply.
- The proof changes only the cap. Routing, the link's relay identity and Noise session are
  untouched, and the relay still reads nothing.
- The address exemption is removed with no migration: the user base is small and known, and
  `POLARIS_RELAY_GATEWAY_ADDRESSES` is simply no longer read.
- **Algorithm agility.** Keys are written with their algorithm, `ed25519:<base64url>`, in the
  relay's list, in the gateway's secret and in the proof. Ed25519 is enough here: the proof
  authorises a cap exemption, not confidentiality, so a future quantum forger gains sockets,
  not traffic. Post-quantum is a goal (ENG-1215 plans a hybrid X25519 + ML-KEM-768 handshake);
  ML-DSA can join under its own prefix, with no config or wire break, and a relay that doesn't
  know a prefix treats the proof as absent.

## Considered Options

- Keep the address exemption and buy static IPs (Railway Pro): addresses may still be shared
  with other tenants, a region move changes them, and both sides must be updated together.
- Raise the per-address cap for everyone: weakens the relay's main abuse limit.
- Prove the gateway on the upgrade request (a header with a timestamp): replay protection
  would need a nonce cache; the challenge nonce already gives it.
- Treat a bad proof as a failed `auth` (4401): a misconfigured key would take every link down
  instead of falling back to the ordinary cap.
