module constellations {
  const TASKS: Set[int]
  const SESSIONS: Set[int]
  const IDS: Set[int]
  const OWNER: str
  const CAPACITY: int

  // `round`: the Round a fix Task belongs to (ADR 0122); 0 for a Task that runs every Round.
  type Task = { declared: bool, deps: Set[int], parent: int, gate: bool, canceled: bool, revision: int, round: int }
  type Attempt = { task: int, session: int, status: str, ref: int, revision: int, claimRev: int, sha: int, rejectionReason: str, mergeBase: str, round: int }
  // `auto`: the exit condition reads the Round's Claims, so the fold checks it with the Accept.
  // `command`: the Daemon runs a command to read it. `run`: the recorded, unread run of the Round
  // (-1: none), started on the accepted Attempts `runOn` at the checkout head `runHead`; `runs` numbers them.
  // `spawned`: the run's process is recorded too. A run is recorded first, with nothing spawned.
  // `bar`: what a count condition allows, at most `atMost` open records of Severity rank `severity`
  // (0 is Critical, a higher rank counts more records) or worse; nothing reads it for the other kinds.
  type Bar = { severity: int, atMost: int }
  type Loop = { cap: int, bar: Bar, round: int, status: str, checked: bool, handed: bool, auto: bool,
    command: bool, runId: int, runs: int, runOn: Set[int], runHead: int, spawned: bool }
  type Delivery = { id: int, lead: int }
  type Recovery = { attempt: int, interruption: int }
  type WatchKey = { id: int, navigator: int, final: bool, turns: Set[int], since: int, prompt: int }
  type WatchExecution = { key: WatchKey, state: str, received: bool, notified: bool }
  type WatchPage = { signals: int, questions: Set[int], recoveredSignals: int, more: bool }
  type WatchReceipt = { navigator: int, turns: Set[int], steered: bool, watch: int, at: int, retry: int, page: WatchPage }
  pure val wholeWatch: WatchPage = { signals: -1, questions: Set(), recoveredSignals: 0, more: false }
  type SteerKey = { id: int, navigator: int, turn: int, turns: Set[int] }
  type SteerIntent = { key: SteerKey, ends: int -> int, questions: Set[int], signals: int, at: int, proof: bool, more: bool }
  type SteerReceipt = { key: SteerKey, outcome: str }
  type EventKind =
    | TaskDeclared({ task: int, deps: Set[int], parent: int, gate: bool })
    | TaskEdited({ task: int, deps: Set[int], parent: int, gate: bool })
    | TaskCanceled(int)
    | AttemptStarted({ task: int, session: int, ref: int, mergeBase: str })
    | AttemptProgressed(int)
    | AttemptClaimed({ attempt: int, sha: int, disposed: bool })
    | ClaimApproved(int)
    | ClaimHandedUp(int)
    | AttemptBlocked({ attempt: int, on: Set[int] })
    | AttemptUnblocked({ attempt: int, cause: str, turn: bool, fresh: bool })
    | AttemptNudged(int)
    | AttemptAccepted({ attempt: int, sha: int })
    | AttemptRejected({ attempt: int, reason: str })
    | FirstTurnStarted(int)
    | AttemptSettled({ attempt: int, outcome: str, stale: bool, commanded: bool, kind: str })
    | GatePromoted(int)
    | LeadHandoverRequested({ id: int, from: int })
    | LeadHandoverCancelled(int)
    | LeadChanged({ to: int, request: int })
    | AttemptInterrupted({ attempt: int, interruption: int, eligible: bool })
    | AttemptStale(int)
    | AttemptFresh(int)
    | WorkerInputDelivered({ id: int, session: int })
    // An operator message held for Task `task`'s next Attempt after `after` (ENG-1145), and its route.
    | MessageHeld({ id: int, task: int, after: int })
    | MessageRouted({ id: int, session: int, attempt: int })
    | ConstellationStateChanged(str)
    | ConstellationPaused(str)
    | OperatorWorkerInput({ id: int, by: str, shared: bool })
    | NotificationQueued({ id: int, kind: str })
    | LeadNotified({ ids: Set[int], lead: int, steered: bool, audit: Set[int], slots: Set[int] })
    | OutboxApplied(int)
    | AttemptRecoveryContinued(Recovery)
    | ResourceDeclared(int)
    | ResourceLeaseQueued(int)
    | ResourceLeased(int)
    | ResourceReleased(int)
    | ResourceLeaseCanceled(int)
    | ResourceRemoved
    | LogbookNoted({ task: int, attempt: int, author: str })
    | InspectionStarted({ attempt: int, sha: int, accept: bool })
    | InspectionRecorded({ inspection: int, route: str })
    | InspectionEnded({ inspection: int, cause: str })
    | NavigatorAttached(int)
    | NavigatorReleased({ session: int, reason: str, finalWatch: bool })
    | LeadTurnEnded({ id: int, at: int, reply: bool, ceiling: bool })
    | LeadTurnReopened(int)
    | LeadReplyInput(int)
    | NavigatorMessaged
    // The Lead's Harness question was answered or withdrawn; the flags say which snapshots had named it.
    | NavigatorSignalWithdrawn({ prepared: bool, retried: bool })
    | LeadProseCandidate(int)
    | LeadProseChecked(int)
    | NavigatorProseQuestion(int)
    | NavigatorWatched(WatchReceipt)
    | WatchSteerPrepared(SteerIntent)
    | WatchSteerSettled(SteerReceipt)
    | WatchTurnStarted({ key: WatchKey, commanded: bool, clean: bool })
    | WatchTurnEnded({ key: WatchKey, state: str })
    | WatchTurnSuperseded(int)
    | FinalWatchNotified(int)
    | QuestionEscalated(int)
    | QuestionAnswered({ id: int, by: str })
    | LoopDeclared({ task: int, cap: int, auto: bool, command: bool, bar: Bar })
    | LoopDropped(int)
    // `basis`, `head`: the Round's accepted Attempts and the checkout head the reading is of (-1: none).
    | LoopChecked({ task: int, round: int, met: bool, ran: bool, runId: int, basis: Set[int], tip: int })
    | LoopCheckStarted({ task: int, round: int, runId: int, basis: Set[int], tip: int, replaces: int })
    // The run's process exists, held; then the command is let run. `outcome`: "ended" (its process
    // was this run's and was killed), "orphaned" (nothing signalled) or "unspawned" (no process).
    | LoopCheckSpawned({ task: int, round: int, runId: int })
    | LoopCheckSettled({ task: int, round: int, runId: int, outcome: str })
    | LoopRoundStarted({ task: int, round: int })
    | LoopExited({ task: int, round: int })
    | LoopStopped({ task: int, round: int, cause: str })
    | LoopCapRaised({ task: int, cap: int })
    | LoopTightened({ task: int, round: int, bar: Bar })
    | LoopRecheckRequested({ task: int, round: int })
    | LoopEnded({ task: int, round: int })
    | LoopHandedUp({ task: int, round: int })
    | FixMapped({ task: int, round: int })
    | RoundStamped({ attempt: int, round: int })
  type Inspection = { attempt: int, sha: int, accept: bool, state: str }
  // A held message: its Task, the settled Attempt it was sent to, and its route (-1: none yet).
  type Hold = { task: int, after: int, session: int, attempt: int }
  type Event = { host: str, kind: EventKind }
  type View = {
    tasks: int -> Task, attempts: List[Attempt], lead: int, state: str, pausedBy: str, pausedStarts: Set[int],
    handoverRequest: int, handoverFrom: int, stale: Set[int], inputs: List[{ id: int, session: int }],
    operatorInputs: int -> bool,
    approvals: List[int], handups: List[int], nudges: List[int], firstTurns: List[int], earlyInputs: Set[int],
    blocks: int -> Set[int],
    promotions: List[int], notes: int -> str, deliveries: List[Delivery], steers: int, audited: Set[int],
    slotAudited: Set[int],
    proofs: Set[{ attempt: int, interruption: int }],
    applied: List[int], recoveries: List[Recovery], waiters: List[int],
    holders: Set[int], requests: List[int], grants: List[int], capacity: int, canceled: Set[int],
    inspections: List[Inspection],
    leases: Set[int],
    navigator: int, finalNav: int, unwatched: Set[int], watched: Set[int], watches: int, routed: Set[int], finalQuestions: Set[int],
    endTimes: int -> int, ceilingTurns: Set[int], replyTurns: Set[int], proseCandidates: Set[int], navSignal: int,
    watchExecutions: int -> WatchExecution, lastWatch: int,
    steer: SteerIntent, reopened: Set[int], lateReplies: Set[int],
    retryWatch: int, retryTurns: Set[int], retryQuestions: Set[int], retrySignals: int, pageMore: bool,
    escalated: Set[int], answers: int -> str,
    loops: int -> Loop,
    holds: int -> Hold,
  }
  type PlanOp = Add({ task: int, deps: Set[int], parent: int, gate: bool })
    | MakeLoop({ task: int, cap: int, auto: bool, command: bool, bar: Bar })
    | Edit({ task: int, deps: Set[int], parent: int, gate: bool, revision: int })
    | Cancel({ task: int, revision: int })
  type Remote = { attempt: int, sha: int }

