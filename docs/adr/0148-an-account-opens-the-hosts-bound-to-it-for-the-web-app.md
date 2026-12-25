---
status: proposed
amends: ADR 0112 (Accounts never decide access), ADR 0083 (linking only through the Desktop App)
---

# An Account opens the Hosts bound to it for the Web App

## Context

The Web App should feel like opening a URL and signing in: your Agent Sessions on every Host, with
no QR code and no per-browser setup. ADR 0112 kept Accounts out of access decisions so that a
breached Account Server could never reach a Host, and ADR 0083 links a Linked Device only through
the Desktop App. Neither allows a seamless browser sign-in.

## Decision

- Web App access is a Remote Access route of its own, off by default per Host. The user turns it
  on from the Desktop App, which binds the Host to one person ID on one Account Server (pinned
  issuer). Hosts never trust "any Account".
- Turning it on registers the Host (name, relay address, Noise static key) with the Account
  Server, which lists it to the Web App.
- A new binding requires a fresh passkey assertion for that signed registration and the requesting
  Desktop App sign-in. It works once within five minutes. A GitHub session and a passkey on file
  are not proof. Otherwise someone with just GitHub access could bind their own recovery Host.
- GitHub sign-in alone enrolls a first passkey only before the Account has ever bound a Host.
  After that, losing every passkey requires approval in a Desktop App with User access on a Host
  bound before recovery began and still bound at completion. No Linked Device can approve. With
  no bound Host there is no fallback, even if the last Host was removed.
- Account Settings starts a rate-limited, ten-minute WebAuthn registration and shows a short code.
  Entering it in the Desktop App asks that Host's Daemon to sign the issuer, person, Host, challenge
  and expiry with the binding's relay identity. The Account Server checks the capability and the
  signature and accepts one registration in the initiating browser sign-in. Recovery replaces all
  lost passkeys, revokes every Web App grant and browser key and ends every browser sign-in,
  including the one recovering. Native app sign-ins stay. Each bound Host announces the replacement
  as a passkey added through recovery and the removals to the Desktop App and Mobile App.
- A browser makes a non-extractable key and asks the Account Server for a statement binding it to
  the person. A statement that opens a Host requires a passkey on the Account, not GitHub sign-in
  alone. The Host admits the browser as a Linked Device when the statement verifies against the
  pinned issuer's JWKS and names the bound person; no Desktop App approves it.
- Each new browser shows in every Host's device list and notifies the Desktop App and Mobile App.
  Unlinking there cuts it off at once; revoking in the Account portal stops new statements, so it
  ends within 15 minutes. A browser key unused for 14 days expires; signing out deletes it.
- The Web App acts with a Linked Device's power (approve, send Turns, start Agent Sessions, change
  Host Settings). It never holds User access and cannot add devices or approve Desktop Apps.
- While Web App access is on, the Host long-polls the Account Server for its person's browser
  relay addresses and lists them with the relay; it never polls while the route is off. This is
  the control path only; frames never pass through the Account Server.
- A Host that gets no valid answer from the Account Server keeps admitting the browsers it knows for
  15 minutes after the last one, the longest life of a statement. Then it lists none with the relay,
  ends their sessions, and refuses new statements and renewals until the Account Server answers
  again. It can't learn of a revocation while it is cut off, and a browser that still reaches the
  Account Server could otherwise renew without end (ENG-1643, V-474).
- The Account Server grows into an OIDC provider with a hosted portal (passkeys, devices, bound
  Hosts, sign-ins); the Web App and Desktop App are its OIDC clients; the Gateway stays a
  resource server of it. It stays off the data path.

## Considered Options

- Account sign-in, then an enrolled Desktop App approves each browser (ADR 0112 as written): safe,
  but every new browser waits on a desk machine.
- QR or link string only, as for the Mobile App: no Account needed, but not "sign in at a URL".

## Consequences

On Hosts bound for Web App access, the Account Server is now trusted with access: a breached
Account Server, or a stolen Account with its passkey, reaches them with a Linked Device's power,
and it could list a fake Host to the Web App. Per-Host opt-in, the passkey requirement, the
new-device notification and the never-User-access rule bound that. Hosts not opted in are
unaffected, and ADR 0112 still holds for Shares and Teammates.
