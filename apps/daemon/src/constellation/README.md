# Constellation Engine

`engine/constellation.ts` decides commands without I/O. Its XState lifecycle is reconstructed from the folded event log; Task readiness and Gate fan-in are projections. Plans validate the whole candidate graph and return all findings without committing any mutations on refusal. Task and Attempt revisions protect edits and reviews; graph revisions advance per graph event.

```mermaid
stateDiagram-v2
    [*] --> planning
    planning --> running: Dispatch / Resume
    running --> paused: Pause
    paused --> running: Resume
    running --> completed: Complete
    paused --> completed: Complete
    completed --> archived: Archive
```

A pause records who made it (`ConstellationStateChanged.by`, folded to `Constellation.pausedBy` while paused). Only the user resumes one the user made, or one from before it was recorded; a Lead resumes its own (`resume` in `engine/constellation.ts`, `E-AUTHORITY`, V-413). `constellation.set_state` takes its caller from the connection's actor, so an agent's CLI never acts as the user.

A Lead may mark one top-level Task final (`TaskDefinition.final`, ENG-1226; `final.ts`). Its effective dependencies are every other live top-level Task, so Tasks added later count too, and it can be neither dispatched nor accepted while one is open (`E-FINAL-WAITING`, naming them). The Accept that accepts it also takes the machine's `Complete`, committing the same `ConstellationStateChanged` and handover cancellation as `set_state` Complete. A second final Task (`E-FINAL-EXISTS`, naming the first), a final Task under or above a Parent (`E-FINAL-PARENT`), one another Task depends on (`E-FINAL-DEPENDENT`) and marking an accepted Task final (`E-FINAL-ACCEPTED`) are refused.