  // A Stopped notice for Attempt a is notification STOPPED + a, apart from the settle ids (10 + 2a).
  pure val STOPPED = 100
  pure val emptyTask = { declared: false, deps: Set(), parent: -1, gate: false, canceled: false, revision: 0, round: 0 }
  pure val noSteer: SteerIntent = {
    key: { id: -1, navigator: -1, turn: -1, turns: Set() }, ends: Map(), questions: Set(), signals: 0, at: 0, proof: false, more: false,
  }
  pure val empty: View = {
    tasks: TASKS.mapBy(_ => emptyTask), attempts: [], lead: 0, state: "planning", pausedBy: "", pausedStarts: Set(),
    handoverRequest: -1, handoverFrom: -1, stale: Set(), inputs: [], operatorInputs: Map(),
    approvals: [], handups: [], nudges: [], firstTurns: [], earlyInputs: Set(),
    blocks: Map(),
    proofs: Set(),
    promotions: [], notes: Map(), deliveries: [], steers: 0, audited: Set(), slotAudited: Set(), applied: [], recoveries: [],
    waiters: [], holders: Set(), requests: [], grants: [], capacity: CAPACITY, canceled: Set(), leases: Set(),
    inspections: [], loops: Map(), holds: Map(),
    navigator: -1, finalNav: -1, unwatched: Set(), watched: Set(), watches: 0, routed: Set(), finalQuestions: Set(),
    endTimes: Map(), ceilingTurns: Set(), replyTurns: Set(), proseCandidates: Set(), navSignal: 0, escalated: Set(), answers: Map(),
    steer: noSteer, reopened: Set(), lateReplies: Set(), retryWatch: -1, retryTurns: Set(), retryQuestions: Set(), retrySignals: 0, pageMore: false,
    watchExecutions: Map(), lastWatch: -1,
  }
// The event log is durable; projections and pending notification IDs are always re-folded.
  pure def claimable(v: View, a: int, sha: int): bool = v.attempts.indices().contains(a) and
    (v.attempts[a].status == "working" or v.attempts[a].status == "review" and v.attempts[a].sha != sha)
  // A head an earlier Attempt on the same Task had sent back; claiming it again needs a disposition.
  pure def rejectedHead(v: View, a: int, sha: int): bool = v.attempts.indices().exists(r =>
    r != a and v.attempts[r].task == v.attempts[a].task and v.attempts[r].status == "rejected" and v.attempts[r].sha == sha)
  pure def has(xs: List[int], x: int): bool = xs.indices().exists(i => xs[i] == x)
  pure def active(a: Attempt): bool = Set("working", "blocked", "review").contains(a.status)
  pure def change(v: View, a: int, status: str, sha: int): View = {
    ...v, attempts: v.attempts.replaceAt(a, {
      ...v.attempts[a], status: status, sha: sha, revision: v.attempts[a].revision + 1,
    }),
  }
  // The revision a Claim made: a review from then on saw it, whatever bumped the Attempt since.
  pure def claimedAt(v: View, a: int): View = {
    ...v, attempts: v.attempts.replaceAt(a, { ...v.attempts[a], claimRev: v.attempts[a].revision }),
  }
  // An Inspection's outcome; like every Inspection event it bumps its Attempt's revision.
  pure def settleInspection(v: View, i: int, state: str): View = {
    val a = v.inspections[i].attempt
    { ...change(v, a, v.attempts[a].status, v.attempts[a].sha),
      inspections: v.inspections.replaceAt(i, { ...v.inspections[i], state: state }) }
  }
  pure def apply(v: View, e: EventKind): View = match e {
    | TaskDeclared(p) => { ...v, tasks: v.tasks.set(p.task, {
        declared: true, deps: p.deps, parent: p.parent, gate: p.gate, canceled: false, revision: 1, round: 0,
      }) }
    | TaskEdited(p) => { ...v, tasks: v.tasks.set(p.task, {
        ...v.tasks.get(p.task), deps: p.deps, parent: p.parent, gate: p.gate, revision: v.tasks.get(p.task).revision + 1,
      }) }
    | TaskCanceled(t) => { ...v, tasks: v.tasks.set(t, {
        ...v.tasks.get(t), canceled: true, revision: v.tasks.get(t).revision + 1,
      }), blocks: v.blocks.keys().mapBy(a => v.blocks.get(a).exclude(Set(t))) }
    | AttemptStarted(p) => { ...v,
      pausedStarts: if (v.state == "paused") v.pausedStarts.union(Set(v.attempts.length())) else v.pausedStarts,
      attempts: v.attempts.append({
        task: p.task, session: p.session, ref: p.ref, status: "working", revision: 1, claimRev: -1, sha: -1, rejectionReason: "", mergeBase: p.mergeBase,
        round: if (holder(v, p.task) >= 0) v.loops.get(holder(v, p.task)).round else 0,
      }) }
    | AttemptProgressed(a) => { ...change(v, a, v.attempts[a].status, v.attempts[a].sha), leases: v.leases.exclude(Set(a)) }
    | AttemptClaimed(p) => { ...claimedAt(change(v, p.attempt, "review", p.sha), p.attempt),
        approvals: v.approvals.select(a => a != p.attempt),
        handups: v.handups.select(a => a != p.attempt), nudges: v.nudges.select(a => a != p.attempt) }
    | ClaimApproved(a) => { ...change(v, a, v.attempts[a].status, v.attempts[a].sha), approvals: v.approvals.append(a) }
    | ClaimHandedUp(a) => { ...change(v, a, v.attempts[a].status, v.attempts[a].sha), handups: v.handups.append(a), navSignal: v.navSignal + (if (v.navigator >= 0) 1 else 0) }
    | AttemptBlocked(p) => { ...change(v, p.attempt, "blocked", v.attempts[p.attempt].sha), blocks: v.blocks.put(p.attempt, p.on), leases: v.leases.exclude(Set(p.attempt)) }
    | AttemptUnblocked(p) => { ...change(v, p.attempt, "working", v.attempts[p.attempt].sha), blocks: v.blocks.keys().exclude(Set(p.attempt)).mapBy(a => v.blocks.get(a)), nudges: v.nudges.select(a => a != p.attempt),
        leases: v.leases.exclude(Set(p.attempt)) }
    | AttemptNudged(a) => { ...change(v, a, v.attempts[a].status, v.attempts[a].sha), nudges: v.nudges.append(a), leases: v.leases.exclude(Set(a)) }
    | AttemptAccepted(p) => change(v, p.attempt, "accepted", p.sha)
    | AttemptRejected(p) => {
        val changed = change(v, p.attempt, "rejected", v.attempts[p.attempt].sha)
        { ...changed, attempts: changed.attempts.replaceAt(p.attempt, {
          ...changed.attempts[p.attempt], rejectionReason: p.reason,
        }) }
      }
    | FirstTurnStarted(a) => { ...v, firstTurns: v.firstTurns.append(a), leases: v.leases.exclude(Set(a)) }
    | AttemptSettled(p) => change(v, p.attempt, p.outcome, v.attempts[p.attempt].sha)
    | GatePromoted(t) => { ...v, promotions: v.promotions.append(t), tasks: v.tasks.set(t, { ...v.tasks.get(t), revision: v.tasks.get(t).revision + 1 }) }
    | LeadHandoverRequested(p) => { ...v, handoverRequest: p.id, handoverFrom: p.from, navSignal: v.navSignal + (if (v.navigator >= 0) 1 else 0) }
    | LeadHandoverCancelled(id) => if (v.handoverRequest == id) { ...v, handoverRequest: -1, handoverFrom: -1 } else v
    | LeadChanged(p) => { ...v, lead: p.to, handoverRequest: -1, handoverFrom: -1, navSignal: v.navSignal + (if (v.navigator >= 0) 1 else 0) }
    | AttemptInterrupted(p) => { ...v, proofs: if (p.eligible) v.proofs.union(Set({ attempt: p.attempt, interruption: p.interruption })) else v.proofs,
        leases: if (p.interruption >= 2 and v.recoveries.indices().exists(r => v.recoveries[r].attempt == p.attempt)) v.leases.union(Set(p.attempt)) else v.leases }
    | AttemptStale(a) => { ...v, stale: v.stale.union(Set(a)) }
    | AttemptFresh(a) => { ...v, stale: v.stale.exclude(Set(a)) }
    | WorkerInputDelivered(p) => { ...v, inputs: v.inputs.append(p),
        leases: v.leases.filter(a => v.attempts[a].session != p.session),
        earlyInputs: v.earlyInputs.union(v.attempts.indices().filter(a =>
          v.attempts[a].session == p.session and v.attempts[a].status == "working"
          and not(has(v.firstTurns, a)))) }
    | MessageHeld(p) => { ...v, holds: v.holds.put(p.id, { task: p.task, after: p.after, session: -1, attempt: -1 }) }
    | MessageRouted(p) => if (v.holds.keys().contains(p.id))
        { ...v, holds: v.holds.set(p.id, { ...v.holds.get(p.id), session: p.session, attempt: p.attempt }) } else v
    | ConstellationStateChanged(s) => { ...v, state: s, pausedBy: "", pausedStarts: Set() }
    | ConstellationPaused(by) => { ...v, state: "paused", pausedBy: by,
        pausedStarts: if (v.state == "paused") v.pausedStarts else Set() }
    | OperatorWorkerInput(p) => { ...v, operatorInputs: v.operatorInputs.put(p.id, p.by == "user" and not(p.shared)) }
    | NotificationQueued(p) => { ...v, notes: v.notes.put(p.id, p.kind),
        routed: if (p.kind == "navigator_question" and v.navigator >= 0) v.routed.union(Set(p.id)) else v.routed,
        leases: if (p.kind == "stopped") v.leases.union(Set(p.id - STOPPED)) else v.leases }
    | LeadNotified(p) => { ...v, deliveries: p.ids.fold(v.deliveries, (acc, id) => acc.append({ id: id, lead: p.lead })),
        steers: v.steers + (if (p.steered) 1 else 0), audited: v.audited.union(p.audit),
        slotAudited: v.slotAudited.union(p.slots) }
    | OutboxApplied(id) => { ...v, applied: v.applied.append(id) }
    | AttemptRecoveryContinued(p) => { ...v, recoveries: v.recoveries.append(p), leases: v.leases.exclude(Set(p.attempt)) }
    | ResourceDeclared(capacity) => { ...v, capacity: capacity }
    | ResourceRemoved => { ...v, capacity: 0 }
    | ResourceLeaseQueued(id) => { ...v, waiters: v.waiters.append(id), requests: v.requests.append(id) }
    | ResourceLeased(id) => { ...v, holders: v.holders.union(Set(id)), waiters: v.waiters.slice(1, v.waiters.length()), grants: v.grants.append(id) }
    | ResourceReleased(id) => { ...v, holders: v.holders.exclude(Set(id)) }
    | ResourceLeaseCanceled(id) => { ...v, waiters: v.waiters.select(waiter => waiter != id), canceled: v.canceled.union(Set(id)) }
    | LogbookNoted(_) => v
    | InspectionStarted(p) => { ...change(v, p.attempt, v.attempts[p.attempt].status, v.attempts[p.attempt].sha),
        inspections: v.inspections.append({ attempt: p.attempt, sha: p.sha, accept: p.accept, state: "pending" }) }
    | InspectionRecorded(p) => settleInspection(v, p.inspection, if (p.route == "lead") "approved" else p.route)
    | InspectionEnded(p) => settleInspection(v, p.inspection, if (p.cause == "lost") "lost" else "superseded")
    | NavigatorAttached(s) => { ...v, navigator: s, proseCandidates: Set() }
    // A new completion releases authority but leaves one final watch due.
    | NavigatorReleased(p) => if (p.finalWatch)
        { ...v, navigator: -1, finalNav: p.session, finalQuestions: v.routed, routed: Set(), proseCandidates: Set() }
      else { ...v, navigator: -1, unwatched: Set(), routed: Set(), navSignal: 0, endTimes: Map(), ceilingTurns: Set(), proseCandidates: Set() }
    | LeadTurnEnded(p) => if (v.navigator >= 0) { ...v, unwatched: v.unwatched.union(Set(p.id)),
        endTimes: v.endTimes.put(p.id, p.at),
        ceilingTurns: if (p.ceiling) v.ceilingTurns.union(Set(p.id)) else v.ceilingTurns, replyTurns: if (p.reply) v.replyTurns.union(Set(p.id)) else v.replyTurns } else v
    | LeadReplyInput(id) => { ...v, replyTurns: v.replyTurns.union(Set(id)),
        lateReplies: if (v.unwatched.exclude(v.replyTurns).contains(id)) v.lateReplies.union(Set(id)) else v.lateReplies }
    | LeadTurnReopened(id) => if (v.navigator >= 0) { ...v, unwatched: v.unwatched.exclude(Set(id)),
        watched: v.watched.exclude(Set(id)), endTimes: v.endTimes.keys().exclude(Set(id)).mapBy(t => v.endTimes.get(t)),
        ceilingTurns: v.ceilingTurns.exclude(Set(id)), proseCandidates: v.proseCandidates.exclude(Set(id)),
        reopened: v.reopened.union(Set(id)), retryTurns: v.retryTurns.exclude(Set(id)) } else v
    | NavigatorMessaged => { ...v, navSignal: v.navSignal + (if (v.navigator >= 0) 1 else 0) }
    | NavigatorSignalWithdrawn(p) => { ...v, navSignal: v.navSignal - 1,
        steer: if (p.prepared) { ...v.steer, signals: v.steer.signals - 1 } else v.steer,
        retrySignals: if (p.retried) v.retrySignals - 1 else v.retrySignals }
    | LeadProseCandidate(id) => { ...v, proseCandidates: v.proseCandidates.union(Set(id)) }
    | LeadProseChecked(id) => { ...v, proseCandidates: v.proseCandidates.exclude(Set(id)) }
    | NavigatorProseQuestion(id) => { ...v, proseCandidates: v.proseCandidates.exclude(Set(id)), navSignal: v.navSignal + (if (v.navigator >= 0) 1 else 0) }
    | NavigatorWatched(p) => if (p.steered and v.finalNav >= 0) v else coverWatchPage(v, p)
    | WatchSteerPrepared(p) => { ...v, steer: p, reopened: Set(), lateReplies: Set(),
        retryWatch: -1, retryTurns: Set(), retryQuestions: Set(), retrySignals: 0 }
    | WatchSteerSettled(p) => settleSteer(v, p.outcome)
    | WatchTurnStarted(p) => {
        val id = p.key.id
        val turn = if (v.watchExecutions.keys().contains(id)) v.watchExecutions.get(id)
          else { key: p.key, state: "none", received: false, notified: false }
        { ...v, lastWatch: id, watchExecutions: v.watchExecutions.put(id, { ...turn, state: "working" }) }
      }
    | WatchTurnEnded(p) => if (v.watchExecutions.keys().contains(p.key.id)) {
        ...v, watchExecutions: v.watchExecutions.set(p.key.id, { ...v.watchExecutions.get(p.key.id), state: p.state }),
      } else v
    | WatchTurnSuperseded(id) => if (v.lastWatch == id) { ...v, lastWatch: -1 } else v
    | FinalWatchNotified(id) => if (v.watchExecutions.keys().contains(id)) {
        ...v, watchExecutions: v.watchExecutions.set(id, { ...v.watchExecutions.get(id), notified: true }),
      } else v
    | QuestionEscalated(id) => { ...v, escalated: v.escalated.union(Set(id)), navSignal: v.navSignal + (if (v.navigator >= 0) 1 else 0) }
    | QuestionAnswered(p) => { ...v, answers: v.answers.put(p.id, p.by), routed: v.routed.exclude(Set(p.id)), finalQuestions: v.finalQuestions.exclude(Set(p.id)) }
    // Loops (ADR 0122): no Loop event touches a Task's deps or parent, so Rounds never change an edge.
    | LoopDeclared(p) => { ...v, loops: v.loops.put(p.task,
        if (v.loops.keys().contains(p.task)) { ...v.loops.get(p.task), cap: p.cap, bar: p.bar, auto: p.auto, command: p.command }
        else { cap: p.cap, bar: p.bar, round: 1, status: "running", checked: false, handed: false, auto: p.auto,
          command: p.command, runId: -1, runs: 0, runOn: Set(), runHead: -1, spawned: false }) }
    | LoopDropped(t) => { ...v, loops: v.loops.keys().exclude(Set(t)).mapBy(l => v.loops.get(l)) }
    // A run is read once: the reading that names it clears it. A reading that names no run (the
    // check did not run) leaves a recorded run in place until it is settled.
    | LoopChecked(p) => setLoop(v, p.task, if (p.runId < 0) { ...v.loops.get(p.task), checked: true }
        else { ...v.loops.get(p.task), checked: true, runId: -1, runOn: Set(), runHead: -1, spawned: false })
    | LoopCheckStarted(p) => setLoop(v, p.task, { ...v.loops.get(p.task), runId: p.runId, runs: p.runId + 1, runOn: p.basis, runHead: p.tip, spawned: false })
    | LoopCheckSpawned(p) => setLoop(v, p.task, { ...v.loops.get(p.task), spawned: true })
    // A run nothing read is over: a restart settled it, in whatever status its Loop is.
    | LoopCheckSettled(p) => setLoop(v, p.task, { ...v.loops.get(p.task), runId: -1, runOn: Set(), runHead: -1, spawned: false })
    | LoopRoundStarted(p) => setLoop(v, p.task, { ...v.loops.get(p.task), round: p.round, status: "running", checked: false, handed: false })
    | LoopExited(p) => setLoop(v, p.task, { ...v.loops.get(p.task), status: "exited" })
    | LoopStopped(p) => { ...setLoop(v, p.task, { ...v.loops.get(p.task), status: if (p.cause == "cap") "capped" else "unchecked" }),
        navSignal: v.navSignal + (if (v.navigator >= 0) 1 else 0) }
    | LoopCapRaised(p) => setLoop(v, p.task, { ...v.loops.get(p.task), cap: p.cap })
    | LoopTightened(p) => setLoop(v, p.task, { ...v.loops.get(p.task), bar: p.bar })
    | LoopRecheckRequested(p) => setLoop(v, p.task, { ...v.loops.get(p.task), status: "running", checked: false, handed: false })
    | LoopEnded(p) => setLoop(v, p.task, { ...v.loops.get(p.task), status: "ended", handed: false })
    | LoopHandedUp(p) => { ...setLoop(v, p.task, { ...v.loops.get(p.task), handed: true }), navSignal: v.navSignal + (if (v.navigator >= 0) 1 else 0) }
    | FixMapped(p) => { ...v, tasks: v.tasks.set(p.task, { ...v.tasks.get(p.task), round: p.round }) }
    // The runtime's own stamp on an Attempt; the fold derives the Round, and `roundStampsMatch` compares.
    | RoundStamped(_) => v
  }
  pure def coverWatchPage(v: View, p: WatchReceipt): View = {
    val page = p.page
    val turns = v.unwatched.exclude(p.turns)
    { ...v, unwatched: turns, watched: v.watched.union(p.turns),
      watches: v.watches + 1, finalNav: if (page.more) v.finalNav else -1,
      routed: if (page.signals < 0) Set() else v.routed.exclude(page.questions),
      finalQuestions: if (page.signals < 0) Set() else v.finalQuestions.exclude(page.questions),
      navSignal: if (page.signals < 0) 0 else v.navSignal - page.signals,
      endTimes: turns.mapBy(id => v.endTimes.get(id)), ceilingTurns: v.ceilingTurns.intersect(turns),
      pageMore: page.more, retryWatch: if (page.more) v.retryWatch else -1,
      retryTurns: if (page.more) v.retryTurns.exclude(p.turns) else Set(),
      retryQuestions: if (page.more) v.retryQuestions.exclude(page.questions) else Set(),
      retrySignals: if (page.more) v.retrySignals - page.recoveredSignals else 0,
      watchExecutions: if (v.watchExecutions.keys().contains(p.watch))
        v.watchExecutions.set(p.watch, { ...v.watchExecutions.get(p.watch), received: true }) else v.watchExecutions }
  }
  // A receipt can cover only the captured Turn ends; a Continue can replace even an identical end time.
  pure def steerEnds(v: View): Set[int] = v.steer.ends.keys().intersect(v.unwatched).exclude(v.reopened)
    .filter(id => v.endTimes.get(id) == v.steer.ends.get(id))
  pure def settleSteer(v: View, outcome: str): View = {
    val ends = steerEnds(v)
    val accepted = outcome == "accepted"
    val recovered = outcome == "recovered"
    // The text showed a late reply as a routine end: acceptance leaves it owed, recovery retries it.
    val covered = if (accepted) ends.exclude(v.lateReplies) else if (recovered) ends.exclude(v.replyTurns) else Set()
    { ...v, steer: noSteer, reopened: Set(), lateReplies: Set(),
      unwatched: v.unwatched.exclude(covered), watched: v.watched.union(covered),
      endTimes: v.endTimes.keys().exclude(covered).mapBy(id => v.endTimes.get(id)),
      ceilingTurns: v.ceilingTurns.exclude(covered),
      routed: if (accepted) v.routed.exclude(v.steer.questions) else v.routed,
      finalQuestions: if (accepted) v.finalQuestions.exclude(v.steer.questions) else v.finalQuestions,
      navSignal: if (accepted) v.navSignal - v.steer.signals else v.navSignal,
      watches: v.watches + (if (accepted) 1 else 0),
      retryWatch: if (recovered) v.steer.key.id else v.retryWatch,
      retryTurns: if (recovered) ends.intersect(v.replyTurns) else v.retryTurns,
      retryQuestions: if (recovered) v.steer.questions else v.retryQuestions,
      retrySignals: if (recovered) v.steer.signals else v.retrySignals,
      pageMore: if (accepted or recovered) v.steer.more else v.pageMore,
    }
  }
  pure def setLoop(v: View, l: int, loop: Loop): View = { ...v, loops: v.loops.put(l, loop) }
  pure def foldEvents(events: List[Event]): View = events.foldl(empty, (v, e) => apply(v, e.kind))
  // Set folds have no order: the latest Attempt is the greatest index on the Task, not the last visited.
  pure def latest(v: View, t: int): int = v.attempts.indices().fold(-1, (acc, i) => if (v.attempts[i].task == t and i > acc) i else acc)
  // The Task's unrouted holds, routed to the Attempt `a` on Session `s` that starts with them.
  pure def routedHolds(v: View, t: int, s: int, a: int): List[EventKind] =
    v.holds.keys().filter(id => v.holds.get(id).task == t and v.holds.get(id).session < 0)
      .fold([], (acc, id) => acc.append(MessageRouted({ id: id, session: s, attempt: a })))
  // Parent closure is bounded by TASKS; the wire supports arbitrary finite depth.
  pure def children(v: View, t: int): Set[int] = TASKS.filter(c =>
    v.tasks.get(c).declared and not(v.tasks.get(c).canceled) and v.tasks.get(c).parent == t)
  pure def descendants(v: View, t: int): Set[int] = TASKS.fold(children(v, t), (acc, _) =>
    acc.union(acc.fold(Set(), (out, c) => out.union(children(v, c)))))
  pure def lineage(v: View, t: int): Set[int] = if (v.tasks.get(t).parent < 0) Set() else TASKS.fold(
    Set(v.tasks.get(t).parent), (acc, _) =>
      acc.union(acc.fold(Set(), (out, p) => if (v.tasks.keys().contains(p) and v.tasks.get(p).parent >= 0)
        out.union(Set(v.tasks.get(p).parent)) else out)))
  pure def effectiveDeps(v: View, t: int): Set[int] = lineage(v, t).fold(v.tasks.get(t).deps,
    (acc, p) => if (v.tasks.keys().contains(p)) acc.union(v.tasks.get(p).deps) else acc)
  // --- Loops (ADR 0122) ---
  pure def isLoop(v: View, t: int): bool = v.loops.keys().contains(t)
  // The Loop that holds a Task, by ancestry; -1 for none. A Loop does not hold itself.
  pure def holder(v: View, t: int): int = lineage(v, t).fold(-1, (acc, p) => if (isLoop(v, p)) p else acc)
  // Rounds have begun: a Round past the first, or an Attempt on any Task under the Loop.
  pure def loopStarted(v: View, l: int): bool = isLoop(v, l) and v.loops.get(l).round > 1
    or v.attempts.indices().exists(a => lineage(v, v.attempts[a].task).contains(l))
  // An ended Loop no longer counts Rounds: it reads as a plain Parent.
  pure def counting(v: View, l: int): bool = isLoop(v, l) and v.loops.get(l).status != "ended"
  // An accepted Attempt from an earlier Round no longer counts; a fix Task's acceptance stands.
  pure def staleRound(v: View, t: int, a: int): bool = v.tasks.get(t).round == 0
    and counting(v, holder(v, t)) and v.attempts[a].round != v.loops.get(holder(v, t)).round
  // The Tasks that carry Attempts in the Loop's current Round: its leaves, less other Rounds' fix Tasks.
  pure def roundTasks(v: View, l: int): Set[int] = TASKS.filter(t => v.tasks.get(t).declared
    and not(v.tasks.get(t).canceled) and lineage(v, t).contains(l) and children(v, t) == Set()
    and (v.tasks.get(t).round == 0 or v.tasks.get(t).round == v.loops.get(l).round))
  // Every Task the Round runs has an accepted Attempt that started in this Round.
  pure def roundComplete(v: View, l: int): bool = roundTasks(v, l) != Set() and roundTasks(v, l).forall(t =>
    latest(v, t) >= 0 and v.attempts[latest(v, t)].status == "accepted"
    and v.attempts[latest(v, t)].round == v.loops.get(l).round)
  pure def checkDue(v: View, l: int): bool = isLoop(v, l) and not(v.tasks.get(l).canceled)
    and v.loops.get(l).status == "running" and not(v.loops.get(l).checked) and roundComplete(v, l)
  // What a reading of the Round is of: the accepted Attempts the Round stands on.
  pure def roundBasis(v: View, l: int): Set[int] = roundTasks(v, l).map(t => latest(v, t))
  // Who may read the Round. A command that ran is read by the recorded run, on the Attempts and the
  // head that run started on, once its process is recorded too: a run with no process ran nothing.
  // A count, the Claims' checks and a check that did not run name no run.
  pure def readBy(loop: Loop, ran: bool, runId: int, basis: Set[int], tip: int): bool =
    if (loop.command and ran) runId >= 0 and runId == loop.runId and loop.spawned and basis == loop.runOn and tip == loop.runHead
    else runId == -1 and tip == -1
  pure def leafAccepted(v: View, t: int): bool = not(v.tasks.get(t).canceled)
    and latest(v, t) >= 0 and v.attempts[latest(v, t)].status == "accepted"
    and not(staleRound(v, t, latest(v, t)))
  pure def acceptance(v: View): int -> bool = TASKS.fold(TASKS.mapBy(t => leafAccepted(v, t)), (states, _) =>
    TASKS.mapBy(t => {
      val kids = children(v, t)
      if (kids == Set()) leafAccepted(v, t)
      // A Loop is accepted when its exit condition held, whatever its children read.
      else if (counting(v, t)) not(v.tasks.get(t).canceled) and v.loops.get(t).status == "exited"
      else not(v.tasks.get(t).canceled) and kids.forall(c => states.get(c))
        and effectiveDeps(v, t).forall(d => states.get(d))
    }))
  pure def accepted(v: View, t: int): bool = if (children(v, t) == Set()) leafAccepted(v, t)
    else acceptance(v).get(t)
  pure def ready(v: View, t: int): bool = v.tasks.get(t).declared and not(v.tasks.get(t).canceled)
    and effectiveDeps(v, t).forall(d => accepted(v, d))
  pure def leafState(v: View, t: int): str =
    if (v.tasks.get(t).canceled) "canceled"
    else if (latest(v, t) < 0 or v.attempts[latest(v, t)].status == "rejected"
      or v.attempts[latest(v, t)].status == "accepted" and staleRound(v, t, latest(v, t)))
      (if (ready(v, t)) "ready" else "waiting")
    else if (v.attempts[latest(v, t)].status == "accepted") "done"
    else v.attempts[latest(v, t)].status
  pure def taskStates(v: View): int -> str = TASKS.fold(TASKS.mapBy(t => leafState(v, t)), (states, _) =>
    TASKS.mapBy(t => {
      val kids = children(v, t)
      if (v.tasks.get(t).canceled or kids == Set()) leafState(v, t)
      else if (counting(v, t) and v.loops.get(t).status == "exited") "done"
      else if (counting(v, t) and v.loops.get(t).status != "running") "blocked"
      // A complete Round waits on the Daemon's check: the Loop is not done until it exits.
      else if (counting(v, t) and ready(v, t) and kids.forall(c => states.get(c) == "done")) "working"
      else if (kids.exists(c => Set("working", "review", "blocked").contains(states.get(c)))) "working"
      else if (not(ready(v, t))) "waiting"
      else if (kids.forall(c => states.get(c) == "done")) "done"
      else if (kids.exists(c => states.get(c) == "ready")) "ready" else "waiting"
    }))
  pure def taskState(v: View, t: int): str =
    if (children(v, t) == Set()) leafState(v, t) else taskStates(v).get(t)
  pure def liveBlocks(v: View, t: int): Set[int] = v.attempts.indices().fold(Set(), (acc, a) =>
    if (v.attempts[a].task == t and v.attempts[a].status == "blocked" and not(v.tasks.get(t).canceled))
      acc.union(v.blocks.get(a).filter(d => not(v.tasks.get(d).canceled))) else acc)
  pure def waits(v: View, t: int): Set[int] = if (v.tasks.get(t).canceled or accepted(v, t)) Set()
    else effectiveDeps(v, t).union(children(v, t)).union(liveBlocks(v, t)).filter(d => not(v.tasks.get(d).canceled) and not(accepted(v, d)))
  pure def reach(v: View, t: int): Set[int] = TASKS.fold(waits(v, t), (acc, _) =>
    acc.union(acc.fold(Set(), (out, d) => out.union(waits(v, d)))))
  pure def graphStructureValid(v: View): bool = TASKS.forall(t => all {
    not(lineage(v, t).contains(t)),
    v.tasks.get(t).parent < 0 or (v.tasks.keys().contains(v.tasks.get(t).parent) and v.tasks.get(v.tasks.get(t).parent).declared),
    children(v, t) == Set() or (not(v.tasks.get(t).gate) and latest(v, t) < 0),
    v.tasks.get(t).canceled or (v.tasks.get(t).parent < 0 or not(v.tasks.get(v.tasks.get(t).parent).canceled)),
    v.tasks.get(t).canceled or effectiveDeps(v, t).forall(d => not(lineage(v, t).contains(d)) and not(lineage(v, d).contains(t))),
    v.tasks.get(t).canceled or effectiveDeps(v, t).forall(d => v.tasks.get(d).declared and not(v.tasks.get(d).canceled)),
  })
  pure def validGraph(v: View): bool = graphStructureValid(v) and TASKS.forall(t => not(reach(v, t).contains(t)))
  pure def planGraphValid(before: View, after: View): bool = graphStructureValid(after)
    and TASKS.forall(t => waits(after, t).exclude(waits(before, t)).forall(d => d != t and not(reach(after, d).contains(t))))
  pure def cancelEvents(v: View, t: int): List[EventKind] =
    [TaskCanceled(t)].concat(v.attempts.indices().fold([], (notes, a) =>
      if (v.attempts[a].status == "blocked" and v.blocks.get(a).contains(t))
      notes.append(NotificationQueued({ id: 100000 + t * 100 + a, kind: "blocked" })) else notes))
  pure def opEvents(v: View, op: PlanOp): List[EventKind] = match op {
    | Add(p) => if (not(v.tasks.get(p.task).declared)) [TaskDeclared(p)] else []
    | Edit(p) => if (v.tasks.get(p.task).declared and not(v.tasks.get(p.task).canceled)
        and v.tasks.get(p.task).revision == p.revision)
      [TaskEdited({ task: p.task, deps: p.deps, parent: p.parent, gate: p.gate })] else []
    | Cancel(p) => if (v.tasks.get(p.task).declared and not(v.tasks.get(p.task).canceled)
        and v.tasks.get(p.task).revision == p.revision and not(v.attempts.indices().exists(i => v.attempts[i].task == p.task and active(v.attempts[i]))))
      cancelEvents(v, p.task) else []
    // A Loop is declared before any Task under it starts, and its cap allows a first Round.
    | MakeLoop(p) => if (v.tasks.get(p.task).declared and not(v.tasks.get(p.task).canceled)
        and not(isLoop(v, p.task)) and not(loopStarted(v, p.task)) and p.cap >= 1)
      [LoopDeclared(p)] else []
  }
  // One Loop per subtree, and a Loop has Tasks to run.
  pure def loopShapeValid(v: View): bool = v.loops.keys().forall(l => v.tasks.get(l).canceled
    or children(v, l) != Set() and holder(v, l) < 0 and not(v.tasks.get(l).gate))
  // Active Attempts keep their membership. Started Loops keep their members and only running Loops take new Tasks.
  pure def loopsFrozen(before: View, after: View): bool = TASKS.forall(t => after.tasks.get(t).canceled
    or not(after.tasks.get(t).declared)
    or (if (before.tasks.get(t).declared) holder(before, t) == holder(after, t)
        or (latest(before, t) < 0 or not(active(before.attempts[latest(before, t)])))
          and not(loopStarted(before, holder(before, t))) and not(loopStarted(before, holder(after, t)))
      else holder(after, t) < 0 or not(isLoop(before, holder(after, t)))
        or before.loops.get(holder(after, t)).status == "running"))
  // The Tasks a plan adds under a started Loop are that Round's fix Tasks.
  pure def fixEvents(before: View, after: View): List[EventKind] = TASKS.fold([], (acc, t) =>
    if (not(before.tasks.get(t).declared) and after.tasks.get(t).declared
      and isLoop(before, holder(after, t)) and loopStarted(before, holder(after, t)))
      acc.append(FixMapped({ task: t, round: before.loops.get(holder(after, t)).round })) else acc)
  pure def planEvents(v: View, ops: List[PlanOp]): List[EventKind] = {
    val batch = ops.foldl({ view: v, events: [], valid: true }, (acc, op) => {
      val events = opEvents(acc.view, op)
      { view: events.foldl(acc.view, (updated, e) => apply(updated, e)),
        events: acc.events.concat(events), valid: acc.valid and events.length() > 0 }
    })
    val roots = batch.events.foldl(Set(), (acc, e) => match e { | TaskCanceled(t) => acc.union(Set(t)) | _ => acc })
    val canceled = TASKS.filter(t => not(batch.view.tasks.get(t).canceled) and lineage(batch.view, t).intersect(roots) != Set())
    val events = canceled.fold(batch.events, (acc, t) => acc.concat(cancelEvents(v, t)))
    val updated = events.foldl(v, (acc, e) => apply(acc, e))
    val stopped = roots.union(canceled).forall(t => latest(v, t) < 0 or not(active(v.attempts[latest(v, t)])))
    val stamped = events.concat(fixEvents(v, updated))
    val planned = stamped.foldl(v, (acc, e) => apply(acc, e))
    if (batch.valid and stopped and planGraphValid(v, updated) and loopShapeValid(updated) and loopsFrozen(v, updated))
      advance(v, stamped.concat(promote(planned)), false) else []
  }
  pure def current(v: View, a: int, rev: int): bool = v.attempts.indices().contains(a)
    and latest(v, v.attempts[a].task) == a and active(v.attempts[a]) and v.attempts[a].revision == rev
  pure def reviewable(v: View, a: int, rev: int): bool = v.attempts.indices().contains(a)
    and latest(v, v.attempts[a].task) == a and active(v.attempts[a])
    and (v.attempts[a].revision == rev
      or v.attempts[a].status == "review" and v.attempts[a].claimRev <= rev and rev <= v.attempts[a].revision)
  pure def promote(v: View): List[EventKind] = TASKS.fold([], (acc, t) =>
    if (v.state != "paused" and v.tasks.get(t).gate and ready(v, t) and not(has(v.promotions, t))) acc.append(GatePromoted(t)) else acc)
  // A promoted Gate nobody carries: the audit names it to the Lead once per stalled state.
  pure def stalledGates(v: View): Set[int] = TASKS.filter(t =>
    v.tasks.get(t).gate and not(v.tasks.get(t).canceled) and has(v.promotions, t) and not(accepted(v, t))
    and (latest(v, t) < 0 or not(active(v.attempts[latest(v, t)]))))
  // Working Attempts with no first Turn. Holding a slot past the grace period is the Host's
  // (`workerPhase`), so the model lets any of them stall.
  pure def stalledSlots(v: View): Set[int] = v.attempts.indices().filter(a =>
    v.attempts[a].status == "working" and latest(v, v.attempts[a].task) == a
    and not(v.stale.contains(a)) and not(has(v.firstTurns, a)))
  pure def finish(v: View, a: int, event: EventKind): List[EventKind] = {
    val updated = apply(v, event)
    val events = [event, NotificationQueued({ id: 10 + 2 * a + (if (v.attempts[a].status == "review") 1 else 0), kind: "settle" })]
    events.concat(promote(updated))
  }

