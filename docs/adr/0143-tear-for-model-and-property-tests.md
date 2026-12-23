---
status: accepted
---

# Tear for model and property tests

## Context

Polaris tests stateful protocols, concurrent controllers, Effect 4 fibers and pure data transforms across many packages. Plain unit tests cover known examples, and `apps/daemon/src/verification/` already has mature `fast-check` model suites paired with the Quint spec (`packages/spec/polaris.qnt`). Outside that verification directory, however, we lacked a consistent way to test races and stateful contracts without hand-rolled harnesses:

- **Concurrent races** (check-then-act, overlapping calls, stale writes) don't show up under sequential action generators unless actions intentionally overlap in a single tick.
- **Effect 4 fiber interleavings** are hard to reproduce deterministically once a race depends on scheduling order.
- **Triage and regression replay** need failures that automatically shrink to a minimal sequence and reproduce from a single copy-pasteable token instead of ad-hoc seed flags.

`@anomaly/tear` (`@anomaly/tear/mbt`, `@anomaly/tear/pbt/bun`, `@anomaly/tear/host/schedule`) provides local hosts with concurrent rounds (`concurrency: N`, `round`), task scheduling via `HostScheduler` / `StepScheduler` (`--schedule random|pct`), virtual clocks (`clock: "virtual"`), automatic shrinking and exact `tpbt1_` replay tokens.

**Effect 4.0 scheduler shim.** `@anomaly/tear@0.3.0`'s `@anomaly/tear/host/effect` (`effectHost()`) does **not** work on our pinned `effect@4.0.0-rc.118`: it statically imports `effect/crypto/SecureRandom` and `effect/crypto/WebCrypto` (added in Effect >= 4.1) and fails to load. Rather than upgrading Effect ahead of schedule, we bridge Tear's `StepScheduler` onto Effect 4's `Scheduler.Scheduler` and a virtual `Clock.Clock` in our own local shim exported as `@polaris/protocol/tear-effect` (`packages/protocol/src/tear/effectScheduler.testing.ts`). We will file the Effect 4.0 import compatibility issue upstream with `@anomaly/tear`. Because the initial Tear slices ran in parallel, D2 (`assignments.tear.ts`, `notify.tear.ts`), D5 (`aside/service.tear.ts`, `browser/hosting.tear.ts`), and D6 (`CodexSession.tear.ts` via `harness/codex/testing/fakeServer.testing.ts`) still carry their own copies of the shim and will be consolidated onto `@polaris/protocol/tear-effect` later.

## Decision

**New model, concurrency and property tests use Tear; existing `fast-check` suites stay as they are.**

### Conventions

- **Property tests**: `<name>.prop.test.ts` beside the code with `@anomaly/tear/pbt/bun`; slow ones `<name>.prop.slow.test.ts`. They run inside `bun test` (`*.prop.test.ts` in the fast tier under the 2 s budget; `*.prop.slow.test.ts` in the slow tier).
- **Model tests**: `<name>.tear.ts` beside the code, default export `test({...})` from `@anomaly/tear/mbt`, runnable directly with `bunx tear test <file> --runs 200` from the package directory.
- **Effect 4 fiber scheduling**: import `EffectStepScheduler` from `@polaris/protocol/tear-effect` (never `@anomaly/tear/host/effect` while pinned to `effect@4.0.0-rc.118`) and return it from `host({ scheduler: (app) => app.sched })`.
- **Confirmed, unfixed bugs**:
  - Model tests mark the known failure with `knownBug(slug, { issue })`. Under Tear's default `--masks skip`, those trials pass as `PASS (masked)` so exploration continues past the known bug; `--masks run` fails on them.
  - Property tests use bun's `test.failing` with the minimal counterexample pinned via `.example([...])`, named `known bug: <slug>`.
- **Failure records**: `.tear-failures/` stays gitignored. Once a property bug is fixed, pin its minimal input with `.example([...])`.

### Toolchain and CI integration

