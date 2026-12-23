---
status: accepted
---

# Only deterministic checks gate a merge, and the nightly finds things

Supersedes parts of [ADR 0097](0097-every-change-reaches-main-through-the-required-lane.md)
(ENG-1737 to ENG-1740). [`CONTRIBUTING.md`, "Checks"](../../CONTRIBUTING.md#checks) defines the
lanes as they are now; this records why.

## Context

From 2026-11-10 to 2026-12-22, 64 of 114 PRs merged with CI red, so red carried no signal.

- **Fixed failures nobody cleared.** Two expired quarantine entries failed lint on every run from
  2026-12-20 and skipped the checks after it. The nightly's Windows Client job failed 18 of 18
  times on a docs bundle it never built, and one 500-run property test timed out in 22 of 24
  failures of its job, skipping Tear.
- **A benchmark gate that stayed red.** Daemon start-up grew from 761 to 1,088 modules and settled
  footprint from 49 to 65 MiB. Module count explains 94% of the footprint's variation over 118
  main runs. The gate reported it on 66 of 67 main runs from 2026-12-05 and stopped nothing.
- **Flaky tests.** 736 distinct tests (of 3,232 test files) failed in red main and nightly jobs, 544
  of them in one job only.
- **Slow, weak verification.** With 25 bugs seeded, example tests caught 20, the Engine model test 7
  of 21 at 12 runs and 10 of 18 at 30, trace validation 0 of 17, and three were caught by nothing.
  24 of 42 merges that ran the Quint jobs hadn't touched the spec. Apalache exited 0 with no
  verdict even for `--invariant=false`.
- **Time.** A PR's `CI` took a median 26 min against a target of 8
  ([sample](../../tooling/ci/required-lane.md)).

## Decision

- **A PR carries deterministic checks only, and a merge requires them.** Seeds are pinned, waits end
  on an event, and a test that can't be made deterministic moves to the nightly tier
  (`*.nightly.test.ts`). `polaris/no-fixed-sleep` counts a sleep of any length unless a loop polls.
- **The nightly finds things and may be red.** It runs random seeds, higher counts, macOS and the
  measurements. It gates no merge; it files `ci-red` issues.
- **A nightly find comes back as a fixed-seed test**, committed with its fix as a
  [regression entry](../../CONTRIBUTING.md#regression-entries) or a spec scenario `run`.
- **Module counts replace benchmark gates.** `bun run lint` counts the Daemon's start-up import graph
  (758 Polaris modules, 295 dependencies in `tooling/imports/budget.json`), down from 793 Polaris
  modules before the start-up cuts, and refuses the imports it can't follow. The linux-x64 smoke
  starts a Daemon and holds what it really loaded to the same limits: the count is the same on every
  start, unlike memory or time. Limits only go down. Benchmarks and Desktop budgets are nightly
  trends.
- **Every test file has a lane.** Lint fails when no workflow command selects one.
- **An expired quarantine entry never fails a PR.** Lint prints it and the nightly lists it.
- **The spec jobs run by what changed**, in shards. Rare simulator witnesses and mutants became named
  scenarios, and the Apalache step is gone.

The rest of ADR 0097 holds: PRs with merge commits, affected-only selection, Windows required,
quarantine without retries, the recorded admin bypass, and `ci-red`.

## Measurements

Hosted, on `460c6ac1a`: Spec (Quint) 7.3 min (mean was 13.2), simulator shards 7.2 and 5.2 (was
23.8), replay shards 2.3 to 5.5 (was 18.8), trace validation 2.7 (was 3.8). The whole lane's PR
time after all the changes has not been sampled. The audit removed or renamed 325 test names, 85
of them moves; a review that broke the code under a sample of the cuts found four that lost
coverage, and they were restored.

## What was given up

- A Mac-only break, including the darwin build, first shows in the nightly, after the merge.
- No PR or push fails on memory, CPU, latency or a Desktop budget. The import budget covers
  only which modules load at Daemon start, static or not, and the count of a real start runs on Linux
  alone; other regressions show in a trend somebody has to read.
- A PR no longer explores new seeds, so a bug only a new seed reaches lands and is found later.
- Expiry costs nothing now, so a quarantined behaviour can stay unchecked for good.
- A red nightly blocks nothing and can stay red unread.
- Apalache's bounded check is gone, though it was not checking.
- A CI job on main that no runner acquired is no longer re-run; only the nightly's are.

## Consequences

The `Main Protect` ruleset is still disabled (2026-12-22). `CI` becomes a required check once
repeated runs of one commit show no false failure; until then whoever merges checks it.
