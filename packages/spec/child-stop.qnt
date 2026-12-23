// ENG-1426: a child Stop is requested in the event log before reaching outside the Daemon.
module child_stop {
  pure val WORK = Set("turn", "worker", "command")
  pure val IDS = Set(1, 2)
  pure val OWNER = 1
  pure val NO_TICKET = 0
  type View = {
    // Ghost: work the native Harness has not confirmed ended, independent of the local attachment.
    outstanding: Set[str], attached: bool, pending: bool, requested: bool,
    detachedGeneration: int,
    // Ghost: the send for this Turn may have landed despite its failed response.
    deliveryUncertain: bool,
    // A dedicated owner may still be running after its scope has begun closing.
    closing: bool,
    queue: int, starts: int, unsafeAdmission: bool, archived: bool, removed: bool,
    inFlight: Set[int], receipts: Set[int], preflights: List[int],
  }
  var v: View

  action init = v' = { outstanding: WORK, attached: true, pending: false, requested: false,
    detachedGeneration: NO_TICKET, closing: false, deliveryUncertain: false,
    queue: 1, starts: 0, unsafeAdmission: false, archived: false, removed: false,
    inFlight: Set(), receipts: Set(), preflights: [] }

  action request = all { not(v.archived), v.outstanding != Set(),
    v' = { ...v, pending: true, requested: true } }

  // Losing a send response does not end a Turn or the work it started on this owner.
  action uncertainSend(generation: int, sameTurn: bool): bool = v' =
    if (v.attached and generation == OWNER and sameTurn and v.outstanding.contains("turn"))
      { ...v, deliveryUncertain: true, pending: true }
    else v

  // A prompt never submitted ends its Turn on the live attachment, whichever generation the send left.
  action rejectedSend(generation: int, sameTurn: bool): bool = v' =
    if (v.attached and sameTurn and not(v.deliveryUncertain) and v.outstanding.contains("turn"))
      val rest = v.outstanding.exclude(Set("turn"))
      { ...v, outstanding: rest, pending: v.pending and rest != Set() }
    else v

  // Preflight binds the external Stop to one new command receipt (including concurrent duplicates).
  action preflight(id: int): bool = all { v.requested, v.pending,
    v' = if (v.inFlight.union(v.receipts).contains(id)) v else {
      ...v, inFlight: v.inFlight.union(Set(id)), preflights: v.preflights.append(id) } }
  action finish(id: int): bool = all { v.inFlight.contains(id),
    v' = { ...v, inFlight: v.inFlight.exclude(Set(id)), receipts: v.receipts.union(Set(id)),
      removed: v.archived and not(v.pending) } }

  action report(kind: str): bool = all { v.attached, v.outstanding.contains(kind),
    val rest = v.outstanding.exclude(Set(kind))
    v' = { ...v, outstanding: rest, pending: v.pending and rest != Set() } }
  // Losing the local attachment can erase its roster, never the ghost of unconfirmed native work.
  pure def detached(s: View): View = { ...s, attached: false, pending: s.outstanding != Set() }
  pure def ended(s: View): View = { ...s, outstanding: Set(), attached: false, pending: false,
    detachedGeneration: NO_TICKET, closing: false }
  action disconnect = all { v.attached,
    v' = { ...detached(v), detachedGeneration: if (v.outstanding != Set()) OWNER else NO_TICKET } }
  // Daemon recovery preserves the durable fence but loses the detached ticket and exit waiter.
  action recover = v' = { ...detached(v), detachedGeneration: NO_TICKET, closing: false }

  // Generation 1 owns this child's work; 2 is unrelated. A shared owner's proof needs a live match or its ticket.
  action peerRestart(generation: int): bool = v' =
    if (generation == OWNER and (v.attached or v.detachedGeneration == generation)) ended(v) else v
  action beginDedicatedClose = all { v.attached, v' = { ...detached(v), closing: true } }
  action dedicatedExit(generation: int): bool = all { v.closing,
    v' = if (generation == OWNER) ended(v) else v }

  // A retirement whose preflight already requested Stop rechecks the durable fact at commit.
  action archive = all { v.requested, v' = if (v.pending) v else { ...v, archived: true } }
  action remove = v' = if (v.archived and not(v.pending)) { ...v, removed: true } else v
  pure def needsProof(s: View): bool =
    (s.requested or s.deliveryUncertain or not(s.attached)) and s.outstanding != Set()
  action admit(queued: bool): bool = {
    val localTurn = v.attached and v.outstanding.contains("turn")
    val allowed = not(v.pending or v.archived or v.removed or localTurn) and
      (not(queued) or v.queue > 0)
    v' = if (not(allowed)) v else { ...v, starts: v.starts + 1,
      queue: if (queued) v.queue - 1 else v.queue,
      unsafeAdmission: v.unsafeAdmission or needsProof(v) }
  }

  val called = v.preflights.indices().map(i => v.preflights[i])
  val safety = and {
    not(v.unsafeAdmission),
    v.pending == needsProof(v),
    v.closing implies not(v.attached),
    v.detachedGeneration != NO_TICKET implies
      (v.detachedGeneration == OWNER and v.pending and not(v.attached or v.closing)),
    (v.archived or v.removed) implies v.outstanding == Set(),
    v.removed implies v.archived,
    v.preflights.length() == called.size(),
    called == v.inFlight.union(v.receipts),
    called != Set() implies v.requested,
  }
  action step = {
    nondet kind = WORK.oneOf()
    nondet id = IDS.oneOf()
    nondet generation = Set(1, 2).oneOf()
    nondet sameTurn = Bool.oneOf()
    any { request, uncertainSend(generation, sameTurn), rejectedSend(generation, sameTurn), report(kind), disconnect, recover,
      beginDedicatedClose, dedicatedExit(generation),
      peerRestart(generation), archive, remove, admit(false), admit(true), preflight(id), finish(id) }
  }

  run disconnectIsNotConfirmationTest = init.then(request).then(preflight(1)).then(report("turn"))
    .then(disconnect).then(recover).then(admit(false)).then(admit(true)).then(archive).then(remove)
    .expect(v.pending and v.starts == 0 and not(v.archived or v.removed) and safety)

  run uncertainSendRetainsNativeWorkTest = init.then(uncertainSend(2, true)).then(uncertainSend(OWNER, false))
    .expect(not(v.pending) and v.outstanding == WORK)
    .then(uncertainSend(OWNER, true)).expect(v.pending and v.attached and not(v.requested) and v.outstanding == WORK)
    .then(report("turn")).then(report("worker")).then(admit(false)).then(admit(true))
    .expect(v.pending and v.starts == 0 and v.queue == 1 and safety)
    .then(report("command")).expect(not(v.pending) and v.starts == 0)
    .then(admit(true)).expect(v.starts == 1 and v.queue == 0 and safety)

  run rejectedSendEndsTheTurnAcrossAReconnectTest = init.then(rejectedSend(2, false))
    .expect(v.outstanding == WORK)
    .then(rejectedSend(2, true)).expect(v.outstanding == Set("worker", "command") and not(v.pending) and safety)
    .then(admit(false)).expect(v.starts == 1 and safety)

  run disconnectBeforePreflightTest = init.then(report("turn")).then(disconnect).then(recover)
    .then(admit(false)).then(admit(true)).expect(v.pending and v.starts == 0 and not(v.requested))
    .then(request).then(preflight(1)).then(archive).then(remove).then(finish(1))
    .expect(v.pending and not(v.archived or v.removed) and safety)

  run peerRestartRequiresThisGenerationTest = init.then(request).then(preflight(1))
    .then(peerRestart(2)).then(archive).expect(v.pending and not(v.archived))
    .then(peerRestart(1)).then(archive).then(finish(1)).expect(not(v.pending) and v.removed and safety)

  run detachedPeerForceStopTest = init.then(disconnect).then(peerRestart(2)).then(admit(true))
    .expect(v.pending and not(v.attached or v.requested) and v.starts == 0)
    .then(peerRestart(1)).expect(not(v.pending or v.attached) and v.starts == 0)
    .then(admit(true)).expect(v.starts == 1 and safety)

  run recoveredPeerCannotUseLostTicketTest = init.then(disconnect).then(recover).then(peerRestart(1))
    .then(request).then(preflight(1)).then(archive).then(remove).then(finish(1))
    .expect(v.pending and not(v.archived or v.removed) and safety)

  run dedicatedCloseWaitsForExitTest = init.then(request).then(preflight(1)).then(beginDedicatedClose)
    .then(dedicatedExit(2)).then(admit(true)).then(archive).then(finish(1))
    .expect(v.pending and not(v.removed or v.archived) and v.starts == 0 and safety)
    .then(dedicatedExit(1)).then(archive).then(remove).expect(not(v.pending) and v.removed and safety)

  run partialConfirmationDoesNotRunQueueTest = init.then(request).then(report("worker"))
    .then(report("turn")).then(admit(true)).expect(v.pending and v.queue == 1 and v.starts == 0)
    .then(report("command")).expect(not(v.pending) and v.starts == 0)
    .then(admit(true)).expect(v.starts == 1 and v.queue == 0 and safety)

  run repeatedReceiptDoesNotRepeatExternalStopTest = init.then(request)
    .then(preflight(1)).then(preflight(1)).then(finish(1)).then(preflight(1))
    .then(preflight(2)).expect(v.preflights == [1, 2] and v.pending and safety)
    .then(beginDedicatedClose).then(dedicatedExit(1)).then(archive).then(finish(2))
    .expect(v.removed and safety)
}
