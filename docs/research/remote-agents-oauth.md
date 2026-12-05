# Remote Agents: OAuth through the Account Server (spike for ENG-1184)

2026-12-05. Question from ADR 0124: can a remote MCP client finish OAuth 2.1 against
`apps/accounts` with Better Auth's `mcp()` and `cimd()` plugins, get a token bound (RFC 8707) to
a separate resource, the Polaris Gateway, and have the gateway verify it with
`createMcpProtectedRequestHandler`?

## Answer

| Client | Works? | How it was shown |
|---|---|---|
| MCP TypeScript SDK client (`@modelcontextprotocol/sdk` 1.32.2, `clientMetadataUrl` set) | **Yes** | Run end to end: discovery from the gateway's 401, CIMD, GitHub sign-in through the fake GitHub, consent, code, tokens, a tool call on the gateway, refresh. |
| Claude's custom connector (claude.ai, Desktop, mobile, Cowork) | **Yes, on protocol evidence; not yet against live Claude** | Its real published metadata document passes the plugin's `mcp-2026-07-28` profile; an authorization request shaped as Anthropic documents it ends at `https://claude.ai/api/mcp/auth_callback` with a code; that code trades as a public client (PKCE, no secret) for a gateway token and a refresh token; the gateway accepts it. Claude reaches connectors only from Anthropic's network, so the live check needs a public HTTPS deployment, which this spike did not make. |
| Claude Code | **Yes, same evidence** | Its real document declares portless loopback redirects; a request with `http://localhost:53682/callback` matched and got a code. |

No dynamic client registration is needed: Claude selects CIMD when the metadata has
`client_id_metadata_document_supported: true` and `"none"` among
`token_endpoint_auth_methods_supported`, and the Account Server's metadata has both.

The runnable proof is under [remote-agents-oauth/](remote-agents-oauth/): 35 checks pass
([log](remote-agents-oauth/recorded/cimd-live.log)), 33 with DCR turned on instead of the live
fetches ([log](remote-agents-oauth/recorded/dcr.log)). It builds on the Account Server's own
sources and fakes (`src/auth/github.ts`, `src/db`, `src/testing/fakeGitHub.ts`,
`src/testing/postgres.ts`) and touches nothing under `apps/accounts`.

```sh
ACCOUNTS_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres \
  sh docs/research/remote-agents-oauth/run.sh --live   # or --dcr; Docker works without the variable
```

## Versions

| Package | Version | Note |
|---|---|---|
| `better-auth`, `@better-auth/core` | 1.7.25 | Already installed in `apps/accounts`. |
| `@better-auth/mcp` | 1.7.25 | Not installed today. Its peers are `^` of its own version, so pin it to exactly Better Auth's. |
| `@better-auth/cimd` | 1.7.25 | Same. |
| `@better-auth/oauth-provider` | 1.7.25 | Pulled in by `mcp`; `mcp()` is this provider configured for one resource. |
| `@modelcontextprotocol/sdk` | 1.32.2 | npm `latest` of the v1 package; the client and the spike gateway's server. |
| Bun | 1.4.4 | |
| Postgres | 17.11 | Local, through `ACCOUNTS_TEST_DATABASE_URL`. |

Latest on npm is 1.7.29 for all four Better Auth packages; moving means moving all of them
together. Context7 serves 1.7.15's docs for this line; the options below were read from the
installed 1.7.25 type declarations.

## Exact configuration

Added to `authFor`'s plugin list in `apps/accounts/src/auth/index.ts`; everything else there
stays as it is (the `jwt()` plugin with Ed25519 keys and `issuer: config.origin` is what signs the
access tokens).

```ts
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";

mcp({
  loginPage: "/oauth/sign-in",
  consentPage: "/oauth/consent",
  resource: "https://mcp.polaris.lux.dev/mcp", // the gateway's MCP URL, exactly as users enter it
  scopes: ["polaris:remote", "offline_access"],
  grantTypes: ["authorization_code", "refresh_token"], // the default also offers client_credentials
  accessTokenExpiresIn: 15 * 60, // ADR 0124
  refreshTokenExpiresIn: 30 * 24 * 60 * 60, // the default
}),
cimd({
  fetchClientMetadataResource, // see gap 2: not the one from "@better-auth/cimd/node" on Bun
  metadataProfile: "mcp-2026-07-28",
}),
```

