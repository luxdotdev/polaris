module constellations {
  const TASKS: Set[int]
  const SESSIONS: Set[int]
  const IDS: Set[int]
  const OWNER: str
  const CAPACITY: int

  type Task = { declared: bool, deps: Set[int], parent: int, gate: bool, canceled: bool, revision: int }
  type Attempt = { task: int, session: int, status: str, ref: int, revision: int, claimRev: int, sha: int, rejectionReason: str, mergeBase: str }
  type Delivery = { id: int, lead: int }
  type Recovery = { attempt: int, interruption: int }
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
    | ConstellationStateChanged(str)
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
    | NavigatorReleased({ session: int, reason: str })
    | LeadTurnEnded(int)
    | NavigatorWatched({ navigator: int, turns: Set[int], steered: bool, turn: bool })
    | QuestionEscalated(int)
    | QuestionAnswered({ id: int, by: str })
  type Inspection = { attempt: int, sha: int, accept: bool, state: str }
  type Event = { host: str, kind: EventKind }
  type View = {
    tasks: int -> Task, attempts: List[Attempt], lead: int, state: str,
    handoverRequest: int, handoverFrom: int, stale: Set[int], inputs: List[{ id: int, session: int }],
    approvals: List[int], handups: List[int], nudges: List[int], firstTurns: List[int], earlyInputs: Set[int],
    blocks: int -> Set[int],
    promotions: List[int], notes: int -> str, deliveries: List[Delivery], steers: int, audited: Set[int],
    slotAudited: Set[int],
    proofs: Set[{ attempt: int, interruption: int }],
    applied: List[int], recoveries: List[Recovery], waiters: List[int],
    holders: Set[int], requests: List[int], grants: List[int], capacity: int, canceled: Set[int],
    inspections: List[Inspection],
    leases: Set[int],
    navigator: int, unwatched: Set[int], watched: Set[int], watches: int, routed: Set[int],
    escalated: Set[int], answers: int -> str,
  }
  type PlanOp = Add({ task: int, deps: Set[int], parent: int, gate: bool })
    | Edit({ task: int, deps: Set[int], parent: int, gate: bool, revision: int })
    | Cancel({ task: int, revision: int })
  type Remote = { attempt: int, sha: int }

  // A Stopped notice for Attempt a is notification STOPPED + a, apart from the settle ids (10 + 2a).
  pure val STOPPED = 100
  pure val emptyTask = { declared: false, deps: Set(), parent: -1, gate: false, canceled: false, revision: 0 }
  pure val empty: View = {
    tasks: TASKS.mapBy(_ => emptyTask), attempts: [], lead: 0, state: "planning",
    handoverRequest: -1, handoverFrom: -1, stale: Set(), inputs: [],
    approvals: [], handups: [], nudges: [], firstTurns: [], earlyInputs: Set(),
    blocks: Map(),
    proofs: Set(),
    promotions: [], notes: Map(), deliveries: [], steers: 0, audited: Set(), slotAudited: Set(), applied: [], recoveries: [],
    waiters: [], holders: Set(), requests: [], grants: [], capacity: CAPACITY, canceled: Set(), leases: Set(),
    inspections: [],
    navigator: -1, unwatched: Set(), watched: Set(), watches: 0, routed: Set(), escalated: Set(), answers: Map(),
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
        declared: true, deps: p.deps, parent: p.parent, gate: p.gate, canceled: false, revision: 1,
      }) }
    | TaskEdited(p) => { ...v, tasks: v.tasks.set(p.task, {
        ...v.tasks.get(p.task), deps: p.deps, parent: p.parent, gate: p.gate, revision: v.tasks.get(p.task).revision + 1,
      }) }
    | TaskCanceled(t) => { ...v, tasks: v.tasks.set(t, {
        ...v.tasks.get(t), canceled: true, revision: v.tasks.get(t).revision + 1,
      }), blocks: v.blocks.keys().mapBy(a => v.blocks.get(a).exclude(Set(t))) }
    | AttemptStarted(p) => { ...v, attempts: v.attempts.append({
        task: p.task, session: p.session, ref: p.ref, status: "working", revision: 1, claimRev: -1, sha: -1, rejectionReason: "", mergeBase: p.mergeBase,
      }) }
    | AttemptProgressed(a) => { ...change(v, a, v.attempts[a].status, v.attempts[a].sha), leases: v.leases.exclude(Set(a)) }
    | AttemptClaimed(p) => { ...claimedAt(change(v, p.attempt, "review", p.sha), p.attempt),
        approvals: v.approvals.select(a => a != p.attempt),
        handups: v.handups.select(a => a != p.attempt), nudges: v.nudges.select(a => a != p.attempt) }
    | ClaimApproved(a) => { ...change(v, a, v.attempts[a].status, v.attempts[a].sha), approvals: v.approvals.append(a) }
    | ClaimHandedUp(a) => { ...change(v, a, v.attempts[a].status, v.attempts[a].sha), handups: v.handups.append(a) }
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
    | LeadHandoverRequested(p) => { ...v, handoverRequest: p.id, handoverFrom: p.from }
    | LeadHandoverCancelled(id) => if (v.handoverRequest == id) { ...v, handoverRequest: -1, handoverFrom: -1 } else v
    | LeadChanged(p) => { ...v, lead: p.to, handoverRequest: -1, handoverFrom: -1 }
    | AttemptInterrupted(p) => { ...v, proofs: if (p.eligible) v.proofs.union(Set({ attempt: p.attempt, interruption: p.interruption })) else v.proofs,
        leases: if (p.interruption >= 2 and v.recoveries.indices().exists(r => v.recoveries[r].attempt == p.attempt)) v.leases.union(Set(p.attempt)) else v.leases }
    | AttemptStale(a) => { ...v, stale: v.stale.union(Set(a)) }
    | AttemptFresh(a) => { ...v, stale: v.stale.exclude(Set(a)) }
    | WorkerInputDelivered(p) => { ...v, inputs: v.inputs.append(p),
        leases: v.leases.filter(a => v.attempts[a].session != p.session),
        earlyInputs: v.earlyInputs.union(v.attempts.indices().filter(a =>
          v.attempts[a].session == p.session and v.attempts[a].status == "working"
          and not(has(v.firstTurns, a)))) }
    | ConstellationStateChanged(s) => { ...v, state: s }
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
    | NavigatorAttached(s) => { ...v, navigator: s }
    // A release ends the open window: no Watch Turn follows it.
    | NavigatorReleased(_) => { ...v, navigator: -1, unwatched: Set(), routed: Set() }
    | LeadTurnEnded(t) => if (v.navigator >= 0) { ...v, unwatched: v.unwatched.union(Set(t)) } else v
    | NavigatorWatched(p) => { ...v, unwatched: v.unwatched.exclude(p.turns), watched: v.watched.union(p.turns), watches: v.watches + 1, routed: Set() }
    | QuestionEscalated(id) => { ...v, escalated: v.escalated.union(Set(id)) }
    | QuestionAnswered(p) => { ...v, answers: v.answers.put(p.id, p.by) }
  }
  pure def foldEvents(events: List[Event]): View = events.foldl(empty, (v, e) => apply(v, e.kind))
  // Set folds have no order: the latest Attempt is the greatest index on the Task, not the last visited.
  pure def latest(v: View, t: int): int = v.attempts.indices().fold(-1, (acc, i) => if (v.attempts[i].task == t and i > acc) i else acc)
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
  pure def leafAccepted(v: View, t: int): bool = not(v.tasks.get(t).canceled)
    and latest(v, t) >= 0 and v.attempts[latest(v, t)].status == "accepted"
  pure def acceptance(v: View): int -> bool = TASKS.fold(TASKS.mapBy(t => leafAccepted(v, t)), (states, _) =>
    TASKS.mapBy(t => {
      val kids = children(v, t)
      if (kids == Set()) leafAccepted(v, t)
      else not(v.tasks.get(t).canceled) and kids.forall(c => states.get(c))
        and effectiveDeps(v, t).forall(d => states.get(d))
    }))
  pure def accepted(v: View, t: int): bool = if (children(v, t) == Set()) leafAccepted(v, t)
    else acceptance(v).get(t)
  pure def ready(v: View, t: int): bool = v.tasks.get(t).declared and not(v.tasks.get(t).canceled)
    and effectiveDeps(v, t).forall(d => accepted(v, d))
  pure def leafState(v: View, t: int): str =
    if (v.tasks.get(t).canceled) "canceled"
    else if (latest(v, t) < 0 or v.attempts[latest(v, t)].status == "rejected")
      (if (ready(v, t)) "ready" else "waiting")
    else if (v.attempts[latest(v, t)].status == "accepted") "done"
    else v.attempts[latest(v, t)].status
  pure def taskStates(v: View): int -> str = TASKS.fold(TASKS.mapBy(t => leafState(v, t)), (states, _) =>
    TASKS.mapBy(t => {
      val kids = children(v, t)
      if (v.tasks.get(t).canceled or kids == Set()) leafState(v, t)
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
  }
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
    if (batch.valid and stopped and planGraphValid(v, updated)) events.concat(promote(updated)) else []
  }
  pure def current(v: View, a: int, rev: int): bool = v.attempts.indices().contains(a)
    and latest(v, v.attempts[a].task) == a and active(v.attempts[a]) and v.attempts[a].revision == rev
  pure def reviewable(v: View, a: int, rev: int): bool = v.attempts.indices().contains(a)
    and latest(v, v.attempts[a].task) == a and active(v.attempts[a])
    and (v.attempts[a].revision == rev
      or v.attempts[a].status == "review" and v.attempts[a].claimRev <= rev and rev <= v.attempts[a].revision)
  pure def promote(v: View): List[EventKind] = TASKS.fold([], (acc, t) =>
    if (v.tasks.get(t).gate and ready(v, t) and not(has(v.promotions, t))) acc.append(GatePromoted(t)) else acc)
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
  pure def inspectEvents(v: View, i: int, verdict: str, reason: str, merged: bool): List[EventKind] =
    if (not(holding(v, i)) or verdict == "send_back" and reason == "") [] else {
      val a = v.inspections[i].attempt
      if (verdict == "send_back") [
        InspectionRecorded({ inspection: i, route: "sent_back" }), AttemptRejected({ attempt: a, reason: reason }),
        AttemptStarted({ task: v.attempts[a].task, session: v.attempts[a].session, ref: a, mergeBase: "" }),
        inspectionNote(i, 2),
      ] else if (v.inspections[i].accept and merged) {
        val merge = AttemptAccepted({ attempt: a, sha: v.inspections[i].sha })
        promote(apply(v, merge)).foldl(
          [InspectionRecorded({ inspection: i, route: "accepted" }), merge, inspectionNote(i, 1)], (acc, e) => acc.append(e))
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

  // --- Navigator (ADR 0122) ---
  // At most one session above the Lead. It is no Lead and holds no authority over approvals.
  pure def open(state: str): bool = Set("planning", "running", "paused").contains(state)
  pure def attachEvents(v: View, s: int): List[EventKind] =
    if (v.navigator < 0 and open(v.state) and s != v.lead) [NavigatorAttached(s)] else []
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
    if (open(v.state) and unanswered(v, id) and mayAnswer(v, askKind(v, id), id, caller))
      [QuestionAnswered({ id: id, by: answerer(v, caller) })] else []
  pure def escalateEvents(v: View, id: int, caller: int): List[EventKind] =
    if (open(v.state) and v.navigator >= 0 and caller == v.navigator and toUser(askKind(v, id))
      and unanswered(v, id) and not(v.escalated.contains(id))) [QuestionEscalated(id)] else []
  // A window opens with a Lead Turn's end or a question routed to the Navigator, which never wakes
  // the Lead. One Watch Turn takes it whole: every Lead Turn that ended since the last one.
  pure def watchEvents(v: View, steered: bool, live: bool): List[EventKind] =
    if (v.navigator >= 0 and live and (v.unwatched != Set() or v.routed != Set()))
      [NavigatorWatched({ navigator: v.navigator, turns: v.unwatched, steered: steered, turn: true })] else []

  var log: List[Event]
  // The Navigator's Session State is the Session machine's: `away` is Dormant, Failed or Limited.
  // `missed` remembers the Lead Turns that ended meanwhile, for `witnessCatchUp` only.
  var nav: { away: bool, missed: Set[int] }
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
    nav' = { away: false, missed: Set() } }
  action commit(host: str, events: List[EventKind]): bool = all {
    log' = if (host == OWNER and ownerAvailable) events.foldl(log, (acc, e) => acc.append({ host: host, kind: e })) else log,
    offline' = offline, appConnected' = appConnected, ownerAvailable' = ownerAvailable,
    outbox' = outbox, interruptions' = interruptions, nav' = nav,
  }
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
    [AttemptStarted({ task: t, session: s, ref: ref, mergeBase: mergeBase })] else [])
  action start(t: int, s: int, ref: int): bool = startWithMergeBase(t, s, ref, "")
  pure def retryBrief(v: View, a: int): { reason: str, sha: int, mergeBase: str } = {
    val ref = v.attempts[a].ref
    { reason: if (ref >= 0) v.attempts[ref].rejectionReason else "",
      sha: if (ref >= 0) v.attempts[ref].sha else -1, mergeBase: v.attempts[a].mergeBase }
  }
  action startFirstTurn(a: int): bool = commit(OWNER,
    if (view.attempts.indices().contains(a) and view.attempts[a].status == "working"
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
  action accept(a: int, rev: int, sha: int): bool = commit(OWNER,
    if (reviewable(view, a, rev) and view.attempts[a].status == "review" and view.attempts[a].sha == sha)
    supersede(view, a, "review").append(AttemptAccepted({ attempt: a, sha: sha })).concat(promote(apply(view, AttemptAccepted({ attempt: a, sha: sha })))) else [])
  action rejectWithReason(a: int, rev: int, reason: str): bool = commit(OWNER,
    if (reviewable(view, a, rev) and Set("review", "blocked").contains(view.attempts[a].status))
    supersede(view, a, "review").append(AttemptRejected({ attempt: a, reason: reason })) else [])
  action reject(a: int, rev: int): bool = rejectWithReason(a, rev, "fix")
  action approve(a: int, rev: int): bool = commit(OWNER,
    if (reviewable(view, a, rev) and view.attempts[a].status == "review" and not(has(view.approvals, a)))
    supersede(view, a, "review").concat([ClaimApproved(a), NotificationQueued({ id: 50000 + rev * 100 + a, kind: "approved" })]) else [])
  action inspect(i: int, verdict: str, reason: str, merged: bool): bool = commit(OWNER, inspectEvents(view, i, verdict, reason, merged))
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
  // A new Lead nests under the Navigator; the Navigator itself never leads (ADR 0122).
  action handover(s: int): bool = commit(OWNER, if (s != view.lead and s != view.navigator) handoverEvents(view, -1, s) else [])
  pure def lifecycleTransition(previous: str, target: str): bool =
    previous == "planning" and target == "running" or previous == "running" and Set("paused", "completed").contains(target)
    or previous == "paused" and Set("running", "completed").contains(target) or previous == "completed" and target == "archived"
  // Leaving the open lifecycle releases the Navigator in the same decision.
  pure def stateEvents(v: View, target: str): List[EventKind] =
    if (not(lifecycleTransition(v.state, target))) []
    else if (v.navigator >= 0 and not(open(target)))
      [ConstellationStateChanged(target), NavigatorReleased({ session: v.navigator, reason: releaseReason(target) })]
    else [ConstellationStateChanged(target)]
  action setState(s: str): bool = commit(OWNER, stateEvents(view, s))
  action interrupt(a: int): bool = all {
    log' = log.append({ host: OWNER, kind: AttemptInterrupted({ attempt: a, interruption: if (interruptions.keys().contains(a)) interruptions.get(a) + 1 else 1, eligible: true }) }), offline' = offline, appConnected' = appConnected, ownerAvailable' = ownerAvailable,
    outbox' = outbox, interruptions' = interruptions.put(a, if (interruptions.keys().contains(a)) interruptions.get(a) + 1 else 1),
    nav' = nav,
  }
  action recover(a: int): bool = commit(OWNER,
    if (view.attempts.indices().contains(a) and view.attempts[a].status == "working"
      and interruptions.keys().contains(a) and interruptions.get(a) == 1 and view.proofs.contains({ attempt: a, interruption: interruptions.get(a) }) and not(view.recoveries.indices().exists(i => view.recoveries[i].attempt == a)))
    [AttemptRecoveryContinued({ attempt: a, interruption: interruptions.get(a) })] else [])
  // The simulator samples the same eligible interruptions that runtime recovery examines.
  action recoverPending = {
    val candidates = view.attempts.indices().filter(a => view.attempts[a].status == "working"
      and interruptions.keys().contains(a) and interruptions.get(a) == 1
      and not(view.recoveries.indices().exists(i => view.recoveries[i].attempt == a)))
    nondet a = (if (candidates.size() > 0) candidates else Set(-1)).oneOf()
    recover(a)
  }
  action restart = all { log' = log, offline' = offline, appConnected' = appConnected,
    ownerAvailable' = true, outbox' = outbox, interruptions' = interruptions, nav' = nav }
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
  // --- Navigator (ADR 0122) ---
  action attachNavigator(s: int): bool = commit(OWNER, attachEvents(view, s))
  // A Lead Turn's end opens the window, or joins the open one. It is the Session's fact, not a graph event.
  action leadTurnEnd(id: int): bool = {
    val ends = ownerAvailable and view.navigator >= 0 and not(view.unwatched.union(view.watched).contains(id))
    all {
      log' = if (ends) log.append({ host: OWNER, kind: LeadTurnEnded(id) }) else log,
      nav' = if (ends and nav.away) { ...nav, missed: nav.missed.union(Set(id)) } else nav,
      offline' = offline, appConnected' = appConnected, ownerAvailable' = ownerAvailable,
      outbox' = outbox, interruptions' = interruptions,
    }
  }
  action navigatorAvailability(away: bool): bool = all {
    nav' = { ...nav, away: away }, log' = log, offline' = offline, appConnected' = appConnected,
    ownerAvailable' = ownerAvailable, outbox' = outbox, interruptions' = interruptions,
  }
  // No Turn starts on a Navigator that is away: the window stays open until it returns.
  action watchAs(steered: bool): bool = commit(OWNER, watchEvents(view, steered, not(nav.away)))
  action watch = watchAs(false)
  action askUser(a: int, id: int): bool = commit(OWNER,
    if (view.attempts.indices().contains(a) and active(view.attempts[a]) and not(view.notes.keys().contains(id)))
    [NotificationQueued({ id: id, kind: userQuestionKind(view, not(nav.away)) })] else [])
  // A Navigator that is away answers and escalates nothing: it has no Turn to do it in.
  action answer(id: int, caller: int): bool = commit(OWNER,
    if (answerer(view, caller) == "navigator" and nav.away) [] else answerEvents(view, id, caller))
  action escalate(id: int, caller: int): bool = commit(OWNER, if (nav.away) [] else escalateEvents(view, id, caller))

  action step = {
    nondet t = TASKS.oneOf()
    nondet s = SESSIONS.oneOf()
    nondet id = IDS.oneOf()
    nondet a = view.attempts.indices().union(Set(-1)).oneOf()
    val rev = if (view.attempts.indices().contains(a)) view.attempts[a].revision else 1
    val claimRev = if (view.attempts.indices().contains(a)) view.attempts[a].claimRev else 1
    nondet dep = TASKS.oneOf()
    any {
      plan([Add({ task: t, deps: Set(), parent: -1, gate: t == 2 })]),
      plan([Edit({ task: t, deps: Set(dep), parent: -1, gate: t == 2, revision: rev })]),
      plan([Cancel({ task: t, revision: rev })]),
      start(t, s, latest(view, t)), progress(a, rev), claim(a, rev, 42, false, true), claimAs(a, rev, 42, false, true, true),
      block(a, Set(dep), rev), block(a, Set(), rev), unblock(a, rev, "Accepted", true), unblock(a, rev, "Lead", true),
      claim(a, rev, 42, true, true), accept(a, rev, 42), accept(a, rev, 43),
      accept(a, claimRev, 42), approve(a, rev), reject(a, rev), startFirstTurn(a), stop(a, rev), harnessFail(a),
      ask(a, id), deliver, deliverSteered, audit, auditSlot(a), harnessFailAs(a, "capacity"), handover(s), requestHandover(id), cancelHandover, finishHandover(id, s), setState("running"), setState("paused"),
      all { TASKS.forall(task => accepted(view, task)), setState("completed") },
      setState("archived"), interrupt(a), recoverPending, restart, nudge(a), silentEnd(a), leaseExpire(a),
      availability(false, true, Set(s)), availability(true, false, Set()), availability(true, true, Set()),
      enqueue(id, a, 42), relay(id), request(id), grant, release(id), cancelLease(id), commit("worker-host", [LeadChanged({ to: s, request: -1 })]),
      note(t, s), note(t, USER),
      attachNavigator(s), leadTurnEnd(id), watch, watchAs(true), navigatorAvailability(true), navigatorAvailability(false),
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
      leadTurnEnd(id), watch, watchAs(true), navigatorAvailability(true), navigatorAvailability(false),
      askUser(a, id), answer(id, view.navigator), answer(id, USER), escalate(id, view.navigator),
      // Completion releases the Navigator and ends its story, so it waits for some of it to happen.
      all { view.watches > 0 or view.answers.keys().size() > 0, setState("completed") },
    }
  }

  val graphAcyclic = validGraph(view)
  val firstTurnValid = log.indices().forall(i => match log[i].kind {
    | FirstTurnStarted(a) => { val before = foldEvents(log.slice(0, i));
        before.attempts.indices().contains(a) and before.attempts[a].status == "working"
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
    | GatePromoted(t) => ready(foldEvents(log.slice(0, i)), t) and view.tasks.get(t).gate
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
    | AttemptRecoveryContinued(p) => { val before = foldEvents(log.slice(0, i)); before.proofs.contains({ attempt: p.attempt, interruption: p.interruption }) }
    | _ => true
  })
  val recoveryAtMostOnce = view.recoveries.length() == view.recoveries.foldl(Set(), (acc, x) => acc.union(Set(x))).size()
    and view.attempts.indices().forall(a => view.recoveries.select(r => r.attempt == a).length() <= 1)
  val settlementOutcomesValid = log.indices().forall(i => match log[i].kind {
    | AttemptSettled(p) => Set("lost", "failed").contains(p.outcome)
    | _ => true
  })
  // A failed settle carries one classified kind; a lost settle is commanded ("") or a run-out lease.
  val failureKindValid = log.indices().forall(i => match log[i].kind {
    | AttemptSettled(p) => if (p.outcome == "failed") Set("capacity", "transport", "harness", "implementation").contains(p.kind)
        else p.kind == "" or p.kind == "lease" and not(p.commanded)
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
        before.attempts[p.attempt].status == "working" and latest(before, before.attempts[p.attempt].task) == p.attempt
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
        else i + 2 < log.length() and (match log[i + 1].kind {
          | AttemptRejected(q) => q.attempt == h.attempt and q.reason != ""
          | _ => false
        }) and (match log[i + 2].kind {
          | AttemptStarted(q) => q.ref == h.attempt and q.task == before.attempts[h.attempt].task
          | _ => false
        }) }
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

  // --- Navigator (ADR 0122) ---
  pure def attaches(e: EventKind): bool = match e {
    | NavigatorAttached(_) => true
    | _ => false
  }
  // One Navigator per Constellation, attached while it is open, and never its Lead.
  val navigatorAttachedOnce = log.indices().forall(i => match log[i].kind {
    | NavigatorAttached(s) => { val before = foldEvents(log.slice(0, i));
        before.navigator < 0 and open(before.state) and s != before.lead
        and not(log.indices().exists(j => j < i and attaches(log[j].kind))) }
    | _ => true
  })
  val navigatorIsNotLead = view.navigator < 0 or view.navigator != view.lead
  // The Navigator is released in the decision that completes or archives, named after the state
  // it closed in, and only then: no decision leaves a closed Constellation with its Navigator.
  val navigatorReleasedAtTheEnd = (open(view.state) or view.navigator < 0) and log.indices().forall(i => match log[i].kind {
    | NavigatorReleased(p) => { val before = foldEvents(log.slice(0, i));
        before.navigator >= 0 and p.session == before.navigator
        and not(open(before.state)) and p.reason == releaseReason(before.state) }
    | _ => true
  })
  // Exactly one Watch Turn per window: it starts a Turn on the attached Navigator and covers every
  // Lead Turn that ended since the last one; with none, a routed question must be pending.
  val watchTurnsValid = view.unwatched.intersect(view.watched) == Set() and log.indices().forall(i => match log[i].kind {
    | LeadTurnEnded(t) => { val before = foldEvents(log.slice(0, i));
        before.navigator >= 0 and not(before.unwatched.union(before.watched).contains(t)) }
    | NavigatorWatched(p) => { val before = foldEvents(log.slice(0, i));
        before.navigator >= 0 and p.navigator == before.navigator and p.turn
        and p.turns == before.unwatched and (p.turns != Set() or before.routed != Set()) }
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
    questionAuthorityValid, approvalsAreTheUsers,
  }
  // Liveness needs the owner and a Navigator that stays attached and returns, and the watch to run fairly.
  temporal everyLeadTurnEventuallyWatched =
    (always(ownerAvailable and not(nav.away) and view.navigator >= 0) and watch.weakFair(log))
    implies (IDS.forall(id => (view.unwatched.contains(id) leadsTo view.watched.contains(id))
      and (view.routed.contains(id) leadsTo not(view.routed.contains(id)))))

  val safety = all {
    logbookValid, inspectionValid, navigatorValid,
    graphAcyclic, causesPointBackward, taskFollowsLatestAttempt, gatePromotedOnlyAfterAccepted,
    oneLead, firstTurnValid, claimsValid, firstTurnAtMostOnce, oneActiveAttemptPerSession, exactlyOnceDelivery, settledAttemptImmutable,
    outboxAppliedExactlyOnce, onlyOwnerCommits, recoveryAtMostOnce, recoveryHasEligibleProof, settlementOutcomesValid, staleNeverSettlesWithoutCommand,
    noOldLeadDelivery, handoverRequestOrdered, inputDeliveredAtMostOnce, blockTransitionsValid, lifecycleValid, reviewMetadataValid, resourceCapacity, resourceRemovalSafe, fifoGrantOrder, acceptanceMatchesClaim,
    failureKindValid, auditNamesStalledGates, slotAuditOncePerStall, leaseSettlesOnlySilent,
  }
  val witnessClaim = view.attempts.indices().exists(i => view.attempts[i].status == "review")
  val witnessAccepted = view.attempts.indices().exists(i => view.attempts[i].status == "accepted")
  val witnessGate = view.promotions.length() > 0
  val witnessHandover = view.lead != 0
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
