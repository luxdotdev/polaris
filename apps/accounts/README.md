# Account Server (`@polaris/accounts`)

An Account Server holds Accounts for sharing and team work: it signs people in with GitHub, vouches
for their devices with short-lived statements, finds people by login, and carries Invites between an
owner and a Teammate. It is never on the data path, and it decides nothing on a Host
([ADR 0112](../../docs/adr/0112-accounts-vouch-for-people-hosts-decide-access.md); terms are
CONTEXT.md's Sharing section) with one exception the user opts each Host into: a Host bound to an
Account for Web App access admits that person's browsers on this server's word
([ADR 0148](../../docs/adr/0148-an-account-opens-the-hosts-bound-to-it-for-the-web-app.md); see
[Web App](#web-app-oidc-passkeys-and-bound-hosts)).

One Bun process serves [Better Auth](https://better-auth.com) under `/api/auth` (GitHub sign-in, the
JWT plugin's JWKS with key rotation, Bearer sessions, the device authorization flow, and OAuth for
Remote Agents), a few browser pages (`/sign-in`, `/device`, `/oauth/sign-in`, `/oauth/consent`,
`/remote-agents`), and the Polaris API under
`/v1` (an Effect `HttpApi`), on Postgres through Drizzle.

Every page refuses to be framed (`frame-ancestors 'none'`, `X-Frame-Options: DENY`); outside
Account Settings a page runs no script at all.

**This README is the contract.** Daemons, Clients and Extensions code against it; change it here
first.

## Polaris Cloud and self-hosting

| | Polaris Cloud | Self-hosted |
|---|---|---|
| Account Server (issuer) | `https://auth.polaris.lux.dev` | your `BETTER_AUTH_URL` |
| Polaris Relay | `wss://relay.polaris.lux.dev/v1` | your relay ([apps/relay](../relay/README.md)) |
| Web App | `https://app.polaris.lux.dev` | the same bundle on your own origin, named in `WEB_APP_ORIGINS` |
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

  When the GitHub sign-in doesn't finish, the browser lands on `/sign-in/failed`, whose Try again
  repeats the request that started it. Anyone can write that link, so it leads only to `/sign-in`,
  the Web App's authorization, `/account/sign-in`, `/remote-agents` or `/device`, the last without
  its code; a Remote Agent's sign-in has no Try again and starts over from the agent. GitHub's `GET`s are asked up to three times when it answers
  5xx or not at all; after that the page says GitHub didn't answer (502). A 4xx, such as a rate
  limit, isn't asked again: the page says GitHub refused the request (502).

  `/sign-in/done`, where GitHub returns the browser, issues a code only for a pending sign-in this
  browser started, and only after a GitHub sign-in newer than it.
- **Without one (fallback).** Better Auth's device authorization flow:
  `POST {iss}/api/auth/device/code {client_id}` gives `user_code` and `verification_uri_complete`
  (`{iss}/device?user_code=…`) for the user to open on any signed-in browser; poll
  `POST {iss}/api/auth/device/token {grant_type: "urn:ietf:params:oauth:grant-type:device_code",
  device_code, client_id}` no faster than every 5 s until it returns `{access_token}`, the session
  token. Codes expire after 15 minutes.

A session token never reads another one: Better Auth's `/api/auth/list-sessions`, which answers with
every session's token, is off (404). Account Settings lists sign-ins without their tokens.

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
- **The resource.** A request must name `resource` (RFC 8707), or it is refused with `invalid_target`
  before sign-in and consent: a code bound to no resource could be redeemed for any. It must be one the server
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
  The page shows only an authorization request this server signed and that hasn't expired
  (10 minutes); a changed or old link says to connect again from the agent.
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
  deletes the Account. The browser session merely expiring leaves it. A spent token's row stays
  until its own 30 days are over, so replaying it still ends every refresh token that agent holds
  for the person; each token request then removes up to 100 rows (and 100 client assertions) that
  expired over an hour ago. The newest one an agent got in a browser session stays as long as that
  session does, so signing the session out still finds and removes an agent idle for 30 days.
- **A statement is never a token, and the reverse.** A statement has no `typ: "at+jwt"`, no
  `azp` and `aud` = the issuer; a Host refuses it as an access token, and refuses an access
  token as a statement (no `cnf`).

#### The Telemetry MCP

`TELEMETRY_MCP_RESOURCE` adds one resource that is not a gateway: the site's read-only
[Telemetry MCP](../site/app/api/telemetry/mcp/README.md)
([ADR 0171](../../docs/adr/0171-admins-query-product-telemetry-over-mcp-with-a-token-of-its-own.md)).
It uses the same clients, sign-in, token shape and lifetimes, and differs in this:

- **Scope.** Its tokens hold `telemetry`, never `agent`, and a gateway's never hold `telemetry`. Each
  resource's row limits its scopes; starting the server updates rows that already exist.
  `scopes_supported` names `telemetry` while it is set.
- **Consent.** The page says the app can read Polaris's Product Telemetry dashboards, and can't
  change anything or reach your hosts. A request naming it beside another resource is refused.
- **Access.** Anyone with an Account can get a token; the site then checks its own allowlist.
- **No registration token.** `POST /v1/remote-agents/registration` refuses it (`InvalidResource`).
- **One connection per client.** A client that connects to a gateway and here is one Remote Agent, and
  removing it ends both.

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

### Web App: OIDC, passkeys and bound Hosts

Set `WEB_APP_ORIGINS` and `WEB_APP_CLIENT_SECRET` to enable this section. The schemas named here
are in `@polaris/protocol`'s `webAppAccess.ts`. The questions behind it are answered on ENG-1701.

The Account Server grows into an OpenID Connect provider with a hosted portal, Account Settings
([ADR 0148](../../docs/adr/0148-an-account-opens-the-hosts-bound-to-it-for-the-web-app.md),
[ADR 0149](../../docs/adr/0149-the-web-app-trusts-its-origin-and-keeps-it-to-itself.md)). It is
still never on the data path: a browser reaches a Host over the relay, end to end encrypted,
and the Host verifies everything it is shown against the JWKS above.

Errors added here: `PasskeyRequired` 403, `LastPasskeyRequired` 403, `HostNotFound` 404,
`BrowserNotFound` 404, `InvalidRegistration` 400, `HostLimit` 409, `BrowserLimit` 409.

#### OIDC provider

- **Discovery.** `GET {iss}/.well-known/openid-configuration` (OpenID Connect Discovery 1.0),
  beside the RFC 8414 document above and with the same `issuer`, `jwks_uri` and endpoints, plus
  `userinfo_endpoint`, `end_session_endpoint`, `id_token_signing_alg_values_supported: ["EdDSA"]`,
  `subject_types_supported: ["public"]`, `scopes_supported` gaining `openid`, `profile` and
  `web-app`, `acr_values_supported: ["urn:polaris:acr:passkey"]` and
  `claims_supported` naming `sub`, `name`, `preferred_username`, `picture`, `auth_time`, `amr`
  and `acr`. Clients read every endpoint from it and never hard-code one.
- **Flow.** Authorization code with PKCE S256 only; no implicit or hybrid flow, no password
  grant. `sub` is the person ID everywhere, the same as in a statement.
- **Clients.** Two first-party clients, registered in the server's configuration (never
  dynamically), each with exact redirect URIs. First-party clients skip the consent page.

  | Client | `client_id` | Type | Redirect URIs | Scopes |
  |---|---|---|---|---|
  | Web App BFF | `polaris-web-app` | confidential (`client_secret_basic`) | `{WEB_APP_ORIGINS}/api/auth/callback` | `openid profile offline_access web-app` |
  | Desktop App (**planned**) | `polaris-desktop` | public | loopback (`http://127.0.0.1:<port>/…`, `http://localhost:<port>/…`, `http://[::1]:<port>/…`) | `openid profile offline_access` |

  `polaris-desktop` is planned, not part of ENG-1702: for now the Desktop App and the Mobile App
  keep the `/sign-in` flow and session tokens above, unchanged. The Polaris Gateway signs no one
  in and is not a client: it stays a resource server of this authorization server, as above.
  Remote Agents stay Client ID Metadata Document clients; they are never offered `openid` or
  `web-app`.
- **ID token.** An EdDSA JWT with `iss`, `aud` = the `client_id`, `sub`, `iat`, `exp`,
  `auth_time`, `nonce` when one was sent, `amr` and `acr`. `amr` holds `"passkey"` and `acr` is
  `urn:polaris:acr:passkey` only when this sign-in included a passkey ceremony (below).
- **The Web App's access token.** Issued only to `polaris-web-app`, only with
  `resource={iss}` and scope `web-app`: an EdDSA JWT, `typ: "at+jwt"`, valid 15 minutes, with
  `aud` = `{iss}`, `sub`, `azp: "polaris-web-app"`, `scope`, `sid` (the sign-in it belongs to),
  `auth_time` and `amr`. **This is the one named exception** to "no token for the Account
  Server's own API is issued to an OAuth client" above: it exists only with scope `web-app` and
  `aud` = the issuer, and it opens only the Web App endpoints below (`/v1/web-app/*` and
  `GET /v1/hosts`). Every other `/v1` route refuses it, the Gateway refuses it (wrong `aud`),
  and no Host admits it (it has no `cnf`).
- **Refresh token.** Opaque, 30 days, rotated on every use, as for Remote Agents. The Web App's
  route handlers keep it in an `httpOnly`, `Secure`, `SameSite=Strict` cookie on the Web App's
  origin; the page never sees it (ADR 0149). A retry within 30 seconds returns the same
  successor only while that successor is current. Any other reuse of a spent token revokes
  that entire refresh family, not other authorizations under the same sign-in.
- **Signing out.** `end_session_endpoint` with the ID token as `id_token_hint` ends that
  sign-in: its refresh token dies and every browser key registered under it is revoked (below).

#### Passkey step-up

- Passkeys are WebAuthn credentials whose relying party ID is the Account Server's own host
  (`auth.polaris.lux.dev`), never a parent domain: neither the marketing site nor the Web App's
  origin can run the ceremony, so it always happens on a page this server serves. User
  verification is required.
- A client asks for it with `acr_values=urn:polaris:acr:passkey` on the authorization request,
  and `max_age=<seconds>` when it needs a recent one. The server then signs the person in
  (GitHub, unless already signed in) **and** runs a passkey assertion before it redirects back;
  the tokens then carry `amr: ["passkey"]` and the ceremony's time as `auth_time`. Without a
  passkey on the Account the person is sent to Account Settings to add one first.
- GitHub sign-in alone never yields `amr: ["passkey"]`, and so never a Web App statement.
- **Adding and removing passkeys** (Account Settings, `{iss}/account`).
  - GitHub sign-in alone allows a first passkey only if the Account has **never** had a bound
    Host. Removing the last Host does not reset that history.
  - Adding another passkey or removing one needs an assertion from an existing passkey.
    Removing a passkey revokes the browser keys last registered with it and the authorization
    codes and refresh grants issued with it. Removing the last passkey revokes all browser keys.
  - Once a Host has been bound, removing the last passkey is refused (403 `LastPasskeyRequired`).
    Add a replacement first.
  - **Lost every passkey.** Only a Desktop App with User access on a Host already bound when
    recovery started can approve a replacement. Without a bound Host there is no recovery.
    Successful recovery replaces every old passkey, ends every browser sign-in (including the
    one recovering) and revokes all Web App grants. Native app sign-ins stay. See [Recovery](#recovery).
  - **Every passkey added or removed is announced on the bound Hosts**, the same way a new
    browser is: each Host learns the Account's passkeys from its long-poll (below) and shows
    the change in the Desktop App and the Mobile App until someone acknowledges it
    (`WebAppAnnouncement`). A Host that is being bound announces every passkey the Account
    already holds, so one added on a stolen GitHub sign-in before binding still shows.

#### Browsers and Web App statements

With the Web App's access token as `Authorization: Bearer`:

| | Request | Response |
|---|---|---|
| `POST /v1/web-app/browsers` | `{noiseKey, relayAddress, deviceName}` | `{browserId, statement: {jwt, expiresAt}}` |
| `POST /v1/web-app/statements` | `{noiseKey}` | `{jwt, expiresAt}` |
| `DELETE /v1/web-app/browsers/current` | `{noiseKey}` | 204 |
| `GET /v1/hosts` | | `[WebAppHostListing]` |

- **Registering a browser key** needs a token whose `amr` holds `"passkey"` and whose
  `auth_time` is at most 5 minutes old, else 403 `PasskeyRequired` (the Web App then sends the
  person through the step-up). `noiseKey` is the browser's X25519 Noise static public key,
  `relayAddress` its relay address, `deviceName` 1 to 100 characters ("Chrome on macOS"). A
  person holds at most 16 live browser keys (`BrowserLimit`). Registering the same key again
  under the same sign-in is fine: it takes the new name and the token's `auth_time`, which is
  how a key whose ceremony grew too old is made good again. After 14 days without a statement,
  the key leaves the live list. Registering it again needs a ceremony newer than that expiry;
  a new ceremony never undoes an explicit revocation.
- **A statement** is issued without a new ceremony, to the sign-in (`sid`) that registered the
  key, while the key is neither revoked nor expired; else 404 `BrowserNotFound`. Once the key's
  passkey ceremony is **30 days** old it is 403 `PasskeyRequired` instead: the Web App sends the
  person through the step-up and registers the same key again. It is an EdDSA
  JWT, header `typ: "polaris-web-app+jwt"`, valid **15 minutes**
  (`WebAppStatementClaims`):

  ```json
  {
    "iss": "https://auth.polaris.lux.dev",
    "aud": "https://auth.polaris.lux.dev",
    "sub": "<personId>",
    "iat": 1794862973,
    "exp": 1794863873,
    "auth_time": 1794862000,
    "amr": ["passkey"],
    "cnf": {
      "noiseKey": "<base64url X25519 static public key, 43 chars>",
      "relayAddress": "<the browser's relay address, 22 chars>"
    },
    "deviceName": "Chrome on macOS"
  }
  ```

  `auth_time` is the passkey ceremony that last registered the key. The browser sends the statement
  as the payload of its Noise init to each Host (`WebAppInit`) and renews it on an open
  connection with `webAppAccess.refreshStatement`.
- **What a Host checks**, all of it, before it answers: the `typ`; a signature by a key of the
  issuer it pinned; `iss` is that issuer and `sub` the person it is bound to; `exp`, `nbf` and
  `iat` within 30 seconds of its clock and `exp − iat` at most 15 minutes; `amr` holds
  `"passkey"`; `auth_time` at most 30 days old (`WEB_APP_PASSKEY_MAX_AGE_S`), whatever this
  server issued; `cnf.noiseKey` is the key the handshake proved and `cnf.relayAddress` the address
  the init came from. A refusal is silence: the Web App says only that the Host did not answer.
- **Admission never waits on this server** (for ENG-1703). The Host decides inside the Noise
  handshake, synchronously, from a JWKS it keeps warm for its pinned issuer: fetched when the
  route is turned on, refreshed in the background, and fetched again when a statement names a
  `kid` it does not hold. On a miss it refuses that handshake and the browser retries; it never
  holds a handshake open for a fetch. So `GET /api/auth/jwks` must stay cacheable and a rotated
  key must be published before it signs.
- **Never interchangeable.** A Teammate's statement has no `typ`, no `amr` and no
  `cnf.relayAddress`; a Host refuses it for Web App access, refuses a Web App statement on a
  Share (it names no `login`), and refuses either as an access token.
- `GET /v1/hosts` lists the Hosts bound to the person, by name. `relayUrl`, `relayAddress`
  and `noiseKey` are what the browser dials and expects the Host to prove; `protocolVersion`
  and `daemonVersion` are as last registered, a hint for showing a too-old Host as Needs
  Attention.

#### Bound Hosts

A Host is bound by the Desktop App: it asks the Daemon to sign a registration
(`webAppAccess.prepare`), sends it here with its own session, waits for a passkey assertion in
Account Settings, then sends the same registration again. It hands the capability it gets back to
the Daemon (`webAppAccess.enable`). The Daemon never holds a session token.

| | Auth | Request | Response |
|---|---|---|---|
| `POST /v1/hosts` | Bearer (session) | `{registration, key, sig}` | 403 `HostApprovalRequired`, then `{hostId, hostCapability}` |
| `PUT /v1/hosts/{hostId}` | Capability | `{registration, key, sig}` | 204 |
| `GET /v1/hosts/{hostId}/browsers` | Capability | `?wait=` seconds | `{browsers: [{relayAddress, noiseKey, deviceName}], passkeys: [{passkeyId, name, createdAt, recovery?: true}]}` |
| `DELETE /v1/hosts/{hostId}` | Browser session with passkey step-up or Capability | | 204 |

- **The registration** (`SignedWebAppHostRegistration`). `registration` is the JSON text of
  `{v: 1, hostId, name, relayUrl, relayAddress, noiseKey, issuer, personId, protocolVersion,
  daemonVersion, issuedAt}`; `key` is the Host's Ed25519 relay key and `sig` its signature over
  the bytes `"polaris-web-app/1 host\0"` followed by `registration` exactly as sent (both
  base64url, no padding). The server refuses it as 400 `InvalidRegistration` unless the
  signature verifies, `key` hashes to `relayAddress`, `issuer` is this server, `personId` is the
  session's person, `issuedAt` is at most 5 minutes old and `relayUrl` passes the Invite rule
  above. So a session alone can't list a Host whose key it doesn't hold. It proves nothing about
  `noiseKey`: a Host that lies about its own key only makes itself unreachable.
- **Binding step-up.** Without a passkey, 403 `PasskeyRequired`. With one, 403 `HostApprovalRequired`
  until the person approves this exact registration. The Desktop App opens `{iss}/account#bindHost=<hash>`
  with the lowercase hex SHA-256 of the UTF-8 `registration` string. In Account Settings, under
  `/v1/account/passkeys`, `POST /bind-details {bindHost: hash}` returns `{hostId, name, relayAddress,
  relayUrl, deviceName, signedInAt}` for this Account (requesting app's name, nullable, and sign-in
  time). Show the Host and requesting app. `POST /assert-options {bindHost: hash}` then
  `POST /assert {response}` approves one matching retry by the same Desktop App sign-in. Retry
  the original `POST /v1/hosts` only until five minutes from `issuedAt`. A new registration needs
  another assertion. The Host's capability can renew a listing, never create one.
- Binding allows at most 16 Hosts
  a person (`HostLimit`). Host IDs are unique per person. A second `POST` for a bound ID is
  refused (`InvalidRegistration`); only `PUT` with the capability and original signing key can
  update that binding.
- **The host capability** works as a Share's does: returned once, kept as a SHA-256, sent as
  `Authorization: Capability <hostCapability>`, good for this Host's rows only until `DELETE`.
  `PUT` re-registers after a rename, a relay change or an Upgrade, signed the same way.
- **Browsers long-poll** (`WebAppHostFeed`). The person's live browser keys, for the Host to
  list with the relay (`peers`) so their frames arrive, and the Account's passkeys, for the Host
  to announce each one added or removed. It lists; it proves nothing: the statement in the
  handshake does. `ETag`, `If-None-Match` and `wait` behave as on the Devices long-poll above,
  without the 5-minute rollover (it carries no statements). A Host asks only while the route is
  on and never while it is off. This is the control path only: frames never pass through this
  server.
- `DELETE` removes the Host from the server list and invalidates its capability. Removing it
  with a browser session requires a passkey step-up for that Host. The Host may also remove
  its own listing with its capability. Neither request turns off access on the Host: turn off
  Web App access in the Desktop App to stop the Host admitting browsers at once.

#### Recovery

1. After GitHub sign-in, Account Settings uses the same-origin browser cookie. Under
   `/v1/account/passkeys`, `POST /recovery-start` returns `{code, expiresAt, options}`. Show the
   ten uppercase hex digits and the expiry (ISO). `options` are WebAuthn registration options.
   The challenge is random, scoped to this person and browser sign-in, and expires in ten minutes.
   No bound Host: 403 `RecoveryUnavailable`. Three starts per Account per ten minutes, including
   spent codes and signed-out sessions; then 429 `RecoveryLimit`.
2. The person enters the code in the Desktop App on a bound Host. Only User access can call
   `webAppAccess.approveRecovery {code}`. No Linked Device can. The Daemon sends the code in
   `POST /v1/hosts/{hostId}/recovery {code}` to the pinned issuer with the Host capability. The
   issuer returns `{challenge, exp}` (registration challenge and expiry in Unix seconds) only if
   the binding predates the challenge. Renewing the listing doesn't change the binding time.
3. With the same capability, `POST /v1/hosts/{hostId}/recovery/approve {approval, key, sig}`
   returns 204 once. `approval` is the JSON text of `{issuer, personId, hostId, challenge, exp}`;
   `sig` signs `"polaris-web-app/1 recover\0"` then that exact UTF-8 text with the Host's Ed25519
   relay key. Encoding as for registration. Invalid or spent: 400 `InvalidRecovery`; missing or
   revoked capability: 401. Neither the code nor the signed approval is an Account credential.
4. In the initiating browser, `POST /recovery-status {challenge}` returns `{approved}`. Once
   approved, use `options` for registration and `POST /recover {response, name}` for `{passkeyId}`.
   A failed ceremony spends the approval. The server checks the original binding again under lock;
   removing and re-binding the same Host does not restore the approval. Success invalidates every
   outstanding recovery, replaces all passkeys and ends browser access as above. Sign in again.
   Every bound Host announces `PasskeyAdded` with `passkey.recovery: true` and the old keys'
   removals through the same feed, device notifications and acknowledgment as other changes.

#### Revocation

| What happens | New statements | Open and new connections to Hosts |
|---|---|---|
| Unlink in a Desktop App's device list | unaffected | Cut **at once** on that Host; the key never opens it again. |
| Web App access turned off on a Host | unaffected | Cut at once on that Host, every browser. |
| Revoke a browser in Account Settings, or `DELETE /v1/web-app/browsers/current` (sign-out) | Stop at once | Its last statement lapses: cut on every Host **within 15 minutes**. Hosts also stop listing it at their next long-poll answer, which usually ends it sooner. |
| Passkey recovery, sign out everywhere, the sign-in's session revoked or expired, the last passkey removed, the Account deleted | Stop at once for every key under it | As above. |
| A browser key unused for 14 days | Stop: the key is dropped here 14 days after its last statement | Each Host drops it 14 days after its last session there. |

Signing out of the Web App also deletes the key in the browser. The Account Server can't reach
into a Host: the 15-minute tail is the statement's lifetime, and nothing shortens it but the
Host's own device list.

Account Settings (`{iss}/account`, a signed-in browser) is these lists as pages: passkeys,
browsers and other devices with Revoke, bound Hosts with directions to the Desktop App, and
active sign-ins with Sign out. `GET /v1/web-app/browsers` gives `[{browserId, deviceName, createdAt, lastStatementAt,
current}]` and `DELETE /v1/web-app/browsers/{browserId}` revokes one, both with a session.

#### Account Settings API

These routes use the signed-in browser's Account Server cookie, not an access token. Mutations
also require `Origin` equal to the issuer. `GET /account/sign-in` starts GitHub sign-in.

- `GET /v1/account` returns `{personId, login, name, avatarUrl, hasBoundHost, passkeys, hosts, browsers, signIns}`.
  `hasBoundHost` records whether any Host has ever been bound, not just the current list.
  Passkeys include `lastUsedAt` (nullable); sign-ins include `id`, `kind`, `deviceName`, `method`,
  `createdAt`, `updatedAt` and `current`, never a session token. `DELETE /v1/account/sign-ins/{id}`
  ends one (204 even if already gone); `POST /v1/account/sign-ins/sign-out-others` ends all but this one.
- Under `/v1/account/passkeys`, `POST /register-options` and `POST /assert-options` return WebAuthn
  creation and request options. Send the resulting credential as JSON to `POST /register
  {response, name}` or `POST /assert {response}`. `DELETE /{passkeyId}` removes a credential.
- The passkey step of authorization redirects to `/account?continue=…`. Pass that value to
  `POST /assert-options {continue}`; the assertion then answers `{redirect}` to finish sign-in.
  To remove a passkey or a Host listing, send `{removePasskey: passkeyId}` or `{removeHost: hostId}`
  instead. A successful assertion allows one matching `DELETE` in the same sign-in for five minutes.
  With `{}`, the assertion instead approves one more enrollment. Challenges are single-use and
  expire after five minutes.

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
| `WEB_APP_ORIGINS` | no | Comma-separated Web App origins (HTTPS or HTTP on loopback), e.g. `https://app.polaris.lux.dev`. No path or trailing slash. Unset turns the Web App contract off (404). |
| `WEB_APP_CLIENT_SECRET` | with `WEB_APP_ORIGINS` | The `polaris-web-app` client's secret, held by the Web App's route handlers. Generate separately from `BETTER_AUTH_SECRET`. |
| `MCP_RESOURCES` | no | Comma-separated gateway resources tokens may be issued for, e.g. `https://mcp.polaris.lux.dev/mcp`: `https://` (or `http://` on loopback), no query or fragment. Unset turns MCP OAuth, its pages and the Remote Agents API off (404), unless `TELEMETRY_MCP_RESOURCE` is set. |
| `TELEMETRY_MCP_RESOURCE` | no | The site's Telemetry MCP, `https://polaris.lux.dev/api/telemetry/mcp`; the same URL rules, and not one of `MCP_RESOURCES`. Unset issues no telemetry tokens. |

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
  their pages. `src/webApp/` handles OIDC for `polaris-web-app`, Account Settings, browser keys and
  Host binding. It shares Better Auth's sign-ins and JWKS; SimpleWebAuthn verifies the ceremonies
  without creating a new sign-in or letting an assertion for one purpose authorize another.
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
