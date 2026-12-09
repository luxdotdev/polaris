module worker_admission {
  import quota_ownership.* from "./quota-ownership"
  type Admission = {
    blocked: bool, foreground: bool, background: bool, reporting: bool,
    holders: Set[int], queue: List[int], pending: bool, receipt: bool,
    unblocks: int, bindings: bool, bStarted: bool, registered: bool,
    active: bool, replacement: bool, userPending: bool, userTurns: int,
    deferred: bool, inputGate: bool, steerAnswered: bool, acks: int, startup: bool, briefStarted: bool,
    failed: bool, refusals: int, abandoned: bool, handoffFull: bool,
    limited: bool, paused: bool, resetPending: bool, resumedFromLimit: bool, nativeStopped: bool, retiredForeground: bool,
    stamp: OwnerStamp, attempt: int, optedIn: bool, coordinator: bool, nativePins: Set[NativeCapacity],
  }
  var slots: Admission
  action init = slots' = {
    blocked: false, foreground: true, background: false, reporting: false,
    holders: Set(0), queue: [1], pending: false, receipt: false,
    unblocks: 0, bindings: true, bStarted: false, registered: true,
    active: true, replacement: false, userPending: false, userTurns: 0,
    deferred: false, inputGate: false, steerAnswered: false, acks: 0, startup: false, briefStarted: false,
    failed: false, refusals: 0, abandoned: false, handoffFull: false,
    limited: false, paused: false, resetPending: false, resumedFromLimit: false, nativeStopped: false, retiredForeground: false,
    stamp: AttemptStamp(0), attempt: 0, optedIn: false, coordinator: false, nativePins: Set(),
  }
  action block = all {
    slots.active, not(slots.blocked) and slots.unblocks == 0,
    slots' = { ...slots, blocked: true },
  }
  action foregroundEnded = all {
    slots.foreground,
    slots' = { ...slots, foreground: false, reporting: slots.background }
  }
  action inlineReport = all {
    slots.foreground, slots.background,
    slots' = { ...slots, background: false },
  }
  action spawnBackground = all {
    slots.active, slots.holders.contains(0), slots.foreground,
    slots' = { ...slots, background: true, reporting: true },
  }
  action backgroundReported = slots' = { ...slots, background: false }
  val freshStamp = if (slots.active) AttemptStamp(slots.attempt) else Standalone
  val current = if (not(slots.active) and not(slots.registered)) NoWorker
    else if (slots.active and slots.registered and not(slots.blocked)) Eligible(slots.attempt) else Ineligible
  val nativeCapacity = if (not(slots.active) and not(slots.registered)) NoAssignment
    else if (slots.active and slots.registered and slots.holders.contains(0)) Pinned(slots.attempt) else Unavailable
  action reportNative = all {
    slots.limited, nativeCapacity != Unavailable, slots.nativePins == Set(),
    slots' = { ...slots, nativePins: Set(nativeCapacity) },
  }
  action nativeStartWith(pin: NativeCapacity): bool = all {
    not(slots.foreground), slots.limited or (slots.reporting and nativeCapacity == Pinned(slots.attempt)),
    slots' = if (slots.limited and not(adoptsFromLimit(slots.stamp, capacityAtCommit(pin, nativeCapacity))))
      { ...slots, nativeStopped: true, nativePins: Set() }
    else { ...slots, foreground: true, limited: false, resetPending: false, stamp: freshStamp, nativePins: Set(),
      pending: if (slots.resetPending) false else slots.pending,
      inputGate: if (slots.resetPending) false else slots.inputGate },
  }
  action nativeStart = nativeStartWith(nativeCapacity)
  action commitReportedNative = {
    nondet observed = slots.nativePins.oneOf()
    nativeStartWith(observed)
  }
  action reportingEnded = all {
    slots.reporting and slots.foreground,
    slots' = { ...slots, reporting: slots.background, foreground: false },
  }
  action releaseBlocked = all {
    slots.active, slots.blocked, not(slots.foreground), not(slots.background), not(slots.reporting),
    not(slots.pending),
    slots' = { ...slots, holders: slots.holders.exclude(Set(0)) },
  }
  // The Session machine's usage stop interrupts the Turn, without ending the assignment.
  action legacyInit = init.then(slots' = { ...slots, stamp: MissingStamp })
  action legacyStandaloneInit = init.then(slots' = {
    ...slots, stamp: MissingStamp, active: false, registered: false, bindings: false, holders: Set(),
  })
  action optIn = slots' = { ...slots, optedIn: true }
  action takeCoordinatorSeat = slots' = { ...slots, coordinator: true }
  action limit = all {
    slots.foreground,
    slots' = { ...slots, foreground: false, limited: true },
  }
  // A Turn's quota report can arrive after the Attempt and its admission have retired.
  action lateQuota = all {
    not(slots.active), slots.retiredForeground,
    slots' = { ...slots, limited: true, retiredForeground: false },
  }
  action releaseLimited = all {
    slots.active, slots.limited, not(slots.foreground), not(slots.background), not(slots.reporting),
    not(slots.pending),
    slots' = { ...slots, holders: slots.holders.exclude(Set(0)) },
  }
  pure def withdrawReset(s: Admission): Admission =
    { ...s, resetPending: false, pending: false, inputGate: false,
      queue: s.queue.select(id => id != 0),
      holders: if (s.foreground or s.background or s.reporting) s.holders else s.holders.exclude(Set(0)) }
  action pauseConstellation = all {
    not(slots.paused),
    slots' = if (slots.resetPending) { ...withdrawReset(slots), paused: true } else { ...slots, paused: true },
  }
  action fillResetHandoffs = all { not(slots.handoffFull), slots' = { ...slots, handoffFull: true } }
  // A completed or locally canceled handoff frees capacity without undoing its Continue.
  action drainResetHandoffs = all { slots.handoffFull, slots' = { ...slots, handoffFull: false } }
  action yieldResetAdmission = all {
    slots.resetPending, slots.inputGate, slots.holders.contains(0), slots.handoffFull,
    slots' = withdrawReset(slots),
  }
  action resumeConstellation = all { slots.paused, slots' = { ...slots, paused: false } }
  val canReset = not(slots.paused and (slots.active or slots.coordinator)) and resetEligible(slots.stamp, current, slots.optedIn, slots.coordinator)

  // The reset time is an input from the clock, not a graph transition.
  action resetDue = all {
    slots.limited, not(slots.pending), not(slots.handoffFull),
    slots' = if (not(canReset)) slots
      else if (not(slots.active))
      { ...slots, limited: false, foreground: true, resumedFromLimit: true }
      else { ...slots, pending: true, resetPending: true,
        queue: if (slots.holders.contains(0)) slots.queue else slots.queue.append(0) },
  }
  action applyReset = all {
    slots.active, slots.registered, slots.limited, slots.resetPending, not(slots.blocked),
    slots.inputGate, slots.holders.contains(0), canReset, not(slots.handoffFull),
    slots' = { ...slots, limited: false, foreground: true, resetPending: false, pending: false,
      inputGate: false, resumedFromLimit: true },
  }
  action startupAbandoned = all {
    slots.active, slots.registered, slots.startup, not(slots.foreground), not(slots.failed),
    slots' = { ...slots, abandoned: true, startup: false },
  }
  action releaseAbandoned = all {
    slots.active, slots.registered, slots.abandoned, not(slots.foreground),
    not(slots.background), not(slots.reporting), not(slots.pending),
    slots' = { ...slots, holders: slots.holders.exclude(Set(0)) },
  }
  action grant = all {
    slots.holders.size() == 0, slots.queue.length() > 0,
    slots.queue[0] != 0 or (slots.registered and slots.active and not(slots.failed)),
    slots' = { ...slots, holders: Set(slots.queue[0]), queue: slots.queue.slice(1, slots.queue.length()),
      bStarted: slots.bStarted or slots.queue[0] == 1 },
  }
  action resumeInput = all {
    slots.active, not(slots.failed), slots.blocked, not(slots.pending), not(slots.receipt),
    slots' = { ...slots, pending: true, queue: if (slots.holders.contains(0)) slots.queue else slots.queue.append(0) },
  }
  action userInput = all {
    slots.active, not(slots.failed), slots.blocked or slots.abandoned or slots.limited, not(slots.pending),
    slots' = { ...slots, pending: true, userPending: true,
      queue: if (slots.holders.contains(0)) slots.queue else slots.queue.append(0) },
  }
  action acceptedDeferredUser = all {
    slots.active, slots.foreground, not(slots.deferred),
    slots' = { ...slots, deferred: true },
  }
  action takeInputGate = all {
    slots.active, slots.registered, slots.pending, slots.holders.contains(0),
    slots' = { ...slots, inputGate: true },
  }
  action steer = all {
    not(slots.inputGate), slots' = { ...slots, steerAnswered: true },
  }
  action pendingBrief = all {
    slots.active, not(slots.foreground), not(slots.startup),
    slots' = { ...slots, startup: true },
  }
  action startBrief = all {
    slots.active, slots.registered, slots.startup, slots.holders.contains(0), not(slots.foreground), not(slots.limited),
    slots' = { ...slots, foreground: true, stamp: freshStamp, startup: false, briefStarted: true },
  }
  action applyUser = all {
    slots.active, slots.registered, slots.pending, slots.userPending,
    slots.inputGate, slots.holders.contains(0), not(slots.foreground), not(slots.startup),
    slots' = { ...slots, foreground: true, limited: false, pending: false, userPending: false,
      stamp: if (slots.limited) slots.stamp else freshStamp,
      userTurns: slots.userTurns + 1, inputGate: false, deferred: false },
  }
  action register = all {
    slots.active, not(slots.failed), not(slots.registered), slots' = { ...slots, registered: true },
  }
  // Durable assignment facts remain after startup cleanup; failed admission refuses later inputs.
  action startupFailed = all {
    slots.active, slots.registered, not(slots.failed),
    slots' = { ...slots, failed: true, registered: false, foreground: false,
      background: false, reporting: false, pending: false, userPending: false, resetPending: false,
      inputGate: false, holders: slots.holders.exclude(Set(0)), queue: slots.queue.select(id => id != 0) },
  }
  action refuseFailedInput = all {
    slots.failed, slots' = { ...slots, refusals: slots.refusals + 1 },
  }
  action stop = all {
    slots.active,
    slots' = { ...slots, active: false, failed: false, registered: false, startup: false, foreground: false, background: false,
      reporting: false, bindings: false, pending: false, userPending: false, resetPending: false,
      deferred: false, inputGate: false, holders: slots.holders.exclude(Set(0)),
      retiredForeground: slots.foreground, queue: slots.queue.select(id => id != 0) },
  }
  // At the commit boundary the graph may already say Stopped while the old pin still exists.
  action reviewStopBeforeCleanup = all {
    slots.limited, slots.active, slots.registered, slots.holders.contains(0), not(slots.pending),
    slots' = { ...slots, active: false },
  }
  action sendBack = all {
    slots.active,
    slots' = { ...slots, active: false, failed: false, registered: false, startup: false, foreground: false, background: false,
      reporting: false, bindings: false, replacement: true, pending: false,
      userPending: false, deferred: false, inputGate: false, resetPending: false,
      holders: slots.holders.exclude(Set(0)), queue: slots.queue.select(id => id != 0) },
  }
  // The graph (or a live remote assignment) precedes controller registration.
  action assignBeforeRegistration = all {
    not(slots.active), not(slots.registered), slots.limited,
    slots' = { ...slots, active: true, bindings: true, attempt: 1 },
  }
  // A replacement can be registered for the same Session without changing its last Turn.
  action registerReplacement = all {
    not(slots.active), slots.limited, slots.attempt == 0, slots.queue == [], slots.holders == Set(),
    slots' = { ...slots, active: true, bindings: true, registered: true, attempt: 1,
      holders: Set(0), abandoned: false },
  }
  action assignmentEnded = stop
  action ordinaryUserInput = all {
    not(slots.active), not(slots.failed), not(slots.foreground),
    slots' = { ...slots, foreground: true, limited: false, retiredForeground: false,
      stamp: if (slots.limited) slots.stamp else Standalone, userTurns: slots.userTurns + 1 },
  }
  action claimB = slots' = { ...slots, holders: slots.holders.exclude(Set(1)) }
  // Admission precedes the existing atomic unblock/Turn commit, which doubles as a remote receipt.
  action apply = all {
    slots.active, slots.registered, slots.inputGate, slots.pending, not(slots.userPending),
    slots.blocked, slots.holders.contains(0), not(slots.foreground), not(slots.receipt), not(slots.resetPending), not(slots.limited),
    slots' = { ...slots, blocked: false, foreground: true, stamp: freshStamp, pending: false,
      receipt: true, unblocks: slots.unblocks + 1, inputGate: false, acks: slots.acks + 1 },
  }
  action retry = slots' = { ...slots, acks: if (slots.receipt) slots.acks + 1 else slots.acks }
  // A Daemon restart stops native work and rebuilds blocked bindings without restoring an idle lease.
  action restart = all {
    slots.active, slots.blocked or slots.limited, not(slots.receipt),
    slots' = { ...slots, foreground: false, background: false, reporting: false,
      registered: false, inputGate: false, holders: Set(), queue: if (slots.pending) [0] else [] },
  }
  action step = any {
    block, foregroundEnded, spawnBackground, backgroundReported, nativeStart,
    reportingEnded, inlineReport, releaseBlocked, grant, resumeInput, claimB, apply,
    retry, restart, register, userInput, acceptedDeferredUser, takeInputGate,
    steer, applyUser, stop, sendBack, pendingBrief, startBrief, startupFailed, refuseFailedInput,
    startupAbandoned, releaseAbandoned, assignmentEnded, ordinaryUserInput,
    limit, lateQuota, releaseLimited, resetDue, applyReset, registerReplacement, optIn, takeCoordinatorSeat,
    pauseConstellation, resumeConstellation, fillResetHandoffs, drainResetHandoffs, yieldResetAdmission,
  }
  val safety = all {
    slots.holders.size() <= 1,
    slots.unblocks <= 1,
    slots.active implies slots.bindings,
    slots.inputGate implies (slots.registered and slots.holders.contains(0)),
    slots.acks > 0 implies slots.receipt,
    (slots.active and slots.userTurns > 0 and slots.foreground) implies slots.holders.contains(0),
    slots.queue.length() == slots.queue.foldl(Set(), (ids, id) => ids.union(Set(id))).size(),
    (slots.active and slots.receipt and slots.foreground) implies slots.holders.contains(0),
    slots.reporting implies slots.holders.contains(0),
    (slots.active and slots.foreground) implies (slots.holders.contains(0) and not(slots.limited)),
    slots.resetPending implies (slots.active and slots.limited and slots.pending and not(slots.userPending) and slots.stamp == AttemptStamp(slots.attempt)),
    (slots.resumedFromLimit and slots.active and slots.foreground) implies slots.holders.contains(0),
    slots.failed implies (not(slots.registered) and not(slots.foreground) and not(slots.holders.contains(0))),
  }
  val witnessBlockedRelease = slots.blocked and slots.bStarted
  val witnessResumed = slots.receipt
}

