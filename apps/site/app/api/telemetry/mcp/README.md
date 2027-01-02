# Telemetry MCP (ENG-1864, ADR 0171)

A read-only MCP endpoint for Product Telemetry admins. It answers with the numbers the `/telemetry`
dashboards show.

**This README is the contract.** The site, the Account Server and any Executor app code against it;
change it here first. The code is in `_lib/`: `access.ts` the checks, `input.ts` the inputs,
`views.ts` the answers, `report.ts` their text.

## Endpoint

`POST https://polaris.lux.dev/api/telemetry/mcp`: stateless JSON Streamable HTTP, one request per
POST, no session id, no SSE. `GET` and `DELETE` answer `405` once the checks below pass. Bodies are at most 64 KiB.

The **resource identifier** is that URL. It is the `aud` of every token.

`GET /.well-known/oauth-protected-resource/api/telemetry/mcp` (RFC 9728) answers:

```json
{
  "resource": "https://polaris.lux.dev/api/telemetry/mcp",
  "authorization_servers": ["https://auth.polaris.lux.dev"],
  "scopes_supported": ["telemetry"],
  "bearer_methods_supported": ["header"],
  "resource_name": "Polaris Product Telemetry"
}
```

Checks run in this order, and all of them on every request:

| Case | Answer |
|---|---|
| The dashboards' own gate isn't configured (`apps/site/README.md`) | `404`, for the metadata too |
| No token | `401`, `WWW-Authenticate: Bearer scope="telemetry offline_access", resource_metadata="…"` |
| Wrong signature, `iss`, `aud` or `typ`, or expired | `401` with `error="invalid_token"` |
| No `telemetry` scope | `403` with `error="insufficient_scope"` |
| The issuer's keys can't be fetched | `503`, `Retry-After: 60` |
| The person isn't on `TELEMETRY_ADMIN_PERSON_IDS` | `403`, no challenge, so a client doesn't loop through sign-in |
| Over 60 calls a minute for the person | `E-TELEMETRY-RATE` |

Every response is `Cache-Control: private, no-store`. Logs hold the tool, outcome and duration, never
the token or the result. `TELEMETRY_DEV_ADMIN` doesn't apply here.

## Account Server

- `TELEMETRY_MCP_RESOURCE` names this resource; unset leaves telemetry tokens off. It is not part of
  `MCP_RESOURCES`, and `registrationToken` refuses it.
- The resource allows the scopes `telemetry` and `offline_access`. Each gateway resource allows `agent`
  and `offline_access`. Resource rows that already exist must get these limits too: the OAuth library's
  default seeding only inserts new rows.
- One request may name one resource.
- **Clients registered before this resource existed must be able to use it.** The library links a
  client to its resources and refuses an unlinked one, and Executor is already registered.
- For this resource the consent page says: *This app can read Polaris's Product Telemetry dashboards.
  It can't change anything or reach your hosts.* It doesn't mention the Gateway.

## Tools

Both are `readOnlyHint: true`, `openWorldHint: false`. Results are at most 16,000 characters, lead
with the answer, and name the window, origin and filters they cover. `structuredContent` holds the
same rows as the text. Nothing to show is said in words, never as a zero.

Shared filters, all optional, with the dashboards' defaults:

| Input | Values | Default |
|---|---|---|
| `days` | `7`, `30`, `90` | `30` |
| `origin` | `live`, `seed`, `both` | `live` |
| `channel` | `all`, `stable`, `nightly` | `all` |
| `appVersion` | a released version | every version |
| `performanceClass` | `low`, `mid`, `high` | every class |

An unknown input or value is an error. The pages fall back to the default instead, but an agent would
then report the wrong slice as the one it asked for.

### `telemetry_overview`

*What needs attention in Polaris's Product Telemetry: Nightly regressions against Stable, crash rates
and how many installations report. Call it first for an open question such as "how is Nightly doing?".
Reads only.*

Takes the shared filters except `channel`, since it always compares both. From `regressionsView`.
It also warns when over 10% of output tokens come from Models the catalogue lacks (ADR 0172).

### `telemetry_query`

*One Product Telemetry view in detail: latency, budgets, tokens, adoption, onboarding or crashes.
Use it when you know what to measure. Returns totals and percentiles, never single reports, crash
stacks or anything that identifies an installation. Reads only.*

Takes the shared filters, and:

| `view` (required) | Shows | `by` (first is the default) | From |
|---|---|---|---|
| `latency` | Time to first token, tokens per second and Turn duration, p50 and p95 | `model`, `harness`, `performanceClass`, `channel` | `latencyView` |
| `budgets` | Desktop App workspace switch, frame time and memory against their limits | `performanceClass`, `day` | `budgetsView` |
| `tokens` | Each Model's share | `model`, `day` | `shareView` |
| `adoption` | Installations using each feature | none | `adoptionView` |
| `onboarding` | Installations reaching each step | none | `funnelView` |
| `crashes` | Crash reports and errors by tag, and the crash rate | `channel`, `day` | `crashesView` |

`tokens` also takes `measure` (`outputTokens`, the default, or `turns`) and `sessionStart`.

Crash reports are kept for 30 days and are live only. With `days: 90` the result says it covers 30;
with `origin: "seed"` it says there are none.

`onboarding` lists every step in order, those nobody reached as 0. Installations set up before they
began reporting count only in the later steps, so a step can outgrow its base; its share is then null.

### Errors

`isError: true`, text `code: message` then a `Fix:` line, and `{findings: [{code, message, fix}]}`.

| Code | When | Fix |
|---|---|---|
| `E-TELEMETRY-INPUT` | An unknown input or value | Names each bad field and its allowed values |
| `E-TELEMETRY-BREAKDOWN` | `by`, `measure` or `sessionStart` doesn't fit the view | Names what this view takes |
| `E-TELEMETRY-SOURCE` | Axiom isn't configured or didn't answer | Try again in a minute; if it repeats, tell the user |
| `E-TELEMETRY-RATE` | Over the rate | Wait a minute and call again |

## Done when

- Through the MCP SDK client, each view returns the same numbers its page computes from the fixtures.
- A gateway token is refused here, a telemetry token is refused by the Gateway, and a valid token for a
  person off the allowlist is refused.
- A client that first connected to the Gateway can then connect here.
- Connected in Executor, its answers match the live dashboard (checked 2 January 2027, default filters).
