---
status: proposed (2026-12-09; ENG-1341)
---

# Idle gaps in a Bun CPU profile become an (idle) frame

## Context

A 358 s Bun recording opened in Traces → Profiles showed `serve` at 25%, `spawn` at 18% and
`importModule` at 8% self time, and its hot functions added up to the whole wall-clock length.
The process had mostly been waiting.

A spike on Bun 1.4.4 (`bun --cpu-prof`) showed the cause:

- Bun takes no samples while no JavaScript runs. A script that sleeps 1.5 s between two busy
  stretches has no samples in that time. The next sample's `timeDelta` is 1,503 ms, against a
  median of about 1.25 ms.
- The parser gave each sample its own `timeDelta`. So the whole wait went to whichever frame ran
  first after it: `spawn` got the 1.5 s sleep.
- A synchronous native call that blocks (`Bun.spawnSync`) is sampled normally, with its frame on
  the stack throughout. Its time is that function's own and stays with it.

V8 (Node) records idle as samples of its own `(idle)` frame, so its profiles don't have the gap.

## Decision

1. In the profile parser, a sample gap longer than 10 typical sampling intervals and at least
   10 ms counts as idle. The typical interval is the median delta.
2. The sample after the gap keeps one interval. The rest goes to a root-level `(idle)` frame,
   named as V8 names it, which keeps the flame chart's time axis on the wall clock.
3. `(idle)` is a normal entry in the hot functions and in the `profile` tool's summary. Other
   functions' shares are still of the whole recording, which now means time on the CPU or in
   blocking calls.

## Consequences

- Hot functions in a Bun recording no longer count waiting as self time.
- A pause in which Bun's sampler takes no samples for some other reason (a long garbage
  collection, if it suspends sampling) also shows as `(idle)`. We haven't seen this; if it
  happens, the frame needs a broader name.
- A blocking synchronous call still counts in full against its caller, as it should: the thread
  was held there.
