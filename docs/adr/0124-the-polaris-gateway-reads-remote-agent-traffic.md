---
status: proposed (ENG-1183)
amends: ADR 0080, ADR 0112
---

# The Polaris Gateway reads Remote Agent traffic; the relay still reads nothing

## Context

Cloud agents (Claude's cloud sessions, ChatGPT, agents on Executor) can't reach the user's
machines, but should be able to delegate Agent Sessions to them. They speak MCP over HTTPS with
OAuth 2.1 and cannot run Noise, so whatever answers them reads their requests and results in
plaintext. The Polaris Relay promises to read nothing (ADR 0080), and the Account Server is never
on the data path (ADR 0112).

## Decision

- A new service, the **Polaris Gateway** (`apps/gateway`, Bun + Effect, on Railway at
  `mcp.polaris.lux.dev`; self-hostable), serves a small Remote catalog of the Polaris MCP
  (`hosts`, `delegate`, `session`) as stateless JSON Streamable HTTP. It terminates TLS from the
  Remote Agent and Noise to the Host, so it reads that traffic. The relay is unchanged, but
  for the gateway's socket cap, which a proven gateway key lifts (ADR 0126).
- The **Account Server is the OAuth authorization server** (Better Auth's `mcp()` plugin with
  Client ID Metadata Documents) and only issues tokens bound to the gateway's resource. It stays
  off the data path. Each OAuth client is its own Remote Agent.
- **The Host decides.** Remote Agents are a Remote Access route, off by default per Host, turned
  on from a Desktop App with user access. Turning it on pins the user's Account (issuer, person
  ID) on the Host, as a Share pins a Teammate, chooses the route's Grant (default: read, start
  Agent Sessions, send Turns to the sessions a Remote Agent started), and registers the Host with
  the gateway (relay address, Noise key, name). The Host admits a call only with a statement
  binding it to the pinned Account. Approvals, secrets and Host Settings stay user-only (ADR 0100).
- The gateway stores the Host registry and metadata logs, never content. Its relay keys are per
  Host link and held in KMS. A Host that is offline fails the call at once; nothing is queued.
- Remote Agents' running sessions are not capped, unlike Agent Sessions' (ADR 0119).

## Considered Options

- The relay forwards HTTP to the Daemon: TLS ends at the relay, which then reads everything and
  needs an HTTP stack; it breaks the relay's one promise.
- The gateway inside the Account Server: one fewer service, but the Account Server would sit on the
  data path and a breach would expose both identity and traffic.
- An Extension on `@polaris/sdk` per cloud agent: Extensions reach Hosts over Tailscale only, and
  each cloud would hold its own Pairing; Executor imports the gateway's URL instead.

## Consequences

Polaris Cloud can read what Remote Agents send and receive, and the Desktop App says so where the
route is turned on. A breached gateway reaches only Hosts with the route on, within their Grant; a
breached Account Server can mint tokens for the user, but only Hosts that pinned that Account and
turned the route on admit them. Turning the route off cuts every Remote Agent at once; revoking
one agent on the Account Server cuts it within its 15-minute access token.