Worker worktrees are removed by one path (ENG-1250): after each committed Accept or state change, `transfers/cleanup.ts` runs once the graph is archived, a Gate is accepted, or its final Task is accepted. A Task's worktree goes when its merging Gate or the final Task is accepted, or on archive. Candidates are only this Host's placements that Polaris created (`managed`; never a worktree from tool input, and a removed placement's flag never passes to a worktree someone else made at that path, only to one Polaris makes again for the same Task) and that were made for one of the graph's Attempts: the placement's Constellation, Task, branch and path all match it (`transfers/ownPlacement.ts`), never the path alone. `cleanup/inspect.ts` keeps, with a reason, any that is on another Host, the lead checkout (the Lead's, a retarget's or `@lead`), git's main worktree, a symlinked record, unregistered, locked, on another branch, dirty, or not an ancestor of the lead branch tip. `cleanup/occupancy.ts` keeps any that a live Attempt of any Constellation, a worker session in a running Turn (Session State starting, working, needs-you or in-terminal, read through the Agent Session machine), an idle worker session with background work, or another unarchived session works in; on a worker Host the graphs of its stored assignments count too, so another owner's live Attempt is seen, and an assignment that names another owner Host for a known Constellation is refused (`E-ASSIGNMENT`). Cleanup holds the worktree's own lock (`pathLocks.ts`), which a placement there also takes, and never the permit placements and merges share: a slow or hung git delays only the Accept that started the cleanup. Each look at a worktree has 15 s and its removal 2 min (`cleanup/deadline.ts`), then git is killed and the worktree kept; after three timeouts the rest are kept unchecked. Under the lock the model and git are read again, then the model once more, right before `git worktree remove` (no `--force`; branches kept). That last read and the removal run inside `EventStore.whileRemoving` (`store/commitFences.ts`): from then until git is done, a commit that would start a Turn or an Agent Session in the worktree waits and is decided again afterwards, whoever sent it; other commits go on. `store/worktreeFence.tear.ts` models it. Removal names git's own registry path for the checked entry, requires its branch and HEAD unchanged, and refuses if that path or a recorded one now resolves elsewhere or through a symlink (`removeRegisteredWorktree`). When git fails while deleting files it has already dropped its registration, so after a failed removal the registry is read again: a worktree git no longer lists is reported as partly removed and its placement ends (ENG-1267). A placement also ends when its directory is absent and git lists neither it nor its branch. Git-ignored files don't keep a worktree: they are deleted with it, and the report names them, dependency folders aside (`cleanup/ignored.ts`). Cleanup is best-effort after the commit: the Accept's result and `status` list removed and kept worktrees (`cleanup/reports.ts`, in memory until the Daemon restarts).

A completed or archived Constellation refuses every other command with `E-COMPLETED` or `E-ARCHIVED`, naming it, and points its Lead at `plan` start for the next one. The Lead keeps its Polaris tools through both (`../mcp/README.md`).

A completed Constellation archives itself after the Host's auto-archive period (`sessions.autoArchive.afterDays`, 7 days by default, never when null), counted from its graph's `updatedAt`, the time of its latest event: `autoArchive.ts` follows the session auto-archive sweep (`../engine/autoArchive.ts`), on its timer and settings changes, and sends `SetState Archive` as the user under `auto-archive:<id>:<updatedAt>` (ENG-1259). Planning, running and paused Constellations are never auto-archived.

The owner commits through `Constellations.command(binding, commandId, command)`. Bindings come from authenticated Desktop connections or role-bound MCP tools. Workers may mutate their latest active Attempt; the current Lead and user manage the graph. Approval is user-only, hand-up is Lead-only, and both keep the Claim in Review. Accept requires the exact claimed head and merges it into the recorded lead branch first (`merge.ts`, from `transfers/preparation.ts`): only a head the decider would accept, refusing with the fix on a dirty, detached or mid-merge checkout. A conflict is undone and the Claim is sent back instead (`conflictSendBack.ts`, ENG-1149): a SendBack to the same worker session with `mergeConflictBase` set to the merge base and an `E-MERGE-CONFLICT: …` reason, as its own command (`<commandId>:merge-conflict`); the result's next line says so. When that SendBack is refused (an archived worker session, a revision moved meanwhile), the Accept's `E-MERGE-CONFLICT` refusal stands. Plan provisions `<repo>.worktrees/<id>/integration` on a dedicated lead branch at the Lead's starting commit. Accept merges there without moving the Lead's checkout. Existing graphs and explicit retargets keep their targets (`leadCheckout.ts`, ADR 0099); Gates run at the merge target, and workers branch from it. Accept's merge runs no repository code (ADR 0068). A merge stopped only on the root `bun.lock` and `THIRD_PARTY_NOTICES.md` takes the Lead's side, regenerates the lockfile with `bun install --lockfile-only --ignore-scripts`, which writes no `node_modules` (refused when the merged branch changes a `bunfig.toml`, `.npmrc` or `.env*` in any directory or case, adds a symlink, writes under `node_modules`, or adds a dependency, override or catalog entry that isn't a registry range, `workspace:`, `catalog:` or `npm:` alias, or a manifest that isn't strict JSON or repeats a key, which bun and JSON.parse read differently; checked on the merged index against the Lead's HEAD by `specifiers.ts`, which fails closed) and commits; a failed regeneration refuses the conflict with why (`regenerate.ts`, ENG-276). Notices are never regenerated at merge: when the lockfile was regenerated or both sides changed a manifest or the lockfile, the Accept records the finding "Notices may be stale: run `bun run licenses` on the lead branch" on the accepted Attempt (`AttemptAccepted.findings`), shown under the Task in status, for the Lead or a follow-up Task. Status also warns when two working Tasks' areas may both change dependencies, since those files lie outside every area (`sharedFiles.ts`). A merge commit `commit.gpgSign` asks for is signed with the Host's own signing settings, or refused with `E-MERGE-SIGN` (ADR 0068). A review stays current from the Claim's revision (`claimRevision`); only an amended Claim makes it stale. Verified receipts resolve to recorded, completed, successful command output; reported prose alone cannot become verified evidence.

`ConstellationRuntime.prepare` supplies provisioned Attempts, the git Claim probe, recorded remote checks and handover placement before the serialized decision. Preparation receives the command ID as its fourth argument and must retain its placement on command retries. A Dispatch whose ID already has a receipt prepares nothing and commits as a duplicate. An MCP tool call without a `requestId` gets a window ID (`mcp:<uuid>`), reused by an identical call within the retry window; a Dispatch under one commits under an ID derived from it and how many of its Tasks' Attempts have ended, counting a paired review Task's worker Tasks, still shaped `mcp:<uuid>` because remote delegation and the Desktop App read that shape (`dispatchIdentity.ts`, ENG-1224). So the same call a Loop's Round later starts a new worker, while an explicit `requestId` or the Desktop App's ID acts once for good. `afterCommit` runs only for a newly committed receipt. W/L own preparation, transfer and delivery; the Engine owns the Session machine and Turn commits.

`workingAttemptsLayer` acquires FIFO Host worker slots after `AttemptStarted`. Each working Attempt has a scope, closed on Claim, rejection, acceptance, settlement or Daemon shutdown. A canceled queued Attempt cannot start. Its committed-event callback replays startup history and resumes after a bounded subscription closes; it includes session archive events. The Host composition helper captures HostResources and MCP tokens; the injected startup callback commits the title and submits H's first prompt through the Session machine, passing the attachment on start and resume. `hostWorkingAttemptsLayer` passes `POLARIS_HOST_SOCKET`, `POLARIS_SESSION_ID` and optional `POLARIS_BINARY` as the startup callback's second argument; relay them to worker environment setup. After Session recovery, L calls `ConstellationRuntime.resumeWorking()` to reacquire slots for folded working Attempts. It calls the separate injected `resumeWorker` once per assignment. Composition submits the first Turn only when the persisted `${attempt.id}:start` command receipt is absent, including an Initial Attempt committed before a crash or whose setup completed before the restart. A deferred setup the restart interrupted reruns before that first Turn. Existing startup receipts survive the bounded recent-Turn window; L owns the journaled recovery Continue. No polling or idle timer is added.

`decideConstellationJournal` accepts trusted delivery/recovery inputs. A digest, recovery Continue or silent-end nudge requires its matching Session-machine `TurnStarted` in the same commit; a steered digest (`steered: true`) instead names the Lead's working Turn and commits no Turn. A digest carries pending items, a new stall audit, or both (`E-DELIVERY-EMPTY` otherwise). A failed settle carries its `failureKind`. Recovery and nudging have durable once-per-Attempt markers. Delivery consumes pending notification IDs once and targets the current Lead; pause retains pending IDs. Journal context requires the observed offline session IDs and explicit-command flag; an offline worker cannot settle mechanically. Settlement callers also include this context when exporting replay traces.

<!-- Constellation defaults persistence from defaults.ts and ../settings/index.ts -->

`constellation.defaults.get/set` persist `ConstellationSettings` atomically as `constellation.*` Host Settings in `host-settings.json` (the old `constellation-settings.json` is migrated once) on each Host. Each Host's values are its own: the Desktop App reads them for Settings → Constellations and writes only the setting the user changes there, through `settings.set`, so it never copies one Host's values to another (ENG-1724). An omitted `plan.start.settings` snapshots these defaults into the new graph; later settings changes do not rewrite existing graphs. `ConstellationDefaultsPath` isolates tests from the real Host settings.

`status` gives each working Attempt one `Worker:` line (Turn, setup, worker slot) and adds one `Host slots:` line naming every `__workers` holder (other Constellations as name/Task), how long it has held, whether a Turn runs, and the FIFO waiters; a waiter the configured cap has a slot for reads "waiting on load" while load holds the cap back; `slots.ts` derives both from the Session and Host resource folds. Lead updates name question ids and quote a send-back's reason, saying when the user sent it.

Graph subscriptions subscribe before their cut, replay indexed graph events, then emit synchronized live events beyond the cut. New Claim metadata event tags require `constellation.claim-review`; optional Attempt fields still decode when absent. Defaults RPCs require `constellation.defaults`. The pure Task projection leaves liveness unknown. `ConstellationLiveness.layer` enriches status and snapshots, restores recorded output/context on first read, and seeds `LivenessChanged` on resume for Clients announcing `constellation.liveness`. Composition calls `observe(sessionId, HarnessEvent, epochMs, queuedInput?)` after normalized Harness observations and `queued(sessionId, count)` after delivery queue changes. Updates are bounded and ephemeral, have no sequence, and do not advance graph revisions. A reused session supplies facts only to its latest assignment. No timing is invented for unfinished tools after restart.

A Task's Logbook (ADR 0119) is `logbook/`: `fold.ts` folds the graph's events into entries and numbers each Task's Attempts, `access.ts` holds the write and read rules, `note.ts` decides the `Note` command, and `read.ts` serves `Constellations.logbook.read` and `.subscribe` (a page, then one per event that adds entries or changes a boundary) to the RPCs and to other Daemon code. Nothing is stored. The Constellation feed sends a worker a `LogbookNoted` only for a Task the read rule lets it read as the graph stands, on replay and live, so a note never reaches a worker `logbook.read` would refuse. A refused read, and a feed that ends because its reader lost access, carry the finding alone, without the graph. `OperatorMessageSent.by` records whether the Lead or the user sent a message; older events are read from their actor and the question they answer.

Verification covers lifecycle paths, full-batch validation, roles/revisions/refusals, evidence, restart folds, concurrent edits, subscription cuts, FIFO scope release and an independent randomized reference fold. `POLARIS_TRACE_DIR=/tmp/constellation-traces bun test apps/daemon/src/verification/constellation*.test.ts` emits complete committed traces. Replay with `bun packages/spec/scripts/replay-constellation.ts /tmp/constellation-traces`.

The reference fold and decider traces abstract live reads: observational updates
are tested separately and never appear in committed-log replay. The default
runtime does not provision Worktrees or start vendor processes. W/L must provide
its preparation/startup callbacks and connect the liveness producer to their
normalized Harness drain and durable delivery queue.

## Loops

A Loop is a Parent with an exit condition and a Round cap (ADR 0122): `Task.loop { until, cap }`, declared by `plan`. Each Round gives the Loop's fixed children new Attempts (`Attempt.round`); no edge is added or moved. Its status is `engine/loop.ts`'s machine, reached by folding the Loop's events (`loop/fold.ts` into `Constellation.loops`); nothing keeps an actor.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> running: plan (loop)
    running --> running: LoopRoundStarted (unmet, under the cap)
    running --> exited: LoopExited (the condition held)
    running --> capped: LoopStopped (cap)
    running --> unchecked: LoopStopped (check not run)
    capped --> running: RaiseCap (starts the next Round)
    unchecked --> running: Recheck
    running --> running: Tighten (also capped, unchecked: the status stays)
    running --> ended: End
    capped --> ended: End
    unchecked --> ended: End
    exited --> [*]
    ended --> [*]
```

| Module | What |
|---|---|
| `loop/model.ts` | Pure reads of the fold: the Loop a Task sits in, a Round's Attempts, whether a Round is complete and its check due, what a reading means for a condition. |
| `loop/plan.ts` | What a plan may do: one Loop per subtree with at least one Task, a definition and members that stay once Rounds began, and the Round a fix Task belongs to. |
| `loop/decide.ts` | The check's outcome (exit, next Round, stop) and the `Loop` command: End, RaiseCap, Tighten, Recheck (Lead or user) and HandUp (Lead). |
| `loop/check.ts`, `loop/process.ts`, `loop/summary.ts` | Reading a condition on this Host: the command in the Loop's checkout, its process tree and deadline, or a count. |
| `loop/runner.ts`, `loop/host.ts` | The Daemon's side: delivery calls `refresh` on every graph event; it first settles every recorded run nothing will read (`loopCheckSettled`), then one check runs per Loop: a command run is recorded (`loopCheckStarted`), then its held process (`loopCheckSpawned`), and its reading is committed through the journal (`loopChecked`). |

**Rounds.** A Round is complete when every live leaf under the Loop has its latest Attempt accepted in that Round. An acceptance from an earlier Round does not count while the Loop counts Rounds, so the children read ready again and the Lead dispatches them. Without a named base, a Dispatch into a later Round fast-forwards the Task's worktree to the lead branch's head, or refuses with the reason (`startsRound`, `E-WORKTREE-BASE`, ADR 0099); a Gate behind the Loop waits until it exits or ends. A Task the Lead maps under a running Loop is a fix Task: it is stamped with the current Round (`Task.round`) and belongs to that Round alone. An ended Loop reads as a plain Parent.

**Exit conditions**, read once per complete Round:

- `Command`: run in the Loop's checkout (the lead branch's, as a Gate's) under the Host's shell with the allowlisted environment (ADR 0054), a 10-minute limit and the last 64 KB of output. Exit 0 meets it. `LoopChecked` records the exact command, the exit code and a short summary with a count when the output names one, so status reads "31 errors · was 48". It runs only when the Workspace is Trusted on this Host and the Lead's permission mode is `auto` or `full-access`; otherwise, and on a timeout or a failed start, it is recorded as not run. The Daemon runs it itself, outside the Lead's Harness: no sandbox and no per-command review apply to it, in `auto` either, so Trust and the recorded command text are what the user has.
- `Count`: the Loop's open Vulnerabilities at or above a Severity reaching a bound, read from the Loop's library (`loopBook(all, scope, related)` in `loop/host.ts`, ADR 0129; excluding verified pre-existing records in `loop/check.ts`). A recorded fix no later Sweep has confirmed is still open; a Loop with none recorded counts 0. A reading also stores every Lead dismissal in the Loop's library, whichever Constellation's Lead made it (`libraryLeadDismissals`; another Constellation's names it in `by`, V-412) (`leadDismissed`: id, Severity, reason, note cut to 500 characters, whether the user reopened it; at most 50, highest Severity first (V-398), then standing, then newest, beside `leadDismissedTotal` and `leadDismissedBySeverity`), so a count that fell because the Lead dismissed is read beside what was dismissed (ADR 0146). Printed text lists — the Loop's exit report, `status`, and the Constellation's completion on every completion path (`set_state` Complete in `mcp/tools/outcomes.ts`, `review` Accept of the final Task in `mcp/tools/lead.ts`, `status since` in `status.ts` / `service.ts`, and the Navigator's final Watch Turn in `delivery/watchTurn.ts`), which reads every record whose last Lead dismissal names the Constellation from the Workspace's rows — are formatted by `loop/format.ts` at most 20 rows, highest Severity first, with notes cut to 240 characters, plus a cut notice that counts what it left out per Severity.
- `Checks`: every check on the Round's accepted Claims passed, with at least one known outcome. Read from the fold in the commit of the Accept that completes the Round, so it needs no Daemon run.

A Task under a Loop that counts Vulnerabilities runs on this Host only: a Dispatch or SendBack to another Host is refused (`E-LOOP-HOST`, ENG-1350), since the count reads this Host's store. An ended Loop refuses nothing.

**Tighten** (ENG-1255) replaces a started Loop's count with a stricter one: a lower Severity, a lower `atMost` or both, and neither higher (`tighter` in `loop/model.ts`); anything else is refused (`E-LOOP-LOOSER`), a command or the checks included, since their strictness can't be compared. It is taken while the Loop is running, capped or unchecked and leaves the status and Round alone; the Task's own definition follows, so a later plan edit keeps it. A Round already checked keeps its reading. A count in flight when the Loop is tightened is thrown away and taken again, because the runner commits a count only on the graph it read. `LoopTightened` requires the `constellation.loop-tighten` capability; a Client without it shows the earlier condition until it next loads the graph.

**A reading is of one Round state.** Every `LoopChecked` carries its basis: the Round's accepted Attempts and, for a command, the checkout head it ran at. The decider refuses a reading whose Attempts are not the Round's as it stands (`E-LOOP-CHECK`), so a fix Task accepted while a command runs makes that run read nothing, and the runner runs it again on the new state. The head is read before and after the run; a run whose head moved is thrown away and run again, twice at most, then recorded as not run.

**A command run.** The run is recorded in the log before anything is spawned (`LoopCheckStarted`: an id and basis, no process), and nothing is spawned if that commit is refused, fails or is interrupted. The command is then spawned held: a small shell that waits for a line on its stdin before it `exec`s the command, so a Daemon that dies here leaves a process that reads end of input and exits having run nothing. Its process is recorded second (`LoopCheckSpawned`: pid, process group, start time and the Host's boot identity), and only after that commit is the command let run; if that commit does not land the held process is killed. Windows has no hold: there the command starts at the spawn. Only a run with a recorded process is read, and only that run's reading is taken. Letting the command run is awaited inside the same boundary as reading it: if the held process is already over or cannot be told to run, or the check is interrupted there, the process is ended and the check reads as not run. A recorded run ends in the log only by the reading that names it or by a settlement (`LoopCheckSettled`): a check that did not run names no run, so the runner settles its own run first (its process was ended, or it never had one), and a run it could not confirm ended stays recorded. While a run is recorded a Recheck is refused (`E-LOOP-RUN`), since it would start a second command beside it; the sweep settles the run once the Host's processes read again.

**After a restart.** Delivery refreshes every Constellation this Host owns, and each refresh first sweeps the recorded runs: every one no check will read or replace is settled (`LoopCheckSettled`), whatever the Constellation's state and the Loop's status, so a run recorded before its Loop ended or before a fix Task was mapped into its Round is not left behind. A due check's run is settled by the run that replaces it. What a restart may signal (`settleLoopRun`): a run with no process is `unspawned`, with nothing to kill; the recorded root is killed with its tree (`ended`) only when it is alive on the same boot with the same start time; on another boot, with another start time or with the root gone nothing is signalled and the run is `orphaned`, its process group left alone, since a pid or a group id may by then be someone else's; the root's identity is read again after the scan of the Host's processes (which can take seconds) and right before each signal, what left the root's group is signalled first and the group last, and once the root is gone, changed or unreadable no more is signalled; and when the boot or the process cannot be read nothing is signalled and the run stays unsettled, so a due check stops the Loop unchecked instead of starting a second run, and the run's record is kept.

Who may run the command (the Lead, its permission mode and that the Round still waits; never Trust, ADR 0124) is read before the checkout is prepared and again with nothing between that read and the spawn. The run has its own process group; its tree is sampled once a second while it runs, so the deadline kills what left the group (`setsid`) too, and reading its pipes stops at the deadline whoever still holds them. What is left: a descendant that detaches and whose parent exits within one sample is not tracked, and after a crash only the recorded root and its tree as it then stands are killed: what outlived a root that is gone keeps running.

**Stops.** A reading that is not run stops the Loop `unchecked`; an unmet one at the cap stops it `capped`. Either queues a `Loop` notification, so the Lead gets a Turn, and the Loop projects `blocked`. The Lead raises the cap, rechecks, ends the Loop, or hands it up; a handed-up Loop is the user's (`attention.ts`, "needs your decision"), and leaving the stop clears the hand-up. Loop events, the `Loop` notification and the `constellation.loop` RPC require the `constellation.loops` capability.

`constellation.loop.test.ts` covers the decider, `loop/*.test.ts` the checks, the process tree and deadline, the run record (`loop/record.test.ts`: nothing spawned before the record, nothing run before the process record, what a restart may signal), the runner (the fence, the late authorization, the restart and its sweep), the count over the Vulnerability store and the capability gate, and `verification/constellation.loop.slow.test.ts` runs random sequences against a reference fold that counts Rounds on its own; its traces replay against the Quint spec (`packages/spec/README.md`).

## Paired Sweeps

A review Task declared with `sweep: Paired` runs one worker per Harness and Model pair, each sweeping independently into the Workspace's Vulnerabilities, and `status` shows what they agree on. Until every pair is accepted, a pair's worker is served nothing its sibling pairs produced: `pairingVisibility` is the one rule, asked by the Vulnerability tools, `status`, the history and session tools and the Logbook; it holds a Loop's readings from a pair too, in `status` and the stream (`sweeps/seenLoops.ts`), and filters the session and usage feeds an agent reads. A pair cannot start or fork sessions and gets one refusal for every Lead command (`../engine/pairConfinement.ts`, `sweeps/confinedEntry.ts`). `sweeps/README.md` has the flow, the surfaces and the rules (ENG-1088, ENG-1102).

## Inspection

An Inspection is a step on a Claim's review (ADR 0119): `inspection/decide.ts` holds the decider
steps, `inspection/runner.ts` the Daemon's side, `inspection/verdict.ts` what a verdict prepares.

**What an Inspector can do.** Its session has worker role `inspector`, and the Supervisor opens
it read-only whatever its permission mode says (`engine/supervisor.inspector.ts`):

- Claude Code and Codex only. Their drivers declare `capabilities.inspector`; for any other
  Harness the runner starts no session and releases the Claim to the Lead with the reason.
- The Reviewer's confinement: no writes, no network, reads kept to the checkout, no user,
  project or local settings, no hooks, no MCP servers, plugins or web search.
- One addition: the Polaris MCP server bound to its Inspection, whose only tool is `verdict`.
- An approval request is denied at once; a hidden session never waits in Needs You.

**What is left.**

- The Inspector still reads worker-written text, and a verdict is what it can write. A misled
  Inspector can approve; grant it Accept only on Tasks where that is acceptable.
- Claude Code without its sandbox (no Seatbelt, or no bubblewrap and socat) gets no shell: it
  reads files but can't run git or the checks. On Linux an Inspector never gets one: bubblewrap
  leaves the checkout writable (ADR 0055), and nobody answers its approval requests.
- Codex older than 0.159.2 can't hold a thread to a permission profile, so its Inspector doesn't
  start and the Claim goes to the Lead.
- Codex merges a checkout's and the user's config into a thread. An Inspector's permission
  profile and verdict server take names made for that thread, which no config already holds,
  the server is forced on, and a thread Codex reports as writable is closed. The Reviewer's
  profile keeps its fixed name.
- Every Inspector gets a clean, detached checkout of the exact Claim in the Lead's repository.
  A remote worker's Inspector waits for the claimed head to be fetched there. The fetch wakes
  the runner; five minutes after `InspectionStarted` the
  Constellation's own wake releases the Claim to the Lead (`inspection/wake.ts`), restarts
  included.

**One review step at a time.** A verdict's merge changes the lead branch before its commit, so
`inspection/fence.ts` runs `Inspect`, `Review`, `WorkerClaim`, `Plan`, `SetState` and the
runner's release one at a time per Constellation, preparation included. A verdict checks that
the Constellation still takes changes and its Inspection is current, weighs the Claim's
receipts (a remote worker's against the checks its Host relayed, as the Lead's Accept does),
then merges, all inside its step.

**Replaced Inspectors.** A newer Claim starts a new Inspection with a new session. The runner
stops and archives every Inspector session that no Attempt names any more, and removes its
checkout if it is still clean and at the pinned head.
