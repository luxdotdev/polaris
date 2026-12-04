# Paired Sweeps

One Constellation review Task, several workers sweeping independently, each on its own Harness and Model, so what they found can be compared (ENG-1088, ADR 0123; CONTEXT.md: Sweep, paired Sweeps). `index.ts` is the interface.

## What happens

- **Plan** (`declare.ts`). A Task declared with `sweep: Paired { scope, pairs }` is the review Task. In the same commit the decider declares one worker Task per pair under it, `<id>-1`, `<id>-2`, …: `sweep: Pair { of, scope, harness, model, effort }`, the pair as `suggested`, the review Task's area, criteria and group, and a brief that names the scope, the Sweep tools, working alone, claiming with no commits, and then the review Task's own brief. A pair may name its own `scope` to partition the work. Only the Daemon declares a `Pair` Task.
- **Dispatch** (`dispatch.ts`). Naming the review Task dispatches its workers that can start (ready, or lost or failed with their dependencies accepted), each under the review Task's placement; `prepareWorkerAttempts` and the decider expand it the same way. Dispatching all ready Tasks reaches them as any other child. One Attempt per Task stands, so the Dispatch the spec models is unchanged.
- **Placement** (`pairing.ts`, `composition/prepare.ts`). A pair's Harness, Model and effort outrank the Dispatch's selection. A reused Agent Session must already run on them (`E-SWEEP-PAIR`). A worker on another Host is refused (`E-SWEEP-HOST`): a Sweep is recorded in the store of the Host that holds its session (ENG-1098).
- **Stamp** (`sweepPairingOf`). When a session starts a Sweep, `Vulnerabilities.agent` asks which pair's worker Task it holds an active Attempt on and puts the answer in the caller; the Vulnerabilities decider writes it to `Sweep.pairing`. It comes from the graph alone: the Sweep tools take no pairing, and refuse one.
- **Agreement** (`status.ts`). `sweepAgreements` in `@polaris/protocol` computes it from Vulnerabilities and Sweeps, for Clients from `vulnerabilities.watch` and here for the Lead's `status`, which lists under the review Task how many pairs finished, what both (or every pair) found, what one found, what is still open while a pair sweeps, and each Severity disagreement.

## Rules

| Rule | Code | Where |
|---|---|---|
| A review Task names 2 to 8 pairs and is never a Gate. | `E-SWEEP-PAIRS`, `E-SWEEP-GATE` | `validateSweeps` |
| Only the Daemon declares a pair's worker Task, and its parent, Harness and Model never change. An Edit has no `sweep` field. | `E-SWEEP-PAIR` | `validateSweepAdd`, `validateSweeps` |
| A review Task's children are its pairs' worker Tasks only. | `E-SWEEP-CHILD` | `validateSweeps` |
| A worker Task's id must be free when the review Task is declared. | `E-TASK-EXISTS` | `plan.ts` `declare` |
| A proposal can't declare paired Sweeps. | `E-SWEEP-PROPOSAL` | `messages.ts` |
| A review Task with no worker able to start is not dispatched. | `E-NOT-READY` | `attempts.ts` `dispatch` |
| The workers of one review Task can't message each other. | `E-SWEEP-INDEPENDENT` | `sameSweep`, `engine/constellation.ts` |

## Limits

- A worker that starts its Sweep after another has recorded still sees the Workspace's Open Vulnerabilities in `sweep_start`'s answer and in `vulnerabilities`. Its brief tells it to sweep from the code, but a find it re-checked from that list counts as found by both (ENG-1102).
- Editing the review Task's brief does not rewrite its workers' briefs; edit theirs, or message them.
- A worker's Claim has no commits; the Lead accepts each as any Claim.
