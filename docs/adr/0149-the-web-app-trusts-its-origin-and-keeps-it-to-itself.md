---
status: proposed
---

# The Web App trusts its origin and keeps it to itself

## Context

The Web App speaks end-to-end encrypted Noise to Hosts over the Polaris Relay, like the Mobile App
(ADR 0080). Unlike an installed app, a web page loads its code from the server on every visit, so
whoever serves it could ship code that uses the device key. Anything else on the same origin
shares its storage too: `apps/site` loads Vercel Analytics and Speed Insights on every page.

## Decision

- The Web App's origin is trusted code. It is served only from `app.polaris.lux.dev`, a static
  Vite build of the Desktop App's renderer (`apps/web`) behind a strict CSP that loads nothing
  from other origins. File names are versioned, and the entry script and its stylesheet are pinned by
  hash. Web Workers, the chunks they load and WebAssembly files are not: `worker-src 'self'` admits
  any script on the origin. `polaris.lux.dev/app` redirects there rather than rewriting, so the
  marketing site never shares its origin.
- The device's Noise key is a non-extractable WebCrypto key in IndexedDB.
- Next.js route handlers on that origin hold the OIDC refresh token in an `httpOnly` cookie; the
  page sees only short-lived access tokens and statements.
- Self-hosters serve the same bundle against their own Account Server and Relay.

## Considered Options

- Rewriting `/app` on `polaris.lux.dev`: a shorter URL, but any script on any marketing page
  could act on the user's Hosts.
- A pure static bundle with tokens in browser storage: simpler hosting, but the refresh token is
  readable by any script on the page.

## Consequences

Polaris Cloud's web hosting is now inside the trust boundary for Web App users: the Relay still
reads nothing, but a compromised deploy of `app.polaris.lux.dev` could act as the user's browser
on bound Hosts. So could a changed Worker or WebAssembly file alone, such as a poisoned cache entry:
the entry's pin doesn't cover them (V-482). The browser is a separate Linked Device the user can unlink at any time.