- **Slow tier through `tooling/test/watchdog.ts` (extending ADR 0096).** `*.tear.ts` model tests belong to the slow tier. `tooling/test/watchdog.ts` delegates to `tooling/test/tear.ts` whenever `--tier=slow` or `--tier=all` runs (skipping `*.tear.ts` under `--tier=fast`, which `pre-push` uses, and under `--quarantined`). Because every workspace's `test` script already invokes `watchdog.ts`, any package can add a `*.tear.ts` file without per-package `package.json` or CI changes.
- **Scheduled passes.** Model tests whose bugs depend on fiber or task interleavings often pass plain runs and only hit races under a scheduler. In addition to the plain pass, `tooling/test/tear.ts` automatically runs a second pass with `--schedule random` for every `*.tear.ts` that passes an object literal with a top-level `scheduler` key (`scheduler: …`, a `scheduler(…)` method or shorthand `scheduler`) to `host(...)`; a `scheduler` elsewhere (a type member, a local, a nested object, a string) does not count, and options built outside the call need the directive. A file can override this with a `// tear-schedules: pct, random` (or `// tear-schedules: none`) comment directive. Explicit `--schedule`, `--replay`, `--shrink` or `--json` flags from the caller run a single pass as requested. Failures in a scheduled pass print a `tpbt1_` replay token encoding the schedule decisions, reproducible with `--twice`.
- **Sharding, isolation and stall protection.** `tooling/test/tear.ts` respects positional path filters, splits discovered `*.tear.ts` files across `--shard=K/N` so sharded CI jobs run each file (plain and scheduled) once, isolates `TMPDIR` and `POLARIS_HOME` per run, forwards `--parallel` as `--jobs`, and kills hung host trees after `POLARIS_TEST_STALL_S`.
- **Run counts and budgets.** The default trial count is 200 (`POLARIS_TEAR_RUNS=200`; `POLARIS_TEAR_SEED` optionally fixes the seed). Measured at ~1.3–1.8 s per file at 200 runs (`--jobs 2`), keeping the required lane well within its 8-minute budget. The nightly `tear-models` job runs every workspace's `*.tear.ts` (plain and scheduled) at 500 runs on a random seed (`POLARIS_TEAR_RUNS=500`, `POLARIS_TEAR_SEED`).
- **Committed finds.** `tooling/test/tear.ts` first replays the tokens in `<name>.tear.regressions.json` beside a model, so a random-seed find stays a fixed case; a malformed, stale or unread entry fails (CONTRIBUTING.md, "Regression entries").
- **Local repo-wide runner.** `bun run test:tear` runs every workspace's `*.tear.ts` model tests from each package's directory (including scheduled passes) and accepts optional paths and `tear test` flags (such as `--runs`, `--seed`, `--schedule`, `--masks run`, `--replay`).

### The `fast-check` rule

- **Existing `fast-check` suites stay as they are.** Do not rewrite `apps/daemon/src/verification/` or the other existing `fast-check` suites (`apps/daemon/src/resources/*.model.slow.test.ts`, `apps/daemon/src/traces/redaction.property.slow.test.ts`, `apps/daemon/src/engine/session.setup.model.slow.test.ts`, `apps/daemon/src/lines.test.ts`) solely to migrate libraries.
- **All new model/concurrency tests and new property tests use Tear.**

### Addendum: stateful code ships with a model

New or changed concurrent or stateful code (locks, caches, controllers, retries, queues, anything with async interleavings) ships with a `*.tear.ts` model, or with a `*.prop.test.ts` for a pure transform. If it doesn't, the PR says why, and the reviewer checks that the model's invariants fail on a planted bug.

## Considered Options

- **Tear's Bun runner preload (`@anomaly/tear/bun/preload`).** Inspected in `@anomaly/tear@0.3.0`: the preload intercepts `*.test.ts` / `*.spec.ts` files that import `@anomaly/tear/bun` or `@anomaly/tear/dst` (static DST regressions compiled by `tear export --runner bun`, using `openTest`/`openSystem`/`openComponent`). It does not discover or run guided `*.tear.ts` model trials.
- **Per-package `test:tear` scripts wired through Turborepo.** Rejected: every package adding its first `*.tear.ts` would need `package.json` plumbing, and CI would duplicate sharding, temp-home isolation and stall-watchdog handling that `watchdog.ts` already owns.
- **Upgrading Effect to 4.1 for `@anomaly/tear/host/effect`.** Rejected for now: Effect is pinned across every package; a small `StepScheduler` shim keeps the Effect pin untouched until we upgrade intentionally or upstream drops the Effect 4.1 crypto import. ENG-1489 (the Effect upgrade off the RC) is the path to `effectHost()`; once it lands, the shim and its copies can go.

## Consequences

- Dropping a `*.tear.ts` file into any workspace automatically puts it in CI's slow tier on Ubuntu and macOS (plain, plus `--schedule random` when its `host({...})` options declare a `scheduler` hook) and in nightly at 500 runs, while keeping `pre-push` (`--tier=fast`) unaffected. On Windows only the Daemon's model tests run (its `test` script, through `watchdog.ts`); the Client's Windows job runs the allowlisted files in `tooling/ci/windows-client-tests.txt` with plain `bun test`, which runs no `*.tear.ts`, and no other workspace tests on Windows.
- Naming a `*.tear.ts` that would run no model test (`watchdog.ts` under `--tier=fast` or `-t`, or a path that matches nothing) fails rather than passing on 0 tests; absolute and relative paths select the same file.
- `turbo.json` hashes `POLARIS_TEAR_*` and `PBT_*` for the `test` task and passes `TEAR_*` through so Strict Mode never strips Tear configuration.
- `bun test <dir>` invoked directly (bypassing `watchdog.ts`) runs `*.prop.test.ts` and `*.prop.slow.test.ts` but does not run `*.tear.ts`; use `bun run test:tear`, `bunx tear test <file> --runs 200`, or `bun run --cwd <package> test --tier=slow` for model tests.
- Follow-up: file the `@anomaly/tear/host/effect` Effect 4.0 import issue upstream, and consolidate the local scheduler shim copies in D2, D5 and D6 onto `@polaris/protocol/tear-effect`.
