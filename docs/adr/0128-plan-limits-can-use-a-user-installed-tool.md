---
status: accepted (ENG-1270, ENG-1271)
---

# Plan Limits can use a tool the user installed

## Context

Harness Plan Limits can be stale when no Agent Session is running, and not every provider is a Polaris Harness. Some Harnesses have their own ways to read current limits without starting a session. Some users already have CodexBar installed for the same purpose. [ADR 0001](0001-polaris-never-touches-provider-credentials.md) still applies: Polaris does not touch provider credentials or call provider endpoints itself.

## Decision

- Read Plan Limits from a Harness's own interfaces when available. Antigravity's `agy usage` is a Harness source, just like the Claude Agent SDK and Codex app-server.
- Run `agy usage` only while something needs its answer: a Client with user access watching Usage, an Antigravity Agent Session in a Turn, or a dispatch or worker startup that an Antigravity limit decides. An idle Daemon never runs it, and a signed-out `agy` is asked less and less until something new needs it. The other Harnesses report limits as their sessions run, so they need no such rule.
- On a Host where the user already installed the CodexBar CLI, the Daemon may run it to read usage. Polaris never bundles, installs or suggests CodexBar. The `usage.codexbar` Host Setting stays unset until the user sets it. Only explicit `false` disables a found CLI. `usage.query` reports `codexbarFound` independently so Clients offer the switch only on Hosts with CodexBar; an older Daemon decodes as not found.
- The `usage.planLimitTools` Host Setting (on by default, changed only by the user) turns off running any of these tools on a Host, whoever watches (V-29, ENG-1835). Off stops a running tool at once and drops what the tools reported, so no Client shows a stale number; what a Harness reports in its own session, and token Usage, stay. It is one switch over every such tool, above `usage.codexbar`, because the user's objection is to Polaris running a program with their sign-in, not to one program. Clients offer it on Hosts with the `usage.plan-limit-tools` capability; an older Host's row says it needs a newer Daemon.
- Keep only the provider, window, percentages, reset times, and plan names needed for Plan Limits. Polaris never receives provider credentials. If the CLI includes account or organization identity, the Daemon derives an opaque account hash at the ingestion boundary and drops the raw identity; raw identities and CLI output never enter storage, logs or the wire.
- Key readings by `(provider, account, kind, scope)`, regardless of source. Accountless readings match only other accountless readings. A provider without a corresponding Harness carries a null Harness; the source says whether the reading is from a Harness or CodexBar.

The local Polaris MCP’s `usage_snapshot` tool (ENG-1344) lets Leads and workers read the Usage index’s cached windows and persisted named-plan evidence for quota routing. A read never starts or waits for a source refresh, even when the cache is empty; reading times show how old the values are. The result projects only routing fields, hashed account IDs and public labels from both native and CLI sources, not credentials or raw output. It applies [ADR 0130](0130-seats-hold-and-resume-on-plan-limits.md)’s account-specific Ultra rule and is not in the Gateway’s Remote catalog.

## Consequences

- Clients can distinguish sources, and readings and forecast history for different accounts cannot overwrite one another. Plan Limit cache tables are rebuilt once on upgrade; the token index is preserved.
- An older Daemon's readings decode with provider set to the Harness id, no account and source `harness`. The `usage.plan-limit-sources` capability identifies the new fields. Clients without that capability receive only windows that can be represented by the old Harness key.
- No change to token Usage: it still comes from Harness logs, never provider billing APIs.
