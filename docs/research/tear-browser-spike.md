# Spike: `@anomaly/tear-browser` on one Desktop App pane (ENG-1529)

Wave 0 spike for ENG-1527 (see [implicit-state-machines.md](implicit-state-machines.md), "Where Tear fits"). Tested `@anomaly/tear-browser` (`*.tear.tsx`, Tear's Chromium component mode) against one real Desktop App renderer pane with async state — **Vulnerabilities** (`VulnerabilitiesMode`, Wave 1 high finding `15-8`) — with its preview fixtures mounted in place of the IPC bridge.

## Recommendation

**No — do not use `@anomaly/tear-browser` (`*.tear.tsx`) in Wave 1 or Wave 2.**

Once worked around, it genuinely works: it mounted the styled `VulnerabilitiesMode` pane in headless Chromium, caught and shrunk the real `15-8` bug (`Alert "Refused on V-1" rendered on V-7`) to 6 steps, replayed deterministically under `--replay … --twice` (45 identical exchanges), and recorded clean screenshots. Four concrete reasons make it the wrong fit for Wave 1 and Wave 2:

1. **Broken on TypeScript 7 (`typescript@7.0.2`).** `@anomaly/tear`'s single-file AST splitter (`dist/mbt/ast-split.js`) calls `ts.createSourceFile(..., ts.ScriptTarget.Latest, …)` from `"typescript"`. Polaris pins `typescript@7.0.2`, whose package root exports only `{ version, versionMajorMinor }` and no JS compiler API, so every `*.tear.tsx` crashes before bundling (`undefined is not an object (evaluating 'ts.ScriptTarget.Latest')`). Checked upstream `@anomaly/tear@0.3.1` release notes too: only Python plans and the MIT licence switch changed from `0.3.0`.
2. **~60–100× slower than `*.tear.ts`, outside ADR 0143's CI budget.** Warm trials ran at **0.95–1.44 s/trial** (10 steps/trial) after a **20.5 s** cold Vite build, saturating around `--jobs 2` (~5.2 CPU-s/trial under SwiftShader). At ADR 0143's default `POLARIS_TEAR_RUNS=200` (`--jobs 2`), one pane would take **~3.5 minutes** (nightly 500 runs: **~8 minutes**), and shrinking a single failure took **65 s**. Existing renderer `*.tear.ts` models run at **15.6 ms/trial** (`pullDetail.tear.ts`: 200 runs / 2,800 steps in 3.11 s), and `VulnerabilitiesMode.test.tsx` in `happy-dom` runs 7 tests in **1.89 s** (9–64 ms/test).
3. **Requires a separate Chromium binary and splits `playwright-core` versions.** Electron's Chromium cannot be reused. Every dev machine and CI runner would have to download Playwright's `chromium-headless-shell` rev `1234` (**95.7 MiB** download, **203.5 MiB** unpacked), pinned to `@anomaly/tear-browser`'s `playwright-core@1.62.1`, whereas `apps/desktop` already pins `playwright-core@1.63.0` (rev `1243`).
4. **The Wave 1/Wave 2 bugs do not need Chromium.** The 15-8 refusal leak and the other Wave 1 high findings are store, hook, and state-scoping bugs that `viewOf` enumerations, XState `xstate/graph` walks, `*.tear.ts` store/controller models, and `happy-dom` tests already catch in milliseconds.

Revisit only if upstream drops its TypeScript 5 compiler API dependency and a specific feature has a browser-only race (focus trapping, CSS/Web animations, or layout/virtualizer timing that `happy-dom` cannot model) worth a low-run or nightly-only suite.

---

## Setup and API check

- **Target pane:** `apps/desktop/src/renderer/features/vulnerabilities/ui/VulnerabilitiesMode.tsx` (Wave 1 high finding `15-8`: `useChanges(at)` lives in `VulnerabilitiesPanel` above keyed `<Detail key={open.id}>`, so a Daemon refusal on record A renders on record B after selection changes).
- **Live docs and source checked:** `anomalyco/tear` (`dev`) `web/book/src/content/docs/mbt/browser.mdx`, `components.mdx`, `examples/component-app/tests/{combobox,modal}.tear.tsx`, and `hosts/browser/src/{index,chromium,component,host}.ts`; npm registry metadata for `@anomaly/tear@0.3.1` and `@anomaly/tear-browser@{0.3.0,0.3.1}`.
- **Package versions tested:** `@anomaly/tear@0.3.0` (repo pin) with `@anomaly/tear-browser@0.3.0` installed in a throwaway scratch dir (`/tmp/tear-browser-spike-*`), temporarily symlinked into `node_modules/@anomaly/` for the spike and deleted afterwards. To get past the TypeScript 7 AST-splitter crash during the spike, `typescript@5.9.3` was installed alongside `@anomaly/tear@0.3.0` inside the scratch dir only.
- **Machine:** Mac Studio (`macos/aarch64`), Bun `1.4.4`, Vite `8.3.1`.

### Licence check

Checked against `AGENTS.md` (Attribution) and `scripts/licenses.ts` (`ALLOWED`):

| Package | Version | Declared licence | Runtime dependencies | Allowlist status |
|---|---|---|---|---|
| `@anomaly/tear-browser` | `0.3.0` | `MIT OR Apache-2.0` | `playwright-core@1.62.1` | Allowed |
| `@anomaly/tear-browser` | `0.3.1` | `MIT` | `playwright-core@1.62.1` | Allowed |
| `playwright-core` | `1.62.1` | `Apache-2.0` | none | Allowed (`apps/desktop` already has `1.63.0` as a devDependency) |

`@anomaly/tear-browser` would also be a `devDependency` (not shipped in production bundles), and both it and `playwright-core` pass the allowlist.

---

## What ran and what did not

### What did not run (or failed without workarounds)

1. **`tear test <file>.tear.tsx` against the repo's `typescript@7.0.2`:** Failed immediately with exit code 3 before discovery/bundling:
   ```text
   error: undefined is not an object (evaluating 'ts.ScriptTarget.Latest')
   ```
   `node_modules/@anomaly/tear/dist/mbt/ast-split.js:19,552` imports `ts from "typescript"` and calls `ts.createSourceFile(…, ts.ScriptTarget.Latest, …)`. TypeScript 7 ships only `version` and `versionMajorMinor` at the package root.
2. **Default zero-config `Bun.build` (omitting `build: "vite"`):** Failed with exit code 1:
   - Dozens of CSS warnings (`invalid @ rule encountered: '@source' / '@utility' / '@theme' / '@tailwind'`) because bare `bun build` does not run `@tailwindcss/vite`.
   - Hard resolution errors on Vite `?worker` imports (`./pierre.worker.ts?worker`, `./parse.worker.ts?worker`, `./syntax.worker.ts?worker`) pulled in transitively through the renderer graph.
3. **Launching without Playwright's `chromium-headless-shell`:** Failed with exit code 1 (`Executable doesn't exist at …/chromium_headless_shell-1234/chrome-headless-shell-mac-arm64/chrome-headless-shell`) even though Electron (`electron@44.9.3`) is installed in `node_modules/electron`.
4. **Repo test runner discovery (`tooling/test/tear.ts`):** `TEAR_FILE` is `/\.tear\.ts$/`, so `bun run test:tear` and `watchdog.ts` do not currently discover `*.tear.tsx` files.

### What ran (with the scratch `typescript@5.9.3` shim + `build: "vite"` + `chromium-headless-shell`)

1. **`build: "vite"` against `apps/desktop/vite.config.ts`:** Succeeded with zero changes to `vite.config.ts` (Vite `8.3.1`, `@tailwindcss/vite`, `@rolldown/plugin-babel` React Compiler). Tear's `vite-runner.js` overrides `root`, `base`, and `input`, strips nothing needed, and writes `.tear-deps` (2,248 source files, 61 MB bundle output — even without importing `app/slots.tsx` directly, `VulnerabilitiesMode` → `TopBar`/`useOpenInEditor` pulls in `app/slots.tsx` and the full renderer graph).
2. **AST-split build cache:** Editing only the host/test side (`observe`, `choices`, `check`) hit the cached Vite build in **99–353 ms** without re-running Vite (`0 ms` with `--no-build`).
3. **Real finding `15-8` reproduction and shrinking:** A 6-action model (`select`, `open-dismiss`, `pick-reason`, `confirm-dismiss`, `cancel-dismiss`, `accept-proposal`) plus a stand-in `daemon` service answering `dismiss` with either `{ ok: true }` or `{ ok: false, error: { code: "Conflict", message: "Refused on <id>" } }` failed on trial 4 (`assert:alert-scoped-to-open-record`) and shrunk to 6 steps:
   ```text
   1. ui/open-dismiss
   2. ui/pick-reason
   3. ui/confirm-dismiss
   4. daemon -> {"ok":false,"error":{"code":"Conflict","message":"Refused on V-1"}}
   5. ui/cancel-dismiss
   6. ui/select ("Uploaded HTML is served inline on the app's origin" -> V-7)
   check: Alert "Refused on V-1" rendered on V-7
   ```
4. **Deterministic replay (`--replay … --twice`) and screen recording (`--record`):** Passed `--twice` with identical exchanges (`both runs made the same 45 exchanges`) and wrote 8 styled 1280×800 PNG frames (`164–197 KiB` each) visibly showing `Refused on V-1` rendered on `V-7`.
5. **Multi-trial passing runs (`1`, `10`, `20` trials across `--jobs 1/2/4`):** Passed cleanly with `10` steps/trial and real `@tanstack/react-virtual` layout (no fake `offsetWidth`/`offsetHeight` patch).

---

## Which Chromium was needed

**A separate Chromium binary (`chromium-headless-shell`) was required; Electron's Chromium could not be used.**

- `@anomaly/tear-browser`'s `sharedBrowser()` (`dist/chromium.js:136`) calls `playwright-core`'s `chromium.launch({ headless: true, args: chromiumArgs(), env: launchEnv(), … })` with no `executablePath` option or environment variable override.
- Playwright launches `chrome-headless-shell` over `--remote-debugging-pipe` with Ring-2 determinism flags (`--deterministic-mode`, `--use-angle=swiftshader`, `--js-flags=--predictable --predictable-gc-schedule --random-seed=1337 --hash-seed=1337`). Electron's binary is a full Electron runtime, not `chrome-headless-shell`, and Polaris's existing Playwright scripts (`apps/desktop/scripts/lib/electron.ts`) launch Electron via `_electron.launch()` or attach via `chromium.connectOverCDP()`.
- Neither local machines (`~/Library/Caches/ms-playwright` did not exist on this Mac Studio) nor `.github/workflows/*` currently install Playwright browsers.
- Installing into a scratch `PLAYWRIGHT_BROWSERS_PATH` via `@anomaly/tear-browser`'s `playwright-core@1.62.1` downloaded:
  - `chromium_headless_shell-1234` (Chrome `151.0.7922.34`): **94.7 MiB** compressed, **201 MiB** unpacked.
  - `ffmpeg-1011`: **1.0 MiB** compressed, **2.5 MiB** unpacked.
- **Version-skew trap:** `@anomaly/tear-browser@0.3.0` and `0.3.1` exact-pin `"playwright-core": "1.62.1"` (rev `1234`), while `apps/desktop/package.json` pins `"playwright-core": "1.63.0"` (rev `1243`, Chrome `153.0.8010.12`). Running `apps/desktop`'s `playwright-core install` installs rev `1243`, which `@anomaly/tear-browser` will not find.

---

## What mounting the fixture APIs took

Mounting `VulnerabilitiesMode` inside `export function mount(root, ctx)` took **~85 lines** and required no changes to product code, with three specific bridges:

1. **Both `standInBridge(fake)` and `window.polaris = fake`.** The preview helper `Preview.tsx` spreads `...window.polaris`, assuming Electron's preload already populated it. In standalone Chromium `window.polaris` is `undefined`, and some components (`features/onboarding/ui/useAvailability.ts`, `shell/commands.ts`) read `window.polaris` directly instead of calling `polaris()` from `features/bridge.ts`. Installing the fake IPC object on both `window.polaris` and `standInBridge(...)` (answering `harness.models` and `harness.availability`, no-op `subscribe`/`onAppEvent`) prevented page errors.
2. **Wrapping `fixtureVulnerabilitiesApi()` over Tear's in-band `fetch`.** `fixtureVulnerabilitiesApi()` resolves `dismiss` and `reopen` synchronously in memory. To let Tear's switch control response ordering and inject refusals, the mount wrapper forwarded `dismiss` and `reopen` to `fetch(`${ctx.urls["daemon"]}/dismiss`, …)` (against `services: ["daemon"]`), delegating to `baseApi.dismiss`/`reopen` only when the switch replied `{ ok: true }` and returning the refusal error when it replied `{ ok: false, error }`. `watch` stayed directly on `fixtureVulnerabilitiesApi()`.
3. **Standard providers + viewport wrapper.** Reused `resetViews()`, `vulnerabilitiesAppState()`, `createNavigation({ app: store, storage: null })`, `createCommandRegistry({ platform: "mac" })`, `<AppProvider>`, `<TooltipProvider>`, and `<VulnerabilitiesLayer api={api}>`, wrapped in `<div className="flex h-screen w-screen flex-col">` with `import "../../../styles.css"`. Unlike `mount.testing.tsx` in `happy-dom`, no `HTMLElement.prototype.offsetWidth`/`offsetHeight` patch was needed because real Chromium measured `@tanstack/react-virtual` rows directly.

Other panes (`exposure/preview`, `requests/preview`, `traces/preview`) follow the same `*Layer` + `fixture*Api()` pattern and would take a similar 60–100 line wrapper each; panes without a `*Layer` context that talk directly to `polaris()` would intercept IPC methods through the `fakePolaris.request`/`subscribe` object instead.

---

## Timings

All measurements taken on the same Mac Studio (`macos/aarch64`, Bun `1.4.4`), with `maxSteps: 10` per browser trial.

### Build and cache

| Step | Wall time | Output / notes |
|---|---|---|
| Cold Vite build (`with slots.tsx`) | **20.09 s** | 2,248 source files in `.tear-deps`, 61 MB built bundle |
| Cold Vite build (`without slots.tsx` import) | **20.46 s** | Same 2,248 files / 61 MB (`VulnerabilitiesMode` pulls `slots.tsx` transitively) |
| Warm cache hit (`vite build`) | **99–353 ms** | Reused on host-only edits (`observe`/`choices`/`check`) |
| `--no-build` | **0 ms** | Skips hash check and bundler |

### Per-trial timings (`vulnerabilities.spike.tear.tsx`, 10 steps/trial)

| Run | Wall time | User / Sys CPU | Amortized / trial | Steady-state warm / trial | Notes |
|---|---:|---:|---:|---:|---|
| 1 trial, cold build (`--jobs 1`) | **25.56 s** | 40.0 s / 5.3 s | — | — | 20.46 s build + **5.10 s** cold Chromium + trial 1 |
| 10 trials, cached (`--jobs 1`) | **17.23 s** | 39.0 s / 15.3 s | **1.71 s** | **1.44 s** | 99 ms cache, 4 s trial 1, then 13 s across trials 2–10 |
| 10 trials, `--no-build` (`--jobs 1`) | **17.02 s** | 40.3 s / 17.4 s | **1.70 s** | **1.44 s** | Confirms steady-state cost is Chromium/DOM, not hashing |
| 20 trials, cached (`--jobs 2`) | **23.18 s** | 74.9 s / 19.2 s | **1.15 s** | **0.95 s** | 240 ms cache, 5 s warmup, ~1.5× over `--jobs 1` |
| 20 trials, cached (`--jobs 4`) | **21.58 s** | 85.5 s / 18.8 s | **1.06 s** | **0.97 s** | Saturates (~5.2 CPU-s/trial under SwiftShader) |
| Finding + shrinking `15-8` (`--seed 1`) | **77.93 s** | 141.7 s / 42.5 s | — | — | Hit bug on trial 4 at **13 s**; shrinking took **65 s** |
| `--replay … --twice --record` (6 steps × 2) | **25.16 s** | 30.0 s / 6.3 s | — | — | 2 cold runs + 8 PNG captures (~12.4 s per recorded replay) |

### Comparison against existing Desktop App tests on the same machine

| Suite | Mode | Runs / tests | Wall time | Per-trial / per-test |
|---|---|---:|---:|---:|
| `vulnerabilities.spike.tear.tsx` | `@anomaly/tear-browser` (Chromium, `--jobs 2`) | 20 trials (200 steps) | 23.18 s (cached) / ~44 s (cold) | **~1.15 s** (warm) |
| `vulnerabilities.spike.tear.tsx` (projected) | ADR 0143 default (`--runs 200 --jobs 2`) | 200 trials (2,000 steps) | **~215 s (~3.6 min)** cold | **~0.95–1.15 s** |
| `review/data/pullDetail.tear.ts` | `@anomaly/tear` local host (`--jobs 2`) | 200 trials (2,800 steps) | **3.11 s** | **15.6 ms** |
| `main/github/viewedMarks.tear.ts` | `@anomaly/tear` local host (`--jobs 2`) | 200 trials (2,800 steps) | **26.08 s** | **130 ms** |
| `VulnerabilitiesMode.test.tsx` | `bun test` + `happy-dom` | 7 tests | **1.89 s** | **9–64 ms** |

## Cleanup

All spike artifacts were removed before committing: the temporary `*.tear.tsx` file, the temporary `node_modules/@anomaly/tear-browser` symlink, the restored `node_modules/@anomaly/tear` symlink, `apps/desktop/node_modules/.cache/tear`, and `/tmp/tear-browser-spike-*` (including the downloaded `chromium_headless_shell-1234` and `ffmpeg-1011` binaries). Neither `package.json` nor `bun.lock` was modified.
