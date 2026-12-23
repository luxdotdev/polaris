# Web App origin (ENG-1705)

Run `bun run --cwd apps/web build`, then `bun run --cwd apps/web start` behind TLS. Deploy `server/public`, `server/.csp` and `server/.next` from the **same build**. Do not serve the Vite dev server as the Web App. The public root is a static Vite document, not a Next.js page. Its entry and CSS have SHA-384 integrity attributes. The policy permits only that entry script, WebAssembly compilation for the bundled crypto, local assets and connections to this origin and the configured Polaris Relay. No marketing scripts, analytics or extra origins.

Configure your reverse proxy to preserve the [Web App response headers](../README.md).

| Setting | When | Default |
| --- | --- | --- |
| `WEB_APP_ORIGIN` | runtime | `https://app.polaris.lux.dev` |
| `ACCOUNT_SERVER_ORIGIN` | build and runtime | `https://auth.polaris.lux.dev` |
| `WEB_APP_RELAY_ORIGIN` | build | `wss://relay.polaris.lux.dev` |
| `WEB_APP_CLIENT_SECRET` | runtime only | Required for the confidential `polaris-web-app` client |

Origins have no path or trailing slash. Register `${WEB_APP_ORIGIN}/api/auth/callback` with the Account Server. Keep the Web App on its own origin and disable logging of cookies and callback query strings at the proxy. Never expose the client secret to Vite.

## Polaris Cloud

The Vercel project `polaris-web` serves `app.polaris.lux.dev` and deploys `main` to production.

- **Build:** root directory `apps/web`, framework Next.js, build command `bun run build`, output directory `server/.next`, with files outside the root directory included.
- **Only one origin:** preview deployments, the Vercel Toolbar and Web Analytics are off, and `*.vercel.app` addresses need a Vercel sign-in (ADR 0149).
- **Secret:** `WEB_APP_CLIENT_SECRET` is set for Production only. The Account Server on Railway holds the same value, next to `WEB_APP_ORIGINS=https://app.polaris.lux.dev`. Change both together, then redeploy both: until they match, sign-in fails.

## Sign-in

`GET /api/auth/login` starts authorization code + S256 and asks the Account Server for a fresh passkey ceremony. Only the short-lived login transaction uses `SameSite=Lax` for the callback. Access, ID and rotating refresh tokens use Secure, HttpOnly, Strict, host-only cookies. `POST /api/auth/hosts` and `/api/auth/statement` serve the authenticated browser; there is no general proxy or token endpoint. Browser Web Locks serialize requests that can rotate the cookie. The browser keys belong to a single sign-in, identified by a hash of the verified issuer, subject and `sid`.

The callback runs outside those locks. Each callback chooses a new cookie namespace from its verified nonce, Account key and handle. Hosts and statement responses never set cookies. The page sends their generation and any opaque, one-minute cookie update back to `POST /api/auth/session` before using the response. The BFF checks the current cookies and authenticates the update with a key derived from the client secret, generation and original refresh cookie. Only that generation's cookies can be written, even if delivery of the commit itself races another callback. No shared BFF process or sticky routing is required. On opening, the page broadcasts a sign-in check before waiting for the lock. Other tabs re-read their generation from the BFF and close stale Host connections.

The first statement after a ceremony registers the browser; subsequent statements renew it without registering again. A 403 sends the user back to step-up. `POST /api/auth/logout` ends that sign-in and clears cookies even when the Account Server is unavailable. The browser deletes its IndexedDB record and tells other tabs to disconnect. Each tab clears the Web App origin's local storage and its own session storage, including unsent review feedback.

The Web App requires X25519 in WebCrypto. Only the public key and DH results cross into Noise. The separate Ed25519 key that proves a Relay address is not a Host credential. See ADRs 0148 and 0149 and `apps/accounts/README.md`.
