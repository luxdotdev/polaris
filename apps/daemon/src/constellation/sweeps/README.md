# Paired Sweeps

One Constellation review Task, several workers sweeping independently, each on its own Harness and Model, none seeing another's work until all are accepted, so what they found can be compared (ENG-1088, ENG-1102, ADR 0123; CONTEXT.md: Sweep, paired Sweeps). `index.ts` is the interface.

A Loop's later Rounds can read and confirm earlier Rounds' Vulnerabilities without seeing a sibling's current work (ADR 0129).

Reading another checkout's book does not widen what a pair sees (ADR 0146, `crossBook.ts`). `crossBookAccess(model, sessionId)` answers `Confined` for a pair of a running review, any Subagent with a running pair at any link in its chain (up to 8 links; `visibilitySession` returns the nearest running pair, else the top, or `sessionId` itself when the chain cannot be followed), a chain that leaves this Host or loops, and a session this Host does not hold. A confined session keeps `seenBy`: `checkout` is `E-SWEEP-INDEPENDENT`, and a record outside its view, read or written, is the same `E-UNKNOWN` as a missing id; an unfollowable chain fails closed in `heldProjection` and hides every running Round. For every other agent (including in `seenBy` via `heldProjection`), `Open.held` hides a running Round's Sweeps and `Open.heldContribution` hides each update, proposal and merge a running pair wrote, on earlier Rounds' records too (`runningRounds` in `visibility.ts`). Only a sibling pair of the caller's own running review matches blind by `firstFingerprints` (V-353, V-354). A Sweep with no Round stamp takes the Round its Loop was in when it started (`roundAtTime`), so it is released with that Round (ENG-1349). `crossBookTools.test.ts` and `concurrentReviews.test.ts` plant in-flight records and run the tools through the real store.

## What happens

- **Plan** (`declare.ts`). A Task declared with `sweep: Paired { scope, pairs }` is the review Task. In the same commit the decider declares one worker Task per pair under it, `<id>-1`, `<id>-2`, …: `sweep: Pair { of, scope, harness, model, effort }`, the pair as `suggested`, the review Task's area, criteria and group, and a brief that names the scope, the Sweep tools, working alone, staying out of the other pairs' worktrees, branches and refs, publishing nothing until the review settles, claiming with no commits, and then the review Task's own brief. A pair may name its own `scope` to partition the work. Only the Daemon declares a `Pair` Task.
- **Dispatch** (`dispatch.ts`). Naming the review Task dispatches its workers that can start (ready, or lost or failed with their dependencies accepted), each under the review Task's placement; `prepareWorkerAttempts` and the decider expand it the same way. Dispatching all ready Tasks reaches them as any other child. One Attempt per Task stands, so the Dispatch the spec models is unchanged.
- **Placement** (`pairing.ts`, `composition/prepare.ts`). A pair's Harness, Model and effort outrank the Dispatch's selection. A reused Agent Session must already run on them (`E-SWEEP-PAIR`). A worker on another Host is refused (`E-SWEEP-HOST`): a Sweep is recorded in the store of the Host that holds its session (ENG-1098).
- **Stamp** (`sweepPairingOf`, `pairedSweeps`). Under the store's commit lock, the graph supplies the session's worker Task and its review's open Round. Sweep starts, updates, dismissal proposals and merges keep this stamp after the session's Attempt is accepted, until the review settles. A superseded session's updates are still held, but its old Sweep cannot continue.
- **Agreement** (`status.ts`). `sweepAgreements` in `@polaris/protocol` computes it from Vulnerabilities and Sweeps, for Clients from `vulnerabilities.watch` and here for the Lead's `status`, which lists under the review Task how many pairs finished, what both (or every pair) found, what one found, what is still open while a pair sweeps, and each Severity disagreement.

## What a pair sees

`pairingVisibility(records, caller)` in `visibility.ts` is the one rule, a pure function of the folded graphs and a session (null is the user). A review Task is **running** while it and its Constellation have not ended and one of its pairs' worker Tasks is not accepted (`reviewRunning`). While it runs, a session that has an Attempt on one of its pairs sees nothing produced only by its sibling pairs, and nothing any other running Round has not published (V-354). For `status`, the Logbook and streams, the user and the Lead see everything, and so does the worker once the last pair is accepted or the review Task is canceled; in Vulnerabilities (`vulnerabilities/layer.ts`, `leadDismissal.ts`), only the user's Clients see stored rows while a Round runs, and every agent — the Lead included — waits for the Round to settle.

Every surface asks the rule, and none filters on its own:

