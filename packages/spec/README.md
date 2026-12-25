# @polaris/spec

A formal model of how Polaris turns commands into committed events and how every Client comes to see exactly those events, written in [Quint](https://quint-lang.org) (TLA+ semantics, checked with Quint's simulator). Linear: ENG-209.

It covers the event store's group commit, receipts and gapless sequence (`apps/daemon/src/store/EventStore.ts`), the live hub's bounded subscribers (`store/hub.ts`), the Engine's streams and recovery rule (`apps/daemon/src/engine/streams.ts`, `recovery.ts`), approvals, Archive and late Harness reports (the session machine, `engine/session.ts`), accepting Turns and the review-only events (M2 Review, ENG-217), and the Client's resumable feeds (`packages/client/src/resume.ts`). The same properties are tested against the real code by the model-based tests in `apps/daemon/src/verification/`.

| File | What |
|---|---|
| `child-stop.qnt` | ENG-1426: `request` fences a Polaris Subagent before any external Stop. `disconnect` (`harness.exited`) and `recover` fence outstanding work even before a request: clearing the local roster does not prove the Turn, native Subagent or command ended. `uncertainSend` models `sendPrompt` in `engine/supervisor.delivery.ts`: a possibly submitted send that fails on the current owner and Turn keeps the attachment, Turn and native roster, and fences new work without a Stop request. A stale failure does nothing. `rejectedSend` models the definitive side (`HarnessError.notSubmitted`): a prompt that was never submitted ends its working Turn on the live attachment whichever owner generation the send left behind, because a send may replace its own connection before the refusal (ENG-1435); it leaves other native work and its fence alone. The fence clears only after `report` records the last native end or the owner confirms exit (`Engine.childDeliveryFailure.test.ts` covers the delivery boundary). `peerRestart` models Force Stop after a shared server confirms exit: a matching live attachment receives `daemon.recover` with `ownerStopped`; a matching detached ticket receives `child.ownerExited` (`engine/detachedOwners.ts`, tested in `Engine.interruptForced.test.ts`). Daemon recovery loses the ticket, not the fence; a restart reason alone is not proof. `beginDedicatedClose` and `dedicatedExit` separate closing a session from observing its owner's exit (`child.ownerExited` for a detached child). A different generation cannot clear the fence. While `session.subagent.stopPending` is folded, new and queued Turns, parent Archive and Workspace removal are refused. `preflight` / `finish` model duplicate command receipts. `verification/childStop.model.slow.test.ts` replays the log through the session machine, checking admission before and after these signals and at every cut of all six native report orders. |
| `file-edits.qnt` | X1 regular-file reversible move: durable intent, exact owned/absent versions, restart reconciliation, reverse intent and idempotent retry. Runtime checkpoint projection and ordered-chain filesystem fault tests accompany it. |
| `subagent-reports.qnt` | ADR 0143: `complete` projects a child `TurnEnded` into `store/subagentReports.ts`. `takeForeground` provisionally reserves reports for the original parent Turn; `confirmForeground` removes them from the outbox only when its matching Harness tool item is committed. The ACP gateway tests in `mcp/sessions/subagents.test.ts` check that only a matching digest under the recorded Subagent call's frame counts. `handoff` leaves unfinished work pending; `boundary` and `restart` discard unconfirmed reservations, not the reports. `deliver` journals an oldest-prefix batch in a `SubagentsReported` Turn only at a boundary; the trigger assigns the batch to that Turn. `confirmBackground` is evidence from durable Harness output. `resume` maps to `engine/reactors.ts`: Continue sends the saved prompt on that same Turn if delivery is unconfirmed, and generic Continue otherwise. The model abstracts provider transport, text attribution/redaction and timing. `verification/subagentReports.model.slow.test.ts` exercises both recovery histories through the Engine and SQLite; `Engine.subagentReports.test.ts` covers normal delivery with fake Claude Code, Codex and ACP Harnesses. |
| `languages.qnt` | M3.1 contract-only model: isolated contexts, queue/version/generation fences, durable edit acknowledgment and guarded undo. Future T1/X1 runtime adapters must emit observed traces; P1 installs no runtime. |
| `fork_permission_mode` in `polaris.qnt` | `dispatch.ts` reads the destination Harness’s refused modes. `decider.ts` compares them with the parent’s permission mode in the commit fold before producing `SessionCreated`. A refusal leaves the child absent. `Engine.permissionModes.test.ts` checks refused and compatible Forks through the store. |
| `shared_memory_privacy` in `polaris.qnt` | A nonempty startup brief, recalled lesson, or session-visible protected Approval first records a content-free fence. `store/memoryPrivacy.ts` and `store/EventStore.ts` order it with Share publication, effective Constellation expansion, and `SessionCreated` for Forks. Forks, Constellation Handovers and Navigator Watches copying Lead Turns inherit the source's existing fence in the same transaction; prior Share coverage blocks a private transfer into its destination. `engine/fork.ts` bounds an earlier Fork's transcript at its own `SessionCreated` sequence. Admission checks the receiver's transitive starter and parent lineage against current and historical Shares. The receiver's durable fence also protects that lineage from later Share publication or expansion; a starter link alone does not copy private context. Refused Shares and graph updates publish nothing, even after opt-out or restart. Until `shares/targets.ts` binds the Shares at start-up, `validate` treats every Constellation as shared: it refuses a private transfer and any new graph membership for a fenced lineage, and lets other writes, recovery's included, commit (ENG-1317). An unrevoked Share remains potentially live after expiry because the Host clock can move backward. Session-scoped MCP controls reauthorize at the committed boundary. MCP reads use the same lineage-aware decision; they fence the private recipient before returning copied fenced content or omit it if Share won ordering. Metadata and empty reads do not transfer a fence. `constellation/delivery/{digest,watchTurn,local}.ts` use the commit decision’s transfer guard for Worker result text, including question-only Watches and local Worker-to-Worker peer messages. A Share that wins ordering leaves workflow state visible, without copying that Worker’s text. If delivery wins ordering, its receiver’s fence commits before the Turn or steer is visible. `privateResults.test.ts` exercises both orders, direct and effective coverage, and user Claim acceptance. `dispatchControl` models local StartSession, SendTurn, Steer (including attachment-only) and changed EditQueuedTurn prompts; `engine/dispatch.ts` admits that content against the prospective model before publishing any event, fence, receipt or Harness reaction. The target guard runs before receipt lookup; duplicate receipts never redeliver, and a no-op queue edit transfers nothing. A command an Agent Session's connection sends to anything but its own session commits under a digest of the caller and its `commandId` (`store/receipts.ts`, ENG-1326), so the id on the event envelope carries no caller text; the spec's abstract command ids already stand for one caller's one command. `Engine.sessionGrants.test.ts` checks both Share orderings and that ordinary, same-session and owner input keep their existing behavior. Unlike a refused control, a graph projection retains safe assignment/review metadata. Worker assignments and operator delivery, Inspector briefs, and subsequent local projections consult the originating Session, not whoever holds its role on delivery. These paths use the same writer transfer check; neither an empty body nor an owner-only read propagates exposure. `describe` and `deliverDescription` model retaining that source across a delayed delivery. These are Host-local guarantees, not a model of remote assignment packets. The privacy table is authoritative metadata in the Host database, never regenerated from projections. `verification/sharedMemory.model.slow.test.ts` checks ordered outcomes against SQLite; `Engine.sharedMemory.test.ts` checks when actual delivery crosses the boundary. `ProposalDeclined` stores the authenticated author's Session ID or explicit user provenance. Incremental status and Watch use that attribution, falling back to the event-time Lead for legacy rows. A Constellation's name (its first Lead, or the Navigator that started it), a Task's group, and a Loop's exit command, that command's output and its hand-up or end reason carry their author the same way (`constellation/taskSources.ts`, ENG-1324); a reader who may not have them gets the Constellation's id, a withheld group and "until its command passes", with Rounds and states intact (`statusLabels.test.ts`). `deliverDecline` preserves the decline line even when the reason is withheld. `startNavigatorLead` maps to `constellation/navigator/start.ts`: the EventStore admits the agent-authored name and first brief against the prospective Lead, committing the fence with the graph and Turn or refusing the entire start. Explicit user input adds no fence. When the generated brief includes the stored Navigator title, that text keeps its Navigator provenance even on a user start. `delivery/watch.test.ts`, `status.test.ts`, and `navigator/privateStartup.test.ts` exercise these paths. |
| `session_grants` in `polaris.qnt` | Session Grants and Grant Approvals (ENG-1022, ADR 0119): `request` checks `engine/sessionGrantPolicy.ts`, `allow` is the user-only `approval.respond` transition and atomically records `SessionGrantRemembered`. Scope is session or workspace; Turn actions outside the Starter chain ask each time. `start` checks every ancestor budget inside `EventStore.commit`; `worker` uses separate Constellation accounting. `subagentStart` models the Agent Session-bound Polaris MCP exemption (ADR 0143), at depth one and at no looser permission than its parent. It spends no Starter slot or Grant. `request` refuses a Polaris Subagent's start even with a remembered Workspace Grant, and `start` rechecks at commit; the Engine applies the same refusal to Fork commands. `depthOne` rules out a Polaris Subagent anywhere in a Starter chain. `setPermissionMode` lowers all non-archived Subagents in the same decision and never raises them with the parent; `unarchiveCapped` applies the Subagent’s current ceiling in the Archived → Dormant Session transition (covered in `engine/session.test.ts`), and `subagentSend` checks that ceiling before a wake. The `permissionCap` invariant covers every non-archived linked Subagent. The spec models committed modes, not Harness Stop acknowledgements. The parent’s Turn interrupt leaves the child running; `archiveParent` refuses while a child still runs; `child-stop.qnt` refines the Stop that must finish before Archive commits. The HTTP tests in `mcp/sessions/subagents.test.ts` drive the real Daemon decision and fake Harnesses. Spending means Starting or Working; Interrupt frees the slot. Idle, Needs You, Limited, In Terminal, Dormant, Failed and Archived do not spend. Restart withdraws requests but keeps remembered Grants. `budget` bounds every ancestor, `authority` excludes user-only actions. `engine/Engine.sessionGrants.test.ts` checks real Engine outcomes; the verification suite exercises the same machine and durable store. A Remote Agent (ADR 0124, ENG-1186) is a caller outside every chain: `remoteStart` is `StartSession` with a `RemoteAgent` Starter, a root session with no budget; `remoteAct` is `remoteAgentRefusal` in `engine/sessionGrantPolicy.ts`, a Turn only to a session it started and every other command refused, never held for an Approval (ENG-1192). `remoteOwnOnly` is part of `safety`; `mcp/remote/remote.test.ts` checks the Engine's refusals. |
| `schedules` in `polaris.qnt` | [Schedule firing and recovery](#schedule-firing-and-recovery) (ADR 0145, ENG-1512): the timer, firing identity, commit boundaries, and invariants checked against the real Daemon. |
| `polaris.qnt` | The model, its properties, and its instances: `current` (the code as it is), `review` (the code as it is, with Clients also accepting Turns and recording Verdicts, in one session), `finding1` … `finding4` (the code before each finding's fix, kept as mutants that must still violate `safety`), `unseen` (the code as it is, with Clients also marking sessions seen) and its mutant `unseen_recommits_mutant`, `feed_fresh_once_mutant` (ENG-1479: a feed resuming from a cursor with no Snapshot), and `small` (the bounded instance). |
| `polaris_test.qnt` | Scenario tests: interleavings written out by hand (group commit, retry after a crash, answer races, withdrawal races, a Secret Request timing out, restart, a usage limit waiting for Continue, a dropped subscriber, the host feed, Archive, late approval requests, accepting Turns, Verdicts off the host stream, an upstream defect failing a feed, an interrupted feed waiting for the next connection epoch, an overflowed feed asking for a Snapshot until one lands, a Stop recorded once and confirmed, a Stop the Harness never answers, one that didn't stop until forced, the session beside a forced Stop, force refused before that, a late expiry, Unseen until seen on any Client and Unseen again after the next Turn, seeing a session no Turn ended in), and one per finding against its mutant, one against the Unseen mutant, and one against the ENG-1479 fresh-once mutant. |
| `computer-use.qnt` | Computer use (ENG-846, ADR 0107): app and headed-input approvals, the always-allowed and always-refused lists, and one session per app. Imported by `computer_use` and its three mutants in `polaris.qnt`. |
| `computer-use-request.qnt` | A session asks for computer use while it's off (ENG-846): the `computer-use` approval, Not now, the Host turning Ready, and the Harness reopening after the Turn. Imported by `computer_use_request` and its two mutants in `polaris.qnt`. |
| `scripts/check.ts` | Runs every check (`bun run spec`). |
| `scripts/replay.ts` | Trace validation: replays logs the real Engine committed through the model (below). |
| `subagent-approvals.qnt` | A Polaris Subagent's Approval stays in its own Agent Session. The owning Agent Session and request ID identify the Approval, so two Subagents using the same ID remain independently visible and answerable. The Engine folds at most one decision per Approval; the parent's owner-only feed projects the same requests without becoming a decision target. `engine/dispatch.ts` checks actor and target under the commit; `engine/streams.ts` projects the requests on snapshots, replay and live items. `Engine.polarisSubagents.test.ts` checks both feeds and authority. |
| `extensions.qnt` | Pairings and Grants (ENG-398): connections scoped by `hello`, the Grant gate, revocation closing live connections. `scripts/replay-extensions.ts` replays a runtime trace through it. |
| `shares.qnt` | Shared Sessions (ENG-941, ADR 0112 and 0113): Shares and the gate in front of a Teammate's requests, a live Share's role changing in place, a Teammate's queued Turn checked again as it starts, the Account Server's statement on a Teammate's connection, Comments, `SendFeedback` with Comment IDs, approvals: Needs You for Contributors, mutes, and the first answer recorded with its Actor, and only the owner reverting later Turns. Its instances are `shares` and six mutants that must violate `safety`. |
| `turn-queue.qnt` | Queued Turns (ENG-941): in a shared session a Turn sent with one in flight waits in a first-in-first-out queue with its author, starts when that Turn completes, pauses when it is interrupted until someone resumes the queue, and is dropped when it fails; its author or the owner cancels or edits it. A Turn whose sender lost access while it waited never starts. While the owner holds the session's Constellation paused, only the owner's input starts, queues, edits or resumes a Turn. A Review's feedback always waits (ENG-957); an edit releases the Comments whose sections it removes. Its instances are `turn_queue` and eight mutants that must violate `safety`. |
| `user-access.qnt` | User access (ENG-700, ENG-927, ADR 0114): `hello` enrols the first user key a Host sees, holds access for enrolled ones and opens a request for an unknown one (`present`); the user gate refuses user-only requests without access (`userAccessGateFor`, `decideUserAccess`); a connection that holds access allows, denies and revokes (`allow`, `deny`, `revoke`), never the last key (`LastEnrolledApp`), and a closing connection takes its request with it (`release`). `streams` are the admitted user-only requests and streams still open (`watch`): the gate races each against `onLost`, so a revoke or a reread that takes access ends them (`cut`). `stored` is `~/.polaris/user-access.json`, `initialised` whether the file is there, and `enrolled` what the gate decides with: the Daemon reads the file on a keyed `hello`, an allow or a revoke (`reread`), so deleting it (`forget`) is noticed then and brings first use back, while a file with no keys (`emptied`) enrols nobody and opens no request. `apps/daemon/src/userAccess/`, `transport/userAccess.ts` and the protocol's `userAccess.ts`. `verification/userAccess.model.slow.test.ts` runs random steps on the real registry against a reference that transcribes these actions; `transport/userAccess.test.ts` and `userAccess.enrolment.test.ts` check the scenarios over a real socket. Safety: a user-only request is allowed only on a connection holding access; a key is enrolled only on first use or by a connection that held access; a waiting key is never enrolled; requests are bounded and each has an open connection. An open user-only stream belongs to a connection that still holds access; keys are stored only with the file there. The spec's `user` is the protocol's table, where `any` is only a read or a watch (`userAccess.test.ts` lists each one) and every Command is `user`; checks behind the gate (`isUserCaller`) read the same `holds`, live. `transport/userAccess.hardening.test.ts` checks the file reset, running a program, an open stream at revoke and the emptied registry over a real socket. Not modelled: an unreadable file (enrols nobody), labels and codes. No event-store commit, acknowledgement or resume semantics change. |
| `web-app-access.qnt` | Web App access (ENG-1703, ADR 0148): browser admission and renewal, revocation, unlink and idle expiry, and announcements of new browsers and passkey changes. See Web App access below for the Daemon mapping and mutants. |
| `vulnerabilities.qnt` | Vulnerabilities (ENG-1085, ADR 0123): the statuses and Severities of two records of one flaw as Sweeps find them, agents record fixes and merge them, and the user dismisses, reopens and merges. Fixed only when a Sweep that started after every standing fix, and is independent of each (another Harness, or two Models both known and different: an unknown Model never is), no longer finds it; only the user dismisses and reopens; a Dismissed one stays Dismissed when found again; a find reopens a Fixed one only from a Sweep started after the one that fixed it; a merge changes a status only as a reopening would and never lowers a Severity. An imported report (ENG-1087) is a Sweep by a scanner, no Harness, which confirms no fix. A Constellation's Lead (ENG-1623, ADR 0146) dismisses only records its own Constellation's Sweeps credit (never by a Sweep its own session ran), only while it holds the seat of a Constellation that is not paused, and never one the user reopened. Its instances are `vulnerabilities` and fourteen mutants that must violate `safety`. No event-store commit, acknowledgement, stream or resume semantics change. |
| `rpc-admission.qnt` | Extension RPC reservations (ENG-418): `transport/rpcAdmission.ts` bounds requests before decoding/forking; `transport/server.ts` connects acquisition, terminal responses, handler finalization and disconnect. Active work retains capacity after disconnect. `transport/rpcAdmission.test.ts` exercises real granted handlers, socket/WebSocket floods, streaming cancellation, failures and token-less Client isolation. No event-store commit, acknowledgement or resume semantics change. |

## Schedule firing and recovery

The `schedules` module models one Schedule. `Auto(o)` identifies its automatic firing at occurrence `o` (the Daemon includes the Schedule id); `Manual(cmd)` identifies a run-now request by the caller’s command id, not the current instant. Two manual requests at the same instant are two firings. Each row below is a possible crash boundary.

| Action | Durable evidence / runtime mapping |
| --- | --- |
| `wake`, `runNow` | Inside the Engine admission commit, recheck the Schedule, target, authority and running budget. `ScheduleHandedOff` binds the firing id to its admitted session, Turn, message and placement. For run now the id is the request receipt in that same commit; `replay` adds neither a Turn nor an outcome. The spec abstracts the admitted payload and session/Turn tuple by the firing id. A preflight refusal or skip instead records its terminal outcome directly. |
| `openHarness` | Engine receipt before opening the Harness (`engine/scheduleDelivery.ts`); this is not proof that a message was delivered. |
| `send(id, submitted)` | A Harness result, **not** a commit. Only a successful send appends to `deliveries`; until the next commit the Daemon cannot distinguish a submitted prompt from one never submitted. |
| `receipt`, `started`, `endWorking`, `failTurn` | A true delivered receipt, or durable evidence from Harness execution or Turn completion, proves delivery. `failTurn` is never enabled after `sent`: in the Daemon a Turn that ends while its receipt is being written waits for that write (`confirmingDelivery`). `started` is not taken from Codex, whose TUI Turn may be reported under the scheduled one. A committed terminal start failure (including cancellation of a queued Turn before send) proves failure. Admission on its own proves neither. |
| `crash`, `settle` | Restart seals every pending id against further delivery (ADR 0004). Settlement consumes only that id: proven delivery is Fired, a terminal start failure counts toward the three-failure pause, and no proof is Failed `interrupted`, which neither increments nor resets failures. A subsequent restart between settlements changes none of that evidence. Grace applies only to occurrences not yet admitted. |
| `cancel` | `ScheduleCancelled.clearedFiringIds` records exactly the pending ids in the deletion commit. Clearing is terminal for those firings; it does not Stop their admitted Turns. Late Harness evidence can still arrive but cannot recreate a pending firing or commit a second outcome. |

`deliveredOnce` forbids two Harness deliveries per id. `oneOutcome` partitions issued ids into pending, individually settled, and cleared by cancellation, and forbids duplicate outcomes; while pending, `settle` is enabled at boot, not required to have already run. `cancellationIsTerminal` requires that cancellation leaves no id pending. `cancelClearsAllPendingWithoutStoppingWorkTest` delivers late evidence for a cleared id, reboots, and refuses settlement. `trueReceipt` rules out positive evidence without a submitted prompt. `activeHasNext` requires every active Schedule to have a next occurrence or pending firing. Scenarios cut before and after admission, execution evidence, and outcome; `sameInstantManualFiringsSettleByIdTest` replays requests across those boundaries. `verification/schedules.model.slow.test.ts` checks ids against the real SQLite log, folded pending state and fake Harness deliveries; `schedules/handoff.test.ts` exercises recovery at the real commit boundaries.

`wake` follows `schedules/due.ts`: missed occurrences collapse to the latest, past grace they are skipped, and an unsettled handoff or still-Working session blocks an automatic NewSession firing. The elapsed floor includes a pending automatic firing at edit and resume; `OCC` puts 01:59 EST and 03:00 EDT one elapsed minute apart. An edit which would strand an active Schedule is refused, and reopening a done Schedule respects the agent limit and resets its failures. The third consecutive failure pauses an active Schedule. `by`, `mayLift`, `widened` and `pauseInvalid` model the Starter-chain authority (`chain` is the maker's chain past the maker, which only pauses or cancels an `ownSession` Schedule), the user’s own pause (which takes over any other pause and is checked again at the commit: `refusedAtCommit`), `asked` the Approval an agent needs to cancel what the user paused or, meanwhile, to create another Schedule in its maker's chain or change one there so that it could replace it (`cancel`, `createAnother`, `changeAnother`, `userPauseIsNotReplaced`; the commit asks again when the pause is newer than the Approval: `userPaused` in `schedules/policy.ts`), a widened own-session permission mode and poisoned rules (`schedules/authority.ts`, `engine/queueAccess.ts`, `schedules/live.ts`). The shared Starter budget (and a Schedule-started session's starts spending its maker's chain's budget), Workspace removal and the sleeping timer are covered by Daemon tests, not simulated here.

## Running it

```sh
bun run spec                                       # typecheck, scenario tests, simulator
bun run spec -- --samples 20000                    # a longer simulation
bun run spec -- --part simulate --shard 1/2        # first simulator shard
cd packages/spec && npx quint run polaris.qnt --main=finding2 --invariant=archivedIsClosed   # a finding's counterexample
```

`quint run` and `quint test` download Quint's Rust evaluator from GitHub releases on first use. CI runs scenarios and the simulator only when the spec or its Quint pin changes (a push to main or a root-file change runs everything). The pool caps at four workers, one per available core and per GiB after reserving 1 GiB. GitHub's [standard `ubuntu-latest` runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) give public repositories 4 vCPUs and 16 GB RAM, and private repositories 2 vCPUs and 7 GB RAM.

Spec replays stay in the required lane, balanced across four jobs by `replay-timings.json` (file durations, in milliseconds). Refresh them from `packages/spec` with `bun run test --timings=replay-timings.json --update-timings`. The nightly runs them in a job of their own on each OS. A test's traces are modules of one `quint test`, because typechecking the spec is about 9 of a run's 11 seconds: give `expectVerdicts` every trace a test has rather than calling `check` for each. Trace validation stays separate so Engine, store, verification and Client resume changes run it without running Quint scenarios and simulation.

| Required job | Previous hosted mean | Estimated wall time | Basis (ENG-1740 audit, December 2026) |
|---|---:|---:|---|
| Quint typecheck and scenarios | 13.2 min | ~5.5 min | Four-worker local run took 194 s vs 580 s serial. |
| Quint simulator | 23.8 min | ~4.6 min on 4 cores; ~7.6 min on 2 | Shard 1 measured 195 s on 4 workers; modelling its queue on 2 workers gives ~355 s, vs ~1298 s in the old serial queue. |
| Spec replays | 18.8 min | ~7.9 min | Navigator's shard took 151 s locally. The estimate uses its older 337 s of ~922 s total, before increasing replay parallelism. |
| Trace validation | 3.8 min | ≤3.8 min | The model was already run at 30 trials here; this change does not add replay work. The hosted sample still included Apalache setup. |

Estimates scale the old hosted means by the measured work ratios and allow one minute of setup for the new jobs. Hosted timing still needs confirmation, especially on a cold install cache.

### Simulator expectations

Quint advances its generator between traces, so nearby starting seeds can share the same counterexamples; they are not independent checks. Before requiring a witness or a mutant violation in the simulator, run `bun run spec -- --part expectations --seed <n>` at six or more widely spaced seeds (millions apart) with the PR sample budget. Every seed must find it. If a witness is rare (roughly fewer than 15 hits in 3,000 traces), or a mutant is missed, assert it in a deterministic `quint test` scenario instead. The simulator still requires explicit violations from its mutants and a nonzero count for every witness it retains.

The ENG-1740 audit checked `0x5eed`, `0xabcdef`, `0x7fffffff`, `0xdeadbeef`, `0x5eed0000`, and `987654321`. Each found the 54 retained mutant violations and 85 retained witness/run pairs, with no retained witness below 15 hits. The five restored core mutants each violated their invariant at all six seeds; with each fault disabled, its check instead reported no violation at `0x5eed`.

The vulnerable-record `any_find` and `merge_sweep` mutants use scripted `earlierSweepReopensTest` and `sweepInBetweenReopensTest`, respectively, which assert `not(safety)`.

The required scenarios that replace rare simulator witnesses are listed below. Each asserts the witness or the state it represents; the simulator still checks safety in these walks.

| Model | Witness | Scenario |
|---|---|---|
| Polaris | `witnessResumedAfterDrop` (general walk) | `slowSubscriberIsDroppedAndResumesWithoutGapsTest` |
| Polaris | `witnessAnswerRace` | `twoDevicesAnswerAtOnceTest` |
| Polaris | `witnessContinued` | `retryAfterCrashIsAnsweredFromTheReceiptTest` |
| Polaris | `witnessRetried` | `retrySendsAFailedTurnAgainTest` |
| Polaris | `witnessRemoved`, `witnessPurgedRefused` | `removalPurgesAndIsFinalTest` |
| Polaris | `witnessStopStuck`, `witnessStopForced` | `aStopThatDidntStopBlocksUntilForcedTest` |
| Polaris | `witnessStuckEnded` | `forceIsOnlyForATurnThatDidntStopTest` |
| Polaris | `witnessStopAgain`, `witnessStopConfirmed` | `aStopIsRecordedAndConfirmedTest` |
| Polaris | `witnessStopExpired`, `witnessStopContinued` | `anUnconfirmedStopClosesTheHarnessTest` |
| Polaris | `witnessUnseenAgain` | `unseenUntilSeenTest` |
| Computer use | `witnessHeadedActed` | `headedPerSessionTest` |
| Constellation | `witnessClaim`, `witnessAccepted` | `unstartedTasksAreReadyOrWaitingAcrossRestartTest` |
| Constellation | `witnessSlotAudit` | `slotStallNamedOnceAcrossRestartTest` |
| Constellation | `witnessNavigatorAnswer` | `questionToTheUserIsTheUsersOrTheNavigatorsTest` |
| Constellation | `witnessEscalationAnswered` | `escalatedQuestionIsOnlyTheUsersTest` |
| Constellation | `witnessLoopRunSettledAfterEnd` | `restartSettlesTheRunOfAnEndedLoopTest` |
| Constellation | `witnessLoopRunKeptUnchecked` | `uncheckedStopKeepsTheRunAndRecheckWaitsTest` |
| Constellation | `witnessLoopTightened` | `countLoopIsTightenedAndNeverLoosenedTest` |
| Shares | `witnessSentByAnother` | `commenterCommentsAndAnotherSendsTest` |
| Shares | `witnessTeammateTurn` | `contributorSendsFeedbackAsThemselfTest` |
| Vulnerabilities | `witnessFixed` | `fixedNeedsAnotherModelOrHarnessTest` |
| Vulnerabilities | `witnessFoundAgain` | `foundAgainTheOldFixNoLongerStandsTest` |
| Vulnerabilities | `witnessUnknownModel` | `unknownModelNeverConfirmsOnItsHarnessTest` |
| Vulnerabilities | `witnessSameModel` | `fixedNeedsAnotherModelOrHarnessTest` |
| Vulnerabilities | `witnessLateFind` | `sweepStartedBeforeTheFixWasConfirmedLeavesItFixedTest` |
| Vulnerabilities | `witnessImportReopened` | `importReopensFixedTest` |
| Vulnerabilities | `witnessLeadDismissalReopened` | `userReopenIsFinalTest` |

Trace validation:

```sh
cd apps/daemon && POLARIS_TRACE_DIR=/tmp/polaris-traces bun test src/verification/engine.model.slow.test.ts
cd packages/spec && bun scripts/replay.ts /tmp/polaris-traces
```

## What the model says

**State.** `log` and `receipts` are the database (they survive a crash). `queue`, `toPublish` / `toSettle` / `toReact`, `reactor`, `harness` and `subs` are Daemon memory (a crash empties them). `feeds`, `sentBy` / `sentCmd` and `answers` are the Clients (they outlive the Daemon). `lastRestart` and `crashes` are ghost variables for the properties.

| Spec | Code |
|---|---|
| `log: List[Event]` (a position is a sequence) | the `events` table; `ReadModel.sequence` |
| `receipts: str -> Receipt` | the `command_receipts` table (`Applied(seq)`, `Refused` for a rejection) |
| `viewOf(log, s)` / `applyEvent` | `model.ts` `project`, reduced to the Turn’s status and original owner stamp, the Session State and pending approvals |
| `decideClient` | the session machine (`engine/session.ts`, driven by `decider.ts`): `SendTurn`, `Continue` (refused once its Interrupted Turn is accepted), `Retry` (only after a Failed Turn, as a new Turn; the spec leaves out its prompt, and so the refusal of one whose shell command was recorded with a secret redacted, ENG-1776: like any `Rejected`, it commits nothing; it also leaves out that `endedAssignment` refuses it for a worker's Turn whose Attempt is no longer the session's current one, since this model has no Attempts), `RespondToApproval` (the first answer wins whoever sends it; `ApprovalResolved` records the sender's Actor, a Teammate's by name in `resolvedBy` too, and a Teammate's `Allow` that would outlive the request is refused, `engine/session.approvals.ts`: who answers is `shares.qnt`'s, the spec's `answers` race is the same for every Actor; the spec leaves out answer contents: `engine/session.approvals.ts` considers whole labels and splits, refuses ambiguous text selections without resolving the Approval, and the reactor restores labels recorded redacted, ADR 0089), `ArchiveSession` (`session.archive`: refused with a Turn in flight in every state), `UnarchiveSession`, `AcceptTurns` (`turns.accept`, `engine/session.accept.ts`), `RecordVerdict` (`engine/review.ts`, always recorded once its Finding exists), and `Interrupt` (`turn.interrupt`, `engine/session.interrupt.ts`, ENG-1131: refused with no Turn in flight, recorded once as `InterruptRequested`, and accepted with nothing recorded while that Stop is pending), `InterruptTurn` (`Interrupt { turnId }`, ENG-1685: the same Stop, refused unless the Turn it names is the one in flight; a trace's `Interrupt` with a `turnId` replays as it, an unknown Turn as number 0. The code refuses a mismatched `turnId` on a forced Stop too, which the spec's `ForceStop` leaves out), and `ForceStop` (`Interrupt { force: true }`: accepted, with nothing recorded, only for a Turn in flight that didn't stop; its reactor `forceStop` is the Daemon's `HStopForced` and the other sessions' `HServerLost`) |
| `INTERRUPTS` | whether Clients send `Interrupt` and `InterruptTurn` and Harnesses and the Daemon answer it (`HTurnInterrupted`, `HStopExpired`, `HStopStuck`, `HStopForced`, `HStopForceFailed`, `HServerLost`) and send `ForceStop` in the random walk: on in `stop` (whose walk is `stopStep`: `step` with Stop's commands and reports once more, so a Stop's several steps in a row stay covered), the scenario tests and replays. Off elsewhere: more choices move the other instances' seeded walks (see `USAGE_LIMITS`) |
| `HStopUnattended` | When a committed Stop keeps the pending Turn from reaching its Harness during open or reconnect, `turn.interruptUnattended` withdraws pending approvals as the Daemon, ends the Turn Interrupted and goes Dormant with no reason. The pending delivery has already been cancelled by the time the outcome is recorded. The report removes the live Harness and holds off the session’s pending reactor until its outcome commits, matching the Engine’s per-session reaction lock. The report schedules no `stopHarness` reactor. The first-open scenario and the Engine reconnect trace exercise this action directly. `HStopUnattendedAttached` instead retains the already-attached Harness and ends the undelivered Turn into Idle; replay distinguishes it from `HTurnInterrupted` when the Daemon (not the Harness) withdrew an approval. Neither action adds choices to the Stop simulator’s seeded walk. |
| `SessionView.stopAsked`, `InterruptRequested` | `Turn.interruptRequestedAt` on the latest Turn (`store/model.ts` `recordInterrupt`): set by `InterruptRequested`, kept on the ended Turn, cleared when a Continue reopens it or another Turn starts |
| `AcceptTurns({ session, through })`, `TurnsAccepted(n)`, `SessionView.accepted` | `AcceptTurns`, `TurnsAccepted` (`throughIndex` + 1: the spec numbers Turns from 1), `AgentSession.acceptedThroughIndex`. Refused with a Turn in flight, when Archived, for a Turn that doesn't exist or one before the accepted one; the same Turn again records nothing. With `revertLaterTurns`, also refused before deciding when another Agent Session in the same checkout changed the files it would restore (`accept/shared.ts`); the spec leaves out files, and a refusal records nothing |
| `RecordVerdict`, `ReviewRecorded` | `RecordVerdict` / `VerdictRecorded`, standing for every review-only event (`reviewOnlyEventTypes` in `store/model.ts`: Risk Summary and Finding events too): no session, and left out of the host stream (`hostOmittedEventTypes`) |
| `RemoveWorkspace`, `decideRemoval`, `WorkspaceRemoved`, `SessionView.removed` | `RemoveWorkspace` (`removeWorkspace` in `engine/decider.ts`): refused unless every session of the Workspace is Archived, and NotFound once removed; accepted, one host-stream `WorkspaceRemoved`. The spec has one Workspace holding every session and abstracts away native work. In the Engine, `workspaceRemoval.ts` admits preflight once per command receipt, asks the Subagent Stop reactor before the purge, and rechecks every folded child Stop at commit (`child-stop.qnt`); `Engine.subagentBackground.test.ts` exercises both confirmation and refusal. Removal purges the Workspace, its sessions (Turns, items, Subagents, approvals, drafts, read positions) and its Constellations from the read model and every projection table (`store/removal.ts`, `purgeWorkspaceRows` in `store/projection.ts`); `loadModel` drops the Constellations it folds from the log at the removal too. The `events` log keeps every event, so a replay reaches the same purged state (`docs/adr/0086-removal-purges-projections-the-log-keeps-the-events.md`) |
| `decideCommand` | a purged session is not in the model: every command for it is NotFound (`Refuse`), a late Harness report finds no session (nothing recorded), and recovery skips it |
| `WORKSPACE_REMOVAL` | whether Clients send `RemoveWorkspace` (the `removal` instance and replays, where the Engine model test's `Retire` step archives both sessions and removes the Workspace); off in the other instances, since a removal ends a trace's interesting part |
| `Applied(0)`, `Ok(0)` | a command accepted with nothing to record (accepting the same Turn again, `SetModel` to the same Model): its receipt and ack carry no sequence (`null`) |
| `REVIEW_COMMANDS` | whether Clients send `AcceptTurns` / `RecordVerdict` (`review` and `finding4`); off in `current`, so its coverage of the M1 interleavings stays what it was |
| `USAGE_LIMITS` | whether Harnesses also report `HTurnLimited` in the random walk (`current`, `small`, the scenario tests and replays). Off in the simulator mutants; one more choice in `step` moved the old finding4 counterexample beyond 3000 traces. That counterexample is now scripted. |
| `CONTINUES_ACCEPTED` | `turn.continue` without the `lastIsAccepted` check (finding 4; now `false`) |
| `acceptsTurn` | `takesTurn` in `session.ts` |
| `backToWork` | `approval.respond` / `harness.approvalWithdrawn` in Needs You: the last request closing moves to Working only with a Turn in flight |
| `decideHarness` | the session machine's `harness.*` events (`session.ts`, fed by `supervisor.ts`): `ApprovalRequested` (only for the Turn in flight; `approvalRequested`), `ApprovalWithdrawn`, `HExpire` (the Daemon withdrawing a Secret Request that timed out: `engine/secretRequests.ts` sends `harness.approvalWithdrawn` with `withdrawnBy: daemon`, ADR 0089; a Secret Request is otherwise an approval like any other, and its `Provided` answer a `RespondToApproval` the Daemon decides for `secret.provide`), `HTurnStarted` (a live Harness starting a fresh Turn from Idle, or from Limited when the held Turn’s owner permits adoption; `Turn.trigger` is metadata), `TurnEnded` (only for a working Turn; Archived records it without leaving Archived; `HTurnFailed` is a `TurnEnded` with status `failed`, which moves to Failed, preceded by the Daemon's `failure:` Error item when the Harness recorded none (ENG-1154), which replays as an `HItem`; `HTurnLimited` is one the supervisor read as a usage limit (`engine/limits.ts`: the driver's own report, or the Harness's words), which ends the Turn Interrupted and moves to Limited unless Stop was already recorded (`aStopWinsTheQuotaRaceTest`), in which case it moves to Idle. In Archived it is recorded `failed`; `HTurnInterrupted` is a `TurnEnded` with status `interrupted`, the Harness ending the Turn it was asked to stop, which moves to Idle). `HStopExpired` is not the Harness's: it is the Daemon's `turn.interruptExpired`, signalled by `runtime.ts` `interruptDeadline` when `EngineSettings.interruptGrace` (5 s) runs out. It ends only the Turn the Stop was for, still in flight with the Stop recorded: pending requests withdrawn by the Daemon, the Turn Interrupted, the session Dormant (reason `interrupt-unconfirmed`), and the `stopHarness` effect, which `decideOne` hands to `reactorRuns` (a Dormant session's reactor stops its Harness). That is the expiry with `stopped: true`, where the runtime has closed the owning Harness (`HarnessSession.closeIfExclusive` for a leased process). `HStopStuck` is the same expiry with `stopped: false`: it records only `InterruptUnconfirmed` (the view's `stuck`, `Turn.interruptUnconfirmedAt`) and the Turn stays in flight with its Harness and its requests; which of the two happens is the environment's choice, taken once per Stop (the deadline is keyed by the request and armed only while it isn't unconfirmed). `HStopForced` is `turn.interruptExpired { stopped: true }` signalled by `reactors.ts` `forceStop` after it restarted the Harness server for an accepted `ForceStop`: the same events as `HStopExpired`, for a Turn that didn't stop (Dormant reason `interrupt-forced`). `HStopForceFailed` is `turn.forceStopFailed` (`session.interrupt.ts` `forceStopFailed`, ENG-1181), signalled by `forceStop` when the attachment has no server to restart or the restart fails or isn't confirmed: one `ItemCompleted` (the Error item) on the Turn that didn't stop, which stays in flight; nothing for another Turn or one not marked unconfirmed (`aForcedStopThatCantRestartSaysSoOnTheTurnTest`; `Engine.interruptForced.test.ts`, `session.interrupt.test.ts`). In a replayed trace its event is an ordinary item (`HItem`), which decides the same. `HServerLost` is what `forceStop` then does to each other session on that server: `daemon.recover` with `stoppedFor: harness-restart`, the recovery rule (`recovery`) for one session outside a restart. The spec enables it for any session with a Harness, a superset of the code (only beside a forced Stop). `HCrashed` is `harness.exited` with an error (`session.turnEnded.ts`, ENG-1172), and the Harness leaves `harness` with it: with a Turn in flight the Turn and the session fail (a trace replays it as `HTurnFailed`, whose events are the same), and while Idle no Turn failed, so the last one gains the Notice (an `exited:` Error item, `ItemCompleted`) and the session goes Dormant (reason `harness-crashed`). `failedHasAFailedTurn` holds that a session is Failed only over a failed Turn (`aCrashWhileIdleLeavesTheSessionDormantTest`; `session.failures.test.ts`). Only `crashStep` reports it (`current`), so the other walks keep their witnesses The optional, redacted `ApprovalRequest.commandText` affects preview and Client confirmation only (V-542); Quint abstracts display text and keeps the same Approval identity and lifecycle. |
| `turnsOf`, `HarnessEv.turn`, `inFlight` | a Harness report's `turnId`: the spec numbers Turns per session instead (a Continue resumes the same Turn, as it keeps its id) |
| `recoverSession` / `restartIn` | the machine's `daemon.recover`, run by `recovery.ts` when the Engine starts, before the Engine serves anything (Archived: close what an older log left open, stay Archived; Failed and Limited stay) |
| `harnessReportsFor(s, HItem, turn)`, `ItemCompleted(turn)`, `itemsPreserveSession` | `supervisor.ts` `onItemCompleted` records `TurnItemCompleted` with the report's canonical `turnId`, not the currently active Turn, via `runtime.ts` `recordFor`. Replay numbers that ID by its original `TurnStarted`. The live Harness may complete items for a known Turn even after it ends. `store/projection.ts` stores the item under that Turn; `store/model.ts` `recordReply` updates a preview only for a working Turn. A late item does not change Session State, the ended Turn, pending approvals or the queue of Turns. Items stay on the session stream. `HInputRefused` represents Daemon-generated items and does not require an attached Harness. |
| `queue` + `clientSends` / `clientRetries` / `harnessReports` | `EventStore.commit` pushing onto `queued` (from `dispatch.ts` and the runtime's `recordFor`) |
| `commitBatch` | the drain in `EventStore.ts` `groupCommit` (`drain` → `writeBatch` → `runBatch` → `decideOne`): every queued command, decided in order against the model the previous ones produced, in one transaction; a duplicate id within the batch is answered from the batch. A command whose events would start work in a worktree being removed (`store/commitFences.ts`, V-6) writes nothing, no receipt either, and is queued again when the removal ends: in the model it is a command that arrives later. `store/worktreeFence.tear.ts` checks the fence itself. |
| `publishBatch` | after the transaction: `Ref.set`, `hub.publish`, `Deferred.done` (the ack), and the reactor forked by `dispatch` |
| `reactorRuns` | `react` → `runTurn` → `openHarness` (only if the Turn is still working); for Archive, `stopHarness` |
| `subs[(client, stream)]`, `subscribe` / `readCut` | `subscribeHost` / `subscribeSession`: `store.subscribe` first, then the model's sequence as the cut, a Snapshot or a replay of `(after, cut]`, then `Synchronized` |
| `Sub.buf`, `offer`, `dropped`, `streamEnds` | `LiveHub` (`store/hub.ts`): the bounded per-subscriber queue, dropped (not skipped) when full; its stream ends once drained |
| `deliver` | the live filter `sequence > cut`, then the feed's `handle` |
| `feeds`, `handle` | `makeFeed`: `lastSequence`, dedupe of `sequence <= last`, a Snapshot resets, and the `gapless` reopen |
| `Feed.base`, `resumeFrom` | `makeFeed`'s cached Snapshot (`snapshot !== null`) and `resumeFrom`: the pump opens from `lastSequence` only while it holds a Snapshot, else with no cursor so the stream starts with one; a local subscriber's replay (`retain`) is that Snapshot and the events after it, so it always starts from a base (ENG-1479). `resume.tear.ts` checks it on the real code (`subscriber-starts-from-snapshot`) |
| `cacheOverflows` | `handle` past `maxCachedEvents`: the cache and Snapshot are dropped and the pump reopens on the same connection (`Reopen`, `minEpoch` = its epoch) with no cursor, until a Snapshot lands (ENG-1479) |
| `conns`, `Sub.epoch`, `Feed.minEpoch`, `reconnect` | `HostConnection`'s connection epochs and `LiveSource.next(minEpoch)`: a stream is served on the connection it was opened on (`onLiveConn`); after a disconnect the pump waits for an epoch past the one that closed |
| `feedStep` | `step` with `cacheOverflows` and a feed's own steps once more. Overflows are left out of `step`: there they took most feeds fresh and thinned `witnessResumedAfterDrop` |
| `Feed.synchronized`, `feedGoesIdle`, `readinessIsCurrent` | ENG-1426: a new local subscriber can replay `Synchronized` only after the current upstream delivered it. Closing the upstream (idle, stream end, reopen, or connection loss) revokes readiness without dropping the transcript or resume cursor. `HostConnection` also supplies the connection lifetime so a dead epoch cannot lend readiness while the feed pump unwinds. The model abstracts the connection loss as `crash`, and `feedGoesIdle` is scenario-only. `resume.test.ts` exercises the live, idle and reconnecting cases against fake Daemon streams. |
| `Feed.failed`, `upstreamDefect`, `canSubscribe` | `makeFeed`'s pump catching the upstream's whole Exit: a defect (a chunk that fails to decode, `orDie` in the RPC client) ends the feed with that cause for every subscriber, and the feed does not resubscribe (ENG-492). The model-based test's `Defect` step makes one feed's chunks die |
| `upstreamInterrupted` | `makeFeed`'s pump on an upstream that ends interrupted only (its connection's scope closed): a disconnect, so it waits for the next epoch (`minEpoch` = the closed one's + 1), resubscribes from `resumeFrom`, and never ends the feed (ENG-1479). The close ends every stream of that Client on the connection at once |
| `feedRestarts` | a new local subscriber joining a failed feed with no upstream: `makeFeed` clears its cache and `lastSequence` under the lock before it takes the subscriber's replay, so nothing from before the failure reaches it, and the stream opens with a Snapshot (ENG-1479) |
| one `Sub` per `FeedKey` | `makeFeed`'s `retain` and `release` hold one lifecycle permit, and the last release waits for the old upstream to stop, so concurrent joins never fork a second upstream and a quick leave-then-join never overlaps two (ENG-1479). `resume.tear.ts` checks it on the real code (`single-active-upstream`) |
| `FEED_DEFECT` | whether a stream's upstream may die (and, beside `"none"`, be interrupted, restart, or overflow its cache): `"fails"` in `current` and the scenario tests, `"none"` in the other instances and replays, `"freezes"` for finding 5, `"freshOnce"` for the ENG-1479 mutant (`feed_fresh_once_mutant`), whose fresh-Snapshot request lasted one open |
| `HOST_FEED_GAPLESS` | `HostConnection.ts` opening the host feed with `gapless: true` (finding 1; now `false`) |
| `ARCHIVE_IGNORES_TURN` | `session.archive` without the Turn-in-flight guard, as In Terminal and Starting had it (finding 2; now `false`) |
| `RECORDS_LATE_REQUESTS` | `harness.approvalRequested` recorded whatever its Turn, and the last answer moving to Working with no Turn (finding 3; now `false`) |
| `crash` / `restart` | the Daemon dying at any point (kill, crash, upgrade exec, a Client's Restart daemon: ADR 0087) and starting again on the same database |
| `argv_permission_mode` | ENG-1252 compares a tighter setting with the mode selected for the Turn’s argv, including during resume. The Session decision records `SessionPermissionModeChanged` and one `InterruptRequested` together. The Engine owns the admitted Stop and its reactor even if the Client disconnects before the receipt. ACP reads the committed mode and Stop marker together before answering. The next Turn opens with the new argv. The isolated module covers the approval policy, resume and disconnect, and the real Engine trace checks both events share a command ID and target the active Turn. Trace replay abstracts this block to the core model’s `Interrupt`. |
| Worktree setup | `SetWorktreeSetup` commits `WorkspaceUpdated`; null selects lockfile detection. Before worker `AttemptStarted`, preparation provisions its Session and commits bounded `SessionSetupChanged` start/completion cards. Initial setup has no Turn and acquires no `__workers` lease; `Attempt.startedAt` follows setup. A same-worktree retry compares a persisted command/manifest/config/lockfile fingerprint; changed inputs, legacy fingerprints and MergeConflict require setup again. Its additive `Attempt.startupSetup` intent commits immediately while the prior Turn runs. After acquisition and the Session boundary, setup completes before the brief; failure enters Failed and the startup scope releases the worker slot. Setup stores the resulting fingerprint after the command completes. Each input is read once per snapshot; an existing successful setup needs a comparison snapshot, and a changed setup needs its resulting snapshot. Fingerprints also cover yarn.lock, Cargo.lock, go.sum, Gemfile.lock, requirements*.txt, poetry.lock and .tool-versions at root and nested workspace paths. Restart replays the intent and setup receipt, so successful setup is not duplicated. A restart during a pending Attempt's deferred setup fails the card as interrupted (abstract `interrupted`; `setupInterrupted` in `engine/session.setup.ts`, an exit-less failure ending in the recovery note); the resumed startup reacquires its slot, reruns that setup (restoring Dormant) and then sends the brief once (`composition/startupSetup.slow.test.ts`, "deferred setup a restart interrupted…"). Initial setup interrupted during preparation stays Failed with no Attempt. Failure uses the Turn-less `session.setup` machine input to enter Failed and refuses dispatch with `E-SETUP`. Setup never asks for Trust (ADR 0124). `worktree_setup.qnt` checks setup failure/restart/repair, stale completion and Attempt → slot → first Turn ordering; the independent Session model test and production composition tests validate the real decider and commits. The general replay reader drops setup metadata like Workspace updates; C1 replay observes startup `TurnStarted` facts and ignores other Session events. Real-store preparation tests assert ordering, retry and absent Attempt/Turn/lease on failure. Older Clients do not receive setup events without `workspace.setup`; absent Workspace/Session fields decode null. |
| Walkthrough metadata | Optional `walkthrough` / `deltaWalkthrough` on `RiskSummaryStarted` and `RiskSummaryLayerChanged` use the existing review-only event path (`store/review.ts`). Ready walkthrough heads stay cached across explicit Reviewer refreshes. Metadata changes preserve the Reviewer layer; no new event tags, receipt, ack, feed, or Session State semantics. Write/Retry starts a normal read-only Agent Session with `StartSession`; Stop uses the existing `Interrupt` machine command. Older Clients ignore optional metadata and do not advertise `review.walkthrough`. The Walkthrough's optional `groups` (Intent Groups, checked to cover every changed path once) ride the same metadata; a grouping that doesn't decode or cover the change gets one repair Turn, an ordinary `SendTurn` to the same read-only session, and is left out if that fails too. |
| Re-claim questions | Identical still-open question ids keep their durable question and pending notification. Changed, answered and duplicate ids remain refused. Unit and SQLite replay tests cover the same question on both Claims; the graph model abstracts questions as notifications. The Desktop Accept form keeps the Claim the user read (head and revision); an amendment disables Accept until the user reviews the new head, which resets receipt choices and refusal copy. |
| Open questions | `Constellation.openQuestions` is a read model folded from `NotificationQueued` Question items, answered by `OperatorMessageSent.questionId` and closed when the question's Attempt leaves working/blocked/review (`liveQuestions`, ENG-265/273). The digest still consumes the Question notification exactly once; only the open set outlives it. `Answer` on a closed question is refused (`E-QUESTION-CLOSED`) before the authority check: the user answers any question, the Lead one to the Lead, and the attached Navigator one to the user it has not escalated (see "The Navigator" below). No delivery, commit or ack ordering changes. The graph model keeps a question as its notification, with its addressee in the kind and its answer as `QuestionAnswered` (see "The Navigator" below); it still leaves the closing of a question with its Attempt to the runtime; `engine/constellation.questions.test.ts` covers digest, answer, Accept, SendBack and Stop on the real decider and fold. A `WorkerAsk` may carry a `QuestionDraft` with no id (ENG-1234): the deciding Host names it the next `q<n>` past every `q`-id its Attempt has in the durable question record (`withQuestionId` in `constellation/messages.ts`), so a remote worker's asks are numbered on the owning Host; the model abstracts question ids, so `polaris.qnt` is unchanged. A new question's id is `q` and up to four digits, so it can carry no text past what is withheld from another Lead; older ids still read, and their lines count as their worker's text (V-81). |
| `CAPACITY` | `StoreConfig.subscriberCapacity` |
| `SessionView.unseen`, `MarkSeen`, `SeenChanged` | Unseen (ADR 0140, ENG-1356; not a Session State): `SessionRecord.unseenSince` in `store/model.ts`, set by every `TurnEnded` to the Turn's end (`store/unseen.ts` `unseenAfter`; idle compaction's Turn, which the spec leaves out, leaves it be) and cleared by `SessionSeenChanged` (`markSeen`, which leaves `updatedAt` alone), kept in the `sessions.unseen_since` column so a restart keeps it. `MarkSessionSeen` is decided in `engine/decider.ts` `markSessionSeen`: in any state, NotFound for a purged session, one `SessionSeenChanged { unseenSince: null }` for an Unseen session and nothing for a seen one. It never touches the session machine, so it interleaves with any Turn. It reaches the host stream (capability `session.unseen`; `SessionSummary.unseenSince` in a Snapshot only for Clients that announced it). Its authority is `PinSession`'s: user access, token-less Clients only (no Extension Grant), Linked Devices, never a Teammate or Remote Agent |
| `UNSEEN` | whether Clients send `MarkSeen` in the random walk: `"on"` in `unseen` and replays; `"off"` elsewhere, the scenario tests included (they step `MarkSeen` directly) (another choice moves the other instances' seeded walks, see `USAGE_LIMITS`); `"recommits"` for the mutant, whose seeing commits for a session already seen |
| Predictions | `prediction.complete` and `prediction.edit` are ephemeral, cancellable HTTP-backed streams. It writes no commands, events, receipts, files or recovery state. Its capability/context queries are read-only. Existing command, ack, feed and resume semantics are unchanged; `apps/daemon/src/prediction/rpc.test.ts` and `edit.test.ts` verify streaming and cancellation without an EventStore. |
| Inline proposals | `inline.propose` is an ephemeral RPC stream with no commands, committed events, receipts or recovery state. Conversion uses the existing `StartSession` command; command, ack and feed semantics are unchanged. |

**Properties** (all in `safety`, checked after every step):

- `gaplessLog`: sequences are 1, 2, 3, … with no gap.
- `feedsAreCommittedPrefixes`: every Client's view of every stream is a prefix of that stream's committed sequence: no gaps, no duplicates, no reordering, across drops, reconnects and restarts.
- `answersAreCommitted`: anything a Client heard back is backed by a durable receipt, and an `Ok(n)` / `Dup(n)` by committed events up to `n` with its id. (Acks come only after commit.)
- `retriesApplyOnce` and `commandEventsContiguous`: a command id is decided at most once, however often it is retried, before or after a crash; its events are one contiguous block.
- `approvalsCloseOnce`: each request is resolved or withdrawn at most once, and only after it was opened.
- `firstAnswerWins`: at most one answer to a request is accepted, and the recorded `resolvedBy` is that device.
- `restartWithdrawsApprovals`: after a restart no request from before it is pending.
- `noAutoContinue`: only a command reopens an Interrupted Turn: a Client's, or Resume at reset's `Continue` (`engine/limitResume.ts`), which the Daemon dispatches under a Daemon-reserved receipt id for an eligible stamped Attempt, or for a stamped non-worker Turn with an eligible coordinator seat or Resume at reset on (ADR 0130). The spec's `Continue` covers both origins; `aUsageLimitWaitsForContinueTest` keeps the hold through restart and reopens the same Turn. Reset scheduling, quota preflight and FIFO admission are checked with the fake clock in `constellation/liveness/resume.test.ts` and the dispatch refusal in `constellation/liveness/quota.test.ts`, not modeled as extra Turn transitions. A live Harness can start a fresh Turn (`HTurnStarted`) after background reports from Idle or, with `adoptsFromLimit`, from Limited; a Harness runs after a restart only if a command after the restart started a Turn.
- `interruptedNeedsYou`: an Interrupted Turn leaves its session Needs You, or Limited when a usage limit stopped it (until a command continues or replaces it, or the session is archived). One the user stopped rests instead: Idle when its Harness ended it, Dormant once the Harness is gone (a cancelled reconnect, the Stop's expiry, or a restart after it).
- `stopOncePerTurn`: `InterruptRequested` is recorded only by a command, for a Turn in flight, and once per run of that Turn (ENG-1131).
- `expiryNeedsAStop`: only the Daemon ends a Turn Interrupted straight into Dormant, and only a Turn whose Stop was recorded. A Harness that never answers holds a Turn open only where closing it would leave the work running, and then `HStopForced` ends it.
- `dormantHasNoHarness` checks that a Dormant session has no Harness that can start a Turn. The model drops live Harness membership on entry to Dormant, including when process cleanup still has a reactor to run.
- `stopNamesItsTurn`: an `InterruptRequested` committed for an `InterruptTurn` is for the Turn it names, in flight at that point; a Stop sent from a stale view never stops a Turn another Client started since (ENG-1685; `aStopNamingAnotherTurnIsRefusedTest`, `Engine.interrupt.test.ts`).
- `unconfirmedOncePerStop`: `InterruptUnconfirmed` is recorded only by the Daemon, for a Turn in flight whose Stop was recorded, and once: the grace is not taken twice.
- `stuckIsNotStopped`: a Turn that didn't stop is never shown stopped: while it is in flight its session is Working or Needs You (ENG-1131). Only its own end, a forced Stop or a restart frees it.
- `stuckBlocksTurns`: no Turn starts or continues in a session whose Turn didn't stop.
- `approvalsNeedATurn`: an approval is pending only while a Turn is in flight (finding 3).
- `workingHasATurn`: a session is Working only with a Turn in flight (finding 3).
- `archivedIsClosed`: an Archived session holds no Turn in flight and no pending approval (finding 2). With `restartWithdrawsApprovals` and the recovery rule, nothing stays open after a restart either.
- `hostFeedCanProgress`: the next host-stream event after a host feed's last one never makes it reopen (finding 1). Stated through the feed's own `handle`, so it is not vacuous when the gap check is off.
- `feedsResumeFromABase`: a feed resumes from a cursor only while it holds a Snapshot, so no local subscriber starts mid-stream (ENG-1479; the `feed_fresh_once_mutant` is violated within the first traces of `feedStep`).
- `feedsFailVisibly`: no feed hangs: its stream is open or can reopen, or the feed failed and its subscribers saw the failure; a failed feed stays closed (finding 5). `caughtUp` counts a failed feed as done.
- `acceptedNeverInFlight`: acceptance never passes the Turns that exist, and an accepted Turn is never in flight again (finding 4).
- `acceptedOnlyForward`: each session's `TurnsAccepted` events only move forward.
- `removalNeedsArchived`: a Workspace is removed only once every session in it is Archived (a mutant accepting it regardless is violated within the first traces).
- `seenOnlyClearsUnseen`: every `SeenChanged` follows a Turn of its session that ended after the session was last seen: seeing a seen session commits nothing (the `unseen_recommits_mutant` is violated within the first traces).
- `seenChangesNothingElse`: a `SeenChanged` comes only from a Client's command and is that command's only event.
- `removalIsFinal`: after `WorkspaceRemoved`, nothing is recorded for its sessions (no command, Harness report or recovery reaches them), and it is removed once. With `gaplessLog`, the removal adds an event and deletes none.

Each finding models the code before its fix. `bun run spec` requires a violation from the simulator or an explicit assertion in a scripted scenario. `continueReopensAnAcceptedTurnTest` exercises the `finding4` defect and asserts `not(acceptedNeverInFlight)` directly; its guard no longer depends on a rare random walk.

**Liveness.** `feedsCatchUp` (`fairness implies eventually(always(caughtUp))`): under weak fairness of `restart`, `commitBatch`, `publishBatch` and every feed's `subscribe` / `readCut` / `deliver` / `streamEnds`, with Clients, Harnesses and crashes acting finitely often (bounded by `MAX_LOG` and `MAX_CRASHES`), every feed eventually sees its whole stream. It is stated in the spec but not model-checked. The model-based tests check it on the real code at the end of every run: with every Client reading again, each feed must catch up. In `finding1`, it is false for the host feed.

**Environment assumptions.** A live Harness reports items for a known Turn (`harnessReportsFor`), whether it is in flight or ended. The spec does not model orphan items with unknown IDs. The Harness can report a Turn end only for the Turn in flight. It may report a fresh Turn after background reports (`HTurnStarted`) while Idle or Limited; from Limited adoption checks the stopped Turn’s stamp and live admission, but cannot reopen an Interrupted Turn or start a Harness after a crash. It may ask for approval late: after its Turn ended, and any report may be decided after later decisions ended its Turn or started another (the report carries its Turn's number, which the decider compares, as the code compares `turnId`s). Request ids are fresh. Sessions exist from the start, Dormant (`StartSession` is a `SendTurn`). A Harness ends a Turn Interrupted only once a Stop was recorded for it (`HTurnInterrupted`'s guard), and may never do so: the grace's expiry is enabled for as long as the Stop is pending. Closing a Harness is modelled as leaving `harness`; what a shared Harness server does with a Turn it never stopped is outside the spec.

### What it leaves out, on purpose

- Starting (counted as Working), In Terminal, the Failed that a Harness exit or `session.fail` causes (a failed Turn's end is modelled), Forks, Workspaces (beyond the one whose removal is modelled; `MoveWorkspace` commits a `WorkspaceUpdated` for each Workspace it renumbers, like `SetWorkspaceHidden`, ADR 0152), Worktrees, checkpoints, cursors, renames, pins (`PinSession` → `SessionPinned`, committed like a rename; pinning what is already pinned commits nothing), Resume at reset's switch (`SetResumeAtReset` → `SessionResumeAtResetChanged`, committed like a pin) and a Limited session's reset time (`SessionStateChanged.resetsAt`, `AgentSession.limitResetsAt`) and a session's `origin` (set at creation for a Reviewer's or walkthrough's session), attachments, Steer (also with attachments, ENG-662: resolved like `SendTurn`'s and refused by the session machine where the Harness can't take them; it commits nothing either way), `RecallSteer` (ENG-1135: `turn.recall` is refused by the session machine with no Turn in flight or In Terminal; accepted, it commits nothing and its answer, `withdrawn` or `taken-in`, rides the `dispatch` ack as `DispatchAck.recall`, read from the Harness or from the steers the Engine holds behind a shell command, and remembered in memory for a retried command id; a withdrawn steer never becomes an item, a taken-in one lands as a steer always has, so no committed event, stream or acknowledgement of the model changes; `engine.reference.testing.ts` decides it and `engine.model.slow.test.ts` sends it), other situations with no Harness running the Turn (In Terminal or after a Harness exit), permission modes (a start or `SetPermissionMode` in a mode the Harness can't keep, its driver's `refusedModes`, is refused by the session machine at decide time and commits nothing, ENG-1052), Models, effort, Daybreak (ADR 0147: only on Codex; an absent option preserves the choice on SetModel, and on a Fork with the same Harness and Model; a refused switch records nothing; `SendTurn`, `Retry` and `Continue` assume valid session picks, and `Continue` also checks the interrupted Turn’s pick. `Engine.daybreak.test.ts` covers refusal before the machine, with no event or historical rewrite) and Codex service tier (`SetModel`, `SessionModelChanged`: refused while a Turn is in flight, so it never interleaves with one; absent tier preserves the selection, `priority` enables fast mode and `default` explicitly disables it, and it changes no Turn status, Session State or approval), background task metadata (`AgentSession.backgroundTasks`, `SessionBackgroundTasksChanged`, and `BackgroundTasksReported` triggers; live tasks suppress the existing idle stop, and Harness loss clears membership) and Subagent metadata (`background`, `report`, and live helpers suppressing the existing idle stop; `SubagentStarted`, `SubagentEnded` and a Subagent's own items: they change no Turn status, Session State or approval, and a Subagent that outlives its Turn ends with the Harness at the latest, like a pending approval; `apps/daemon/src/engine/session.subagents.test.ts` checks the rules), context usage (`SessionContextUsed`, with its optional breakdown, and `SessionCompacted`: Harness reports committed like a rename, with no command, and left out of the Host stream; they change no Turn status, Session State or approval), Suggested Replies (`SessionReplySuggested`, ENG-884/ADR 0106: written by the Harness or the Daemon's fallback with no command, folded into `AgentSession.suggestedReply` for the latest Turn only and cleared when a newer Turn starts; they change no Turn status, Session State or approval, so `polaris.qnt` is unchanged), Asides (`AsideAsked`, `AsideAnswered`, `AsideFailed`, `AsideStopped`, `AsideCleared`, ENG-1201/ADR 0125: committed by `aside.ask`, `aside.stop`, `aside.clear` and the Daemon's one-shot runner with no session-machine command, like `SessionReplySuggested`, and folded into the session snapshot's `asides`; an entry still answering when the Daemon starts is ended with an `AsideFailed` the Daemon records on its own, outside Engine recovery; the streaming answer is `AsideDelta`, live-only and unsequenced like `Delta`; no driver sends them to the Harness, and they change no Turn status, Session State or approval, so `polaris.qnt` is unchanged; a `StartSession`, `SendTurn`, `Steer` or `EditQueuedTurn` whose prompt starts with `/btw` is refused by the decider before any session rule applies and commits nothing, like a refused permission mode; the match is `asideQuestionOf`, in any case. A queued Turn that is `/btw` all the same, queued by an older Daemon, is never started: when the queue advances or resumes it is cancelled by the Host with the refusal as its reason (`QueuedTurnCancelled`, actor null), exactly like a queued Turn whose sender lost access, and the next Turn starts instea`StopBackgroundTasks` (refused unless the session lists the tasks; accepted, it commits nothing and the live Harness stops them, so membership changes only through its next `SessionBackgroundTasksChanged`), `BackgroundCommand` (refused unless the Turn in flight is running the command; accepted, it commits nothing and the live Harness moves it, so its item completes and its task arrives like any other; when the Harness finds nothing to move or refuses, the reactor records `SessionBackgroundCommandFailed`, a notice like `SessionNotified` that changes no Turn status, Session State or approval), `session.turns` (a read of finished Turns as of the model's sequence, like a Snapshot's older Turns; it commits nothing and opens no stream), item start stamps (`TurnItem.startedAt`, set by the driver; items are still committed, stored and sent in completion order, and Clients place them by start), when a driver reports a steer (its `UserMessage` item, once the model took it in rather than when the Harness queued it: an `ItemCompleted` like any other), the idle timeout (→ Dormant) and the upgrade hand-off. None of them changes how events are committed or delivered. Archive and Unarchive are modelled; since Starting counts as Working, "Archive with a Turn in flight" in the spec stands for the Starting and In Terminal cases the code accepted before finding 2's fix (`ARCHIVE_IGNORES_TURN`). Interrupt is modelled since ENG-1131 (`INTERRUPTS`), including the unattended outcome when Stop cancels a pending reconnect (ENG-1252). The reconnect handshake is outside the model.
- Review Checkouts (`ReviewCheckoutOpened` / `Changed` / `Removed`): host-level events committed like a Workspace's, changing no Turn, Session State or approval. Their lifecycle is its own pure decider (`engine/checkout.ts`), tested on its own (`checkout.test.ts`). `SendFeedback` is a `SendTurn` (`turn.send` with a rendered prompt), and so is `RunShellCommand` (refused with a Turn in flight; the Daemon runs the command before handing the Turn to the Harness, and an interrupted command ends the Turn Interrupted as `HTurnEnded` would), and so is `CompactSession` (idle compaction, `engine/idleCompaction.ts`: a `/compact` Turn marked `Turn.idleCompaction`, which the Daemon dispatches under a stable command id once a session has been Idle or Dormant for 55 minutes, like Resume at reset's `Continue`; refused unless the session is Idle or Dormant with no Turn in flight and nothing pending, so it never interleaves with a user Turn or an approval); `LinkPullRequest`, `TurnsReverted` and `revertLaterTurns` change no state the spec tracks.
- Capability gating: a Daemon leaves out the events a Client didn't announce a capability for (`eventCapability`). For that Client they are gaps like another session's events, which its feeds already allow (they are not gapless); the spec's Clients announce everything.
- Ephemeral items (`Delta`, `ItemProgress`): they are never sequenced and are only buffered below half capacity, so they cannot drop a subscriber (the store model-based test checks that).
- Transaction failures other than a crash, and the one-by-one retry of a failed batch. An OS crash that rolls back the last WAL commits (`synchronous = NORMAL`): the model's database never loses a commit.
- Recovery runs as one atomic step. In the code it is one commit per session; a crash in between leaves some sessions recovered, and the next start recovers the rest, which ends in the same state.
- The RPC transport: a stream is a list of items in flight; flow control is the hub buffer.
- The feed's cache contents and `maxCachedEvents`: an overflow is a nondeterministic `cacheOverflows` while the feed holds a Snapshot (a fresh Snapshot resets the view, which the model covers).

## Model-based tests (the real code)

`apps/daemon/src/verification/` holds fast-check model-based tests that drive the real code through its public APIs and check the same properties after every step:

- `store.model.slow.test.ts`: the real `EventStore` on a SQLite file. Bursts of concurrent commits (fresh ids, retries, duplicates within a batch, Daemon events; accepted, rejected, empty and defective decisions) whose start order and batching `fc.scheduler` picks; subscribers with a buffer of 1–4 that pause and resume and follow the store's contract (subscribe, cut, replay, resume from the last sequence when dropped); ephemeral output; crashes mid-burst and between bursts. A reference model replays the store's decisions in the order it took them and predicts every answer exactly.
- `engine.model.slow.test.ts`: the real `Engine` with the fake Harness, two devices, and the Client's real `makeFeed` for the host stream and both session streams of each device (behind a detached "network" so a stalled Client backs up into the Daemon's hub buffer). Bursts of commands (including Archive, Unarchive, AcceptTurns and MarkSessionSeen, whose Unseen the reference fold checks against `SessionRecord.unseenSince`, also after reloads) and Harness events (including late approval requests for a Turn that ended), answer races, stalls, disconnects, a feed whose chunks die (at most one per run; its subscriber must end with the defect, the feed must not resubscribe, and it is left out of the final catch-up) and crashes. A reference decider checks every command's recorded events against the log right before them, and every rejection against some state while it was in flight; approval, recovery and no-auto-continue checks as in the spec; each recorded request is for its session's Turn in flight, nothing is pending and no session Working without one, no Archived session holds one, and no accepted Turn is in flight; the read model against a fold of the log; each feed against its stream and each Snapshot against the log at its sequence; every feed catches up at the end. The reference fold and decider are in `engine.reference.testing.ts`, the Engine, fake Harness and Client feeds it drives in `engine.world.testing.ts`, and the per-step checks in `engine.invariants.testing.ts`.
- `extensions.model.slow.test.ts`: the real `Pairings` store on a SQLite file and `decideAccess` (ENG-398), under random sequences of pair, revoke, authenticate and gated RPCs and Commands, against a reference of `extensions.qnt`: a token opens exactly its Pairing until revoked and nothing when never issued or malformed; a scoped connection is refused exactly what its Grant lacks, naming it, and everything kept for Clients; a token-less connection is never refused.
- `computerUse.model.slow.test.ts`: the real session machine (`decideSession`, two sessions) and the real app policy (`@polaris/protocol`'s `computerUsePolicy.ts`), under random uses, answers, Turn ends, new Turns and always-allowed removals, against an independent model of `computer-use.qnt` (see "Computer use" below).
- `computerUseRequest.model.slow.test.ts`: the real session machine (`decideSession`, two sessions) under random requests, Not now and Allow answers, the Host turning Ready, Turn ends and new Turns, against an independent model of the approval half of `computer-use-request.qnt` (see "Computer use requests" below).
- `turnQueue.model.slow.test.ts`: the real decider (`decide` for `SendTurn`, `SendFeedback`, `CancelQueuedTurn` and `EditQueuedTurn`, `decideSession` for the Harness's Turn ends and exits) folded by the real `foldSession`, under random sends from the owner and two Teammates, cancels, edits, completed, interrupted and failed Turn ends (some after a Teammate lost access), resumes of a paused queue, pauses of the session's Constellation and Harness exits, against a reference that transcribes `turn-queue.qnt`'s `apply` (see "Queued Turns" below).
- `shares.model.slow.test.ts`: the real `Shares` service and `decideTeammate` on a SQLite store, with a fake Account Server and a virtual clock and timer, under random creates, renewals, revokes, passing time (also inside the Host's own settle), device listings, connections, presented statements and restarts, against a reference of the Shares half of `shares.qnt` (see "Shares and Comments" below).
- `findings.slow.test.ts`: the bugs below, as regression tests (a new finding that cannot be fixed at once goes there as `test.todo`).

`POLARIS_PBT_RUNS` overrides the default of 100 runs for the store and 30 for the Engine (also used in PR CI). Nightly runs 500 with a random seed. `POLARIS_PBT_SEED` replaces the fixed default seed to replay a nightly failure; `POLARIS_PBT_STATS=1` prints what the runs reached.

## Trace validation

`engine.model.slow.test.ts` writes each run's committed log, the commands sent and the restart points when `POLARIS_TRACE_DIR` is set (RecallSteer commits nothing, so it leaves no decision to replay; nor does seeing a seen session; `SessionSeenChanged` replays as the `MarkSeen` that committed it). Its fake Harness answers every other Stop and leaves the rest to an 8 ms grace, so traces hold both ends: an Interrupted Turn followed by Idle replays as `HTurnInterrupted`, one followed by Dormant with reason `interrupt-unconfirmed` as `HStopExpired` and its `reactorRuns` (`INTERRUPTED_ENDS` in `scripts/replay.ts`). Every other unanswered Stop is on a server that closing wouldn't stop: its `InterruptUnconfirmed` replays as `HStopStuck`, a Dormant with reason `interrupt-forced` as `HStopForced` (an accepted forced `Interrupt` commits nothing, so only its outcome is replayed), and the recovery of the session beside it (an Interrupted Turn then Needs You, or Dormant with reason `harness-restarted`) as `HServerLost`. The random walk rarely forces a Stop, so the test also drives one directly (a Stop left unanswered on a shared server, then forced, with a Turn in flight beside it) and writes its trace with the rest. The suite also holds a fake ACP process at `session/resume` while the real Engine handles Stop. Its committed trace replays the Interrupted Turn followed by Dormant with reason `null` as `HStopUnattended`. The mapper requires `InterruptRequested.turnId` to match the active Turn and its Interrupted end. A negative fixture points the recorded Stop at the previous completed Turn and must be rejected. A `WorkspaceRemoved` maps to the spec's host event of the same name, under `RemoveWorkspace`. `scripts/replay.ts` maps each log to the spec's events, splits it into the decisions that produced it (a Client command, a Harness report, a restart), and writes a Quint run that replays exactly those decisions with the spec's actions; `quint test` then checks the spec records the same events in the same order, with `safety` after every decision. The traces record the Daemon's log, not a Client's feed lifecycle, so the feed actions (`upstreamInterrupted`, `cacheOverflows`, `reconnect`, `feedRestarts`) have nothing to replay and stay off (`FEED_DEFECT = "none"`); the scenario tests, `feedStep`'s simulation and `resume.tear.ts` on the real code cover them. The replay found finding 3 and showed that recovery visits sessions in the order the read model loads them (by last update), not creation order (harmless; the spec takes the order as a parameter, `restartIn`).

## Numbers

| Core check | Default bound | Required result |
|---|---|---|
| `polaris_test.qnt` | 55 main scenarios and 7 regression scenarios | Every scenario passes, including `continueReopensAnAcceptedTurnTest`, which asserts the finding 4 violation. |
| `current` (`step` and `feedStep`), `review`, `removal`, `stop` (`stopStep`), `unseen` | Up to 3,000 traces of 60 steps per walk, seed `0x5eed` | No `safety` violation and every required simulator witness reached. Rare witnesses are asserted in the scenarios listed above. |
| `finding1`–`finding3`, `finding5` and the `MUTANTS` in `scripts/expectations/index.ts` | Up to 3,000 traces of 60 steps per instance, seed `0x5eed` | An explicit violation of each named invariant. |
| Store model-based test | 100 runs | Every run agrees with the reference model. |
| Engine model-based test | 30 runs | Every run agrees with the reference model. |
| Trace validation | The same 30 Engine runs plus scripted traces | Every trace conforms to the spec. |

### Core mutants

Each instance below selects one `CORE_MUTANT` value in `polaris.qnt`. `bun run spec` requires its named invariant to fail. All other instances and generated trace replays use `CORE_MUTANT = "none"`.

| Instance | Fault | Invariant |
|---|---|---|
| `subscriber_skips_mutant` | A full subscriber skips events instead of dropping, then delivers a later event across the gap. | `feedsAreCommittedPrefixes` |
| `no_batch_receipts_mutant` | A retry in the same batch sees only durable receipts, not the first attempt's receipt. An already-seen `MarkSeen` can be accepted twice without committing events. | `retriesApplyOnce` |
| `no_restart_withdrawal_mutant` | Restart leaves an approval pending. | `restartWithdrawsApprovals` |
| `answer_without_pending_mutant` | An answer resolves an approval that is not pending. | `approvalsCloseOnce` |
| `no_feed_dedupe_mutant` | The live stream passes events at or below its cut and the Client applies them again: neither deduplication layer remains. | `feedsAreCommittedPrefixes` |


## Findings

Findings 1–3 are fixed on `fix/verification-findings`, finding 4 on `m2/protocol`, finding 5 with ENG-492; each has a regression test in `findings.slow.test.ts`, a property in `safety` and a mutant instance (`finding1`–`finding3`) the simulator must still catch. Finding 6 is in the Constellation spec and has its own regression file. Finding 7 (ENG-1266) is fixed in the spec, with a replay regression, `itemsPreserveSession` and a simulator mutant. Finding 8 (ENG-1320) was in the exported test traces, with a replay regression.

1. **The Client's host feed stalled after the first Turn** (`packages/client/src/HostConnection.ts`). `HostConnection` opened the host feed with `gapless: true`, but the Daemon's host stream leaves out session-only events (`TurnItemCompleted`, `CheckpointRecorded`), so its sequences have gaps. At the first one the feed reopened from its last sequence; the replay had the same gap; it reopened again, in a loop with no delay, never advancing past the first checkpoint or item of any Turn and hammering the Daemon with resubscribes (over 5000 in 250 ms). Spec: `hostFeedCanProgress`. **Fix**: the host feed opens with `gapless: false` (the sequence dedupe is enough: a dropped subscriber's stream ends, it is never skipped), and `makeFeed` backs off reopens that make no progress (25 ms doubling to 5 s), so no stream can make a feed loop hot again (`client.test.ts`).
2. **Archiving an In Terminal session mid-Turn left the Turn working and its approvals pending forever** (`engine/session.ts`: the top-level `session.archive` handler, and `daemon.recover` skipping Archived). Archive was refused with a Turn in flight only in the `live` states; In Terminal, Starting, Dormant and Failed archived without checking, nothing ended the Turn or withdrew its requests, and recovery skips Archived sessions. Spec: `archivedIsClosed` (Archive was not modelled before; with it, the mutant fails in the first traces). **Fix**: Archive is refused while a Turn is in flight in every state, with the live states' reason ("interrupt the Turn in flight before archiving"), and withdraws anything still pending. Refusing rather than ending the Turn: Archive never discards a Turn the user may still be watching in the terminal UI, one guard covers every state, and Interrupt (in Polaris or the terminal UI) always ends the Turn first. Recovery now closes what an older log left open in an Archived session (the Turn Interrupted, its requests withdrawn) and keeps it Archived.
3. **A late approval request left a session Working with no Turn** (`engine/session.ts`, `harness.approvalRequested`). The machine recorded a Harness's request whatever its Turn's state. One that arrived after the Turn ended put the session in Needs You with no Turn; answering it moved it to Working, still with no Turn, and `SendTurn` was refused until a restart. Found by trace validation. The spec could already reach it (a request queued before its Turn's end, decided after it), but no property looked. Spec: `approvalsNeedATurn`, `workingHasATurn`, with Harness reports now carrying their Turn and allowed to arrive late. **Fix**: a request for a Turn that is not the Turn in flight is ignored, as a `TurnEnded` for a Turn that is not working already was, and the last answer or withdrawal moves to Working only with a Turn in flight.

4. **Continue reopened an accepted Turn** (`engine/session.ts`, `turn.continue`; found while specifying `AcceptTurns`). Accepting Turns takes a contiguous prefix; accepting through an Interrupted Turn and then sending Continue resumed that same Turn, so work the user had accepted changed afterwards. Spec: `acceptedNeverInFlight` (the simulator finds it within the first traces of `finding4`). **Fix**: Continue is refused once the Interrupted Turn is accepted ("the Interrupted Turn is accepted; send a new Turn instead"); a new Turn carries on.
5. **A defect on a feed's upstream froze its subscribers** (`packages/client/src/resume.ts`, ENG-492; found while fixing ENG-484). The feed resubscribed only on an `RpcClientError`; a stream chunk that fails to decode is a defect (`orDie`), which `Effect.result` does not catch, so the pump ended while the feed and its subscribers stayed open, silent, with no Connection State change. Spec: `feedsFailVisibly` (`finding5`). **Fix**: the pump takes the upstream's whole Exit; a defect ends the feed with that cause for every subscriber, as a non-connection error does, and it does not resubscribe on its own (owner decision, ENG-818). Regression: `client.test.ts` ("a defect on the upstream fails every subscriber"), and the Engine model-based test's `Defect` step.

6. **A Lead Turn past the Navigator's ping-pong cap was never watched** (`constellation/delivery/watch.ts`, `unwatchedLeadTurns`; ENG-1166, found by the Navigator model test's reference fold). The loop guard left a capped Lead Turn out of the window altogether, so every later `NavigatorWatched` named only part of the Lead Turns that had ended, which `watchTurnsValid` refuses on replay, and the Navigator never saw that reply. Fixed: a capped Turn opens no window but joins the next one. ENG-1276 removed the ping-pong exception: routine Lead Turns share the digest, which `constellation.navigatorCap.slow.test.ts` now checks past the Session snapshot limit.

7. **Trace replay rejected late Harness items after a confirmed Stop** (ENG-1266). Trace 27 at seed 1740 exposed `QNT513`: `harnessReports` required a working Turn even though the Engine kept recording items from the live Harness after `TurnEnded(interrupted)`. **Fix**: replay uses the recorded Turn ID, and `harnessReportsFor` admits ordinary items for known Turns while the Harness remains attached, including after a newer Turn starts. The item does not reopen the Turn or change Session State, approvals or the queue. `findings.slow.test.ts` runs the Engine and replays both late items; `itemsPreserveSession` catches `late_item_reopens_turn_mutant`.

8. **Exported Constellation model traces dropped the settlement context** (`apps/daemon/src/verification/`; ENG-1320, found under ENG-1278). Mapping `AttemptSettled` needs `batch.context` (`offlineSessionIds`, `commanded`), and several model tests exported their batches without it, so a settling trace passed its test and then failed to map with `AttemptSettled requires batch.context`. **Fix**: those exporters build each batch with `traceBatch` (`constellationTrace.testing.ts`) from the context the decision was made under; the mapper still refuses a settlement without one. `findings.slow.test.ts` exports a settlement and replays it.

## Open issues

- The spec does not model In Terminal, Starting (counted as Working), Forks or the upgrade hand-off.
- Apalache is not a check in CI or nightly (ENG-1740). With Quint 0.32.0 and Apalache 0.56.1, decoding the gRPC reflection response throws in `protobufjs`. Quint exits 0 without a verdict even for `--invariant=false`. Scenario tests and the simulator still catch all seven findings and mutants tested in the audit. Do not restore a bounded check until it reports an explicit violation on a deliberately false invariant and an explicit success on the real spec.
- `feedsCatchUp` is stated, not model-checked; the model-based tests check it on the real code.
- The model-based tests "crash" the Daemon by disposing its layer, which lets an in-flight transaction finish; a hard kill (a subprocess and `SIGKILL`) would also cover commits decided but not written.
- A late approval request is dropped without an answer to the Harness. That is right for the Turn-scoped requests the drivers send today; a Harness that asked about an ended Turn and blocked on the answer would wait until its next Turn or exit.
- Interrupt with no Harness running (`turn.interruptUnattended`) moves an In Terminal session to Dormant, even though its terminal UI may still be open (the Claude hand-off follows the TUI without a Harness). It is how a user ends a Turn the TUI left open before archiving; a follow-up could keep In Terminal there.
- Checked against the ENG-210 session machine (merged at `1285069`).
- The Engine model-based test and trace validation don't send `RemoveWorkspace` yet (`replay.ts` drops `WorkspaceRemoved`, and its runs import the spec with `WORKSPACE_REMOVAL = false`); the store and Engine tests (`store/removal.test.ts`, `engine/Engine.removeWorkspace.test.ts`) cover it on the real code (follow-up ENG-572).

## Constellations v1 (C1-P, ENG-236/ENG-243/ENG-244)

The `constellation_fx_startup` scenarios cover the Lead mode check at placement
and at a local Worker's first Turn. A remote Worker starts from its committed
assignment. Its dispatched mode, like a running Worker's mode, survives a
subsequent Lead mode change. The ACP integration and Client relay tests cover
the runtime placement and refusal paths.

`constellations.qnt` is the reference model for the Constellation contract in
`packages/protocol/src/constellation/` and ADRs 0004/0011. It runs alongside the
existing store/session spec. `constellations_test.qnt` contains 197 runs: command/race
scenarios, and malformed-event probes that must violate the corresponding
property. `scripts/check.ts` typechecks both files, runs both test modules, then
simulates the Constellation `safety` conjunction with required witnesses for
Claim, acceptance, Gate, handover, relay, lease grants and a Logbook note. A delivery to the Lead, plain and steered, is witnessed under `--step=deliveryStep`, as the full `step` stopped reaching a steered one in 3000 traces once the held messages and the Navigator joined it. An Inspection's approval, granted Accept and send-back are witnessed under their own `--step=inspectionStep`, as the full `step` reached no verdict in 3000 traces (it still checks `safety` over them). A Loop's later Round, its three stops (cap, check not run, ended), both exits (a Daemon check and a check on the Round's Claims), a raised cap, a hand-up, a fix Task, a replaced command run, a run whose Round changed under it, a run settled with nothing spawned, a run settled after its Loop ended and a run kept beside an unchecked stop are witnessed under `--step=loopStep`, as a Loop needs a parent, a complete Round and a check in a row. A Navigator's attachment, Watch Turn, question-only wake, catch-up wake, answer, escalation and release are witnessed under `--step=navigatorStep`. Recovery has
its own simulation, `--step=recoveryStep` (the Attempt lifecycle around interrupt,
restart and `recoverPending`), because the full `step` reached `witnessRecovery` in
1 of 3000 traces with seed `0x5eed`; `recoveryStep` reaches it in 78 (ENG-352).

The default `current_constellations` instance has three Tasks, four sessions, six resource/outbox request IDs, one
Constellation owner and one capacity-two Host resource. Dependency closure is
bounded by the Task set, not by a hard-coded depth. Commands allocate append-only
Attempt indices and relative revision counters (wire revision numbers are checked by the real decider tests); batches either append all operations or none.
`log` is the durable owner stream. `view`, including pending notification IDs,
is always `foldEvents(log)`. Worker `outbox` and interruption markers survive
`restart`; app connection, owner availability and Offline sessions are separate
inputs. The simulator explores up to 60 actions per trace; temporal obligations
do not have a log-size cap that could artificially prevent a grant or digest.

| Model | Contract / implementation responsibility |
| --- | --- |
| `planEvents`, `opEvents`, `validGraph` | `ConstellationCommand.Plan`, `PlanOperation`: atomic Add/Edit/Cancel with revisions; an Edit's `TaskPatch` is resolved against the current Task before deciding (omitted keeps, null or [] clears), so the model's Edit carries the resolved deps, parent and kind; Add and proposal acceptance refuse Task ids outside `[A-Za-z0-9_-]`, and `WorkerPropose` refuses a proposal whose id, deps or parent fall outside it (`E-TASK-ID`, not modeled: the model's ids are integers); reject cycles, missing/canceled deps and cancellation with dependents; parent closure validates unknown/cyclic parents, Gate/started containers and ancestry deps, cancels descendants atomically |
| Paired Sweeps | `TaskDefinition.sweep` (ENG-1088) changes no modeled decision. An Add of a review Task commits the `TaskDeclared` of its worker Tasks with it, which is the model's `plan` with those Adds in one batch; a Dispatch naming the review Task is the model's `start` on each worker Task, never on the parent (`children(view, t) == Set()`). One Attempt per Task stands. `constellation/sweeps/declare.test.ts` and `dispatch.slow.test.ts` cover the real decider and composition. What a pair's worker is shown while its review Task runs (ENG-1102, `pairingVisibility`) is a rule about reads, and the model has no reads by an agent: it is not modelled. Its Plan and Dispatch refusals (`E-SWEEP-INDEPENDENT`, `E-SWEEP-WORKTREE`) only narrow which `plan` and `start` are enabled, as `E-SWEEP-RUNNING` (ENG-1104) narrows `claim` while the pair's own Sweep runs. A command that ends a review commits `SweepFinished` for each running Sweep left in it: no graph event, and in `vulnerabilities.qnt` a `Finish` with `gone: 0`. |
| `start`, `current`, `change`, `latest`, `taskState` | `AttemptStarted`, Attempt revision, linked `AttemptCause.ref`, `TaskProjection`; engine decider folds the graph rather than persisting Task state |
| Observed worker liveness | `TaskProjection.liveness` and `ConstellationStreamItem.LivenessChanged` are runtime observations, not graph events. The live item is unsequenced/unpersisted like session item progress; it changes no command, receipt, revision, resume cursor or recovery decision. Unknown facts are null in required Snapshot projections. Elapsed time is derived from observed timestamps without Daemon timers. |
| `claim`, `claimAs`, `rejectedHead`, `accept`, `reject`, `stop`, `harnessFail` | worker Claim, ReviewAction, AttemptClaimed/Accepted/Rejected/Settled; Claim requires a clean matching branch; in review a changed head supersedes the prior Claim on the same Attempt and advances its revision. Old Claims remain in the event log, approval/handoff metadata resets, and Accept requires the latest head. `reviewable` keeps a review current from the Claim's revision (`claimRev`, `Attempt.claimRevision`) up to the Attempt's: progress, `approve` and hand-up bumps leave it current, an amendment does not (`acceptToleratesBumpsThatKeepTheClaimTest`, `acceptOfAnAmendedClaimNeedsItsRevisionTest`; `verification/constellation.model.slow.test.ts` accepts at either revision and refuses one just before the Claim). A revision past the Attempt's own is read by the decider as a Constellation revision (`Attempt.claimConstellationRevision`, ENG-1144): it is current from the revision that recorded the Claim up to the graph's, so a replacement Attempt or an amendment still needs a revision from after it. The model abstracts wire revisions, so this mapping is checked by `engine/constellation.reviewRevision.test.ts` and the model-based test's past-revision Stop step, not by `reviewable`. The MCP adapter pins a review to the current Attempt and Claim revision before submitting it (`mcp/tools/reviewRevision.ts`); it refuses ambiguous aliases after a replacement even when the head matches. Accept's merge of the claimed head into the graph's recorded lead branch, in the Daemon-owned integration worktree by default, or the checkout selected by an older graph or explicit retarget (`constellation/merge.ts`, `constellation/leadCheckout.ts`, ADR 0099); a retarget's `LeadTargetChanged` only moves that branch or checkout and maps to no spec action, is runtime preparation before the decision, like the claim probe: the model leaves git out. Exact-base worker placement (`WorktreeRequest.exactBase`, also set when a Dispatch starts a Task on a new Loop Round) and detached Inspection checkouts are also git preparation outside this model. The owner merges only after the same revision/state/head checks the decider applies (`acceptFindings`) A head an earlier Attempt on the same Task had sent back is refused (`E-CLAIM-REJECTED-HEAD`) unless the Claim is `disposed`: a decision names the head (`claimsValid`; the mapper derives `disposed` from `claim.decisions`). `latest` takes the greatest Attempt index on a Task, since Set folds have no order |
| `rejectWithReason`, `retryBrief`, `startFirstTurn`, `firstTurnAtMostOnce` | `AttemptRejected.reason` folds into additive nullable `Attempt.rejectionReason`, retained beside the old Claim in graph snapshots; status shows three lines from the latest sent-back Attempt. Composition follows `SentBack`/`MergeConflict.ref` to supply verbatim feedback and the rejected Claim; MergeConflict names the base to merge first. Startup checks the persisted `${attempt.id}:start` command receipt for every Attempt, including Initial; the receipt survives more than 32 Turns. Authenticated MCP tests cover same/fresh, MergeConflict, production Daemon restart before delivery, Initial startup and recovery after 34 retry Turns. `mcp/sendback.remote.test.ts` uses two fake Hosts with real SQLite/Git/socket outbox relay, MCP Claim/review, durable assignment mirroring and remote working-scope resume; Harness effects and worker provisioning remain fake. |
| Verified Worker Claim receipts | The model abstracts receipt provenance. The Daemon checks Agent Session and Host identity against the Attempt before deciding a Worker Claim. The worker's Host resolves the recorded item and checks that it ran in a Turn of this Attempt (V-93), in the Attempt's worktree by the directory resolved as it started (`realCwd`, null when the Harness didn't say; V-87), and that no newer run of the command that may have been there failed, still runs or can't be placed (`ranIn`), before commit or relay (ADR 0011). The deciding Host writes the recorded command and who ran it on the receipt (V-92). A pass stays Verified only on the claimed or merged head's tree, else it is recorded as Reported with what it ran on (ENG-1806); the model has no evidence tier, so no decision in it changes. An Accept may add a command of that worker or of the Lead's own session, never one the user typed or another session's (V-103). `claimDraft.test.ts` covers selection and cwd through the EventStore; `claimInput.test.ts` covers explicit receipt identity through input and the Constellation decider; `receipts.test.ts` covers the recorded command and the Accept rule; `receipts/code.slow.test.ts` covers the code a check ran on with real git, a Claim and an Accept, and `engine/commandCode.tear.ts` how that is recorded and which run a claim's receipt names. |
| Fetched branches | `ConstellationStreamItem.BranchFetched` and required Snapshot `TaskProjection.branchFetched` observe an exact claimed commit at the owner Polaris ref. They carry no sequence or graph revision; Accept merges the exact claimed head into the Lead's current branch when it isn't there yet (refusing a dirty, detached or mid-merge checkout and aborting a conflict), then decides. Bundles stream through existing BlobChannels without retaining bundle-sized buffers. |
| `leafState`, `taskStates`, `settlementOutcomesValid` | Mapped unstarted leaves project ready/waiting from effective dependency acceptance; pending proposals are intent outside the Task graph. Removed unproduced `future` TaskState and `settled_unverified` Attempt/Task/outcome; only lost/failed mechanical outcomes, evidence tiers remain on accepted Claims. `unstartedTasksAreReadyOrWaitingAcrossRestartTest` and `detectsRetiredSettlementOutcomeTest`, protocol schema rejection, Desktop model regressions and `verification/constellation.states.slow.test.ts` cover readiness, restart, acceptance tiers and full real-event trace replay. |
| `effectiveDeps`, `ready`, `promote` | own and inherited prerequisites gate descendant readiness, named dispatch retries and Gate promotion; accepted leaf Attempts and done parent rollups satisfy dependencies, never Claims or mechanical settles |
| `ask`, `finish`, `deliver`, `deliverSteered`, `audit` | NotificationQueued and LeadNotified; committed notification IDs, retained across restart and handover. `steered` abstracts a digest landing in the Lead's working Turn (the Turn fact lives in the Session machine, so the model chooses freely); `audit` names promoted Gates with no active Attempt, checked by `auditNamesStalledGates` against the fold before the commit, and a delivery must carry items or an audit. The runtime audit also names silent workers and a silent Lead from Session records the model leaves out; it skips a worker Waiting on Background Work (ENG-742: the Session's background tasks, or `AttemptProgressed.waiting`), which only delays the silent-end nudge or Stopped the model already allows, so no model change |
| `auditSlot`, `stalledSlots`, `slotAuditOncePerStall` | `StallAudit.slots` (ENG-348): a working Attempt with no first Turn named to the Lead, folded into `slotStalls` (`slotAudited`) and never named again; `slotAuditOncePerStall` checks each against the fold before the commit. The runtime names only a local Attempt that holds a `__workers` slot past `workerPhase`'s 60 s grace (`constellation/stall.ts`); the model leaves the slot and the clock to the Host and lets any unstarted working Attempt stall. The journal refuses a repeat (`E-DELIVERY-AUDIT`); the trace mapper carries `slots` |
| `harnessFailAs`, `failureKindValid` | `AttemptSettled.failureKind`: a failed settle carries capacity, transport, harness or implementation; a lost (commanded) settle carries none. The runtime classifies from the Harness failure text (`constellation/failureKind.ts`). A capacity settle's `resetsAt` is metadata from the Usage index's Plan Limits and is not modeled: no action starts an Attempt except an explicit `start`, so a capacity-blocked worker is never redispatched at its reset (`delivery.test.ts` checks the runtime path) |
| `handover`, `setStateAs`, `recordsPause`, `lifecycleValid` | Atomic `LeadChanged` and the planning/running/paused/completed/archived lifecycle; an active Gate on the departing Lead settles lost in the same batch. A `ConstellationStateChanged` to paused with `by` maps to `ConstellationPaused(by)` and folds to `pausedBy`; a legacy pause has no by. The owner takes over a Lead or legacy pause with one paused event and no Resume (V-545); repeated owner Pause is a no-op. A Lead resumes or completes only a pause recorded as the Lead's; a Teammate cannot use the lifecycle route. The model abstracts away final Tasks (ENG-1226): their final Accept commits the same Complete transition, with the pause check in `userPauseRefusal` before both merge and commit (`constellation/userPause.test.ts`, V-520/V-546). |
| `FirstTurnStarted`, `firstTurnAtMostOnce` trace mapping | Actual worker-Host `TurnStarted` with `${attempt.id}:start` maps to the abstract first-Turn fact. The mapper validates the assigned Host and Session; graph events remain owner-only. Replay rejects duplicate startup Turns and `firstTurnValid` rejects blocked, review, settled, superseded and stale Attempts, and first Turns during a pause unless the owner sent that Attempt back during that same pause (`pausedStarts`, folded from `AttemptStarted` in both the model and the owner’s graph). Resume clears this exception. A held first Turn keeps its receipt unspent across restart (`pausedFirstTurnKeepsStartupPendingThroughRestartTest`); Resume wakes the local assignment or its mirror on a remote worker Host. Worker-Host startup rechecks the durable assignment under commit; local ineligible startup fails without an empty success receipt. Pending startup can send through the Session machine after a restart-interrupted Turn with no pending input, using its acquired worker slot. Busy same-session SendBack commits the retry immediately. A shared per-Session gate in `engine/sessionBoundary.ts` prioritizes its missing durable startup receipt over Lead delivery and user Turn commands, and serializes readiness, deferred setup, retirement, commit and actual Harness submission. A user `SendTurn` queued behind startup waits until the brief Turn ends; `Steer` bypasses the startup fence and targets the still-running Turn. A separate FIFO holds each startup-related new-input waiter through readiness and commit, so later prompts join the queue even during its last active Turn. TurnEnded removes queue mode; unrelated busy commands retain their existing refusal. Session-scoped subscriptions receive only relevant graph lifecycle wakes through an internal opt-in; Client Session feeds retain their existing contents. Remote assignment versions and reads are indexed by Session. A nonempty durable `${attempt.id}:startup-failed` receipt clears the fence through manual setup repair, Retry and restart; startup failures release their worker scope and require a new Attempt to start automatically. `session_input_queue` checks old-Turn steering, FIFO including later arrivals and failure-fence release. Local and remote live-steer deliveries bypass the FIFO after the current Attempt has a startup or terminal failure receipt; commit-time Session/assignment validation can only steer a working Turn on that path. Pre-brief Lead input and every new Turn retain startup priority and the queue. Admission precedes the Session queue for new delivery Turns. A no-longer-eligible startup commit writes only a terminal `:startup-failed` receipt and signals the scoped Session input waiter; it preserves Session state for queued input and a later Attempt. Real setup/Harness failures still use `session.fail` and a nonempty failure receipt. Receipt-only wakes are internal and emit no Client event. `session_input_queue` also checks Lead steering during the brief and guard-rejection fence release; production regressions and the independent FIFO model cover local/remote steer while user prompts wait. Digests and nudges use the new-Turn gate. A second startup waiter checks the receipt inside the gate before retirement. Waiting remote deliveries release the gate until a Session event wakes them. `firstTurnValid` also rejects a brief after a Worker input on the pending Attempt; boundary tests cover both caller orders with a real Engine, fake Harness and queued Lead/user inputs. Feedback, merge bases and Host ids use injective UTF-16 hex literals because Quint strings have no JSON escape syntax; quote/newline tests run through Quint. |
| `commit`, `enqueue`, `relay`, `availability` | owner-only events, ConstellationOutboxEntry stable IDs, app relay and unavailable owner; `transfers/outbox.ts` persists the worker intent, decides under EventStore.commit, and retains apply/refusal receipts. Client `constellation/relay.ts` uses existing HostConnection streams and retries durable packets after reconnect. `transfers/relay.slow.test.ts` covers disconnect after owner commit before receipt saving and refusal replay |
| Lazy runtime activation and codecs | Persisted event shapes remain compatible; AttemptClaimed now resets review metadata in both folds. `store/eventJson.test.ts` checks canonical per-kind validation, including deferred Constellation payloads and constructor defaults; `constellation/liveness.test.ts` checks a producer captured before provider activation. `transfers/remoteWorking.test.ts` checks that a new Attempt receives its first brief even when its Existing Session has historical Turns; resume depends on that Attempt's startup or an explicit recovery call. |
| `interrupt`, `recover`, `restart` | The recovery Continue and the next worker brief tell the agent which background work the restart stopped (`constellation/restartNote.ts`, read from the Session's own `SessionBackgroundTasksChanged`/`SubagentEnded` in the restart batch); prompt text only, so no model change, and the Session machine keeps "Needs You, interrupted". AttemptInterrupted is committed atomically with Session daemon recovery and retains the interrupted Turn ID, ending timestamp and eligibility before approvals are withdrawn. A durable Stop makes the Turn ineligible (`recordInterruption(a, true)`). Runtime candidate selection and Continue recheck the Stop on the recovered Turn to cover older proofs. AttemptRecoveryContinued consumes one automatic Continue per Attempt. Pause does not prevent recording the interruption, but holds the Continue until Resume (`pausedRecoveryKeepsProofThroughRestartTest`). Replay requires a running Constellation and eligible interruption proof; restart and upgrade re-fold it, while standalone, Lead, user interruptions and unresolved approvals stay attention. The simulator uses `recoverPending` to sample eligible working Attempts, matching the runtime scan and preserving its required recovery witness. |
| `workerArchived`, `archivedSettlesOnlyUnfinished` | A worker whose Agent Session was archived settles its current working or blocked Attempt lost (ENG-1263, `constellation/delivery/failures.ts`), never a claimed one. A remote worker's Host reports the end in its outbox (`ConstellationOutboxPacket.ended`) and the owner decides it, so a report implies its Host was reachable; a remote startup failure or failed Turn takes the same path and maps to `harnessFailAs`. Real `AttemptSettled` events carry no kind for a lost settle, so the trace mapper maps it to `""`. Scenarios: `archivedWorkerSettlesLostTest`, `archivedWorkerKeepsItsClaimTest`, `archivedInvariantRejectsLostClaimTest`; `constellation/composition/workerEnds.slow.test.ts` runs both Hosts |
| `silentEnd`, `leaseExpire`, `leaseSettlesOnlySilent` | Attempt leases (ENG-1015, `constellation/delivery/lease.ts`). A lease starts at the Stopped notice of a second silent end (`NotificationQueued` kind `stopped`, id `STOPPED + a`) or at a second interruption after the one automatic Continue (`AttemptInterrupted` with interruption ≥ 2 after `AttemptRecoveryContinued`); progress, a nudge, a first Turn, a block or unblock, a delivered worker input or a Continue ends it (`leases` in the fold; the runtime also ends it on any new Turn). The runtime lease also runs no sooner than a held Waiting on Background Work (`workerWait`), which the model leaves to the Host's clock. `leaseExpire` settles the current working Attempt lost with kind `lease`, never commanded, and never while the Constellation is paused, the Attempt is stale, or its Host is Offline; `leaseSettlesOnlySilent` reads the log itself (`silentSinceLease`: a lease start with no activity from the Attempt before the settle), so it does not trust `leases` and `failureKindValid` admits `lease` only on an uncommanded lost settle. The 10 minutes are the Host's clock: the runtime arms one worker wake per Constellation at the earliest held-wait or lease expiry, re-derived from the fold on startup. Real `AttemptSettled` events carry no kind, so the trace mapper still maps them to `""`; the lease is told apart only by its reason (`10 min silent · …`). `verification/constellation.lease.slow.test.ts` runs random time, progress, Turn and Offline steps on the real runner against this rule; `delivery/lease.test.ts` covers the digest line, restart and the second interruption. Scenarios: `leaseRunsOutAfterStoppedNoticeTest`, `leaseActivityCancelsTest`, `leaseNeverExpiresOnOfflineHostTest`, `leaseEndsWhenTheLeadUnblocksTest`, `leaseInvariantRejectsSettleAfterUnblockTest`, `leaseAfterSecondInterruptionOnlyTest`; `witnessLeaseLost` runs under `recoveryStep` |
| `request`, `grant`, `release`, `cancelLease` | Host ResourceDeclared/ResourceLeaseQueued/ResourceLeased/ResourceReleased/ResourceLeaseCanceled/ResourceRemoved: request IDs are lease IDs, FIFO capacity, explicit or process-bound release |
| `note`, `noteEvents`, `logbookWriter`, `logbookReader`, `logbook`, `logbookSince`, `logbookValid` | The Logbook (ADR 0119, ENG-1012): `ConstellationCommand.Note` and `LogbookNoted`, the only new event; it folds to no graph change (`noteChangesNoGraphStateTest`). The Logbook itself is not state: `logbook(log, t)` folds the committed log, as `constellation/logbook/fold.ts` does, and `logbookSince` is the read RPC's `since` cursor (`constellation/logbook/read.ts`; the feed is the same fold, one event at a time). Writers are the Task's latest Attempt while it is active, the Lead and the user (`USER`); readers are those and the active workers of Tasks that depend on it, by their own or an inherited dependency (`effectiveDeps`) (`constellation/logbook/access.ts`, `note.ts`, `page.ts`). The event records the author's role and the Attempt it is filed under, not the caller, so `notesValid` checks what a replayed trace can show: a declared Task, an open lifecycle, the Task's latest Attempt, and an active one for a worker's note. `logbookSpansAttemptsInOrder`: a Task's entries never go back to an earlier Attempt. The model's entries are the brief, progress, Claim, review outcome, lost settle and note; questions, answers and messages are left out, as the model carries no prose; the inspection entry is in the Inspection row below. `verification/constellation.logbook.slow.test.ts` runs random commands through the real decider and fold against an independent reference of writers, readers and entries, and writes traces under `POLARIS_TRACE_DIR` that replay here. Not modeled: the Client capability `constellation.logbook` that hides `LogbookNoted` from older Clients, Attempt boundaries' Harness and Model (read from Session records), and a reader losing access mid-feed (`read.test.ts`). Recovery of an unread check is the run record above: no commit, acknowledgement or resume semantics change. |
| `claimMarked`, `claimEvents`, `inspect`, `inspectEvents`, `inspectionLost`, `supersede`, `holding`, `held`, `inspectionValid` | Inspection (ADR 0119, ENG-1014): `ConstellationCommand.Inspect`, the journal's `inspectionLost`, and `InspectionStarted`/`InspectionRecorded`/`InspectionEnded` (`constellation/inspection/decide.ts`, `journal.ts`; fold in `store/constellation.ts`). An Inspection is a step on a Claim, not a Task: the View lists Inspections beside Attempts, and an Inspector holds no Attempt (`oneActiveAttemptPerSession` is unchanged). A Claim on a marked Task that is not a Gate emits `InspectionStarted` instead of the settle notification, so the Lead hears nothing (`heldClaimIsSilent`, `markedClaimStartsAnInspectionAndTheLeadHearsNothingTest`); `settlesHaveNotifications` now reads "announced or held". The verdict is recorded once, by an Inspection still `holding` its Claim (pending, on the head it read, of the Task's latest Attempt, in review): a newer Claim (`cause: "claim"`), a review by the Lead or the user (`"review"`) or a settle makes it stale and its verdict is refused (`verdictsAreCurrent`). Routes (`verdictRoutes`): `lead` queues the settle the Claim withheld; `accepted` needs the Task's grant and Polaris's merge (`merged`, the runtime's `inspectorMerge`, prepared like the Lead's Accept in `constellation/inspection/verdict.ts`) and is followed by `AttemptAccepted` on the inspected head; `sent_back` is followed by `AttemptRejected` with a reason and the next `AttemptStarted` for the same worker, in one decision. A granted Accept whose merge was refused routes to `lead`. `inspectionLost` (the Inspector's Turn ended with no verdict, or never started; `constellation/inspection/runner.ts`) releases the Claim to the Lead once. Every Inspection event bumps its Attempt's revision; a review stays current from the Claim's revision (`reviewable`). The Logbook gains the `inspection` entry; an Inspector's send-back adds no second `review` entry. `verification/constellation.inspection.slow.test.ts` runs random Claims, verdicts (own, stale, foreign), Lead reviews and lost Inspectors through the real decider and fold against independent guards and routes, and writes traces under `POLARIS_TRACE_DIR` that replay here; `verification/constellation.reference.testing.ts` folds the Inspection independently. Not modeled: the mark itself (`TaskDefinition.inspect` and its Accept grant are the Claim action's `marked`/`granted` inputs, as the model's Tasks carry no brief; the replayed `InspectionStarted` carries the grant), `E-INSPECT-GATE` at plan time (the Claim guard covers it), the Inspector's session, its read-only Harness and what its brief contains (`inspection/runner.test.ts`, `engine/Engine.inspector.test.ts`), the fence that runs a verdict's merge and its commit as the one atomic `inspect` step the model already has (`inspection/fence.ts`, `inspection/verdict.test.ts`), the wait for a remote worker's head before an Inspector starts (a deadline from `InspectionStarted` on the Constellation's wake, `inspection/wake.ts`; it ends in the modeled `inspectionLost`), the verdict's prose, and the lifecycle guard on `Inspect` (the engine's `E-ARCHIVED`/`E-STATE`, which the verdict's preparation checks before its merge). A Lead `SendBack`'s own settle notification is still left out, as before. An Attempt waiting on its Inspection is in review, so the lease it held while silent cannot settle it (`heldClaimHoldsNoLeaseTest`; `delivery/lease.ts` leases only a working Attempt). No commit, acknowledgement, resume or recovery semantics change. |
| `MakeLoop`, `checkLoop`, `recordRun`, `spawnRun`, `settleRun`, `startCheck`, `readRun`, `checkedRun`, `checkEvents`, `startCheckEvents`, `spawnEvents`, `settleEvents`, `roundBasis`, `readBy`, `advance`, `acceptChecked`, `raiseCap`, `tighten`, `tighter`, `endLoop`, `recheck`, `handUpLoop`, `holder`, `staleRound`, `roundTasks`, `roundComplete`, `checkDue`, `loopShapeValid`, `loopsFrozen`, `loopExitsOnCurrentReading`, `loopRunsValid`, `loopValid` | Loops (ADR 0122, ENG-1089): a Parent with an exit condition and a Round cap. `TaskDefinition.loop` is the spec's `LoopDeclared` (and `LoopDropped` when an edit removes it before any Round); `ConstellationCommand.Loop` (`End`, `RaiseCap`, `Tighten`, `Recheck`, `HandUp`), the journal's `loopChecked`, `loopCheckStarted`, `loopCheckSpawned` and `loopCheckSettled`, and `LoopChecked`/`LoopCheckStarted`/`LoopCheckSpawned`/`LoopCheckSettled`/`LoopRoundStarted`/`LoopExited`/`LoopStopped`/`LoopCapRaised`/`LoopTightened`/`LoopRecheckRequested`/`LoopEnded`/`LoopHandedUp` (`constellation/loop/decide.ts`, `plan.ts`, `journal.ts`; fold in `constellation/loop/fold.ts`, status through the Loop machine in `engine/loop.ts`). The View keeps a Round counter, cap and status per Loop, folded from those events only. **Rounds create new Attempts and never change an edge**: `AttemptStarted` stamps the Attempt with its Loop's current Round (`RoundStamped` carries the runtime's own stamp, compared by `loopActionsValid`), an accepted Attempt from an earlier Round no longer counts (`staleRound`, so the Task reads ready again and `accepted` is Round-aware), and no Loop event touches a Task's deps or parent (`roundsKeepEdges`; `graphAcyclic` holds across Rounds). A fix Task is one added under a started Loop (`FixMapped`, the runtime's `Task.round`): it belongs to that Round, its acceptance stands, and later Rounds do not run it (`fixTaskBelongsToOneRoundTest`). The check (`loopChecksValid`): one reading per complete Round, where every Task the Round runs has an accepted Attempt started in that Round, then exactly one of exit (`met`), the next Round (unmet, under the cap), a stop at the cap, or a stop because the check did not run (`ran` false: a Lead not in auto or full-access, a timeout). The three exit kinds differ only in who reads: a command and a count are the Daemon's journal input (`checkLoop`; `constellation/loop/runner.ts`, `check.ts`), while a condition on the Round's Claims is read from the fold in the commit that completes the Round (`auto`, `advance`; `loopStateValid` forbids leaving one due). **A Loop exits only on a reading of the current Round state** (`loopExitsOnCurrentReading`, ENG-1089 review): every reading carries its basis, the Round's accepted Attempts (`roundBasis`, the runtime's `LoopBasis.attempts`) and the checkout head (`tip`, `LoopBasis.head`; -1 for none), and `checkEvents` refuses one whose Attempts are not the Round's as it stands. A command that ran is read only by the run the log recorded for the Round, once its process is recorded too (`readBy`: the same run, Attempts and head it started on, and `spawned`), so the reading of a run that began before a fix Task was accepted in its Round, or on another head, commits nothing and the runner runs the command again (`readRun` is that late reading; `runOfARoundThatGainedAFixTaskReadsNothingTest`, `detectsExitOnAStaleReadingTest`). **A command run is recorded before anything is spawned** (`LoopCheckStarted`, `recordRun`, `loopRunsValid`): it is numbered, started on the Round as it stands, and names the unread run it replaces, so a Round has at most one unread run; the reading clears it. Its process is recorded second (`LoopCheckSpawned`, `spawnRun`; the runtime's `LoopCheckProcess`: pid, process group, start time and boot identity), once, for the run that waits for one, and the runtime lets the command run only after that commit: a run with no process ran nothing, so no reading is its (`runRecordedBeforeItsProcessReadsNothingTest`, `detectsAReadingOfARunWithNoProcessTest`, `detectsAProcessRecordedBeforeItsRunTest`). `startCheck` is the two commits as one step. **A restart settles every recorded run nothing will read** (`LoopCheckSettled`, `settleRun`), in any Loop status: one recorded before its Loop ended or before a fix Task was mapped into its Round is settled though no check is due (`restartSettlesTheRunOfAnEndedLoopTest`, `restartSettlesARunWhoseRoundIsNoLongerDueTest`), and a due check's run is settled and named by the run that replaces it (`restartReplacesTheUnreadRunTest`, `detectsARunThatReplacesNothingTest`). A settlement says `unspawned` exactly when no process was recorded for the run (`restartSettlesARunWithNoProcessTest`, `detectsAnUnspawnedSettlementOfASpawnedRunTest`); `ended` and `orphaned` differ only in what the runtime signalled (`constellation/loop/runner.ts`, `process.ts`). **A recorded run ends only by the reading that names it or by its settlement**: a reading that names no run (the check did not run) leaves it recorded, and `recheckEvents` takes no recheck beside it (`E-LOOP-RUN` in the runtime; `loopRunsValid`, `loopActionsValid`; `uncheckedStopKeepsTheRunAndRecheckWaitsTest`, `detectsARecheckBesideARecordedRunTest`, `detectsARunDroppedWithoutASettlementTest`). A Loop is accepted when it exited; an ended one reads as a plain Parent; a capped or unchecked one projects `blocked` and waits on the Lead, never the user, until the Lead hands it up (`handUpLoop` refuses any other caller). `RaiseCap` on a capped Loop starts the next Round in the same decision. **An exit condition only tightens** (`Tighten`, ENG-1255): `Bar` is a count's Severity rank and `atMost`, `tightenEvents` takes only a stricter one on an open count Loop, and `loopActionsValid` refuses a looser one or one on a command or checks Loop (`countLoopIsTightenedAndNeverLoosenedTest`, `commandLoopIsNotTightenedTest`, `detectsALoosenedLoopTest`; `tighter` in `constellation/loop/model.ts`). Plans (`loopShapeValid`, `loopsFrozen`): a Loop has Tasks, is not nested and is not a Gate; once Rounds began its members and definition are fixed, and only a running Loop takes new Tasks. `verification/constellation.loop.slow.test.ts` runs random Rounds, checks and Loop actions through the real decider and fold against independent guards (`constellation.loopReference.testing.ts`) for a command Loop, a checks Loop and a count Loop, and writes traces under `POLARIS_TRACE_DIR` that replay here; `scripts/constellation-replay/loop.slow.test.ts` replays illegal Loop traces and expects them refused; `--step=loopStep` keeps the Loop witnesses covered. Not modeled: a count in flight while its Loop is tightened, which the runner drops and takes again (`constellation/loop/tighten.test.ts`); what a reading says (exit code, counts, the command's text, which the journal matches against the Loop's own), the permission-mode rule that decides `ran` and its second read right before the spawn (`constellation/loop/check.test.ts`), the processes themselves (the hold that keeps a spawned command from running until its record commits, killing a run's tree at its deadline, which recorded process a restart may signal (the same start time and boot, read again after the process scan and before each signal; never an unreadable one, never a group whose root is gone), a release of the held command that fails, and what moves a checkout's head: `loop/record.test.ts`, `loop/check.test.ts`, `loop/runner.test.ts`), the count's source (the checkout and Loop's Open Vulnerabilities, excluding pre-existing records a second party agreed with; see `vulnerabilities.qnt` and `loop/count.test.ts`), the Client capability `constellation.loops` that hides Loop events and Loop notifications from older Clients (`loop/streams.test.ts`), editing an unstarted Loop's cap by plan (the fold takes `LoopDeclared` again; the spec's own plans do not), and `E-LOOP-STARTED`'s wording apart from `loopsFrozen`. No commit, acknowledgement, resume or recovery semantics change. |

The 15 spec properties (§11) map as follows. Safety checks every explored state;
FIFO eventual grant and eventual delivery are temporal formulas with explicit
availability/fairness assumptions, not claims proved by a finite simulator.

| §11 property | Quint property | Scenario |
| --- | --- | --- |
| Graph is acyclic | `graphAcyclic` | `atomicPlanRejectsEveryOperationOnACycleTest` |
| Causes point backward | `causesPointBackward` | `linkedCausesPointBackwardTest` |
| Task follows latest Attempt | `taskFollowsLatestAttempt` (derived by construction) | `taskFollowsItsLatestAttemptTest` |
| Gate only after every dep accepted, once | `gatePromotedOnlyAfterAccepted` | `gateCountsOnlyAcceptedAttemptsAndPromotesOnceTest` |
| One Lead, atomic handover | `oneLead` (one folded Lead identity) | `handoverIsAtomicAndDoesNotTouchWorkersTest` |
| One active Attempt per session | `oneActiveAttemptPerSession` | `sessionCannotCarryTwoActiveAttemptsTest` |
| Every settle/question delivered exactly once | `exactlyOnceDelivery`, `everyNotificationEventuallyDelivered` | `settlesAndQuestionsAreDeliveredOnceAcrossRestartTest` |
| Settled Attempt cannot change | `settledAttemptImmutable` | `settledAttemptsNeverChangeTest` |
| Outbox entry applied once | `outboxAppliedExactlyOnce` | `outboxRetriesSurviveAppDisconnectAndLostAckTest` |
| Only owning Daemon commits | `onlyOwnerCommits` | `onlyTheOwnerDaemonCommitsTest` |
| At most one auto-Continue per interruption | `recoveryAtMostOnce` (also one total per Attempt) | `delegatedRecoveryContinuesOnlyOnceTest` |
| Stale never settles without a command | `staleNeverSettlesWithoutCommand`, `leaseSettlesOnlySilent` | `staleHostCannotMechanicallySettleTest`, `leaseNeverExpiresOnOfflineHostTest` |
| No delivery to old Lead | `noOldLeadDelivery` | `oldLeadNeverReceivesAnInTransitDigestTest` |
| Holders never exceed capacity | `resourceCapacity` | `resourceCapacityCannotBeExceededTest` |
| FIFO waiter eventually granted | `fifoGrantOrder`, `fifoWaiterEventuallyGranted` | `fifoWaiterIsGrantedWhenAHolderReleasesTest` |

The FIFO liveness premise requires the owner to be available and the grant and
holder-release actions to run fairly. A holder that never exits or releases can
hold forever by product design; this model does not kill it to satisfy liveness.
Delivery similarly requires a running Lead, an available owner and fair digest
execution. Pause/offline states retain pending IDs and make no progress promise.
The scenario tests discharge these obligations once availability/release returns.
The temporal formulas are typechecked, but Constellation temporal liveness is not model-checked.

### The Navigator (ADR 0124, ENG-1166 and ENG-1276)

A Navigator is one session above the Lead. The model adds it to the same View and `safety`
(`navigatorValid`); `oneLead` is unchanged, and `navigatorIsNotLead` adds that the Navigator never
leads. The wire contract is in `packages/protocol/src/constellation/` (`NavigatorAttached`,
`NavigatorReleased`, `NavigatorWatched`, `QuestionEscalated`, `LeadAsk`, `OperatorMessageSent`) and
`turnTrigger.ts`. D1's start and release and D4's question routing, answers and escalation are in the Daemon:
each row names the Task that owns it and where its code sits or is expected to.

| Model | Owner | Contract / implementation responsibility |
| --- | --- | --- |
| `attachNavigator`, `attachEvents`, `navigatorAttachedOnce` | D1 | `Plan.start` with `ConstellationSettings.navigator` on (`constellation/navigator/start.ts`, fold in `store/constellation.ts` setting `Constellation.navigatorSessionId`): the caller becomes the Navigator with `NavigatorAttached`. One per Constellation, ever; only while it is planning, running or paused; never the Lead's own session. The model lets it attach at any open point; the runtime attaches it with the start. |
| `setState`, `stateEvents`, `releaseReason`, `navigatorReleasedAtTheEnd` | D1, D6 | `SetState` Complete and Archive (`withNavigatorRelease` in `constellation/navigator/release.ts`): the decision that leaves the open lifecycle ends with `NavigatorReleased`, in the same batch as its `ConstellationStateChanged` (other events of the decision, such as a cancelled handover, may sit between them), and nothing else releases. The model-based tests complete Constellations with Tasks unaccepted through it, and their traces replay. The reason names the state: `completed` with a change to completed, whether or not every Task was accepted, and `archived` with a change to archived. The wire's `canceled` is reserved: there is no Constellation cancel, so the model never produces it and refuses it on replay (`detectsReservedCanceledReasonTest`). The model's lifecycle reaches archived only through completed, so `archived` appears on replay alone. New terminal releases set `finalWatch`: authority is released at once, `finalNav` holds the former Navigator for exactly one standalone final Watch Turn, and subsequent Lead Turns are not added. A steer prepared before release can settle its own prefix but cannot spend the release. On SQLite reopen, `outstandingNavigators` in `store/projection.ts` must keep the pre-release Lead Turn rows in replay until a standalone Watch receipt covers the final digest; Quint folds the full log, not the SQL row selection. Old releases clear the window without waking anyone. |
| `handover`, `finishHandover`, `navigatorIsNotLead` | D1, D6 | `SetState` HandOver and the deferred handover: the new Lead is never the Navigator's session (`E-LEAD`). The new Lead's nesting under the Navigator is the Session list's and is not modeled. |
| `leadTurnEnd`, `LeadTurnEnded`, `LeadTurnReopened`, `LeadReplyInput`, `endTimes` | D3 | `store/model.ts` folds Lead ends independently of the Session snapshot; startup merges them with graph events in sequence order. The Watch uses the original end sequence to order equal-time replies even when prose checks or receipts admit them later. Quint tracks coverage as a set, not the prompt order. The mapper records ends that enter the digest and their `ceiling` eligibility. An empty end with no reportable change or Navigator input adds nothing; a digest-triggered or self-caused kickoff status reply with no news can ride the next Watch without arming one (`leadTurnEndKind`, ENG-1294). The oldest eligible end sets the 30-minute ceiling. Legacy ends without the `replyPreviewKnown` marker keep their original eligibility. The replay maps the delivery projection, not prose; Lead notification authorship is checked in the Daemon's delivery tests. A Continue removes the previous end until the reused Turn ID ends again. A Navigator input's `WorkerInputDelivered.turnId` correlates its reply to the exact Lead Turn, even when a steer receipt lands after that Turn ended. When it lands between a Watch steer's `prepared` and its settlement, `lateReplies` keeps that Turn owed: an accepted steer leaves it for a new delivery, and a recovered one retries it under the prepared revision (ENG-1351). Empty ends with an in-flight input stay outside the modelled digest unless that receipt matches; replay emits the end at promotion. Older receipts only correlate by `startedAt` before the Turn ends. User-authored plan changes, dispatches and Accepts keep the ceiling. |
| `messageNavigator`, `NavigatorMessaged`, `navSignal` | D3 | `message` with `to: navigator` records `OperatorMessageSent` by the Lead with a `Navigator` target. It joins the Navigator's watch, not the worker/Lead input queues. A Daemon-authored `OperatorMessageSent` with `navigatorReask: true` maps to the same signal, without a Lead reply or user question. `LeadHandoverRequested`, `LeadChanged`, a stopped Loop (`LoopStopped`) and escalations (`QuestionEscalated`, `ClaimHandedUp`, `LoopHandedUp`) are also signals; ordinary graph events and failed Attempts are not. `NavigatorProseQuestion` maps a detected but unfiled question to an early wake. `LeadProseCandidate` tracks a reply the preview omitted, independently of the routine digest and across a restart. It sets no deadline on its own. `LeadProseChecked` retires the candidate; a negative check that finds readable text can add a routine end using the original clock and eligibility. A Watch budgets its encoded prompt in bytes (including JSON escapes), prioritizes user questions, and commits only the exact signal revisions, questions and Lead ends on the page. Unrendered items stay owed, including through SQLite reopen and a release. The last page after release alone is the final Watch. Quint checks page coverage, remaining wakes and finality; its signal counts abstract the prompt and encoded sizes. The mapper keeps the revision of each owed signal (`constellation-replay/signals.ts`), so a page that names a revision which sent no signal, or one already covered, does not replay (ENG-1372). A Harness question told to the Navigator carries its request (`harnessRequestId`): when that request is answered or withdrawn, the signal is no longer owed, `withdrawQuestion` / `NavigatorSignalWithdrawn` in the spec, and `mapSettledQuestion` maps the `ApprovalResolved` or `ApprovalWithdrawn` that settled it, dropping it from a prepared or recovered snapshot that named it (ENG-1375). When no Watch carries it in time, or the Navigator is away, the Session machine's `approval.handToUser` records the same `ApprovalRequested` again with `forUser` (ENG-1806). It changes who is notified and no modeled state, so `scripts/replay.ts` (`modelled`) leaves out a repeated request. The detector, batching, prompt and Lead re-ask note are tested in the Daemon, not modeled. |
| `watchAt`, `watchDue`, `watchTurnsValid` | D3 | `delivery/watch.ts` and `watchTurn.ts`: a standalone Watch Turn takes a bounded page of the pending digest on a wake signal or at the ceiling. `NavigatorWatched.leadTurnIds` identifies the covered ends, and its optional `prefix` selects the exact questions and signals; legacy receipts cover all pending items. `at` proves that a routine watch did not start early. Without `at`, replay applies the pre-ENG-1276 rule. The initial standalone receipt must match the `WatchTurn` that started in the same batch; historical phase-less steer receipts need no new Turn. The short signal debounce (skipped by blocking or detected prose questions) is tested in the Daemon but abstracted from the model. |
| `prepareWatchSteer`, `settleWatchSteer`, `watchSteersValid` | D3 | `delivery/watchSteer.ts` commits `NavigatorWatched` with `phase: "prepared"` before calling the Harness; its graph revision identifies the delivery within that Constellation. The successful or `refused` receipt names `preparedRevision` and the same Navigator, working Turn and original Lead ends. Success consumes only the prepared prefix of ends, questions and signals, even if the Lead changed or the Constellation released in the meantime. A Continue invalidates the captured end even at the same timestamp. A refusal consumes nothing; the runtime waits for another Navigator Session event before trying again. Quint counts signals rather than modeling their contents and uses a separate send observation to check that a live preparation can send only once. |
| `retryId`, `WatchSteerSettled` | D3 | Startup settles an ambiguous intent with `phase: "recovered"` and never resends the old steer. It consumes only routine Lead ends and retains reply wakes, pending questions and signals. The next standalone Watch Turn that redelivers retained wake items carries the original `preparedRevision` and identifies the same delivery in its prompt with an explicit restart marker. Release ends question routing, but a still-open question from that preparation keeps the revision on the final Watch, even with no Lead Turn ends. The Harness supplies no deduplication guarantee; the replay checks receipt identity and coverage, not whether the Harness heard the original text. |
| `prepareWatchRecovery`, `WatchTurnEnded`, `WatchTurnSuperseded`, `watchRecoveryValid` | D3 | `engine/recovery.constellation.ts` marks eligible Daemon interruptions with `Turn.finalWatchInterrupted`, including ordinary, steer-recovery and final Watch Turns. The marked Turn stays Interrupted: the marker is the queued intent, not a new receipt or a Harness submission. A later ordinary Turn on that Session supersedes it, even after the Navigator released. User Stop and unmarked historical interruptions do not queue a continuation. Replay distinguishes an explicit Continue via `batch.context.commanded`. |
| `daemonReady`, `recoverWatch`, `WatchTurnStarted`, `launchWatch` | D3 | Once the Daemon is listening, normal delivery rechecks the queued Session and Turn on the owner Host. An eligible Continue keeps the same Turn ID, trigger and durable prompt; only a fresh Watch commits `NavigatorWatched`. The writer of either start hands the Turn to the same Harness launch path (`delivery/watchRecovery.ts`). A second crash after Continue but before launch can mark the Turn again. Readiness and actual Harness submission are runtime observations, not wire events: Quint separates them from the commit; replay checks identity, supersession and receipts, not whether the Harness ran. The Daemon tests check submission order and the restart preamble. |
| `FinalWatchNotified` | D3 | `notify` uses a durable command ID based on the final Turn ID, not the execution. Replay permits at most one notification across all executions of that Turn. |
| `navigatorAvailability`, `nav.away`, `witnessCatchUp`, `everyLeadTurnEventuallyWatched` | D3 | The Navigator's Dormant, Failed or Limited Session State, read from the Session machine. No Watch Turn starts while it is away, the window stays open, and its return takes one Watch Turn for whatever is pending, ended Lead Turns and routed questions together, and none when nothing is (`awayNavigatorCatchesUpInOneWakeTest`, `routedQuestionAndLeadTurnsShareOneCatchUpWakeTest`); `watchTurnsValid` is what makes that wake one. The temporal formula is typechecked, not verified, like the other two. |
| `askUser`, `userQuestionKind`, kinds `navigator_question` and `user_question` | D4 | `WorkerAsk` with `to: "user"` or the attached Lead’s `LeadAsk`: the same `NotificationQueued`, routed when it is asked, by the decider (`constellation/messages.ts`: `ask`, `routeOf`), which reads the Navigator's Session State from its context (`navigatorState`, D8) and writes the choice on the Question item as `routedTo`. The fold keeps it on `OpenQuestion.routedTo`, so the attention observer (`constellation/attention.ts`), the Watch Turn's pending questions (`store/navigatorWatch.ts`) and each Client read the log and a restart changes nothing. Under an attached, live Navigator it is `"navigator"`, kind `navigator_question`, and pending for its next Watch Turn; while it is away it is `"user"`, kind `user_question`, falls back to the user and is never pending for the Navigator (`questionRaisedWhileAwayFallsBackAndIsNotPendingTest`). Without a Navigator, and in a log older than the field, it is null and reads as `user_question`. The mapper (`notificationKind`) and the reference fold read `routedTo`: replay refuses an empty Watch Turn after a question that fell back, and the reference refuses a question whose routing does not match its Navigator. |
| `answer`, `answerEvents`, `mayAnswer`, `answerer`, `questionAuthorityValid` | D4 | `ConstellationCommand.Answer` (`constellation/messages.ts`, `answer`, `mayAnswer` and `sender`; the Navigator is admitted past the Lead-or-user check by `navigatorHandlesQuestion` in `engine/constellation.ts`, refusals are `E-AUTHORITY`): the user answers any question; the Lead a question to the Lead; the attached Navigator a question to the user it has not escalated, recorded as `OperatorMessageSent` with `by: "navigator"`. Any other session is refused, and so is a second answer. The mapper reads an `OperatorMessageSent` that names a `questionId` as `QuestionAnswered` (a Lead question answers to the Lead; `by` null, from logs older than the field, reads as the user). |
| `escalate`, `escalateEvents`, `QuestionEscalated` | D4 | `ConstellationCommand.Escalate` (`constellation/messages.ts`, `escalate`; folded onto the question in `store/constellation.ts`; a second is `E-ESCALATED`). The Navigator passes up a question to the user it will not answer: once, on an open one, by the attached Navigator only. From then on only the user may answer it. |
| `quietLead` | ENG-1310 | `packages/protocol/src/notificationPolicy.ts` uses the current Lead and Navigator and the graph's start flag. The Host snapshot includes those facts; `NavigatorAttached` and `NavigatorReleased` travel on live and replayed Host feeds behind the existing `constellation.navigator` capability. A Share receives only its session’s derived Boolean, sequenced with its session feed, with a fresh snapshot on reconnect. This is a read-only notification projection: it does not remove a request or change a Session State. |
| `routedTo` | D4 | Where an ask waits (Needs You, the Navigator's wake): a question to the Lead on the Lead; a question routed to the Navigator on it until it escalates it or is released; any other on the user. A question that fell back stays the user's when the Navigator returns. On the wire this is `OpenQuestion.routedTo`: `QuestionEscalated` and `NavigatorReleased` fold `"navigator"` to `"user"` (D8), and `waitsOnUser` is the reading the Daemon and the Clients share. Authority is wider than routing: `mayAnswer` still lets the attached Navigator answer a fallen-back question the user has not. |
| `mayAnswer(…, "approval", …)`, `approvalsAreTheUsers` | D2, D4 | A permission approval is never a session's: `approval.respond` stays a Client RPC (`session_grants` in `polaris.qnt` keeps `allow` user-only), the Navigator's tool catalog has no approval tool, and `routedTo` sends an approval to the user whatever the Navigator's state. The Constellation log records no approval, so this is an authority table checked for every session in every state, not a replayed event. |

Scenarios: `navigatorAttachesOnceAndNeverAsTheLeadTest`,
`navigatorIsReleasedAsCompletedWithTasksUnacceptedTest`, `navigatorIsReleasedWhenEveryTaskIsAcceptedTest`,
`handoverNeverMakesTheNavigatorLeadTest`, `oneWatchTurnPerWindowTest`, `onlyOneFinalWatchTurnAfterReleaseTest`,
`steerReceiptSpendsOnlyPreparedPrefixAcrossHandoverAndReleaseTest`, `steerRecoveryKeepsWorthyWakeWithoutResendingRoutineDigestTest`,
`routineSteerRecoveryDoesNotRedeliverTest`, `newWatchWaitsForDaemonReadinessTest`,
`routineWatchSurvivesRepeatedCrashBeforeLaunchTest`, `supersededWatchIsNotLaunchedAfterReadinessTest`,
`recoveryWatchReopensWithoutSpendingItsSteerReceiptAgainTest`, `finalWatchContinuesSameTurnWithoutNotifyingTwiceTest`,
`finalWatchDoesNotContinueAfterOperatorStopTest`, `replyReceiptWakesAnAlreadyEndedLeadTurnTest`,
`awayNavigatorCatchesUpInOneWakeTest`, `leadTurnsWithoutANavigatorOpenNoWindowTest`,
`questionToTheUserIsTheUsersOrTheNavigatorsTest`, `escalatedQuestionIsOnlyTheUsersTest`,
`questionToTheLeadIsNotTheNavigatorsTest`, `withoutANavigatorAQuestionToTheUserIsOnlyTheUsersTest`,
`awayNavigatorAnswersNothingAndItsQuestionWaitsTest`, `routedQuestionAloneArmsTheWindowTest`,
`questionRaisedWhileAwayFallsBackAndIsNotPendingTest`, `routedQuestionAndLeadTurnsShareOneCatchUpWakeTest`,
`releasedNavigatorAnswersNothingTest` and
`permissionApprovalIsNeverTheNavigatorsTest`; probes (`detects…`) commit malformed Navigator
events and expect the matching property to fail.

Real code today, and what dependents plug in:

- `verification/constellation.reference.testing.ts` folds the four events, answers and Lead
  `TurnEnded`s independently and throws on any sequence the model refuses; `observeFold` compares
  `Constellation.navigatorSessionId`. `referenceMayAnswer`, `referenceMayApprove`,
  `referenceRoutedTo` and `referenceOpen` are the guards for new steps.
- `verification/constellation.model.slow.test.ts` asks and answers questions through the real
  decider as the user, the Lead and the Navigator's session, against those guards, and escalates
  them (`escalateStep`). Half its runs start from the Navigator's session through
  `decideNavigatorStart`, whose Lead then plans the Tasks; every decision passes through
  `withNavigatorRelease`, and a run may end with Complete and Archive (`closeStep`, `closings`).
- `verification/constellation.navigator.slow.test.ts` runs the store, `Constellations.command` and
  `deliverWatch`: the start in one commit, questions routed by the Navigator's real Session State,
  Lead Turns that end, a Navigator that works, ends, goes Dormant or into Needs You and returns,
  routine deadlines and typed wakes (one Watch Turn or a steer for all of it, nothing while away
  or before it is due), and the one final watch once authority is released. It observes the interrupted
  Watch Turn before readiness and checks the later Harness submission after repeated restarts. Each
  commit is one trace batch, folded by the reference. `delivery/watchRecovery.serve.slow.test.ts` checks
  a real Daemon listens before it opens the Navigator's Harness.
- `verification/constellation.navigatorCap.slow.test.ts` drives more routine Turns than fit in the
  Session snapshot and folds the store's log through the reference.
- `scripts/constellation-replay/navigator.slow.test.ts` replays conforming and non-conforming
  traces of real protocol events for attachment, release, early Watch Turns and answers, as well as
  an in-flight steer across release, wake redelivery after restart, repeated startup recovery of
  regular, steer-recovery and final Watch Turns, and a late receipt into an existing Lead Turn.

Not modeled: the Navigator's ordinary Turns beyond delivery and what `message_user` shows (D5), Watch Turn folding in
the Clients, the Lead mirroring the Navigator's Harness and Model, Shares through the Navigator
(D6), the `constellation.navigator` capability that hides these events from older Clients, a
Navigator carrying an Attempt of its own Constellation, and the closing of a question when its
Attempt settles (the runtime's `liveQuestions`; the reference fold checks it).

This abstraction retains SendBack feedback but leaves out other prose, bundled git bytes, receipt output, permission
binding cryptography, notification wall-clock coalescing and the actual Harness
Turn queue. Stale is an external Connection State input, never an LLM decision.
Recovery tests capture the durable allowance, while the session spec retains the
standalone user-Continue rule. `OutboxApplied` is a ghost representation of the
owner's idempotent decision receipt, not a new public Constellation event.

The existing real Engine trace-validation command above still checks sessions,
store commits and approvals. Constellation and resource traces use:

```sh
bun packages/spec/scripts/replay-constellation.ts /tmp/constellation-traces
# A single .json file is also accepted.
```

The exported Effect Schema and JSON decoder are in
`scripts/constellation-replay/index.ts`. A trace has this shape:

```json
{
  "version": 1,
  "ownerHostId": "lead-host",
  "batches": [{
    "hostId": "lead-host",
    "events": [],
    "context": { "offlineSessionIds": [], "commanded": true },
    "outboxId": "newly-committed-receipt-id",
    "constellationId": "graph-id"
  }]
}
```

`events` contains protocol DomainEvents in committed order. Every graph must
start with `ConstellationStarted` containing an empty planning graph, not a
snapshot. Linked causes reference an earlier Attempt of the same Task.
`context` is required for each batch containing `AttemptSettled`; Connection
State and command authority cannot be inferred from graph events. Set `context.commanded` to
`true` for an explicit Continue of a stopped Watch Turn, distinct from automatic recovery. `outboxId`
represents a newly committed owner receipt, including a refusal with zero graph
events, never an RPC retry. An empty receipt batch can infer its sole graph;
use `constellationId` when multiple graphs exist.

The reader separates Constellation streams and each Host resource stream,
checking the resource's own Host rather than the Lead's Host. It maps capacity
changes, FIFO requests/grants, release, cancellation and removal. Removing a
resource with holders/waiters or granting out of order fails replay. Additional
process identity/command fields are accepted but process liveness and PID reuse
are tested by the resource service, not inferred from this abstract log.

The reserved `__workers` stream now emits the same queued/granted/canceled/released
events as ordinary resources. `workerSlotScopeCloseAndRestartReclaimTest` checks
capacity and FIFO across cancellation, scope release, and restart reclaim. Real
worker FIFO and restart tests emit named `__workers` traces for this reader.
`constellation.stats` is a read-only projection over existing logs and Usage;
its authorization, filtered sequence cuts, and absence of writes/subscriptions
are checked in `apps/daemon/src/constellation/stats/service.test.ts`. No telemetry
state is added to Quint.

Replay checks each committed batch against `safety`; generated Quint sources
are retained on failure. The reader tests exercise the JSON boundary, CLI and
malformed logs. The CLI smoke replays a four-event planning/start prefix once;
the adjacent semantic test retains the full Claim/acceptance/Gate/digest log.
This avoids compiling and replaying the same log twice inside one CI timeout.
It omits metadata prose and abstracts wire revisions; actual
command refusals, role/revision checks, Harness execution and relay idempotency
remain the engine/harness/resource model-based and integration tests. A passing
abstract simulation alone does not verify those runtime paths.

**Pause authority (V-535, V-536, V-545, V-546).** `rejectAs` refuses the Lead's or a Teammate's
SendBack without superseding the Inspection or changing the Attempt; `constellation/userPause.ts`
also checks before placement. `inspectEvents` records a finished verdict without its replacement
while paused; `resumeInspection` models its replay against the still-current Claim. `promote`,
`advance`, `checkEvents` and `stateEvents` hold Gate promotions and Loop Rounds across Pause and replay.
Worker-targeted and broadcast `OperatorMessageSent` events (including Answers) map to
`OperatorWorkerInput`, distinguishing the owner's `by: user` with no actor from a Teammate's
`by: user` with an actor. `operatorInputReady` and `remoteByUser` specify owner-side admission and
packet marking, not whether an in-flight packet has arrived before a mirror changes. The matching
runtime paths run in `constellation/delivery/userPause.test.ts`, `constellation/delivery/pauseAuthority.test.ts`
and `constellation/composition/remoteDelivery.test.ts`.

C1-E's real decider maps to `apps/daemon/src/engine/constellation.ts`; graph/store
reference tests and complete committed-log fixtures are under
`apps/daemon/src/verification/constellation*.test.ts`. The additive
`ClaimApproved`, `ClaimHandedUp` and `AttemptNudged` events advance Attempt
revisions while retaining their state. `reviewMetadataValid` checks that approval
and hand-up occur in Review, nudges occur while working, and each marker occurs
once per working interval (unblock resets nudges). Role authorization and refused commands remain real decider
tests. `constellation.defaults.get/set` persist user settings outside the graph
journal; `plan.start` snapshots omitted settings before its serialized decision.
The live producer's ephemeral `LivenessChanged` frames have no global sequence
and are outside this committed-log abstraction. Their capability gate, resume
seeding and graph-revision neutrality are covered by the real producer tests.

Continuity (`continuity.watch`, `continuity.markRead`, `continuity.saveDraft`; ADR 0082) is
outside the spec too: read positions and drafts live in their own SQL tables, never in the
event log, and take no part in deciding, committing, acknowledging, streaming, resuming or
recovering Commands. `apps/daemon/src/continuity/continuity.test.ts` covers them.

Blocking maps `WorkerBlock` to `AttemptBlocked` and a `Blocked` notification.
`blockEvents`, `unblockEvents` and `blockTransitionsValid` model live targets,
unsatisfied acceptance, Gate and transitive wait-cycle rejection, working → blocked → working, and a Turn proof on unblock. `liveBlocks`, `waits`, `reach` and `validGraph` combine live blocked Attempts' targets with inherited dependencies and parent completion edges: mutual blocks are refused by `blockEvents`, and block-closing plan edits by `planEvents`. Accepted Tasks contribute no wait edges. `planGraphValid` validates only newly introduced edges against the resulting graph, so unrelated edits and repair/cancel batches can proceed when an older graph already contains a block cycle. The runtime `constellation/waitGraph.ts` supplies both guards; `E-DEP-CYCLE` names the block edge and reports each directed cycle once, using a rotation-independent key across newly added edges. Cancel drops named targets and queues a Lead notification; an empty set continues waiting for the Lead.
The real journal commits `AttemptUnblocked` with the Session machine's next Turn;
acceptance inputs are re-derived from the durable block on startup. Empty target
sets wait for a direct Lead message addressed to that worker after the block or an undelivered answer addressed to its Attempt (Task ids resolve to Worker targets at the tool boundary). Broadcasts cannot unblock. The replay `fresh` proof checks the Worker target and journal order, including messages in the same clock tick and the reason-only answer exception. SendBack accepts blocked Attempts and unblock resets the nudge allowance. `constellation/blockCycles.test.ts`, `constellation/blocked.test.ts` and
`constellation/delivery/blocked.test.ts` cover error codes, Turn boundaries,
metadata clearing, atomic markers, SQLite restart and idempotence. The independent
reference fold and generated command model retain block metadata; trace replay
requires the local worker Turn in the same batch. Remote traces require the
worker Host's earlier Turn with the immutable delivery ID before the owner
receipt; remote delivery retains its durable receipt handshake.
`constellation/composition/remoteBlocked.test.ts` exercises separate owner and worker stores with fake Turn runners and an in-process relay: acceptance while the blocking Turn runs leaves the owner blocked; the worker Host's TurnEnded retries delivery, then acknowledgement resumes the owner exactly once without another owner event. `applyWorkerDelivery` keeps the RPC pending on Session events. `RemoteDeliveries.apply` serializes by Session and packet ID, with queue entries released after the final caller; one busy Session cannot hold a Host-wide permit. The Client forks each pending delivery under the worker Connection scope, deduplicates in-flight IDs, and replays Connection observations on worker epoch changes. Owner Connected observations and replayed relay acknowledgements flush failed sends without polling. `composition/remoteBlocked.rpc.test.ts` uses the real transfer service and Unix-socket RPC, with real SQLite and Session machine decisions: acceptance occurs during the blocking Turn, a second Session's delivery completes before TurnEnded, and exactly one owner unblock follows. `transfers/relay.slow.test.ts` also checks the automatic production Client relay while one apply RPC waits. `delivery/remoteRetry.test.ts` injects a failed send and verifies reconnect/ack wakes without an intervening graph event. `verification/constellation.waitGraph.slow.test.ts` compares generated legacy repairs and accepted-edge edits against independent reference guards. These tests use fake Turn runners and temporary Hosts, not a live Harness. The emitted trace places the worker's immutable-ID Turn before the owner acknowledgement. This does not exercise live Hosts or a live Harness.
The relay resolves the owner's live Connection when acknowledging a worker receipt and wakes its drain when an apply fiber exits. `composition/remoteOwnerReconnect.test.ts` drives the production Client relay through real transfer/RPC services: reconnect during a busy Turn acknowledges on the new owner session, commits exactly one `AttemptUnblocked`, and preserves the durable receipt. Retryable assignment failures get one immediate retry; persistent failures wait for a graph/Connection change or explicit retry. The Constellation delivery adapter constructs `RemoteDeliveryPacket` before durable schema encoding. The standalone `constellation_delivery_relay` module in `constellations.qnt` models these ephemeral transport facts separately from the durable journal. `delivery_relay_test.qnt` covers reconnect, cleanup-triggered retry and retry bounds; its safety simulation witnesses both reconnect acknowledgement and retry. The integration trace supplies the earlier worker Turn and replays against the durable Constellation model. Host provisioning and Turn runners are fake; SQLite, the Session machine, RPC and relay are real.

ADR 0131 keeps the operator-message abstraction: an amendment is conversation targeting one Attempt, expiry has no delivery receipt, and a same-Host batch places one `TurnStarted` before the unblock and individual receipts for the oldest Worker-role prefix. If that prefix excludes the eligible input, `AttemptUnblocked.queuedInputId` names the still-queued witness; the trace mapper checks the input’s destination and freshness without counting it as delivered. A replayed open Lead question has a fresh `NotificationQueued` ID and keeps its runtime question ID and original Logbook entry. `freshLeadQuestionRedeliveryTest` verifies each distinct notification is delivered once; `delivery/workerBoundary.test.ts` verifies the question and receipt identities through the real fold, SQLite and Session machine.

Blocked Attempts skip nudging; a second silent end queues `Stopped` for the Lead.

C1-L implements the delivery runner under `apps/daemon/src/constellation/delivery`,
with timers only for pending Lead-worthy updates: a 2 s burst debounce, restarted by
each new item and capped 20 s after the window opened; blocking Lead questions skip
the debounce (ENG-1011). The model abstracts this wall-clock timing. Queued IDs and `LeadNotified` commit with the Session-machine Turn;
worker approvals and questions to the user never wake the Lead. A Lead that is
Working on a Harness that can steer receives the digest as a steer into its live
Turn (`LeadNotified.steered`, committed with the machine's `turn.steer` decision
and no `TurnStarted`); otherwise the digest waits for the boundary as before. A
delivered window ends its timer, so later items coalesce afresh. The demand-driven
stall audit (`constellation/stall.ts`) runs inside the same refresh at settlement,
acceptance, handover, reconnect and Turn ends, never on its own timer: a due audit
shares the Claim window and rides `LeadNotified.audit`, once per stalled state
(`lastAudit`). Nudges, digests and audits are gated on a running graph. The one
extra wake is for a local worker slot held with no first Turn: the runner arms a
single timer for when `workerPhase` would read it stalled, re-derived from the fold
on every refresh and restart, and gone once the Turn starts or the stall is named.
`LeadHandoverRequested` persists a request without changing the Lead. A later
`LeadChanged.requestId` must match the latest uncancelled request from the current
Lead (`handoverRequestOrdered`); supersession and `LeadHandoverCancelled` invalidate
older completions. The final switch, archive and new header Turn share one commit.
An active Gate attached to the departing Lead is stopped in that batch, with
commanded settlement. The new header preserves its receipts and requests a rerun;
the next Gate Attempt has Superseded cause pointing to the stopped Attempt.
Quint scenarios cover restart, cancellation, supersession and old-Lead delivery.
A message to a Task whose latest Attempt settled, neither accepted nor canceled, is held
(`MessageHeld`, from `OperatorMessageHeld`); the commit that starts the Task's next Attempt routes it
(`MessageRouted`, from `OperatorMessageRouted`, right after `AttemptStarted`) to that Attempt's
Session, and only a `WorkerInputDelivered` from that Session delivers it, at most once. Every hold
still pending when the Task's next Attempt starts must be routed in that start's batch, so a hold
can't skip an Attempt (`heldMessagesRouted`, ENG-1145; `heldStep` keeps `witnessHeldDelivered` covered). A route is never
replaced, so a recipient whose Attempt settles still delivers it. `OperatorMessageSent` and
`OperatorMessageResolved` stay unmapped: the model doesn't track a message's text or its closing,
including the reason a canceled Task's holds close with.
`WorkerInputDelivered` records one recipient receipt (`inputDeliveredAtMostOnce`);
remote enqueue alone records no delivery. `AttemptStale`/`AttemptFresh` retain
observed intervals across restart without changing Attempt state or revision.
The replay reader maps these journal events. Real runner tests cover coalescing,
Session boundaries, nudge limits, operator authority, peer routing and recovery.

The permission ceiling is a preparation guard too: a reused (Existing) worker
Session whose permission mode is broader than the Lead's is refused with
`E-PERMISSION-CEILING` before any Attempt exists, and a new worker Session takes
the Lead's mode (`plan` ranks with `supervised`; a planning Lead's worker starts
`supervised`, `workerMode`). A worker Host gets the ceiling as
`RemotePlacementRequest.leadPermissionMode`, `plan` sent as `supervised`. It adds no committed event or graph
state, so Quint is unchanged; `composition/prepare.test.ts` covers local and
remote ceilings.

G2's Claude auto-mode preparation guard refuses unsupported model/mode combinations
before Session registration or Attempt creation; it adds no committed events or
state-machine transition. Live SDK fallback is a Harness failure through existing
Session events. These runtime capability checks are outside the abstract graph
model and covered by `harness/claude/autoMode.test.ts` and
`constellation/composition/prepare.test.ts`. Checkpoint identity encoding changes
Git ref names only, preserving journal identities and existing valid refs.

G2's Plain MCP bootstrap submits the existing `Plan.start` command with its authenticated Session as Lead. Stable Lead tool names become usable only after `ConstellationStarted`; current-role checks still run under the commit lock. No graph state or event shape is added to Quint. `mcp/tools/bootstrap.test.ts` checks start-first refusals, Plain-to-Lead promotion, worker-tool exclusion and archive revocation against the real service; composition and Harness tests cover lazy first-session activation and read-only exclusion. ACP's delivery-only context never changes normalized user prompt text.

## M3.1 language contracts

P1 exports `packages/protocol/src/languages/` and the optional Desktop
`shared/languages.ts` tables. `LanguageRpcs` is separate from `DaemonRpcs`;
no current runtime advertises the new capabilities. Host installation facts,
Client settings and execution trust are distinct. No new language events enter
the Agent Session event log or the existing Engine replay format.

External registration/annotation IDs are opaque bounded strings, while
Polaris-owned IDs remain slugs. Record schemas validate every input key without
silently stripping invalid names; environments preserve leading underscores.
Optional K2 artifact packaging survives catalog decoding and requires safe
relative manifest paths. These JSON boundary corrections add no model action,
commit/stream semantics or readiness transition; schema roundtrip/rejection tests
cover them separately from the abstract lifecycle and recovery model.

| Model action | Contract and consumer obligation |
|---|---|
| `Sync` | `LanguageSyncInput` / `LanguageSyncAck`: one contiguous context-local sequence, monotonic document versions and exact previous version; acknowledgment means queued delivery, not completed analysis. The model abstracts a single already-open document per context, with version 0 initially. T1 must additionally verify open/change/save/close and encoding/range handling. |
| `Request` / `Result` / `Cancel` | `LanguageRequestFence`, `LanguageFeatureRequest`, `languageFenceSatisfied`: authenticated Client+Host+checkout+project+provider+configuration+generation identity and exact document snapshots. Typing/cancellation makes old results unusable. The two model keys represent distinct full context identities, not just language or Workspace IDs. |
| `Restart` / `Crash` | Acquire a fresh generation; pending ephemeral requests do not survive. Restart retains document versions and accepted sequence, emits `Replaced` with the new identity/ack, and sends full unsaved snapshots after initialize. Crash clears the model's ephemeral document state for Client resynchronization. Durable resource-operation outcomes survive independently. |
| `Prepare` / `Apply` | `LanguageEditProposal`, `LanguageEditAcceptance`, `LanguageOperationStep`: preview and revalidate before applying; prepared/applied journal per operation ID. Model `Apply` is idempotent and cannot reapply a restored operation. It abstracts one resource step; X1 must extend fault coverage to partial multi-step operations. |
| `PersistDrafts` / `PersistReceipt` / `Acknowledge` | `LanguageOperationOutcome`: report applied only after persistent Client drafts and necessary Host receipts are durable. `workspace/applyEdit` uses the same acceptance path. No filesystem-wide atomicity claim. |
| `DiskEdit` / `Undo` | Guarded ownership checks against exact post-operation disk versions; intervening edits prevent restoration. Unresolved recovery is explicit. |

`bun run spec` includes the language typecheck, four scenarios and 3,000
60-step safety simulations. These are finite contract checks, not liveness,
production lifecycle, filesystem or Unicode conversion proofs.

Language trace v1 is independent of the Engine and Constellation trace formats.
`packages/spec/scripts/language-replay/index.ts` validates every event plus a
required observed Context or Operation state. Replay asserts both safety and
the observed outcome after every action. Unknown versions/tags/contexts and
missing observations fail closed. The committed fixture is explicitly
`synthetic-contract`; T1/X1 must produce `runtime` traces from real handlers,
with stable abstraction keys for authenticated full context identities.

```sh
bun packages/spec/scripts/replay-language.ts packages/spec/scripts/language-replay/contract.trace.json
bun test packages/spec/scripts/language-replay
```

The regression suite proves a stale-result observation mutant is rejected by
Quint. Existing Engine traces remain unchanged and still use
`POLARIS_TRACE_DIR` with `scripts/replay.ts`; language text must never be written
into those durable Agent Session traces. Actual consumer model-based and
fault-injection tests remain required before any capability is advertised.

## Regular-file resource operation recovery (X1)

`file-edits.qnt` models one reversible move. `Pending/Forward/Applied/Backward/Restored`
map to the private per-move journal, not the public batch outcome. `Owned` is the
exact pre-move FileVersion, `Missing` an owned absence, and `External` an
intervening version. Forward mutation requires durable intent plus owned source
and absent destination; reverse mutation requires reverse intent plus owned
destination and absent source. Crash and duplicate acceptance do not change
physical locations or reapply. Restart recovery reverses intent/applied moves,
reconciling before/after locations, and rejects any conflicting ownership.

| Model action | Runtime mapping |
| --- | --- |
| Prepare | Schema/owner/preview/draft checks; all canonical snapshots and ordered operations validated; prepared journal fsynced |
| Intent / Move / PersistApplied | `files/edits/index.ts` forward intent receipt, recheck, `moves.ts` rename + directory fsync, applied receipt |
| UndoIntent / Restore / PersistRestored | Reverse journal intent; recheck exact destination/absence; reverse rename; restored receipt |
| ExternalSource / ExternalTarget | Agent/external edit or creation in an owned absence; exact-version recovery refuses it |
| Crash / Retry | Process loss preserves disk/journal; same acceptance returns receipt without replay |
| Ack | Final durable applied outcome and verified Client durable drafts; G2 performs actual transport acknowledgment |

`bun run spec` includes four recovery scenarios and 3,000 60-step safety
simulations. `bun test apps/daemon/src/files/edits` exercises real temporary
files, overwrite chains, reverse crashes, partial failure/cancellation and
subprocess SIGKILL. `model.slow.test.ts` captures actual coordinator checkpoints,
projects source/target FileVersions and private move phase, and runs Quint replay;
a corrupted target-ownership observation must fail. The single-move abstraction
does not claim complete concurrent filesystem atomicity, full batch formal proof,
or directory/symlink recovery. X2 owns tree contracts and operations before G2
can advertise resource capabilities.

To retain and replay runtime evidence:

```sh
X1_TRACE_OUTPUT=/tmp/x1-runtime.trace.json bun test apps/daemon/src/files/edits/model.slow.test.ts
bun packages/spec/scripts/replay-file-edits.ts /tmp/x1-runtime.trace.json
```

Trace v1 requires `source: "runtime"`, bounded recognized events and observed
phase/source/target tokens. The checked-in
`scripts/file-edits-runtime.trace.json` is a real temporary-filesystem coordinator
crash/recovery fixture, not a live transport/Daemon trace. Replay checks every
observed checkpoint against safety; it cannot authenticate arbitrary supplied
trace provenance. No Apalache or formal temporal liveness proof is claimed.

## Directory resource recovery (X2)

`tree-edits.qnt` extends the independent move abstraction with a root and two
representative descendants. Root replacement and either descendant intervention
block forward/reverse moves, while durable intents reconcile after restart.
Runtime validates every entry of the bounded manifest; the two-token model is
an abstraction of that complete ownership check, not a filesystem atomicity proof.
The original `file-edits.qnt` and its fixtures remain unchanged.

`apps/daemon/src/files/edits/trees/model.slow.test.ts` records actual temporary-directory
journal phases and source/destination root/descendant identity and byte ownership.
`replay-tree-edits.ts` projects those observations to the Quint actions; a corrupt
second descendant observation must fail replay. Checked-in recovery and
intervention traces are under `scripts/tree-edits-runtime-*.json`. Replay both:

```sh
bun packages/spec/scripts/replay-tree-edits.ts packages/spec/scripts/tree-edits-runtime-recovery.json
bun packages/spec/scripts/replay-tree-edits.ts packages/spec/scripts/tree-edits-runtime-intervention.json
```

Checkpoint mapping: prepared → Prepare, forward intent → Intent, filesystem
rename → Move, applied receipt → PersistApplied, reverse intent → UndoIntent,
reverse rename → Restore, restored receipt → PersistRestored. SIGKILL/restart
adds Crash/Retry; an actual edited descendant adds ExternalDescendant. A blocked
UndoIntent leaves all owned/external tokens unchanged. Ordered-chain/crash/backup
fault matrices exercise all moves in the real coordinator; the model represents
one move with descendant ownership. Protocol format 2 and R1 integration seams
are described in `packages/protocol/src/languages/TREES.md`. Capability and actual
transport activation remain G2-owned. No Apalache, formal liveness or live Host
transport proof is claimed.

G2's dedicated `languages.tree.edit.decide` payload preserves the format-2
acceptance and durable draft group through Client/IPC schemas before serialization.
`languages.tree.operation.get/recover` retain format-2 outcomes and existing
operation/revision coordinates. Their registry gate is `languages.resources.tree-v2`
plus languages/edits/resources; it is not an advertised production capability.
These boundary declarations introduce no new journal transition in `tree-edits.qnt`.
The existing wire registers typed unavailable defaults and its temporary-socket
negative tests reject malformed raw decisions before fake handlers. Authentication,
durable receipt verification and full preview/outcome boundaries remain required
before activation; these codec tests do not prove production mutation authority.

### T1 Host language runtime mapping

The detached `apps/daemon/src/languages/runtime/` broker implements ordered
P1 document cuts and generation-bound requests. `Documents.apply` corresponds
to `languages.Sync`; `requestRaw` dispatch/result checks and `cancel` correspond
to Request/Result/Cancel. Retiring a process generation on
connection loss clears ephemeral documents and pending operations (Crash).
Process crashes, explicit restart, configuration and Trust selection changes retain document versions,
text and sequence while clearing generation-bound operations (Restart). Servers
receive retained didOpen after initialize; old-generation requests remain refused.
Slice 2's trust.inspect/change facts and restart RPCs use Host Trust CAS and the
existing ephemeral context feed, without Agent events, receipts or resume changes. Resource edits are
proposals only: T1 never applies or acknowledges durable disk changes.

`language-runtime.qnt` separately models the pure XState process lifecycle:
demand, initialize/ready, last-document grace across Clients, crash/backoff, exhausted budget,
manual restart, revocation and disconnect. The root runner includes its typecheck,
lifecycle scenarios and 3,000 60-step safety simulations with the existing seed and
CLI overrides. The model abstracts a single process; bounded automatic retries
retain drafts and publish a Replaced fact mapped to Restart, fencing old requests.
Three crashes within two minutes exhaust the budget; Window(n) records expiration
of older crashes without polling. Manual restart clears it. Stopped(crash-budget)
includes a bounded stderr tail; these facts do not change the durable Agent stream.
Automatic configuration changes use Change, which preserves the crash count and
cannot leave failed; Restart is the explicit user reset. Host wire
generations are monotonic across contexts, while the P1 abstraction uses a
context-local generation ordinal. Opaque Client/checkout/project/config/provider
identities map to stable model context keys; draft text is absent from traces.

`language-logs.qnt` models the separate, live-only `languages.log.watch` feed.
Each authenticated Client/checkout/provider context generation owns a bounded
ring and bounded subscriber queue. Subscribe atomically captures backlog before
live lines; overflow drops the subscriber. Retirement (crash, restart, Trust or
configuration change, disconnect) erases the ring and ends the generation's feed.
There are no durable events, receipts, resume cursors or polling. The model scales
the bounds to two retained lines and three queued lines to exercise overflow in
finite traces. Production bounds are 2,000 lines/512 KiB of encoded lines, 8 KiB of text per line,
16 subscribers and 256 events/2 MiB per subscriber; the runtime tests exercise
these exact bounds, atomic backlog/live order, isolation and cancellation.
Formatting uses existing Request/Result/Cancel version fencing in `languages.qnt`;
`languages.format` returns edits and never writes disk. Runtime and real TS RPC
tests cover snapshot/version/generation checks, capability gating, crash restart
and the absence of log text or formatting events in the EventStore.

`packages/spec/scripts/language-runtime/replay.slow.test.ts` runs actual bounded stdio
server processes and observes broker lifecycle transitions plus actual ordered
acknowledgments, fenced results and reset snapshots. It writes
`/tmp/m31-t1-lifecycle.trace.json` and `/tmp/m31-t1-language.trace.json`; the former
replays against the dedicated model and rejects an intentionally false Ready
observation, the latter uses the existing P1 replay. The runtime test suite adds
Unicode, two Clients/Worktrees, stale requests, cancellation, malformed input,
crash limits, trust revocation and actual child cleanup. These finite models and
fake servers do not prove liveness, production provider behavior, remote transport,
authenticated G2 composition, artifact readiness or Desktop budgets.

```sh
bun test apps/daemon/src/languages/runtime apps/daemon/src/languages/transport packages/spec/scripts/language-runtime
bun packages/spec/scripts/replay-language.ts /tmp/m31-t1-language.trace.json
bun run spec
```

Parent Tasks add `children`, `descendants`, `lineage`, `effectiveDeps`, `acceptance`, `taskStates` and rolled-up
`accepted` to `constellations.qnt`. The final batch is validated after cancellation
closure; containers cannot start Attempts. `constellation.parents.test.ts` covers
every parent error code, Edit moves, recursive cancellation, rollups, tree status
and Gate promotion. Effective dependencies include every ancestor's prerequisites
for validation, readiness, named retries, Gate promotion and worker dependency Claims;
unmet prerequisites keep inactive parents waiting, including after an Edit.
`constellation.model.slow.test.ts` exercises nested parents, inherited readiness and
parent dependency Edits while comparing independent guards, projections and fold; emitted
traces include parent declarations for replay. The finite closure uses TASKS as
a depth bound; the runtime has no configured nesting limit.

Review-gap regressions: `constellation/composition/busy.test.ts` covers queued same-Session
SendBack, production Daemon restart before Initial/retry startup with a prior interrupted
Turn and an acquired slot, blocked local/remote startup without an empty receipt,
and assignment revalidation at the boundary. `verification/constellation.reclaim.slow.test.ts`
checks changed-head Claims, approval reset and stale revision Accept. Remote relay
tests transfer a revised review head after the owner mirror arrives while refusing
unchanged heads and concurrent pending Claims. Independent
command-model runs include changed-head re-Claims; real-log trace tests reject first
Turns outside working and acceptance of an older Claim. `status.test.ts` checks
full proposal brief, deps, area and criteria in the outline, Lead digest and additive
`ConstellationResult.proposals` JSON. AttemptState remains `rejected` internally;
Lead copy says “sent back”.

`verification/sessionInput.model.slow.test.ts` compares the real Engine’s startup-related FIFO with independent arrival order minus canceled requests, including late prompts after earlier queue entries commit and steering the old Turn. `sessionInput.failure.slow.test.ts` verifies SQLite restart before/after the failure marker and replacing the failed setup card without restoring the fence. `composition/inputQueue.test.ts` covers actual user SendTurn and Retry after both command and resulting-fingerprint failures; `engine/sessionBoundary.test.ts` verifies Session-scoped wakes and unchanged Client feed contents.

Autonomous starts participate in `HARNESS_EVENTS` as `HTurnStarted`, from Idle or Limited with no Turn in flight. The session view records autonomous origin; SendTurn while that Turn is Working commits an empty batch and steers the existing run. Engine race tests cover both native-start/user-command commit orders and native-to-recorded Turn correlation. Background inactivity expiry uses the existing Idle → Dormant lifecycle, with timer activity and reason checked in Engine tests.

An accepted SendTurn may outlive its autonomous target. `HUserTurnStarted` models the supervisor delivering that input through the existing `turn.send` transition after the target ends; its abstract `UserTurnStarted` has user origin even though its event is recorded by the Daemon. Replay uses the existing abstract event `autonomous: false` field to distinguish this from `HTurnStarted`. Deferred prompts use an arrival-order lane and wait behind working user Turns; only preparation and submission hold the reactor lock. The TurnEnded subscription is acquired after preparation and filters before buffering, then checks the folded status to avoid missing an end. Interrupt can run during this wait. Engine tests keep user Turns open asynchronously and exceed subscriber capacity with unrelated traffic.

The `turn.deliver` engine signal decides deferred input through the Session machine and preserves its effects. A working Turn emits a `waitForTurn` effect for the lane to run outside the reactor lock. Empty-lane retirement and removal happen synchronously; late finalizers cannot remove replacement lanes. Archive, missing Session/closed feed and Harness exit wake waits and refuse remaining queued input. Engine tests cover exit/archive with real SQLite, and inject a missing record and closed feed for deletion because the current protocol has no Session-delete command. If `turn.deliver` refuses deferred input, the original Turn records a UserMessage and Error with the machine's refusal reason. These items reach live streams and replay without starting a Turn or changing Session State. `HInputRefused` models these Daemon-recorded items after a Turn ends or its Harness stops; replay uses the abstract `inputRefused` field for their reserved item IDs; the archive-refusal scenario covers this mapping. A Steer the Harness refuses after the machine accepted it (ENG-797: Codex during `/compact` before its `turn/started`, a compact or review Turn, or after `turn/completed` before `TurnEnded` folds; Claude Code with no Turn left or one being interrupted) is recorded the same way: the Steer reactor commits the user's text as a `refused:` UserMessage and a `refusal:` Error on the Turn it targeted, unless the driver's `HarnessError` says it `recorded` them (Claude's input preparation). The Steer's decision and acknowledgement are unchanged (it still commits nothing), so `HInputRefused` covers it with no model change; `harness/codex/steerRefused.test.ts` and `engine/Engine.steer.test.ts` check it. The Claude preparation tests fail a steer attachment read through both entry points. When the original result has arrived and nothing else is pending, this closes the stranded Turn. Before that result, the driver records refusal items and keeps the foreground Turn running; a later accepted steer and result complete it normally. Background silence expires after eight hours by default; event activity updates one monotonic timestamp rather than replacing the sleeping fiber.

### Blocked worker admission

`worker-admission.qnt` models capacity-one blocked waits separately from the durable graph: a retained assignment/binding owns replaceable FIFO admission. A blocked worker releases only after foreground work, live background tasks and the reporting continuation end. Empty background membership alone cannot release admission: Claude may start its native reporting Turn later. Any completed TurnEnded with no live tasks or Subagents clears reporting, including an inline report in a user Turn. Harness failure, Dormancy or restart clears that native continuation reservation. Existing idle unclaimed working Attempts retain admission.

ADR 0130 adds a Limited hold without a dependency block or settlement (`limit`). A quiescent worker releases admission (`releaseLimited`); a known reset (`resetDue`) joins the Host FIFO without taking a handoff permit. `applyReset` checks handoff capacity and the owner after admission and the input gate. If capacity filled while queued, `yieldResetAdmission` releases a quiescent worker slot before waiting again (`resetYieldsHostSlotWhenHandoffsFillTest`). `stopWhileResetIsQueuedTest` covers Review Stop retiring that admission. A Paused Constellation withdraws an automatic Continue still waiting on admission, releasing a quiescent slot, and bars an automatic Continue at commit (`canReset`, `pauseWhileResetIsQueuedTest`, `pauseReleasesResetAdmissionTest`, `pausedCoordinatorCannotUseOptInTest`). `drainResetHandoffs` abstracts capacity becoming available after a completed handoff or at its deadline, when the Continue's Turn also fails (ENG-1364) and an ordinary Turn end frees the slot. Clock deadlines, backoff and durable receipt budget, the numeric Host handoff cap, provider readings and local/remote admission restoration are outside this model; `constellation/liveness/resumePolicy.test.ts` covers scheduling, the local handoff deadline and reserved receipt namespaces with the Engine, SQLite and a fake Harness, and `resume.test.ts` checks both queue orderings: waiting for the Host cap never reserves a worker slot, and workers waiting on the Host FIFO do not delay Lead handoffs. A Limited event can carry the evidence time for an inferred Claude five-hour-only hold. `constellation/liveness/quota.test.ts` checks that metadata at preflight across a SQLite reopen; `startupQuota.test.ts` exercises the same decision at explicit startup, including a weekly limit arriving before commit. `startupQuotaSlot.test.ts` covers release and FIFO reacquisition for a New worker blocked by quota before readiness or at the first-Turn commit. These checks do not change the modeled Session transitions or schedule a Continue.

`quota-ownership.qnt` distinguishes `AttemptStamp(id)`, `Standalone` (explicit null) and `MissingStamp` on the stopped Turn. They map to `Turn.workerAttemptId`, not to the Session's latest role, local graph or mirror history. Fresh Turns get the current Attempt or explicit null at commit; Continue keeps the same stamp, even when absent. `resetEligible` needs the same current, eligible worker registration for an Attempt. A standalone Turn needs an eligible Lead/Navigator seat or the user's Resume at reset opt-in, and must still have no live worker assignment at commit. An assignment already recorded without a controller also bars the timer. An unstamped Turn can only Continue manually: restart, opt-in, a coordinator role and a subsequent limit cannot assign it an owner.

`nativeStartEvents` in the core and `nativeStart` in the admission model use `adoptsFromLimit` before starting a fresh Turn. The core stream walk exercises a standalone Session; the admission model varies the committed stamp independently of live capacity. `pendingBackgroundReportKeepsSlotAtLimitTest` adopts with the exact Attempt's held slot. `nativeWithoutSlotIsStoppedBeforeAdoptionTest`, `reviewStopRejectsLateNativeAndResetTest`, `reviewStopInvalidatesEvenAnUnreleasedPinTest`, `replacementHoldingCapacityCannotAdoptOrResumeTest` and `unstampedWithoutAssignmentStaysHeldTest` interrupt the emitting Harness instead: no new Turn, no FIFO request, and the hold stays in place. `legacyTurnCanOnlyContinueManuallyTest` reopens an unstamped Turn manually and checks that its next limit is still held.

`reportNative` records the pin the emitting Harness actually took; `commitReportedNative` checks it against the live assignment at commit. `newAssignmentBeforeRegistrationBarsStandaloneWorkTest` races an opted-in standalone report and reset with assignment before registration. `newHeldSlotCannotBeBorrowedByAnEarlierReportTest` gives the new Attempt a held slot before the earlier report commits: the report is still interrupted and the reset stays barred. A later report that pins that exact slot can start a fresh Turn stamped for the new Attempt. Neither report rewrites the interrupted Turn’s owner.

Direct SendTurn/Continue/Retry/SendFeedback/RunShellCommand/CompactSession and deferred accepted user prompts also reacquire and pin admission before execution. Admission waits occur before the Session input queue or startup boundary, leaving Steer available. Startup acquires admission before its boundary and publishes its receipt to unblock pre-brief input. Acceptance and fresh Lead input pin reacquired admission through the existing atomic unblock/Turn commit; a queued delivery remains durable while another worker runs. Remote unblock waits for controller registration across restart. Stop or SendBack retires a queued input without an acknowledgement or successful receipt; commit-time validation rejects stale input. Remote release checks the assignment identity (Attempt, Constellation, owner Host and Session). Remote worker receipts retain their command-ID deduplication; the owner still commits its unblock marker only after acknowledgement. No new wire event or Session-machine transition is introduced. Generic `ResourceLeaseQueued`, `ResourceLeased`, `ResourceReleased` and cancellation remain covered by the Constellation FIFO/capacity replay validator.

Mapping: `engine/{dispatch,supervisor.turns}.ts`, `constellation/composition/workers.ts`, `resources/workerAdmission.ts`, `constellation/working.ts`, `transfers/remoteWorking.ts`, and `delivery/{index,local,turns}.ts`; `delivery/admission.test.ts` runs real HostResources and Session/graph SQLite commits at capacity one, including the background reporting gap and restart. `transfers/remoteWorking.test.ts` checks mirror release and retained MCP tokens. The admission spec checks include Lead/acceptance resume, direct and deferred user input, inline reporting, controller registration, Stop/SendBack while queued, and mutants for holding the input gate during admission, acknowledging canceled input, executing without admission and releasing during reporting. `resources/startupAdmission.test.ts` checks that a pre-brief prompt on a released worker waits behind busy capacity, then follows the brief. `resources/userAdmission.test.ts` uses the real Engine and HostResources with a fake Harness to exercise direct commands and deferred delivery. Simulation checks finite safety, not unbounded liveness or live remote Harness scheduling.

Failed acquisition, startup or recovery retires the controller before cleanup. While the assignment is active, its closed registration remains until a replacement controller mounts, so durable assignment facts cannot strand later user or Lead inputs in a registration wait. `resources/startupFailure.test.ts` checks real Engine command rejection; `delivery/startupFailure.test.ts` checks that failed-worker inputs return while other Sessions receive their messages. The admission spec's `startupFailed` and `refuseFailedInput` keep the durable assignment active while refusing execution and letting the next worker acquire capacity.

Guard-only startup abandonment uses the internal `composition/startupAbandoned.ts` error and preserves the healthy controller and binding. Local and remote admission controllers release quiescent abandoned startup capacity and let later input reacquire through the FIFO; a pinned input or background reporting reservation keeps its slot. `worker-admission.qnt` distinguishes `startupAbandoned` from real `startupFailed`, covering release/reacquisition and a pinned input.

A closed admission fence lasts only while a durable assignment remains active. Input discards a stale closed fence when no local/remote assignment remains; scope finalization and terminal assignment cancellation also remove it. `resources/failedAssignmentEnded.test.ts` uses real Engine commands after Stop/Archive; `transfers/remoteFailedAssignmentEnded.test.ts` checks terminal mirrors; `resources/closedAdmission.test.ts` checks lazy cleanup, finalization and cancellation. The admission model permits ordinary Session input after `assignmentEnded` even while another worker owns capacity.

## Language connection identity (A0)

`language-identity.qnt` models first-hello immutability (including absent proof),
connection revocation, isolation and replacement epochs independently of the
existing Agent resume and language document ordering models. `Hello` identities
are abstract public Host-bound IDs: this finite model does not prove cryptography,
credential persistence, transport security or production handler authorization.
Its two scenarios and 60-step simulation run in `bun run spec`.

The actual fake Unix-socket test in
`apps/daemon/src/transport/languageIdentity.test.ts` emits only public identities
and connection keys, validates every observation with
`scripts/language-replay/identity.ts`, and rejects a switched-identity observation
mutant. Set `A0_TRACE_OUTPUT` to an owned temporary path to retain that runtime
trace. Proof bytes, context text and original resource bytes are absent. Scoped
Client cancellation/feed/Blob tests are separate in `connection.test.ts`; they
preserve the existing Connection State machine and Agent resume semantics.
Central parser redaction and actual live ServerClient revocation are G2-owned
integration obligations before any Main proof composition or capability release.

## Pairings and Grants (ENG-398)

`extensions.qnt` models Extensions (CONTEXT.md: Extension, Pairing, Grant; ADR 0075,
0078): `pair` and `revoke` (`extensions.pair` / `extensions.revoke`), `hello` scoping a
connection to its first role (Client or Extension), `call` passing every other request
through the Grant gate, and `close`. Revoking a Pairing closes its live connections.
`safety`: a live connection never acts as a revoked Pairing (`revokedHaveNoConnections`),
a refusal names a Grant the Pairing lacks and what is kept for Clients names none
(`refusalsNameAMissingGrant`), and a token-less connection is never refused
(`clientsKeepFullPower`). `GRANTS` includes `comment` (ADR 0113). Nine scenarios and a 40-step simulation with three witnesses run
in `bun run spec`.

| Spec | Code |
|---|---|
| `Pairing`, `pair`, `revoke` | `apps/daemon/src/extensions/pairings.ts` (`Pairings`: SQLite, the token's SHA-256 only) and the `extensions.*` handlers in `transport/handlers.ts` |
| `hello`, `scoped`, `beginHello`, `finishHello`, `requireToken` | `extensions/connection.ts` `scopeConnection`, called by `hello` (`transport/handlers.ts`); the `ConnectionPairing` annotation and private admission state (`extensions/admission.ts`). `requireToken(c)` is a gateway connection (`gateway/`, ENG-399): `transport/server.ts` serves it with `tokenRequired`, which the gate reads per connection |
| `negotiated`, `refuseVersion` | `Admission.protocolReady` and the gateway Grant gate: authenticating a token does not authorize RPCs until `hello` accepts a protocol range; a later valid hello can retry. `gateway/gateway.slow.test.ts` exercises refusal, a blocked granted RPC, and retry. |
| `decide`, `call` | `packages/protocol/src/grants.ts` `decideAccess` over `RPC_GRANTS` / `COMMAND_GRANTS`, applied by `grantGate` (`extensions/connection.ts`) on `ServerRpcs` |
| `mode`, `setMode`, `callTurn` | `decideTurnAccess` in the Engine decider, inside `EventStore.commit`; `Engine.grants.test.ts` covers all four turn commands in all modes and a mode change while a request waits |
| `revoke` closing connections, `close` | `ExtensionConnections` (`extensions/connection.ts`), bound in `transport/server.ts` to each connection's transport |

The gate's mapping is exhaustive by type (a new RPC or Command without an entry fails
typecheck); the spec takes "what a request needs" as an input. A `StartSession` whose
mode is neither `supervised` nor `plan` needs `start` and then `approve` (the session would
approve for itself): in the spec that is two `call`s. `SendTurn`, `Steer`, `Continue` and
`Retry` need `turn` plus `approve` in any existing Session that approves for itself
(`callTurn`; `asksForEverything` is `supervised` or `plan`, ENG-466). The mode
is read at the commit decision, never cached at RPC admission. The spec abstracts one
existing Session; the Engine tests bind this rule to each command and durable refusals. `hello` checks the token again once the
connection is bound, so a `revoke` between the check and the binding either fails the
`hello` or closes the connection (`extensions/connection.test.ts`). Tokens, hashes and the
SQLite file are not modelled: `extensions/pairings.test.ts` covers them, and
`extensions.model.slow.test.ts` (above) checks the store and the gate against the reference.
`extensions.connections.model.slow.test.ts` additionally runs random hello/call/revoke/close
sequences over real sockets and checks every observation against the independent trace
reference. `extensions.security.test.ts` covers missing/invalid tokens, fixed roles and
subscription shutdown; `gateway/gateway.slow.test.ts` covers the same over the WebSocket gateway, where every connection is `requireToken`. `extensions/connection.test.ts` controls pending authentication,
concurrent hellos and cancellation at both revocation boundaries. Revocation's persistence
and transport teardown are uninterruptible; a rejected hello permanently removes authority.
`beginHello`/`finishHello` model the token-check yield and revoke interleaving; mandatory-token
transports use `requireToken`. A socket's token-less pre-hello requests remain trusted.

Trace validation: `apps/daemon/src/transport/extensions.test.ts` drives a real Daemon
over a socket (token-less Client, two Extensions, bad tokens, revocation) and records
every observation; it replays them through `scripts/extensions-replay/index.ts` and
rejects a mutant. `scripts/extensions-replay/runtime.trace.json` is that trace, kept;
`scripts/extensions-replay/replay.slow.test.ts` replays it and a mutant through the Quint spec.

```sh
cd apps/daemon && EXTENSIONS_TRACE_OUTPUT=/tmp/extensions.trace.json bun test src/transport/extensions.test.ts
bun packages/spec/scripts/replay-extensions.ts /tmp/extensions.trace.json
```

## Web App access (ENG-1703)

`web-app-access.qnt` models one Host bound to one person on a pinned Account Server
(ADR 0148; `packages/protocol/src/webAppAccess.ts`). Time is in seconds. A key represents
one Noise key and relay address; one connection can be open per key. The model uses three
browser keys and a limit of two linked browsers to exercise the real limit of 16.

| Spec | Daemon (`apps/daemon/src/linkedDevices/webApp/`) and contract |
|---|---|
| `enable`, `disable`, `bound` | `index.ts` starts and stops the binding, verifier and long-poll. `store.ts` `bind` persists the Account. Changing Accounts is a disable followed by an enable. Disable clears active browsers, sessions, passkey announcements and the passkey snapshot without blocking those browsers. Browser arrivals survive until acknowledged. Earlier explicit unlinks and idle deadlines survive on the Host, even across a change of Account. |
| `register`, `issue`, `revoke`, `issued` | The Account Server side (`apps/accounts/README.md`, Web App). Registration records the ceremony time; renewal does not move it. Revocation stops issuance but does not erase signed statements. A replay can open the Host only until `exp`, at most 15 minutes after revocation. |
| `connect`, `refresh`, `refusal` | `index.ts` `admit` and `refresh` call `statement.ts` `StatementVerifier.verify`. The person and key must match, `exp` must be strictly in the future and `amr` must include `passkey`. `webAppPasskeyStale` rejects `auth_time` more than 30 days old or more than 30 seconds ahead, even on a fresh statement. `browsers.ts` `renew` requires a later expiry on the open connection. |
| `devices`, `sessions`, `unlink`, `tick` | `browsers.ts` `commit`, `renew`, `unlink` and `sweep`; `store.ts` `admit`, `unlink` and `expire`. The statement deadline closes a connection. Explicit unlink or 14 days since the last admission or renewal drops the active device and frees a slot without acknowledging the arrival. |
| `unlinked`, `expiredAt` | `store.ts` `admit` checks `web_app_tombstones` by Noise key. Explicit unlink sets `blocked` permanently on this Host (`unlinked`). Idle expiry instead records `idle_cutoff`: the last activity time plus 14 days, not the time the sweep ran. A passkey `auth_time` at or before that deadline is refused (`passkey-stale`), even on a new statement. A later ceremony allows readmission as a new browser with a new announcement. |
| `feed`, `pending`, `acknowledge` | `index.ts` applies `WebAppHostFeed` while enabled. `store.ts` `updatePasskeys` compares passkey IDs against the previous snapshot, initially empty. Each addition and removal gets a distinct announcement, as does a browser's first admission. `index.ts` `watch` exposes `store.pending`; `acknowledge` refuses a Web App browser. |

`safety` checks the statement at admission or renewal, live connection deadlines, the
revocation bound and device limit. It checks permanent blocks and idle deadlines against the
Host's removal history, including while the route is off. It reconstructs required announcements from
consecutive feed snapshots and the history of first admissions, accounting for acknowledgements by other
Clients. Arrival sequence numbers and passkey feed revisions stand in for real announcement IDs. The model leaves out JWT decoding, signature and JWKS handling, relay
routing, storage across restarts, notification delivery and display order.

`bun run spec` runs `web_app_access_test`, simulates `web_app_access` and checks a scenario
and a `safety` violation for each `web_app_access_*_mutant`: accepting the wrong `key`,
missing `passkey`, a `stale` ceremony or a statement at `expiry`; ignoring `unlink` or
waiting past the `idle` cutoff; forgetting key history on `rebind`, allowing a `ceremony`
at the idle deadline, blocking active keys on `disable` or making idle expiry a permanent
`tombstone`; skipping the `initial` passkeys or a `removal`; and letting
a browser `ack` an announcement. The corresponding model-based test against the Daemon is
`apps/daemon/src/linkedDevices/webApp/model.tear.ts`. This model does not change
`polaris.qnt` or the semantics of Commands, commits, streams or resume.

## Shares and Comments (ENG-941)

`shares.qnt` models Shared Sessions (CONTEXT.md: Sharing; ADR 0112, 0113) as the protocol
states them. The Daemon serves Shares (`apps/daemon/src/shares/`) and Comments, so this
section maps the model to the contract in `packages/protocol` and to the Daemon's code.
People, sessions, Shares
and Comments are small integers and time is a counter: session 0 stands alone, session 1
leads a Constellation and session 2 is its Worker.

| Spec | Contract |
|---|---|
| `Share`, `Target`, `grantOf` | `shares.ts` `Share`, `ShareTarget` (`Session` or `Constellation`), `SHARE_ROLE_GRANTS` (a Contributor holds every Grant, a Commenter `read` and `comment`) |
| `createShare`, `renewShare`, `revokeShare` | `shares.create`, `shares.renew`, `shares.revoke` (`shares/service.ts`). The person is pinned when the Share is created (`personId`) and never changes. A Worker's session is refused as a target (`ShareRefused`: `worker`); a lifetime past `MAX_LIFETIME` is refused (`shareExpiry`, `SHARE_MAX_LIFETIME_MS`); a revoked Share is not renewed (`ended`) |
| `setRole` | `shares.setRole`, the owner's alone (`shares/live.ts` `setRole`): a live Share's role and Grant change in place, logged `Granted`; the same role changes nothing, an ended Share is refused (`ended`). It ends the person's connections, whose Client connects again with the role it has now |
| `queueTurn`, `startQueued`, `queued` | A Teammate's `SendTurn` or `SendFeedback` with a Turn in flight, and its check as it starts (`engine/queueAccess.ts`), only as far as a Share decides it; the queue itself is `turn-queue.qnt`'s. The check reads the live Shares inside the commit that starts the Turn, and a command already past the gate is decided again there (`teammateAtCommit`), so no role change falls between the two. `startedBarred` is a ghost: whose Turn started when they could no longer send one |
| `live`, `covers`, `covering`, `decide`, `call` | `isShareLive`, and `shareGrants.ts` `shareCovers` and `decideShareAccess` over `SHARE_RPCS` / `SHARE_COMMANDS`: `NotShared` when no live Share of the person covers what the request touches, `NotGranted` when one covers it and none holds the Grant. The Daemon applies it in `shares/gate.ts` (`decideTeammate`), resolving what a request touches in `shares/targets.ts`, over the person's live Shares that list the connection's device (the model has one device per person, so it does not tell them apart). A `git.diff` must also name real Turns of the covered session (`diffTurnsOf`). What its answer leaves out of a checkout another session shared (ADR 0153) is not modelled. The allowlist is by role (`holds`): a Commenter's Share holds `read` and `comment` (subscribe, diff, presence, the Comment Commands); a Contributor's also `turn` (`SendTurn`, `Steer`, `RecallSteer`, `Interrupt`, `Continue`, `Retry`, `SendFeedback`), `approve` (`RespondToApproval`) and `contributor`, the need of what no Grant names (`SetModel`, `SetPermissionMode`, `RenameSession`, `AcceptTurns`), refused to a Commenter as `NotShared` |
| `hello`, `refresh`, `statements`, `admitted` | `hello`'s `accountStatement` and `account.refreshStatement` (`StatementRejected`); `vouched` stands for the statement verifying against the pinned issuer's keys (`shares/statement.ts`), naming the Share's person and binding this device (`shares/devices.ts`, `Shares.present`), and being valid now: not before `nbf`, not past `exp`, within the Host's clock-skew allowance. A statement lives `STATEMENT_LIFETIME_S`; the Host closes a connection whose statement lapsed, or whose person has no live Share left |
| `tick` | The Host's clock: a Share expires (`Expired` in the share log) and a statement lapses (`shares/live.ts` `settle`, one timer while a Share is live) |
| `addComment`, `editComment`, `setResolved` | `AddComment`, `EditComment`, `ResolveComment` / `ReopenComment` and their events `CommentAdded`, `CommentEdited`, `CommentResolved`, `CommentReopened` (`comments.ts`). All need the `comment` Grant (`COMMAND_GRANTS`, `SHARE_COMMANDS`); only its author edits a Comment, until it is sent. The model's comment `id` stands for a session and a Comment id together: `AddComment` refuses an id its own session has and says nothing of another's (V-424), so two sessions using one id are two `id`s here; `mayResolveComment` is the author, the owner or a Contributor. An agent's Comment commands, recorded as the `AgentSession` Actor (ENG-1638), are not modelled: the people here are the owner and Teammates. Daemon: `engine/comments.ts` decides them, `store/comments.ts` folds them, the `comments` table keeps them |
| `sendFeedback`, `Turn.carried`, `Comment.sentIn` | `SendFeedback.commentIds`, `Turn.commentIds` and `Comment.sentInTurnId`: one Turn whose Actor is the sender, needing `turn` from a Teammate. Unknown IDs, another session's and already sent ones are refused, the first two with the same words. Daemon: `engine/review.ts` `sendFeedback` with `carriedComments`; the fold of `TurnStarted` sets `sentInTurnId` |
| `requestApproval`, `needsYou`, `covered`, `muted`, `pushed` | An `ApprovalRequested` and the pushes it causes (`push/notifier.ts`): the owner's Linked Devices (held while the owner is at a Desktop App, `push/hold.ts`, which the model leaves out) and, at once, each Contributor's devices that a live Share listing them covers with `approve` (`shares/notifications.ts` `teammatesFor`, registered over the Teammate's own connection with `devices.registerPush`), less everyone who muted the session (`isMuted`). `pushed` is a ghost: who the last Needs You went to, cleared by every other step |
| `acceptTurns`, `reverted` | `AcceptTurns` from a Teammate: `contributor`, and only with `revertLaterTurns` false. A revert restores and deletes files in the owner's work tree, so a Teammate's is refused with `NotGranted` whatever its role (`shareGrants.ts` `teammateCommandRefusal`, applied in `engine/decider.ts` `decide` before anything is committed or written; the model's `NotGranted("owner")`). `reverted` is a ghost: who reverted later Turns. Tested on the real gate and Engine by `apps/daemon/src/shares/acceptRevert.slow.test.ts` |
| `respond` | `RespondToApproval` from any Actor: `approve` from a Teammate (`SHARE_COMMANDS`), the first answer wins (`polaris.qnt`'s `approvalsCloseOnce`; a later one is rejected "already resolved"), and `ApprovalResolved.actor` names who gave it (`withActor` in `engine/decider.ts`; `resolvedBy` is a Teammate's name). `remember` stands for an `Allow` that outlives the request (`remember`, `dataScope`): refused to a Teammate (`engine/session.approvals.ts`) |
| `mute`, `Mute`, `gatedOn` | `shares.mute` (`shares/rpc.ts`, `ShareNotifications.setMuted`, the `share_mutes` table): each person's own, the owner's included; a Teammate's needs a Share that lets them read the target. A Constellation's gate is decided through its Lead's session |
| `OWNER` | Any Actor that is not a `Teammate`: the owner's own Clients, never gated by a Share |

`safety`: an allowed Teammate request touched the target of a live Share that held its Grant
(`teammatesStayInShare`, the Share-scoped admission); a Teammate's connection has an unexpired
statement and a live Share for its person (`connectionsAreVouched`); no Share targets a Worker
or outlasts the maximum (`sharesAreBounded`); a Comment keeps its author whoever edits, resolves
or sends it (`commentsKeepAuthor`); and a Comment is carried by at most one Turn, of its own
session, and says which (`sentWithOneTurn`); only the owner's `Allow` outlives its request (`onlyTheOwnerRemembers`);
and a Needs You reaches only the owner and Contributors, never someone who muted its session
(`needsYouStaysInShare`); and only the owner reverts later Turns (`onlyTheOwnerReverts`); and no queued Turn starts once its sender's Share ended or lost `turn` (`queuedTurnsAreChecked`). Twelve scenarios and a 40-step simulation with seven witnesses (a request
outside the target, a missing Grant, a Comment sent by someone other than its author, a
Teammate's Turn, a Teammate's answer, a Teammate's Needs You, a queued Turn whose sender lost
access) run in `bun run spec`, with six mutants that must each violate `safety`:

| Mutant | The bug | What breaks |
|---|---|---|
| `shares_unscoped_mutant` | The gate ignores the Share's target | A Share of one session admits a request on another |
| `shares_resend_mutant` | `SendFeedback` carries a Comment an earlier Turn already carried | Two Turns carry one Comment |
| `shares_remember_mutant` | A Teammate's `Allow` is remembered | An Allow outlives its request on the owner's Host, given by a Teammate |
| `shares_commenters_mutant` | Needs You ignores the Grant | A Commenter's devices are asked what they cannot answer |
| `shares_revert_mutant` | `AcceptTurns` is decided by role alone | A Contributor's revert writes files in the owner's work tree |
| `shares_stale_role_mutant` | A queued Turn starts on the access its sender had as they sent it | A Contributor made a Commenter still runs the Turn they queued |

A Comment action changes only `comments`: no Turn starts and no Session State changes, so
`polaris.qnt` is unchanged. Neither is `CommentOutdated`, the Host's mark that a later Turn
changed a line Comment's lines: it changes no author, Turn or sent mark, so it is not modelled. The Turn `SendFeedback` starts is `polaris.qnt`'s `turn.send`,
decided where `SendTurn` is; in a session that approves for itself it also needs `approve`
(`decideTurnAccess`, `extensions.qnt`'s `callTurn`). The `comment` Grant joins `GRANTS` in
`extensions.qnt`: a Pairing may hold it too.

**Left out, on purpose.** The share log, presence, the issuer's JWKS and the relay's routing
are not modelled; `vouched` abstracts the statement's signature, device binding and expiry
check. What a request touches is an input: the Host resolves a payload to its session and
Constellation. One connection per person. RPCs and Commands off the Teammate allowlist
(`NotShared` whatever they touch: Share management, archiving, terminals, file writes and every
Host-wide call) are a table lookup, covered by `shares.test.ts`. A Contributor's Constellation
Lead actions are calls on the Lead's session by Grant (`leadActionsAreAContributorsTest`):
`start` for `constellation.dispatch` and `worker.start`, `approve` for `review`, `turn` for
`answer` and `message`; planning and the Constellation's lifecycle (`constellation.plan`,
`set_state`) stay off the allowlist. They reach the Constellation as the user, as the owner's own
Client would, and its events record the Teammate's Actor (not modelled; `constellation/teammate.test.ts`). The gate's further checks are not modelled: a Teammate's Workers are new sessions
on this Host in Worktrees, branches and bases it picks (never an existing session, which would join the shared
Constellation and widen the Share), and what starts agent work waits with Turns (`gate.test.ts`). The Daemon lets a Teammate's
`turn` through the Share gate (`teammatesMayAct`, ENG-941) and `approve` is on; what a Turn
sent into a working session does is `turn-queue.qnt` (Queued Turns, below). The model
states what the Share allows. The owner's presence hold, a Teammate's several devices and the
push's delivery are left out of the Needs You model.

**Model-tested against real code (ENG-951).** `verification/shares.model.slow.test.ts` runs the
real Share service, store and gate decision against `shares.reference.testing.ts`, which
transcribes `createShare`, `renewShare`, `setRole`, `revokeShare`, `tick`, `hello`, `refresh`, `decide` and
`call`. After each step it compares who is admitted and connected, what their connection stands
on, the gate's answer for each person, session and need, each Share's log, and that polls run,
and the timer is set, only while a Share is live. The reference refines the spec in three ways:

- A statement is held per Share that lists the device, not per person. `hello` succeeds when a
  live Share lists the device with a statement that stands, and `covering` reads only those Shares.
- The Daemon ends a connection sooner than `admitted`: when any Share of the person is revoked or
  expires, or any Share that listed the device stops. The device may connect again at once
  through what is left, so `connectionsAreVouched` still holds.
- The share log (a refused device in it once per reason, ENG-952) and a restart, which the spec leaves out, are added.

**Tested against real code by example.** Comments:
`engine/Engine.comments.test.ts` runs the real Engine for `commentsKeepAuthor` (across a
restart, and when someone else sends the Comment) and `sentWithOneTurn` (a resend is refused),
and for who may edit and resolve. Shares: the Daemon serves `shares.*` and
`account.refreshStatement`, the rows above name their handlers, and they are covered by
`shares/*.test.ts` and by `shares/teammate.slow.test.ts` through a real relay and a fake
Account Server. Approvals: `engine/Engine.actor.test.ts` runs the real Engine for a Teammate's
first answer, its Actor and name, the owner's late answer and a remembered Allow refused;
`shares/notifications.test.ts` runs the real Share service and store for `needsYou` and `mute`;
`push/hold.test.ts` runs the real notifier for the fan-out and the owner's mute. These have no
model-based test, and no trace validation replays `shares.qnt`.

## Queued Turns (ENG-941)

`turn-queue.qnt` models a session's Turn in flight, the queue behind it, and who sent each Turn.
The shared-session model uses the owner and two Teammates; a separate scenario covers a private
Polaris Subagent. It is separate from `polaris.qnt`:
commits, streams and recovery are unchanged, and the queue is one more thing the Agent Session
machine decides.

| Model | Real code |
|---|---|
| `Send` with no Turn in flight and nothing queued | `turn.send` in `engine/session.ts`: the Turn starts |
| `Send` with a Turn in flight | `sendWhileWorking`, `queueOrRefuse`, `queueTurn` (`engine/session.queue.ts`): an ordinary send merges into a Harness-started Turn without an event at commit (`Nothing`); otherwise it queues when eligible, subject to `LIMIT` (`QUEUE_LIMIT`). |
| `StartFromHarness` | `harness.turnStarted` with `BackgroundTasksReported`, here starting from Idle. |
| `Queue` | `SendTurn` with `queue: true` takes the queue path even when the Harness started the Turn. After a `TurnQueued` commit, `engine/reactors.ts` skips delivery until the machine starts the queued Turn. |
| `Feedback` | `SendFeedback` (`engine/review.ts`): `turn.send` with `queueRequested`, so it waits behind any Turn in flight, a Harness-started one too, and is never steered (ENG-957). `Engine.queuedFeedback.test.ts` runs it on the real Engine, with the Comments it holds. |
| `SendToSubagent` | In `engine/decider.ts`, the user's Client or Linked Device and the parent's validated `subagent send` use the same queue; other senders are refused before the machine (`subagentSendRefusal`, for feedback too). `Engine.polarisSubagents.test.ts` checks the committed Dispatcher path with a fake Harness, including Queue and legacy merge during a Harness-started Turn. |
| `Send` behind a paused queue | `isPaused` in `sendTurn` and `queuesTurn`: the Turn joins the back, shared or not |
| `Cancel`, `Edit` | `changeQueued` behind `queue.cancel` and `queue.edit`; `mayChange` is `mayChangeQueuedTurn` (`@polaris/protocol`). `editedReview` keeps quoted blocks or identifiable standalone bodies still in the edited prompt, abstracted as the set `shown`. `QueuedTurnEdited.review` replaces the batch and IDs atomically in `foldQueuedTurn`; the Daemon rechecks at start for legacy edits that changed only the prompt. `Engine.queuedFeedback.test.ts` checks immediate release, cancellation, and starting a partially or fully edited Turn; `verification/turnQueue.model.slow.test.ts` compares drafted feedback across generated edits and queue transitions. |
| `End("completed")` | `afterTurn`, `nextQueued`: the head starts (`runQueuedTurn`), or the session goes Idle |
| `End("interrupted")` | `afterTurn`: the session goes Idle and the queue stays, paused (`paused`) |
| `EndBarring(people)`, `Resume(by, people)` | the `barred` list on `harness.turnEnded` and `queue.resume` (`engine/queueAccess.ts`: a Share ended or without `turn`, a Pairing revoked or without `turn`, or in a session that approves for itself a live Share or Pairing without `approve`), and a sender who queued without `approve` in a session that approves for itself (`queuedTurnMayStart`; a Teammate's `approves` comes from their Share as the Turn is committed): their queued Turns are cancelled, the first of the rest starts |
| `Resume` | `ResumeQueue`, `resumeQueue`: only a paused queue; the head starts as its sender's Turn |
| `Hold(on)`, `held` | The Constellation the session works for is paused by the owner. `holds` is `pausedInputRefusal` (`engine/pausedInput.ts`): `decide` refuses the command (Steer, Continue, Retry, a shell command and compaction too), and `barredTurns` cancels another sender's queued Turn as it would start. A worker Host reads the pause from its mirror of the owner's graph |
| `End("failed")`, `Lose` | `dropQueue`, with a Turn in flight: a failed or limited Turn, a Harness exit, `session.fail`, `daemon.recover`, a terminal UI closing. A paused queue stays |
| `queue`, `authorOf` | `SessionRecord.queue` (`store/queuedTurns.ts`, the `queued_turns` table), `QueuedTurn.actor` |
| `ran`, `runBy` | `TurnStarted` and its `actor` |

**Safety** (`safety`): `queueNeedsATurn` (a Turn waits only behind one in flight, or in a
queue an Interrupt paused), `interruptStartsNothing`, `fifo`
(Turns start in the order they were sent), `authorsKept` (a Turn runs as whoever sent it),
`cancelledNeverRun`, `authorOrOwnerChanges` (nobody else cancelled or edited),
`barredNeverStart` (a Turn whose sender lost access by the time it would start never starts),
`pauseHolds` (while the owner's pause holds, nobody else starts, queues, edits or resumes a Turn),
`feedbackNeverLost` (feedback starts, waits or is refused),
`onlyRetainedComments` (removed Comments are neither held nor marked sent), `bounded` and `inFlightRan`. The mutants `turn_queue_lifo_mutant` (the newest starts first),
`turn_queue_cancel_mutant` (anyone cancels), `turn_queue_keeps_mutant` (a broken Turn keeps
the queue), `turn_queue_barred_mutant` (no check as a Turn starts),
`turn_queue_interrupt_mutant` (an Interrupt starts the next Turn),
`turn_queue_feedback_mutant` (feedback merges into a Harness-started Turn),
`turn_queue_review_edit_mutant` (an edit retains removed Comments) and
`turn_queue_pause_mutant` (a paused worker takes anyone's input) must each violate it. The
witnesses reach two authors' Turns run in order, an owner's cancel of a Teammate's Turn, a
refused cancel, a dropped queue, a full one, a barred Turn cancelled as the next starts, a
paused queue, a resumed one and the owner's Turn started during their pause.

**Left out, on purpose.** Whether the session is shared (an input: the dispatcher resolves it
from the live Shares, and an unshared session refuses as before; `Engine.queuedTurns.test.ts`),
the Share gate in front of the command (`shares.qnt`), Steer, prompts' text, a queued `SendFeedback`'s batch and Comments (kept on `QueuedTurn.feedback` and `commentIds` for the Turn it starts as, which marks them sent; `Engine.queuedTurns.test.ts`), and persistence
(the same test restarts the Engine with a Turn queued). Why a sender is barred is an input:
the model does not tell an ended Share from a revoked Pairing or a lost `approve`
(`Engine.queuedTurns.test.ts` covers each). Archiving a session with a paused queue cancels
it, and a paused queue outlives a restart; both are that test file's.

**Tested against real code.** `verification/turnQueue.model.slow.test.ts` (above) and
`engine/Engine.queuedTurns.test.ts`, which runs the real Engine and fake Harness: two people's
Turns in order with their Actors and one Idle at the end, cancel and edit rules, an interrupt
pausing the queue until a resume starts its head as its sender's Turn, a failure and a
restart dropping the queue with its reason, a paused queue outliving a restart, and a Turn
whose sender lost access since (a revoked Share, a Commenter, an unpaired Extension, no
`approve` once the session approves for itself, whether never held or lost while queued by an
Extension or a Teammate) cancelled as the next starts, and a Teammate whose Share lacks
`approve` queuing without it.

## Vulnerabilities (ENG-1085)

`vulnerabilities.qnt` models two records of one flaw in one Workspace: each record's status,
the Sweeps that found it with the Severity each gave, the fixes recorded, and merging one
into the other. A runner is a Harness and a Model with one Agent Session; Model 0 is unknown
(none set, a default, or an alias the Harness resolves). It is separate from `polaris.qnt`:
the events commit through the store's one commit path under its lock, with command receipts
as any command, and nothing about commits, streams, resume or recovery changes. The Host
stream leaves the events out (`hostOmittedEventTypes`), as it does the review events;
`vulnerabilities.watch` serves what they fold to.

| Model | Real code |
|---|---|
| `Runner { harness, model }`, `model: 0` | a session's Harness and Model as `Vulnerabilities.agent` stamps them (`apps/daemon/src/vulnerabilities/service.ts`); `canonicalModel` is null for none, `default` and `auto`, and `compareModels` answers `unknown` for an alias too |
| `independent`, `passes` | another Harness, or `compareModels` is `distinct` (`packages/protocol/src/vulnerabilities.ts`) |
| `HELPER`, `sameChain` | a Subagent of the `OPUS` session; `sameChain` (`apps/daemon/src/constellation/sweeps/visibility.ts`), which `finishSweep` asks for each standing fix and records as `SweepFinished.sameChain`. The model holds no chain it can't follow; `vulnerabilities/independentFix.test.ts` does |
| `Start(runner)` | `sweep_start` → `startSweep` (`apps/daemon/src/vulnerabilities/decider.ts`): `SweepStarted`, numbered `S-<n>`; refused (`E-SWEEP-RUNNING`) while the session's last Sweep runs. The action leaves out who may not start one: a session under a running pair (`pairStart.ts`, `E-SWEEP-INDEPENDENT`), a Loop worker outside its checkout (`loopStamp`, `E-CHECKOUT-UNSUPPORTED`) and a session past half the book (`sessionShare.ts`, `E-TOO-LARGE`). Each only removes behaviours, and `pairStart.test.ts`, `loopStamp.test.ts` and `sessionShare.test.ts` check them |
| `Find({ runner, record, severity })` | `vulnerability_record` → `record`: `VulnerabilityRecorded`, or `VulnerabilityFound` when a fingerprint or `known` matches, with `reopens` from `reopensFixed`: true only for a Fixed one and a Sweep numbered after `fixedBy`. The fold (`store/vulnerabilities.ts`, `found`) credits the Sweep and applies `reopens` |
| `credit`, `joined`, `severity` | `joinCredits` (a Sweep credited twice keeps the higher Severity) and `highestSeverity` |
| `RecordFix({ runner, record })` | `vulnerability_update { fix }` → `update`: `VulnerabilityUpdated` with a `VulnerabilityFix` stamped with the calling session's Harness and Model and `afterSweep`; Open only |
| `Finish({ runner, gone })` | `sweep_finish` → `finishSweep`: `SweepFinished`, and `VulnerabilityFixed` for each Open one `checkFix` verifies; `E-CONTRADICTION` when the Sweep found it |
| `standing`, `verified`, `unverified` | `standingFixes`, `checkFix` and its answers `imported`, `no-fix`, `not-later`, `same-harness-and-model`, `unknown-model`, `same-chain` |
| `SCANNER`, `imported` | an imported report's Sweep (`Sweep.source`, `harness` null): `vulnerabilities_import` and `vulnerabilities.import` → `Import` (`apps/daemon/src/vulnerabilities/import/decide.ts`), deciding `SweepStarted`, its finds and `SweepFinished` in one commit. The model lets other events interleave between them, which only adds behaviours; a scanner records no fix |
| `Dismiss({ by, record })`, `Reopen({ by, record })` | `vulnerabilities.dismiss` and `vulnerabilities.reopen` → `dismiss`, `reopen`: the caller is `User` only when the RPC's connection is the user's (`vulnerabilities/rpc.ts`, `userOf`); a worker's tools carry no dismiss, only `proposeDismissal`; a Lead's dismissal is `LeadDismiss` |
| `LeadDismiss({ session, record })`, `seats`, `firstCreditedTo`, `firstCreditedByOthers` | `vulnerability_dismiss` (Lead catalog only; `Engine.verifyLeadDismissCall` first confirms top-level Lead Turn origin on Claude/Codex/OpenCode and fails closed on Harnesses that cannot tell, not modelled) → `asLead` (`apps/daemon/src/vulnerabilities/leadDismissal.ts`) inside the commit's decide, then `leadDismiss` (`decider.ts`): the seat is the Daemon's binding of the session to an open Constellation's Lead (`Constellation.leadSessionId`), and its Sweeps are those the Constellation stamped (a pairing or Loop origin decides; only a Sweep with neither falls back to an Attempt of its session covering it), never one run by any session that is or ever was its Lead (`ConstellationRecord.handovers` + `leadSessionId`, `formerLeads` in the spec). Authority requires the **first** recording Sweep (`Vulnerability.firstSweep` / `firstSweeps`) of the record AND of every record merged into it to be attributed to that Constellation: a re-find (`known` or fingerprint) or a merge with an older record gives no authority (`E-LEAD-SCOPE`). `E-LEAD-ONLY`, `E-LEAD-SCOPE`, `E-USER-REOPENED`, `E-NOTE-REQUIRED`; a request already calling itself a Lead is refused before the commit. It is decided on the Workspace book as the Lead may see it (`leadProjection`, F1's `heldProjection`): a running Round's finds, proposals and merges are not there (not modelled: the model has no Rounds), and the stored row is also gated against unpublished merges or changes (`E-WRITE-UNAVAILABLE`). Every book holding the record, the Lead's own checkout included, is measured against the 8 MiB budget in the commit (`checkHoldingBookBudgets`). `VulnerabilityDismissed` with `dismissal.lead` |
| `HandOver({ constellation, successor })`, `Close({ by, constellation })`, `Pause({ by, constellation })`, `Resume({ by, constellation })`, `formerLeads`, `closed`, `paused`, `pausedByUser` | `LeadChanged` and `ConstellationStateChanged` to `completed` or `archived` (`Close`), `paused` (`Pause`) or back to `running` (`Resume`): the next decide finds no seat for the former Lead, a closed Constellation, or a paused one until it resumes (V-399, `E-LEAD-ONLY` in `leadOf`), and `handovers` excludes every former Lead's Sweeps from its Constellation's authority. The `former_lead` mutant (a seat from `formerLeads` alone) also covers a paused Lead's dismissal (`pausedLeadDismissesTest`). `pausedByUser` is `Constellation.pausedBy`: an owner Pause takes over a Lead pause (V-545), and a Lead's `Resume` of one the user paused is refused (V-413), and so is its `Close`: `Complete`, or its or an Inspector's accept of the final Task (V-520; `endPause` in `engine/constellation.ts`, `finalAcceptRefusal` in `constellation/attempts.ts`; `userPauseHolds`) |
| `Record.reopenedByUser`, `Record.leadDismissed` | `Vulnerability.reopenedByUser`, set by the fold on `VulnerabilityReopened` and on a user's merge that reopens, kept when either merged record had it (`store/vulnerabilities.ts`); `lastLeadDismissal` stays on each record (merged-away rows included) so merged Lead dismissals stay listed under their dismissed record ids, and an agent cannot merge a record standing Dismissed by a Lead (`E-USER-ONLY`) |
| `Merge({ by, dup, into })`, `mergeable` | `vulnerabilities.merge` and `vulnerability_update { duplicateOf }` → `merge`, `mergeReopens`: `VulnerabilitiesMerged` with `reopens`, or `E-USER-ONLY`, `E-NOT-OPEN`, `E-FIXED`; the fold (`merged`) joins the records and applies `reopens` |
| `records`, `status`, `credits`, `fixes`, `fixedBy`, `mergedInto` | `Vulnerability.status`, `credits`, `fixes`, `fixedBy`, `mergedInto` in the Workspace's `VulnerabilityBook` (`ReadModel.vulnerabilities`, tables `vulnerabilities` and `sweeps`) |

**Safety** (`safety`):

- `fixedIsConfirmed`: each time one became Fixed a fix stood, and the Sweep was numbered
  after every standing fix and independent of each. An unknown Model is never independent
  on its Harness.
- `fixedOnlyBySweep`, `onlyUserDismisses`: only a Sweep's finish makes an Open one Fixed and
  only the user or a seated Lead (`LeadDismiss`) makes an Open one Dismissed; no merge does either, to the kept record or
  the merged one.
- `dismissedStays`: a Dismissed one leaves that status only Open and only by the user, by
  hand or by merging.
- `fixedReopensOnLaterFind`: a Fixed one leaves that status only Open, and only on a find by
  a Sweep numbered after the one that made it Fixed: recorded by that Sweep, or held by the
  Open record it is merged with. Two Fixed records merged count the later of their Sweeps
  (the fold's `laterSweep`).
- `severityNeverDrops`: a record's Severity is the highest any Sweep ever gave it or a
  record merged into it.
- `importConfirmsNothing`: no imported report made one Fixed.
- `fixedHasItsSweep`, `oneRunningEach`.
- `leadOnlyOwnRecords`: a Lead's dismissal is of a record whose first recording Sweep — and
  every merged-in record's first recording Sweep — belongs to its own Constellation (never
  laundered by a re-find or a merge). `userReopenIsFinal`: no Lead dismisses a record the user
  reopened. `leadIsSeated`: the session held its Constellation's seat, and the Constellation
  was open, when it dismissed. `leadNotByItsOwnSweeps`: no Sweep run by any session that is or
  ever was that Constellation's Lead gives authority, even after hand-over.

The mutants must each violate it: `vulnerabilities_same_runner_mutant` (the fixer's own
Harness and Model confirms), `vulnerabilities_no_fix_mutant` (Fixed with no fix recorded),
`vulnerabilities_agent_dismisses_mutant`, `vulnerabilities_find_reopens_mutant` (a find
overrules the user's dismissal), and one for each finding of the security review of
ENG-1085: `vulnerabilities_unknown_model_mutant` (Models compare as plain values, so a fix
on an unknown Model is confirmed by a known one of its Harness),
`vulnerabilities_merge_mutant` (a merge checks no status), `vulnerabilities_last_credit_mutant`
(a Sweep credited twice keeps its last Severity) and `vulnerabilities_any_find_mutant` (a
Sweep that started before the fix was confirmed reopens it), and `vulnerabilities_import_confirms_mutant` (ENG-1087: an imported report confirms a fix, since a scanner is no fix's Harness).
ENG-1639 adds `vulnerabilities_same_chain_mutant` (a worker's Subagent on another Harness confirms
the worker's fix; `fixedIsConfirmed`), rare in simulation, so `check.ts` runs its scenario only.
ENG-1640 adds `vulnerabilities_lead_resumes_mutant` (a Lead resumes or completes what the user paused;
`userPauseHolds`).
ENG-1623 adds `vulnerabilities_lead_scope_mutant` (any Constellation's Lead dismisses;
violates `leadOnlyOwnRecords`), `vulnerabilities_lead_reopen_mutant` (a Lead dismisses what
the user reopened; `userReopenIsFinal`), `vulnerabilities_former_lead_mutant` (a Lead that
handed over still dismisses; `leadIsSeated`), `vulnerabilities_lead_own_sweep_mutant`
(a Lead dismisses what only its own Sweep credits; `leadNotByItsOwnSweeps`),
`vulnerabilities_lead_any_credit_mutant` (any credit, via re-find or merge, gives a Lead
authority instead of only the first credit; `leadOnlyOwnRecords`), and
`vulnerabilities_lead_former_sweep_mutant` (a former Lead's Sweep counts for its successor
after hand-over; `leadNotByItsOwnSweeps`), and `vulnerabilities_lead_other_loop_mutant`
(V-406: a Lead dismisses a record another open Constellation's Count Loop counts, so that
Loop's count drops without its reports listing it; `leadDismissalListedByEveryLoop`, mapped
to `heldByAnotherLoop` in `apps/daemon/src/vulnerabilities/books.ts` and its check in `layer.ts`),
and `vulnerabilities_loop_own_only_mutant` (V-412: a Loop lists only its own Constellation's
Lead dismissals, so one that reaches its library after the dismissal, by a Loop declared later
or a later find, lowers its count unlisted; the state half of `leadDismissalListedByEveryLoop`
over `loopLists` and the record's `leadBy`, mapped to `libraryLeadDismissals` in the protocol's
`leadDismissals.ts`, used by `loop/host.ts`, `books.ts` `summarizeLoops` and
`loop/leadDismissals.ts` `leadDismissalsIn` through `loopLibraryIds`). The spec gives every open
Constellation a Count Loop over its library, so a Loop declared later is a library that takes the
record in after the dismissal (`leadDismissalReachesLaterLoopTest`).
`vulnerabilities_merge_sweep_mutant` (two Fixed records merged keep the kept one's earlier
Sweep, so a Sweep in between reopens the result) violates it in its scenario only: the
random simulation does not reach it in 200000 traces, so `check.ts` runs its test and no
simulation. The witnesses reach a Fixed
one, one found again after Fixed, a Dismissed one a second Sweep found, a reopened one, a
Sweep left without a say by an unknown Model and by the fix's own Model, a late find that
reopened nothing, a merge, a merge that reopened, Sweeps that disagree on Severity, an import that left one Open, an import that reopened a Fixed one, a Lead's dismissal (`witnessLeadDismissed`), a handover after a Lead dismissed (`witnessLeadAfterHandOver`) and a Lead's dismissal the user reopened (`witnessLeadDismissalReopened`).

**Left out, on purpose.** Dedupe by fingerprint (the two records are one flaw recorded
under two fingerprints; `decider.test.ts` covers the match), more than two records, model
names (`compareModels`' aliases and dated builds are `protocol` and `decider.models.test.ts`
cases; here a Model is known or not), evidence, coverage, dismissal reasons and proposals,
the Risk Finding link, and persistence (`service.test.ts` restarts the store). Sessions that
change Harness or Model between calls are not modelled: a Sweep keeps the runner it started
with, a fix the one it was recorded on.

**Checkout and Round visibility** (ENG-1292, ADR 0129). `ScopedRecord` models the book
selection separately from the status simulator. `visibleIn` allows the checkout's own records
and a paired review's published Rounds, not sibling-only in-flight work or unrelated checkout
history. Checkout identity includes its generation, which checks the result of replacing a
Worktree but does not model file identity. `vulnerabilities/checkoutIdentity.slow.test.ts` replaces
a Worktree with Git and reopens the SQLite journal, and `checkoutIdentity.prop.test.ts` models which
directory changes keep the book. A participating Worktree keeps reading and
confirming published history after acceptance and between Round advancement and dispatch, including
from a session in its subdirectory.
`heldBy` also governs `readContents`: replay only visible
contributions in log order, retaining the last visible suggestion and accumulating visible locations,
proof, fingerprints and Commit links. `VulnerabilityFound` takes provenance from its Sweep;
`VulnerabilityUpdated`, `VulnerabilityDismissalProposed` and `VulnerabilitiesMerged` carry the
open Round's pairing, even after the author's Attempt is accepted (`writeRound`). `mergeTarget`
keeps a record id distinct until its merge is visible. The runtime also replays Sweep references
and resolves later observations through each view's own aliases (`seenBook.ts` and the store fold).
`worktreeRounds.test.ts` covers both live and accepted authors and publication of both the merge
and later observations. The model does not simulate competing merge intents, attachment or location
caps, or legacy Attempt inference; the runtime applies caps
only after filtering the inputs to the fold. `openWrite` models admission of fix and dismissal
intents against the caller's record, then guarded application in each replay. The authoritative
fold keeps a held confirmation; the author sees the intent only until that confirmation publishes.
`worktreeRounds.test.ts` compares the bound MCP result both with and without a held confirmation.
`pairedBudget` models the one refusal for either post-write list exceeding its cap. `listSize.ts`
checks the projected list first, then the stored list, with no per-list counts in a paired refusal.
`listSize.test.ts` checks the 8 MiB boundary with and without a held confirmation.
`matchesDraft` models deduplication against the visible
fingerprints, except for a blind match on an entirely held record's original report. The runtime
uses the same projection inside `vulnerabilities/layer.ts`'s commit callback, including earlier
staged events, rather than deciding against a projection from before the commit.
`showsFixed` projects a sibling's durable confirmation only for previously published history,
without revealing the confirming Sweep. `finishViews` separates what the author sees until its
Round publishes from what the stored book can confirm. `normalizedMissing` drops duplicate ids
and gives a found observation precedence when a merge would make it also no longer found.
`worktreeRounds.test.ts` compares the complete MCP finish response with and without a held merge
and tests normalization whether the merge comes before or after the finish. The status model's
`finish` keeps each Sweep's `noLongerFound` even when another Sweep already made the record Fixed;
a second observation does not replace the original confirmation. `afterFind` clears an existing label when a later
observation is verified as changed. A legacy observation can leave the display label intact but
permanently withholds the record's observation proof. The runtime persists that proof in the
SQLite row, without inferring it from capped locations or backfilling old rows.
`workerSweepOrigin` stamps the Loop and Round for a worker's Sweep started in its Attempt's
Worktree, even after the Attempt ended. `unpairedInLoop` uses that stamp, not today's checkout;
cleanup cannot make a previously counted record disappear. Older unstamped Sweeps resolve their
historical checkout generation in the runtime, not this model. `blocksLoop` counts Open records
at or above the threshold unless their
label has observation proof, is verified for this Loop and has a second party (ENG-1806):
`secondParty` is another chain's find in a Round the recorder found it in, or the Lead
(`vulnerabilities/labelAgreement.ts`, whose `labelAgreement.test.ts` checks chains, imports,
merges and voided agreements, which the model takes as facts). `reportedAtExit` includes verified
Open pre-existing records and Lows. `currentVulnerabilityCount` guards the reading against a
book change in the serialized decision, including an earlier write in its own EventStore batch.
It refuses a stale reading so the runner reads the new book. The spec receives per-finding
verification as a fact: it does not model Git comparisons, index modes or flags, literal-based
file reach, or validation of accepted Claim commits and their ancestry. The Count reading journals
the original dependency's commit in `LoopBasis.head` and the other accepted base/head
pairs in `LoopBasis.acceptedChanges`; command checks continue to record the checkout head they ran
on. `acceptedChanges` selects by the Loop stamped on `AttemptAccepted`, not by the current Plan.
It also takes the accepted changes of the `covered` Tasks, which the runtime's `coveredTasks`
derives from the graph: what the Loop's dependencies rest on outside it (ENG-1348). The model
receives that set as a fact.
`vulnerabilities/loopPins.slow.test.ts` checks real Git and journal behavior for a follow-up, across Rounds and after a
Plan moves and cancels an accepted Task. The runtime takes the Loop and Round together at dispatch;
legacy acceptances recover the same pair from historical dispatch. `constellation/loop/plan.test.ts`
checks the active Attempt membership guard (`loopsFrozen`), including when the same Plan cancels
its source Loop or declares its destination Loop. The model does not track the dispatch stamp or
legacy replay.
The runtime maps these in `vulnerabilities/scope.ts`, `baseline.ts`, `preExisting.ts`,
`loopAttribution.ts`, `labelAgreement.ts`, `store/vulnerabilities.ts`, `store/vulnerabilityRows.ts`,
`constellation/loop/runner.ts`, `constellation/delivery/journal.ts`,
`constellation/sweeps/visibility.ts` and `seenBook.ts`. `vulnerabilities/label.slow.test.ts` checks
attribution and the real count against scratch Git repositories; `legacyAttribution.slow.test.ts`
checks hydration; `constellation/loop/count.test.ts` checks the serialized count.
`sweeps/worktreeRounds.test.ts` exercises published fixes, both Sweep observations, and continuous
access across acceptance, Round advancement and dispatch. Full graph admission and abandoned
Sweep closure remain in the decider tests, not this status model.

**Tested against real code.** `apps/daemon/src/vulnerabilities/decider.test.ts` and
`decider.models.test.ts` drive the real decider and fold through each rule above;
`service.test.ts` runs them over a real store and the user's RPCs;
`mcp/tools/vulnerabilities.http.test.ts` runs the agent tools over real MCP HTTP with
sessions on two Harnesses. The Lead: `decider.lead.test.ts` (seats, first-credit scope, re-find and merge attacks, the reopen lock and
Lead-dismissed merge refusal), `leadDismissal.test.ts` (each authority rule through the real
`vulnerability_dismiss` and store, handover, a restart, and fail-closed verification without Engine), `leadDismissal.attribution.test.ts` (which
Sweeps are the Constellation's, and never any current or former Lead's own), `leadDismissal.runningRound.test.ts`
(a running Round's proposal, re-find and merge are not there for the Lead),
`leadDismissal.budget.test.ts` (every book holding the record, the Lead's own included),
`engine/leadDismissCall.test.ts` and `harness/claude/leadDismiss.test.ts` (top-level vs Harness Subagent enforcement and fail-closed Harnesses), and `mcp/tools/vulnerabilitiesFormat.test.ts` (framed notes in record readings). Random steps: `verification/vulnerabilities.model.slow.test.ts` runs Sweeps, imports,
fixes, dismissals (the user's and a Lead's), reopens and merges through the real decider and fold, and compares every
record and Sweep after each step with `vulnerabilities.reference.testing.ts`, a transcription of `apply` (ENG-1097).
It uses three records, so a merged one can be merged away. Its second test checks the histories reach the model's
witnesses. It leaves out what the commit decides around the decider: the binding of seats (`HandOver`, `Close`,
`Pause`, `Resume`) and the other-Loop refusal, which the Lead's tests above cover, and paired visibility.

## Authenticated resource receipt challenges (M3.1 salvage)

`resource-receipts.qnt` models the private current-Client challenge and its
connection generation, durable Client group revision and Host receipt revision.
Cancellation clears pending authority; revision/generation/lifetime changes during
waits make a prior reply unusable before mutation. This supplements, and does not
replace or alter, `tree-edits.qnt` and its accepted real-journal model/trace checks.

| Model boundary | Runtime mapping / evidence |
| --- | --- |
| `challenge` / `reply` | `LanguageResourceReceiptChallenge/Response`, `ServerBridge.challengeReceipt`, Broker-owned context and private response consumption; `resourceReceiptsBridge.test.ts` tests nonce/operation/generation, timeout/cancellation/close and provider isolation. |
| `waitChange` / `move` | `resourceEdits.ts` pins Client group revision and repeats authority after waits; X2 checks again after forward/reverse intent; `resourceEditsFaults.test.ts` and `resourceEdits.test.ts` cover revocation and receipt CAS. |
| Client reconciliation | Existing journal authority metadata supplies exact context/preview; recovery challenges require the authoritative receipt revision. `resourceEdits.socket.test.ts` proves actual authenticated feed/response, foreign Client rejection, real temporary tree moves and guarded undo with scripted receipt metadata. Production Renderer/IndexedDB and provider approval remain distinct. |

Focused model checks (Lead adds this model to the union spec runner):

```sh
quint typecheck packages/spec/resource-receipts.qnt
quint test packages/spec/resource-receipts.qnt
quint run packages/spec/resource-receipts.qnt --main=resource_receipts --invariants=safety --max-samples=100 --max-steps=60 --seed=31
```

Historical Recover challenges route only through independently authorized current
Broker feeds for the same Host/Client/checkout; replacement generation routing
never permits Resolve/Verify or acceptance replay. `resourceRecoveryRouting.test.ts`
proves this with the actual Broker/scripted provider. `Verify.phase` distinguishes
original preview validation from continued durable-group verification during X2-owned
moves. Both phases pin the same Client group revision; exact disk ownership remains
with the existing journal model.


### Host language installation snapshots

`language-host-state.qnt` specifies `languages.host.state.watch`: full snapshots
of the Daemon's existing Host installer, coalesced to one pending snapshot per
subscriber. Subscribe sends current state, installer changes replace pending
state, and Consume/Close clear it. Two Hosts establish isolation; no event-store
commit, cursor or durable replay is added. `apps/daemon/src/languages/install/hostState.ts`
implements this projection; `composition/hostState.ts` checks the current
connection and closes feeds on disconnection. Reads need neither checkout nor
Trust and never affect execution admission.

Installer byte progress is rate-bounded to 10 updates/second; phase transitions
publish immediately with exact byte totals. This uses no timers or durable events
and leaves the projection's single pending snapshot and install deadline unchanged.

Managed provider discovery checks pinned artifact approval/platform and developer
prerequisites without awaiting downloads. Private Node is deferred to the broker's
existing `Starting` launch admission; installer facts still report it as missing.
Trust/settings revocation and disconnect cancel that admission before launch or
activation. `composition/managedAvailability.test.ts`, `install/host.test.ts` and
`runtime/lifecycleDemand.slow.test.ts` check eligibility, guards and held-launch fences.
No command acknowledgment, lifecycle transition, durable event or timeout changes.

Pinned managed launch inspection overlaps prerequisite observations with complete
stored-file verification and rejects a descriptor differing from the exact pin.
`install/verificationBatches.test.ts` bounds file count/buffer bytes;
`install/host.test.ts` retains Trust and retained-version/refusal behavior. Reads
still verify every stored hash and path; no completed proof cache is introduced.

Overlapping verification shares only work in flight and discards it at settlement.
Host state reads inspect four rows at a time and reuse private Node verification
only within that read. `install/install.test.ts` checks reader isolation, later
corruption and recovery; `install/hostState.test.ts` checks bounds and fresh reads.
The snapshot/coalescing model and observed trace adapter remain the same.

`apps/daemon/src/verification/hostState.slow.test.ts` compares 2,000 installer/feed
steps against the projection and records/replays a real installer fixture via
`packages/spec/scripts/host-state/`. Write a fresh trace with
`POLARIS_HOST_STATE_TRACE=/private/tmp/host-state.trace.json bun test apps/daemon/src/verification/hostState.slow.test.ts`,
then replay it with `bun packages/spec/scripts/replay-host-state.ts /private/tmp/host-state.trace.json`.
These fixtures verify protocol and installer behavior; they do not certify
upstream downloads, remote Hosts or renderer consumption.

### Python interpreter selection (slice 5)

`python-environment.qnt` maps `languages.python.select` to the private Host
repository CAS in `languages/python/environment.ts`. `Select` updates the durable
revision/path only when the expected revision agrees. `RestartHost` retains these
facts; null is modelled as `detected`. Each `Adopt` represents the existing
`LanguageBroker.restartMatching` → configure → machine Restart → Replaced handoff.
Both Clients preserve unsaved text and document synchronization sequence; Ruff
keeps its generation. The repository is configuration, outside EventStore commits.
The existing `language-runtime.qnt` Restart transition and runtime model/trace
checks remain authoritative for process recovery, acknowledgments and fencing.
`python/detection.test.ts` checks real filesystem detection and persisted CAS;
`python/live.testing.ts` checks real authenticated Python RPC selection and drafts.

Slice 6 renderer watch reacquisition (ADR 0027) preserves the existing context
generation and acknowledgment fences. `sessions.test.ts` covers a replacement
between acquisition and watch, retained unsaved text, bounded stale retries and
rejected authority. Daemon command decisions and lifecycle transitions are unchanged.

Slice 6 clean-view preview checks (ADR 0030) retain independent Client tuples
outside the provider's captured document fence. `refactors/cleanSnapshot.test.ts`
checks exact disk-only matching and rejects dirty text, disk changes, missing
acknowledgments for fenced documents and same-text revision changes before
persistence or Host mutation. Host preparation, provenance and acceptance
fences remain unchanged; no Host buffer acknowledgment is inferred.


Language runtime failure snapshots may carry the typed `LanguageError` reason and a bounded last stderr/log line. These are optional diagnostic fields, compatible with older snapshots; they do not change retry, generation, queue or acknowledgment decisions. `runtime/lifecycleDemand.slow.test.ts` verifies that actual process failure retains this evidence before the generation is retired. Lazy first-use cancellation and Daemon Scope disposal are checked by `transport/lazy.slow.test.ts`; initialization publishes its cached Exit before observing requesting-Client cancellation (ADR 0031).

### SQL dialect selection (slice 7b)

`sql-dialect.qnt` maps `languages.sql.dialect.select` to `languages/sql/selection.ts`:
revision CAS, file-over-Workspace precedence, null clearing and Host restart
persistence. `Adopt` reuses the existing language-runtime Restart/Replaced model
and preserves both Clients' unsaved documents. The repository is configuration,
outside EventStore. `sql/dialect.test.ts` exercises actual persistence, racing
revisions and Review isolation. `sql/live.testing.ts` verifies the authenticated
RPC and real provider replacement with document versions retained. SQL generic
formatting-only behavior is the owner decision recorded in ADR-0103.


### Managed web providers (slice 7a)

JSON, CSS/SCSS/Less, HTML, YAML, Actions, Prisma and Svelte reuse the existing
Host installer, `LanguageBroker` context lifecycle, Trust revision fences and
project-formatting RPC. `languages/web/index.ts` selects private Node entries;
`install/webDependencies.ts` verifies frozen dependency bytes without package
scripts. Workflow discovery retains YAML syntax/schema and Actions semantics.
`LanguageTrustStatus.wouldRun.workspaceTools` describes the existing Workspace
Trust ask. No new approval, commit, stream, acknowledgment or recovery transition
is introduced: `language-runtime.qnt` and existing Trust checks remain authoritative.
Untrusted Svelte disables project config/compiler/preprocessors; untrusted Prisma
pins config loading to the private installation. Grant/revoke uses the existing
context replacement path. `languages/web/web.test.ts` checks provider selection
and launch identity; `webLanguageSmoke.ts` checks real upstream servers and the
Trust split in an isolated Desktop profile. The advertised Workspace-folder
registration is acknowledged for the context's fixed root; root changes replace
the context. Configuration notification registration acknowledges the existing
settings delivery and context replacement path. Notification registrations are
not exposed as feature methods.

### Host language process admission

`language-runtime.qnt` maps Evict to the grace-to-stopped transition in
`languages/runtime/lifecycle.ts`. Runtime admission selects only idle server
contexts with no open documents across Clients sharing the checkout, project,
provider and configuration, publishes the existing Replaced handoff,
and awaits actual teardown before reusing capacity. `processAdmission.test.ts`
checks LRU selection, cross-Client protection, all-busy refusal, lowering capacity
without killing active servers, independent configurations, cancellation during
held retirement, and retirement timeout without spending crash retries.
`process-capacity.test.ts` binds policy to measured Mac/Pi resource inputs;
`processSettings.test.ts` checks Host revision-CAS and restart persistence.
The authenticated Host setting is configuration outside EventStore, like SQL
dialect and Python interpreter selection. No EventStore command, commit, stream,
acknowledgment or recovery semantics change. Runtime trace replay includes Evict.

## Shared Memory Approvals (ENG-1278)

The `memory` request in `polaris_test.qnt` abstracts the Daemon-owned question opened by
`engine/userDecisions.ts`. `mac` represents a live enrolled owner, not a device name in the
implementation. `decideClient` models the guard in `sharedMemory/decisionAuthority.ts`: a pending
question on the current Turn can only be answered by the owner, and a committed Stop refuses even
an owner answer and a late request before the Harness ends the Turn. The Daemon withdraws that question using the
existing withdrawal event (modeled with `HExpire`). The lesson write guard in
`sharedMemory/sessionEligibility.ts` checks committed Stop and Turn boundaries from the start of the
call, not just the owner decision: Continue keeps the Turn ID but does not restore that authority.
EventStore publishes committed Turn and role state under the same lock as the lesson mutation. The
guard also verifies the live token, opt-in and enrolled owner synchronously at the lesson transaction.
`mcp/tools/memory.slow.test.ts` drives the real Engine, MCP and SQLite store through these checks.
Lesson persistence and the separate Share/Fork fence are not represented by this Approval model.

## Data Source Approvals (ENG-644)

`data_approvals` in `polaris.qnt` refines the existing HRequest/Respond lifecycle with exact target and whole-server remembering, duplicate requests, bounded waits, revocation and restart. `engine/session.ts` decides `data.approvalRequested`; `data/approvals.ts` commits its events, and `data/approvalStore.ts` projects durable decisions into data.sqlite. Approvals remain pending only with a Turn in flight; waits leave the card in place. Target identity includes engine, host, port, database and user; source names are not permission keys. The existing commit/replay/first-response-wins properties still apply. `verification/dataApprovals.model.slow.test.ts` drives the real machine and persistence against an independent model.

A Teammate's answer (V-396) decides the request for the session it is on, leaves no Host rule, and has the sessions that only joined ask again (`teammateAllow`, `teammateDeny`). A revoke is a `DataAccessRevoked` event committed with the withdrawals it causes (V-395), so `rebuild`, the projection folded again from the log, keeps it. No Client is sent that event. Revokes from Daemons before the event are logged on the first start that knows it (`upgrade`: `ApprovalStore.unloggedRevokes`, committed by `data/approvals.ts`), so a later `rebuild` keeps those too.

Which source list may answer a request for the user (V-496) is a Client rule, outside this spec: the Host numbers the request (`ApprovalRequest.afterSequence`) and the approval (`DataSource.approvedSequence`) with event sequences, and the Desktop App's `answer.tear.ts` checks that a list sent before a revoke and arriving after it never answers. `verification/dataApprovals.model.slow.test.ts` checks the approval's number, earlier revokes and the rebuild.

Origin Approvals (ENG-809, ADR 0098) are the same lifecycle with the target key `scheme://host:port`: `engine/session.approvals.ts` admits `data.approvalRequested` with an `origin` once per pending origin and refuses it from a Harness, `requests/approvals/layer.ts` commits it, and `requests/approvals/store.ts` projects decisions keyed by origin. The decision rules don't change, so the spec doesn't; the origin scope (`reads` denies a write Send) is decided per Send outside the machine and tested in `requests/approvals/approvals.test.ts`.

### Findings

MySQL SHOW, DESCRIBE/DESC and EXPLAIN are accepted by the lexical allowlist but refused by query and data.query.stream with E-DATA-SQL: Bun buffers their results without a bound. Use describe or SELECT from information_schema. The Lead owns the follow-up for bounded metadata streaming. The lexical MySQL restrictions are complementary to read-only transactions, not a replacement.


## Computer use (ENG-846)

`computer_use` in `polaris.qnt` imports `computer-use.qnt`, which refines the HRequest/Respond lifecycle for the two new approval kinds, `app` and `headed-input` (ADR 0107). In `polaris` itself they are requests like any other: opened only for the Turn in flight, answered once, withdrawn when the Turn ends or the Daemon restarts. So `polaris`'s commands, commits, streams and recovery don't change. The refinement says what an answer grants, to whom and for how long. The contract is written up in `packages/protocol/computer-use.md`.

| Spec | Code |
|---|---|
| `State` (`always`, `allowed`, `headed`, `controller`) | `AppPolicy` in `packages/protocol/src/computerUsePolicy.ts` (`always`, `allowed`, `headed`, `controllers`) |
| `refused` | `AppPolicy.refused`: the built-in always-refused list, which the Daemon supplies |
| `decision` | `decideAppUse`: `Refused`, `InUse`, `NeedsApproval` (`app`, then `headed-input`), `Allowed` |
| `use` | A `polaris_desktop` tool call: `decideAppUse`, then `controlApp` when allowed, or an `ApprovalRequested` of that kind carrying the app |
| `answer` | `RespondToApproval`, then `answerAppApproval` on the `ApprovalResolved`. "always" on a `headed-input` card is `appDecisionRefusal`: the command is rejected and the card stays |
| `endTurn`, `restart` | The Turn's end and recovery withdraw its approvals (`polaris`: `withdrawAll`); `releaseSession` releases its apps |
| `archive` | `forgetSession` |
| `removeAlways` | `computerUse.removeAllowedApp`: `withoutAllowedApp` |
| `cards` | The sessions' pending approvals of the two kinds |

The model has no permission mode and no Harness, and neither has `AppPolicy`: that is how "required in every permission mode" is stated. A session's approvals survive a restart because they are folded from its `ApprovalRequested` and `ApprovalResolved` events; control of an app does not.

`safety` counts actions the user never covered (`badActs`) from ghost records of what each answer said (`saidApp`, `saidHeaded`), rather than restating `decision`. It also holds that an app is controlled only by a session with a Turn in flight, that an approval is pending only for a Turn in flight and never for a refused app, and that a refused app is never controlled or always-allowed. The simulator requires witnesses for an action, an app in use and an always-allowed app removed; `headedPerSessionTest` asserts the headed action. Three mutants must each violate `safety`:

| Mutant | The bug | What breaks |
|---|---|---|
| `computer_use_headed_mutant` | A headed-input approval answered "always" is remembered for the Host | Another session uses headed input it was never allowed |
| `computer_use_lock_mutant` | A Turn's end leaves its apps controlled | An app is controlled by a session with no Turn |
| `computer_use_removed_mutant` | "Always allow" also grants the asking session | The session still acts after the app is removed from the list |

`verification/computerUse.model.slow.test.ts` drives the real code against an independent model of this spec and fails under each of those bugs made in `computerUsePolicy.ts`, and under one that ignores `InUse`.

**Left out, on purpose.** The preview, the status and its feed, and the always-allowed list's storage are outside the EventStore and are not modelled. Neither is the user taking control back in headed mode, nor who answers: `appDecisionRefusal` also refuses an Extension's "always", per command, from its Actor. The test plays the part of the Daemon's `AppControl` (`apps/daemon/src/computerUse/control.ts`): it opens the approval when the policy asks for one. Every answer goes to the machine, which rejects the ones `appDecisionRefusal` refuses (`decisionRefusal` in `engine/session.approvals.ts`), so the card stays. `engine/Engine.computerUse*.test.ts` run the same rules through the real Engine and `AppControl`.

## Computer use requests (ENG-846)

`computer_use_request` in `polaris.qnt` imports `computer-use-request.qnt`. On a Host where computer use is Off or NeedsSetup, a session's polaris_desktop has one tool, `request_computer_use`, and calling it opens a `computer-use` approval. In `polaris` it is a request like any other: opened only for the Turn in flight, answered once, withdrawn when the Turn ends or the Daemon restarts. The refinement says how it closes, and what the agent is promised.

| Spec | Code |
|---|---|
| `tools` | The tools `DesktopMcp.forSession` gave the Harness when it opened: `request` on Off or NeedsSetup, `full` on Ready (`opened`), `none` when it isn't running |
| `ask` | `request_computer_use`: `ComputerUseRequests.request` opens the approval (`ApprovalRequest.computerUse`), or clears at once on a Host already Ready |
| `answer` | `RespondToApproval`: Deny (Not now) resolves it; anything else is refused by `decisionRefusal`, and the request stays |
| `turnOn`, `told` | The Host's status turns Ready (`DesktopHost.untilReady`): the Daemon withdraws the request (`Computer use is on`), the tool tells the agent the tools come on its next Turn, and the session is marked to reopen |
| `endTurn` | The Turn's end withdraws a pending request; a session marked to reopen has its Harness stopped (`rt.stopHarness`) |
| `startTurn` | The next Turn opens the Harness again from its cursor, so `forSession` reads the Host again |
| `restart` | Recovery: every Turn interrupted, every request withdrawn, no Harness running |

`safety` reads ghosts of what the agent was told (`promised`): it is told computer use is on only while the Host is Ready, and once told, its next Turn on a Ready Host has the full tools. It also holds that a request is pending only for a Turn in flight, from the request tool, and never while the Host is Ready. The runner checks two witnesses (a promised session reopened with the tools, a Not now) and two mutants that must each violate `safety`:

| Mutant | The bug | What breaks |
|---|---|---|
| `computer_use_request_reopen_mutant` | The Harness keeps running after the Turn the request cleared in | The next Turn still has only the request tool |
| `computer_use_request_allow_mutant` | An Allow answer clears the request as though computer use were on | The agent is told it's on while the Host isn't Ready |

`verification/computerUseRequest.model.slow.test.ts` drives the real session machine against the approval half (it fails without the refusal of Allow), and `engine/Engine.computerUse.test.ts` drives the real Engine with a fake Codex through the whole round, failing without the reopen.

**Left out, on purpose.** The Host's status is a boolean here; Off and NeedsSetup are the same to the request. Turning computer use off again doesn't take the tools from a running Harness, as in D2. The 30-minute timeout is a withdrawal like the Turn's end.

## Data write approvals (ENG-645)

`data_writes` in `data-writes.qnt` models write policy, the side-effect-free precondition,
not-previewed triggers and Local DDL, one-shot approval, identity drift, cancellation at the COMMIT boundary,
unknown outcomes and recovery. The Session machine remains the approval authority.

| Model | Runtime mapping |
| --- | --- |
| `policy`, `inspect` | `writeQueries.resolve`, `approvalStore`, `writePreflight` and the extended function guard reject writes off, Remote defaults, unsafe functions and non-InnoDB dependencies before preview. |
| `dryRun`, `notPreviewed`, `request` | `writeExecution` rolls back eligible previews; triggers skip execution and `writeApprovals.open` commits the card through the Session machine. |
| `allow`, `deny`, `endTurn` | ApprovalResolved/Withdrawn events projected into WriteApprovalStore; Turn end expires pending authority with the withdrawal reason but does not invent a definite outcome for a started write. |
| `rows`, `execute` | Complete affected-key/full-row identity plus count checked before commit; INSERT excludes database-filled columns. |
| `claim`, `retry` | Durable SQLite compare-and-set and immutable request arguments; completed receipts do not reopen a source. |
| `sendCommit`, `confirm`, `unknown` | `writeCommit` shields confirmation for five seconds; `settleWrite` persists the result even under interruption. Lost confirmation has a distinct DataError and Query Log state. |
| `restart` | Pending cards expire with the withdrawal reason; started requests and running Query Log writes become unknown. |

`dataWrites.model.slow.test.ts` drives the real machine/projection and independent lifecycle model,
including recovery from started. Policy, actual effects, identity and wire values are exercised
by the Data unit and opt-in native regression suites. `bun run spec` runs 17 write scenarios
and 3,000 safety traces. The model treats sequence allocation as an explicit exception to
rollback, not a transactional row effect; it does not promise distributed exactly-once commit.

Version 2 `scripts/data-write-replay` accepts persisted ApprovalRequests, committed events,
WriteApprovalStore status, Query Log entries, and observed database values/identity hashes.
It derives transitions from that evidence; a test cannot supply a phase label. Native
`writes.real` records the normal path; `writeReplay.real` records denied, identity drift,
not-previewed and unknown paths. The replay tests reject missing approval events, status/log
mismatches, identity drift reported as success, unapproved external effects and retries that
change data again. Commands and bounded identity limits are in the Data README.

Engine trace validation remains `POLARIS_TRACE_DIR=/tmp/wf-engine-traces bun test
apps/daemon/src/verification/engine.model.slow.test.ts`, then `cd packages/spec && bun scripts/replay.ts
/tmp/wf-engine-traces`. Approval events use the existing Session machine transitions.

### Schema Diff observation (ENG-645)

`data/schemaSnapshots.ts` consumes committed Turn boundaries, completed commands
and target-keyed Query Log activity in a scoped background worker. Snapshotting
never decides, acknowledges or commits a Session command, opens an approval or
changes stream/resume/recovery semantics. A synchronous pre-write baseline only
joins the authorized Data write path, outside Session commit.

`polaris.qnt`, module `data_snapshots`, models the sidecar's target revisions,
adjacent-end reuse, carried original provenance, user invalidation and concurrent
writer uncertainty. Its scenarios and safety simulation run with `bun run spec`.
This is separate from Session receipts: it adds no Session transition.
`data/schemaSnapshots.regression.test.ts` checks these policies against the real
worker and SQLite, including cross-checkout activity and same-session users.
The additive `baselineTurn`/`baselineCapturedAt` fields identify the actual capture;
only an actual immediately previous end uses `previous-turn-end`, older carried
content uses `first-use`. `concurrent`, `capturedLate`, `errorCode`, `pruned` and
per-table `detailsTruncated` expose attribution and retention limits on the wire.

`data/schemaSnapshots.test.ts` and `engine/Engine.schemaSnapshots.test.ts` cover
commit independence, Remote approval boundaries and archive cleanup.
`data/schemaStore.test.ts` checks content deduplication, indexed Turn reads,
50-Turn/Host-byte retention, pruning notices and persisted author counts.
`data/schemaCatalog.regression.real.test.ts` checks stable identity, detail bounds,
expressions, ordered indexes, views, triggers and redacted text against disposable
Postgres/MySQL; `schemaCatalog.cost.real.test.ts` and `schemaSnapshots.cost.test.ts`
measure RSD C1/W7. Native tests are opt-in via `POLARIS_TEST_PG_URL` and
`POLARIS_TEST_MYSQL_URL`; worker cost also accepts `POLARIS_SCHEMA_COST=1`.
Existing Data approval model/trace checks remain the authority for approval
transitions. Unknown writers outside Polaris and catalog changes during a
multi-query capture remain observational limits, not receipt guarantees.

RX fix-round coverage (ENG-644): `data-approvals.qnt` supplies the refined model imported by
`data_approvals`. It models two sessions, Local/Remote changes, writes-policy changes, shared
pending cards, Turn end and one-request grant consumption. Safety checks executed-read audit
counts, remaining grant credits and card cardinality rather than restating the admission
predicate. `data_approvals_default_mutant`, `data_approvals_once_mutant`,
`data_approvals_cards_mutant`, `data_approvals_teammate_mutant`, `data_approvals_revoke_mutant` and `data_approvals_earlier_mutant` must each violate safety; the spec runner checks their witnesses
and simulator failures. The real projection model varies locality, writes, server user,
remembering, restart and Turn end across two Session records. `data/approvals.test.ts` also
exercises the composed EventStore service with two concurrent waiters and one-request retries.
The Session machine's transitions are unchanged; these are refinements of its existing
ApprovalRequested, ApprovalResolved and ApprovalWithdrawn events. Engine trace replay remains
`POLARIS_TRACE_DIR=/tmp/xf-traces bun test apps/daemon/src/verification/engine.model.slow.test.ts`
then `cd packages/spec && bun scripts/replay.ts /tmp/xf-traces`.

### Cooperative inspector profiling (ENG-659)

`polaris.qnt`'s `profile_attach` refines the existing Session approval events.
`inspector.approvalRequested` uses the Session machine's active-Turn/Archived
rules. `session.testing.ts` and `session.graph.slow.test.ts` replay its request and
resolution alongside Harness approvals; the reactor never forwards its response
to a Harness. Optional `ApprovalRequest.profileAttach` carries pid, command,
Node runtime and seconds; no remembered Allow or Answer can authorize it.

| Model | Runtime mapping |
| --- | --- |
| `request`, `allow`, `deny` | `traces/attach/approval.ts`: fresh Pending Approval, explicit user Allow once, denial and scoped withdrawal. |
| `userCapture`, `grant` | User RPC requires the same Client grant as RespondToApproval. The click authorizes capture without a Turn or Pending Approval. |
| `attach`, `credit` | `captureAttached`: one in-memory invocation consumes one response, rechecks policy and target, and writes through `Profiles.record`. |
| `endTurn`, `readonly` | Policy is rechecked throughout capture; agent captures also follow their active Turn. User captures survive Turn end. |
| `disconnect`, `close` | The Worker disconnects its in-process Session on control loss; the registry times out native-blocked captures. No TCP listener or PID signalling path exists. |

The spec runner checks its scenarios and safety simulation. Real Node tests in
`traces/attach/attach.slow.test.ts` exercise capture, denial and in-target watchdog
shutdown. `listening` stays false even while the main thread is blocked in native code. In Terminal handles inspector and Data approvals without leaving the terminal; upgrade withdraws orphaned Daemon-owned requests. Timing bounds and native transport behavior are tested in real Node,
not proven by the abstract model. Existing Engine trace validation still applies:
`POLARIS_TRACE_DIR=/tmp/p9-engine-traces bun test apps/daemon/src/verification/engine.model.slow.test.ts`,
then `cd packages/spec && bun scripts/replay.ts /tmp/p9-engine-traces`.

## Developer Mode, Self-Traces and trace context (ENG-711)

No model change. The contracts in `packages/protocol/src/developerMode.ts`, `selfTraces.ts` and `traceContext.ts` (ADR 0095) don't change how commands are decided, committed, acknowledged, streamed, resumed or recovered:

- **Trace context.** `traceparent` and `tracestate` are optional RPC request headers. The Engine never reads them when it decides or commits a Command; they only parent the Daemon's Spans. A malformed value is dropped and never refuses a request. `dispatch` receipts, sequences and the resume rule are unchanged.
- **Developer Mode.** `developerMode.set` and `setWorkspace` are Host settings, like `sessions.setVisuals`. They are not Commands and write no events. A `developerMode.lease` is a held stream whose end, including a disconnect, releases it. It is connection state, like `presence.report`, and never part of the event log or a Client's resume. If the task S implementation records Developer Mode as events, it must update this section and the model.
- **Self-Trace ingest.** `traces.ingestSelf` writes the trace store (ADR 0094), not the event store, as the OTLP receiver does.
- **Admission.** All of these RPCs are `client` in `RPC_GRANTS`, so Extensions are refused before `rpc-admission.qnt`'s reservations matter.
