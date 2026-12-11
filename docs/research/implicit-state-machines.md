# Implicit state machines in the UI (ENG-1521)

A survey of the Desktop App renderer, the Mobile App and `packages/ui` for view state that is implied by several independent values instead of held in one. It follows ENG-1338, where the Profiles sidebar's "Restart with profiling needs a trace…" hint showed beside listed recordings: one component decided from the trace target, another from the profile list, and nothing related the two.

The full list is in [implicit-state-machines-catalog.md](implicit-state-machines-catalog.md). No product code changed in this task.

## Result

- **257 findings** in 1,253 files at base `9b7d7969b`: 35 high, 136 medium, 86 low. 213 are in the Desktop App, 41 in the Mobile App, 3 in `packages/ui`.
- **168 are temporal** (order or history matters) and **89 are derived** (the view is a pure function of current inputs).
- **129 carry a traced bug**: a surveyor's claim, from reading code, that a wrong render or a lost or repeated action is reachable today. None was run in the app. Four high ones were confirmed by a second read (02-4, 05-2, 08-1, 15-8); the rest are leads.
- **123 are size S**, 114 M and 20 L.
- The renderer has **one XState machine** today (Output's front tab, `features/session/output/front/machine.ts`). The survey also lists 107 files whose state is already explicit in a reducer, a machine or one tagged value; they are at the end of the catalog.

## What counts

A finding is a piece of UI where two or more values jointly choose what shows, only some combinations are intended, and nothing rules out the rest. Five patterns, with how often each appears (a finding can have several):

| Pattern | Findings | What it looks like |
|---|---|---|
| Product of flags | 211 | `loading`, `error` and `data` as three values; a status string beside a nullable beside a boolean |
| Sequence in flags | 179 | submit, pending, done or failed kept in `useState` flags, refs and effects |
| Split decision | 102 | two components decide for one region from different sources; a boolean prop such as `recorded` carries one's state to the other |
| Sibling conditionals | 54 | empty, loading, error and content as separate `cond ? <A/> : null` siblings |
| CSS-hidden state | 12 | views kept mounted and switched by `hidden` classes on separate conditions |

A single toggle, a tagged value behind one exhaustive switch, and state already in a machine or reducer do not count.

## How the survey ran

The file set is every `.tsx` under `apps/desktop/src/renderer`, `apps/mobile` and `packages/ui/src`, plus the `.ts` files there that hold state (matched on `useState`, `useReducer`, `useSyncExternalStore`, store and status markers). Tests, `*.testing.*`, Tear models, preview fixtures and icons were left out. That is 1,253 files, split into 21 shards of about 330 KiB.

One read-only agent per shard read every file in its list and wrote one verdict per file. A script then checked that each shard reported exactly its listed paths and that the line count each agent reported for a file was within 10% of the file's length. All 21 shards passed with no missing, extra or short-read file. One finding was reported twice across a shard boundary (07-12 and 08-1) and appears once.

Limits:

- Agents judged severity and reachability from code. Nothing was run. A second pass confirmed four of the 35 high findings and found none wrong, which is a small sample.
- `.ts` files with no state marker were not read, so a pure helper that decides a view from its arguments could be missed.
- Anchor line numbers are the agents' and were not re-checked by script.
- The Electron main process, the Raycast extension, the glasses app and the site were out of scope.

## The same few shapes

202 of the 257 findings match at least one of six shapes. The counts come from matching words in each finding's text, so they overlap and are approximate.

| Shape | About | High | Example |
|---|---|---|---|
| Two views at once, or copy that contradicts the view | 73 | 7 | ENG-1338; 09-2, "Waiting for a host" on a merged pull request |
| Pending state lost when the component unmounts | 61 | 10 | 15-2, the 5 s profile capture's button re-enables after a tab switch |
| Stale or out-of-order async result | 60 | 9 | 09-7, an older Risk Summary run overwrites a newer one; 15-8, a refusal shown on the next record |
| Host away or reconnecting has no state | 60 | 13 | 06-7 and 15-7, a blank panel while the Host is away |
| Stuck loading with no way out | 57 | 15 | 08-10, "Reading the pull request…" after the first load fails |
| An action re-entered while pending | 26 | 9 | 08-1, ⌘↵ twice sends a Request twice; 05-2, a cancelled rename still runs |

This matters for the plan: these are not 257 unrelated machines. Three shared pieces cover most of them (below).

## Would XState catch most of them?

Partly. It fits the 168 temporal findings and is the wrong tool for the 89 derived ones.

**Derived views: a `viewOf` function, not a machine.** When the view depends only on current inputs, a machine adds events and transitions that don't exist. The fix is one pure function from the inputs to a tagged union, rendered through one exhaustive `Match`. The input spaces are small: the median derived finding has a raw product of 48 combinations, and the largest has 5,760. A test can enumerate all of them, which is a proof by exhaustion and stronger than sampling.

**Temporal flows: XState as a pure decider.** Output's front tab is the pattern: `createMachine` with typed events, snapshots kept in a store outside the component, and a test that walks every reachable state with `xstate/graph`. Holding the snapshot outside the component fixes the "lost on unmount" shape by construction, and a `pending` state that ignores a second `submit` fixes re-entry. The graph walk checks a rule in every reachable state, and can render each state to check the view.

**What XState does not catch.** A machine only knows the events it is sent. The stale-result and Host-away shapes are bugs in the wiring around the decider: which request an answer belongs to, and whether the feed's end reaches the view. Those need a test that drives the real hook or store with replies in a chosen order.

## Where Tear fits

Tear is the right tool for the wiring and the wrong one for the enumerations.

- **Enumerating a derived view: a plain loop.** Tear's property tests draw 100 random cases. For a space of a few hundred combinations, a cartesian product in an ordinary `*.test.ts` checks every one and is simpler to read. Use a Tear `*.prop.test.ts` only where an input is unbounded (a list, a string, a count).
- **Walking a machine: `xstate/graph`.** It visits every reachable state exactly once. Tear would visit them at random.
- **Interleavings around a machine: Tear models.** A `*.tear.ts` over the real store with `concurrency: 2` produces the double submit; a fake service answered out of order produces the stale result; an `unmount` action between `send` and its reply produces the lost pending state. The 11 Tear models already in the Desktop App cover stores and controllers this way, but none asserts what renders.
- **Rendered components in Chromium: Tear's component mode (not yet in the repo).** `@anomaly/tear-browser` runs a `*.tear.tsx` that mounts one component in headless Chromium on a virtual clock, with stand-in services, shrinking and replay tokens. It would let a model drive a mounted pane and assert on the DOM. It is a new dependency and was not tried here; whether it works with the renderer's IPC-shaped APIs (the preview fixtures' fake APIs would have to be mounted in the page) needs a spike.

## Plan

### Wave 0: the shared pieces and the rule

One change that sets the convention, with an ADR:

1. **`viewOf` and its enumeration helper.** A naming convention (`viewOf(inputs)` beside the component, returning a tagged union) and a small test helper that takes each input's domain and runs a check over the product.
2. **A resource view that includes the Host.** One union for "loading, ready, empty, failed, Host away" that feeds and stores resolve to, so a watch that ends while the Host is away is a state and not silence. About 90 findings are a Host-away or stuck-loading shape.
3. **An action machine.** One XState decider for "idle, pending, done, failed" with re-entry ignored, the snapshot kept in a store keyed by what the action is on, so it survives an unmount and never shows on another record. About 80 findings are a re-entry or lost-on-unmount shape.
4. **A latest-wins request helper** that drops an answer whose key is no longer the current one. About 60 findings are a stale-result shape.
5. **A graph-walk test helper** that renders each reachable state of a machine.
6. **A spike of `@anomaly/tear-browser`** on one pane, to decide whether Wave 1 uses it.
7. **The rule in `AGENTS.md`**, next to the Tear rule: a view chosen by more than one value goes through a `viewOf` or a machine, with its enumeration or graph walk.

### Wave 1: the 35 high findings

Sliced by feature directory so workers don't share files: Session (10-1, 10-11, 11-2), Editor (04-5, 05-2, 05-7, 05-9), Review and Risk (01-1, 08-10, 09-1, 09-2, 09-7), Data (03-1, 04-1), Constellation (02-3, 02-4), Requests (08-1), Vulnerabilities and Exposure (06-7, 15-7, 15-8), Traces (15-2), Machines and Extensions (06-10, 07-1), Simulator and Terminal (14-9, 14-11), the question card in `packages/ui` (21-1), and the Mobile App (17-5, 17-6, 18-1, 18-2, 18-3, 19-1, 20-4, 20-5, 20-6). Each fix ships with the enumeration or model that fails without it, and each traced bug is reproduced first: an unreproduced one is recorded as such, not fixed blind.

### Wave 2: medium findings, by feature

136 findings, most of them size S or M once Wave 0's pieces exist. Low findings are fixed when their file is next touched.

Wave 2 runs as its own Constellation (ENG-1583) on `lucas/eng-1583-explicit-view-state-wave-2-the-136-medium`, after the four `@polaris/view-state` gaps from the Wave 1 verdict are closed (ENG-1555). The slices are cut by directory so parallel workers don't share files. Slices MX, XA and XB touch pairing, linking, secrets or sign-in, so each has a security loop.

| Slice | Issue | What | Findings |
|---|---|---|---|
| MA | ENG-1584 | Mobile: launch gate aside, Duo, thread strip and Visualization card | 17-11, 18-5, 17-3, 20-2, 20-7 |
| MB | ENG-1585 | Mobile: Constellation screen and a handed claim's verdict | 17-8, 17-9 |
| MC | ENG-1586 | Mobile: Review body, queue, asks and Send back | 18-6, 19-2, 19-4, 19-5 |
| ME | ENG-1587 | Mobile: shared sessions and Product telemetry | 19-8, 19-9, 19-10, 19-7 |
| MX | ENG-1588 | Mobile: Link this iPhone gate, Unlink, Host connection status | 17-1, 18-4, 19-6 |
| SA | ENG-1589 | Session: Output panes, rail, Aside and the Subagent tab | 09-9, 10-3, 10-4, 11-5, 11-6, 12-5 |
| SB | ENG-1590 | Session: conversation rows, command, tool and Visualization cards | 11-7, 12-1, 12-2, 12-3, 12-4 |
| SC | ENG-1591 | Session: fork, older turns, Context readout, Intent column, computer use | 09-11, 10-10, 10-2, 10-7, 11-4, 11-8 |
| EA | ENG-1592 | Editor: Explorer, Changes, Commit box and diff tabs | 04-6, 04-7, 04-8, 04-9, 04-10 |
| EB | ENG-1593 | Editor: language tooling, symbol search, blame, Tab completion status | 04-12, 05-8, 05-3, 05-4, 05-5 |
| EC | ENG-1594 | Editor: refactor preview, pane body, viewers and the finders | 05-6, 06-1, 05-10, 06-2, 06-4, 04-3, 04-4 |
| RA | ENG-1595 | Review: Review Checkout chip, menu, discard and clone | 08-5, 08-6, 08-7, 08-8 |
| RB | ENG-1596 | Review: merge, reviewers, bot menu, publish, a worker's Claim | 08-11, 08-12, 08-13, 09-10, 08-9 |
| RC | ENG-1597 | Review: centre pane, Turn picker, diff recovery, risk panel, pull list | 09-3, 09-4, 09-5, 09-6, 09-8, 07-9 |
| CM | ENG-1598 | Comments: line composer, Submit review, feedback rows, session drafts | 01-6, 01-7, 01-8, 01-9 |
| DA | ENG-1599 | Data: filter well, cell inspector, staged edits, Query Log | 03-2, 03-3, 03-4, 03-8 |
| DB | ENG-1600 | Data: Data Sources list, SQL tab, Data Source Approval card | 03-5, 03-9, 03-10 |
| CA | ENG-1601 | Constellation: Logbook, Message the lead, focus, tab states, Loop row, questions, stats | 02-1, 02-2, 02-5, 02-6, 02-7, 02-8, 02-9 |
| TA | ENG-1602 | Traces: main panel, sidebar, Profiles, setup | 14-16, 14-17, 15-1, 15-3, 15-5 |
| HA | ENG-1603 | Start a sweep, Exposure probe, Requests empty states | 15-9, 06-8, 08-2, 08-3 |
| TB | ENG-1604 | Simulator: live stream and input connection | 14-10 |
| GA | ENG-1605 | Settings: Editor pages and Memory | 12-8, 12-9, 12-11, 12-12, 12-15 |
| GB | ENG-1606 | Settings: Usage, telemetry rows, auto-archive, resources, confirm row, Command line card | 13-1, 14-4, 13-2, 13-6, 13-9, 21-2, 01-5 |
| LA | ENG-1607 | Shell: offline indicator, Workspace bar, sidebar, session rows, stage and overlays | 16-1, 16-2, 16-3, 16-4, 15-11 |
| NA | ENG-1608 | Needs You and sharing | 07-4, 07-5, 07-6, 14-6, 14-7, 14-8 |
| OA | ENG-1609 | Harness picker and cards, onboarding, setup card, Open folder | 06-11, 06-12, 06-13, 07-7, 06-6, 07-8 |
| OB | ENG-1610 | Sent attachments, composer menus, Browser tab | 01-2, 01-11, 01-4 |
| XA | ENG-1611 | Hosts and devices: Add a host, Relay row, Remote agents, Devices, Desktop apps access | 06-14, 06-16, 07-2, 04-2, 15-10 |
| XB | ENG-1612 | Secrets and sign-in: Secret Request card, Add Polaris account, Harness sign-in terminal | 11-1, 13-4, 13-5, 14-12 |

#### Rules for every Wave 2 slice

These are the Wave 1 rules plus the three conditions of its verdict.

1. **One issue per slice.** Every commit subject names the slice's issue.
2. **Per finding, the test comes first.** Read the catalog entry. Where it has a traced bug, reproduce it with a failing test before changing behaviour. Where it has none, make the view explicit and write a test for each Unguarded row: one that shows the wrong render or the lost or repeated action, or a note that the row can't be reached and why. A bug that doesn't reproduce goes in the claim's `notDone` with what was tried; it is not fixed blind.
3. **The shape follows the kind.** A derived finding gets a `viewOf` to a tagged union, rendered through one exhaustive `Match`, with `forEveryCombination` over its inputs. A temporal finding gets a machine with a `walkMachine` graph walk, its snapshot held outside the component, and a `*.tear.ts` model where the bug is an interleaving (two actions in one round, replies out of order, unmount between send and reply).
4. **Use `@polaris/view-state`.** If a piece doesn't fit, say so in the claim; don't fork it locally. The Lead decides whether the package changes.
5. **Planted-bug evidence in the claim.** For each new enumeration, graph walk or Tear model, name a plant and what it turned red. Write enumerations as two-way properties ("shown exactly when"), never as a copy of the implementation.
6. **Every call site reads the view.** The claim lists each place that decides the region and shows it reads the one `viewOf` or machine. A second decider left behind is a defect.
7. **Keep the fix to the finding.** No drive-by refactors, no low findings, no medium findings from another slice. A file at the 750-line cap is split along a seam, never given a disable comment. If one finding needs more than about 400 changed product lines, ask the Lead before going on.
8. **What the user sees.** Load the `product-design` skill. A visible change carries light and dark screenshots with synthetic names, or a preview scene when a build can't get the heavy lock. Copy uses CONTEXT.md's terms.
9. **Lifecycle goes through the machines.** Session State and Connection State are read from the existing machines, never from ad-hoc checks.
10. **Run the whole package before claiming**, under the heavy lock (`mkdir /tmp/heavy.lock`, and `rmdir` it explicitly as well as in a `trap`). The Desktop App's renderer runs in one process, as CI does: `cd apps/desktop && bun test src/renderer`. The Mobile App runs `bun run --cwd apps/mobile test`, which includes the release-bundle check: a `*.tear.ts` or app module reads no `*.testing.ts` import when it loads.
11. **Claims say what wasn't run**, and build output is removed before claiming.

## Decisions (2026-12-11)

- **Pure views use `viewOf`**, not a store library. A store owns where state lives; these views have no state of their own, and the mapping would be hand-written inside a derived atom anyway. Moving the Desktop App's stores from zustand to XState Store is a separate question, tracked in ENG-1526.
- **Order-dependent flows use XState** as a pure decider, as Output's front tab does.
- **Scope of the first migration (ENG-1527):** Wave 0 and the 35 high findings, in the Desktop App and the Mobile App together. Wave 2 goes ahead only if the pattern scales: the final task of ENG-1527 reports changed lines per finding, which traced bugs reproduced, and what the shared pieces did not cover.
- **Integration:** the work lands on this document's branch (PR #165), by a Constellation of Opus and Neon workers.
- **Tear in the browser: no** for Wave 1 and Wave 2 ([tear-browser-spike.md](tear-browser-spike.md), ENG-1529): it breaks on TypeScript 7, needs its own Chromium, and runs about 1 s per trial against about 16 ms for a `*.tear.ts`; no Wave 1 bug needed Chromium.
- **Wave 2 goes ahead** (Lucas, 2026-12-11, after PR #165 merged): the 136 medium findings, on the terms of the verdict under "Wave 1 results". The slices and rules are under "Wave 2" above. The 86 low findings and the Wave 1 follow-ups (ENG-1556 to ENG-1577) stay out of scope.

## Wave 1 results (2026-12-11)

Wave 0 (`@polaris/view-state`, ADR 0145) and all 35 high findings are on the lead branch at `59db1a6f4`, in 21 slices, 7 cross-model reviews (RV0 and 6 group reviews), 17 review-fix tasks (W0F and 16 in Wave 1), 3 security-fix tasks and a 3-round security loop. The facts below come from each Task's accepted claim and the Lead's Logbook notes. Line counts come from `git show --numstat` on each Task's own commits, and the "reproduced" column is the workers' report: the Lead or a reviewer re-showed the red for most slices, not all.

### Per finding

"Reproduced" means a test that failed on the base before the fix. "Caught by" is the test kind that guards it now: **enum** (an enumeration with `forEveryCombination`), **walk** (a `walkMachine` graph walk), **Tear** (a `*.tear.ts` model), **render** (a rendered component or hook test with a fake bridge), **unit** (plain tests through the real module). Passes counts the slice plus each fix round that touched the finding.

| Finding | Tasks | Reproduced | Caught by | Shared piece | Not covered by the shared pieces | Passes |
|---|---|---|---|---|---|---|
| 01-1 Accept popover | R2, FR2 | yes (render) | walk, Tear, render | `createMachineStore` (own `acceptRunMachine`) | The first pass fixed one row with a local retry counter and no pattern; a run that resumes from its kept progress needed its own machine | 2 |
| 02-3 Task row second line | C1 | yes (4 DOM tests) | enum (384), render | `forEveryCombination` | nothing | 2 (FNC tightened the enumeration) |
| 02-4 Claim review form | C1, FNC | yes (7 DOM tests) | walk, enum, Tear, render | `createMachineStore` (own 6-state machine), `walkMachine`, `renderEach` | `actionMachine` has no dismissed state, head-scoped approval or refusal, or settled-before-fold | 2 |
| 03-1 Table tab | D1, FRD | yes (both traced bugs) | enum (1,152), render | `forEveryCombination` | Nothing helps a hook answer only for the input it belongs to; keyed by hand in `useDescribe` and `usePages` | 2 |
| 04-1 Data write card | S3, FS3 | yes (4 of 4) | enum, render | `createActionStore` | Which answer is in flight (Run or Deny) had to be recorded beside the store | 2 |
| 04-5 Inline chat card | E3, FEI | yes (3 Card tests) | enum (108), render | `forEveryCombination` | The editor's CodeMirror version as an input to a React view; bridged through the layers store | 2 |
| 05-2 Rename field | E1, FEE | yes (render) | walk, Tear, render | `createMachineStore` (own `renameMachine`) | `MachineStore.send` returns no emitted actions, so effects are read off the snapshot | 2 |
| 05-7 Buffer banner and save | E2, FEE | yes (5 tests) | unit, Tear | none | A 3-line wiring fix needed no view; `bannerFor` was out of the Area. The buffers Tear model found a pre-existing bug outside the 35 (stale conflict after the disk returns to base bytes) | 2 |
| 05-9 Pane body and Save dialog | E1, FEE | yes (3 of 5) | enum, render | `forEveryCombination` | nothing; the first enumeration mirrored `paneOf` and was rewritten as properties | 2 |
| 06-7 Exposure panel | H1, FNH | yes (component) | enum (4,320), render | `resourceOf`, feed fold, `forEveryCombination` | Tagging a snapshot with its environment; banner-over-last-value vs full-panel layouts; a manual Retry that reopens a watch | 2 |
| 06-10 Extensions reveal | X1, SXF1-3 | yes (page test) | walk, render | `walkMachine`, `createLatest` | Snapshot kept in `useState`, not a store, so a secret never outlives the page; identity of the Daemon (hostId) as an input | 4 (security loop) |
| 07-1 Restart daemon | A1, FNA | yes (render) | walk, render | `createMachineStore` (own 6-state `restartMachine`) | `actionMachine` has 4 states; preview, confirm and leave needed their own | 2 |
| 08-1 Requests Send | A1, FNA | yes (DOM) | Tear, render | `createActionStore` | The action store has no rename: a key that changes on Save needed an alias map | 2 |
| 08-10 Review centre pane | R1, FR1 | yes (render) | enum, render | `forEveryCombination` | nothing; the first enumeration copied the if-chain | 3 |
| 09-1 Diff reveal | R1, FR1 | yes (2 of 19) | walk, render | `walkMachine` | The reveal owner had to sit above a component that remounts when the diff loads | 3 |
| 09-2 No Review Checkout | R1, FR1 | yes (58 of 120 combos) | enum (480), render | `forEveryCombination` | State held outside React (`asked`, a non-reactive Set) kept missing from the view's inputs | 3 |
| 09-7 Risk Summary run | R2, FR2 | yes (Tear) | Tear | `createLatest` | Feed items and end had to be fenced by subscription token, not by request key | 2 |
| 10-1 Outbox | S1, FS1 | yes (3 hook tests) | Tear, render | none (own `outboxRunner`) | A list of entries that settles against a feed with no view mounted; no piece models that | 2 |
| 10-11 New session, Fork | S2 | yes (3 of 3) | enum (128), render | `forEveryCombination` | nothing | 2 (FS1 tightened the enumeration) |
| 11-2 Composer keys | S1, FS1 | partly: esc yes; the recall/another-owner ↵ bug did not reproduce and was not fixed | enum, render | `forEveryCombination` | nothing; a timer still followed the raw flag until FS1 | 2 |
| 14-9 Simulator tab | T1, FT | yes (component) | enum, render | `forEveryCombination` | A status reported by a child that unmounts, keyed by hub (epoch, port, token); written locally | 2 (first fix regressed) |
| 14-11 Terminal drawer | T2, FT | yes (enum, Tear) | enum, Tear, render | `createLatest`, `forEveryCombination` | nothing | 3 |
| 15-2 Profiles attach | A1, FNA | yes (render) | enum (48), render | `createActionStore`, `forEveryCombination` | Two sibling actions that exclude each other, one in a zustand store outside the Area | 2 |
| 15-7 Vulnerabilities workbench | H1, FNH | yes (component) | enum (72+), render | `resourceOf`, feed fold | Disabling actions while away (`canAct`) and manual Retry | 2 |
| 15-8 Dismiss / Reopen | H1, FNH | yes (component) | enum (144), walk, Tear, render | `createActionStore`, `walkMachine` | Failures tagged by action kind; one alert slot across a menu and a body | 2 |
| 17-5 Mobile attachments | M5, FMC | yes (2 of 3) | enum | `forEveryCombination` | nothing | 2 |
| 17-6 Model sheet | M1, FMC | yes (3 of 4) | enum, unit | `createActionStore`, `forEveryCombination` | Models come from a one-shot RPC plus a cache, not a feed; listing keyed by connection epoch by hand | 2 |
| 18-1 Answer in place | M2 | yes (5 of 5) | enum, unit | `createActionStore` | The action machine allows a resubmit from done; refused by hand | 1 |
| 18-2 Home empties | M2, FMC | yes (54 of 624 combos) | enum | `forEveryCombination` | A refused feed is a state `resourceOf` has no word for | 2 |
| 18-3 New session (mobile) | M3, FMC | yes (20 of 108 combos) | enum | `forEveryCombination` | A one-shot check with Check again is not a feed; no React hook harness on mobile | 2 |
| 19-1 Mobile Review | M4, FMR, FMR2 | yes (5 + 2 tests) | Tear, unit | `resourceOf`, feed fold, `createLatest` | Subject-plus-epoch keying; stopping a load when the connection goes | 3 |
| 20-4 Thread composer | M5 | yes (8 of 160 combos) | enum | `forEveryCombination` | nothing | 1 |
| 20-5 Thread screen | M5, FMT | yes (6 of 32 combos) | enum | `resourceOf`, `forEveryCombination` | The 5 s grace and a slow-loading split | 2 |
| 20-6 Sent bubble | M6, FMT, FMT2 | yes (4 controller tests) | walk, Tear, unit | `createMachineStore` (own `sendMachine`), `walkMachine` | `MachineStore.send` reports handled, not changed; a held command id across a refused retry | 3 |
| 21-1 Question card | S3, FS3 | yes (5 of 6) | enum (384+), render | `forEveryCombination` | `packages/ui` has no `effect` or `xstate` dependency: a plain union with a typed match | 2 |

Totals:

- **Reproduced: 35 of 35**, each with at least one traced bug red on the base. One traced bug inside 11-2 did not reproduce and was left alone. Unguarded rows beyond the traced bugs were mostly left as Linear follow-ups.
- **Caught by:** enumeration 24, graph walk 8, Tear model 11, a rendered or unit test only 0. Most findings have two kinds.
- **Shared piece used: 33 of 35.** `forEveryCombination` 24, `createActionStore` 6, `createMachineStore` with the finding's own machine 5, `resourceOf` 4, `createLatest` 4, `walkMachine` 8. None: 05-7 (a 3-line wiring fix) and 10-1 (a runner, not a view).
- **`actionMachine` as written fitted 6 of the 11 action-shaped findings.** The other 5 (01-1, 02-4, 05-2, 07-1, 20-6) needed their own machine on `createMachineStore`, which fitted all of them.
- **Passes:** 2 findings were done in one pass, 26 in two, 7 in three or more.

### Changed lines per Task

Product is non-test source; test is `*.test.*`, `*.tear.ts`, `*.testing.*` and `test/`; other is docs, preview scenes, screenshot scripts and package files.

| Task | Findings | Product +/− | Test +/− | Other +/− |
|---|---|---|---|---|
| W0 | view-state | +322 / −0 | +761 / −0 | +225 / −0 |
| W0F | view-state (RV0) | +130 / −51 | +452 / −77 | +60 / −22 |
| W0S | spike note | 0 | 0 | +138 / −0 |
| S1 | 10-1, 11-2 | +273 / −102 | +564 / −47 | 0 |
| FS1 | 10-1, 11-2, 21-1, 10-11 | +122 / −48 | +484 / −46 | 0 |
| S2 | 10-11 | +120 / −40 | +328 / −0 | 0 |
| S3 | 04-1, 21-1 | +247 / −65 | +498 / −1 | 0 |
| FS3 | 04-1, 21-1 | +245 / −104 | +225 / −8 | 0 |
| X1 | 06-10 | +77 / −9 | +185 / −0 | 0 |
| SXF1, SXF2, SXF3 | 06-10 (V-329 to V-332) | +132 / −28 | +347 / −23 | 0 |
| R1 | 08-10, 09-1, 09-2 | +499 / −178 | +391 / −9 | +26 / −9 |
| FR1 | 08-10, 09-1, 09-2 | +104 / −41 | +444 / −22 | 0 |
| R2 | 09-7, 01-1 | +70 / −12 | +247 / −1 | 0 |
| FR2 | 09-7, 01-1 | +469 / −184 | +811 / −90 | +222 / −0 |
| D1 | 03-1 | +229 / −56 | +146 / −0 | 0 |
| FRD | 03-1 | +34 / −14 | +69 / −28 | 0 |
| C1 | 02-3, 02-4 | +697 / −116 | +1,176 / −0 | 0 |
| FNC | 02-3, 02-4 | +46 / −55 | +109 / −81 | 0 |
| H1 | 06-7, 15-7, 15-8 | +1,163 / −274 | +1,160 / −2 | +32 / −4 |
| FNH | 06-7, 15-7, 15-8 | +206 / −84 | +403 / −170 | +35 / −7 |
| A1 | 08-1, 15-2, 07-1 | +766 / −132 | +893 / −3 | 0 |
| FNA | 08-1, 15-2, 07-1 | +95 / −44 | +217 / −21 | 0 |
| E1 | 05-2, 05-9 | +339 / −164 | +180 / −0 | 0 |
| E2 | 05-7 | +9 / −7 | +60 / −0 | 0 |
| E3 | 04-5 | +164 / −69 | +197 / −10 | +5 / −1 |
| FEE | 05-2, 05-9, 05-7 | +51 / −19 | +547 / −9 | 0 |
| FEI | 04-5 | +39 / −31 | +238 / −1 | 0 |
| T1 | 14-9 | +106 / −40 | +154 / −0 | 0 |
| T2 | 14-11 | +30 / −10 | +182 / −0 | 0 |
| FT | 14-9, 14-11 | +98 / −73 | +299 / −66 | 0 |
| M1 | 17-6 | +122 / −22 | +96 / −0 | 0 |
| M2 | 18-1, 18-2 | +203 / −50 | +147 / −0 | 0 |
| M3 | 18-3 | +213 / −70 | +91 / −0 | 0 |
| M4 | 19-1 | +346 / −138 | +324 / −0 | 0 |
| M5 | 17-5, 20-4, 20-5 | +450 / −172 | +245 / −0 | 0 |
| M6 | 20-6 | +287 / −81 | +464 / −0 | 0 |
| FMT | 20-6, 20-5 | +45 / −15 | +144 / −16 | 0 |
| FMC | 17-6, 17-5, 18-3, 18-2 | +329 / −179 | +263 / −88 | 0 |
| FMR, FMR2 | 19-1 | +135 / −22 | +826 / −11 | 0 |
| FMT2 | 20-6 | +94 / −48 | +139 / −16 | 0 |

Wave 1 alone (every Task but W0, W0F and W0S): **product +8,654 / −2,796, test +13,293 / −769**. The first pass of the 21 slices was product +6,410 / −1,807; the fix round added product +2,244 / −989 and test +5,565 / −696. Per finding that is about **+247 / −80 product lines and +380 test lines**, with a wide spread: 05-7 took +9 / −7 in its first pass, H1's three findings took +1,163 / −274.

### What the reviews found

Each group of slices had a read-only review on a different model, which re-ran revert checks and planted bugs. Every review confirmed that each new test fails with its fix reverted, that nothing new wakes an idle app, and that nothing forked `@polaris/view-state`.

| Review | Slices | High | Medium | Low |
|---|---|---|---|---|
| RV0 | Wave 0 | 0 | 5 | 6 |
| RVN | C1, H1, A1 | 0 | 6 | 10 |
| RVE | E1, E2, E3 | 2 | 3 | 4 |
| RVT | T1, T2 | 1 | 2 | 2 |
| RVR | R1, R2, D1 | 4 | 4 | 3 |
| RVS | S1, S2, S3 | 3 | 3 | 4 |
| RVM | M1 to M6 | 1 | 6 | 6 |

**11 High and 24 Medium** in slices the Lead had accepted with green tests. 19 of the 21 slices needed a fix round; S2 and D1 got only Lows. The same four lapses account for most of them:

1. **A second surface still decided on the raw state** beside the new view (C1 claim forms, H1 detail actions, E3 Open as agent session, S3 composer answering a Question, T1 mount decision). The view was right; one call site didn't read it.
2. **A test that passed a planted bug.** An enumeration asserting one-way implications (M1, M3), a Tear model that followed the code instead of deciding (C1, W0), an enumeration that mirrored the implementation (E1, R1, S2), a vacuous render test (E3), a Tear model with unique prompts that couldn't see a collision (M6). Only the reviews' planted bugs caught these; the Lead's re-run of green tests did not, three times.
3. **Order-dependent slices without a Tear model** were where the Highs were (E1 rename, M4 Review feeds, S1 steers). Each got one in the fix round, and two of those models found further bugs (FEE's buffer model found a pre-existing conflict bug outside the 35; FMT's run of the thread controller model at 500 trials found a duplicated command id that predates Wave 1, fixed in FMT2).
4. **A key that changes or state outside React** missing from the view's inputs (A1's request key on Save, R1's `asked` Set, R2's summary id instead of a subscription token).

Two regressions shipped in first passes and were caught by review, not by tests: R1 lost the TabBar counts on Changes, and T1's Restart from Failed showed two overlays on a dead port.

### Security loop SX1 (06-10, the pairing reveal)

Three rounds, Daybreak Blue and Mythos each round. Found and fixed: **V-329** Medium (the pairing string readable through the Desktop App's inspection outline, pre-existing, window lengthened by X1), **V-331** Medium and **V-330** Low (a held reveal survived a reconnect to a different Daemon), **V-332** Low (a failed reload kept the string in state). All four were confirmed fixed by a sweep on another harness. Exit at round 3: no open Critical, High or Medium.

- **Open Low:** V-333, the reveal's Copy uses `clipboard.write`, not `clipboard.writeSecret`, so the string stays on the clipboard with no clear (pre-existing).
- **Not checked by any sweep:** an end-to-end run through Electron, the relay and `desktop_view`; OS accessibility snapshots and screenshots of the reveal (`data-sensitive` does not cover them); the Daemon side of `extensions.pair`, `list` and `revoke`; crash reports, heap dumps and DevTools; clipboard-manager retention; whether `hello.host.hostId` is authenticated on transports without a client identity.
- Not a vulnerability, follow-up: `hostCard.ts` remounts on every step if a connected Host ever reports a null hostId (unreachable with today's protocol).

### Tear in the browser

**No**, for Wave 1 and Wave 2 ([tear-browser-spike.md](tear-browser-spike.md)). It did catch and shrink 15-8 in a spike, but it breaks on TypeScript 7, needs its own Chromium build, costs about 1 s per trial against about 16 ms for a `*.tear.ts`, and none of the 35 needed a real browser: happy-dom render tests, enumerations, graph walks and `*.tear.ts` models caught all of them.

### Gate and final checks

Gate G1 on `59db1a6f4`: typecheck clean in all four packages; both tiers pass: view-state 40, ui 190, desktop 7,357 (15 skipped), mobile 1,190 (2 skipped). Its first run failed one mobile release-bundle guard (`scripts/testingImports.test.ts`) that FMR's slice-scoped runs had not exercised; FMR2 fixed it. The lint ratchet on the merged branch lowered 5 counts (`useReview.ts`'s 4, now gone, and one in the Daemon's `AttachmentStore.ts` that was already below its count).

### Verdict: the pattern scales, with three conditions

**Yes, go ahead with Wave 2**, because:

- **The pieces fitted.** 33 of 35 findings used a shared piece, and the two that didn't needed none. Where `actionMachine` was too small, `createMachineStore` plus the finding's own machine fitted every time (5 of 5). Nothing was forked.
- **The bugs were real.** All 35 high findings reproduced, though the survey only read code; one traced bug of two inside 11-2 did not.
- **The tests now catch the shape.** After the fix round every finding has an enumeration, a graph walk or a Tear model, the reviews' planted bugs fail them, and two Tear models found bugs nobody had listed.
- **The mediums are smaller.** Of the 136 medium findings, 55 are size S and 8 are L; of the 35 high, 3 were S and 10 L. 47 mediums are derived, which in Wave 1 meant a `viewOf` and an enumeration, the cheapest kind. At Wave 1's rate of about +250 / −80 product and +380 test lines per finding, the mediums would be at most about 34,000 product and 52,000 test lines added; their sizes suggest well under that.

**But at Wave 1's process it costs two passes per finding.** 19 of 21 slices went back for a fix round after green tests and a Lead re-run, and 7 findings needed three or more passes. Wave 2 should not repeat that. The conditions:

1. **Planted-bug evidence in every claim**, not left to review: for each new enumeration, walk or Tear model, a named plant that turns it red, and enumerations written as two-way properties (shown exactly when), never a copy of the implementation.
2. **Every call site reads the view.** A slice's claim lists each place that decides the region and shows it reads the one `viewOf` or machine; review checks for a second decider first.
3. **A Tear model for any order-dependent slice**, and the package's whole suite (not only the feature folder) before claiming.

And four gaps to close in `@polaris/view-state` first, because several Wave 1 slices worked around each:

- `MachineStore.send` should return the emitted actions and whether the snapshot changed (05-2, 20-6, Output's front store).
- The action and machine stores need a way to re-key and to forget settled entries (08-1's alias map; nine keyed stores that never forget).
- `resourceOf` has no state for a refused feed or a one-shot request with a retry (18-2, 18-3, 17-6, 06-7, 15-7 each hand-rolled one).
- A helper for "an answer belongs to the input it was asked for" (03-1, 14-9, 09-7 each keyed it by hand).

Unguarded rows left in the 35 (listed as Linear follow-ups in each claim) belong in Wave 2 with their feature, not in a separate pass.