| Surface | What the worker gets | Where |
|---|---|---|
| `sweep_start`, `vulnerabilities`, the answer to `vulnerability_record` (a record or an update) | `seenBook`: no sibling pair's Sweep, and no record only sibling pairs found. On a record it may see (one from before the review, or one it found too): no in-flight sibling's location, proof, fingerprint, suggested fix, credit, Severity, fix, link or dismissal proposal; a sibling's confirmation of an earlier-Round record updates its status to Fixed without revealing that Sweep; and when a sibling recorded it first, its text is held and the answer is "Recorded V-n." with the worker's own draft. | `seenBook.ts`, `Vulnerabilities.seenBy`, `mcp/sessions/vulnerabilities.ts` |
| `known`, `noLongerFinds`, an update or a merge naming a record only sibling pairs found | `E-UNKNOWN`, as for an id the Workspace never had. A record of the same flaw still joins it by fingerprint in the store, credited to both pairs, and is answered as the worker's own find. | `vulnerabilities/decider.ts` `existing` |
| `status`, as text, as JSON, with `since`, and the graph slice of a refusal | `seenRecord`: a sibling's worker Task keeps its row and state and loses its Claim, receipts, reasons, Inspection, questions, progress, proposals, messages and liveness; the Lead's queue, digests, handovers and messages to the Lead are left out, since they quote Claims; the review Task's agreement is replaced by one line saying it is held. `withheldEvent` leaves the same out of `since`. | `seenRecord.ts`, `service.ts` `status`, `status.ts` |
| The Constellation stream (`constellation.subscribe`) for a session's binding | The same graph as `status`: the snapshot through `seenRecord`, no replayed or live event about a sibling's Task, and no liveness or branch update of a sibling's Attempt. The user's Clients are sent everything. | `streams.ts` `heldFrom` |
| `read_history`, `search_history`, `sessions`, `origins` | Its own session and those that worked its own worker Task, and no other: a sibling's, the Lead's (it holds status reads and Claims) and any unrelated one are refused (`E-SWEEP-INDEPENDENT`), left out of a search and of the candidates a prefix or title names, or counted without their Turns by `origins`. | `mcp/sessions/history.ts`, `mcp/sessions/origins.ts` |
| `session_control` (start, send, stop) | Refused: it could start a session that reads for it, or message a sibling. | `mcp/sessions/control.ts` |
| A Loop's readings, in `status` (text, JSON, `since`) and the Constellation stream | `seenLoops`, `seenLoopEvent`: a Loop keeps its Round, cap and status and loses each Round's reading, verdict and run, with the reason the Lead or the user gave for ending it or handing it up, which quotes them; `LoopChecked` and `LoopCheckStarted` are not sent. A reading counts or checks what every pair recorded, so `hidesLoopReadings` holds every Loop's in a Constellation the worker is a pair in, and a count of open Vulnerabilities in any Constellation of that Workspace. A sibling's failed checks, which a checks Loop reads, go with its receipts (ENG-1089). | `sweeps/seenLoops.ts`, `seenRecord`, `streams.ts`, `service.ts` |
| `logbook_read` of a sibling's Task | Refused, whatever the Task waits on. | `logbook/access.ts` |
| The Host's own records: a Daemon Source (`query`, `describe`), `daemon_logs`, `desktop_view`, Self-Traces (`traces { scope: self }`, and a Self-Trace by id) | Refused whole, with one message (`hostRecordsHeld`): they hold every session's work unfiltered, and no query result is filtered. Checked at the call, so a tool from a cached catalog is refused too. The user's own queries in that session's Data view are not an agent's. | `data/queries.ts` `alone`, `mcp/inspection/catalog.ts` `read`, `mcp/sessions/traces.ts`, `mcp/sessions/pairs.ts` |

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
| A pair's worker Task never waits on a sibling pair, directly or through another Task. | `E-SWEEP-INDEPENDENT` | `validateIndependent` |
| A Dispatch naming the review Task takes a new session for each pair: no existing session, worktree or branch, which every pair would share. Pairs dispatched one by one get distinct worktrees and branches, checked on the request and on the prepared Attempt. | `E-SWEEP-WORKTREE` | `sharedPlacements`, `sharedWorktree`; `attempts.ts`, `transfers/prepareWorkers.ts` |
| While a review Task runs, only the user merges a record one of its paired Sweeps found; the Daemon's fingerprint match still joins a repeat. | `E-SWEEP-INDEPENDENT` | `vulnerabilities/decider.ts` `merge` |
| While it runs, only the pair that found a record adds to one no other Sweep found. | `E-SWEEP-INDEPENDENT` | `vulnerabilities/decider.ts` `update`, `anotherPairsAlone` |
| A Sweep belongs to the pair its session works now. One started for a worker Task the session no longer works, or before the session became a pair, takes no record and no finish; `sweep_start` closes it, and any other session's running Sweep for the worker Task the caller took over, with everything not checked. | `E-SWEEP-ABANDONED` | `vulnerabilities/decider.ts` `sweepOf`, `abandoned` |

## Limits

- The rule covers what the Daemon serves an agent, not the disk. Pairs' worktrees and branches are separate, but a worker with a shell can read a sibling's worktree or `git log` its branch. A pair records with the Sweep tools and commits nothing, so nothing of a Sweep is there unless a worker writes it against its brief, which tells it to stay out of both (ENG-1107).
- A stream opened before the hold lifts is not sent what was held when it does: a session-bound subscriber subscribes again. No Client subscribes with a session's binding today.
- Record ids are per Workspace, so a worker can tell from the id it is given that others were recorded meanwhile, though not what or by whom.
- A worker that claims without `sweep_finish` leaves its Sweep running: the agreement stays "not final" until a Sweep of that pair finishes (ENG-1104).
- Editing the review Task's brief does not rewrite its workers' briefs; edit theirs, or message them.
- Under a Loop (ADR 0122), a review Task runs again each Round. Earlier Rounds remain visible between advancement and dispatch. A review Task mapped as one Round's fix Task gives its workers' Tasks that Round (`plan.ts`).
- A Loop's Round, cap and status are not held, so a worker can tell from them whether the last check held, though not what it read.
- A worker's Claim has no commits; the Lead accepts each as any Claim.