  // --- Loop decisions (ADR 0122) ---
  // Loop notices never repeat an id: a recheck may stop the same Round twice.
  pure def loopNote(v: View): EventKind = NotificationQueued({ id: 1000000 + v.notes.keys().size(), kind: "loop" })
  // The Daemon's reading after a complete Round. `ran` false: the check could not run, so the
  // Loop stops for the Lead. Else it exits when `met`, stops at its cap, or starts the next Round.
  // A reading of other Attempts than the Round's, of another head or of a replaced run is refused.
  pure def checkEvents(v: View, l: int, met: bool, ran: bool, runId: int, basis: Set[int], tip: int): List[EventKind] =
    if (not(checkDue(v, l)) or basis != roundBasis(v, l) or not(readBy(v.loops.get(l), ran, runId, basis, tip))) [] else {
    val loop = v.loops.get(l)
    val read = LoopChecked({ task: l, round: loop.round, met: ran and met, ran: ran, runId: runId, basis: basis, tip: tip })
    if (not(ran)) [read, LoopStopped({ task: l, round: loop.round, cause: "check" }), loopNote(v)]
    else if (met) {
      val exited = LoopExited({ task: l, round: loop.round })
      [read, exited, loopNote(v)].concat(promote(apply(apply(v, read), exited)))
    }
    else if (loop.round >= loop.cap) [read, LoopStopped({ task: l, round: loop.round, cause: "cap" }), loopNote(v)]
    else if (v.state == "paused") [read]
    else [read, LoopRoundStarted({ task: l, round: loop.round + 1 }), loopNote(v)]
  }
  // A Loop whose condition reads the Round's Claims is checked in the commit that completes its Round.
  pure def advance(before: View, events: List[EventKind], met: bool): List[EventKind] =
    TASKS.fold({ view: events.foldl(before, (acc, e) => apply(acc, e)), events: events }, (acc, l) =>
      if (acc.view.state != "paused" and isLoop(acc.view, l)) {
        val loop = acc.view.loops.get(l)
        val more = if (loop.status == "running" and loop.checked)
          [LoopRoundStarted({ task: l, round: loop.round + 1 }), loopNote(acc.view)]
          else if (loop.auto and checkDue(acc.view, l)) checkEvents(acc.view, l, met, true, -1, roundBasis(acc.view, l), -1)
          else []
        { view: more.foldl(acc.view, (view, e) => apply(view, e)), events: acc.events.concat(more) }
      } else acc).events
  // The Daemon records a command run before anything is spawned, naming the run it replaces: after a
  // restart the replaced run's process is settled first, so one Round never has two live checks.
  pure def startCheckEvents(v: View, l: int, tip: int): List[EventKind] =
    if (v.state == "paused" or not(checkDue(v, l)) or not(v.loops.get(l).command) or tip < 0) []
    else [LoopCheckStarted({ task: l, round: v.loops.get(l).round, runId: v.loops.get(l).runs,
      basis: roundBasis(v, l), tip: tip, replaces: v.loops.get(l).runId })]
  // The recorded run's process, held until this commits: taken while the run is the Round's,
  // whatever else changed, so no process goes unrecorded.
  pure def spawnEvents(v: View, l: int): List[EventKind] =
    if (not(isLoop(v, l)) or v.loops.get(l).runId < 0 or v.loops.get(l).spawned) []
    else [LoopCheckSpawned({ task: l, round: v.loops.get(l).round, runId: v.loops.get(l).runId })]
  // A restart ends a recorded run nothing will read, whatever its Loop's status. `alive`: the
  // recorded process is still that run's, so it is killed; else nothing is signalled.
  pure def settleEvents(v: View, l: int, alive: bool): List[EventKind] =
    if (not(isLoop(v, l)) or v.loops.get(l).runId < 0) []
    else [LoopCheckSettled({ task: l, round: v.loops.get(l).round, runId: v.loops.get(l).runId,
      outcome: if (not(v.loops.get(l).spawned)) "unspawned" else if (alive) "ended" else "orphaned" })]
  pure def open(v: View, l: int): bool = isLoop(v, l) and not(v.tasks.get(l).canceled)
    and Set("running", "capped", "unchecked").contains(v.loops.get(l).status)
  // A raised cap lets a Loop stopped at its cap run the next Round at once.
  pure def raiseCapEvents(v: View, l: int, cap: int): List[EventKind] =
    if (not(open(v, l)) or cap <= v.loops.get(l).cap) []
    else if (v.loops.get(l).status == "capped")
      [LoopCapRaised({ task: l, cap: cap }), LoopRoundStarted({ task: l, round: v.loops.get(l).round + 1 }), loopNote(v)]
    else [LoopCapRaised({ task: l, cap: cap })]
  // Stricter: it counts every record the old bar did, allows no more of them, and is another bar.
  pure def tighter(now: Bar, bar: Bar): bool =
    bar.severity >= now.severity and bar.atMost <= now.atMost and bar != now
  // Only a count's bar can be compared, and it only ever tightens. The Round and status stay.
  pure def tightenEvents(v: View, l: int, bar: Bar): List[EventKind] =
    if (not(open(v, l)) or v.loops.get(l).auto or v.loops.get(l).command or not(tighter(v.loops.get(l).bar, bar))) []
    else [LoopTightened({ task: l, round: v.loops.get(l).round, bar: bar })]
  // An ended Loop reads as a plain Parent, so what waits on it may become ready.
  pure def endLoopEvents(v: View, l: int): List[EventKind] = if (not(open(v, l))) []
    else [LoopEnded({ task: l, round: v.loops.get(l).round })].concat(
      promote(apply(v, LoopEnded({ task: l, round: v.loops.get(l).round }))))
  // A recheck would run beside a recorded run nobody confirmed ended: it waits for the settlement.
  pure def recheckEvents(v: View, l: int): List[EventKind] =
    if (open(v, l) and v.loops.get(l).status == "unchecked" and v.loops.get(l).runId < 0)
      [LoopRecheckRequested({ task: l, round: v.loops.get(l).round })] else []
  // Only the Lead hands a stopped Loop up; until then it waits on the Lead, never the user.
  pure def handUpLoopEvents(v: View, l: int, caller: int): List[EventKind] =
    if (open(v, l) and v.loops.get(l).status != "running" and not(v.loops.get(l).handed) and caller == v.lead)
      [LoopHandedUp({ task: l, round: v.loops.get(l).round })] else []

  // --- Inspection (ADR 0119) ---
  // An Inspection is a step on a Claim, never a Task or an Attempt: its Inspector holds neither.
  // Whether the Task is marked, and with the Accept grant, is an input of the Claim here.
  pure def pendingInspection(v: View, a: int): int = v.inspections.indices().fold(-1, (acc, i) =>
    if (v.inspections[i].attempt == a and v.inspections[i].state == "pending" and i > acc) i else acc)
  // The Inspection still holds its Claim: pending, on the head it read, of the Task's latest Attempt.
  pure def holding(v: View, i: int): bool = v.inspections.indices().contains(i)
    and v.inspections[i].state == "pending" and {
      val a = v.inspections[i].attempt
      v.attempts[a].status == "review" and v.attempts[a].sha == v.inspections[i].sha
        and latest(v, v.attempts[a].task) == a
    }
  // A Claim the Lead has not been told of: its Inspection is still reading it.
  pure def held(v: View, a: int): bool = v.attempts.indices().contains(a)
    and v.attempts[a].status == "review" and pendingInspection(v, a) >= 0
  // A newer Claim or a review ends the Inspection still reading the Attempt, with no verdict.
  pure def supersede(v: View, a: int, cause: str): List[EventKind] =
    if (held(v, a)) [InspectionEnded({ inspection: pendingInspection(v, a), cause: cause })] else []
  pure def inspectionNote(i: int, k: int): EventKind = NotificationQueued({ id: 200000 + 10 * i + k, kind: "settle" })
  // A Claim: a marked Task's starts an Inspection and tells the Lead nothing; any other is announced.
  pure def claimEvents(v: View, a: int, sha: int, disposed: bool, marked: bool, granted: bool): List[EventKind] = {
    val made = AttemptClaimed({ attempt: a, sha: sha, disposed: disposed })
    val heard = if (marked and not(v.tasks.get(v.attempts[a].task).gate))
      InspectionStarted({ attempt: a, sha: sha, accept: granted })
      else NotificationQueued({ id: 10 + 2 * a + (if (v.attempts[a].status == "review") 1 else 0), kind: "settle" })
    supersede(v, a, "claim").append(heard).concat(promote(apply(v, made))).foldl([made], (acc, e) => acc.append(e))
  }
  // A verdict from Inspection `i`'s own Inspector. `merged`: Polaris merged the Claim for a granted
  // Accept. A send-back is an ordinary one: the Claim is rejected and its worker starts the next Attempt.
  pure def inspectionRetry(v: View, i: int, a: int, reason: str): List[EventKind] = [
    AttemptRejected({ attempt: a, reason: reason }),
    AttemptStarted({ task: v.attempts[a].task, session: v.attempts[a].session, ref: a, mergeBase: "" }),
    inspectionNote(i, 2),
  ]
  pure def inspectEvents(v: View, i: int, verdict: str, reason: str, merged: bool): List[EventKind] =
    if (not(holding(v, i)) or verdict == "send_back" and reason == "") [] else {
      val a = v.inspections[i].attempt
      if (verdict == "send_back") [InspectionRecorded({ inspection: i, route: "sent_back" })]
        .concat(if (v.state == "paused") [] else inspectionRetry(v, i, a, reason))
      else if (v.inspections[i].accept and merged) {
        val merge = AttemptAccepted({ attempt: a, sha: v.inspections[i].sha })
        advance(v, promote(apply(v, merge)).foldl(
          [InspectionRecorded({ inspection: i, route: "accepted" }), merge, inspectionNote(i, 1)], (acc, e) => acc.append(e)), false)
      } else [InspectionRecorded({ inspection: i, route: "lead" }), inspectionNote(i, 0)]
    }
  // The Inspector's Turn ended with no verdict, or it never started: the Claim goes to the Lead.
  pure def inspectionLostEvents(v: View, i: int): List[EventKind] =
    if (holding(v, i)) [InspectionEnded({ inspection: i, cause: "lost" }), inspectionNote(i, 3)] else []

