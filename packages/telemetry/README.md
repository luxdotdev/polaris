# @polaris/telemetry

Product Telemetry contract shared by the Daemon, Desktop App, Mobile App, ingest route, dashboards and docs (ADR 0142, ENG-1382).

Pure TypeScript + Effect + standard Web APIs (Hermes-safe).

## Modules

- `src/constants.ts` — ingest and profile upload URLs, retention windows, queue caps, privacy floor.
- `src/identity/index.ts` — Installation ID, proof-of-work and hybrid Ed25519 + ML-DSA-44 signature interfaces (implemented in C2).
- `src/models.ts` — closed Harness and Model catalogues and `custom` folding.
- `src/performanceClass.ts` — hardware classification (`low` / `mid` / `high`).
- `src/consent.ts` — tiers, channel defaults, notice hold, and `resolveConsent`.
- `src/profileBudget.ts` — the performance budgets that trigger a CPU Profile, shared by the Daemon and the Desktop App.
- `src/histograms.ts` — fixed-bucket histogram definitions, recording, merging and quantile interpolation.
- `src/schema.ts` — `TelemetryReport` (hourly rollup and daily idle Daemon heartbeat) with zero free-string fields.
- `src/plausibility.ts` — pure `checkPlausible` bounds enforced by the ingest route.
- `src/metricsTable.ts` — docs table generated from schema annotations plus `NEVER_COLLECTED`.
- `src/fixtures.ts` — seeded synthetic `TelemetryReport` generator for 30 days × N Hosts.
- `src/query/` — typed Axiom APL query client and in-memory fixture-backed source behind one interface.
