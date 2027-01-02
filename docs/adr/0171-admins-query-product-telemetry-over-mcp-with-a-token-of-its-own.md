---
status: accepted (ENG-1864)
amends: ADR 0142
---

# Admins query Product Telemetry over MCP, with a token of its own

## Context

The internal Product Telemetry dashboards are pages behind a cookie (ADR 0142). The owner wants to
ask the same questions from an agent, through Executor. The Account Server already issues OAuth
tokens to MCP clients, but only for the Polaris Gateway, with one scope, `agent`, and a consent page
that says the client can start agent sessions (ADR 0124).

## Decision

**The site serves a read-only MCP endpoint beside the dashboards. It answers from the dashboards' own
view functions, for a Polaris Cloud token that only this endpoint accepts.**

- **Same numbers.** Tools call the functions the pages render from, with the same filters, defaults
  and five-minute cache. No metric is defined twice.
- **Its own resource and scope.** The Account Server issues tokens for this endpoint's resource with
  the scope `telemetry`, and its consent page says what that allows. The Gateway refuses these tokens
  and this endpoint refuses the Gateway's: each checks `aud` and its own scope.
- **Configured apart from the gateways.** `TELEMETRY_MCP_RESOURCE` is separate from `MCP_RESOURCES`,
  so a Host can never get a registration token for the telemetry endpoint.
- **The allowlist decides.** A token says who someone is. Every request also checks the person ID
  against `TELEMETRY_ADMIN_PERSON_IDS`, as the dashboards do.
- **Less than the dashboards' sign-in can open.** No Feedback, which holds names and emails. No crash
  stacks, Installation IDs or CPU Profiles, which the dashboard queries already leave out.

## Considered options

- **A static bearer token.** Less to build, but it is a long-lived secret kept in another service, and
  it names no person.
- **Reusing the `agent` scope.** No Account Server change, but the consent page would then describe
  the wrong access.
- **Raw APL.** Answers any question, but at unbounded cost, and an agent can define a metric wrongly
  and report it with confidence. Revisit when a real question can't be answered by a view.
- **Axiom's own MCP server.** Same problem, and it reaches the raw rows.
- **Serving it from the Gateway.** The Gateway passes calls to Hosts and has no Axiom access.

## Consequences

- The endpoint is discoverable: OAuth needs a public metadata document and a `401`, where the
  dashboards answer `404`. Neither shows any data.
- Results pass through the MCP client and the model behind it.
- Signing out of the dashboards doesn't end MCP access. Disconnecting the client does, within one
  access token's lifetime (15 minutes, plus 30 seconds for clock differences); removing the person
  from the allowlist does once that setting is deployed.
- The Account Server holds one connection per client. Disconnecting Executor there ends both its
  Gateway and its telemetry access.
