# ENG-1738 required-lane timings

[GitHub Actions CI history](https://github.com/luxdotdev/polaris/actions/workflows/ci.yml): 30 completed runs created December 16–22, 2026 (19 PRs, 11 pushes to main). The workflow-level conclusions were 23 failures and 7 cancellations; all 30 `CI` gate jobs themselves finished with success or failure. Job medians are runner time in minutes (`completed_at - started_at`, excluding runner queue and scope-only no-ops; success and failure both count). Use them as a baseline, not as a green-run benchmark.

| Required job | Samples | Median (min) |
|---|---:|---:|
| Scope | 30 | 0.22 |
| Lint, typecheck, licences | 30 | 2.67 |
| Platform checks (Windows) | 30 | 2.33 |
| Test Daemon 1/3 (Linux) | 22 | 6.88 |
| Test Daemon 2/3 (Linux) | 22 | 7.03 |
| Test Daemon 3/3 (Linux) | 21 | 6.78 |
| Test Daemon 1/3 (Windows) | 21 | 7.77 |
| Test Daemon 2/3 (Windows) | 21 | 8.37 |
| Test Daemon 3/3 (Windows) | 21 | 8.27 |
| Test other packages (Linux) | 29 | 5.65 |
| Test spec replays (Linux) | 19 | 20.52 |
| Spec (Quint) | 19 | 12.83 |
| Spec (Quint simulator) | 18 | 24.98 |
| Spec trace validation (then also Apalache) | 19 | 3.65 |
| Build the Daemon | 22 | 1.60 |
| Smoke-test Linux x64 | 22 | 0.27 |
| Smoke-test Linux arm64 | 22 | 0.20 |
| Smoke-test Windows x64 | 22 | 1.92 |
| Windows service end to end | 22 | 3.05 |
| Relay (fmt, clippy, tests) | 21 | 0.55 |
| CI | 30 | 0.05 |

The removed benchmark shards each took a median 3.52 min (22 each), aggregation 0.44 min (22), and Desktop budgets 1.87 min (30). macOS Daemon and other-packages jobs took 18.49 min (14) and 3.27 min (5), respectively, excluding queue; they already did not block `CI`. The Apalache step took a median 31 s (18) in the trace job.

| Elapsed from run creation to `CI` completion | Runs | Before (observed median) | After (estimated median) | Within 8 min |
|---|---:|---:|---:|---:|
| PR | 19 | 26.00 min | 26.00 min | 3/19 |
| Push to main | 11 | 28.28 min | 28.28 min | 0/11 |
| Combined | 30 | 27.14 min | 27.14 min | 3/30 |

The estimate replays each run with benchmark and Desktop-budget jobs removed and subtracts the observed Java and Apalache steps from trace validation. It preserves the other jobs' observed completion times and the gate's observed tail (including its wait for a runner). It does not assume faster queueing or quantify the cache fix without a new hosted run. None of the removed work set the merge gate's observed critical path. Across the 30 runs, Quint simulation was last 11 times, other-package tests nine, spec replays five, lint/typecheck four, and Windows Daemon tests once. Meeting 8 minutes still requires reducing or splitting the deterministic spec work and measuring the Windows shards; no required spec coverage was dropped here.
