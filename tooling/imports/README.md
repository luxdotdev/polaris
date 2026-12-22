# Daemon startup import budget

- `bun tooling/imports/check.ts` checks the current checkout against `budget.json` without starting a Daemon.
- `bun tooling/imports/check.ts --update` lowers each limit independently when the graph shrinks. It still exits 1 if any limit is exceeded. To raise a limit, edit the budget by hand and explain why.
- `bun tooling/imports/check.ts --report` ranks the ten static import edges that would remove the most reachable modules if made dynamic. It shows the Polaris and dependency counts and the sum of the removed inputs' source bytes, not shipped bytes or memory. The size accounts for alternate paths and cycles. This mode reports without gating.

The only budgeted entry is `daemon.serve`, the command measured by the PR benchmark. It includes `main.ts` plus the static graph of `transport/serve.ts`, not the other CLI commands. The walk follows Bun's production export conditions, with tree shaking and its annotations disabled. Dynamic `import()` edges, Bun/Node built-ins and native `.node` add-ons do not count. Modules under `node_modules` count as dependencies.

Literal `require` calls count unless a reviewed `deferred` entry in `budget.json` names the exact edge and explains why startup cannot invoke it. An entry fails the current check if that edge goes away or becomes a static import. A historical comparison skips the same edges where they still existed; it doesn't require the base to have them.

On a breach the check rebuilds the merge base against `origin/main` (local `main` as a fallback), or the branch named by `GITHUB_BASE_REF`. It uses a temporary checkout and the base's locked dependencies from Bun's offline cache, without lifecycle scripts. This extra work is only on the failure path and can take longer than the normal check. If history or cached packages are missing, the check still fails on the measured counts. New modules are grouped by the first new module in each shortest-path subtree; each group shows the shortest static chain to its root. An old file that is newly reachable counts as new.

## Static versus runtime (571f2b7f6, Bun 1.4.4)

An empty Polaris home and a free trace port gave `POLARIS_DEBUG_MODULES=1` counts of 793 Polaris modules and 295 dependencies. The static check found 811 and 313 respectively. Comparing full paths in `require.cache` found no runtime-only paths. The 18 extra Polaris modules and 18 extra dependencies below all sit behind the literal `require("./fatalSignature.ts")` in the fatal-error callback in `apps/daemon/src/telemetry/recentCrashes.ts`. The `deferred` entry for that conditional edge reconciles the static count with startup. Disabling DCE annotations recovers the Effect modules Bun otherwise omits from the build graph. No dependency gap remains other than the fatal-error branch.

| Directory | Static-only modules |
| --- | --- |
| `apps/daemon/src/telemetry/` | `diagnostics/scrub.ts`, `fatalSignature.ts` |
| `packages/feedback/src/` | `constants.ts`, `crashSignature.ts` |
| `packages/telemetry/src/` | `constants.ts`, `crash.ts`, `crashSources.ts`, `histograms.ts`, `models.ts`, `performanceClass.ts`, `schema.ts` |
| `packages/telemetry/src/identity/` | `difficulty.ts`, `index.ts`, `installation.ts`, `proofOfWork.ts`, `signatures.ts`, `store.ts`, `wire.ts` |
| `@noble/curves/` | `ed25519.js`, `utils.js`, `abstract/curve.js`, `abstract/edwards.js`, `abstract/fft.js`, `abstract/frost.js`, `abstract/hash-to-curve.js`, `abstract/modular.js`, `abstract/montgomery.js`, `abstract/oprf.js` |
| `@noble/hashes/` | `_md.js`, `_u64.js`, `sha2.js`, `sha3.js`, `utils.js` |
| `@noble/post-quantum/` | `_crystals.js`, `ml-dsa.js`, `utils.js` |

A trace-port collision admits four runtime-only Polaris modules through `traces/receiver.ts`'s dynamic import: `data/listener.ts`, `data/linuxListener.ts`, `data/connection.ts` and `data/sqlite/files.ts` (paths relative to `apps/daemon/src/`). This is why the startup comparison uses a free port. An existing Polaris home may also activate lazy branches; the static budget intentionally ignores those.
