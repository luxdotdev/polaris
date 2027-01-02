# Contributing to Polaris

Thanks for helping. This guide covers what you need to make a change that passes review. [`AGENTS.md`](AGENTS.md) holds the same rules in the form coding agents read; when the two disagree, `AGENTS.md` wins and this file needs fixing.

## Before you start

- **Read the vocabulary.** [`CONTEXT.md`](CONTEXT.md) defines host, daemon, workspace, agent session, turn, session state and the rest. Use those words exactly in code, comments, docs and UI copy; UI copy writes them in lowercase.
- **Read the product and design docs** for anything a user sees: [`PRODUCT.md`](PRODUCT.md) (users, voice, principles) and [`DESIGN.md`](DESIGN.md) (tokens, components, motion, brand).
- **Check the decisions.** The reasons behind the architecture are in [`docs/adr`](docs/adr), and research notes in [`docs/research`](docs/research).
- **Open an issue first** for a large change, a new dependency, or anything that changes the protocol, so we can agree on the shape before you build it.

## Setup

You need [Bun](https://bun.sh) 1.4.4 or later (the exact version is pinned in `package.json`'s `packageManager`) and git. The tests that start a relay (the relay's own, the daemon's linked device tests, the mobile app's relay tests) also need [rustup](https://rustup.rs): cargo builds `apps/relay` on their first run.

```sh
git clone https://github.com/luxdotdev/polaris.git
cd polaris
bun install                        # also installs the git hooks
bun run --cwd apps/desktop dev     # the desktop app, with its own dev daemon
```

Other entry points:

```sh
bun run --cwd packages/ui gallery  # the design system's gallery
bun run --cwd apps/site dev        # the marketing site at localhost:3000
```

Each app and package has a README with its own commands.

Some tests read the docs bundle, `packages/docs/dist/docs-bundle.json`, which git ignores. `bun run worktree:setup` builds it; worker worktrees that Polaris creates run `bun install && bun run worktree:setup` as their setup, so they start with it.

### On Windows

Windows is experimental. The same commands work on Windows 11 x64, with these differences:

- **You also need Git for Windows and Node 24 or later.** The git hooks are `sh` scripts, which Git for Windows runs. The lint runs oxlint through Node, which loads its TypeScript plugins; an older Node fails with "Unknown file extension .ts".
- **The dev build has no macOS Daemon.** A darwin build needs `codesign`, so `dev` builds every other target. From a Windows checkout you can install a dev Daemon on a WSL distro, or a Linux or Windows Host, but not on a Mac. A development build never installs, upgrades or restarts the Daemon of the computer it runs on (ADR 0007).
- **The dev Daemon listens on a named pipe**, not `daemon.sock` (ADR 0059). When an installed Polaris is running, `dev` uses its Daemon instead; set `POLARIS_DESKTOP_DAEMON=dev` to get the dev Daemon anyway.
- **Script leases are local.** `bun run lease`, `bun run bench` and the Desktop smokes take a lock file in your temp directory, never the Daemon's lease (see The heavy lease).

## The stack, briefly

- Bun, Turborepo, TypeScript, oxfmt for formatting and oxlint for linting.
- **Effect 4** (pinned exactly, with every `@effect/*` package matching). Its APIs differ from Effect 3: read `node_modules/effect/AGENTS.md` and `node_modules/effect/ai-docs/` rather than older guides. Services use `Context.Service`, functions `Effect.fn`, errors `Schema.TaggedError`.
- **Lifecycle changes go through the state machines** (XState v6 alpha, pinned exactly): session states in `apps/daemon/src/engine/session.ts`, connection states in `packages/client/src/connection.ts`. Never add ad-hoc `if (state === …)` lifecycle code. The event log stays the source of truth; update the model-based tests and the Mermaid diagrams with the machine.
- Terminals use `Bun.Terminal`, never node-pty.

## Making a change

Tests use `bun test` and live next to the code as `*.test.ts`. Before you commit, run the tests for what you changed:

```sh
bun test <path>                    # one file or folder
bun run --cwd <package> test       # a package, both tiers
```

The git hooks then run what they can locally, and a pull request runs the rest; see [Checks](#checks).

### Git hooks

`bun install` points git at `tooling/hooks`. A checkout without dependencies installed is refused with a message.

- **pre-commit** and **pre-push** are described in [Hooks and budgets](#hooks-and-budgets).
- **commit-msg** strips session trailers and session URLs; this repository doesn't record them.

Run the same checks by hand with `bun run quality <files…>` (fixes), or with `--check`, `--dirty`, or `--range <a>..<b>`.

Never bypass a hook with `--no-verify`. If one is broken, fix it or say so in your pull request.

### Lint and maintainability

`bun run lint` is oxfmt's format check plus the lint ratchet. The shared config and the full rule list are in [`packages/lint-config`](packages/lint-config/README.md).

- **The ratchet.** Existing violations are counted per file and rule in `tooling/lint/baseline.json`. Lint fails when a count goes up, so new files must be clean and old files may not get worse. When you fix baselined violations, run `bun run lint:baseline` and commit the lowered counts with the fix. Never raise a count by hand.
- **Size and complexity.** Files stay under 750 lines and functions under a cognitive complexity of 15. Split along seams: a folder whose `index.ts` is the module's interface, not a `utils.ts`.
- **No disable comments** for `max-lines` or `sonarjs/cognitive-complexity`. Any other `oxlint-disable` needs a reason beside it.
- **Comments** are at most two lines and say what the code does or warn about a trap. Why the code is the way it is belongs in an ADR under `docs/adr/`, with a one-line pointer. JSDoc on an API is exempt.
- **Type assertions** need a `// SAFETY: …` line stating the invariant. Parse `unknown` at the boundary with Effect Schema.
- **Effect rules:** build tagged values with their Schema constructors; branch on `_tag` with `Match` or `Predicate.isTagged`; handle tagged errors with `Effect.catchTag`.

Repository-wide formatting commits are listed in `.git-blame-ignore-revs`. Run `git config blame.ignoreRevsFile .git-blame-ignore-revs` once to skip them in `git blame`.

### Performance

The daemon must stay light on a Raspberry Pi 4 and a small Linux VM, and the desktop app has budgets (under 1 GB in a heavy session, display-rate frames, a workspace switch under 100 ms). If your change could move memory, CPU or latency, run the relevant benchmark scenarios before and after against your machine's baseline:

```sh
bun run bench sessions history --runs 3 --compare packages/bench/baselines/<machine>.json
```

Don't regress a baseline silently: fix it, or explain it in the commit and update the baseline in the same change. Anything that wakes an idle daemon (timers, polling, watchers) must justify itself in the `idle` scenario. No benchmark gates a merge. What does is a module count: `bun run lint` counts the modules the Daemon imports at start, and the linux-x64 smoke starts a Daemon and counts those it really loaded (`bun tooling/imports/startup.ts`), both against `tooling/imports/budget.json`. The limit only goes down (load new features on first use). See [`packages/bench`](packages/bench/README.md).

### The specification

The event store, the Engine's streams, recovery, approvals and the Client's resume are specified in Quint in [`packages/spec`](packages/spec/README.md) and tested against the real code by the model-based tests in `apps/daemon/src/verification/`.

A change to how commands are decided, committed, acknowledged, streamed, resumed or recovered (in the protocol, `apps/daemon/src/engine/`, `apps/daemon/src/store/` or `packages/client/src/resume.ts`) must update the spec and its README in the same change, and keep these green:

```sh
bun run spec                             # Quint typecheck, scenario tests, simulator
bun test apps/daemon/src/verification    # model-based tests
```

### User-facing work

Design work starts from `DESIGN.md` and the accepted mockups. Check both themes (dark and light), all three densities, Reduce Motion and the colourblind diff palette. Copy is terse and peer to peer: no emoji, no exclamation marks, and glossary terms exactly as `CONTEXT.md` defines them.

## Checks

This section describes `.github/workflows/ci.yml` and `nightly.yml`. When it disagrees with them, it needs fixing.

### Required lane

A PR carries only deterministic checks, and a merge requires them ([ADR 0151](docs/adr/0151-only-deterministic-checks-gate-a-merge-and-the-nightly-finds.md)). The `CI` job is the merge gate: every job below must pass or skip by scope. A push to main runs the same lane without scope skips. macOS runs only in the nightly.

On a pull request, CI selects by what the change affects (`turbo query affected` over the merge commit, which includes dependents). A change to `bun.lock`, `package.json`, `turbo.json`, `tsconfig.base.json`, `patches/`, `tooling/` or `.github/` runs everything.

| Job | PR scope | What makes it deterministic |
|---|---|---|
| Scope (Linux) | Always | Fixed inputs: the PR merge commit and its first parent. |
| Lint, typecheck, licences (Linux) | Always | Static checks, including the Daemon import budget and that every test file has a lane; script and release-signer tests use controlled inputs. |
| Platform checks (Windows) | Always | The remote-only Client's fixed test list and scripts typecheck. |
| Tests (Linux packages, Windows Daemon) | Affected packages | Fast and slow tiers only; fixed property and model seeds, with nondeterministic and quarantined tests excluded. |
| Spec replays (Linux, four shards) | Spec, Protocol, Constellation or a language runtime dependency changed | Committed fixtures and replay assertions; recorded file times only balance the shards. |
| Spec (Quint) and Spec (Quint simulator, two shards) (Linux) | `packages/spec/` or Quint pin changed | Static typecheck, explicit scenarios and fixed Quint seeds. |
| Spec trace validation (Linux) | Spec, Engine, store, verification or Client resume changed | Fixed-seed Engine model tests and replay of their committed events. |
| Daemon build, Linux/Windows smokes and Windows service | Daemon or Client affected, or a file `scripts/build-daemon.ts` imports changed (`tooling/ci/buildInputs.ts`) | Build pinned sources, check artifact identity and selftests, exercise an isolated Daemon and its pipe or service lifecycle. On linux-x64, the exact count of modules a Daemon loads at start. No latency budget. |
| Relay: fmt, clippy and Rust tests (Linux) | Relay affected | Pinned toolchain and locked dependencies; fixed contract and behavior assertions. |
| CI (Linux) | Always | Aggregates the job conclusions; a failed or cancelled required check cannot pass. |

See [the ENG-1738 timing sample](tooling/ci/required-lane.md) for job medians and the critical path.

### Report lane

These report and block no merge. The nightly is for finding things and may be red; the required lane must not be.

- **Nightly**, once a night on main: every package in all three tiers on Ubuntu and macOS; on Windows the Daemon in all three tiers and the Client tests CI runs there. A red job files a `ci-red` issue.
- **The darwin-arm64 Daemon build**, signed and selftested, and a list of the last day's `ci-bypass:` merges.
- **Daemon benchmarks** report against the last three available scheduled nights (or the checked-in reference to start). A scenario failure turns its shard red; no metric gates.
- **Desktop budgets** build and exercise the Desktop App under Xvfb. Memory, Workspace-switch latency and frame pacing run together only in the nightly.
- **Quarantined tests**, run by the nightly on each OS. The job stays green whatever they do; their issues track them.
- **Property and model-based tests at 500 runs** (`POLARIS_PBT_RUNS=500`, `PBT_MAX_RUNS=500`, `POLARIS_TEAR_RUNS=500`), in the nightly on random seeds, one job per engine (fast-check, Tear models, Tear properties), so one failing can't hide another. Each prints the command that repeats its run.
- **The Quint simulator at 20,000 samples** on a random seed it prints, in four nightly shards. A violation's fix adds its trace to the spec as a scenario `run`.

### New Models

`.github/workflows/models.yml` looks on models.dev once a day and opens a pull request for Models the catalogue lacks ([ADR 0172](docs/adr/0172-hosts-fold-models-by-a-list-the-site-serves.md)). Check what its description asks, then merge it like any other. It needs the repository secret `MODELS_PR_TOKEN`; without it, a run that finds a Model fails. To run it by hand: `bun apps/site/scripts/models/update.ts`, then `bun run --cwd packages/client prices`.

### Test tiers

- **Fast tier**: every test file outside the slow and nightly tiers (including fast Tear property tests, `*.prop.test.ts`). Each file has a budget of 2 s. A run lists the files over it, in the job summary under CI; the list warns and fails nothing. Speed a listed file up or rename it.
- **Slow tier**: files named `*.slow.test.ts` (or `.tsx`, including `*.prop.slow.test.ts`) and Tear model tests (`*.tear.ts`). A file belongs here when it runs a real daemon process, real network or SSH, heavy real git, model-based or property runs, or Quint, or when it takes over 2 s.
- **Nightly tier**: files named `*.nightly.test.ts` (or `.tsx`) that cover behaviour that cannot be tested deterministically. The watchdog runs them only with `--tier=nightly`; its default `all` is fast and slow only. A live test of a signed-in Harness calls `useCallerHome()` (`apps/daemon/src/harness/acp/testing/callerHome.ts`), which reads the caller's home from `POLARIS_TEST_CALLER_HOME`; every other test has an empty HOME.

`bun run lint` fails when no lane runs a test file (`tooling/ci/lanes.ts` reads the workflows and the packages' `test` scripts): a fast or slow file needs a command in `ci.yml`, a nightly file one in `nightly.yml`.

The watchdog behind each package's `test` script takes `--tier=fast|slow|nightly|all` and defaults to `all`, so `bun run --cwd <package> test --tier=slow` runs a package's slow tier (including its `*.tear.ts` model tests at 200 runs, overridable with `POLARIS_TEAR_RUNS`) by hand. No hook runs it; CI is the first place it runs by itself. [ADR 0096](docs/adr/0096-tests-split-into-a-fast-and-a-slow-tier.md) has the tier split, and [ADR 0143](docs/adr/0143-tear-for-model-and-property-tests.md) sets the Tear conventions and the `fast-check` rule (existing `fast-check` suites stay as they are; new model, concurrency and property tests use Tear).

#### Seeds

A property test runs the same cases on every run of a commit. fast-check calls spread `pbtSeed()` (`apps/daemon/src/verification/pbt.ts`) or fix their own seed; Tear property tests get `PBT_SEED` from the test preload (`tooling/test/pbtSeed.ts`); `tear test` defaults to seed 1. `POLARIS_PBT_SEED=<n>` overrides the first two, `POLARIS_TEAR_SEED=<n>` the model tests; the nightly's 500-run jobs pass random ones.

A test sleep of any length fails lint (`polaris/no-fixed-sleep`) unless a `while`, `do` or `for(;;)` loop polls with it, up to 50 ms a turn; `*.nightly.test.ts` is exempt ([the rule](packages/lint-config/README.md#polarisno-fixed-sleep-pluginspolarisfixedsleepmjs)). That poll has no cap: one that gives up after a number of tries or an elapsed time fails lint too (`polaris/no-capped-poll`, [the rule](packages/lint-config/README.md#polarisno-capped-poll-pluginspolariscappedpollmjs)), so the test's own timeout is the only limit. That is 60 s by default (`tooling/test/watchdog.ts`; `apps/daemon`'s preload sets it too), and no test sets a shorter one: it only ends a hang.

#### Regression entries

A random seed's find becomes a fixed case that every later run replays first, on PRs too. A failing model test prints a line for it, and the nightly's `ci-red` issue carries the same line:

```
Regression entry for apps/daemon/src/verification/store.model.slow.regressions.json: {"seed":20261222,"path":"0","case":"01056c51a28c","issue":"ENG-"}
Regression entry for packages/client/src/resume.tear.regressions.json: {"token":"tpbt1_…","issue":"ENG-"}
```

In the PR that fixes the bug, add the entry to the JSON array in that file (create it if it isn't there) with the issue's number. Check that the test fails on the entry with the fix undone and passes with it.

- **fast-check**: the test calls `pbtAssert(import.meta.path, property, { numRuns, ...pbtSeed() })` (`apps/daemon/src/verification/pbt.ts`) instead of `fc.assert`. `case` fingerprints the input that `seed` and `path` draw.
- **Tear models**: `tooling/test/tear.ts` replays the tokens, so any `*.tear.ts` can have entries when it runs through a package's `test` script or `bun run test:tear`; plain `bunx tear test` skips them.
- **Tear properties** have no file: replay with the printed `PBT_REPLAY=…`, then pin the minimal input with `.example([...])`.

A malformed entry fails the test, and so does a stale one (the generators or choices changed, so it no longer replays the same case) and a file no test reads. For a stale entry, find the bug again with its fix undone and commit the new entry, or delete it if another test covers the bug.

#### Tear model and property tests

- **Required for stateful code**: new or changed concurrent or stateful code (locks, caches, controllers, retries, queues, anything with async interleavings) ships with a `*.tear.ts` model, or a `*.prop.test.ts` for a pure transform. If it doesn't, the PR says why. Review checks that the model's invariants fail on a planted bug (see "Plant a bug" below), that no trial-wide sticky flag hides a failure after its first occurrence, and that each mask is keyed to its race (`knownBug` slug and issue), not to a whole trial.
- **Files**: property tests live beside the code as `<name>.prop.test.ts` (or `<name>.prop.slow.test.ts`) using `@anomaly/tear/pbt/bun`; model tests live beside the code as `<name>.tear.ts` with `export default test({...})` from `@anomaly/tear/mbt`. Effect 4 fiber-scheduled models use `EffectStepScheduler` from `@polaris/protocol/tear-effect` (not `@anomaly/tear/host/effect`; see ADR 0143).
- **Scheduled passes**: any `*.tear.ts` whose host provides a `scheduler` hook automatically gets a second pass with `--schedule random` in CI, nightly and `bun run test:tear`; override with a `// tear-schedules: pct, random` (or `none`) comment directive.
- **Confirmed, unfixed bugs**: model tests call `knownBug(slug, { issue })` (passes as `PASS (masked)` under default `--masks skip`; `--masks run` fails on them); property tests use `test.failing("known bug: <slug>", …)` with the minimal input pinned via `.example([...])`.
- **Run**:

  ```sh
  bun run test:tear                                          # every workspace's *.tear.ts (200 runs + scheduled passes)
  bun run test:tear packages/client --runs 50                # one package or file with tear flags
  cd packages/client && bunx tear test src/foo.tear.ts --runs 200
  ```

- **Replay a failure token** (add `--twice` to confirm determinism):

  ```sh
  cd packages/client && bunx tear test src/foo.tear.ts --test <id> --replay tpbt1_… --twice
  PBT_REPLAY=tpbt1_… bun test packages/client/src/foo.prop.test.ts -t '<name>$'
  ```

- **Plant a bug** before trusting a new test: temporarily break one line of the code under test (or declare `bug: "<name>"` in `test({...})` and pass `--plant-bug`), confirm the shrunk failure and replay token reproduce it, then revert and confirm the test passes. `.tear-failures/` is gitignored.

#### View state

- **Required for UI state**: a view chosen by more than one value goes through a `viewOf` or a machine, with its enumeration or graph walk ([ADR 0145](docs/adr/0145-a-view-chosen-by-several-values-goes-through-a-viewof-or-a-machine.md)). A `viewOf` is a pure function from the inputs to a tagged union, rendered through one exhaustive `Match`, and its test runs `forEveryCombination` over every input's domain. An order-dependent flow is an XState machine used as a pure decider, with snapshots in a store outside the component, keyed by its record, and a test that walks every reachable state with `walkMachine`.
- **Shared pieces** in `@polaris/view-state` (see its README): the action store for a user action (re-entry ignored, survives unmount), `resourceOf` for a Host's feed (Host away is a state), `createLatest` for requests a newer one supersedes. The wiring around them (which answer belongs to which request, replies after an unmount) gets a Tear model, as above.

### The heavy lease

Wrap a heavy local run (a full suite, a build, a simulator) in the `heavy` lease, so agents on one host take turns:

```sh
bun run lease heavy -- bun run --cwd apps/daemon test
```

Every run on a host takes the same local lock, `/tmp/polaris-heavy.lock`, whichever Harness or terminal started it:

- **With `POLARIS_HOST_SOCKET`** (an agent session's shell) it first takes the Daemon's lease, held for that agent session until the command's process exits. Then it takes a shared `flock` on the file. The Daemon's lease has capacity 1, like `bench` and `smoke`; Settings → Hosts can change it, and the shared lock lets that many run together.
- **Without it** (your terminal, or a Harness whose shell lacks the variable) it takes an exclusive `flock`, so it never runs beside any other holder.

The command and the processes it starts inherit the open file, so the lock lasts until the last process holding it exits, not only the wrapper or the command. A background process the command leaves behind keeps the lock if it still has the file open. The kernel drops the lock with that last process, so a killed holder never leaves it behind. Anything at that path but a regular file of yours (a symlink, a FIFO, a directory) is refused.

On Windows every run takes an exclusive lock on `polaris-heavy.lock` in your temp directory, with or without `POLARIS_HOST_SOCKET`: a file opened with no sharing, which Windows closes with its last holder.

`bench` and `smoke` work the same way, and the bench and smoke scripts take theirs themselves. Use `bun run lease`, not `polaris lease`, for these three: `polaris lease` alone takes only the Daemon's lease, so a run without `POLARIS_HOST_SOCKET` doesn't see it.

### Quarantine

A test that flakes is made deterministic or goes into quarantine the first time, and CI never retries it. `tooling/test/quarantine.json` lists each one by file, test, OS, issue and date; every run prints what it skips, and the nightly still runs them.

`bun run lint` fails on an entry without an `ENG-` issue and on one whose file is gone. An entry older than 30 days has expired: it fails no check, but lint prints it and the nightly's Quarantined job lists it in its summary. Fix the test or delete it. Remove the entry in the change that fixes the test. [`tooling/test/quarantine.md`](tooling/test/quarantine.md) has the steps and the entry format.

### Hooks and budgets

| Where | What runs | Budget |
|---|---|---|
| pre-commit | Format and lint on staged files: fully staged files are formatted and restaged, partially staged ones only checked | under 10 s |
| pre-push | Format and lint on the pushed commits' files without writing, typecheck of the changed packages and their dependents, the changed packages' fast tier, and when `scripts/` changed, its typecheck and tests | under 90 s |
| Required lane | The table above | under 8 min |

The budgets are targets: nothing fails when one is exceeded. Open an issue when you see a hook or the required lane go over. Dependents' tests and the slow tier are CI's job.

### The pull request flow

Every change reaches main through a pull request, so the required lane runs on it, and merges with a merge commit, whose subject names the issue. [ADR 0097](docs/adr/0097-every-change-reaches-main-through-the-required-lane.md) says why.

```sh
gh pr merge <number> --merge --subject "Merge: <what changed> (ENG-123)"
```

Merge only when `CI` is green. The ruleset that enforces this is not on yet, so check it yourself; once it is, add `--auto` (`gh pr merge --auto --merge …`) and GitHub merges when the required lane passes.

An admin who must merge past a red required lane uses `--admin` and says why in a `ci-bypass: <reason>` line in the merge message:

```sh
gh pr merge <number> --admin --merge --subject "Merge: <what changed> (ENG-123)" --body "ci-bypass: <reason>"
```

The nightly's bypass job lists each merge to main from the last day with that line.

### A red main or nightly

A job that fails, times out or is cancelled on its own on a push to main or in the nightly files a rolling `ci-red` issue in Linear: one open issue per failing job, titled `CI red: <workflow> / <job>`. Cancelling a whole run files nothing, since `ci-red` is cancelled with it. The Nightly build files the same issues, and also when its whole run is cancelled. A repeat failure comments on the open issue, and so does a recovery. Nothing closes the issue for you; close it once the job is fixed. If the job failed on a flake, quarantine the test. When a model or property test failed, the issue has the entry to commit with the fix (see [Regression entries](#regression-entries)).

A job no runner acquired has no result: GitHub cancelled it before any step ran, and its annotation says `The job was not acquired by Runner`. A required job in this state still blocks `CI`, but `ci-red` warns without filing a test failure. `ci-rerun.yml` re-runs such jobs once when Nightly finishes on main, unless something else in the run is red, because GitHub's re-run would retry that too. Nothing re-runs the Nightly build, so there a job without a runner files an issue. A job with no steps cancelled for any other reason, such as a job timeout, stays red.

## Borrowed code

Polaris is Apache-2.0. When you copy or adapt code from another project, rather than depending on it:

1. Copy only from permissively licensed sources: MIT, Apache-2.0, BSD, ISC, 0BSD, Unlicense, or MPL-2.0 (file-level). **Never copy from GPL or AGPL sources**, and don't read them for code.
2. Pin the exact upstream commit.
3. Add a header to every file with borrowed code, for example `// Portions adapted from owner/repo@abc1234 (MIT)`.
4. Add an entry to [`ATTRIBUTION.md`](ATTRIBUTION.md): source repository, pinned commit, licence, the Polaris files it landed in, and what changed.
5. Run `bun run licenses:check`. It fails on dependencies outside the allowlist; `bun run licenses` regenerates [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## Pull requests

- Keep each pull request to one coherent change, with tests.
- Say what changed and why, and how you checked it. For UI changes, include screenshots in both themes.
- [Checks](#checks) says what CI runs on your pull request, which results block it, and how it merges.
- By contributing, you agree that your contributions are licensed under the [Apache License 2.0](LICENSE).

## Conduct and security

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately, as described in [`SECURITY.md`](SECURITY.md), never in a public issue.