  // --- Logbook (ADR 0119) ---
  // A Task's Logbook is derived from the log, never part of the View: a note changes no graph state.
  // A caller is a session, or USER for the user.
  pure val USER = -1
  type Entry = { at: int, task: int, attempt: int, kind: str }
  pure def workerOf(v: View, t: int): int =
    if (latest(v, t) >= 0 and active(v.attempts[latest(v, t)])) v.attempts[latest(v, t)].session else -2
  // The role a caller writes a Task's Logbook as; "" when it may not write.
  pure def logbookWriter(v: View, t: int, caller: int): str =
    if (caller == USER) "you" else if (caller == v.lead) "lead"
    else if (workerOf(v, t) == caller) "worker" else ""
  // Writers read, and so does the worker of each Task that depends on this one.
  pure def logbookReader(v: View, t: int, caller: int): bool = logbookWriter(v, t, caller) != ""
    or TASKS.exists(d => v.tasks.get(d).declared and not(v.tasks.get(d).canceled)
      and workerOf(v, d) == caller and effectiveDeps(v, d).contains(t))
  pure def noteEvents(v: View, t: int, caller: int): List[EventKind] =
    if (v.tasks.get(t).declared and Set("planning", "running", "paused").contains(v.state)
      and logbookWriter(v, t, caller) != "")
      [LogbookNoted({ task: t, attempt: latest(v, t), author: logbookWriter(v, t, caller) })] else []
  pure def attemptEntry(v: View, i: int, a: int, kind: str): List[Entry] =
    if (v.attempts.indices().contains(a)) [{ at: i, task: v.attempts[a].task, attempt: a, kind: kind }] else []
  // The entries one event adds, read against the View before it. Questions and messages carry
  // no Attempt in this model, so the runtime fold alone covers them.
  pure def entriesOf(v: View, e: EventKind, i: int): List[Entry] = match e {
    | TaskDeclared(p) => [{ at: i, task: p.task, attempt: latest(v, p.task), kind: "brief" }]
    | AttemptProgressed(a) => attemptEntry(v, i, a, "progress")
    | AttemptClaimed(p) => attemptEntry(v, i, p.attempt, "claim")
    | ClaimApproved(a) => attemptEntry(v, i, a, "review")
    | ClaimHandedUp(a) => attemptEntry(v, i, a, "review")
    | AttemptAccepted(p) => attemptEntry(v, i, p.attempt, "review")
    // An Inspector's send-back is the inspection entry before it, not a second review entry.
    | AttemptRejected(p) => if (v.inspections.indices().exists(k =>
        v.inspections[k].attempt == p.attempt and v.inspections[k].state == "sent_back")) []
      else attemptEntry(v, i, p.attempt, "review")
    | InspectionRecorded(p) => if (v.inspections.indices().contains(p.inspection))
        attemptEntry(v, i, v.inspections[p.inspection].attempt, "inspection") else []
    | AttemptSettled(p) => attemptEntry(v, i, p.attempt, "lost")
    | LogbookNoted(p) => [{ at: i, task: p.task, attempt: p.attempt, kind: "note" }]
    | _ => []
  }
  pure def logbook(events: List[Event], t: int): List[Entry] = events.foldl(
    { view: empty, at: 0, entries: [] }, (acc, e) => {
      view: apply(acc.view, e.kind), at: acc.at + 1,
      entries: acc.entries.concat(entriesOf(acc.view, e.kind, acc.at).select(entry => entry.task == t)),
    }).entries
  // A read from a cursor: the entries committed after it.
  pure def logbookSince(events: List[Event], t: int, since: int): List[Entry] =
    logbook(events, t).select(entry => entry.at > since)

  // --- Navigator (ADR 0124) ---
  // At most one session above the Lead. It is no Lead and holds no authority over approvals.
  pure def constellationOpen(state: str): bool = Set("planning", "running", "paused").contains(state)
  pure def attachEvents(v: View, s: int): List[EventKind] =
    if (v.navigator < 0 and constellationOpen(v.state) and s != v.lead) [NavigatorAttached(s)] else []
  // The release names the state that caused it. The wire's "canceled" is reserved and never produced.
  pure def releaseReason(target: str): str = if (target == "archived") "archived" else "completed"
  // The role a caller answers as; "" for a session that is neither the Lead nor the attached Navigator.
  pure def answerer(v: View, caller: int): str =
    if (caller == USER) "user" else if (caller == v.lead) "lead"
    else if (v.navigator >= 0 and caller == v.navigator) "navigator" else ""
  // Who may answer: a permission approval ("approval") is the user's alone; a question to the user
  // is the user's or the attached Navigator's, and the user's alone once it is escalated.
  pure def mayAnswer(v: View, kind: str, id: int, caller: int): bool = {
    val role = answerer(v, caller)
    if (kind == "approval") role == "user"
    else if (kind == "question") role == "user" or role == "lead"
    else if (toUser(kind)) role == "user" or role == "navigator" and not(v.escalated.contains(id))
    else false
  }
  // A question to the user is routed when asked: to the Navigator while it is attached and `live`
  // (not Dormant, Failed or Limited), and otherwise to the user, as it is without a Navigator.
  pure def toUser(kind: str): bool = Set("user_question", "navigator_question").contains(kind)
  pure def userQuestionKind(v: View, live: bool): str =
    if (v.navigator >= 0 and live) "navigator_question" else "user_question"
  // Where an ask waits. A question that fell back to the user stays the user's when the Navigator returns.
  pure def routedTo(v: View, kind: str, id: int): str =
    if (kind == "question") "lead"
    else if (kind == "navigator_question" and v.navigator >= 0 and not(v.escalated.contains(id))) "navigator"
    else "user"
  pure def askKind(v: View, id: int): str = if (v.notes.keys().contains(id)) v.notes.get(id) else ""
  pure def unanswered(v: View, id: int): bool =
    (askKind(v, id) == "question" or toUser(askKind(v, id))) and not(v.answers.keys().contains(id))
  pure def answerEvents(v: View, id: int, caller: int): List[EventKind] =
    if (constellationOpen(v.state) and unanswered(v, id) and mayAnswer(v, askKind(v, id), id, caller))
      [QuestionAnswered({ id: id, by: answerer(v, caller) })] else []
  pure def escalateEvents(v: View, id: int, caller: int): List[EventKind] =
    if (constellationOpen(v.state) and v.navigator >= 0 and caller == v.navigator and toUser(askKind(v, id))
      and unanswered(v, id) and not(v.escalated.contains(id))) [QuestionEscalated(id)] else []
  pure val DIGEST_CEILING = 1800000
  pure def retryId(v: View): int = if (v.retryTurns.intersect(v.unwatched) != Set()
    or v.retryQuestions.exists(id => unanswered(v, id)) or v.retrySignals > 0) v.retryWatch else -1
  // Read-only notification policy; the stream projection never changes the Session State.
  pure def quietLead(v: View, navigatorEnabled: bool, session: int): bool =
    navigatorEnabled and v.navigator >= 0 and v.lead == session and v.state != "completed" and v.state != "archived"

  pure def watchRecipient(v: View): int = if (v.finalNav >= 0) v.finalNav else v.navigator
  pure def watchDue(v: View, at: int): bool = v.finalNav >= 0 or v.navSignal > 0 or v.routed != Set()
    or (v.pageMore and v.unwatched != Set())
    or v.replyTurns.intersect(v.unwatched) != Set()
    or v.ceilingTurns.exists(t => at >= v.endTimes.get(t) + DIGEST_CEILING)
  pure def watchState(v: View): str = if (v.lastWatch < 0) "none" else v.watchExecutions.get(v.lastWatch).state
  pure def watchKey(v: View, id: int): WatchKey = {
    id: id, navigator: watchRecipient(v), final: v.finalNav >= 0, turns: v.unwatched, since: 0, prompt: 0,
  }
  pure def pairedWatch(key: WatchKey, at: int, retry: int): List[EventKind] = [
    WatchTurnStarted({ key: key, commanded: false, clean: true }),
    NavigatorWatched({ navigator: key.navigator, turns: key.turns, steered: false, watch: key.id, at: at, retry: retry, page: wholeWatch }),
  ]
  // The runner owns the short signal debounce; the routine ceiling is measured from the log.
  pure def watchEvents(v: View, live: bool, at: int, id: int): List[EventKind] =
    if (watchRecipient(v) >= 0 and live and watchDue(v, at) and v.steer.key.id < 0
      and watchState(v) != "interrupted") pairedWatch(watchKey(v, id), at, retryId(v)) else []

  var log: List[Event]
  // The Navigator's Session State is the Session machine's: `away` is Dormant, Failed or Limited.
  // `missed` remembers the Lead Turns that ended meanwhile, for `witnessCatchUp` only.
  type NavigatorRuntime = {
    away: bool, missed: Set[int], dispatch: int, sent: List[int],
    ready: bool, launch: int, launched: List[int],
  }
  var nav: NavigatorRuntime
  var offline: Set[int]
  var appConnected: bool
  var ownerAvailable: bool
  var outbox: int -> Remote
  var interruptions: int -> int
  val view = foldEvents(log)
  val delivered = view.deliveries.foldl(Set(), (acc, d) => acc.union(Set(d.id)))
  val pending = view.notes.keys().exclude(delivered)

