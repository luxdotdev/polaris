# Engine

The orchestration engine: `decider.ts` validates Client commands, the `Engine` service (`Engine.ts`) commits them and supervises each Agent Session's Harness. The store and the rest of the engine are described in `../store/README.md`; this page is about the **Agent Session lifecycle machine** (`session.ts`, ENG-210). Why it is a pure decider: `docs/adr/0006-the-session-machine-is-a-pure-decider.md`.

## Modules

`Engine.ts` is the module's interface (the `Engine` service, `EngineConfig`) and wires the parts, each an internal service built once per `Engine.layer`:

<!-- Engine services, including Host Settings adapters, from autoArchive.ts, idleCompaction.ts and suggestedReplyPreference.ts -->


| Module | What |
|---|---|
| `runtime.ts` | `EngineRuntime`: the shared state (running Harnesses, terminal followers, live item progress, idle timers, per-session locks) and primitives: `serially`, `recordFor`, `signal` / `signalWith` (one machine input, committed, then its effects), `failSession`, `capture`, `stopHarness`, `findTurn`. |
| `supervisor.ts` | `Supervisor`: opens Harnesses, hands them Turns (`runTurn`, with a Fork's preamble), and maps `HarnessEvent`s to domain events and machine inputs. An approval first goes to the optional `ApprovalPolicy` (`services.ts`; the Reviewer's read-only sessions, `../reviewer/`), which may answer it on the live Harness so it never reaches Needs You or the log. A question's texts and option labels are recorded redacted (`redactQuestions` in `session.approvals.ts`); the reactor sends the Harness the label it offered. |
| `steerRefusal.ts` | A Steer the Harness refuses after the Engine accepted it (ENG-797) isn't lost: the Steer reactor records the user's text (`refused:`) and an Error with the Harness's reason (`refusal:`) on the Turn it targeted, as for refused deferred input, unless the driver's `HarnessError.recorded` says it did so itself. |
| `computerUseRequests.ts` | `ComputerUseRequests` (ENG-846): `request_computer_use` opens an approval of kind `computer-use` on the Turn in flight and waits. It withdraws it (`withdrawnBy: daemon`) once the Host is Ready, then stops the Harness after that Turn so the next one reopens it with polaris_desktop; Not now (Deny) is the only answer the machine takes, and the reactor never forwards it to the Harness. Bound into `DesktopMcp` when the Engine is built. |
| `secretRequests.ts` | `SecretRequests` (ADR 0089): an agent's `request_secret` opens an approval of kind `secret` on its Turn in flight and waits on the session's commits, withdrawing it (`withdrawnBy: daemon`) when it times out. `secret.provide` writes the value with `../secrets/sessionFiles.ts` and answers `Provided`; the reactor never forwards these answers to the Harness. The Supervisor redacts live secrets from items before they are recorded or streamed. The request names the call that asked (`callId`, and its `subagentId`; ENG-1141), found by `secretCall.ts` among the session's running items: by Claude Code's `claudecode/toolUseId` from the call's `_meta`; for OpenCode, whose MCP calls run inside its `execute` tool, the caller's (`ai.opencode/sessionID`: the Turn's own when it is the session's `harnessCursor`, else that Subagent's) latest running `execute` call, never another scope's; else the first `request_secret` call with the same arguments not yet taken. It waits up to 2 s for the item, and a call stays taken until its item completes. |
| `sessionGrants.ts`, `sessionGrantPolicy.ts`, `grantAction.ts` | Grant Approvals, remembered session/Workspace authority, concrete request copy and Starter-chain budget decisions (ADR 0119). `sessionActor.ts` connects trusted transport identity. |
| `appApprovals.ts` | `AppApprovals` (ADR 0107): computer use opens an approval of kind `app` or `headed-input` on the Turn in flight and waits for the decision; null when the Turn ends first, withdrawn when the tool call is abandoned. In every permission mode, and never forwarded to the Harness. `approval.respond` carries the `Actor`, and the machine rejects what `appDecisionRefusal` refuses (always for headed input; always from an Extension). Sent only to Clients that announced `computer-use`. |
| `shellCommands.ts`, `shellRun.ts`, `shellRun.windows.ts`, `supervisor.shell.ts` | A `RunShellCommand` Turn's command, run in the session's directory in the user's login shell (`Bun.spawn`, no PTY; 10 minutes, 30,000 characters a stream), recorded as the user's `CommandExecution` (`origin: "user"`), then handed to the Harness as `TurnInput.shellCommand`. On Windows the shell is Git Bash, found as Claude Code finds it (`CLAUDE_CODE_GIT_BASH_PATH`, Git for Windows' install, the `bin\bash.exe` beside `git` on PATH), else PowerShell 7 or Windows PowerShell (`-NoProfile -EncodedCommand`), else cmd.exe. The supervisor loads these on a session's first shell command; `EngineRuntime.shellJobs` holds the running one for Interrupt and steers. |
| `terminal.ts` | `TerminalHandoff`: `OpenInTerminal` / `ReturnFromTerminal`, and following Claude's TUI while In Terminal. |
| `worktrees.ts` | `Worktrees`: detection on register, creation for `NewWorktree` and Forks, removal on Archive, restore on Unarchive. |
| `pruning.ts` | `CheckpointPruning`: the policy on Archive, a removed Workspace's checkpoints, and the sweeper's targets. |
| `autoArchive.ts` | `AutoArchive`: an hourly sweep (and one on start or a settings change) dispatches `ArchiveSession` for Dormant sessions idle past the Host's `afterDays` (7 by default, `sessions.autoArchive.afterDays` in Host Settings; `auto-archive-settings.json` is migrated once), keyed by the session's `updatedAt`. Pinned, Reviewer/walkthrough and open-Constellation sessions stay; branches are kept. `follow` runs a sibling sweep in the same pass with the same settings: `constellation/autoArchive.ts` archives completed Constellations whose graph `updatedAt` is past `afterDays` with `SetState Archive` (ENG-1259). |
| `idleCompaction.ts` | `IdleCompaction` (ENG-562): one sleeping fiber per session due a compaction, re-armed from the store feed (and on start, so a restart re-arms it). A session Idle or Dormant 55 minutes after its last Turn ended, with at least `minTokens` of context (200k by default; `sessions.idleCompaction.*` in Host Settings, migrating `idle-compaction-settings.json` once), no pending approval or background task, on a Harness that `compact`s, gets `CompactSession` (keyed by that last Turn): a `/compact` Turn marked `Turn.idleCompaction`. A Dormant session's Harness reopens from its cursor for it. Not past the prompt cache's hour, never twice for the same Turn; Reviewer/walkthrough and open-Constellation sessions stay. Claude Code's own idle compaction never runs under the Agent SDK (it is gated to interactive sessions), so nothing compacts twice. |
| `context.ts` | Which `ContextUsed` reports become `SessionContextUsed`: the first, a new window, or a move of a whole percent (a thousand tokens while the window is unknown). |
| `reactors.ts` | `Reactors`: what runs after each command commits. |
| `dispatch.ts` | `Dispatcher`: resolves the decider's inputs, commits, acks and forks the reactor. |
| `resetHandoff.ts` | `awaitResetHandoff`: gives an automatic Continue two minutes to reach its Harness, then fails the Turn and closes the Harness without waiting for either to cooperate (ADR 0130, ENG-1364). |
| `sessionBoundary.ts` | A shared per-Session gate for Constellation startup and incoming Turn commands. A committed Attempt with no first-Turn receipt starts before queued inputs; remote mirror revisions also wake waiters. Queued `SendTurn` waits for the brief’s boundary. Harness brief submission finishes under the startup gate. User Steer bypasses that fence to reach the running Turn; new prompts queued by startup use a separate FIFO through readiness and commit. Later prompts join while any queued Turn is active; its TurnEnded removes queue mode. Ordinary busy commands outside that queue retain their existing refusal. Waiters subscribe to their Session only, with internal graph-lifecycle wakes; Client feeds are unchanged. Durable startup-failed receipts remove the fence after setup failure, even after manual repair or Retry. |
| `streams.ts` | `Streams`: the Host and session streams (snapshot or replay, `Synchronized`, live). |
| `turnBudget.ts` | Keeps a session Snapshot's or a `session.turns` page's Turns under half a frame (8 MB), dropping the oldest; the Client pages them in (ENG-535). |
| `review.ts` | The decider's Review commands: `SendFeedback` (with `commentIds`: one Turn whose Actor is the sender, the batch's comments then each carried Comment crediting its author, `commentsPrompt`; `Turn.commentIds` records them) and `AcceptTurns` through the session machine, the Review Checkout commands through the checkout machine, `LinkPullRequest`, `RecordVerdict`. |
| `checkout.ts` | The Review Checkout lifecycle machine (below). |
| `loop.ts` | The Loop lifecycle machine (ADR 0122): running, exited, capped, unchecked, ended. `../constellation/README.md` has its diagram; the Constellation decider and fold are its only callers. |
| `session.turnEnded.ts` | `harness.turnEnded`, and `harness.exited` in the machine: the Turn in flight ends, requests go, and the session is Failed, or Dormant after a clean exit or a crash while Idle (below). |
| `session.interrupt.ts` | Stop in the machine (below): `turn.interrupt` records the request, `turn.interruptUnattended` ends a Turn no Harness runs, `turn.interruptExpired` ends one whose Harness never answered where closing it stops the work, and otherwise records `InterruptUnconfirmed` and keeps the Turn in flight until Stop is forced; `turn.forceStopFailed` says on the Turn that a forced Stop couldn't restart the server. |
| `session.settle.ts` | How the machine's transition functions answer: the folded session they read (`Context`, `need`), and `settle` (emit events and the state change they lead to), `reject` and `HANDLED`. |
| `session.queue.ts` | Queued Turns in the machine (below): when a sent Turn waits, the head as the Turn it starts as, the pause on an Interrupt and the resume, the drop when a Turn does not end, and who may cancel or edit. |
| `queueAccess.ts` | The check of a queued Turn's sender as the Turn would start: the Teammates and Extensions that lost `turn` since, from the Shares and the Pairings (`PairingBook`, bound by `../extensions/book.ts`). The Shares are read inside the commit that starts the Turn, and `teammateAtCommit` decides a Teammate's command again there, so a role changed since the gate counts. |
| `pausedInput.ts` | While the owner holds a Constellation paused, only the owner gives its workers input (ENG-1806). `decide` refuses every command that starts, queues, edits, resumes or steers a Turn there from a Teammate, an Extension, a Schedule or an agent; `queueAccess.ts` bars their queued Turns as they would start, with the reason; and a background Subagent's report stays pending until the pause ends. Under a Lead's own pause agents may still send. A queued Turn an agent sent keeps that Agent Session as its Actor. For another Host's Constellation the pause is read from this Host's mirror (`mirroredGraphs`). |
| `comments.ts` | The decider's Comment commands (ADR 0113): `AddComment` (an id the session doesn't have yet, whatever other sessions hold, an anchor on one of the session's Turns, a non-empty body; the author is the command's Actor, or the `AgentSession` Actor for an agent caller, so an agent's Comment never passes as the user's), `EditComment` (its author only, until it is sent or queued), `ResolveComment` / `ReopenComment` (`mayResolveComment`: the author, the owner, or a Teammate whose `DecideContext.shareRole` is `contributor`). The `comment` Grant is checked at the gate. `carriedComments` checks `SendFeedback.commentIds`: a Comment the session doesn't have (another session's reads as an unknown one, V-424), one already sent or in a queued Turn, or one named twice refuses it. No Session State changes. |
| `commentOutdating.ts` | `CommentOutdating`: follows after-checkpoints; a new-side `DiffLines` Comment of an earlier Turn whose lines changed between that Turn's after-checkpoint and this one (`Checkpoints.changedLines`, `git diff -U0`) gets `CommentOutdated`, once. The anchor never moves; removed-line Comments never go stale. |
| `reviewCheckouts.ts` | `ReviewCheckouts`: the git side of the checkout commands (through `ReviewCheckoutGit`), the signals back to the machine, recovery after a restart, `review.checkoutStatus`, and `reviewed` for the Reviewer (`Engine.checkoutReviewed`). A session placed `ReviewCheckout` (the Reviewer's) works in a checkout's directory. |
| `recovery.ts` | `daemon.recover` on start and before an upgrade (`docs/adr/0004-restart-recovery-never-continues-a-turn.md`). |

## The session machine

Everything that moves a Session State goes through one XState statechart, `sessionMachine` (`xstate@6.0.0-alpha.61`, pinned exactly). It is used as a **pure decider**, never as a live actor:

```
record (folded from the log) ─▶ snapshotOf(record) ─▶ transition(machine, snapshot, input) ─▶ emitted:
                                                                                               domain   → commit these DomainEvents
                                                                                               rejected → CommandRejected(reason)
                                                                                               effect   → run after commit
```

- **The event log stays the source of truth.** `snapshotOf(record)` derives the machine snapshot from the folded `SessionRecord` (the Session State is the state value, the record is the context), so a restart rebuilds it by folding events, as it always did. Nothing keeps a snapshot between inputs.
- **The context update is the fold.** A transition emits its `DomainEvent`s and moves to the state `foldSession` of those events gives (`store/model.ts`, the same reducer `project` uses). So a transition's next snapshot is exactly what the log folds to once its events commit, and the target state and the recorded `SessionStateChanged` can't disagree. `session.test.ts` checks this for every reachable snapshot and input.
- **Inputs** (`SessionInput`) are Client commands, validated (a state that doesn't accept one rejects it with the reason a user reads), and engine signals from the reactors: the Harness (`harness.opened`, `harness.turnStarted`, `harness.approvalRequested`, `harness.turnEnded`, `harness.exited`, …), the terminal hand-off (`terminal.closed`, `harness.resumed`), the idle timer (`idle.timeout`), the interrupt grace (`turn.interruptExpired`), a forced Stop that couldn't restart the server (`turn.forceStopFailed`), failures (`session.fail`) and restart / upgrade recovery (`daemon.recover`). Their payloads (`session.inputs.ts`, with what the machine emits) are Effect Schemas passed to XState as Standard Schemas (`Schema.toStandardSchemaV1`), which types every handler's `event`.
- **Effects**: `harness.turnEnded` emits `runQueuedTurn` when it starts the head of the queue (Queued Turns, below). `turn.deliver` emits `waitForTurn` when another Turn is working; the deferred input lane runs that effect outside the reactor lock. The runtime commits signal events and runs stop/idle effects before returning wait effects to the lane. Entering Idle emits `scheduleIdleStop`. The runtime uses `idleTimeout` (30 minutes by default) without background work, or `backgroundIdleTimeout` (eight hours by default) while waiting. Silent background work counts as idle. Recorded session events and streamed progress update a monotonic last-event timestamp; one timer sleeps again for the remaining inactivity interval. Expiry passes through `idle.timeout`, clears background work, stops the Harness and records Dormant with reason `background-idle-timeout`; ordinary expiry records `idle-timeout`. Membership changes re-arm the appropriate timer. Everything else the reactors do (opening Harnesses, checkpoints, Worktrees) stays in the reactors and the supervisor, keyed off the command or Harness event as before.
- **Where it runs**: `decider.ts` builds the input for each lifecycle command (`StartSession`, `SendTurn`, `CancelQueuedTurn`, `EditQueuedTurn`, `ResumeQueue`, `Continue`, `Retry`, `Steer`, `Interrupt`, `RespondToApproval`, `SetPermissionMode`, `SetModel`, `ForkSession`, `ArchiveSession`, `UnarchiveSession`, `OpenInTerminal`, `ReturnFromTerminal`) and returns what the machine emits; the runtime's `signal(sessionId, input)` (`runtime.ts`) does the same for engine signals inside `store.commit`, then runs the effects. Workspaces, Worktrees, renames and Turn items are not lifecycle and stay where they were.
- **Cost**: one `resolveState` + `transition` is ~10 µs, and snapshots are cached per record (`WeakMap`), so a record is resolved once. Deltas and item events never touch the machine.

How XState v6 transition functions read in `session.ts`: returning `undefined` means "not taken" and the event bubbles to the machine-level default (usually a rejection); returning an object takes the transition, even `HANDLED` (no target), which is how a state ignores a signal. A state change targets `#<state>` with `reenter: true`, so an entry action runs for every recorded `SessionStateChanged`.

```mermaid
stateDiagram-v2
  direction LR
  state "Starting" as starting
  state "Needs You" as needs_you
  state "In Terminal" as in_terminal
  state "Dormant" as dormant
  state "Failed" as failed
  state "Limited" as limited
  state "Archived" as archived
  state "live (Harness running)" as live {
    state "Idle" as idle
    state "Working" as working
    idle --> working: turn.send, turn.deliver, turn.retry, harness.turnStarted (including background reports)
    working --> needs_you: harness.approvalRequested, data.approvalRequested, inspector.approvalRequested, grant.approvalRequested (Turn in flight)
    needs_you --> working: approval.respond, harness.approvalWithdrawn (last request, Turn in flight)
    working --> working: turn.send (autonomous Turn: steer user prompt)
    working --> working: turn.deliver (waitForTurn effect; no events)
    working --> working: turn.send (shared session, explicit Queue or feedback: TurnQueued, no state change)
    working --> working: turn.interrupt (InterruptRequested, once; no state change)
    working --> working: child.stopRequested (durable fence and Turn interrupt)
    note right of working
      While a child Stop is pending, no new or queued Turn starts.
      Neither Harness exit nor Daemon recovery clears the fence.
    end note
    working --> working: Constellation Review Stop (retires Attempt, preserves Turn provenance)
    working --> working: permissionMode.set (tighter argv mode also records InterruptRequested)
    working --> working: turn.interruptExpired (closing wouldn't stop it: InterruptUnconfirmed)
    working --> working: turn.forceStopFailed (the server wouldn't restart: an Error item on the Turn)
    working --> working: harness.turnEnded (completed, a Turn queued: it starts; runQueuedTurn effect)
    needs_you --> working: harness.turnEnded (completed, a Turn queued: it starts)
    working --> idle: harness.turnEnded (nothing queued, interrupted, or usage limit after Stop: the queue pauses)
    working --> idle: turn.interruptUnattended (undelivered Turn; keep the attached Harness)
    needs_you --> idle: harness.turnEnded (nothing queued, interrupted, or usage limit after Stop: the queue pauses)
    idle --> idle: turn.send (queue paused: TurnQueued, joins the back)
    idle --> working: queue.resume (the head of a paused queue starts)
  }
  [*] --> starting: session.start
  [*] --> dormant: session.fork
  starting --> working: harness.opened, harness.resumed (Turn open)
  starting --> idle: harness.resumed (no Turn)
  starting --> dormant: turn.interruptUnattended (Stop before a new Harness takes the Turn)
  dormant --> starting: turn.send, turn.deliver, turn.continue, turn.retry
  failed --> starting: turn.send, turn.deliver, turn.continue, turn.retry
  needs_you --> starting: turn.send, turn.deliver, turn.continue, turn.retry (after a restart, nothing pending)
  dormant --> working: harness.turnStarted
  idle --> dormant: idle.timeout (ordinary idle or background inactivity cap)
  idle --> in_terminal: terminal.open
  dormant --> in_terminal: terminal.open
  failed --> in_terminal: terminal.open
  in_terminal --> in_terminal: inspector / data approval requested, answered or withdrawn
  in_terminal --> in_terminal: daemon.recover upgrade (withdraw Daemon-owned approvals)
  in_terminal --> starting: terminal.return
  live --> failed: harness.turnEnded (failed), harness.exited (error, with a Turn in flight), session.fail
  idle --> dormant: harness.exited (error: a Notice on the last Turn, which keeps its status)
  live --> limited: harness.turnEnded (usage limit without Stop; Turn Interrupted, quiescent worker slot freed)
  limited --> starting: turn.send, turn.deliver, turn.continue (user or reset timer; workers reacquire a Host slot, tied to the held Attempt)
  limited --> working: harness.turnStarted (including background reports; prior owner known, current assignment admitted)
  limited --> limited: harness.turnStarted (including background reports; unknown owner or assignment, wrong owner, or missing slot: interrupt reporting Harness)
  limited --> in_terminal: terminal.open
  limited --> archived: session.archive
  live --> dormant: harness.exited (fence unconfirmed child work), turn.interruptUnattended
  live --> dormant: turn.interruptExpired (Stop past the grace, the work stopped or forced; stopHarness effect)
  live --> needs_you: daemon.recover (Turn in flight → Interrupted)
  live --> dormant: daemon.recover (no Turn; fence remaining child work unless owner exit is proven)
  in_terminal --> needs_you: daemon.recover restart (Turn in flight)
  live --> archived: session.archive (no Turn in flight)
  dormant --> failed: session.setup (failed), daemon.recover (unfinished setup)
  failed --> dormant: session.setup (repaired setup completed)
  idle --> failed: session.setup (failed)
  dormant --> archived: session.archive (no Turn in flight)
  failed --> archived: session.archive (no Turn in flight)
  in_terminal --> archived: session.archive (no Turn in flight)
  archived --> dormant: session.unarchive (cap permission before leaving Archived)
```

Not drawn: `model.set` changes no Session State (it records `SessionModelChanged`; each Turn records the session's Model, effort and service tier when it starts). `starting`, `dormant` and `failed` also take `harness.approvalRequested` (→ Needs You) and `harness.turnEnded` (→ Idle or Failed) like the live states, and every state but Archived takes `session.fail` (→ Failed), `turn.interruptUnattended` (→ Dormant unless keeping the Harness) and `turn.interruptExpired` (→ Dormant; Stop, below). Every state ignores `harness.approvalRequested` for a Turn that is not the Turn in flight (one that ended, a stale or misbehaving Harness), as every state ignores `harness.turnEnded` for a Turn that is not working. So an approval is pending only while its Turn is in flight, and a session is Working only with a Turn in flight (ENG-209, findings 2 and 3).

Starting never waits forever: the supervisor gives a Harness `harnessStartTimeout` (90 seconds) to open (`supervisor.start.ts`), and a crash while opening, or anywhere in StartSession's reactor, becomes `session.fail` (→ Failed) with a line naming the Harness and the Host, rather than a log line that leaves the session Starting.

A Harness that crashes while Idle failed no Turn, so the session doesn't Fail (ENG-1172, `session.turnEnded.ts`): the last Turn gains an Error item (`exited:`) with what the Harness said, the Notice, and the session goes Dormant (reason `harness-crashed`); its next Turn resumes it. A paused queue stays.

### Guards (illegal transitions are refused)

| Input | Accepted in | Refused with |
|---|---|---|
| `turn.send` | Idle (→ Working), Dormant, Failed, Limited, Needs You after a restart with nothing pending (→ Starting); a prompt during an autonomous Working Turn steers that Turn; with `queue` (a shared session) or `queueRequested` (an explicit Queue, a `SendFeedback`) and a Turn in flight in Starting, Working or Needs You it joins the queue; behind a paused queue it joins the back instead of starting | "the session is Archived", "… In Terminal; return it first", "the session is working; wait for the Turn to end", "the queue is full (20 Turns); wait for one to start" |
| `queue.resume` | a paused queue (Turns queued, none in flight) in a state that takes a Turn: Idle (→ Working), Dormant, Failed, Limited (→ Starting) | "a Turn is working; the queue is not paused", "no Turns are queued", and `turn.send`'s refusals |
| `queue.cancel` / `queue.edit` | a Turn still queued, from its author or the owner (`mayChangeQueuedTurn`); an edit needs a prompt | "that Turn is no longer queued", "only its author or the session's owner can cancel a queued Turn" (or "… edit …"), "the prompt is empty" |
| `turn.continue` | the same states and Limited, and only when the last Turn is Interrupted | "there is no Interrupted Turn to continue", "the session is \<state\>" |
| `turn.retry` | the same states, and only when the last Turn Failed; a new Turn with its prompt and attachments | "there is no Failed Turn to retry", "the session is \<state\>", and for a shell command recorded with its live secret redacted (`commandWasRedacted`, ENG-1776) "that command held a secret, which Polaris doesn't record; type the command again to run it" |
| `turn.steer` / `turn.recall` / `turn.interrupt` | a Turn in flight (steer and recall: not In Terminal; steer: the Harness supports it, and takes attachments in a steer if it carries any); an interrupt records `InterruptRequested` once, and again while it is pending records nothing; with `force`, only a Turn that didn't stop (`interruptUnconfirmedAt`), and it records nothing; with `turnId` (ENG-1685), only when that Turn is the one in flight, forced or not | "there is no Turn in flight …", "that Turn is no longer in flight", "the Harness may still stop this Turn; force is for a Turn that didn't stop" |
| `approval.respond` | a pending request (the last answer in Needs You → Working, if a Turn is in flight) | "request … is already resolved" (first Client wins) |
| `approval.handToUser` (ADR 0124) | a pending question, once: recorded again with `forUser`, so Clients show a quiet Lead's question in Needs You; the state stays (anything else is ignored, never refused) | — |
| `session.archive` | any state but Archived, only with no Turn in flight (withdraws anything still pending) | "interrupt the Turn in flight before archiving", "already Archived" |
| `terminal.open` / `terminal.return` | Idle, Dormant, Failed / In Terminal | "the session is \<state\>" / "not In Terminal" |
| `model.set` (`SetModel`) | no Turn in flight, not In Terminal or Archived; a Harness that can't switch Model mid-session (driver `switchModel: false`) only before it has a cursor. The same Model, effort, Daybreak and service tier again is accepted and records nothing | "the session is \<state\>; wait for the Turn to end", "… In Terminal; return it first", "the session is Archived", "\<harness\> can't switch Model mid-session; fork instead" |
| `permissionMode.set` (`SetPermissionMode`) | any state but Archived, in a mode the session's Harness keeps (driver `refusedModes`, ENG-1052). The same mode again records nothing | "the session is Archived", the driver's reason (Cursor CLI: "Cursor CLI applies edits without asking: …") |
| `session.start` / `session.fork` | before the session exists; a start only in a mode its Harness keeps (`refusedModes`) | "session … already exists", the driver's reason |
| `turns.accept` (`AcceptTurns`) | no Turn in flight, not In Terminal or Archived; a Turn at or after the one already accepted (the same one again records nothing) | "the session is working; wait for the Turn to end", "the Turns through Turn N are already accepted", "… In Terminal; return it first", "the session is Archived" |
| `turn.continue` after `AcceptTurns` | never for an accepted Interrupted Turn (spec finding 4) | "the Interrupted Turn is accepted; send a new Turn instead" |
| `harness.subagentStarted` / `harness.subagentEnded` | a start only for the Turn in flight, once; an end only for an open Subagent (anything else is ignored, never refused) | — |

### Queued Turns

In a shared session (a live Share covers it, `../shares/shared.ts`; the dispatcher passes `DecideContext.shared`) a `SendTurn` with a Turn in flight records `TurnQueued` and waits (ENG-941, `session.queue.ts`). A Polaris Subagent also queues a Turn sent by the user or by its parent's `subagent send` (ADR 0143); other senders are refused in `decider.ts`. The queue is `SessionRecord.queue`, folded in `../store/queuedTurns.ts` and kept in the `queued_turns` table.

- **First in, first out, whoever sent it.** The owner's Turn waits behind a Teammate's. Each `QueuedTurn` carries its Actor, and the Turn it becomes keeps it (`Turn.actor`, `TurnStarted.actor`).
- **It starts when the Turn in flight completes.** On `harness.turnEnded` with `completed`, where the session would go Idle, the machine emits the ended Turn's events, then the head's `TurnStarted` (the same id it queued with), and stays Working: no Idle in between, so no idle timer and no "finished" for a session that is still working. It also emits the `runQueuedTurn` effect, and the supervisor hands the Turn to the Harness as the `SendTurn` reactor would (`queuedTurnToRun`, under the session's lock and worker admission).
- **An Interrupt pauses the queue.** Someone pressed Stop, so nothing starts: the Turn ends Interrupted, the session goes Idle and the queue stays as it is (`afterTurn`). A paused queue is Turns queued with none in flight (`isPaused`); no event marks it, so Clients read it from the snapshot ("Queue paused · N Turns"). `ResumeQueue` (`queue.resume`, anyone holding `turn`) starts the head, as its sender's Turn and not the resumer's, and the queue runs on from there. A Turn sent while paused joins the back, shared session or not, and resumes nothing. A paused queue survives a restart and a Harness that stops; archiving the session cancels it.
- **A sender who lost access never has a Turn start.** As a Turn would start (a completed Turn's end, or a resume), the Host checks every queued Turn's sender again (`queueAccess.ts`, from the live Shares and the Pairing store through `PairingBook`) and passes the ones barred, each with its reason, into the machine (`barred`): a Teammate whose Share ended or no longer holds `turn`, an Extension whose Pairing was revoked or lost `turn`, and, in a session that approves for itself, a sender whose live Share or Pairing no longer holds `approve` ("Their share no longer allows approving", "Its extension may no longer approve"). The machine cancels those (null Actor, with the reason its author sees), and also every one whose sender held no `approve` Grant as it queued (`QueuedTurn.approves`; a Teammate's from their live Share as the command commits, never by default) if the session approves for itself by then (`queuedTurnMayStart`, ADR 0078). The first of the rest starts.
- **A Turn that does not end drops the queue.** A Turn that fails (or stops at a usage limit), a Harness that exits, `session.fail`, `daemon.recover` and a terminal UI closing, each with a Turn in flight, end the Turn and record `QueuedTurnCancelled` with a null Actor and the reason for every queued Turn (`dropQueue`). So recovery never starts a queued Turn on its own (ADR 0004).
- **Cancel and edit** (`CancelQueuedTurn`, `EditQueuedTurn`): its author or the owner, any Actor that is not a Teammate. An edit keeps the Turn's place. Both work on a paused queue too, and are refused once the Turn started.
- **Steer is unchanged**: it reaches the Turn in flight at once, for anyone holding the `turn` Grant, and never touches the queue. An ordinary `SendTurn` during a Harness-started Turn still merges into it. With `queue: true`, `SendTurn` records `TurnQueued` even behind that Turn and the reactor sends nothing. `RunShellCommand`, `Continue` and `Retry` are refused with a Turn in flight. `Retry` is also refused when the Failed Turn belongs to an Attempt that is no longer the session's current one (`endedAssignment`): it would send the old assignment again.
- **`SendFeedback` always queues** (ENG-957): with a Turn in flight it waits, shared session or not, and behind a Harness-started Turn too, since a steer would lose its batch. Its sender is checked as a message's is (`subagentSendRefusal`, `sendsWithApprove`). The queued prompt already quotes the Comments it carries, so each carried Comment is refused an edit and a second send (`comments.ts` `isQueued`). Editing the queued prompt releases any Comment whose quoted block or identifiable standalone body no longer appears (`session.queue.ts`); the ones left still go with the Turn, and with none left it starts as an ordinary message. Start checks edited prompts again so a queued edit from an older Daemon cannot mark an omitted Comment sent.
- **`Continue` past a paused queue** reopens the Interrupted Turn; when that Turn completes, the head starts, as after any completed Turn.
- **An ordinary private session** refuses an ordinary send behind a user or Polaris Turn; `SendTurn` with `queue: true` queues it.
- **Older Clients**: the queue's events and the snapshot's `queuedTurns` reach only Clients that announced `session.queued-turns`. Queue admission does not depend on the capability; a Client without it sees the Turn when it starts.

`packages/spec/turn-queue.qnt` specifies it, and `../verification/turnQueue.model.slow.test.ts` runs random steps on the real decider against a reference that transcribes the spec.

### Subagents

A Subagent (CONTEXT.md) is a helper the Harness spawns inside a Turn (Claude's Agent tool, a Codex agent thread, an OpenCode child session). The rules, in `session.subagents.ts`:

- `harness.subagentStarted` records `SubagentStarted` only for the Turn in flight, and once per id (like `harness.approvalRequested`). No Session State changes.
- `AgentSession.backgroundTasks` lists live non-ambient tasks as `{ id, kind: "subagent" | "command", description }`. Idle with a nonempty list is waiting on background work. `SessionBackgroundTasksChanged { sessionId, tasks }` replaces membership and is gated by `session.background-tasks`; snapshots include the list. Ordinary idle shutdown is suppressed while tasks or Subagents remain, bounded by the configurable background inactivity timeout. Harness exit, recovery and Archive clear the list. A synthetic failure on a Polaris Subagent retains work its live Harness can still report. `Subagent.report` carries markdown from `SubagentHandback.message`, with the task notification summary as fallback.
- `BackgroundCommand { sessionId, itemId }` (`command.background`, ENG-387) moves a command the Turn in flight is running into the background, or every one when `itemId` is null, as Ctrl-B does in Claude Code. The dispatcher passes the ids of the session's running `CommandExecution` items (the live progress) and the driver's `backgroundCommand` flag; the machine refuses without either. Accepted, it commits nothing and changes no Session State: the reactor asks the live Harness, the command's item completes with its `backgroundTaskId`, and the task arrives through `SessionBackgroundTasksChanged`. A Harness that finds nothing to move, or refuses, records `SessionBackgroundCommandFailed { sessionId, itemId, reason }` (`backgroundFailure.ts`, ENG-389; capability `session.background-command-failed`), which the read model ignores and the Desktop App shows as a "Couldn't run in background" toast.
- An Agent Session's connection picks its own `commandId`, and every event envelope carries it to the target's readers. `dispatchForClient` commits a command aimed past the caller's own session under `agent:<sha256 of caller and id>` (`../store/receipts.ts`, ENG-1326); a retry still lands on the same receipt, two sessions' equal ids don't, and a refusal names the id the caller sent. The user's Clients' ids are kept as sent.
- `RecallSteer { sessionId, steerId }` (`turn.recall`, ENG-1135) takes back a steer the agent hasn't read; `steerId` is the `commandId` of its `Steer`. The machine refuses it with no Turn in flight. Accepted, it commits nothing and changes no Session State. `dispatch` waits for that Steer's reaction, then asks under the session's reactor lock and answers `recall` in its ack: `withdrawn` when the steer was still held behind a shell command (the Engine drops it) or the Harness's `recallSteer` dropped it unread, `taken-in` when the Harness has none (Codex, OpenCode), says the model has it, or fails. The whole wait (the Steer's reaction, the lock, the Harness) is bounded by `steerRecallTimeout` (3 s): out of time it lets go of the lock and answers `taken-in`, so a Harness that never answers can't hold back an Interrupt, a Steer or an approval. A retried `RecallSteer` gets the remembered answer without asking again (the last 256, in memory; after a restart the ack carries none).
- A parent model call after background task reports emits `harness.turnStarted` with a fresh id, a compatibility prompt label `[Background task continuation]`, and `Turn.trigger = BackgroundTasksReported { tasks: [{ id, kind }] }`. The Idle or Limited → Working transition records and streams it before its items (a worker must already hold admission); its result closes that Turn. From Limited, the commit checks the previous Turn's stored owner against the durable assignment used to stamp the new Turn. An unassigned Session needs no slot; an assigned Session needs a live pin for its current Attempt, even if the previous Turn was standalone. An Attempt-owned Turn also requires that same Attempt to remain assigned. A missing assignment read or a legacy Turn with no owner stamp cannot authorize adoption. A refusal interrupts the emitting Harness without starting a Turn or clearing the reset. IDs in the trigger are CLI task IDs, distinct from Subagent tool-use IDs. No user message is synthesized. Reports received during an existing Turn remain queued for the next parent run. A racing user prompt is steered into the autonomous run (only a `BackgroundTasksReported` Turn takes one: a Turn Polaris started, `ConstellationDigest` or `WatchTurn`, queues or refuses it like the user's own, ADR 0124); if its user Turn committed first, native events are correlated to that Turn. An edge-less parent run uses an empty trigger task list.
- It **may outlive its Turn** (Claude runs agents in the background by default): the Turn ending leaves it open, and its items still arrive for that Turn. `harness.subagentEnded` records `SubagentEnded` with the Harness's status, only for an open Subagent.
- When Archive, Lead retirement, permission tightening or Workspace removal stops a Polaris Subagent, the Engine first commits `SessionChildStopChanged(pending: true)` and an interrupt for any Turn in flight. If the attachment goes away before a Stop, `harness.exited` and generic recovery commit the same fence before clearing the roster. The folded `session.subagent.stopPending` survives Daemon recovery. While set, it blocks new and queued Turn starts; a completed Turn leaves the queue paused for `ResumeQueue`. Native end reports or the matching owner's confirmed shutdown clear the fence; query close, stream EOF and scope cleanup do not. A confirmed Force Stop also releases the other children bound to that native owner generation, not a replacement. While tightening is incomplete, the child stays capped and the parent sees the unconfirmed Stop. `ArchiveSession` and Workspace removal refuse while a targeted child is unconfirmed. Retrying the same command ID does not send another Stop. Lead handover and Inspector retirement do not wait for the child: their archive transaction records the same fence before retirement starts.
- If sending a Polaris Subagent’s prompt fails after it may have been submitted, the Engine records the error and fences that Turn without ending it or clearing its native work. Only an error for the current attachment, owner generation and working Turn can do this. A preparation failure or definitive rejection (`HarnessError.notSubmitted`) fails just that Turn; older native work can still report. That failure needs only the same attachment, not stopping, and the working Turn: a send that replaced its own connection first (an ACP reconnect for new settings) still settles its Turn (ENG-1435).
- A lost prompt reply can leave a child running. The Engine keeps that Turn and its roster fenced; a confirmed rejection before submission does not fence that Turn or discard background work from a previous Turn. An error for a replaced owner or Turn cannot fail its successor.
- When an attachment goes away, its native Subagent rows end `interrupted` as local cleanup, not as evidence that the native work stopped. A detached child can still receive exit evidence for the captured generation. If the Daemon restarts and loses that witness, the durable fence remains. An unattended Stop on a Polaris Subagent keeps the Turn and roster fenced unless the delivery path confirms that this particular Turn was never sent. Cancelling an undelivered Turn does not confirm the end of an earlier background task.

**For drivers** (`HarnessEvent.SubagentStarted` / `SubagentEnded`, and `subagentId` on `ItemDelta` / `ItemUpdated` / `ItemCompleted`): mint the `subagentId` from the Harness's own id for it, report the start before its items, report its items under the Turn that spawned it, and report its end when the Harness does. Claude (`harness/claude/translate.ts`) and Codex (`harness/codex/subagents.ts`) do. **OpenCode** (the driver is ENG-203): a child session (`parentID` = the Polaris session's OpenCode session, created by the `task` tool) is a Subagent: `SubagentStarted { subagentId: child session id, parentItemId: the task tool part's id, title: the task's description, agent: its subagent type }` when the child appears (`session.created` / the task part running), its message parts as items with that `subagentId` (the same mapping as the parent's), and `SubagentEnded` when the task part completes or errors (`completed` / `failed`) or the child is aborted (`interrupted`).

### Terminal hand-off

`terminal.open` moves to In Terminal in both cases; the difference is in the engine. Codex (`liveCoAttach`) keeps its Harness: the TUI co-attaches, its Turns arrive as `harness.turnStarted` / `harness.turnEnded` and change no state while In Terminal. Claude hands off sequentially: the engine stops the Harness and follows the TUI's hooks, which report the same signals. `terminal.return` → Starting; for Claude the engine first sends `terminal.closed` (a Turn the TUI left open ends Interrupted), then reopens the Harness and sends `harness.resumed` (→ Working if a Turn is still open, else Idle).

### Restart recovery

On start the engine sends `daemon.recover` (cause `restart`) to every session; `prepareForUpgrade` sends cause `upgrade` to the sessions whose Harness lives in the Daemon process. The rule: a Turn in flight ends Interrupted and the session Needs You (reason `interrupted`); pending approvals are withdrawn; Failed stays Failed; a Needs You already waiting on Continue stays; other states go Dormant (`daemon-restart` / `daemon-upgrade`). A forced Stop sends the same rule (`stoppedFor: harness-restart`, Dormant reason `harness-restarted`) to the other sessions on the Harness server it restarts (Stop, below). Dormant and Archived have nothing to recover (an Archived session from a log written before Archive refused a Turn in flight has its Turn ended Interrupted and its requests withdrawn, and stays Archived), and an upgrade leaves In Terminal alone. Only `turn.continue` reopens an Interrupted Turn. For user-started Turns the user sends it; the Constellation delivery service can also continue an eligible working Attempt or any eligible Navigator Watch Turn cut by a restart. The user's Continue carries the restart note (`../constellation/restartNote.ts`): the background tasks and Subagents the restart stopped, which will not report back. A still-live Harness may start a fresh Turn after background reports; it is not a recovery continuation.

### Changes from the pre-machine engine

Deliberate, and only in races the old code let through: Archived now ignores what a Harness still being stopped reports (a new Turn, an approval request, an exit, a failure) and an unattended interrupt ends its Turn without leaving Archived. Before, those could move an Archived session to Needs You, Idle, Failed or Dormant without Unarchive. Everything else emits the same events in the same order.

### Changes from ENG-209's findings

- Archive is refused while a Turn is in flight in every state (Starting, In Terminal, Dormant and Failed too), with the reason the live states already gave. Before, only Idle, Working and Needs You checked, so archiving In Terminal mid-Turn left the Turn `working` and its approvals pending for good (recovery skips Archived). We refuse rather than end the Turn on Archive: Archive never discards a Turn the user may still be watching in the terminal UI, the rule is one guard for every state, and Interrupt (from Polaris or the terminal UI) is always there to end the Turn first.
- `harness.approvalRequested` for a Turn that is not the Turn in flight is ignored, and answering or withdrawing the last request moves to Working only with a Turn in flight. Before, a request that arrived after its Turn ended put the session in Needs You with no Turn, and answering it left it Working with no Turn, refusing new Turns until a restart.
- The graph counts dropped (35 → 29 and 41 → 35 states, 149 → 127 and 196 → 174 transitions): the states "Archived with a Turn in flight" (and pending approvals) are gone.

### Accepting Turns

`AcceptTurns` (ENG-224) accepts a contiguous prefix of a session's Turns, through the one it names, and records `TurnsAccepted`; `AgentSession.acceptedThroughIndex` is its fold. It changes no Session State (`session.accept.ts`). `SendFeedback` is `turn.send` with the feedback batch rendered by `feedbackPrompt` as its prompt, and the batch kept on the Turn. With `revertLaterTurns`, the reactor (`../accept/reactor.ts`) restores every file a later Turn changed to the accepted Turn's after-checkpoint, deletes the ones only later Turns created, and records `TurnsReverted`. Committing and pushing accepted work are RPCs in `../accept/`.

### Shell commands

`RunShellCommand` (ENG-388, capability `session.shell-command`) is `turn.send` too: its Turn's prompt reads `! <command>` and `Turn.shellCommand` keeps the command. Only a Harness whose driver declares `shellCommand` takes one (Claude Code; `HarnessModels.runsShellCommands` tells Clients), and never with a Turn in flight. After `harness.opened` the supervisor runs the command outside the session's lock, so Interrupt kills its process tree (its process group on POSIX, `taskkill /T /F` on Windows) and ends the Turn Interrupted without the Harness, and a Steer waits until the output is delivered. The Claude driver sends it as Claude Code's own bash mode does (`<bash-input>`, `<bash-stdout>`, `<bash-stderr>`, `client_composed`) and the agent replies. A restart interrupts the Turn as any other (ADR 0004); the command is never run again.

## The Review Checkout machine

`checkout.ts` holds the Review Checkout lifecycle (ENG-221, ENG-228) as a second XState statechart, used exactly like the session machine: `checkoutSnapshotOf(checkout)` derives the snapshot from the folded `ReviewCheckout` (its `state` is the state value), one `transition` runs per input, and what it emits (`ReviewCheckoutOpened` / `Changed` / `Removed`, the whole checkout each time) is what the store commits. Nothing keeps a live actor.

```mermaid
stateDiagram-v2
  direction LR
  [*] --> fetching: checkout.open (OpenReviewCheckout)
  fetching --> ready: checkout.fetched (head = latest)
  fetching --> stale: checkout.fetched (the code host moved on)
  fetching --> blocked: checkout.blocked
  ready --> stale: checkout.reportHead (a new head)
  ready --> fetching: checkout.update (behind the latest head)
  stale --> fetching: checkout.update
  blocked --> fetching: checkout.update
  ready --> removing: checkout.remove
  stale --> removing: checkout.remove
  blocked --> removing: checkout.remove
  fetching --> removing: checkout.remove
  removing --> removing: checkout.fetched (records the head Git moved to)
  removing --> blocked: checkout.blocked (dirty, in use, local commits)
  removing --> [*]: checkout.removed
```

Every state but `absent` and `removing` takes `checkout.reportHead` (it records the latest head; only `ready` turns `stale`) and `checkout.reviewed` (the head and merge base the last Risk Summary covered). A signal for a state not waiting on it (a repeated `removed`) changes nothing, except `fetched` during `removing`: Git already moved, so it records the head and merge base and stays `removing`, keeping a blocked Remove's head true. A fetch that finds a Remove queued doesn't place the worktree; Client commands that don't apply are refused with the reason a user reads ("the Review Checkout is being removed", "… is already being fetched", "there is no such Review Checkout"). `OpenReviewCheckout` places a pull request's checkout at `<worktreeRoot>/.review/pr-<n>` and an Agent Session's at `…/session-<id>`. With no head reported (an Agent Session's Turns), the fetched head becomes the latest, so it lands `ready`.

`reviewCheckouts.ts` is the reactor side, one step at a time per checkout (its own semaphore):

- **Fetch** (after `OpenReviewCheckout`, or `UpdateReviewCheckout` once the machine says `fetching`): a pull request's head and base go into `refs/polaris/review/<n>/` (`git/review/`, ENG-221); an Agent Session's first `before` and last `after` checkpoints are pinned under `refs/polaris/review/session-<id>/`. A failure is `checkout.blocked` with `FetchFailed` (git's message, an ssh agent missing) or `ShallowClone` (after the bounded deepening in `git/review/fetch.ts`); `UpdateReviewCheckout` from a `ShallowClone` block is the user asking for full history (`--unshallow`), never done otherwise.
- **Place**: no worktree yet, it is added (detached, locked, hooks off). An update first refuses when a running session or an open terminal is inside (`InUse`), then when the checkout has edits (`Dirty`) or commits of its own (`LocalCommits`) unless `discardChanges`; then it moves. All clear: `checkout.fetched`.
- **Remove** (after `RemoveReviewCheckout`, merged, closed or the user's): the same three checks block it (`during: "remove"`); else the worktree and its review refs go and `checkout.removed` ends it. `RemoveWorkspace` sends `checkout.remove` to each of its checkouts and removes them the same way.
- **Restart**: `recover` (from `Engine`) re-runs the step for every checkout left `fetching` or `removing`. This adds no command semantics (the steps are idempotent and their signals go through the machine), so the Quint spec is unchanged.
- **New Turns**: `followSessions` (forked at Engine start) subscribes to after-checkpoints; each one is `checkout.reportHead` for every checkout following that session's latest Turn (`lastTurnId: null`), so it goes `stale` and an update re-pins the newest Turn. A checkout of fixed Turns never goes stale. The subscription is event-driven (no timer) and re-subscribes if the store drops it.
- **Pinning**: while a session has a Review Checkout of its Turns, checkpoint pruning treats it as live (`pruning.ts`), and the review refs hold the commits anyway.

## Stop

`Interrupt` is recorded when it is asked, and a Turn is never shown stopped while its Harness may still be running it (ENG-1131, `session.interrupt.ts`).

- **The request.** `turn.interrupt` on a Turn in flight commits `InterruptRequested { sessionId, turnId, requestedAt }`, which folds into `Turn.interruptRequestedAt`. A second `Interrupt` while it is pending is accepted, records nothing and asks the Harness again. The Engine owns the commit and reactor after submission, so a Client disconnect before the receipt cannot strand a Stop. The reactor checks the Turn and request time before it signals the Harness. The Turn's own `TurnEnded` is the answer and keeps the field, so `endedAt − interruptRequestedAt` is how long Stop took; a `Continue` clears it.
- **The ask.** The reactor (`reactors.ts`) stops a running shell command itself or asks the attached Harness to interrupt. That call is cut off after the grace, so one that hangs can't keep the session's reactor lock. An unattached Polaris Subagent stays fenced unless the delivery path confirms its Turn was never sent; a missing attachment does not prove Stop.
- **Before delivery.** A Stop that wins during startup ends only the undelivered Turn. If its Harness was already attached, the Session machine leaves it Idle and preserves existing background work; otherwise it goes Dormant.
- **The grace.** As it asks, the reactor starts `EngineRuntime.interruptDeadline`: one sleeping fiber per interrupted Turn (`EngineSettings.interruptGrace`, 5 seconds by default), started only by an Interrupt, so it never wakes an idle Daemon. The deadline belongs to one request: it is keyed by the Turn and its `interruptRequestedAt`, cancelled as soon as a commit ends or starts a Turn in the session, and its expiry carries `requestedAt`, which the machine checks. So a Stop that was answered leaves no timer, and a Turn stopped, continued and stopped again gets a whole new grace.
- **The expiry.** When the deadline fires the runtime closes the owning Harness if the attachment and Stop still match. For a leased process, `HarnessSession.closeIfExclusive` holds its lease lock until exit. The runtime then signals `turn.interruptExpired { turnId, requestedAt, stopped, at }` under the session's lock. A Turn that ended meanwhile, another Turn, another request or a Turn nobody interrupted is left alone.
  - **Stopped.** The machine ends the Turn `interrupted`, ends its Subagents and background tasks, withdraws its approvals (`daemon`), goes Dormant with reason `interrupt-unconfirmed` and emits `stopHarness`. An Archived session records the Turn's end and stays Archived. A queue behind the Turn stays, paused, as after any Interrupt.
  - **Didn't stop.** Closing would leave the work running, so Polaris doesn't say it stopped: the machine records only `InterruptUnconfirmed { sessionId, turnId, at }` (`Turn.interruptUnconfirmedAt`). The Turn stays `working` with its Harness attached and its approvals pending, so `SendTurn`, `Continue`, `Retry` and Archive are refused as for any Turn in flight. Another `Interrupt` asks the Harness again and starts no second grace. If the Harness ends the Turn after all, it ends as usual.
- **What closing proves, per Harness.** Claude Code closes the SDK query and waits up to five seconds for every child observed at that query's spawn boundary to exit. SDK EOF, no observed spawn, and a timeout are not confirmation. Closing a Codex thread only unsubscribes it from the shared app-server. OpenCode and ACP confirm an exclusive close only after their leased owner exits. Without `closeIfExclusive`, the runtime cannot confirm Stop by closing the session scope.
- **Forcing it.** `Interrupt { force: true }` is taken only for a Turn that didn't stop, and commits nothing. Its reactor (`forceStop`) asks the attachment to stop its own server (`HarnessSession.restartServer`: Codex stops the app-server Polaris started, OpenCode stops its server, an ACP session stops its agent process). Only after that owner confirms exit does the reactor signal `turn.interruptExpired { stopped: true }`: the Turn ends `interrupted` and the session goes Dormant with reason `interrupt-forced`. Every other session on that server lost its Harness with it and gets the recovery rule (`daemon.recover`, `stoppedFor: harness-restart`): a Turn in flight ends Interrupted and the session Needs You, the rest go Dormant (`harness-restarted`), and each resumes from its cursor on its next Turn. A server Polaris didn't start can't be restarted, and a restart can fail or go unconfirmed: the Turn stays in flight, and since the command was already acknowledged the reactor signals `turn.forceStopFailed { turnId, requestedAt }` (ENG-1181). The machine records one Error item on that Turn (`force-stop:<turnId>`, the same id each time) saying the server couldn't be restarted and to stop it yourself; it changes no Session State, and is ignored for another Turn, an earlier Stop or a Stop still inside its grace. A forced Stop already restarting the server says nothing more.
- **A restart** while a Stop is pending recovers the Turn like any working Turn (Interrupted, Needs You); the timer is not kept.

`Engine.interrupt.test.ts` covers the Engine with the fake Harness, `Engine.interruptForced.test.ts` a shared server (the Turn that didn't stop, the forced Stop and the session beside it); `Engine.interruptDrivers.test.ts` runs the Claude, Codex and OpenCode drivers against their fake Harnesses, each ignoring the interrupt.

## Model-based tests

`checkout.testing.ts` does the same for the Review Checkout machine: Steps are the checkout commands plus changes to the world the fake `ReviewCheckoutGit` answers from (the code host's head, a broken fetch, an edit in the checkout), each followed by what the reactor then does; `checkout.graph.slow.test.ts` replays one path to each of its 78 states and one per state-changing transition (292) against the Engine, comparing the checkout, the fake's world and every refusal. `Engine.reviewCheckouts.slow.test.ts` runs the real `ReviewCheckoutGit` over scratch repositories.

`session.testing.ts` wraps the machine in a test model for `xstate/graph`: abstract Steps a test can also drive against the real Engine (a command, something the fake Harness or the followed terminal UI reports, a Daemon restart), each followed by what the Engine then does on its own (opening the Harness, resuming it after the terminal, the fake's reply to an interrupt, or the grace running out when it says nothing: `interruptUnconfirmed` where closing stops the work, `interruptForced` where it doesn't and the user forces Stop), plus whether a Harness process is running. `session.graph.slow.test.ts` replays every generated path against the real Engine and the fake Harness (`testing.ts`), once with a Claude-like driver (sequential hand-off, terminal follower) and once with a Codex-like one (live co-attach). After every step the Engine's session (Session State, Turn in flight, last Turn status, pending approvals, Harness running) must equal the machine's, and so must the number of background tasks; at the end of every path each command the machine refuses must be refused by the Engine with the same reason, and a late approval request (for a Turn that ended) must change nothing in either. `SetModel` is a Step for its refusals only: it changes nothing the model observes, so it adds no states or transitions. `reportBackground` (the Harness reports a command still running) and `stopBackground` (`StopBackgroundTasks`; the fake answers by reporting none left) put background work in the observed state, which raised the counts from 29/135 and 35/182. The queue is in it too, one Turn deep (ENG-957): the Claude-like session is shared, so any `send` queues behind the Turn in flight; in the Codex-like one, which nobody shares, `queue` is a `SendFeedback`; `resumeQueue` starts a paused head.

| Driver | States (shortest paths) | State-changing transitions (one path each) |
|---|---|---|
| Claude (sequential hand-off) | 61 | 469 |
| Codex (live co-attach) | 74 | 674 |

Each driver has two Limited → Working paths for an admitted native background report: with and without an already reported background task. Replay uses the model's wall time for Harness reset hints while sleeps stay live. The default hint is in the future; focused paths check that past and malformed hints leave the Turn Interrupted and the reset unknown.

`requestAttach` and `requestGrant` also drive Daemon-owned inspector and Grant Approvals through the machine.

Simple paths are too many to replay, so every transition is covered instead. Not replayed: `idle.timeout` (the Engine's timer; covered by `Engine.test.ts`) and `session.fail` (a failing Worktree or Harness open). `session.test.ts` checks the machine on its own: all nine Session States are reachable, the rebuild-from-fold property, the guards, recovery and effects.

When you change the lifecycle: change `session.ts`, then `session.testing.ts` if a new Step or Engine follow-up is needed, update the counts above and in `session.test.ts`, and keep this diagram in step.

Worktree setup is Turn-less Host work. `session.setup` records its bounded card;
a running setup refuses send/continue/retry. It starts only at a Session
boundary and failure enters Failed. Restart marks an unfinished card failed
without inventing a Turn; the next dispatch may rerun setup.

Accepted input that races an autonomous Turn ending is delivered to a fresh user Turn through `turn.send`. Deferred prompts have a per-Session arrival-order lane: they wait behind a working Turn and never steer into an unrelated user Turn. Waiting subscribes only to the target's TurnEnded after checkpoint preparation, then rechecks the folded status. The lane releases the reactor lock during the wait, so Interrupt can reach the Harness. Lane retirement removes an empty queue synchronously; an old fiber cannot remove a replacement lane. Deferred restarts use the `turn.deliver` engine signal and its effects rather than deciding lifecycle in the supervisor. Archive, a missing Session or closed event stream, and Harness exit release waits and visibly refuse all remaining queued input. If the machine refuses a prompt, its original Turn records the prompt and an Error with the refusal reason; live streams and snapshots include both. Native Turn aliases are removed at TurnEnded, retaining only live child routing until SubagentEnded.

Data Source Approvals use `data.approvalRequested` with credential-free target metadata. The machine ignores stale Turns, deduplicates a pending target, and refuses Answer/Provided decisions. RespondToApproval remains the only decision command. The reactor consumes Data decisions locally and never forwards them to a Harness. Bounded MCP waits do not withdraw a pending request.


Data write cards use `data.approvalRequested` with `ApprovalRequest.dataWrite` after the dry run
has rolled back. The machine refuses Harness-authored write metadata and duplicate pending
fingerprints. Only Allow/Deny decisions apply; the reactor never forwards these decisions to
a Harness. The existing Turn-end and recovery withdrawals deny pending write cards. Durable
one-shot execution receipts live in the Data approval projection; no reusable source grant is
created by a write decision. See `data_writes` in the Quint specification.

<!-- Session Grant authorization and budget behavior from sessionGrants.ts and sessionGrantPolicy.ts -->

Session Grants (ADR 0119) start at `read` + `comment`. `grant.approvalRequested`
enters Needs You only on the Turn in flight, without consulting the Harness permission mode.
Only the user answers, with Allow once, always for this session or always for this Workspace;
`SessionGrantRemembered` commits with the answer. Other sessions outside the Starter chain
need a fresh Turn/stop Approval each time. These decisions never reach the Harness.

`SessionCreated.starter` is immutable (older events decode as User). Starting or Working
sessions spend a slot against every Starter ancestor; Idle, Needs You, Limited, In Terminal,
Dormant, Failed, Archived and Constellation Workers do not. Admission and wake-up checks run
inside the store commit lock. The default limit is five; `SetSessionStartLimit` sets a session
override and `HostSessionStartLimitChanged` records the Host default. Only the user raises limits.
A Harness wake-up that cannot fit fails through `session.fail`; it never overruns the budget.
