// ENG-1426: a child Stop is requested in the event log before reaching outside the Daemon.
module child_stop {
  pure val WORK = Set("turn", "worker", "command")
  pure val IDS = Set(1, 2)
  type View = {
    // Ghost: work the native Harness has not confirmed ended, independent of the local attachment.
    outstanding: Set[str], attached: bool, pending: bool, requested: bool,
    queue: int, starts: int, unsafeAdmission: bool, archived: bool, removed: bool,
    inFlight: Set[int], receipts: Set[int], preflights: List[int],
  }
  var v: View

  action init = v' = { outstanding: WORK, attached: true, pending: false, requested: false,
    queue: 1, starts: 0, unsafeAdmission: false, archived: false, removed: false,
    inFlight: Set(), receipts: Set(), preflights: [] }

  action request = all { not(v.archived), v.outstanding != Set(),
    v' = { ...v, pending: true, requested: true } }

  // Preflight binds the external Stop to one new command receipt (including concurrent duplicates).
  action preflight(id: int): bool = all { v.pending,
    v' = if (v.inFlight.union(v.receipts).contains(id)) v else {
      ...v, inFlight: v.inFlight.union(Set(id)), preflights: v.preflights.append(id) } }
  action finish(id: int): bool = all { v.inFlight.contains(id),
    v' = { ...v, inFlight: v.inFlight.exclude(Set(id)), receipts: v.receipts.union(Set(id)),
      removed: v.archived and not(v.pending) } }

  action report(kind: str): bool = all { v.attached, v.outstanding.contains(kind),
    val rest = v.outstanding.exclude(Set(kind))
    v' = { ...v, outstanding: rest, pending: v.pending and rest != Set() } }
  // Sole ownership and close are checked together by the Harness; a shared close only detaches.
  action close(owns: bool): bool = all { v.attached,
    v' = if (owns) { ...v, outstanding: Set(), attached: false, pending: false }
      else { ...v, attached: false } }
  action recover = v' = { ...v, attached: false }

  // A retirement whose preflight already requested Stop rechecks the durable fact at commit.
  action archive = all { v.requested, v' = if (v.pending) v else { ...v, archived: true } }
  action remove = v' = if (v.archived and not(v.pending)) { ...v, removed: true } else v
  action admit(queued: bool): bool = {
    val allowed = not(v.pending or v.archived or v.removed) and not(v.outstanding.contains("turn")) and
      (not(queued) or v.queue > 0)
    v' = if (not(allowed)) v else { ...v, starts: v.starts + 1,
      queue: if (queued) v.queue - 1 else v.queue,
      unsafeAdmission: v.unsafeAdmission or (v.requested and v.outstanding != Set()) }
  }

  val called = v.preflights.indices().map(i => v.preflights[i])
  val safety = and {
    not(v.unsafeAdmission),
    v.pending == (v.requested and v.outstanding != Set()),
    (v.archived or v.removed) implies v.outstanding == Set(),
    v.removed implies v.archived,
    v.preflights.length() == called.size(),
    called == v.inFlight.union(v.receipts),
    called != Set() implies v.requested,
  }
  action step = {
    nondet kind = WORK.oneOf()
    nondet id = IDS.oneOf()
    any { request, report(kind), close(false), close(true), recover, archive, remove,
      admit(false), admit(true), preflight(id), finish(id) }
  }

  run disconnectIsNotConfirmationTest = init.then(request).then(preflight(1)).then(report("turn"))
    .then(close(false)).then(recover).then(admit(false)).then(admit(true)).then(archive).then(remove)
    .expect(v.pending and v.starts == 0 and not(v.archived or v.removed) and safety)

  run partialConfirmationDoesNotRunQueueTest = init.then(request).then(report("worker"))
    .then(report("turn")).then(admit(true)).expect(v.pending and v.queue == 1 and v.starts == 0)
    .then(report("command")).expect(not(v.pending) and v.starts == 0)
    .then(admit(true)).expect(v.starts == 1 and v.queue == 0 and safety)

  run repeatedReceiptDoesNotRepeatExternalStopTest = init.then(request)
    .then(preflight(1)).then(preflight(1)).then(finish(1)).then(preflight(1))
    .then(preflight(2)).expect(v.preflights == [1, 2] and v.pending and safety)
    .then(close(true)).then(archive).then(finish(2)).expect(v.removed and safety)
}