  action init = all { log' = [], offline' = Set(), appConnected' = true,
    ownerAvailable' = true, outbox' = Map(), interruptions' = Map(),
    nav' = { away: false, missed: Set(), dispatch: -1, sent: [], ready: true, launch: -1, launched: [] } }
  action commitWithNav(host: str, events: List[EventKind], nextNav: NavigatorRuntime): bool = all {
    log' = if (host == OWNER and ownerAvailable) events.foldl(log, (acc, e) => acc.append({ host: host, kind: e })) else log,
    offline' = offline, appConnected' = appConnected, ownerAvailable' = ownerAvailable,
    outbox' = outbox, interruptions' = interruptions, nav' = nextNav,
  }
  action commit(host: str, events: List[EventKind]): bool = commitWithNav(host, events, nav)
  action replay(events: List[Event]): bool = all {
    log' = log.concat(events), offline' = offline, appConnected' = appConnected,
    ownerAvailable' = ownerAvailable, outbox' = outbox, interruptions' = interruptions, nav' = nav,
  }
  action plan(ops: List[PlanOp]): bool = commit(OWNER, planEvents(view, ops))
  action startWithMergeBase(t: int, s: int, ref: int, mergeBase: str): bool = commit(OWNER,
    if (view.state == "running" and children(view, t) == Set() and ready(view, t)
      and (not(view.tasks.get(t).gate) or has(view.promotions, t))
      and not(view.attempts.indices().exists(i => active(view.attempts[i]) and view.attempts[i].session == s))
      and (latest(view, t) < 0 and ref == -1 or latest(view, t) >= 0 and ref == latest(view, t) and not(active(view.attempts[ref]))))
    [AttemptStarted({ task: t, session: s, ref: ref, mergeBase: mergeBase })]
      .concat(routedHolds(view, t, s, view.attempts.length())) else [])
  action start(t: int, s: int, ref: int): bool = startWithMergeBase(t, s, ref, "")
  // A message to Task t whose latest Attempt settled, neither accepted nor canceled, is held.
  action holdMessage(id: int, t: int): bool = commit(OWNER,
    if (latest(view, t) >= 0 and not(active(view.attempts[latest(view, t)]))
      and view.attempts[latest(view, t)].status != "accepted" and not(view.tasks.get(t).canceled)
      and not(view.holds.keys().contains(id)) and not(view.inputs.indices().exists(i => view.inputs[i].id == id)))
      [MessageHeld({ id: id, task: t, after: latest(view, t) })] else [])
  // A routed held message is delivered to its recipient while its Attempt is live, once.
  action deliverHeld(id: int): bool = commit(OWNER,
    if (view.holds.keys().contains(id) and view.holds.get(id).session >= 0 and active(view.attempts[view.holds.get(id).attempt])
      and not(view.inputs.indices().exists(i => view.inputs[i].id == id)))
      [WorkerInputDelivered({ id: id, session: view.holds.get(id).session })] else [])
  // Only an owner-authored Message or Answer carries the remote pause bypass.
  pure def remoteByUser(v: View, id: int): bool = v.operatorInputs.keys().contains(id) and v.operatorInputs.get(id)
  pure def operatorInputReady(v: View, id: int, s: int): bool =
    v.operatorInputs.keys().contains(id) and (v.state != "paused" or (s != v.lead and remoteByUser(v, id)))
  action queueOperatorInput(id: int, by: str, shared: bool): bool = commit(OWNER,
    if (constellationOpen(view.state) and not(view.operatorInputs.keys().contains(id)))
      [OperatorWorkerInput({ id: id, by: by, shared: shared })] else [])
  pure def retryBrief(v: View, a: int): { reason: str, sha: int, mergeBase: str } = {
    val ref = v.attempts[a].ref
    { reason: if (ref >= 0) v.attempts[ref].rejectionReason else "",
      sha: if (ref >= 0) v.attempts[ref].sha else -1, mergeBase: v.attempts[a].mergeBase }
  }
  pure def firstTurnAllowed(v: View, a: int): bool =
    v.state == "running" or v.state == "paused" and v.pausedStarts.contains(a)
  action startFirstTurn(a: int): bool = commit(OWNER,
    if (firstTurnAllowed(view, a) and view.attempts.indices().contains(a) and view.attempts[a].status == "working"
      and not(view.stale.contains(a)) and not(has(view.firstTurns, a))) [FirstTurnStarted(a)] else [])
  pure def blockEvents(v: View, a: int, on: Set[int], rev: int): List[EventKind] =
    if (current(v, a, rev) and v.attempts[a].status == "working"
      and not(v.tasks.get(v.attempts[a].task).gate)
      and on.forall(t => v.tasks.get(t).declared and not(v.tasks.get(t).canceled) and t != v.attempts[a].task)
      and on.forall(t => not(reach(v, t).contains(v.attempts[a].task)))
      and (on.size() == 0 or not(on.forall(t => accepted(v, t)))))
      [AttemptBlocked({ attempt: a, on: on }), NotificationQueued({ id: 1000 + rev * 100 + a, kind: "blocked" })] else []
  pure def unblockEvents(v: View, a: int, rev: int, cause: str, turn: bool): List[EventKind] =
    if (current(v, a, rev) and v.attempts[a].status == "blocked" and turn
      and (cause == "Lead" or cause == "Accepted" and v.blocks.get(a).size() > 0 and v.blocks.get(a).forall(t => accepted(v, t))))
      [AttemptUnblocked({ attempt: a, cause: cause, turn: turn, fresh: true })] else []
  action block(a: int, on: Set[int], rev: int): bool = commit(OWNER, blockEvents(view, a, on, rev))
  action unblock(a: int, rev: int, cause: str, turn: bool): bool = commit(OWNER, unblockEvents(view, a, rev, cause, turn))
  action unblockInput(a: int, rev: int, cause: str, turn: bool, fresh: bool): bool = commit(OWNER,
    if (fresh) unblockEvents(view, a, rev, cause, turn) else [])
  action progress(a: int, rev: int): bool = commit(OWNER,
    if (current(view, a, rev) and view.attempts[a].status == "working") [AttemptProgressed(a)] else [])
  action claimMarked(a: int, rev: int, sha: int, dirty: bool, onBranch: bool, disposed: bool, marked: bool, granted: bool): bool = commit(OWNER,
    if (current(view, a, rev) and claimable(view, a, sha) and not(dirty) and onBranch and (disposed or not(rejectedHead(view, a, sha))))
    claimEvents(view, a, sha, disposed, marked, granted) else [])
  action claimAs(a: int, rev: int, sha: int, dirty: bool, onBranch: bool, disposed: bool): bool =
    claimMarked(a, rev, sha, dirty, onBranch, disposed, false, false)
  action claim(a: int, rev: int, sha: int, dirty: bool, onBranch: bool): bool = claimAs(a, rev, sha, dirty, onBranch, false)
  // A review by the Lead or the user supersedes the Inspection still reading the Claim.
  // `met`: whether every check on the Round's Claims passed, for a Loop that reads them.
  action acceptChecked(a: int, rev: int, sha: int, met: bool): bool = commit(OWNER,
    if (reviewable(view, a, rev) and view.attempts[a].status == "review" and view.attempts[a].sha == sha)
    advance(view, supersede(view, a, "review").append(AttemptAccepted({ attempt: a, sha: sha })).concat(promote(apply(view, AttemptAccepted({ attempt: a, sha: sha })))), met) else [])
  action accept(a: int, rev: int, sha: int): bool = acceptChecked(a, rev, sha, false)
  // Loops (ADR 0122): the Daemon's check after a Round, and the Lead's or the user's actions.
  // The reading of the Round as it stands: by the recorded run when a command ran.
  action checkLoop(l: int, met: bool, ran: bool): bool = commit(OWNER,
    if (isLoop(view, l) and not(view.loops.get(l).auto)) {
      val loop = view.loops.get(l)
      val byRun = loop.command and ran
      checkEvents(view, l, met, ran, if (byRun) loop.runId else -1, roundBasis(view, l), if (byRun) loop.runHead else -1)
    } else [])
  // A run recorded and nothing more: what a crash before the spawn leaves.
  action recordRun(l: int, tip: int): bool = commit(OWNER, if (isLoop(view, l)) startCheckEvents(view, l, tip) else [])
  action spawnRun(l: int): bool = commit(OWNER, spawnEvents(view, l))
  action settleRun(l: int, alive: bool): bool = commit(OWNER, settleEvents(view, l, alive))
  // A run recorded, then its process: two commits of the Daemon's, as one step.
  action startCheck(l: int, tip: int): bool = commit(OWNER, if (not(isLoop(view, l))) [] else {
    val begun = startCheckEvents(view, l, tip)
    begun.concat(spawnEvents(begun.foldl(view, (acc, e) => apply(acc, e)), l))
  })
  // A run that ends late: the reading of the Loop's run numbered `run`, whatever the Round is now.
  action readRun(l: int, runId: int, met: bool): bool = commit(OWNER, log.foldl([], (acc, e) => match e.kind {
    | LoopCheckStarted(p) => if (isLoop(view, l) and p.task == l and p.runId == runId)
        checkEvents(view, l, met, true, p.runId, p.basis, p.tip) else acc
    | _ => acc
  }))
  // A run recorded, spawned and read with nothing between: three commits of the Daemon's, as one step.
  action checkedRun(l: int, tip: int, met: bool): bool = commit(OWNER, if (not(isLoop(view, l))) [] else {
    val begun = startCheckEvents(view, l, tip)
    val held = begun.concat(spawnEvents(begun.foldl(view, (acc, e) => apply(acc, e)), l))
    val now = held.foldl(view, (acc, e) => apply(acc, e)).loops.get(l)
    if (begun.length() == 0) []
    else held.concat(checkEvents(held.foldl(view, (acc, e) => apply(acc, e)), l, met, true, now.runId, now.runOn, now.runHead))
  })
  action raiseCap(l: int, cap: int): bool = commit(OWNER, raiseCapEvents(view, l, cap))
  action tighten(l: int, bar: Bar): bool = commit(OWNER, tightenEvents(view, l, bar))
  action endLoop(l: int): bool = commit(OWNER, endLoopEvents(view, l))
  action recheck(l: int): bool = commit(OWNER, recheckEvents(view, l))
  action handUpLoop(l: int, caller: int): bool = commit(OWNER, handUpLoopEvents(view, l, caller))
  action rejectAs(a: int, rev: int, reason: str, by: str): bool = commit(OWNER,
    if ((view.state != "paused" or by == "user") and reviewable(view, a, rev) and Set("review", "blocked").contains(view.attempts[a].status))
    supersede(view, a, "review").append(AttemptRejected({ attempt: a, reason: reason })) else [])
  action rejectWithReason(a: int, rev: int, reason: str): bool = rejectAs(a, rev, reason, "lead")
  action reject(a: int, rev: int): bool = rejectWithReason(a, rev, "fix")
  action approve(a: int, rev: int): bool = commit(OWNER,
    if (reviewable(view, a, rev) and view.attempts[a].status == "review" and not(has(view.approvals, a)))
    supersede(view, a, "review").concat([ClaimApproved(a), NotificationQueued({ id: 50000 + rev * 100 + a, kind: "approved" })]) else [])
  action inspect(i: int, verdict: str, reason: str, merged: bool): bool = commit(OWNER, inspectEvents(view, i, verdict, reason, merged))
  action resumeInspection(i: int): bool = commit(OWNER,
    if (view.state == "running" and view.inspections.indices().contains(i)) {
      val h = view.inspections[i]
      if (h.state == "sent_back" and view.attempts[h.attempt].status == "review"
        and view.attempts[h.attempt].sha == h.sha and latest(view, view.attempts[h.attempt].task) == h.attempt
        and not(view.inspections.indices().exists(j => j > i and view.inspections[j].attempt == h.attempt)))
        inspectionRetry(view, i, h.attempt, "held verdict") else []
    } else [])
  action inspectionLost(i: int): bool = commit(OWNER, inspectionLostEvents(view, i))
  action stop(a: int, rev: int): bool = commit(OWNER,
    if (reviewable(view, a, rev)) finish(view, a, AttemptSettled({ attempt: a, outcome: "lost", stale: offline.contains(view.attempts[a].session), commanded: true, kind: "" })) else [])
  action harnessFailAs(a: int, kind: str): bool = commit(OWNER,
    if (view.attempts.indices().contains(a) and active(view.attempts[a]) and not(offline.contains(view.attempts[a].session)))
    finish(view, a, AttemptSettled({ attempt: a, outcome: "failed", stale: false, commanded: false, kind: kind })) else [])
  action harnessFail(a: int): bool = harnessFailAs(a, "harness")
  // A silent end nudges a working Attempt once.
  action nudge(a: int): bool = commit(OWNER,
    if (view.attempts.indices().contains(a) and view.attempts[a].status == "working" and not(has(view.nudges, a)))
    [AttemptNudged(a)] else [])
  // The second silent end queues the Stopped notice, which starts the Attempt's lease (ENG-1015).
  action silentEnd(a: int): bool = commit(OWNER,
    if (view.attempts.indices().contains(a) and view.attempts[a].status == "working" and has(view.nudges, a)
      and not(view.notes.keys().contains(STOPPED + a))) [NotificationQueued({ id: STOPPED + a, kind: "stopped" })] else [])
  // The lease ran out: only a current, silent, local working Attempt settles lost, never a stale one.
  action leaseExpire(a: int): bool = commit(OWNER,
    if (view.attempts.indices().contains(a) and view.attempts[a].status == "working" and view.state == "running"
      and latest(view, view.attempts[a].task) == a and view.leases.contains(a)
      and not(view.stale.contains(a)) and not(offline.contains(view.attempts[a].session)))
    finish(view, a, AttemptSettled({ attempt: a, outcome: "lost", stale: false, commanded: false, kind: "lease" })) else [])
  // An archived worker runs no further Turn: only its unfinished Attempt settles lost (ENG-1263).
  action workerArchived(a: int): bool = commit(OWNER,
    if (view.attempts.indices().contains(a) and Set("working", "blocked").contains(view.attempts[a].status)
      and not(Set("completed", "archived").contains(view.state))
      and latest(view, view.attempts[a].task) == a and not(offline.contains(view.attempts[a].session)))
    finish(view, a, AttemptSettled({ attempt: a, outcome: "lost", stale: false, commanded: false, kind: "archived" })) else [])
  action ask(a: int, id: int): bool = commit(OWNER,
    if (view.attempts.indices().contains(a) and active(view.attempts[a]) and not(view.notes.keys().contains(id)))
    [NotificationQueued({ id: id, kind: "question" })] else [])
  // Whether the Lead's Turn is live belongs to the Session machine; here a steer is a free choice.
  action deliverAs(steered: bool): bool = commit(OWNER,
    if (view.state == "running" and pending.size() > 0) [LeadNotified({ ids: pending, lead: view.lead, steered: steered, audit: Set(), slots: Set() })] else [])
  action deliver = deliverAs(false)
  action deliverSteered = deliverAs(true)
  // A stall audit rides the digest; alone it needs a stalled Gate the Lead has not been told about.
  action audit = commit(OWNER,
    if (view.state == "running" and stalledGates(view).exclude(view.audited) != Set())
      [LeadNotified({ ids: pending, lead: view.lead, steered: false, audit: stalledGates(view).exclude(view.audited), slots: Set() })] else [])
  // A slot stall rides a digest too, once per Attempt: its stall ends only with a first Turn or its end.
  action auditSlot(a: int): bool = commit(OWNER,
    if (view.state == "running" and stalledSlots(view).exclude(view.slotAudited).contains(a))
      [LeadNotified({ ids: pending, lead: view.lead, steered: false, audit: Set(), slots: Set(a) })] else [])
  action requestHandover(id: int): bool = commit(OWNER,
    if (Set("planning", "running", "paused").contains(view.state))
      [LeadHandoverRequested({ id: id, from: view.lead })] else [])
  action cancelHandover: bool = commit(OWNER,
    if (view.handoverRequest >= 0) [LeadHandoverCancelled(view.handoverRequest)] else [])
  pure def handoverEvents(v: View, id: int, s: int): List[EventKind] = {
    val gates = v.attempts.indices().filter(a => active(v.attempts[a]) and v.attempts[a].session == v.lead and v.tasks.get(v.attempts[a].task).gate)
    gates.fold([], (events, a) => events.concat(finish(v, a, AttemptSettled({ attempt: a, outcome: "lost", stale: false, commanded: true, kind: "" })))).append(LeadChanged({ to: s, request: id }))
  }
  action finishHandover(id: int, s: int): bool = commit(OWNER,
    if (view.handoverRequest == id and view.handoverFrom == view.lead and s != view.lead and s != view.navigator
      and Set("planning", "running", "paused").contains(view.state))
      handoverEvents(view, id, s) else [])
  // A new Lead nests under the Navigator; the Navigator itself never leads (ADR 0124).
  action handover(s: int): bool = commit(OWNER, if (s != view.lead and s != view.navigator) handoverEvents(view, -1, s) else [])
  pure def lifecycleTransition(previous: str, target: str): bool =
    previous == "planning" and target == "running" or previous == "running" and Set("paused", "completed").contains(target)
    or previous == "paused" and Set("running", "completed").contains(target) or previous == "completed" and target == "archived"
  pure def recordsPause(v: View, by: str): bool = Set("lead", "user").contains(by)
    and (v.state == "running" or (v.state == "paused" and by == "user" and v.pausedBy != "user"))
  // Leaving the open lifecycle releases the Navigator in the same decision.
  pure def stateEvents(v: View, target: str, by: str): List[EventKind] =
    if (by == "teammate") []
    else if (target == "paused") {
      if (recordsPause(v, by)) [ConstellationPaused(by)] else []
    } else if (v.state == "paused" and v.pausedBy != "lead" and by != "user") []
    else if (not(lifecycleTransition(v.state, target))) []
    else if (v.navigator >= 0 and not(constellationOpen(target)))
      [ConstellationStateChanged(target), NavigatorReleased({ session: v.navigator, reason: releaseReason(target), finalWatch: true })]
    else if (v.state == "paused" and target == "running") {
      val resumed = advance(v, [ConstellationStateChanged(target)], false)
      resumed.concat(promote(resumed.foldl(v, (acc, e) => apply(acc, e))))
    } else [ConstellationStateChanged(target)]
  action setStateAs(s: str, by: str): bool = commit(OWNER, stateEvents(view, s, by))
  action setState(s: str): bool = setStateAs(s, "user")
  action recordInterruption(a: int, stopRequested: bool): bool = all {
    log' = log.append({ host: OWNER, kind: AttemptInterrupted({ attempt: a, interruption: if (interruptions.keys().contains(a)) interruptions.get(a) + 1 else 1, eligible: not(stopRequested) }) }), offline' = offline, appConnected' = appConnected, ownerAvailable' = ownerAvailable,
    outbox' = outbox, interruptions' = interruptions.put(a, if (interruptions.keys().contains(a)) interruptions.get(a) + 1 else 1),
    nav' = nav,
  }
  action interrupt(a: int): bool = recordInterruption(a, false)
  action recover(a: int): bool = commit(OWNER,
    if (view.state == "running" and view.attempts.indices().contains(a) and view.attempts[a].status == "working"
      and interruptions.keys().contains(a) and interruptions.get(a) == 1 and view.proofs.contains({ attempt: a, interruption: interruptions.get(a) }) and not(view.recoveries.indices().exists(i => view.recoveries[i].attempt == a)))
    [AttemptRecoveryContinued({ attempt: a, interruption: interruptions.get(a) })] else [])
  // The simulator samples the same eligible interruptions that runtime recovery examines.
  action recoverPending = {
    val candidates = view.attempts.indices().filter(a => view.state == "running" and view.attempts[a].status == "working"
      and interruptions.keys().contains(a) and interruptions.get(a) == 1
      and not(view.recoveries.indices().exists(i => view.recoveries[i].attempt == a)))
    nondet a = (if (candidates.size() > 0) candidates else Set(-1)).oneOf()
    recover(a)
  }
  action restart = all { log' = log, offline' = offline, appConnected' = appConnected,
    ownerAvailable' = true, outbox' = outbox, interruptions' = interruptions, nav' = { ...nav, dispatch: -1, ready: false, launch: -1 } }
  action availability(app: bool, owner: bool, stale: Set[int]): bool = all {
    log' = log, offline' = stale, appConnected' = app, ownerAvailable' = owner,
    outbox' = outbox, interruptions' = interruptions, nav' = nav,
  }
  action enqueue(id: int, a: int, sha: int): bool = all {
    not(outbox.keys().contains(id)), log' = log, offline' = offline,
    appConnected' = appConnected, ownerAvailable' = ownerAvailable,
    outbox' = outbox.put(id, { attempt: a, sha: sha }), interruptions' = interruptions, nav' = nav,
  }
  action relay(id: int): bool = commit(OWNER,
    if (appConnected and outbox.keys().contains(id) and not(has(view.applied, id))) {
      val r = outbox.get(id)
      val appliedEvents = [OutboxApplied(id)]
      appliedEvents.concat(if (view.attempts.indices().contains(r.attempt)
        and current(view, r.attempt, view.attempts[r.attempt].revision) and claimable(view, r.attempt, r.sha) and not(rejectedHead(view, r.attempt, r.sha)))
        claimEvents(view, r.attempt, r.sha, false, false, false) else [])
    } else [])
  action request(id: int): bool = commit(OWNER, if (view.capacity > 0 and not(has(view.requests, id))) [ResourceLeaseQueued(id)] else [])
  action grant = commit(OWNER, if (view.waiters.length() > 0 and view.holders.size() < view.capacity) [ResourceLeased(view.waiters[0])] else [])
  action cancelLease(id: int): bool = commit(OWNER, if (has(view.waiters, id)) [ResourceLeaseCanceled(id)] else [])
  action release(id: int): bool = commit(OWNER, if (view.holders.contains(id)) [ResourceReleased(id)] else [])
  // Logbook (ADR 0119): the decider derives the role from the caller; any other caller is refused.
  action note(t: int, caller: int): bool = commit(OWNER, noteEvents(view, t, caller))
  // --- Navigator (ADR 0124) ---
  action attachNavigator(s: int): bool = commit(OWNER, attachEvents(view, s))
  // An empty end is no digest fact; a rider joins the next Watch without starting its clock.
  action leadTurnEndKind(id: int, at: int, reply: bool, content: str): bool = {
    val ends = ownerAvailable and view.navigator >= 0 and (content != "empty" or reply)
      and not(view.unwatched.union(view.watched).contains(id))
    all {
      log' = if (ends) log.append({ host: OWNER, kind: LeadTurnEnded({ id: id, at: at, reply: reply, ceiling: content == "ceiling" }) }) else log,
      nav' = if (ends and nav.away) { ...nav, missed: nav.missed.union(Set(id)) } else nav,
      offline' = offline, appConnected' = appConnected, ownerAvailable' = ownerAvailable,
      outbox' = outbox, interruptions' = interruptions,
    }
  }
  action leadTurnEndAs(id: int, at: int, reply: bool): bool = leadTurnEndKind(id, at, reply, "ceiling")
  action leadTurnEndAt(id: int, at: int): bool = leadTurnEndAs(id, at, false)
  action leadTurnEnd(id: int): bool = leadTurnEndAt(id, 0)
  action leadReplyInput(id: int): bool = commit(OWNER, if (view.navigator >= 0) [LeadReplyInput(id)] else [])
  action leadTurnReopen(id: int): bool = commit(OWNER,
    if (view.navigator >= 0 and view.unwatched.union(view.watched).contains(id)) [LeadTurnReopened(id)] else [])
  action navigatorAvailability(away: bool): bool = all {
    nav' = { ...nav, away: away }, log' = log, offline' = offline, appConnected' = appConnected,
    ownerAvailable' = ownerAvailable, outbox' = outbox, interruptions' = interruptions,
  }
  // A working Watch left by a crash must first be marked interrupted by Session recovery.
  action daemonReady = commitWithNav(OWNER, [], { ...nav, ready: nav.ready or watchState(view) != "working" })
  // Both fresh and continued Watch Turns hand the committed ID to the same Harness submission path.
  action commitWatchStart(id: int, events: List[EventKind]): bool =
    if (nav.ready and ownerAvailable and nav.launch < 0 and events.length() > 0)
      commitWithNav(OWNER, events, { ...nav, launch: id }) else commit(OWNER, [])
  // No Turn starts on a Navigator that is away: the window stays open until it returns.
  action watchAt(at: int): bool = commitWatchStart(log.length(), watchEvents(view, not(nav.away), at, log.length()))
  action launchWatch = commitWithNav(OWNER, [],
    if (nav.ready and ownerAvailable and nav.launch >= 0 and nav.launch == view.lastWatch and watchState(view) == "working")
      { ...nav, launched: nav.launched.append(nav.launch), launch: -1 } else nav)
  action watch = watchAt(0)
  action messageNavigator = commit(OWNER, if (view.navigator >= 0 and constellationOpen(view.state)) [NavigatorMessaged] else [])
  // Signals are counted, not named: a withdrawn one must be one the snapshot named, or one it did not.
  pure def withdrawable(v: View, prepared: bool, retried: bool): bool = v.navSignal > 0
    and (if (prepared) v.steer.signals > 0 else v.navSignal > v.steer.signals)
    and (if (retried) v.retrySignals > 0 else v.navSignal > v.retrySignals)
  action withdrawQuestion(prepared: bool, retried: bool): bool = commit(OWNER, if (withdrawable(view, prepared, retried))
    [NavigatorSignalWithdrawn({ prepared: prepared, retried: retried })] else [])
  action watchCeiling = watchAt(DIGEST_CEILING)
  action prepareWatchSteer(id: int, turn: int, at: int): bool =
    if (nav.ready and ownerAvailable and not(nav.away) and view.navigator >= 0 and view.steer.key.id < 0
      and retryId(view) < 0 and id >= 0 and watchDue(view, at) and not(steerIdUsed(id)))
      commitWithNav(OWNER, [WatchSteerPrepared({
        key: { id: id, navigator: view.navigator, turn: turn, turns: view.unwatched },
        ends: view.endTimes, questions: view.routed, signals: view.navSignal, at: at, proof: true, more: false,
      })], { ...nav, dispatch: id }) else commit(OWNER, [])
  // Only the live preparation can send. Startup settles an ambiguous intent without resending it.
  action sendWatchSteer = commitWithNav(OWNER, [],
    if (nav.dispatch >= 0 and nav.dispatch == view.steer.key.id and not(has(nav.sent, nav.dispatch)))
      { ...nav, sent: nav.sent.append(nav.dispatch) } else nav)
  action settleWatchSteer(outcome: str): bool = commitWithNav(OWNER,
    if (ownerAvailable and view.steer.key.id >= 0 and
      (outcome == "recovered" and nav.dispatch < 0 or Set("accepted", "refused").contains(outcome)
        and nav.dispatch == view.steer.key.id and has(nav.sent, nav.dispatch)))
      [WatchSteerSettled({ key: view.steer.key, outcome: outcome })] else [],
    if (ownerAvailable and Set("accepted", "refused").contains(outcome) and has(nav.sent, nav.dispatch))
      { ...nav, dispatch: -1 } else nav)
  val watchLaunched = nav.ready and nav.launch < 0 and nav.launched.length() > 0
    and nav.launched[nav.launched.length() - 1] == view.lastWatch
  action endWatch(state: str): bool =
    if (ownerAvailable and watchState(view) == "working"
      and (state == "completed" and watchLaunched or Set("failed", "interrupted", "stopped").contains(state)))
      commitWithNav(OWNER, [WatchTurnEnded({ key: view.watchExecutions.get(view.lastWatch).key, state: state })], { ...nav, launch: -1 })
    else commit(OWNER, [])
  // daemon.recover records the eligible interruption. It neither reopens the Turn nor launches a Harness.
  action prepareWatchRecovery = if (not(nav.ready)) endWatch("interrupted") else commit(OWNER, [])
  action continueWatch(id: int): bool = commitWatchStart(id,
    if (view.lastWatch == id and watchState(view) == "interrupted")
      [WatchTurnStarted({ key: view.watchExecutions.get(id).key, commanded: false, clean: true })] else [])
  action recoverWatch = continueWatch(view.lastWatch)
  action supersedeWatch = commit(OWNER, if (watchState(view) == "interrupted") [WatchTurnSuperseded(view.lastWatch)] else [])
  // The deterministic notify command ID is derived from the Turn ID, not the execution of the Turn.
  action notifyFinalWatch = commit(OWNER,
    if (watchLaunched and watchState(view) == "working" and view.watchExecutions.get(view.lastWatch).key.final
      and not(view.watchExecutions.get(view.lastWatch).notified)) [FinalWatchNotified(view.lastWatch)] else [])
  action askUser(a: int, id: int): bool = commit(OWNER,
    if (view.attempts.indices().contains(a) and active(view.attempts[a]) and not(view.notes.keys().contains(id)))
    [NotificationQueued({ id: id, kind: userQuestionKind(view, not(nav.away)) })] else [])
  // A Navigator that is away answers and escalates nothing: it has no Turn to do it in.
  action answer(id: int, caller: int): bool = commit(OWNER,
    if (answerer(view, caller) == "navigator" and nav.away) [] else answerEvents(view, id, caller))
  action escalate(id: int, caller: int): bool = commit(OWNER, if (nav.away) [] else escalateEvents(view, id, caller))

  // Sample the startup and delivery phases without adding unrelated choices to the broad graph step.
  action watchStartupStep = if (nav.ready) restart
    else if (watchState(view) == "working") prepareWatchRecovery else daemonReady
  action watchDeliveryStep = if (watchState(view) == "interrupted") recoverWatch
    else if (nav.launch >= 0) launchWatch else watch

  action step = {
    nondet t = TASKS.oneOf()
    nondet s = SESSIONS.oneOf()
    nondet id = IDS.oneOf()
    nondet a = view.attempts.indices().union(Set(-1)).oneOf()
    val rev = if (view.attempts.indices().contains(a)) view.attempts[a].revision else 1
    val claimRev = if (view.attempts.indices().contains(a)) view.attempts[a].claimRev else 1
    nondet dep = TASKS.oneOf()
    nondet by = Set("user", "lead", "teammate").oneOf()
    any {
      plan([Add({ task: t, deps: Set(), parent: -1, gate: t == 2 })]),
      plan([Edit({ task: t, deps: Set(dep), parent: -1, gate: t == 2, revision: rev })]),
      plan([Cancel({ task: t, revision: rev })]),
      start(t, s, latest(view, t)), progress(a, rev), claim(a, rev, 42, false, true), claimAs(a, rev, 42, false, true, true),
      block(a, Set(dep), rev), block(a, Set(), rev), unblock(a, rev, "Accepted", true), unblock(a, rev, "Lead", true),
      claim(a, rev, 42, true, true), accept(a, rev, 42), accept(a, rev, 43),
      accept(a, claimRev, 42), approve(a, rev), reject(a, rev), startFirstTurn(a), stop(a, rev), harnessFail(a),
      ask(a, id), deliver, deliverSteered, audit, auditSlot(a), harnessFailAs(a, "capacity"), handover(s), requestHandover(id), cancelHandover, finishHandover(id, s), setState("running"), setState("paused"),
      setStateAs("paused", by), setStateAs("running", by),
      all { TASKS.forall(task => accepted(view, task)), setStateAs("completed", by) },
      setState("archived"), interrupt(a), recoverPending, watchStartupStep, nudge(a), silentEnd(a), leaseExpire(a), workerArchived(a),
      availability(false, true, Set(s)), availability(true, false, Set()), availability(true, true, Set()),
      holdMessage(id, t), deliverHeld(id),
      enqueue(id, a, 42), relay(id), request(id), grant, release(id), cancelLease(id), commit("worker-host", [LeadChanged({ to: s, request: -1 })]),
      note(t, s), note(t, USER),
      attachNavigator(s), leadTurnEnd(id), leadTurnEndKind(id, 0, false, "rider"), watchDeliveryStep, watchCeiling, messageNavigator, withdrawQuestion(view.steer.signals > 0, view.retrySignals > 0), navigatorAvailability(true), navigatorAvailability(false),
      prepareWatchSteer(id, id, DIGEST_CEILING), sendWatchSteer, settleWatchSteer("accepted"),
      settleWatchSteer("refused"), settleWatchSteer("recovered"),
      askUser(a, id), answer(id, s), answer(id, USER), escalate(id, s),
      claimMarked(a, rev, 42, false, true, false, true, false), claimMarked(a, rev, 42, false, true, false, true, true),
      inspect(id, "approve", "", true), inspect(id, "approve", "", false), inspect(id, "send_back", "fix", false),
      inspect(id, "send_back", "", false), inspectionLost(id),
    }
  }

  // `quint run --step=recoveryStep`: the Attempt lifecycle around a restart, so `witnessRecovery`
  // doesn't depend on how many other options `step` has (ENG-352).
  action recoveryStep = {
    nondet t = TASKS.oneOf()
    nondet s = SESSIONS.oneOf()
    nondet a = view.attempts.indices().union(Set(-1)).oneOf()
    val rev = if (view.attempts.indices().contains(a)) view.attempts[a].revision else 1
    nondet dep = TASKS.oneOf()
    any {
      plan([Add({ task: t, deps: Set(), parent: -1, gate: t == 2 })]), setState("running"),
      start(t, s, latest(view, t)), startFirstTurn(a), progress(a, rev), claim(a, rev, 42, false, true),
      block(a, Set(dep), rev), unblock(a, rev, "Lead", true), reject(a, rev), stop(a, rev), harnessFail(a),
      handover(s), interrupt(a), recoverPending, restart, availability(true, false, Set()), availability(true, true, Set()),
    }
  }

  // `quint run --step=inspectionStep`: Claims on marked Tasks and what ends their Inspections, so
  // the Inspection witnesses don't depend on how many other options `step` has.
  action inspectionStep = {
    nondet t = TASKS.oneOf()
    nondet s = SESSIONS.oneOf()
    nondet i = IDS.oneOf()
    nondet a = view.attempts.indices().union(Set(-1)).oneOf()
    val rev = if (view.attempts.indices().contains(a)) view.attempts[a].revision else 1
    any {
      plan([Add({ task: t, deps: Set(), parent: -1, gate: false })]), setState("running"),
      // No Gate, and the amended head is marked too: the model's settle ids allow one announced
      // re-Claim per Attempt. `gateClaimIsNeverInspectedTest` covers a Gate's Claim.
      start(t, s, latest(view, t)), claimMarked(a, rev, 43, false, true, false, true, false),
      claimMarked(a, rev, 42, false, true, false, true, false), claimMarked(a, rev, 42, false, true, false, true, true),
      inspect(i, "approve", "", true), inspect(i, "approve", "", false), inspect(i, "send_back", "fix", false),
      inspect(i, "send_back", "", false), inspectionLost(i),
      accept(a, rev, 42), reject(a, rev), approve(a, rev), stop(a, rev), deliver,
    }
  }

  // `quint run --step=loopStep`: Loop 0 over Task 1, with Task 2 mapped later as a fix Task, so the
  // Loop witnesses don't depend on how many other options `step` has.
  action loopStep = {
    nondet s = SESSIONS.oneOf()
    nondet t = Set(1, 2).oneOf()
    val a = view.attempts.length() - 1
    val rev = if (a >= 0) view.attempts[a].revision else 1
    nondet met = Set(true, false).oneOf()
    nondet auto = Set(true, false).oneOf()
    val round = if (isLoop(view, 0)) view.loops.get(0).round else 0
    nondet tip = Set(7, 8).oneOf()
    nondet runId = Set(0, 1, 2).oneOf()
    nondet cap = Set(1, 2).oneOf()
    any {
      plan([Add({ task: 0, deps: Set(), parent: -1, gate: false }), Add({ task: 1, deps: Set(), parent: 0, gate: false }),
        MakeLoop({ task: 0, cap: cap, auto: auto, command: not(auto), bar: { severity: 1, atMost: 1 } })]),
      setState("running"), start(t, s, latest(view, t)), claim(a, rev, 42, false, true),
      acceptChecked(a, rev, 42, met), checkedRun(0, tip, met), recheck(0),
      // One option among the others, so a Round still reaches its cap as often: a check that did
      // not run, a run left unread, late and replaced runs, and a fix Task mapped under a run.
      any {
        checkLoop(0, false, false), checkLoop(0, met, true), startCheck(0, tip), readRun(0, runId, met),
        recordRun(0, tip), spawnRun(0), settleRun(0, met),
        // The Lead ends the Loop under a recorded run.
        all { isLoop(view, 0), view.loops.get(0).runId >= 0, endLoop(0) },
        all { isLoop(view, 0), view.loops.get(0).runId >= 0, plan([Add({ task: 2, deps: Set(), parent: 0, gate: false })]) },
      },
      handUpLoop(0, s), handUpLoop(0, view.lead),
      // Later Rounds only, so most traces get past the first one and some reach the cap.
      all { round > 1, plan([Add({ task: 2, deps: Set(), parent: 0, gate: false })]) },
      all { round > 0, view.loops.get(0).status != "running", raiseCap(0, 3) },
      all { round > 1, endLoop(0) },
      // A crash between a run's record and its spawn, and what the Lead or a restart does next.
      all { isLoop(view, 0), view.loops.get(0).runId >= 0, not(view.loops.get(0).spawned), any { settleRun(0, met), endLoop(0) } },
      // A restart's sweep: the run of a Loop no check will read again.
      all { isLoop(view, 0), view.loops.get(0).runId >= 0, view.loops.get(0).status == "ended", settleRun(0, met) },
    }
  }
  // A count Loop whose bar is tightened, or refused a looser one, between its Rounds (ENG-1255).
  action tightenStep = {
    nondet s = SESSIONS.oneOf()
    val a = view.attempts.length() - 1
    val rev = if (a >= 0) view.attempts[a].revision else 1
    nondet met = Set(true, false).oneOf()
    nondet severity = Set(0, 1, 2).oneOf()
    nondet atMost = Set(0, 1, 2).oneOf()
    any {
      plan([Add({ task: 0, deps: Set(), parent: -1, gate: false }), Add({ task: 1, deps: Set(), parent: 0, gate: false }),
        MakeLoop({ task: 0, cap: 2, auto: false, command: false, bar: { severity: 1, atMost: 1 } })]),
      setState("running"), start(1, s, latest(view, 1)), claim(a, rev, 42, false, true),
      acceptChecked(a, rev, 42, met), checkLoop(0, met, true), checkLoop(0, false, false), recheck(0),
      all { isLoop(view, 0), tighten(0, { severity: severity, atMost: atMost }) },
      all { isLoop(view, 0), view.loops.get(0).round > 1, endLoop(0) },
    }
  }

  // `quint run --step=leaseStep`: a silent Attempt's lease (ENG-1015), so `witnessLeaseLost` stays covered.
  action leaseStep = {
    nondet t = TASKS.oneOf()
    nondet s = SESSIONS.oneOf()
    nondet a = view.attempts.indices().union(Set(-1)).oneOf()
    val rev = if (view.attempts.indices().contains(a)) view.attempts[a].revision else 1
    any {
      plan([Add({ task: t, deps: Set(), parent: -1, gate: false })]), setState("running"),
      start(t, s, latest(view, t)), progress(a, rev), nudge(a), silentEnd(a), leaseExpire(a),
      interrupt(a), recoverPending, stop(a, rev), availability(true, true, Set(s)), availability(true, true, Set()),
      block(a, Set(), rev), unblock(a, rev, "Lead", true),
    }
  }

  // `quint run --step=deliveryStep`: a question queued for the Lead and delivered, plain or steered;
  // the full `step` has too many options to reach a steered delivery in 3000 traces.
  action deliveryStep = {
    nondet t = TASKS.oneOf()
    nondet s = SESSIONS.oneOf()
    nondet id = IDS.oneOf()
    nondet a = view.attempts.indices().union(Set(-1)).oneOf()
    any {
      plan([Add({ task: t, deps: Set(), parent: -1, gate: false })]), setState("running"),
      start(t, s, latest(view, t)), ask(a, id), deliver, deliverSteered,
    }
  }

  // `quint run --step=heldStep`: a message held for a Task's next Attempt (ENG-1145), routed when
  // it starts and delivered, so `witnessHeldDelivered` stays covered.
  action heldStep = {
    nondet t = TASKS.oneOf()
    nondet s = SESSIONS.oneOf()
    nondet id = IDS.oneOf()
    nondet a = view.attempts.indices().union(Set(-1)).oneOf()
    val rev = if (view.attempts.indices().contains(a)) view.attempts[a].revision else 1
    any {
      plan([Add({ task: t, deps: Set(), parent: -1, gate: false })]), setState("running"),
      start(t, s, latest(view, t)), stop(a, rev), holdMessage(id, t), deliverHeld(id),
      plan([Cancel({ task: t, revision: view.tasks.get(t).revision })]), restart,
    }
  }

  // `quint run --step=navigatorStep`: a Navigator's attachment, Watch Turns, questions and release,
  // so its witnesses don't depend on how many other options `step` has.
  action navigatorStep = {
    nondet t = TASKS.oneOf()
    nondet s = SESSIONS.oneOf()
    nondet id = IDS.oneOf()
    nondet a = view.attempts.indices().union(Set(-1)).oneOf()
    any {
      plan([Add({ task: t, deps: Set(), parent: -1, gate: false })]), setState("running"),
      attachNavigator(s), start(t, s, latest(view, t)),
      leadTurnEnd(id), leadTurnEndKind(id, 0, false, "rider"), watchDeliveryStep, watchCeiling, messageNavigator, withdrawQuestion(view.steer.signals > 0, view.retrySignals > 0), navigatorAvailability(true), navigatorAvailability(false),
      prepareWatchSteer(id, id, DIGEST_CEILING), sendWatchSteer, settleWatchSteer("accepted"),
      settleWatchSteer("refused"), settleWatchSteer("recovered"),
      askUser(a, id), answer(id, view.navigator), answer(id, USER), escalate(id, view.navigator),
      watchStartupStep, supersedeWatch, recoverWatch, endWatch("completed"), endWatch("stopped"),
      // Completion releases authority, so it waits for some of the Navigator's work to happen.
      all { view.watches > 0 or view.answers.keys().size() > 0, setState("completed") },
    }
  }

  val graphAcyclic = validGraph(view)
  val firstTurnValid = log.indices().forall(i => match log[i].kind {
    | FirstTurnStarted(a) => { val before = foldEvents(log.slice(0, i));
        firstTurnAllowed(before, a) and before.attempts.indices().contains(a) and before.attempts[a].status == "working"
        and latest(before, before.attempts[a].task) == a and not(before.stale.contains(a))
        and not(before.earlyInputs.contains(a)) }
    | _ => true
  })
  val claimsValid = log.indices().forall(i => match log[i].kind {
    | AttemptClaimed(p) => claimable(foldEvents(log.slice(0, i)), p.attempt, p.sha)
      and (p.disposed or not(rejectedHead(foldEvents(log.slice(0, i)), p.attempt, p.sha)))
    | _ => true
  })
  val firstTurnAtMostOnce = view.firstTurns.length() == view.firstTurns.foldl(Set(), (acc, a) => acc.union(Set(a))).size()
  val causesPointBackward = view.attempts.indices().forall(i => view.attempts[i].ref == -1
    or view.attempts[i].ref >= 0 and view.attempts[i].ref < i and view.attempts[view.attempts[i].ref].task == view.attempts[i].task)
  val taskFollowsLatestAttempt = TASKS.forall(t => latest(view, t) < 0 or view.tasks.get(t).canceled
    or taskState(view, t) == leafState(view, t))
  val gatePromotedOnlyAfterAccepted = log.indices().forall(i => match log[i].kind {
    | GatePromoted(t) => { val before = foldEvents(log.slice(0, i));
        before.state != "paused" and ready(before, t) and view.tasks.get(t).gate }
    | _ => true
  }) and view.promotions.length() == view.promotions.foldl(Set(), (acc, x) => acc.union(Set(x))).size()
  val handoverRequestOrdered = log.indices().forall(i => {
    val before = foldEvents(log.slice(0, i))
    match log[i].kind {
      | LeadHandoverRequested(p) => p.from == before.lead and Set("planning", "running", "paused").contains(before.state)
      | LeadChanged(p) => p.request < 0 or (before.handoverRequest == p.request and before.handoverFrom == before.lead
          and Set("planning", "running", "paused").contains(before.state))
      | _ => true
    }
  })
  // A held message waits for its Task's next Attempt; it is routed once, in the commit that starts
  // that Attempt, and only its recipient's receipt delivers it, at most once (ENG-1145).
  // What may sit between an Attempt's start and the routes in its batch: its Round stamp, other routes.
  pure def inStartBatch(e: EventKind): bool = match e {
    | RoundStamped(_) => true
    | MessageRouted(_) => true
    | _ => false
  }
  pure def routes(e: EventKind, id: int): bool = match e { | MessageRouted(p) => p.id == id | _ => false }
  /** The start at index i is followed, within its batch, by the route of held message id. */
  pure def routedInStartBatch(events: List[Event], i: int, id: int): bool = events.indices().exists(j => j > i
    and routes(events[j].kind, id) and events.indices().forall(k => k <= i or k >= j or inStartBatch(events[k].kind)))
  val heldMessagesRouted = log.indices().forall(i => {
    val before = foldEvents(log.slice(0, i))
    match log[i].kind {
      // Every hold still pending on the Task is routed in the batch that starts its next Attempt.
      | AttemptStarted(p) => before.holds.keys().forall(id => before.holds.get(id).task != p.task
          or before.holds.get(id).session >= 0 or routedInStartBatch(log, i, id))
      | MessageHeld(p) => not(before.holds.keys().contains(p.id)) and before.attempts.indices().contains(p.after)
          and before.attempts[p.after].task == p.task and latest(before, p.task) == p.after
          and not(active(before.attempts[p.after])) and before.attempts[p.after].status != "accepted"
          and not(before.tasks.get(p.task).canceled)
      | MessageRouted(p) => before.holds.keys().contains(p.id) and before.holds.get(p.id).session < 0
          // Committed right after the Attempt it routes to starts (the replay stamps its Round between).
          and i > 0 and (match log[i - 1].kind {
            | AttemptStarted(_) => true
            | _ => inStartBatch(log[i - 1].kind)
          })
          and p.attempt == before.attempts.length() - 1
          and latest(before, before.holds.get(p.id).task) == p.attempt and p.attempt > before.holds.get(p.id).after
          and before.attempts[p.attempt].session == p.session
      | WorkerInputDelivered(p) => not(before.holds.keys().contains(p.id)) or (before.holds.get(p.id).session == p.session
          and not(before.inputs.indices().exists(j => before.inputs[j].id == p.id)))
      | _ => true
    }
  })
  val inputDeliveredAtMostOnce = view.inputs.length() == view.inputs.foldl(Set(), (acc, p) => acc.union(Set(p))).size()
  val oneLead = SESSIONS.contains(view.lead)
  val oneActiveAttemptPerSession = SESSIONS.forall(s => view.attempts.select(a => a.session == s and active(a)).length() <= 1)
  val queuedIds = log.foldl([], (acc, e) => match e.kind {
    | NotificationQueued(p) => acc.append(p.id)
    | _ => acc
  })
  // A Claim is announced at once, or held by the Inspection that starts with it.
  pure def announcedOrHeld(events: List[Event], i: int): bool = i < events.length() and (match events[i].kind {
    | NotificationQueued(_) => true
    | InspectionStarted(_) => true
    | _ => false
  })
  val settlesHaveNotifications = log.indices().forall(i => match log[i].kind {
    | AttemptClaimed(_) => announcedOrHeld(log, i + 1) or i + 1 < log.length() and (match log[i + 1].kind {
        | InspectionEnded(p) => p.cause == "claim" and announcedOrHeld(log, i + 2)
        | _ => false
      })
    | AttemptSettled(_) => i + 1 < log.length() and (match log[i + 1].kind { | NotificationQueued(_) => true | _ => false })
    | _ => true
  })
  val exactlyOnceDelivery = queuedIds.length() == queuedIds.foldl(Set(), (acc, id) => acc.union(Set(id))).size()
    and settlesHaveNotifications and view.deliveries.length() == delivered.size()
    and delivered.subseteq(view.notes.keys()) and pending.union(delivered) == view.notes.keys()
  val settledAttemptImmutable = log.indices().forall(i => {
    val before = foldEvents(log.slice(0, i))
    val after = foldEvents(log.slice(0, i + 1))
    before.attempts.indices().forall(a => active(before.attempts[a]) or before.attempts[a] == after.attempts[a])
  })
  val outboxAppliedExactlyOnce = view.applied.length() == view.applied.foldl(Set(), (acc, x) => acc.union(Set(x))).size()
  val onlyOwnerCommits = log.indices().forall(i => match log[i].kind {
    | FirstTurnStarted(_) => true
    | _ => log[i].host == OWNER
  })
  val recoveryHasEligibleProof = log.indices().forall(i => match log[i].kind {
    | AttemptRecoveryContinued(p) => { val before = foldEvents(log.slice(0, i)); before.state == "running" and before.proofs.contains({ attempt: p.attempt, interruption: p.interruption }) }
    | _ => true
  })
  val recoveryAtMostOnce = view.recoveries.length() == view.recoveries.foldl(Set(), (acc, x) => acc.union(Set(x))).size()
    and view.attempts.indices().forall(a => view.recoveries.select(r => r.attempt == a).length() <= 1)
  val settlementOutcomesValid = log.indices().forall(i => match log[i].kind {
    | AttemptSettled(p) => Set("lost", "failed").contains(p.outcome)
    | _ => true
  })
  // A failed settle carries one classified kind; a lost settle is commanded (""), a run-out lease or an archived worker.
  val failureKindValid = log.indices().forall(i => match log[i].kind {
    | AttemptSettled(p) => if (p.outcome == "failed") Set("capacity", "transport", "harness", "implementation").contains(p.kind)
        else p.kind == "" or Set("lease", "archived").contains(p.kind) and not(p.commanded)
    | _ => true
  })
  // An archived worker takes no result away: its Attempt was still working or blocked.
  val archivedSettlesOnlyUnfinished = log.indices().forall(i => match log[i].kind {
    | AttemptSettled(p) => p.kind != "archived" or { val before = foldEvents(log.slice(0, i));
        Set("working", "blocked").contains(before.attempts[p.attempt].status) }
    | _ => true
  })
  // A lease settles only the current working Attempt it ran for, silent since, on a Host that is not Offline.
  // Read from the log, not `leases`: what starts a lease for a, and what from a ends one.
  pure def leaseStarts(e: EventKind, a: int): bool = match e {
    | NotificationQueued(p) => p.kind == "stopped" and p.id == STOPPED + a
    | AttemptInterrupted(p) => p.attempt == a and p.interruption >= 2
    | _ => false
  }
  pure def attemptActive(e: EventKind, a: int, session: int): bool = match e {
    | AttemptProgressed(x) => x == a
    | AttemptNudged(x) => x == a
    | FirstTurnStarted(x) => x == a
    | AttemptBlocked(p) => p.attempt == a
    | AttemptUnblocked(p) => p.attempt == a
    | AttemptRecoveryContinued(p) => p.attempt == a
    | WorkerInputDelivered(p) => p.session == session
    | _ => false
  }
  /** Some lease start for a precedes index i with no activity from a in between. */
  pure def silentSinceLease(events: List[Event], i: int, a: int, session: int): bool =
    events.indices().exists(j => j < i and leaseStarts(events[j].kind, a)
      and events.indices().forall(k => k <= j or k >= i or not(attemptActive(events[k].kind, a, session))))
  val leaseSettlesOnlySilent = log.indices().forall(i => match log[i].kind {
    | AttemptSettled(p) => p.kind != "lease" or { val before = foldEvents(log.slice(0, i));
        before.state == "running" and before.attempts[p.attempt].status == "working" and latest(before, before.attempts[p.attempt].task) == p.attempt
        and silentSinceLease(log, i, p.attempt, before.attempts[p.attempt].session)
        and not(before.stale.contains(p.attempt)) and not(p.stale) }
    | _ => true
  })
  // A delivery says something: pending items, or an audit naming Gates that were stalled when it committed.
  val auditNamesStalledGates = log.indices().forall(i => match log[i].kind {
    | LeadNotified(p) => (p.ids != Set() or p.audit != Set() or p.slots != Set()) and p.audit.subseteq(stalledGates(foldEvents(log.slice(0, i))))
    | _ => true
  })
  // A slot stall named to the Lead was one when it committed, and no earlier audit named it.
  val slotAuditOncePerStall = log.indices().forall(i => match log[i].kind {
    | LeadNotified(p) => { val before = foldEvents(log.slice(0, i));
        p.slots.subseteq(stalledSlots(before)) and p.slots.intersect(before.slotAudited) == Set() }
    | _ => true
  })
  val staleNeverSettlesWithoutCommand = log.indices().forall(i => match log[i].kind {
    | AttemptSettled(p) => not(p.stale) or p.commanded
    | _ => true
  })
  val noOldLeadDelivery = log.indices().forall(i => match log[i].kind {
    | LeadNotified(p) => p.lead == foldEvents(log.slice(0, i)).lead
    | _ => true
  })
  val acceptanceMatchesClaim = log.indices().forall(i => match log[i].kind {
    | AttemptAccepted(p) => foldEvents(log.slice(0, i)).attempts[p.attempt].status == "review"
      and foldEvents(log.slice(0, i)).attempts[p.attempt].sha == p.sha
    | _ => true
  })
  val reviewMetadataValid = log.indices().forall(i => match log[i].kind {
    | ClaimApproved(a) => foldEvents(log.slice(0, i)).attempts[a].status == "review"
    | ClaimHandedUp(a) => foldEvents(log.slice(0, i)).attempts[a].status == "review"
    | AttemptNudged(a) => foldEvents(log.slice(0, i)).attempts[a].status == "working"
    | AttemptRejected(p) => Set("review", "blocked").contains(foldEvents(log.slice(0, i)).attempts[p.attempt].status)
    | _ => true
  }) and view.nudges.length() == view.nudges.foldl(Set(), (acc, a) => acc.union(Set(a))).size()
    and view.approvals.length() == view.approvals.foldl(Set(), (acc, a) => acc.union(Set(a))).size()
    and view.handups.length() == view.handups.foldl(Set(), (acc, a) => acc.union(Set(a))).size()
  val blockTransitionsValid = log.indices().forall(i => {
    val before = foldEvents(log.slice(0, i))
    match log[i].kind {
      | AttemptBlocked(p) => before.attempts[p.attempt].status == "working"
        and not(before.tasks.get(before.attempts[p.attempt].task).gate)
        and p.on.forall(t => before.tasks.get(t).declared and not(before.tasks.get(t).canceled) and t != before.attempts[p.attempt].task)
        and p.on.forall(t => not(reach(before, t).contains(before.attempts[p.attempt].task)))
        and (p.on.size() == 0 or not(p.on.forall(t => accepted(before, t))))
      | AttemptUnblocked(p) => before.attempts[p.attempt].status == "blocked" and p.turn and p.fresh
        and (p.cause == "Lead" or p.cause == "Accepted" and before.blocks.get(p.attempt).size() > 0 and before.blocks.get(p.attempt).forall(t => accepted(before, t)))
      | _ => true
    }
  })
  val lifecycleValid = log.indices().forall(i => match log[i].kind {
    | ConstellationStateChanged(s) => lifecycleTransition(foldEvents(log.slice(0, i)).state, s)
    | ConstellationPaused(by) => recordsPause(foldEvents(log.slice(0, i)), by)
    | _ => true
  })
  val resourceCapacity = log.indices().forall(i => {
    val v = foldEvents(log.slice(0, i + 1))
    v.holders.size() <= v.capacity
  })
  val resourceRemovalSafe = log.indices().forall(i => match log[i].kind {
    | ResourceRemoved => foldEvents(log.slice(0, i)).holders == Set() and foldEvents(log.slice(0, i)).waiters == []
    | ResourceLeaseQueued(_) => foldEvents(log.slice(0, i)).capacity > 0
    | _ => true
  })
  val fifoGrantOrder = log.indices().forall(i => match log[i].kind {
    | ResourceLeased(id) => foldEvents(log.slice(0, i)).waiters.length() > 0 and foldEvents(log.slice(0, i)).waiters[0] == id
    | _ => true
  })
  // Liveness requires the owner to return, holders to release, and the grant action to run fairly.
  temporal fifoWaiterEventuallyGranted = IDS.forall(id =>
    (always(ownerAvailable and view.capacity > 0 and not(view.canceled.contains(id))) and grant.weakFair(log) and release(id).weakFair(log)
      and IDS.forall(holder => release(holder).weakFair(log)))
    implies (has(view.waiters, id) leadsTo has(view.grants, id)))
  temporal everyNotificationEventuallyDelivered =
    (always(ownerAvailable and view.state == "running") and deliver.weakFair(log))
    implies (0.to(30).forall(id => view.notes.keys().contains(id) leadsTo delivered.contains(id)))
  // --- Logbook (ADR 0119) ---
  // A note names a declared Task and its latest Attempt, and a worker's note comes from an active one.
  val notesValid = log.indices().forall(i => match log[i].kind {
    | LogbookNoted(p) => { val before = foldEvents(log.slice(0, i));
        before.tasks.get(p.task).declared and p.attempt == latest(before, p.task)
        and Set("planning", "running", "paused").contains(before.state)
        and Set("worker", "lead", "you").contains(p.author)
        and (p.author != "worker" or p.attempt >= 0 and active(before.attempts[p.attempt])) }
    | _ => true
  })
  // Attempt boundaries hold: once a Task's next Attempt has an entry, no later entry is filed under an earlier one.
  val logbookSpansAttemptsInOrder = TASKS.forall(t => {
    val entries = logbook(log, t)
    entries.indices().forall(i => all {
      entries[i].attempt < 0 or view.attempts[entries[i].attempt].task == t,
      i == 0 or entries[i - 1].attempt <= entries[i].attempt and entries[i - 1].at < entries[i].at,
    })
  })
  val logbookValid = notesValid and logbookSpansAttemptsInOrder
  // --- Inspection (ADR 0119) ---
  pure def isSettle(events: List[Event], i: int): bool = i < events.length() and (match events[i].kind {
    | NotificationQueued(p) => p.kind == "settle"
    | _ => false
  })
  // An Inspection starts with the Claim it reads, on that Claim's head, and never on a Gate.
  val inspectionStartsWithItsClaim = log.indices().forall(i => match log[i].kind {
    | InspectionStarted(p) => { val before = foldEvents(log.slice(0, i));
        before.attempts.indices().contains(p.attempt) and before.attempts[p.attempt].status == "review"
        and before.attempts[p.attempt].sha == p.sha and pendingInspection(before, p.attempt) < 0
        and not(before.tasks.get(before.attempts[p.attempt].task).gate)
        and i > 0 and (match log[i - 1].kind {
          | AttemptClaimed(c) => c.attempt == p.attempt
          | InspectionEnded(c) => c.cause == "claim"
          | _ => false
        }) }
    | _ => true
  })
  // A verdict is recorded once, by an Inspection still holding its Claim: a stale one is refused.
  val verdictsAreCurrent = log.indices().forall(i => match log[i].kind {
    | InspectionRecorded(p) => holding(foldEvents(log.slice(0, i)), p.inspection)
        and Set("lead", "accepted", "sent_back").contains(p.route)
    | InspectionEnded(p) => { val before = foldEvents(log.slice(0, i));
        before.inspections.indices().contains(p.inspection) and before.inspections[p.inspection].state == "pending"
        and Set("claim", "review", "lost").contains(p.cause) }
    | _ => true
  })
  // The verdict routes: to the Lead, to Accept on the inspected head under the grant, or to a
  // send-back whose next Attempt starts with it. A lost Inspection releases its Claim to the Lead.
  val verdictRoutes = log.indices().forall(i => match log[i].kind {
    | InspectionRecorded(p) => { val before = foldEvents(log.slice(0, i));
        val h = before.inspections[p.inspection];
        if (p.route == "lead") isSettle(log, i + 1)
        else if (p.route == "accepted") h.accept and i + 1 < log.length() and (match log[i + 1].kind {
          | AttemptAccepted(q) => q.attempt == h.attempt and q.sha == h.sha
          | _ => false
        })
        else before.state == "paused" or (i + 2 < log.length() and (match log[i + 1].kind {
          | AttemptRejected(q) => q.attempt == h.attempt and q.reason != ""
          | _ => false
        }) and (match log[i + 2].kind {
          | AttemptStarted(q) => q.ref == h.attempt and q.task == before.attempts[h.attempt].task
          | _ => false
        })) }
    | InspectionEnded(p) => p.cause != "lost" or isSettle(log, i + 1)
    | _ => true
  })
  // The Lead hears nothing of a held Claim: no settle is queued with the Inspection that holds it.
  val heldClaimIsSilent = log.indices().forall(i => match log[i].kind {
    | InspectionStarted(_) => not(isSettle(log, i + 1))
    | InspectionEnded(p) => p.cause != "claim" or i > 0 and (match log[i - 1].kind {
        | AttemptClaimed(c) => c.attempt == foldEvents(log.slice(0, i)).inspections[p.inspection].attempt
        | _ => false
      })
    | _ => true
  })
  val inspectionValid = inspectionStartsWithItsClaim and verdictsAreCurrent and verdictRoutes and heldClaimIsSilent

  // --- Navigator (ADR 0124) ---
  pure def attaches(e: EventKind): bool = match e {
    | NavigatorAttached(_) => true
    | _ => false
  }
  // One Navigator per Constellation, attached while it is open, and never its Lead.
  val navigatorAttachedOnce = log.indices().forall(i => match log[i].kind {
    | NavigatorAttached(s) => { val before = foldEvents(log.slice(0, i));
        before.navigator < 0 and constellationOpen(before.state) and s != before.lead
        and not(log.indices().exists(j => j < i and attaches(log[j].kind))) }
    | _ => true
  })
  val navigatorIsNotLead = view.navigator < 0 or view.navigator != view.lead
  // The Navigator is released in the decision that completes or archives, named after the state
  // it closed in, and only then: no decision leaves a closed Constellation with its Navigator.
  val navigatorReleasedAtTheEnd = (constellationOpen(view.state) or view.navigator < 0) and log.indices().forall(i => match log[i].kind {
    | NavigatorReleased(p) => { val before = foldEvents(log.slice(0, i));
        before.navigator >= 0 and p.session == before.navigator
        and not(constellationOpen(before.state)) and p.reason == releaseReason(before.state)
        and (not(p.finalWatch) or Set("completed", "archived").contains(p.reason)) }
    | _ => true
  })
  def steerIdUsed(id: int): bool = log.indices().exists(i => match log[i].kind {
    | WatchSteerPrepared(p) => p.key.id == id
    | _ => false
  })
  // A receipt settles its preparation, never the newer window or a terminal release.
  val watchSteersValid = log.indices().forall(i => match log[i].kind {
    | WatchSteerPrepared(p) => { val before = foldEvents(log.slice(0, i));
        before.navigator >= 0 and before.navigator == p.key.navigator and before.steer.key.id < 0
        and retryId(before) < 0 and p.proof and p.at >= 0 and watchDue(before, p.at)
        and p.key.id >= 0 and not(log.indices().exists(j => j < i and (match log[j].kind {
          | WatchSteerPrepared(other) => other.key.id == p.key.id
          | _ => false
        })))
        and p.key.turns.subseteq(before.unwatched) and p.ends.keys() == p.key.turns
        and p.key.turns.forall(id => p.ends.get(id) == before.endTimes.get(id))
        and p.questions.subseteq(before.routed) and p.signals >= 0 and p.signals <= before.navSignal
        and p.more == leftoverWatch(before, p.key.turns, p.questions, p.signals) }
    | WatchSteerSettled(p) => { val before = foldEvents(log.slice(0, i));
        before.steer.key.id >= 0 and before.steer.key == p.key
        and Set("accepted", "refused", "recovered").contains(p.outcome) }
    | _ => true
  }) and nav.sent.indices().forall(i => steerIdUsed(nav.sent[i])
    and not(nav.sent.indices().exists(j => j < i and nav.sent[j] == nav.sent[i])))
  // A standalone Watch Turn covers the digest still pending when it starts.
  val watchTurnsValid = view.unwatched.intersect(view.watched) == Set()
    and view.ceilingTurns.subseteq(view.unwatched) and log.indices().forall(i => match log[i].kind {
    | LeadTurnEnded(p) => { val before = foldEvents(log.slice(0, i));
        before.navigator >= 0 and p.at >= 0 and not(before.unwatched.union(before.watched).contains(p.id)) }
    | LeadTurnReopened(id) => { val before = foldEvents(log.slice(0, i));
        before.navigator >= 0 and before.unwatched.union(before.watched).union(before.proseCandidates).contains(id) }
    | LeadReplyInput(_) => foldEvents(log.slice(0, i)).navigator >= 0
    | NavigatorMessaged => { val before = foldEvents(log.slice(0, i)); before.navigator >= 0 and constellationOpen(before.state) }
    | NavigatorSignalWithdrawn(p) => withdrawable(foldEvents(log.slice(0, i)), p.prepared, p.retried)
    | LeadProseCandidate(_) => foldEvents(log.slice(0, i)).navigator >= 0
    | LeadProseChecked(id) => foldEvents(log.slice(0, i)).proseCandidates.contains(id)
    | NavigatorProseQuestion(id) => { val before = foldEvents(log.slice(0, i));
        before.navigator >= 0 and before.unwatched.union(before.proseCandidates).contains(id) }
    | NavigatorWatched(p) => { val before = foldEvents(log.slice(0, i));
        watchRecipient(before) >= 0 and p.navigator == watchRecipient(before)
        and before.steer.key.id < 0 and p.retry == retryId(before)
        and (if (p.steered) p.watch < 0 and p.retry < 0 else receiptMatches(before, p))
        and watchPageValid(before, p)
        // Legacy logs lack a clock and accepted a routine end as a wake.
        and (watchDue(before, p.at) or (p.at == -1 and p.turns != Set())) }
    | _ => true
  })
  pure def leftoverWatch(v: View, turns: Set[int], questions: Set[int], signals: int): bool =
    v.unwatched.exclude(turns) != Set() or v.routed.union(v.finalQuestions).exclude(questions) != Set() or v.navSignal > signals
  pure def watchPageValid(v: View, p: WatchReceipt): bool =
    if (p.page.signals < 0) p.turns == v.unwatched else
      p.turns.subseteq(v.unwatched) and p.page.questions.subseteq(v.routed.union(v.finalQuestions))
      and p.page.signals <= v.navSignal and p.page.recoveredSignals >= 0
      and p.page.recoveredSignals <= v.retrySignals and p.page.recoveredSignals <= p.page.signals
      and (p.turns != Set() or p.page.questions != Set() or p.page.signals > 0 or v.finalNav >= 0)
      and p.page.more == leftoverWatch(v, p.turns, p.page.questions, p.page.signals)
  // A fresh standalone Turn consumes one receipt; later executions only reopen its durable ID.
  pure def receiptMatches(v: View, p: WatchReceipt): bool = v.lastWatch == p.watch
    and v.watchExecutions.keys().contains(p.watch) and {
      val turn = v.watchExecutions.get(p.watch)
      turn.state == "working" and not(turn.received) and turn.key.navigator == p.navigator
        and turn.key.turns == p.turns and (if (p.page.signals < 0) not(turn.key.final) or v.finalNav == p.navigator
          else turn.key.final == (v.finalNav == p.navigator and not(p.page.more)))
    }
  pure def receiptFollows(events: List[Event], i: int, id: int): bool =
    i + 1 < events.length() and (match events[i + 1].kind {
      | NavigatorWatched(p) => not(p.steered) and p.watch == id
      | _ => false
    })
  val watchRecoveryValid = log.indices().forall(i => match log[i].kind {
    | WatchTurnStarted(p) => {
        val before = foldEvents(log.slice(0, i))
        val id = p.key.id
        p.clean and if (before.watchExecutions.keys().contains(id)) {
          val turn = before.watchExecutions.get(id)
          p.key == turn.key and turn.received and before.lastWatch == id
            and (turn.state == "interrupted" or p.commanded and turn.state == "stopped")
        } else watchState(before) != "interrupted" and receiptFollows(log, i, id)
      }
    | WatchTurnEnded(p) => {
        val before = foldEvents(log.slice(0, i))
        val id = p.key.id
        before.watchExecutions.keys().contains(id) and {
          val turn = before.watchExecutions.get(id)
          turn.key == p.key and turn.state == "working" and turn.received
            and Set("completed", "failed", "interrupted", "stopped").contains(p.state)
        }
      }
    | WatchTurnSuperseded(id) => foldEvents(log.slice(0, i)).lastWatch == id
    | FinalWatchNotified(id) => {
        val before = foldEvents(log.slice(0, i))
        before.watchExecutions.keys().contains(id) and {
          val turn = before.watchExecutions.get(id)
          turn.key.final and turn.state == "working" and turn.received and not(turn.notified)
        }
      }
    | _ => true
  })
  // A question is answered once, by a role that may: the Navigator only a question to the user it
  // has not escalated. An escalation is the attached Navigator's, once, on an open question to the user.
  val questionAuthorityValid = log.indices().forall(i => match log[i].kind {
    | NotificationQueued(p) => p.kind != "navigator_question" or foldEvents(log.slice(0, i)).navigator >= 0
    | QuestionEscalated(id) => { val before = foldEvents(log.slice(0, i));
        before.navigator >= 0 and toUser(askKind(before, id)) and unanswered(before, id)
        and not(before.escalated.contains(id)) }
    | QuestionAnswered(p) => { val before = foldEvents(log.slice(0, i));
        unanswered(before, p.id) and (p.by == "user"
          or p.by == "lead" and askKind(before, p.id) == "question"
          or p.by == "navigator" and toUser(askKind(before, p.id)) and before.navigator >= 0
            and not(before.escalated.contains(p.id))) }
    | _ => true
  })
  // No session answers a permission approval: not the Lead, and not the Navigator.
  val approvalsAreTheUsers = mayAnswer(view, "approval", 0, USER) and SESSIONS.forall(s => not(mayAnswer(view, "approval", 0, s)))
  val navigatorValid = all {
    navigatorAttachedOnce, navigatorIsNotLead, navigatorReleasedAtTheEnd, watchTurnsValid,
    questionAuthorityValid, approvalsAreTheUsers, watchRecoveryValid, watchSteersValid,
  }
  // Liveness needs the owner and a Navigator that stays attached and returns, and the watch to run fairly.
  temporal everyLeadTurnEventuallyWatched =
    (always(ownerAvailable and nav.ready and not(nav.away) and view.navigator >= 0) and watch.weakFair(log))
    implies (IDS.forall(id => (view.unwatched.contains(id) leadsTo view.watched.contains(id))
      and (view.routed.contains(id) leadsTo not(view.routed.contains(id)))))

  // --- Loops (ADR 0122) ---
  pure def loopEvent(e: EventKind): bool = match e {
    | LoopChecked(_) => true
    | LoopCheckStarted(_) => true
    | LoopCheckSpawned(_) => true
    | LoopCheckSettled(_) => true
    | LoopRoundStarted(_) => true
    | LoopExited(_) => true
    | LoopStopped(_) => true
    | LoopCapRaised(_) => true
    | LoopTightened(_) => true
    | LoopRecheckRequested(_) => true
    | LoopEnded(_) => true
    | LoopHandedUp(_) => true
    | _ => false
  }
  // A Round gives the Loop's Tasks new Attempts and nothing else: no Loop event moves an edge.
  val roundsKeepEdges = log.indices().forall(i => not(loopEvent(log[i].kind))
    or foldEvents(log.slice(0, i)).tasks == foldEvents(log.slice(0, i + 1)).tasks)
  pure def currentReading(before: View, p: { task: int, round: int, met: bool, ran: bool, runId: int, basis: Set[int], tip: int }): bool =
    p.basis == roundBasis(before, p.task) and readBy(before.loops.get(p.task), p.ran, p.runId, p.basis, p.tip)
  // A check reads a complete Round, whose every Task has an accepted Attempt started in that Round,
  // and what follows it is decided by the reading alone.
  val loopChecksValid = log.indices().forall(i => {
    val before = foldEvents(log.slice(0, i))
    match log[i].kind {
      | LoopChecked(p) => checkDue(before, p.task) and before.loops.get(p.task).round == p.round and (p.ran or not(p.met))
        and currentReading(before, p)
        and (before.state == "paused" and p.ran and not(p.met) and p.round < before.loops.get(p.task).cap
          or i + 1 < log.length() and (match log[i + 1].kind {
          | LoopExited(q) => q.task == p.task and q.round == p.round and p.met
          | LoopStopped(q) => q.task == p.task and q.round == p.round and (if (q.cause == "check") not(p.ran)
              else q.cause == "cap" and p.ran and not(p.met) and p.round >= before.loops.get(p.task).cap)
          | LoopRoundStarted(q) => q.task == p.task and p.ran and not(p.met) and p.round < before.loops.get(p.task).cap
          | _ => false
        }))
      | LoopRoundStarted(p) => isLoop(before, p.task) and p.round == before.loops.get(p.task).round + 1
        and p.round <= before.loops.get(p.task).cap and i > 0 and
        (before.state == "running" and before.loops.get(p.task).status == "running" and before.loops.get(p.task).checked or (match log[i - 1].kind {
          | LoopChecked(q) => q.task == p.task
          | LoopCapRaised(q) => q.task == p.task and before.loops.get(p.task).status == "capped"
          | _ => false
        }))
      | LoopExited(p) => i > 0 and (match log[i - 1].kind { | LoopChecked(q) => q.task == p.task and q.met | _ => false })
      | LoopStopped(p) => i > 0 and (match log[i - 1].kind { | LoopChecked(q) => q.task == p.task | _ => false })
      | _ => true
    }
  })
  // A Loop exits only on a reading of the current Round state: the Attempts accepted in the Round
  // when the reading commits, and for a command the recorded run of those Attempts and that head.
  val loopExitsOnCurrentReading = log.indices().forall(i => match log[i].kind {
    | LoopExited(p) => i > 0 and (match log[i - 1].kind {
        | LoopChecked(q) => q.task == p.task and q.met and currentReading(foldEvents(log.slice(0, i - 1)), q)
        | _ => false
      })
    | _ => true
  })
  // A command run is recorded on the Round as it stands, numbered, and names the run it replaces,
  // so a Round has at most one unread run; a recorded run belongs to a Round not yet read.
  // A run is recorded before its process: the process is recorded once, for the run that waits for
  // one, and only a run with a process is read as having run. A settlement ends the recorded run
  // in any Loop status, and says "unspawned" exactly when no process was recorded for it.
  // A recorded run ends only by the reading that names it or by its settlement: a check that did
  // not run keeps it, and no recheck is taken beside it (`loopActionsValid`).
  val loopRunsValid = log.indices().forall(i => {
    val before = foldEvents(log.slice(0, i))
    match log[i].kind {
      | LoopCheckStarted(p) => checkDue(before, p.task) and before.loops.get(p.task).command
        and p.round == before.loops.get(p.task).round and p.basis == roundBasis(before, p.task) and p.tip >= 0
        and p.runId == before.loops.get(p.task).runs and p.replaces == before.loops.get(p.task).runId
      | LoopCheckSpawned(p) => isLoop(before, p.task) and p.runId >= 0 and p.runId == before.loops.get(p.task).runId
        and p.round == before.loops.get(p.task).round and not(before.loops.get(p.task).spawned)
      | LoopCheckSettled(p) => isLoop(before, p.task) and p.runId >= 0 and p.runId == before.loops.get(p.task).runId
        and p.round == before.loops.get(p.task).round
        and Set("ended", "orphaned", "unspawned").contains(p.outcome)
        and (p.outcome == "unspawned") == not(before.loops.get(p.task).spawned)
      | LoopChecked(p) => p.runId < 0 or (before.loops.get(p.task).runId == p.runId and before.loops.get(p.task).spawned)
      | _ => true
    }
  }) and view.loops.keys().forall(l => {
    val loop = view.loops.get(l)
    loop.runId < loop.runs and (loop.runId < 0 or loop.command)
      and (loop.spawned implies loop.runId >= 0)
      // A run outlives a reading only when the check did not run: the Loop stopped unchecked.
      and ((loop.runId >= 0 and loop.checked) implies Set("unchecked", "ended").contains(loop.status))
  })
  // The Lead's and the user's actions reach only a Loop that can still take them.
  val loopActionsValid = log.indices().forall(i => {
    val before = foldEvents(log.slice(0, i))
    match log[i].kind {
      | LoopDeclared(p) => before.tasks.get(p.task).declared and not(loopStarted(before, p.task)) and p.cap >= 1
      | LoopDropped(t) => isLoop(before, t) and not(loopStarted(before, t))
      | LoopCapRaised(p) => open(before, p.task) and p.cap > before.loops.get(p.task).cap
      | LoopTightened(p) => open(before, p.task) and p.round == before.loops.get(p.task).round
        and not(before.loops.get(p.task).auto) and not(before.loops.get(p.task).command)
        and tighter(before.loops.get(p.task).bar, p.bar)
      | LoopRecheckRequested(p) => open(before, p.task) and before.loops.get(p.task).status == "unchecked"
        and before.loops.get(p.task).runId < 0
      | LoopEnded(p) => open(before, p.task)
      | LoopHandedUp(p) => open(before, p.task) and before.loops.get(p.task).status != "running" and not(before.loops.get(p.task).handed)
      | RoundStamped(p) => before.attempts.indices().contains(p.attempt) and before.attempts[p.attempt].round == p.round
      | _ => true
    }
  })
  // A Loop never runs past its cap, keeps its shape, and a Claims-reading one is never left due.
  val loopStateValid = view.loops.keys().forall(l => {
    val loop = view.loops.get(l)
    all {
      view.tasks.get(l).declared, 1 <= loop.round, loop.round <= loop.cap,
      Set("running", "exited", "capped", "unchecked", "ended").contains(loop.status),
      not(loop.handed) or Set("capped", "unchecked").contains(loop.status),
      view.state == "paused" or not(loop.auto) or not(checkDue(view, l)),
    }
  }) and loopShapeValid(view)
    and view.attempts.indices().forall(a => view.attempts[a].round >= 0
      and (holder(view, view.attempts[a].task) < 0 or view.attempts[a].round <= view.loops.get(holder(view, view.attempts[a].task)).round))
    and TASKS.forall(t => view.tasks.get(t).round == 0
      or holder(view, t) >= 0 and view.tasks.get(t).round <= view.loops.get(holder(view, t)).round)
  val loopValid = roundsKeepEdges and loopChecksValid and loopActionsValid and loopStateValid
    and loopExitsOnCurrentReading and loopRunsValid

  val safety = all {
    logbookValid, inspectionValid, navigatorValid, loopValid,
    graphAcyclic, causesPointBackward, taskFollowsLatestAttempt, gatePromotedOnlyAfterAccepted,
    oneLead, firstTurnValid, claimsValid, firstTurnAtMostOnce, oneActiveAttemptPerSession, exactlyOnceDelivery, settledAttemptImmutable,
    outboxAppliedExactlyOnce, onlyOwnerCommits, recoveryAtMostOnce, recoveryHasEligibleProof, settlementOutcomesValid, staleNeverSettlesWithoutCommand,
    noOldLeadDelivery, handoverRequestOrdered, inputDeliveredAtMostOnce, heldMessagesRouted, blockTransitionsValid, lifecycleValid, reviewMetadataValid, resourceCapacity, resourceRemovalSafe, fifoGrantOrder, acceptanceMatchesClaim,
    failureKindValid, auditNamesStalledGates, slotAuditOncePerStall, leaseSettlesOnlySilent, archivedSettlesOnlyUnfinished,
  }
  val witnessClaim = view.attempts.indices().exists(i => view.attempts[i].status == "review")
  val witnessAccepted = view.attempts.indices().exists(i => view.attempts[i].status == "accepted")
  val witnessGate = view.promotions.length() > 0
  val witnessHandover = view.lead != 0
  val witnessHeldDelivered = view.holds.keys().exists(id => view.inputs.indices().exists(i => view.inputs[i].id == id))
  val witnessDelivery = view.deliveries.length() > 0
  val witnessSteeredDelivery = view.steers > 0
  val witnessAudit = view.audited != Set()
  val witnessSlotAudit = view.slotAudited != Set()
  val witnessRelay = view.applied.length() > 0
  val witnessRecovery = view.recoveries.length() > 0
  val witnessLease = view.grants.length() > 0
  val witnessInspection = view.inspections.indices().exists(i => view.inspections[i].state == "approved")
  val witnessInspectorAccept = view.inspections.indices().exists(i => view.inspections[i].state == "accepted")
  val witnessInspectorSendBack = view.inspections.indices().exists(i => view.inspections[i].state == "sent_back")
  val witnessLeaseLost = log.indices().exists(i => match log[i].kind { | AttemptSettled(p) => p.kind == "lease" | _ => false })
  val witnessNavigator = view.navigator >= 0
  val witnessWatch = view.watches > 0
  val witnessQuestionWake = log.indices().exists(i => match log[i].kind {
    | NavigatorWatched(p) => p.turns == Set()
    | _ => false
  })
  val witnessCatchUp = nav.missed.intersect(view.watched) != Set()
  val witnessNavigatorAnswer = view.answers.keys().exists(id => view.answers.get(id) == "navigator")
  val witnessEscalationAnswered = view.escalated.exists(id => view.answers.keys().contains(id))
  val witnessNavigatorReleased = log.indices().exists(i => match log[i].kind {
    | NavigatorReleased(_) => true
    | _ => false
  })
  val witnessLoopRound = view.loops.keys().exists(l => view.loops.get(l).round > 1)
  val witnessLoopExited = view.loops.keys().exists(l => view.loops.get(l).status == "exited" and not(view.loops.get(l).auto))
  val witnessLoopChecksExit = view.loops.keys().exists(l => view.loops.get(l).status == "exited" and view.loops.get(l).auto)
  val witnessLoopCapped = view.loops.keys().exists(l => view.loops.get(l).status == "capped")
  val witnessLoopUnchecked = view.loops.keys().exists(l => view.loops.get(l).status == "unchecked")
  val witnessLoopEnded = view.loops.keys().exists(l => view.loops.get(l).status == "ended")
  // A raised cap ran the Round the old cap stopped.
  val witnessLoopRaised = log.indices().exists(i => i > 0 and (match log[i].kind {
    | LoopRoundStarted(p) => (match log[i - 1].kind { | LoopCapRaised(q) => q.task == p.task | _ => false })
    | _ => false
  }))
  val witnessLoopTightened = log.indices().exists(i => match log[i].kind { | LoopTightened(_) => true | _ => false })
  val witnessLoopHandedUp = view.loops.keys().exists(l => view.loops.get(l).handed)
  // A run was replaced by another: a restart, or a Round that changed under a run.
  val witnessLoopRunReplaced = log.indices().exists(i => match log[i].kind { | LoopCheckStarted(p) => p.replaces >= 0 | _ => false })
  // A recorded run whose Round changed under it: what it reads is no longer the Round.
  // A run recorded with nothing spawned was settled: a crash between the record and the spawn.
  val witnessLoopRunUnspawned = log.indices().exists(i => match log[i].kind { | LoopCheckSettled(p) => p.outcome == "unspawned" | _ => false })
  // A run was settled in a Loop no check will read again: recorded before its Loop ended.
  val witnessLoopRunSettledAfterEnd = log.indices().exists(i => match log[i].kind {
    | LoopCheckSettled(p) => foldEvents(log.slice(0, i)).loops.get(p.task).status == "ended"
    | _ => false
  })
  // A check that did not run left a recorded run in place: the Loop stopped unchecked beside it.
  val witnessLoopRunKeptUnchecked = view.loops.keys().exists(l => view.loops.get(l).status == "unchecked"
    and view.loops.get(l).runId >= 0)
  val witnessLoopRunStale = view.loops.keys().exists(l => view.loops.get(l).runId >= 0
    and roundBasis(view, l) != view.loops.get(l).runOn)
  val witnessFixTask = TASKS.exists(t => view.tasks.get(t).round > 0)
  val witnessNote = log.indices().exists(i => match log[i].kind {
    | LogbookNoted(_) => true
    | _ => false
  })
}


module current_constellations {
  import constellations(
    TASKS = Set(0, 1, 2), SESSIONS = Set(0, 1, 2, 3), IDS = Set(0, 1, 2, 3, 4, 5),
    OWNER = "lead-host", CAPACITY = 2,
  ).*
}

// Ephemeral Client transport facts; acknowledgements alone commit the durable owner unblock.
module constellation_delivery_relay {
  type Relay = {
    dependencyAccepted: bool, busy: bool, inFlight: bool, receipt: bool,
    ownerConnected: bool, ownerEpoch: int, launchEpoch: int,
    ackEpoch: int, ownerAtAck: int, acknowledged: bool, blocked: bool,
    unblocks: int, attempts: int, wake: bool, reconnectedDuringApply: bool,
  }
  var relay: Relay
  action init = relay' = {
    dependencyAccepted: false, busy: true, inFlight: false, receipt: false,
    ownerConnected: true, ownerEpoch: 0, launchEpoch: -1,
    ackEpoch: -1, ownerAtAck: -1, acknowledged: false, blocked: true,
    unblocks: 0, attempts: 0, wake: false, reconnectedDuringApply: false,
  }
  action acceptDependency = relay' = { ...relay, dependencyAccepted: true, wake: true }
  action launch = all {
    relay.dependencyAccepted and relay.ownerConnected and relay.wake,
    not(relay.inFlight) and not(relay.acknowledged) and relay.attempts < 2,
    relay' = { ...relay, inFlight: true, launchEpoch: relay.ownerEpoch, attempts: relay.attempts + 1, wake: false },
  }
  action turnEnded = relay' = { ...relay, busy: false }
  action applyReceipt = all {
    relay.inFlight and not(relay.busy),
    relay' = { ...relay, receipt: true },
  }
  action disconnectOwner = relay' = { ...relay, ownerConnected: false }
  action reconnectOwner = relay' = {
    ...relay, ownerConnected: true, ownerEpoch: relay.ownerEpoch + 1, attempts: 0, wake: true,
    reconnectedDuringApply: relay.reconnectedDuringApply or relay.inFlight,
  }
  action cleanup = relay' = { ...relay, inFlight: false, wake: true }
  action graphChanged = relay' = { ...relay, attempts: 0, wake: true }
  action acknowledge = all {
    relay.inFlight and relay.receipt and relay.ownerConnected and not(relay.acknowledged),
    relay' = { ...relay, acknowledged: true, blocked: false, unblocks: relay.unblocks + 1,
      ackEpoch: relay.ownerEpoch, ownerAtAck: relay.ownerEpoch },
  }
  action step = any {
    acceptDependency, launch, turnEnded, applyReceipt, disconnectOwner,
    reconnectOwner, cleanup, graphChanged, acknowledge,
  }
  val safety = relay.unblocks <= 1 and (relay.acknowledged implies all {
    relay.receipt, not(relay.busy), not(relay.blocked), relay.ackEpoch == relay.ownerAtAck,
  })
  val witnessReconnectAck = relay.reconnectedDuringApply and relay.acknowledged
  val witnessRetry = relay.attempts == 2
}

