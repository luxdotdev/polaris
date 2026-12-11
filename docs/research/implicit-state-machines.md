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

## Decisions (2026-12-11)

- **Pure views use `viewOf`**, not a store library. A store owns where state lives; these views have no state of their own, and the mapping would be hand-written inside a derived atom anyway. Moving the Desktop App's stores from zustand to XState Store is a separate question, tracked in ENG-1526.
- **Order-dependent flows use XState** as a pure decider, as Output's front tab does.
- **Scope of the first migration (ENG-1527):** Wave 0 and the 35 high findings, in the Desktop App and the Mobile App together. Wave 2 goes ahead only if the pattern scales: the final task of ENG-1527 reports changed lines per finding, which traced bugs reproduced, and what the shared pieces did not cover.
- **Integration:** the work lands on this document's branch (PR #165), by a Constellation of Opus and Neon workers.
- **Still open:** whether later waves use `@anomaly/tear-browser`, decided by the Wave 0 spike (ENG-1529).
