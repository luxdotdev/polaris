# Daemon startup import budget

- `bun tooling/imports/check.ts` checks the current checkout against `budget.json` without starting a Daemon.
- `bun tooling/imports/check.ts --update` lowers each limit independently when the graph shrinks. It still exits 1 if any limit is exceeded. To raise a limit, edit the budget by hand and explain why.
- `bun tooling/imports/check.ts --report` ranks the ten static import edges that would remove the most reachable modules if made dynamic. It shows the Polaris and dependency counts and the sum of the removed inputs' source bytes, not shipped bytes or memory. The size accounts for alternate paths and cycles. This mode reports without gating.

The only budgeted entry is `daemon.serve`, the command measured by the PR benchmark. It includes `main.ts` plus the static graph of `transport/serve.ts`, not the other CLI commands. The walk follows Bun's production export conditions, with tree shaking and its annotations disabled. Dynamic `import()` edges, Bun/Node built-ins and native `.node` add-ons do not count. Modules under `node_modules` count as dependencies.

Literal `require` calls count unless a reviewed `deferred` entry in `budget.json` names the exact edge and explains why startup cannot invoke it. An entry fails the current check if that edge goes away or becomes a static import. A historical comparison skips the same edges where they still existed; it doesn't require the base to have them.

The check also fails when a start-up module outside `node_modules` hides an import from the graph: a dynamic `import()` run by a top-level statement, `createRequire`, `import.meta.require`, or `require` of anything but a literal (`eager.ts`). `main.ts` is exempt, because its dispatcher imports one command by design.

On a breach the check rebuilds the merge base against `origin/main` (local `main` as a fallback), or the branch named by `GITHUB_BASE_REF`. It uses a temporary checkout and the base's locked dependencies from Bun's offline cache, without lifecycle scripts. This extra work is only on the failure path and can take longer than the normal check. If history or cached packages are missing, the check still fails on the measured counts. New modules are grouped by the first new module in each shortest-path subtree; each group shows the shortest static chain to its root. An old file that is newly reachable counts as new.

## The modules a real start loads

`bun tooling/imports/startup.ts [--runs <n>]` starts the Daemon from source on an empty home, with `POLARIS_DEBUG_MODULES=paths` and a free trace port, and holds `require.cache` to the same limits. It counts what no static check sees, such as a Layer that imports while it builds, and on a breach names the loaded modules the static graph lacks. CI runs it in the linux-x64 smoke. It gates a count only, never memory or time. A compiled Daemon lists no modules, so the source is what's counted.

The count equals the static one, 758 Polaris modules and 295 dependencies, on each of 10 starts on macOS arm64 and 12 on Linux x64 (Bun 1.4.4, 2026-12-22). Windows also imports `service/windowsControl.ts` at start, so it has its own limit: `windows: { polaris, dependencies }` in the `daemon.serve` entry. The windows-x64 smoke prints the count; until that limit is recorded from a CI run, it gates nothing.

The `deferred` entry is what makes the two agree. Without it the static graph has 18 more Polaris modules and 18 more dependencies, all behind the literal `require("./fatalSignature.ts")` in the fatal-error callback in `apps/daemon/src/telemetry/recentCrashes.ts`.

A trace-port collision admits four runtime-only Polaris modules through `traces/receiver.ts`'s dynamic import: `data/listener.ts`, `data/linuxListener.ts`, `data/connection.ts` and `data/sqlite/files.ts` (paths relative to `apps/daemon/src/`). This is why the startup comparison uses a free port. An existing Polaris home may also activate lazy branches; the static budget intentionally ignores those.