On the gateway (`apps/gateway`), a separate origin:

```ts
import { createMcpProtectedRequestHandler } from "@better-auth/mcp";

const mcp = createMcpProtectedRequestHandler(
  {
    issuer: "https://auth.polaris.lux.dev",
    audience: "https://mcp.polaris.lux.dev/mcp",
    jwksUrl: "https://auth.polaris.lux.dev/api/auth/jwks",
    requiredScopes: ["polaris:remote"],
    challengeScopes: ["polaris:remote", "offline_access"], // see gap 4
  },
  (request, claims) => serveMcp(request, claims) // claims.sub is the person, claims.azp the client
);
```

What the Account Server then publishes at `/.well-known/oauth-authorization-server` (measured):
`issuer` is the origin with no path; the endpoints are under `/api/auth/oauth2/`;
`code_challenge_methods_supported: ["S256"]`; `grant_types_supported: ["authorization_code",
"refresh_token"]`; `token_endpoint_auth_methods_supported: ["none", "client_secret_basic",
"client_secret_post", "private_key_jwt"]`; `client_id_metadata_document_supported: true`;
`authorization_response_iss_parameter_supported: true`; no `registration_endpoint`.

An access token's claims (measured): `iss` the Account Server's origin, `aud` the gateway's MCP
URL, `sub` the Better Auth user id, `azp` and `client_id` the client's metadata URL, `scope`,
`sid`, `jti`, and `exp - iat = 900`. It is a JWT signed by the existing JWKS; no row is written
for it.

## What ENG-1184 has to build around the plugins

These are not plugin options; the spike has a working version of each.

1. **Route the root well-known path.** `accountServer` hands only `/api/auth/*` to Better Auth.
   `/.well-known/oauth-authorization-server` must go there too. Because the issuer has no path,
   no RFC 8414 path insertion is involved. `/.well-known/openid-configuration` answers 404 (no
   `openid` scope), which Claude and the SDK both accept when the first path answers.
2. **A sign-in page for OAuth** (`/oauth/sign-in`). The existing `/sign-in` only serves a device's
   PKCE handoff. The new page calls `auth.api.signInSocial` with `oauth_query` set to its own
   query string; Better Auth then resumes the authorization after GitHub's callback by itself.
   A browser that already has a session skips this page and goes straight to consent.
3. **A consent page** (`/oauth/consent`): GET renders, POST calls `auth.api.oauth2Consent` with
   `accept` and the page's query as `oauth_query`, then redirects to the returned `url`.
4. **A migration for seven tables**: `oauth_client`, `oauth_resource`, `oauth_client_resource`,
   `oauth_refresh_token`, `oauth_access_token`, `oauth_consent`, `oauth_client_assertion`. The
   spike derives them from `getAuthTables` ([tables.ts.txt](remote-agents-oauth/tables.ts.txt));
   for the real schema, generate with Better Auth's CLI and hand-fit to `src/db/schema.ts`'s
   snake_case columns. On Postgres the Drizzle adapter wants `text[]` and `jsonb` columns.
5. **The gateway serves its own RFC 9728 document** at
   `/.well-known/oauth-protected-resource/mcp`. `createMcpProtectedRequestHandler` only verifies
   and challenges; its challenge points at that path on the gateway's origin. The document's
   `resource` must equal the MCP URL exactly and list the Account Server first in
   `authorization_servers` (Claude uses only the first). `mcp()` also serves a copy of it on the
   Account Server, which nothing needs.

## Gaps, each with a proposed answer

1. **DCR besides CIMD?** Not needed for Claude or for an SDK client that hosts a metadata
   document. Without DCR, a client with no metadata URL can't connect: the SDK falls back to
   registration and finds no `registration_endpoint`. *Proposal: leave DCR off.* MCP 2026-07-28
   deprecates it, and Anthropic warns it registers a new client per connection. If it is ever
   wanted, it works with `allowDynamicClientRegistration`, `allowUnauthenticatedClientRegistration`
   and `clientRegistrationDefaultApplicationType: "infer"`; without the last one the SDK's
   loopback redirect is refused ("web clients require https redirect URIs").

