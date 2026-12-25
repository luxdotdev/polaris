---
status: accepted
---

# Product Telemetry is rolled up on the device and anonymous by design

## Context

Polaris measures itself only where it runs. Usage stays on each Host, and Self-Traces exist only in
Developer Mode (ADR 0095). We can't see how Polaris performs across Hosts, which Models and
features people use, or whether a Nightly regressed a budget before it reaches Stable. We want
Product Telemetry that makes this visible without ever holding a user's content, names or identity,
and the docs will promise exactly what we collect. That promise is hard to take back once data is
flowing.

## Decision

**Each process rolls its metrics up on the device into hourly Telemetry Reports. Reports carry only
values a schema declares, are signed by a random Installation ID, and reach Axiom only through our
own route, which drops the IP address.**

- **Tiers and consent.** Usage Metrics and Diagnostics (crash reports and CPU Profiles). On Stable,
  Usage Metrics and crash reports are on and Profiles are opt-in. On Nightly, everything is on.
  An explicit choice sticks across channels. One switch covers all of the user's Hosts, as Developer
  Mode does. `DO_NOT_TRACK`, `POLARIS_TELEMETRY=0`, CI and development builds turn everything off
  on that Host, and no setting overrides them.
- **Notice first.** Nothing is sent until the user dismisses a notice in a transcript, or opens the
  telemetry Settings page and leaves telemetry on. The notice never blocks a Turn. Until then,
  Reports queue locally (capped at 7 days or 1 MB, oldest dropped first).
- **Rollups, not events.** Counters, totals and fixed-bucket histograms per process per active
  hour. An idle Daemon sends one heartbeat a day. Each Report carries its hour, so a late Report
  lands in the right bucket. The only single events are install, upgrade and crash.
- **Schema only.** One Effect Schema in `packages/telemetry` declares every metric: its type,
  buckets, tier, bounds and purpose. It allows no free strings. Model names outside the catalogue
  become `custom`, error messages become tags, and third-party Extensions are only counted. The
  docs table is generated from this schema, and the route rejects anything the schema doesn't
  declare.
- **Never collected.** Prompts, output, tool arguments, paths, names of repos, branches,
  Workspaces, Hosts or Accounts, URLs, free-text errors, environment variables, heap snapshots,
  minidumps. Cost isn't sent either; it's estimated on the server from token totals with the same
  price resolution local Usage uses.
- **Identity.** Each Client install and each Daemon has its own Installation ID: the hash of a
  hybrid Ed25519 + ML-DSA-44 public key, created with a SHA3-256 proof-of-work. Installation IDs
  are never linked to each other, to an Account or to a Host name. Every Report carries both
  signatures, and the route requires both to verify.
- **Ingest.** A route on polaris.lux.dev validates the schema and plausibility bounds, accepts only
  released versions, rate-limits per IP and then drops the IP before writing to Axiom. CPU Profiles
  go to Cloudflare R2 and expire after 30 days; Axiom keeps a pointer to each.
- **Admin dashboards.** Admins sign in through Polaris Cloud with an authorization-code redirect,
  S256 PKCE and browser-bound state. The site checks the person ID against its allowlist, discards
  the Account Server token and issues its own signed session. Production uses shared Redis for
  sign-in budgets and the session generation; signing out rotates it for every dashboard session.
- **Retention.** Raw Reports 90 days, then aggregates. Crash stacks 30 days. Public statistics are
  daily, and a Model or bucket used by fewer than 25 Hosts in a day is shown as "Other".

## Considered Options

- **Streaming events to a vendor SDK (PostHog, Sentry).** Richer timelines, but the vendor sees
  every client's IP address, each client carries an SDK, and per-event data can reconstruct what a
  person did.
- **Daily rollups.** Quieter, but a day's lag is too slow to catch a Nightly regression.
- **One ID linking a person's Clients and Hosts.** Gives a better picture of how people set up
  their Hosts, but makes the data less anonymous. A bucketed Host count on each Client covers most
  of that need.
- **A key built into each release, or a certificate.** Polaris is open source, so either can be
  extracted. A key pair per install plus proof-of-work makes forgery costly without claiming proof.
- **Ed25519 alone, or ML-DSA alone.** We follow the Relay's hybrid classical + post-quantum
  approach. ML-DSA-44 adds about 2.5 KB to each Report.
- **Minidumps for native crashes.** They capture raw memory, which can hold prompts and file
  contents, and can't be scrubbed reliably.

## Consequences

- Retention is counted per Installation ID, not per person.
- A request to delete one person's data can't be served, because nothing identifies them; the docs
  say so.
- Every new metric is a schema change with a stated purpose and goes through review.
- The hourly send must pass the `idle` bench scenario on a Pi.
- The ingest route is new unauthenticated public input and gets its own security loop.
- Pricing must cover every Model in `HARNESS_CATALOGUE`, and a test enforces this.
- The public gate and floor count an Installation ID only from seven UTC days after registration and
  after live Daemon Reports have arrived on three distinct UTC days. Earlier usage folds into Other.
- The 25-Host floor applies to each grouping alone: subtracting groupings (lab minus Models, scopes,
  range minus daily) can reveal <25-Host totals, never a Model name or Host. Accepted 2026-12-09.
- Patient operators of fake installs can still lift a small group above the public floor: anonymous
  Installation IDs can qualify over time but do not prove distinct people or Hosts.
- The registry defaults to 250,000 active pins. At or above capacity it evicts one pin: the oldest never-confirmed pin first, then the least recently renewed pin without confirmed live Reports on three of the last 30 UTC days, then the least recently renewed protected pin. Capacity alone never refuses admission. Evicted senders re-register with the same Installation ID and retry queued Reports. The compact Redis namespace landed before activation and needed no migration.
- Sybil attacks on registration are an accepted residual risk: proof-of-work and rate limits bound registration abuse, and the `/stats` eligibility gate and floor keep unqualified or below-floor activity from appearing on its own. No further registration hardening is planned. The daily registration share belongs to a network (an IPv4 /24 or IPv6 /48), not to an install, so on a shared one registrations may wait until the next UTC day. That is accepted: Product Telemetry is optional, and no other Polaris feature on a Host or Client waits for registration.

## Amendment, 2026-12-24: what a crash frame can still carry, and resumable proof-of-work (ENG-1643)

**Crash frames are checked by shape, not against a list of real files.** The route must accept
every released build, so it can't compare a frame with one build's sources. A frame's file must now
start with `src/` or `out/`, end in a JavaScript or TypeScript extension and be at most 120
characters (it was 240, with any ending; the longest path in a release is 78). Someone who writes
their own sender can still spell text in names that fit: up to 64 frames a crash, each with one
such file name, a function name of up to 120 identifier characters, a line and a column. Those
strings stay in the crash dataset, which expires after 30 days, and never reach Linear, where only
the Crash Signature hash goes. A Polaris build sends only its own source paths and function names
(V-134).

**A raised proof-of-work resumes where it stopped.** A solve has two minutes, then waits a day. It
used to start again from zero, so a slow Host could fail the same search every day and never
register (V-150). The Host now saves the next nonce to try for each target, at most every 10
seconds and when the time runs out, in the file that already held the solved proof. That file stays
on the Host and is cleared when consent is withdrawn.
