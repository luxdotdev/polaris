---
status: accepted
---

# A view chosen by several values goes through a viewOf or a machine

## Context

ENG-1338 showed the Profiles sidebar's "Restart with profiling needs a trace…" hint beside listed recordings: one component decided from the trace target, another from the profile list, and nothing related the two. The survey that followed (ENG-1521, `docs/research/implicit-state-machines.md`) found 257 places in the Desktop App, the Mobile App and `packages/ui` where two or more values jointly choose what shows and nothing rules out the unintended combinations; 35 are high severity and 129 carry a traced bug.

Most of them are a few shapes: two views at once, pending state lost on unmount, a stale or out-of-order answer, a Host away with no state, loading that never ends, and an action re-entered while pending. 89 findings are derived (the view is a pure function of current inputs) and 168 temporal (order matters).

## Decision

**A view chosen by more than one value goes through a `viewOf` or a machine, with its enumeration or graph walk.** The shared pieces live in `@polaris/view-state` (`packages/view-state`), used by both apps.

- **Derived views use `viewOf`.** A pure function beside the component, from the inputs to a tagged union, rendered through one exhaustive `Match`. Its test runs a check over every combination of the inputs' domains (`forEveryCombination`); the spaces are small (median 48 combinations), so this is a proof by exhaustion. A Tear `*.prop.test.ts` is for an unbounded input only. No store library: these views hold no state.
- **Order-dependent flows use XState as a pure decider.** `createMachine` with typed events, stepped with `transition`, snapshots kept in a store outside any component, keyed by the record they are about, and a test that walks every reachable state with `xstate/graph` (`walkMachine`). Output's front tab is the first; the action machine (idle, pending, done, failed, re-entry ignored) is the shared one.
- **A resource includes its Host.** What a feed or request has seen is folded into a `FeedState` and resolved with the Host's Connection State at render (`resourceOf`), to Loading, Ready, Empty, Failed or Away. Away wins over everything, so a watch that ends while the Host is away is a state, not silence.
- **Latest wins.** An answer counts only while its request is still the current one for its slot (`createLatest`); a newer request or a closed view drops it.
- **The wiring gets a Tear model.** A machine only knows the events it is sent. Which request an answer belongs to, and whether a reply after an unmount reaches the store, are tested by a `*.tear.ts` over the real store (ADR 0143), as `packages/view-state/src/action/store.tear.ts` does for the action store.
- **The package is portable and quiet.** TypeScript, Effect and XState only: no React, no zustand, no Node API, no timer or polling, so it runs on Hermes and never wakes an idle app. Stores expose `subscribe` and `get` for `useSyncExternalStore`.

## Considered options

- **A store library for derived views (jotai, XState Store derived atoms).** Rejected: the mapping would still be hand-written inside the derived atom, and the views have no state to own. Moving the Desktop App's stores off zustand is a separate question (ENG-1526).
- **XState for derived views too.** Rejected: a machine adds events and transitions that don't exist.
- **Tear property tests for enumerations.** Rejected for bounded inputs: 100 random draws of a few hundred combinations check fewer than a loop, and read worse.
- **Each feature its own guard flags.** That is what the survey found.

## Consequences

- New UI work follows the rule; review asks for the enumeration or the graph walk. The 35 high findings move first (ENG-1527, Wave 1), sliced by feature; medium ones follow if the pattern scales.
- `@polaris/view-state` is a workspace dependency of `apps/desktop`, `apps/mobile` and `packages/ui`.
- Whether rendered components get Tear's component mode (`@anomaly/tear-browser`) is open (ENG-1529).