module constellation_fx_startup {
  type State = { lead: str, prepared: str, placed: str, started: str }
  var s: State

  pure def workerMode(lead: str): str = if (lead == "plan") "supervised" else lead
  pure def fxAllowed(lead: str): bool = lead != "auto-edits"

  action init = s' = { lead: "auto", prepared: "", placed: "", started: "" }
  action setLead(mode: str): bool = s' = { ...s, lead: mode }
  action prepare = s' = if (fxAllowed(s.lead)) { ...s, prepared: workerMode(s.lead) } else s
  action place = s' = if (fxAllowed(s.lead)) { ...s, placed: s.prepared } else s
  action admitLocal = s' = if (fxAllowed(s.lead)) { ...s, started: s.placed } else s
  action startRemote = s' = { ...s, started: s.placed }

  run stalePlacementRefusedTest = init.then(prepare).then(setLead("auto-edits")).then(place)
    .expect(s.prepared == "auto" and s.placed == "")
  run queuedFirstTurnRefusedTest = init.then(prepare).then(place).then(setLead("auto-edits")).then(admitLocal)
    .expect(s.placed == "auto" and s.started == "")
  run committedRemotePlacementKeepsModeTest = init.then(prepare).then(place).then(setLead("auto-edits")).then(startRemote)
    .expect(s.started == "auto" and s.lead == "auto-edits")
  run runningWorkerKeepsModeTest = init.then(prepare).then(place).then(admitLocal).then(setLead("auto-edits"))
    .expect(s.started == "auto" and s.lead == "auto-edits")
}
