---
status: proposed (ENG-1643, ENG-1806)
amends: ADR 0080
---

# A relay proof names its relay, and the nonce asks for it

## Context

A party proves its relay identity by signing the relay's nonce and its role (ADR 0080). Nothing in
those bytes names the relay, and a device uses one identity on every relay its Hosts use. So a
malicious relay a device dials can open a socket to another relay, pass on that relay's nonce as
its own, and sign in there with the answer (V-221). It then holds the party's address on the other
relay: it sees which peers are online, receives their sealed records and displaces the real
socket. Noise still protects what the records say, and no session can be taken over.

Released apps and the deployed relay speak the unbound form and can't change at once, so the fix
must be negotiated. The attacker is the relay, so it is the one that would remove an offer.

## Decision

- **A bound proof** signs the nonce, the role and the relay's origin as the party dialled it
  (`wss://host[:port]`), under its own context string. `auth.relay` carries that origin.
- **The relay knows its own names** from `POLARIS_RELAY_ORIGINS`. It never derives them from the
  `Host` header, which the attacker sends. With none set it behaves as before.
- **The offer is in the nonce.** A relay that takes bound proofs starts its nonces with
  `PLRBIND1`, leaving 192 random bits. TLS 1.3 marks its server random the same way against
  downgrades. A new party that sees the prefix signs only the bound form. The attacker can't
  remove the prefix, because the relay that made the nonce verifies against it unchanged.
- **Unbound proofs are still taken** without `auth.relay`, for released apps, until the relay's
  operator refuses them (`POLARIS_RELAY_UNBOUND_PROOFS=refuse`). `relay.connection` says whether
  each proof was bound, so the operator can see who would be closed.
- **A party signs an unbound proof only for a nonce without the prefix**, and only while its
  setting says `sign` (`UNBOUND_PROOFS`, one constant for every party). Told to `refuse`, it
  closes the socket and signs nothing.
- **A party signs only 32-byte nonces**, whatever the relay.
- **Every party signs this way**: devices, the Web App, Hosts, the Gateway's links and the load
  generator. None has a second code path that signs unbound on request.
- The Polaris Gateway's Host links prove themselves the same way. Its gateway proof stays as it is:
  it covers the address that the same `auth` proves, so it is no use without that proof.

## What is protected, and what isn't yet

The attack needs a party that signs a nonce unbound and a relay that takes the answer.

| Party | Relay the nonce came from | Replay | Closed by |
|---|---|---|---|
| New | New, origins set | Refused, even when the malicious relay hides or rewrites everything it can | |
| New | Old, or origins not set | **Still works** | That relay setting its origins, or the party refusing unbound proofs |
| Old | New or old | **Still works** | That relay refusing unbound proofs, or the party updating |

- **Nothing changes in production until the relay is deployed with `POLARIS_RELAY_ORIGINS`.**
  Until then every party signs unbound, to `relay.polaris.lux.dev` too.
- After that, a party is protected at that relay once it is updated. Updating the relay doesn't
  protect an old app: the relay can't tell its own answer from a replayed one.
- A new party can't be talked down on a new relay's nonce. It does sign an old relay's nonce
  unbound, and it can't warn, since an honest old relay looks the same.
- A self-hosted relay is covered only when its operator updates it and sets its origins.
- **The window is the unbound proof, and it has two switches.** The relay's closes the third row
  for that relay and locks out every older app, so it waits until few connect. The party's closes
  the second row at every relay and locks the party out of relays that haven't set their origins,
  so it waits until ours has, and needs a way for the user to allow an older relay by name. The
  relay README has the order. When both are thrown everywhere, the unbound form can be deleted.
- **No downgrade is left to the relay in the middle.** It can send a nonce without the prefix and
  get an unbound answer, but only for that nonce, and a relay with origins never makes one. What
  it gains is what the table already gives it at relays that haven't set their origins.
- An origin is a name, not a key. Whoever controls the relay's DNS name and a certificate for it is
  that relay, as before.

## Considered Options

- **Offer the bound form in a `challenge` field.** The malicious relay drops the field and the party
  signs unbound: no better than today while unbound proofs are taken.
- **Remember which relays offered it.** The party remembers the relay it dialled, which is the
  malicious one and never offered.
- **Bind to a relay key.** The party would need the key from somewhere the relay can't forge, so
  links would have to carry it. The dialled origin is already in every link and TLS proves it.
- **Take the origin from the `Host` header.** The attacker dials the other relay with its own name
  in it, and the proof matches.
- **One relay identity per relay.** An answer for one relay would then be no use at another,
  with no help from either relay. But a Host lists a device by its one address, so every link
  made so far would have to be made again.
- **Refuse unbound proofs in parties now.** No released relay asks for bound ones, ours included,
  so every updated party would stop connecting.
- **Send bound and unbound proofs together.** The unbound one is what gets replayed.
- **A new path or wire version for bound proofs only.** The old path must stay for released apps,
  and an attacker takes the challenge from there. A new party would sign it unless its nonce were
  marked, which is this decision.