2. **The stock CIMD transport fails under Bun on a host without IPv6.**
   `fetchClientMetadataResource` from `@better-auth/cimd/node` pins the first DNS answer and never
   tries another. Bun returns `claude.ai`'s AAAA record first (Node returns the A record first), so
   on this Mac the fetch ends in `ECONNREFUSED 2607:6bc0::10:443` and Claude could not connect at
   all. *Proposal: ship our own transport*, as in
   [transport.ts.txt](remote-agents-oauth/transport.ts.txt): resolve once, refuse the name unless
   every answer is public, try each answer in turn (IPv4 first) on a pinned connection, never
   follow redirects. It fetched both of Claude's documents here. Report the single-address pin
   upstream.

3. **Refresh rules** (measured unless marked):
   - A refresh token is issued only when the request's scope has `offline_access`.
   - Every refresh rotates the refresh token and returns a new 15-minute access token.
   - `mcp()` sets a 30-second reuse window: the old refresh token replayed within it gets the
     same response again rather than an error, so a retried refresh doesn't lose the connection.
   - A refresh without the `resource` parameter still yields a token for the gateway only.
   - Refresh keeps working after the person's browser session row is deleted.
   - RFC 7009 revocation makes the next refresh fail with `invalid_grant`, the code Claude expects.
     The access token already issued keeps working until it expires: the gateway verifies
     offline. That is ADR 0124's 15-minute bound.
   - Claude refreshes on a 401 and up to five minutes before expiry (Anthropic's docs), so expect
     one refresh per connection about every ten minutes.
   - Not measured: whether the 30-day refresh lifetime slides with each rotation.

   *Proposal: keep rotation and the 30-second window, 15-minute access tokens, 30-day refresh.*

4. **Who asks for `offline_access`.** Claude adds it itself when the authorization server's
   metadata lists it. The SDK does not: it takes the scope from the 401's `WWW-Authenticate`,
   else from the gateway's `scopes_supported`. MCP 2026-07-28 says servers SHOULD NOT put
   `offline_access` in either. Following that, an SDK client gets no refresh token and signs in
   again every 15 minutes. **Decided (Lead, 2026-12-05): the gateway's challenge names `polaris:remote
   offline_access`** (what the spike runs). Signing in again every 15 minutes is worse than
   departing from the SHOULD NOT; `apps/gateway`'s README records the deviation.

5. **What a Remote Agent is, with CIMD.** ADR 0124 says each OAuth client is its own Remote Agent.
   With CIMD every person's Claude is the same client
   (`https://claude.ai/oauth/mcp-oauth-client-metadata`), and Claude Code is another. So a Remote
   Agent is a (person, client) pair: all of one person's claude.ai connections are one Remote
   Agent, and consent is remembered per pair (the second connection skipped the consent page).
   *Proposal: accept that, and key the Account Server's list and revocation on the pair.*

6. **Anyone can host a metadata document named "Claude".** `client_name` is self-asserted.
   **Decided (Lead, 2026-12-05): no allowlist; any HTTPS metadata document is accepted.** The
   consent page names the client's host prominently next to its self-asserted name, and the
   redirect's host, with a warning when it is loopback. The Host still decides access.

7. **Revoking an agent from the Account Server's side.** The client can revoke its own token
   (measured). A person revoking a Remote Agent needs a page that deletes that pair's consent and
   refresh tokens; whether Better Auth's `oauth2/delete-consent` also revokes the refresh tokens
   was not measured. *Proposal: ENG-1184 tests it and deletes both explicitly if not.*

8. **One resource per Account Server.** `mcp()` takes a single `resource`. A self-hosted gateway
   at another URL needs that URL configured on the Account Server it trusts. *Proposal: a
   `GATEWAY_RESOURCE` setting on the Account Server, unset meaning the plugins are not loaded.*

9. **A session already in the browser skips GitHub.** The device sign-in always asks GitHub; the
   OAuth flow reuses a live session. *Proposal: accept it (consent still shows who is signed in),
   and show the signed-in login on the consent page.*

## Risks

- **Not run against live Claude.** Three things rest on Anthropic's docs rather than a run: that
  hosted Claude picks CIMD here, that it sends the scopes above, and that it handles the `iss`
  response parameter (Better Auth sends it; Claude's docs list spec revisions up to 2025-11-25,
  which predates the requirement). The hosted client's metadata URL is not printed in any doc; it
  was found by fetching it. A real connection is deferred until after ENG-1184's end-to-end
  task: a public deployment is the user's call, and the Lead is raising it.
- **Claude's confidential client.** Because the metadata lists `private_key_jwt`, Claude "can
  instead present" a second document ending in `/confidential_client` and sign a client
  assertion "only for some servers". Not exercised; it would also fetch Claude's `jwks_uri`
  through the same transport.
- **One signing key, two kinds of token.** Statements (ADR 0112) and gateway access tokens are
  signed by the same JWKS and differ in `aud` (the Account Server's origin against the gateway's
  URL). Every verifier must check `aud`; `createMcpProtectedRequestHandler` does. A statement was
  not presented to the gateway in the spike.
- **Reachability.** Claude calls the gateway and the Account Server from Anthropic's network
  (`160.79.104.0/21`, `153.61.208.0/20`), IPv4 only, and waits 10 seconds on discovery and token
  endpoints. The first authorization for a client includes the metadata fetch; later ones use the
  cache (60 minutes at most, less when the document's `max-age` is shorter).
- **Plugin maturity.** `@better-auth/mcp` and `@better-auth/cimd` are already four patch versions
  past the installed 1.7.25, and need exact pins that move with `better-auth`.
- **Local testing.** claude.ai can't reach `localhost`. Claude Code can
  (`claude mcp add --transport http polaris http://localhost:PORT/mcp`), which makes it the
  cheapest real client to try before any deployment; the spike has no long-running mode for it.

## What Claude's connector needs (Anthropic's docs, read 2026-12-05)

From `claude.com/docs/connectors/building/authentication`, `claude.com/docs/connectors/custom/add-unlisted`,
`code.claude.com/docs/en/mcp` and the MCP 2026-07-28 authorization pages.

| Topic | Requirement |
|---|---|
| Registration | CIMD, DCR, or a client id the user enters. Order: Anthropic-held credentials, then CIMD, then DCR. |
| CIMD chosen when | Metadata has `client_id_metadata_document_supported: true` and `"none"` in `token_endpoint_auth_methods_supported`. |
| Hosted `client_id` | `https://claude.ai/oauth/mcp-oauth-client-metadata`: public client, grants `authorization_code`, `refresh_token` and `jwt-bearer`. |
| Hosted redirect | `https://claude.ai/api/mcp/auth_callback`, exactly. |
| Claude Code `client_id` | `https://claude.ai/oauth/claude-code-client-metadata`; redirects `http://localhost/callback` and `http://127.0.0.1/callback`, matched with any port. |
| PKCE | S256 on every request. |
| `resource` | Sent on authorize and token requests: the MCP URL in canonical form, path included. |
| Discovery | The 401's `resource_metadata`, else `/.well-known/oauth-protected-resource/<path>` then the root; then RFC 8414, then OpenID discovery, on the first listed authorization server. A 401 is required. |
| Scopes | The 401's `scope`, else the resource metadata's `scopes_supported`; plus `offline_access` when the authorization server lists it. |
| Refresh | On 401 and up to five minutes before expiry; rotate for public clients; fail with `invalid_grant`. No stated token lifetime. |
| Transport | Streamable HTTP; HTTP+SSE is deprecated. |
| Messages API MCP connector | No OAuth flow: the caller supplies `authorization_token`. |

Both metadata documents are recorded in [clients.ts.txt](remote-agents-oauth/clients.ts.txt);
`--live` checks them against the ones served today.

## Not done

- No public deployment and nothing on Polaris Cloud, so no connection from claude.ai or Claude Code.
- The v2 SDK packages (`@modelcontextprotocol/client` 2.4.0) were not tried; the v1 package is
  what `@modelcontextprotocol/sdk` resolves to.
- No rate limiting, DPoP, or load on the token endpoint was looked at.