module worker_admission_test {
  import worker_admission.*
  import quota_ownership.* from "./quota-ownership"
  run limitReleasesAndResetReacquiresTest = init.then(limit).then(releaseLimited)
    .then(grant).expect(slots.limited and slots.registered and slots.holders == Set(1) and safety)
    .then(resetDue).expect(slots.queue == [0] and not(slots.foreground) and safety)
    .then(claimB).then(grant).then(takeInputGate).then(applyReset)
    .expect(slots.resumedFromLimit and slots.foreground and not(slots.limited) and slots.holders == Set(0) and safety)
  run pauseWhileResetIsQueuedTest = init.then(limit).then(releaseLimited).then(grant).then(resetDue)
    .then(pauseConstellation)
    .expect(not(canReset) and slots.limited and not(slots.pending) and slots.queue == [] and safety)
    .then(claimB).then(resumeConstellation).then(resetDue).then(grant).then(takeInputGate).then(applyReset)
    .expect(slots.resumedFromLimit and slots.foreground and safety)
  run pauseReleasesResetAdmissionTest = init.then(limit).then(resetDue).then(takeInputGate)
    .then(pauseConstellation).then(grant)
    .expect(slots.limited and not(slots.inputGate) and slots.holders == Set(1) and safety)
  run resetYieldsHostSlotWhenHandoffsFillTest = init.then(limit).then(resetDue).then(takeInputGate)
    .then(fillResetHandoffs).then(yieldResetAdmission).then(grant)
    .expect(slots.limited and not(slots.pending) and slots.holders == Set(1) and safety)
    .then(drainResetHandoffs).then(resetDue).then(claimB).then(grant).then(takeInputGate).then(applyReset)
    .expect(slots.resumedFromLimit and safety)
  run pausedCoordinatorCannotUseOptInTest = init.then(stop).then(ordinaryUserInput).then(limit)
    .then(optIn).then(takeCoordinatorSeat).then(pauseConstellation).then(resetDue)
    .expect(slots.limited and not(slots.foreground) and safety)
    .then(resumeConstellation).then(resetDue).expect(slots.resumedFromLimit and safety)
  run pendingBackgroundReportKeepsSlotAtLimitTest = init.then(spawnBackground).then(backgroundReported).then(limit)
    .expect(slots.limited and slots.reporting and not(slots.background) and slots.holders == Set(0) and safety)
    .then(nativeStart).expect(slots.foreground and not(slots.limited) and slots.holders == Set(0) and safety)
  run nativeWithoutSlotIsStoppedBeforeAdoptionTest = init.then(limit).then(releaseLimited).then(grant)
    .then(nativeStart)
    .expect(slots.nativeStopped and slots.limited and not(slots.foreground) and slots.holders == Set(1) and slots.queue == [] and safety)
  run refusedNativeLeavesQueuedResetIntactTest = init.then(limit).then(releaseLimited).then(grant)
    .then(resetDue).then(nativeStart)
    .expect(slots.nativeStopped and slots.limited and slots.resetPending and slots.queue == [0] and safety)
  run stopWhileResetIsQueuedTest = init.then(limit).then(releaseLimited).then(grant).then(resetDue)
    .then(stop).then(claimB)
    .expect(not(slots.pending) and slots.queue == [] and not(slots.resumedFromLimit) and safety)
  run lateQuotaAfterStopCannotResumeTest = init.then(stop).then(lateQuota).then(resetDue)
    .expect(slots.limited and not(slots.active) and not(slots.pending) and not(slots.resumedFromLimit) and safety)
  run standaloneResetRequiresOptInTest = init.then(stop).then(ordinaryUserInput).then(limit).then(resetDue)
    .expect(slots.stamp == Standalone and slots.limited and not(slots.resumedFromLimit) and safety)
    .then(optIn).then(resetDue).expect(slots.foreground and slots.resumedFromLimit and safety)
  action optedInReportInFlight = init.then(stop).then(ordinaryUserInput).then(limit).then(optIn)
    .then(reportNative).expect(slots.stamp == Standalone and resetEligible(slots.stamp, current, true, false))
  run newAssignmentBeforeRegistrationBarsStandaloneWorkTest = optedInReportInFlight
    .then(assignBeforeRegistration).then(commitReportedNative).then(resetDue)
    .expect(slots.limited and slots.stamp == Standalone and slots.nativeStopped and not(slots.pending)
      and not(slots.resumedFromLimit) and not(slots.foreground) and safety)
  run newHeldSlotCannotBeBorrowedByAnEarlierReportTest = optedInReportInFlight
    .then(grant).then(claimB).then(registerReplacement).then(commitReportedNative).then(resetDue)
    .expect(slots.limited and slots.stamp == Standalone and slots.nativeStopped and not(slots.pending)
      and not(slots.resumedFromLimit) and not(slots.foreground) and safety)
    .then(nativeStart).expect(slots.foreground and not(slots.limited) and slots.stamp == AttemptStamp(1) and safety)
  run unstampedWithoutAssignmentStaysHeldTest = legacyStandaloneInit.then(limit)
    .then(optIn).then(takeCoordinatorSeat).then(nativeStart).then(resetDue)
    .expect(slots.limited and slots.nativeStopped and not(slots.pending) and safety)
    .then(ordinaryUserInput).then(limit).then(resetDue)
    .expect(slots.stamp == MissingStamp and slots.limited and not(slots.resumedFromLimit) and safety)
  run coordinatorRoleCanResumeStampedSessionTest = init.then(stop).then(ordinaryUserInput).then(limit)
    .then(takeCoordinatorSeat).then(resetDue).expect(slots.foreground and slots.resumedFromLimit and safety)
  run reviewStopRejectsLateNativeAndResetTest = init.then(stop).then(lateQuota).then(optIn).then(takeCoordinatorSeat)
    .then(nativeStart).then(resetDue)
    .expect(slots.nativeStopped and slots.limited and not(slots.foreground) and not(slots.pending) and safety)
  run reviewStopInvalidatesEvenAnUnreleasedPinTest = init.then(limit).then(reviewStopBeforeCleanup)
    .then(nativeStart).then(resetDue)
    .expect(slots.nativeStopped and slots.limited and not(slots.pending) and slots.holders == Set(0) and safety)
  run replacementHoldingCapacityCannotAdoptOrResumeTest = init.then(limit).then(stop)
    .then(grant).then(claimB).then(registerReplacement).expect(slots.holders == Set(0))
    .then(nativeStart).then(resetDue)
    .expect(slots.stamp == AttemptStamp(0) and slots.nativeStopped and slots.limited and not(slots.pending) and safety)
  run unstampedReportWithHeldCapacityIsInterruptedTest = legacyInit.then(limit).then(nativeStart)
    .expect(slots.nativeStopped and slots.limited and not(slots.foreground) and slots.holders == Set(0) and safety)
  run legacyTurnCanOnlyContinueManuallyTest = legacyInit.then(limit).then(restart).then(register).then(resetDue)
    .expect(not(slots.pending) and slots.limited and safety)
    .then(userInput).then(grant).then(takeInputGate).then(applyUser).then(limit).then(resetDue)
    .expect(not(slots.pending) and slots.limited and slots.userTurns == 1 and safety)
  run stoppedLegacyTurnStaysLimitedTest = legacyInit.then(limit)
    .then(userInput).then(takeInputGate).then(applyUser).then(stop).then(lateQuota).then(resetDue)
    .expect(not(slots.pending) and slots.limited and slots.userTurns == 1 and safety)
  run failedAssignmentEndsRestoresSessionTest = init.then(startupFailed).then(refuseFailedInput)
    .then(assignmentEnded).then(grant).then(ordinaryUserInput)
    .expect(not(slots.active) and not(slots.failed) and slots.foreground and slots.userTurns == 1 and slots.holders == Set(1) and safety)
  run abandonedStartupUserReacquiresTest = init.then(foregroundEnded).then(pendingBrief)
    .then(startupAbandoned).then(releaseAbandoned).then(grant).then(userInput)
    .expect(slots.bindings and slots.registered and slots.holders == Set(1) and safety)
    .then(claimB).then(grant).then(takeInputGate).then(applyUser)
    .expect(slots.userTurns == 1 and slots.holders == Set(0) and slots.refusals == 0 and safety)
  run abandonedStartupPinnedInputKeepsSlotTest = init.then(foregroundEnded).then(pendingBrief)
    .then(startupAbandoned).then(userInput).then(takeInputGate).then(applyUser)
    .expect(slots.bindings and slots.registered and slots.holders == Set(0) and slots.userTurns == 1 and safety)
  run failedStartupRejectsUserAndLeadTest = init.then(startupFailed).then(refuseFailedInput)
    .then(refuseFailedInput).then(grant)
    .expect(slots.active and slots.refusals == 2 and slots.bStarted and slots.userTurns == 0 and safety)
  run leadResumeWaitsForBTest = init.then(block).then(foregroundEnded).then(releaseBlocked)
    .then(grant).then(resumeInput).expect(slots.holders == Set(1) and slots.blocked and safety)
    .then(claimB).then(grant).then(takeInputGate).then(apply).then(retry)
    .expect(slots.unblocks == 1 and not(slots.blocked) and safety)
  run acceptanceReacquiresTest = init.then(block).then(foregroundEnded).then(releaseBlocked)
    .then(grant).then(claimB).then(resumeInput).then(grant).then(takeInputGate).then(apply)
    .expect(slots.unblocks == 1 and slots.holders == Set(0) and safety)
  run backgroundReportingGapRetainsTest = init.then(block).then(spawnBackground)
    .then(foregroundEnded).then(backgroundReported)
    .expect(slots.reporting and slots.holders == Set(0) and safety)
    .then(nativeStart).then(reportingEnded).then(releaseBlocked).then(grant)
    .expect(slots.bStarted and slots.bindings and safety)
  run restartBeforeAdmissionTest = init.then(block).then(foregroundEnded).then(releaseBlocked)
    .then(grant).then(resumeInput).then(restart).expect(slots.pending and slots.bindings and safety)
    .then(register).then(grant).then(takeInputGate).then(apply).then(retry).expect(slots.unblocks == 1 and safety)
  run earlierReportRetainsLiveChildTest = init.then(block).then(spawnBackground)
    .then(foregroundEnded).then(nativeStart).then(reportingEnded).then(backgroundReported)
    .expect(slots.reporting and slots.holders == Set(0) and safety)
    .then(nativeStart).then(reportingEnded).then(releaseBlocked).then(grant)
    .expect(slots.bStarted and safety)
  run inlineReportBeforeBlockReleasesTest = init.then(spawnBackground).then(inlineReport)
    .then(block).then(foregroundEnded).then(releaseBlocked).then(grant)
    .expect(slots.bStarted and not(slots.reporting) and safety)
  run directUserWaitsOutsideInputGateTest = init.then(block).then(foregroundEnded)
    .then(releaseBlocked).then(grant).then(userInput).then(steer)
    .expect(slots.userPending and slots.steerAnswered and not(slots.inputGate) and safety)
    .then(claimB).then(grant).then(takeInputGate).then(applyUser)
    .expect(slots.userTurns == 1 and slots.blocked and safety)
  run deferredUserReacquiresTest = init.then(block).then(acceptedDeferredUser)
    .then(foregroundEnded).then(releaseBlocked).then(grant).then(userInput).then(steer)
    .then(claimB).then(grant).then(takeInputGate).then(applyUser)
    .expect(not(slots.deferred) and slots.userTurns == 1 and safety)
  run preBriefUserWaitsBehindAdmissionTest = init.then(block).then(foregroundEnded)
    .then(releaseBlocked).then(grant).then(pendingBrief).then(userInput)
    .expect(slots.startup and slots.userPending and not(slots.inputGate) and safety)
    .then(claimB).then(grant).then(takeInputGate).then(startBrief)
    .expect(slots.briefStarted and slots.userTurns == 0 and safety)
    .then(foregroundEnded).then(applyUser).expect(slots.userTurns == 1 and safety)
  run stopQueuedUnblockHasNoReceiptTest = init.then(block).then(foregroundEnded)
    .then(releaseBlocked).then(grant).then(resumeInput).then(stop).then(retry)
    .expect(slots.acks == 0 and slots.unblocks == 0 and not(slots.pending) and safety)
  run sendBackQueuedUnblockHasNoReceiptTest = init.then(block).then(foregroundEnded)
    .then(releaseBlocked).then(grant).then(resumeInput).then(sendBack).then(retry)
    .expect(slots.replacement and slots.acks == 0 and slots.unblocks == 0 and safety)
  run waitingUnderInputGateIsUnsafeTest = init.then(block).then(foregroundEnded)
    .then(releaseBlocked).then(grant).then(resumeInput)
    .then(slots' = { ...slots, inputGate: true }).expect(not(safety))
  run ackCanceledInputIsUnsafeTest = init.then(block).then(foregroundEnded)
    .then(releaseBlocked).then(grant).then(resumeInput).then(stop)
    .then(slots' = { ...slots, acks: 1 }).expect(not(safety))
  run releaseDuringReportingIsUnsafeTest = init.then(block).then(spawnBackground).then(foregroundEnded)
    .then(backgroundReported).then(slots' = { ...slots, holders: Set() }).expect(not(safety))
  run executeWithoutAdmissionIsUnsafeTest = init.then(block).then(foregroundEnded).then(releaseBlocked)
    .then(slots' = { ...slots, receipt: true, foreground: true }).expect(not(safety))
}
