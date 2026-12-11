# Account Server (`@polaris/accounts`)

An Account Server holds Accounts for sharing and team work: it signs people in with GitHub, vouches
for their devices with short-lived statements, finds people by login, and carries Invites between an
owner and a Teammate. It never decides what anyone may do on a Host and is never on the data path
([ADR 0112](../../docs/adr/0112-accounts-vouch-for-people-hosts-decide-access.md); terms are
CONTEXT.md's Sharing section).

One Bun process serves [Better Auth](https://better-auth.com) under `/api/auth` (GitHub sign-in, the
JWT plugin's JWKS with key rotation, Bearer sessions, the device authorization flow, and OAuth for
Remote Agents), a few browser pages (`/sign-in`, `/device`, `/oauth/sign-in`, `/oauth/consent`,
`/remote-agents`), and the Polaris API under
`/v1` (an Effect `HttpApi`), on Postgres through Drizzle.

**This README is the contract.** Daemons, Clients and Extensions code against it; change it here
first.

## Polaris Cloud and self-hosting

| | Polaris Cloud | Self-hosted |
|---|---|---|
| Account Server (issuer) | `https://auth.polaris.lux.dev` | your `BETTER_AUTH_URL` |
| Polaris Relay | `wss://relay.polaris.lux.dev/v1` | your relay ([apps/relay](../relay/README.md)) |
| Polaris Gateway | `https://mcp.polaris.lux.dev` | your gateway ([apps/gateway](../gateway/README.md)), named in `MCP_RESOURCES` |
| GitHub | github.com, Polaris's OAuth app | your OAuth app on github.com or GitHub Enterprise Server |
| Postgres | Polaris's | your own |

`https://auth.polaris.lux.dev` is the issuer every Client uses by default; a self-hosting team points
its Clients at its own. Invites and finding people work only within one Account Server, and a Host
trusts only the issuer pinned on each Share.

## Contract

The issuer `{iss}` is the server's origin, exactly `BETTER_AUTH_URL` (no path, no trailing slash).
Bodies are JSON. Errors are JSON with a `_tag` (`Unauthorized` 401, `PersonNotFound` 404,
`InviteNotFound` 404, `InviteClosed` 409, `InvalidInvite` 400, `CommitEmailNotAllowed` 400,
`InvalidGrant` 400, `InvalidResource` 400, `RemoteAgentNotFound` 404; a body
that doesn't match the schema is 400). The OAuth endpoints under `/api/auth` answer errors as
OAuth does (`{error, error_description}`).

### Statements

A statement is an EdDSA (Ed25519) JWT, valid 15 minutes, binding a person to one device's relay key:

```json
{
  "iss": "https://auth.polaris.lux.dev",
  "aud": "https://auth.polaris.lux.dev",
  "sub": "<personId>",
  "iat": 1794862973,
  "exp": 1794863873,
  "cnf": { "noiseKey": "<base64url X25519 static public key, 43 chars>" },
  "login": "octocat",
  "name": "The Octocat",
  "avatarUrl": "https://avatars.githubusercontent.com/u/583231",
  "commitEmail": "octocat@github.com"
}
```

Verify it against the JWKS at `{iss}/api/auth/jwks`, fetched over TLS from the issuer pinned on the
Share; the header's `kid` names the key. Keys rotate every 30 days and a retired key stays in the
JWKS for 7 more, so cache the JWKS but refetch on an unknown `kid`. `avatarUrl` may be `null`.

### Signing a device in

A device ends up with a **session token**, sent as `Authorization: Bearer <token>`. Sessions last 7
days and renew while used.

- **With a browser (Desktop App, Mobile App): authorization code with PKCE (RFC 8252).**
  1. Make a `code_verifier` (43–128 characters of `A–Z a–z 0–9 - . _ ~`) and its
     `code_challenge = base64url(SHA-256(code_verifier))`, and a random `state`.
  2. Open `{iss}/sign-in?redirect_uri=<uri>&state=<state>&code_challenge=<challenge>&code_challenge_method=S256`
     in the user's browser. `<uri>` is `http://127.0.0.1:<port>/…`, `http://localhost:<port>/…` or
     `http://[::1]:<port>/…` (prefer a loopback listener on the Desktop App), or `polaris://…`
     (the Mobile App). The Product Telemetry dashboards use the same flow with the exact
     `TELEMETRY_ADMIN_REDIRECT_URI` below. `http://localhost:3000/telemetry/sign-in/callback` is
     reserved for local development and is allowed only with `NODE_ENV=development`. Anything
     else, or a missing `state` or S256 challenge, is refused.
  3. The server records a pending sign-in bound to that browser (a cookie), always sends the browser
     through GitHub for it, and then redirects to `<uri>?code=<code>&state=<state>`. It never puts a
     token in a redirect. Check `state`.
  4. `POST {iss}/v1/sign-in/token {code, code_verifier}` gives `{token}`, the session token. A code
     works once, for 60 seconds, and only with its own verifier; a wrong verifier spends it. Anything
     else is 400 `InvalidGrant`.

  `/sign-in/done`, where GitHub returns the browser, issues a code only for a pending sign-in this
  browser started, and only after a GitHub sign-in newer than it.
- **Without one (fallback).** Better Auth's device authorization flow:
  `POST {iss}/api/auth/device/code {client_id}` gives `user_code` and `verification_uri_complete`
  (`{iss}/device?user_code=…`) for the user to open on any signed-in browser; poll
  `POST {iss}/api/auth/device/token {grant_type: "urn:ietf:params:oauth:grant-type:device_code",
  device_code, client_id}` no faster than every 5 s until it returns `{access_token}`, the session
  token. Codes expire after 15 minutes.

Sign out with `POST {iss}/api/auth/sign-out` and the Bearer token. Signing out, revoking the
session (`POST {iss}/api/auth/revoke-session`), its expiry, or deleting the person takes every device
that accepted an Invite with that session off its Share (see Devices long-poll).

### Endpoints

| | Auth | Request | Response |
|---|---|---|---|
| `POST /v1/sign-in/token` | none | `{code, code_verifier}` | `{token}` |
| `POST /v1/statements` | Bearer | `{noiseKey}` | `{jwt}` |
| `GET /v1/people?login=` | Bearer | | `{personId, login, name, avatarUrl}`: whoever holds `login` on GitHub now, if they have an Account here |
| `GET /v1/me` | Bearer | | `{personId, login, name, avatarUrl, commitEmail, commitEmails}` |
| `PUT /v1/me` | Bearer | `{commitEmail}` | as `GET /v1/me` |
| `POST /v1/invites` | Bearer (owner) | `{inviteeLogin, share, host, role, expiresAt}` | `{inviteId, hostCapability, relayUrl}` |
| `GET /v1/invites` | Bearer (teammate) | | `[{inviteId, owner, share, host: {name}, role, expiresAt}]` |
| `POST /v1/invites/{id}/accept` | Bearer (teammate) | `{relayAddress, noiseKey}` | `{host, share, role, owner}` |
| `POST /v1/invites/{id}/decline` | Bearer (teammate) | | 204 |
| `GET /v1/shares/{inviteId}/devices` | Capability | `?wait=` seconds | `[{personId, relayAddress, noiseKey, statement}]` |
| `DELETE /v1/shares/{inviteId}/devices` | Capability | | 204 |

where `share` is `{id, title, kind: "session" | "constellation"}`, `host` is
`{name, relayAddress, noiseKey, relayUrl}`, `role` is `"contributor" | "commenter"`, `owner` is a person as
`GET /v1/people` returns it, and times are ISO 8601.

- **Identity.** A person is one GitHub account (its numeric ID), never an address: two GitHub
  accounts are never merged, and a login is resolved through GitHub (with the asker's token) so a
  login someone renamed away from never reaches them. Login, name and avatar are refreshed from
  GitHub at every sign-in.
- **Commit email.** `commitEmails` lists the person's verified GitHub addresses (primary first,
  read with the `user:email` scope) and GitHub's noreply address, `ID+login@users.noreply.<host>`.
  `commitEmail` defaults to the primary verified address, else the noreply one; `PUT` takes only an
  address from `commitEmails`. It is in every statement.
- **Invites.** `expiresAt` must fall within the next 30 days; a pending Invite lapses then
  (`InviteClosed` with `status: "lapsed"`). `inviteeLogin` is resolved through GitHub at invite
  time and the Invite records that person's GitHub ID: only they see or answer it, whatever their
  login becomes; anyone else gets 404. Accepting registers the accepting device under the session it
  accepted with; each further device of the Teammate accepts the same Invite again to join the list. Declining an accepted Invite leaves the Share and empties
  the list. The Account Server keeps no Share expiry of its own: the Host enforces and renews it.
- **Relay URL.** `host.relayUrl` is the relay the owner's Host is reachable on. It is optional on
  `POST /v1/invites`; absent or null means Polaris Cloud. It must be `wss://`, or `ws://` on a
  loopback host (`localhost`, `127.0.0.0/8`, `[::1]`), with no username or password; anything else
  is 400 `InvalidInvite` naming the problem. It is stored as sent and returned, `null` when absent,
  by `POST /v1/invites` and in the accept answer's `host`.
- **The host capability** is returned once, at creation; the server keeps only its SHA-256. Send it
  as `Authorization: Capability <hostCapability>`. It reads only its own Share and works until
  `DELETE` revokes it, after which it is 401 and the Invite can't be accepted.
- **Devices long-poll.** The list is empty until the Invite is accepted, and again once declined.
  A device leaves it when the session it accepted with ends (sign-out, revocation, expiry), so no
  statement is issued for it again and the last one lapses within 15 minutes.
  Each response carries an `ETag`. Send it back as `If-None-Match`: the server answers as soon as the
  list changes, or `304` after `wait` seconds (default and at most 60; `0` answers at once). The
  `ETag` also rolls over every 5 minutes so a waiting Host always holds statements with at least 10
  minutes left. Waiting requests on one instance wake at once; across instances within 5 s.

### MCP OAuth for Remote Agents

The Account Server is the OAuth 2.1 authorization server for the Polaris Gateway
([ADR 0124](../../docs/adr/0124-the-polaris-gateway-reads-remote-agent-traffic.md),
[apps/gateway](../gateway/README.md)). A Remote Agent (a cloud agent's MCP client) signs the
person in here and gets tokens bound to one gateway's resource. The Account Server still
decides nothing on a Host and carries no traffic: the gateway and each Host verify the token
themselves, against the JWKS above. Each OAuth client is its own Remote Agent.

It is Better Auth's `mcp()` plugin (`@better-auth/mcp`, on the OAuth provider) with `cimd()`
(`@better-auth/cimd`, metadata profile `mcp-2026-07-28`) beside the `jwt()` plugin already
here, which signs the tokens with the statements' keys.

- **Discovery.** `GET {iss}/.well-known/oauth-authorization-server` (RFC 8414; the
  path-inserted `/.well-known/oauth-authorization-server/api/auth` answers the same) names the
  `authorization_endpoint`, `token_endpoint`, `revocation_endpoint` and `jwks_uri`, with
  `issuer: {iss}`, `code_challenge_methods_supported: ["S256"]`,
  `grant_types_supported: ["authorization_code", "refresh_token"]`,
  `scopes_supported: ["agent", "offline_access"]` and
  `client_id_metadata_document_supported: true`. Clients read the endpoints from it and never
  hard-code them. The gateway's RFC 9728 document points here.
- **Clients: Client ID Metadata Documents only.** A client's `client_id` is the HTTPS URL of
  its metadata document, which the server fetches and caches (up to an hour, less when its
  `max-age` says so). The fetch is HTTPS only, refused unless every DNS answer for the host is a
  public address, tries each answer in turn (IPv4 first), follows no redirect, reads at most
  64 KiB and gives up after 5 s. It must name `client_name` and `redirect_uris`; `client_uri` and `logo_uri` are
  shown on the consent page. Clients are public (`token_endpoint_auth_method: "none"`) and use
  PKCE S256. There is no dynamic client registration and no pre-registered client.
- **The resource.** A request must name `resource` (RFC 8707), and it must be one the server
  was configured with (`MCP_RESOURCES`; Polaris Cloud: `https://mcp.polaris.lux.dev/mcp`).
  Tokens are issued for that resource only: no token for the Account Server's own API is ever
  issued to an OAuth client, and a session token is never one.
- **Signing in and consent.** `/oauth/sign-in` signs the person in with GitHub (a browser
  already signed in here skips it); `/oauth/consent` then names the client (its `client_name`,
  which is self-asserted, beside the host of its `client_id` and its logo; the redirect's host
  when it differs, or that it finishes in an app on this computer for a loopback redirect), the
  signed-in login, the gateway, and what consenting means: *this agent can start and follow
  agent sessions on the hosts where you turned remote agents on, and <gateway host> can read
  what it sends and receives*. Any HTTPS metadata document is accepted; there is no allowlist.
  Consent is asked once per client and resource, and again after it is removed.
- **Access token.** An EdDSA JWT, header `typ: "at+jwt"` and the signing key's `kid`, valid
  **15 minutes** (`accessTokenExpiresIn: 900`):

  ```json
  {
    "iss": "https://auth.polaris.lux.dev",
    "aud": "https://mcp.polaris.lux.dev/mcp",
    "sub": "<personId>",
    "azp": "https://claude.ai/oauth/polaris-client.json",
    "client_name": "Claude",
    "scope": "agent offline_access",
    "iat": 1794862973,
    "exp": 1794863873,
    "jti": "<random>"
  }
  ```

  `iss` is the issuer exactly, as in a statement, and `sub` the same person ID. `azp` is the
  client id and `client_name` its display name when the token was issued (a custom claim, so
  a Host names the agent without fetching anything). `scope` holds `agent`. It carries no
  login, email or commit email. `@polaris/protocol`'s `RemoteAgentTokenClaims` is this shape.
- **Refresh token.** Opaque, 30 days, rotated on every use (a rotated one is honoured for 30 s
  more, for a client that retries), issued with `offline_access`. It dies when the person
  removes the agent, signs out the browser session they connected it in or everywhere, or
  deletes the Account. The browser session merely expiring leaves it.
- **A statement is never a token, and the reverse.** A statement has no `typ: "at+jwt"`, no
  `azp` and `aud` = the issuer; a Host refuses it as an access token, and refuses an access
  token as a statement (no `cnf`).

#### The registration token

A Desktop App registers Hosts with a gateway. It must not hand the gateway its session token,
so it asks for a token only the gateway's Host registry accepts:

`POST /v1/remote-agents/registration {resource}` with the Bearer session token gives `{jwt}`:
an EdDSA JWT, header `typ: "polaris-registration+jwt"`, valid 5 minutes, with `iss`,
`aud` = `resource`, `sub` = the person ID and `scope: "hosts"`
(`GatewayRegistrationClaims`). `resource` must be one of `MCP_RESOURCES`, else 400
`InvalidResource`. No Host admits it and `/mcp` refuses it.

#### Remote Agents

What the Desktop App's Remote agents row (Settings › Hosts › a host › Remote access) lists and revokes, with the Bearer session token:

| | Request | Response |
|---|---|---|
| `GET /v1/remote-agents` | | `[{agentId, clientId, name, uri, logoUri, resource, scopes, connectedAt, lastUsedAt}]`, newest use first |
| `DELETE /v1/remote-agents/{agentId}` | | 204 |
| `POST /v1/remote-agents/registration` | `{resource}` | `{jwt}` |

- One entry per consent: a client the person let in, for one resource. `agentId` is the
  consent's opaque ID; `clientId` is the metadata document URL (the token's `azp`), which a
  Host shows beside the sessions that agent started; `name`, `uri` and `logoUri` are the
  client's metadata as last fetched (`uri` and `logoUri` may be `null`).
- `connectedAt` is when the person consented; `lastUsedAt` when a token was last issued to it
  (`null` before the first), so at most 15 minutes behind its real use.
- `DELETE` removes the consent and every refresh token of that client for that person, then
  answers 204; an unknown or someone else's `agentId` is 404 `RemoteAgentNotFound`. The agent's
  last access token still verifies until its `exp`, so the agent is cut off on every Host
  **within 15 minutes**; turning the route off on a Host cuts it there at once. Connecting
  again asks for consent again.
- Signing out everywhere (`/api/auth/revoke-sessions`), signing out or revoking the browser
  session an agent was connected in, or deleting the person removes those agents the same way.
  Better Auth's own `POST /api/auth/oauth2/delete-consent` removes only the consent: the refresh
  tokens keep working, so use `DELETE` here.
- `{iss}/remote-agents` is the same list as a page for a signed-in browser, with Disconnect.

## Running it

### Configuration

| Variable | Required | |
|---|---|---|
| `BETTER_AUTH_URL` | yes | The public origin, which is the issuer. Polaris Cloud: `https://auth.polaris.lux.dev`. |
| `DATABASE_URL` | yes | Postgres, e.g. `postgres://user:pass@db:5432/accounts`. Migrations run at start. |
| `BETTER_AUTH_SECRET` | yes | 32+ random bytes (`openssl rand -base64 32`); encrypts the JWKS private keys and signs cookies. Changing it orphans the keys. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | yes | The GitHub OAuth app. |
| `GITHUB_URL`, `GITHUB_API_URL` | no | GitHub Enterprise Server: `https://git.example.com` and `https://git.example.com/api/v3`. Default github.com. |
| `PORT` | no | Default 3000. |
| `TRUSTED_ORIGINS` | no | Comma-separated extra origins allowed to call Better Auth from a browser. |
| `TELEMETRY_ADMIN_REDIRECT_URI` | no | Set to `https://polaris.lux.dev/telemetry/sign-in/callback` to allow this exact HTTPS callback for the site's telemetry admin sign-in. Unset refuses the HTTPS callback. |
| `MCP_RESOURCES` | no | Comma-separated gateway resources tokens may be issued for, e.g. `https://mcp.polaris.lux.dev/mcp`: `https://` (or `http://` on loopback), no query or fragment. Unset turns MCP OAuth, its pages and the Remote Agents API off (404). |

### A GitHub OAuth app

On GitHub: Settings → Developer settings → OAuth Apps → New OAuth App (or an organisation's).
Homepage URL is `BETTER_AUTH_URL`; Authorization callback URL is
`{BETTER_AUTH_URL}/api/auth/callback/github`. Generate a client secret. The server asks for
`read:user` and `user:email`. A GitHub App works too if it has "Email addresses: Read-only".

### With Docker

From the repository root:

```sh
docker build -f apps/accounts/Dockerfile -t polaris-accounts .

docker network create polaris-accounts
docker run -d --name accounts-db --network polaris-accounts \
  -e POSTGRES_USER=accounts -e POSTGRES_PASSWORD=change-me -e POSTGRES_DB=accounts \
  -v accounts-db:/var/lib/postgresql/data postgres:17-alpine

docker run -d --name accounts --network polaris-accounts -p 3000:3000 \
  -e BETTER_AUTH_URL=http://localhost:3000 \
  -e DATABASE_URL=postgres://accounts:change-me@accounts-db:5432/accounts \
  -e BETTER_AUTH_SECRET="$(openssl rand -base64 32)" \
  -e GITHUB_CLIENT_ID=… -e GITHUB_CLIENT_SECRET=… \
  polaris-accounts

curl http://localhost:3000/healthz          # ok
curl http://localhost:3000/api/auth/jwks    # {"keys":[{"alg":"EdDSA",…}]}
```

Keep `BETTER_AUTH_SECRET` fixed across restarts (store it, don't regenerate it). In production put
TLS in front and set `BETTER_AUTH_URL` to the public `https://` origin; Hosts fetch the JWKS only
over TLS. The server is stateless apart from Postgres, so it runs as several instances behind a load
balancer; give it an idle timeout over 60 s for the long-poll.

### Locally

```sh
bun install
BETTER_AUTH_URL=http://localhost:3000 DATABASE_URL=postgres://… BETTER_AUTH_SECRET=… \
  GITHUB_CLIENT_ID=… GITHUB_CLIENT_SECRET=… bun run --cwd apps/accounts start
```

## Development

- `src/api/definition.ts` is the `/v1` API as an Effect `HttpApi`; `src/api/handlers.ts` implements
  it. `src/auth/` configures Better Auth; `src/server/pages.ts` holds the browser pages and
  `src/signIn/` the pending sign-ins and code exchange behind them. `src/remoteAgents/` is MCP OAuth:
  the `mcp()` and `cimd()` setup, the CIMD fetch transport, the Remote Agents list and revoke, and
  their pages.
- Schema changes: edit `src/db/schema.ts`, then `bunx drizzle-kit generate --name <what>` in this
  directory, and commit the new file under `drizzle/`.
- Tests: `bun run --cwd apps/accounts test`. The slow tier runs the whole server against a fake
  GitHub (`src/testing/fakeGitHub.ts`) and a real Postgres: a `postgres:17-alpine` container it
  starts and leaves running (`polaris-accounts-test-pg`), or `ACCOUNTS_TEST_DATABASE_URL` (an admin
  URL; each test file creates and drops its own database). `src/remoteAgents.slow.test.ts` runs the
  MCP TypeScript SDK client against a fake gateway, with client metadata served by a fake internet
  (`src/testing/remoteAgents.ts`).
- **CI and Docker.** Only the slow tier (`*.slow.test.ts`) needs Postgres; the fast tier needs
  nothing. CI's `ubuntu-latest` runners have Docker, so the "other packages" test job starts the
  container itself. Where there is no Docker, run Postgres as a service (a GitHub Actions
  `services: postgres`) and set `ACCOUNTS_TEST_DATABASE_URL`; without either, the slow tier fails
  at setup with a message saying so.
