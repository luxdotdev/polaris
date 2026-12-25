module constellations_test {
  import constellations(
    TASKS = Set(0, 1, 2, 3), SESSIONS = Set(0, 1, 2, 3), IDS = Set(0, 1, 2, 3, 4, 5),
    OWNER = "lead-host", CAPACITY = 2,
  ).* from "./constellations"

  action base = init.then(plan([
    Add({ task: 0, deps: Set(), parent: -1, gate: false }),
    Add({ task: 1, deps: Set(0), parent: -1, gate: false }),
    Add({ task: 2, deps: Set(0, 1), parent: -1, gate: true }),
  ])).then(setState("running")).expect(safety)
  action working = base.then(start(0, 1, -1)).expect(safety)
  action claimed = working.then(claim(0, 1, 42, false, true)).expect(safety)

  run unstartedTasksAreReadyOrWaitingAcrossRestartTest = base
    .expect(taskState(view, 0) == "ready" and taskState(view, 1) == "waiting" and safety)
    .then(restart).expect(taskState(view, 0) == "ready" and taskState(view, 2) == "waiting" and safety)
    .then(start(0, 1, -1)).then(claim(0, 1, 42, false, true)).expect(witnessClaim and safety)
    .then(accept(0, 2, 42)).expect(taskState(view, 1) == "ready" and taskState(view, 2) == "waiting" and witnessAccepted and safety)

  run blockWaitsForAcceptanceAndUnblockRequiresTurnTest = working
    .then(plan([Edit({ task: 1, deps: Set(), revision: 1 , parent: -1, gate: false })]))
    .then(block(0, Set(1), 1)).expect(view.attempts[0].status == "blocked" and safety)
    .then(restart).then(unblock(0, 2, "Accepted", true)).expect(view.attempts[0].status == "blocked" and safety)
    .then(unblock(0, 2, "Lead", false)).expect(view.attempts[0].status == "blocked" and safety)
    .then(unblock(0, 2, "Lead", true)).expect(view.attempts[0].status == "working" and not(view.blocks.keys().contains(0)) and safety)
    .then(unblock(0, 2, "Lead", true)).expect(view.attempts[0].revision == 3 and safety)

  run blockRejectsSelfAndEmptyBlockWaitsForLeadTest = working
    .then(block(0, Set(0), 1)).expect(view.attempts[0].status == "working" and safety)
    .then(block(0, Set(), 1)).expect(view.attempts[0].status == "blocked" and safety)
    .then(unblock(0, 2, "Accepted", true)).expect(view.attempts[0].status == "blocked" and safety)
    .then(stop(0, 2)).expect(view.attempts[0].status == "lost" and safety)

  action independentWorkers = working
    .then(plan([Edit({ task: 1, deps: Set(), parent: -1, gate: false, revision: 1 })]))
    .then(start(1, 2, -1)).expect(safety)

  run mutualBlocksAreRejectedTest = independentWorkers
    .then(block(0, Set(1), 1))
    .then(block(1, Set(0), 1)).expect(view.attempts[1].status == "working" and safety)

  run planCannotCloseLiveBlockCycleTest = independentWorkers
    .then(block(0, Set(1), 1))
    .then(plan([Edit({ task: 1, deps: Set(0), parent: -1, gate: false, revision: 2 })]))
    .expect(view.tasks.get(1).deps == Set() and safety)
    .then(stop(0, 2))
    .then(plan([Edit({ task: 1, deps: Set(0), parent: -1, gate: false, revision: 2 })]))
    .expect(view.tasks.get(1).deps == Set(0) and safety)

  run mixedBlockDependencyCycleRejectedTest = independentWorkers
    .then(plan([Add({ task: 3, deps: Set(0), parent: -1, gate: false })]))
    .then(block(0, Set(1), 1))
    .then(block(1, Set(3), 1)).expect(view.attempts[1].status == "working" and safety)

  run broadcastCannotUnblockTest = working.then(block(0, Set(), 1))
    .then(unblock(0, 2, "Broadcast", true)).expect(view.attempts[0].status == "blocked" and safety)

  run acceptedTasksHaveNoWaitEdgesTest = independentWorkers
    .then(plan([Add({ task: 3, deps: Set(), parent: -1, gate: false })]))
    .then(claim(1, 1, 43, false, true)).then(accept(1, 2, 43))
    .then(plan([Edit({ task: 1, deps: Set(0), parent: -1, gate: false, revision: 2 })]))
    .then(block(0, Set(1, 3), 1))
    .expect(waits(view, 1) == Set() and view.attempts[0].status == "blocked" and safety)

  action legacyCycle = working
    .then(plan([Edit({ task: 1, deps: Set(), parent: -1, gate: false, revision: 1 })]))
    .then(block(0, Set(1), 1))
    .then(commit(OWNER, [TaskEdited({ task: 1, deps: Set(0), parent: -1, gate: false })]))
    .expect(not(graphAcyclic))
  run legacyCycleAllowsUnrelatedEditAndRepairTest = legacyCycle
    .then(plan([Add({ task: 3, deps: Set(), parent: -1, gate: false })]))
    .expect(view.tasks.get(3).declared and not(graphAcyclic))
    .then(plan([Edit({ task: 1, deps: Set(), parent: -1, gate: false, revision: 3 })]))
    .expect(view.tasks.get(1).deps == Set() and graphAcyclic)
  run legacyCycleAllowsCancelToBreakBlockTest = legacyCycle
    .then(plan([Cancel({ task: 1, revision: 3 }), Edit({ task: 2, deps: Set(0), parent: -1, gate: true, revision: 1 })]))
    .expect(view.tasks.get(1).canceled and view.blocks.get(0) == Set() and graphAcyclic)

  action parentBase = init.then(plan([
    Add({ task: 0, deps: Set(), parent: 1, gate: false }),
    Add({ task: 1, deps: Set(), parent: -1, gate: false }),
    Add({ task: 2, deps: Set(1), parent: -1, gate: true }),
  ])).then(setState("running")).expect(safety)

  run parentRollupAndGateDependencyTest = parentBase
    .expect(taskState(view, 1) == "ready" and view.promotions == [])
    .then(start(1, 1, -1)).expect(view.attempts == [] and safety)
    .then(start(0, 1, -1)).expect(taskState(view, 1) == "working" and safety)
    .then(claim(0, 1, 42, false, true)).expect(taskState(view, 1) == "working" and safety)
    .then(accept(0, 2, 42)).expect(taskState(view, 1) == "done" and view.promotions == [2] and safety)

  run inheritedDependenciesBlockTwoLevelsAndGateTest = init.then(plan([
    Add({ task: 0, deps: Set(), parent: -1, gate: false }),
    Add({ task: 1, deps: Set(0), parent: -1, gate: false }),
    Add({ task: 2, deps: Set(), parent: 1, gate: false }),
    Add({ task: 3, deps: Set(), parent: 2, gate: true }),
  ])).then(setState("running"))
    .expect(not(ready(view, 3)) and taskState(view, 1) == "waiting" and view.promotions == [] and safety)
    .then(start(3, 1, -1)).expect(view.attempts == [] and safety)
    .then(start(0, 1, -1)).then(claim(0, 1, 42, false, true)).then(accept(0, 2, 42))
    .expect(ready(view, 3) and taskState(view, 1) == "ready" and view.promotions == [3] and safety)

  run parentDependencyEditBlocksCompletedChildrenTest = init.then(plan([
    Add({ task: 0, deps: Set(), parent: -1, gate: false }),
    Add({ task: 1, deps: Set(), parent: -1, gate: false }),
    Add({ task: 2, deps: Set(), parent: 1, gate: false }),
    Add({ task: 3, deps: Set(), parent: 2, gate: false }),
  ])).then(setState("running")).then(start(3, 1, -1))
    .then(plan([Edit({ task: 1, deps: Set(0), parent: -1, gate: false, revision: 1 })]))
    .expect(taskState(view, 1) == "working" and not(ready(view, 3)) and safety)
    .then(claim(0, 1, 42, false, true)).then(accept(0, 2, 42))
    .expect(taskState(view, 3) == "done" and taskState(view, 1) == "waiting" and not(accepted(view, 1)) and safety)
    .then(start(0, 1, -1)).then(claim(1, 1, 42, false, true)).then(accept(1, 2, 42))
    .expect(taskState(view, 1) == "done" and accepted(view, 1) and safety)

  run parentCompletionEdgesRejectDependencyDeadlocksTest = init.then(plan([
    Add({ task: 0, deps: Set(), parent: -1, gate: false }),
    Add({ task: 1, deps: Set(2), parent: 0, gate: false }),
    Add({ task: 2, deps: Set(0), parent: -1, gate: false }),
  ])).expect(TASKS.forall(t => not(view.tasks.get(t).declared)) and safety)

  run nestedParentsAndCascadeCancellationTest = init.then(plan([
    Add({ task: 0, deps: Set(), parent: -1, gate: false }),
    Add({ task: 1, deps: Set(), parent: 0, gate: false }),
    Add({ task: 2, deps: Set(), parent: 1, gate: false }),
  ])).expect(safety).then(plan([Cancel({ task: 0, revision: 1 })]))
    .expect(Set(0, 1, 2).forall(t => taskState(view, t) == "canceled") and safety)

  run parentValidationRejectsCyclesGateAndAncestryDepsTest = parentBase
    .then(plan([Edit({ task: 1, deps: Set(), parent: -1, gate: true, revision: 1 })]))
    .expect(not(view.tasks.get(1).gate) and safety)
    .then(plan([Edit({ task: 1, deps: Set(), parent: 0, gate: false, revision: 1 })]))
    .expect(view.tasks.get(1).parent == -1 and safety)
    .then(plan([Edit({ task: 0, deps: Set(), parent: 2, gate: false, revision: 1 })]))
    .expect(view.tasks.get(0).parent == 1 and safety)
    .then(plan([Edit({ task: 0, deps: Set(1), parent: 1, gate: false, revision: 1 })]))
    .expect(view.tasks.get(0).deps == Set() and safety)

  run startedParentAndActiveDescendantCancelRefusedTest = parentBase.then(start(0, 1, -1))
    .then(plan([Cancel({ task: 1, revision: 1 }), Cancel({ task: 2, revision: 1 })]))
    .expect(not(view.tasks.get(0).canceled) and safety)
    .then(plan([Edit({ task: 2, deps: Set(), parent: 0, gate: true, revision: 1 })]))
    .expect(view.tasks.get(2).parent == -1 and safety)

  run blockRejectsDependencyCyclesAndGateAttemptsTest = working
    .then(block(0, Set(1), 1)).expect(view.attempts[0].status == "working" and safety)
    .then(block(0, Set(2), 1)).expect(view.attempts[0].status == "working" and safety)

  run gateCannotBlockTest = init.then(plan([Add({ task: 2, deps: Set(), gate: true , parent: -1 })]))
    .then(setState("running")).then(start(2, 0, -1))
    .then(block(0, Set(), 1)).expect(view.attempts[0].status == "working" and safety)

  run cancelBlockTargetNotifiesAndBecomesReasonOnlyTest = working
    .then(plan([Edit({ task: 1, deps: Set(), revision: 1 , parent: -1, gate: false })]))
    .then(block(0, Set(1), 1))
    .then(plan([Edit({ task: 2, deps: Set(0), revision: 1 , parent: -1, gate: false }), Cancel({ task: 1, revision: 2 })]))
    .expect(view.attempts[0].status == "blocked" and view.blocks.get(0) == Set() and view.notes.keys().contains(100100) and safety)
    .then(unblock(0, 2, "Accepted", true)).expect(view.attempts[0].status == "blocked" and safety)

  run sendBackBlockedAndNudgeResetsOnUnblockTest = working
    .then(replay([{ host: OWNER, kind: AttemptNudged(0) }]))
    .then(block(0, Set(), 2))
    .then(unblockInput(0, 3, "Lead", true, false)).expect(view.attempts[0].status == "blocked" and safety)
    .then(unblockInput(0, 3, "Lead", true, true)).expect(view.nudges == [] and safety)
    .then(block(0, Set(), 4)).then(reject(0, 5)).then(start(0, 1, 0))
    .expect(view.attempts[0].status == "rejected" and view.attempts[1].status == "working" and safety)

  run reviewMetadataKeepsClaimInReviewUntilMergeTest = claimed
    .then(replay([{ host: OWNER, kind: ClaimHandedUp(0) }, { host: OWNER, kind: ClaimApproved(0) }]))
    .expect(view.attempts[0].status == "review" and view.handups == [0] and view.approvals == [0] and safety)
    .then(accept(0, 4, 42)).expect(view.attempts[0].status == "accepted" and safety)

  run silentEndNudgeIsDurableAndStatePreservingTest = working
    .then(replay([{ host: OWNER, kind: AttemptNudged(0) }]))
    .then(restart).expect(view.nudges == [0] and view.attempts[0].status == "working" and safety)

  // ENG-1015: a silent local Attempt settles lost when its lease runs out; activity or an Offline Host keeps it.
  action stopped = working.then(replay([{ host: OWNER, kind: AttemptNudged(0) }])).then(silentEnd(0))
    .expect(view.leases == Set(0) and safety)
  run leaseRunsOutAfterStoppedNoticeTest = stopped.then(leaseExpire(0))
    .expect(view.attempts[0].status == "lost" and view.notes.get(10) == "settle" and witnessLeaseLost and safety)
  run leaseActivityCancelsTest = stopped.then(progress(0, 2)).expect(view.leases == Set())
    .then(leaseExpire(0)).expect(view.attempts[0].status == "working" and safety)
  run leaseNeverExpiresOnOfflineHostTest = stopped.then(availability(true, true, Set(1)))
    .then(leaseExpire(0)).expect(view.attempts[0].status == "working" and safety)
  run leaseEndsWhenTheLeadUnblocksTest = stopped.then(block(0, Set(), 2)).then(unblock(0, 3, "Lead", true))
    .expect(view.leases == Set()).then(leaseExpire(0)).expect(view.attempts[0].status == "working" and safety)
  // The same settle replayed past the fold's bookkeeping: the invariant still rejects it.
  run leaseInvariantRejectsSettleAfterUnblockTest = stopped.then(block(0, Set(), 2)).then(unblock(0, 3, "Lead", true))
    .then(replay([{ host: OWNER, kind: AttemptSettled({ attempt: 0, outcome: "lost", stale: false, commanded: false, kind: "lease" }) },
      { host: OWNER, kind: NotificationQueued({ id: 10, kind: "settle" }) }]))
    .expect(not(leaseSettlesOnlySilent))
  run archivedWorkerSettlesLostTest = working.then(workerArchived(0))
    .expect(view.attempts[0].status == "lost" and safety)
  run archivedWorkerKeepsItsClaimTest = working.then(claim(0, 1, 42, false, true)).then(workerArchived(0))
    .expect(view.attempts[0].status == "review" and safety)
  // The same settle forced over a Claim: the invariant rejects it.
  run archivedInvariantRejectsLostClaimTest = working.then(claim(0, 1, 42, false, true))
    .then(replay([{ host: OWNER, kind: AttemptSettled({ attempt: 0, outcome: "lost", stale: false, commanded: false, kind: "archived" }) },
      { host: OWNER, kind: NotificationQueued({ id: 10, kind: "settle" }) }]))
    .expect(not(archivedSettlesOnlyUnfinished))
  run leaseAfterSecondInterruptionOnlyTest = working.then(interrupt(0)).then(leaseExpire(0))
    .expect(view.attempts[0].status == "working" and safety)
    .then(recover(0)).then(interrupt(0)).expect(view.leases == Set(0))
    .then(leaseExpire(0)).expect(view.attempts[0].status == "lost" and safety)

  run atomicPlanRejectsEveryOperationOnACycleTest = base
    .then(plan([Edit({ task: 0, deps: Set(1), parent: -1, gate: false, revision: 1 }), Add({ task: 1, deps: Set(), parent: -1, gate: false })]))
    .expect(view.tasks.get(0).deps == Set() and view.tasks.get(0).revision == 1 and safety)
    .then(plan([Edit({ task: 0, deps: Set(2), parent: -1, gate: false, revision: 1 })]))
    .expect(view.tasks.get(0).deps == Set() and graphAcyclic)

  run cancelNamesDependentsAndStaleEditIsRefusedTest = base
    .then(plan([Cancel({ task: 0, revision: 1 })]))
    .expect(not(view.tasks.get(0).canceled) and safety)
    .then(plan([Edit({ task: 1, deps: Set(), parent: -1, gate: false, revision: 0 })]))
    .expect(view.tasks.get(1).deps == Set(0) and view.tasks.get(1).revision == 1 and safety)

  run sendBackFeedbackSurvivesRestartBeforeFirstTurnTest = claimed
    .then(rejectWithReason(0, 2, "  Fix cleanup.\nKeep both tests.  "))
    .then(startWithMergeBase(0, 1, 0, "integration-base")).then(restart)
    .expect(retryBrief(view, 1) == { reason: "  Fix cleanup.\nKeep both tests.  ", sha: 42, mergeBase: "integration-base" })
    .then(startFirstTurn(1)).then(restart).then(startFirstTurn(1))
    .expect(view.firstTurns == [1] and firstTurnAtMostOnce and safety)

  run rejectedHeadNeedsADispositionTest = claimed
    .then(reject(0, 2)).then(start(0, 2, 0))
    .then(claim(1, 1, 42, false, true)).expect(view.attempts[1].status == "working" and safety)
    .then(claimAs(1, 1, 42, false, true, true)).expect(view.attempts[1].status == "review" and claimsValid and safety)
    .then(reject(1, 2)).then(start(0, 3, 1))
    .then(claim(2, 1, 43, false, true)).expect(view.attempts[2].status == "review" and safety)

  run linkedCausesPointBackwardTest = claimed
    .then(reject(0, 2)).then(start(0, 2, 0))
    .expect(view.attempts.length() == 2 and view.attempts[1].ref == 0 and causesPointBackward and safety)
    .then(start(1, 3, 1)).expect(view.attempts.length() == 2 and safety)

  run taskFollowsItsLatestAttemptTest = claimed
    .then(reject(0, 2)).then(start(0, 2, 0))
    .expect(taskState(view, 0) == "working" and taskFollowsLatestAttempt and safety)
    .then(claim(0, 3, 42, false, true)).expect(taskState(view, 0) == "working" and safety)

  run gateCountsOnlyAcceptedAttemptsAndPromotesOnceTest = claimed
    .expect(view.promotions == [] and safety)
    .then(accept(0, 2, 43)).expect(view.attempts[0].status == "review" and safety)
    .then(accept(0, 2, 42)).then(start(1, 2, -1))
    .then(claim(1, 1, 42, false, true)).expect(view.promotions == [] and safety)
    .then(accept(1, 2, 42)).expect(view.promotions == [2] and gatePromotedOnlyAfterAccepted and safety)
    .then(accept(1, 2, 42)).expect(view.promotions == [2] and safety)

  run userPauseHoldsGatePromotionAcrossRestartTest = claimed.then(accept(0, 2, 42))
    .then(start(1, 2, -1)).then(claim(1, 1, 43, false, true))
    .then(setState("paused")).then(accept(1, 2, 43)).expect(view.promotions == [] and safety)
    .then(restart).then(setState("running")).expect(view.promotions == [2] and safety)

  run userPauseTakesOverLeadPauseWithoutOpeningTest = working.then(setStateAs("paused", "lead"))
    .expect(view.state == "paused" and view.pausedBy == "lead" and safety)
    .then(setState("paused")).expect(view.state == "paused" and view.pausedBy == "user" and safety)
    .then(setState("paused")).then(setStateAs("paused", "lead"))
    .then(restart).then(setStateAs("running", "lead")).then(setStateAs("completed", "teammate"))
    .expect(view.state == "paused" and view.pausedBy == "user" and safety)
    .then(setState("running")).expect(view.state == "running" and view.pausedBy == "" and safety)

  run userPauseTakesOverLegacyPauseTest = working.then(commit(OWNER, [ConstellationStateChanged("paused")]))
    .expect(view.state == "paused" and view.pausedBy == "" and safety)
    .then(setState("paused")).expect(view.state == "paused" and view.pausedBy == "user" and safety)

  run userPauseRefusesLeadAndTeammateButNotOwnerSendBackTest = claimed.then(setState("paused"))
    .then(reject(0, 2)).expect(view.attempts[0].status == "review" and safety)
    .then(rejectAs(0, 2, "shared review", "teammate")).expect(view.attempts[0].status == "review" and safety)
    .then(rejectAs(0, 2, "user reviewed", "user")).expect(view.attempts[0].status == "rejected" and safety)

  run onlyOwnerInputReachesWorkersDuringPauseTest = working
    .then(queueOperatorInput(0, "user", true)).then(queueOperatorInput(1, "user", false))
    .then(queueOperatorInput(2, "", false)).then(queueOperatorInput(3, "lead", false))
    .expect(operatorInputReady(view, 0, 1) and not(remoteByUser(view, 0)) and safety)
    .then(setState("paused")).then(restart)
    .expect(not(operatorInputReady(view, 0, 1)) and not(remoteByUser(view, 0))
      and operatorInputReady(view, 1, 1) and remoteByUser(view, 1) and not(operatorInputReady(view, 1, view.lead))
      and not(operatorInputReady(view, 2, 1)) and not(operatorInputReady(view, 3, 1)) and safety)
    .then(setState("running")).expect(operatorInputReady(view, 0, 1) and not(remoteByUser(view, 0)) and safety)

  run handoverIsAtomicAndDoesNotTouchWorkersTest = working
    .then(ask(0, 0)).then(handover(3))
    .expect(view.lead == 3 and view.attempts[0].session == 1 and view.attempts[0].status == "working" and pending.contains(0) and oneLead and safety)

  run sessionCannotCarryTwoActiveAttemptsTest = claimed
    .then(accept(0, 2, 42)).then(start(1, 1, -1))
    .then(start(0, 1, 0)).expect(view.attempts.length() == 2 and oneActiveAttemptPerSession and safety)

  run settlesAndQuestionsAreDeliveredOnceAcrossRestartTest = claimed
    .then(ask(0, 0)).then(availability(true, false, Set()))
    .then(deliver).expect(delivered.size() == 0 and safety)
    .then(restart).then(deliver)
    .expect(delivered == Set(0, 10) and pending == Set() and exactlyOnceDelivery and safety)
    .then(restart).then(deliver).expect(view.deliveries.length() == 2 and safety)

  run steeredDigestConsumesPendingOnceTest = claimed
    .then(deliverSteered).expect(delivered == Set(10) and pending == Set() and view.steers == 1 and exactlyOnceDelivery and safety)
    .then(deliverSteered).then(deliver).expect(view.deliveries.length() == 1 and safety)

  run stallAuditNamesUnclaimedGateOnceTest = claimed.then(accept(0, 2, 42)).then(deliver)
    .then(start(1, 2, -1)).then(claim(1, 1, 42, false, true)).then(accept(1, 2, 42))
    .expect(view.promotions == [2] and stalledGates(view) == Set(2) and safety)
    .then(audit).expect(view.audited == Set(2) and pending == Set() and safety)
    .then(audit).expect(view.deliveries.length() == 2 and view.audited == Set(2) and safety)
    .then(start(2, 0, -1)).expect(stalledGates(view) == Set() and safety)

  run slotStallNamedOnceAcrossRestartTest = working
    .expect(stalledSlots(view) == Set(0))
    .then(auditSlot(0)).expect(view.slotAudited == Set(0) and view.deliveries == [] and witnessSlotAudit and safety)
    .then(restart).then(auditSlot(0)).expect(log.length() == 6 and slotAuditOncePerStall and safety)
    .then(startFirstTurn(0)).expect(stalledSlots(view) == Set() and safety)
  run detectsRepeatedSlotAuditTest = working.then(auditSlot(0))
    .then(commit(OWNER, [LeadNotified({ ids: Set(), lead: 0, steered: false, audit: Set(), slots: Set(0) })]))
    .expect(not(slotAuditOncePerStall))
  run detectsSlotAuditAfterFirstTurnTest = working.then(startFirstTurn(0))
    .then(commit(OWNER, [LeadNotified({ ids: Set(), lead: 0, steered: false, audit: Set(), slots: Set(0) })]))
    .expect(not(slotAuditOncePerStall))

  run failedSettleCarriesItsKindTest = working
    .then(harnessFailAs(0, "capacity"))
    .expect(view.attempts[0].status == "failed" and failureKindValid and safety)

  run settledAttemptsNeverChangeTest = claimed.then(accept(0, 2, 42))
    .then(progress(0, 3)).then(claim(0, 3, 43, false, true)).then(reject(0, 3)).then(stop(0, 3))
    .expect(view.attempts[0].status == "accepted" and view.attempts[0].revision == 3 and settledAttemptImmutable and safety)

  run claimRequiresCleanBranchAndLatestRevisionTest = working
    .then(claim(0, 1, 42, true, true)).then(claim(0, 1, 42, false, false))
    .then(progress(0, 1)).then(claim(0, 1, 42, false, true))
    .expect(view.attempts[0].status == "working" and safety)
    .then(claim(0, 2, 42, false, true)).expect(view.attempts[0].status == "review" and safety)

  run outboxRetriesSurviveAppDisconnectAndLostAckTest = working
    .then(enqueue(0, 0, 42)).then(availability(false, true, Set()))
    .then(relay(0)).expect(view.applied == [] and view.attempts[0].status == "working" and safety)
    .then(availability(true, true, Set())).then(relay(0))
    .expect(view.applied == [0] and view.attempts[0].status == "review" and safety)
    .then(restart).then(availability(false, true, Set())).then(availability(true, true, Set()))
    .then(relay(0)).expect(view.applied == [0] and outboxAppliedExactlyOnce and safety)

  run onlyTheOwnerDaemonCommitsTest = working
    .then(commit("worker-host", [LeadChanged({ to: 3, request: -1 })]))
    .expect(view.lead == 0 and onlyOwnerCommits and safety)
    .then(availability(true, false, Set())).then(claim(0, 1, 42, false, true))
    .expect(view.attempts[0].status == "working" and safety)

  run delegatedRecoveryContinuesOnlyOnceTest = working
    .then(interrupt(0)).then(restart).then(recover(0)).then(recover(0))
    .expect(view.recoveries == [{ attempt: 0, interruption: 1 }] and recoveryAtMostOnce and safety)
    .then(interrupt(0)).then(restart).then(recover(0))
    .expect(view.recoveries.length() == 1 and view.attempts[0].status == "working" and safety)

  run pausedRecoveryKeepsProofThroughRestartTest = working.then(startFirstTurn(0))
    .then(setState("paused")).then(interrupt(0)).then(recover(0)).then(restart).then(recover(0))
    .expect(view.recoveries == [] and view.attempts[0].status == "working" and safety)
    .then(setState("running")).then(recover(0)).then(recover(0))
    .expect(view.recoveries == [{ attempt: 0, interruption: 1 }] and safety)

  run staleHostCannotMechanicallySettleTest = working
    .then(availability(true, true, Set(1))).then(harnessFail(0)).then(restart)
    .expect(view.attempts[0].status == "working" and safety)
    .then(stop(0, 1)).expect(view.attempts[0].status == "lost" and staleNeverSettlesWithoutCommand and safety)

  run oldLeadNeverReceivesAnInTransitDigestTest = claimed
    .then(setState("paused")).then(deliver).expect(view.deliveries == [] and safety)
    .then(handover(3)).then(restart).then(setState("running")).then(deliver)
    .expect(view.deliveries == [{ id: 10, lead: 3 }] and noOldLeadDelivery and safety)

  run resourceCapacityCannotBeExceededTest = init
    .then(request(0)).then(request(1)).then(request(2))
    .then(grant).then(grant).then(grant)
    .expect(view.holders == Set(0, 1) and view.waiters == [2] and resourceCapacity and safety)

  run fifoWaiterIsGrantedWhenAHolderReleasesTest = init
    .then(request(0)).then(request(1)).then(request(2)).then(request(3))
    .then(grant).then(grant).then(restart).then(release(0)).then(grant)
    .expect(view.grants == [0, 1, 2] and view.waiters == [3] and safety)
    .then(release(1)).then(grant)
    .expect(view.grants == [0, 1, 2, 3] and view.waiters == [] and fifoGrantOrder and safety)
  run canceledWaiterDoesNotBlockFifoRecoveryTest = init.then(request(0)).then(request(1))
    .then(request(2)).then(cancelLease(0)).then(restart).then(grant).then(grant)
    .expect(view.grants == [1, 2] and view.waiters == [] and safety)

  run reclaimChangedReviewHeadTest = claimed.then(commit(OWNER, [ClaimApproved(0), ClaimHandedUp(0)]))
    .then(claim(0, 4, 43, false, true))
    .expect(view.attempts[0].revision == 5 and view.attempts[0].sha == 43
      and view.approvals == [] and view.handups == [] and safety)
    .then(accept(0, 4, 42)).expect(view.attempts[0].status == "review" and safety)
    .then(accept(0, 5, 43)).expect(view.attempts[0].status == "accepted" and safety)
  // A bump that leaves the Claim alone (approval) keeps a review from the Claim's revision current.
  run acceptToleratesBumpsThatKeepTheClaimTest = claimed.then(approve(0, 2))
    .expect(view.attempts[0].revision == 3 and view.attempts[0].claimRev == 2 and safety)
    .then(accept(0, 1, 42)).expect(view.attempts[0].status == "review" and safety)
    .then(accept(0, 2, 42)).expect(view.attempts[0].status == "accepted" and acceptanceMatchesClaim and safety)
  // An amendment moves the Claim's revision: a review of the earlier Claim no longer applies.
  run acceptOfAnAmendedClaimNeedsItsRevisionTest = claimed.then(approve(0, 2))
    .then(claim(0, 3, 43, false, true)).expect(view.attempts[0].claimRev == 4 and safety)
    .then(accept(0, 2, 43)).then(accept(0, 3, 43)).expect(view.attempts[0].status == "review" and safety)
    .then(reject(0, 3)).expect(view.attempts[0].status == "review" and safety)
    .then(accept(0, 4, 43)).expect(view.attempts[0].status == "accepted" and view.attempts[0].sha == 43 and safety)
  run unchangedReviewClaimRefusedTest = claimed.then(claim(0, 2, 42, false, true))
    .expect(view.attempts[0].revision == 2 and safety)
  run firstTurnWaitsForWorkingAfterUnblockTest = working.then(block(0, Set(), 1))
    .then(startFirstTurn(0)).expect(view.firstTurns == [] and safety)
    .then(unblock(0, 2, "Lead", true)).then(startFirstTurn(0))
    .expect(view.firstTurns == [0] and safety)

  run pausedFirstTurnKeepsStartupPendingThroughRestartTest = working.then(setState("paused"))
    .then(startFirstTurn(0)).then(restart).then(startFirstTurn(0)).then(leaseExpire(0))
    .expect(view.firstTurns == [] and view.attempts[0].status == "working" and safety)
    .then(setState("running")).then(startFirstTurn(0)).then(startFirstTurn(0))
    .expect(view.firstTurns == [0] and safety)

  action ownerRetryDuringPause = claimed.then(setState("paused"))
    .then(rejectAs(0, 2, "fix", "user")).then(commit(OWNER, [AttemptStarted({ task: 0, ref: 0, session: 1, mergeBase: "" })]))

  run pausedOwnerRetryStartsThroughRestartTest = ownerRetryDuringPause.then(restart).then(startFirstTurn(1))
    .expect(view.firstTurns == [1] and safety)
    .then(interrupt(1)).then(recover(1)).expect(view.recoveries == [] and safety)
    .then(setState("running")).then(recover(1))
    .expect(view.recoveries == [{ attempt: 1, interruption: 1 }] and safety)

  run pausedOwnerRetryDoesNotBorrowNextPauseTest = ownerRetryDuringPause.then(setState("running"))
    .then(setState("paused")).then(startFirstTurn(1)).expect(view.firstTurns == [] and safety)
    .then(setState("running")).then(startFirstTurn(1)).expect(view.firstTurns == [1] and safety)

  // __workers uses these same resource events; scope close cancels or releases.
  run workerSlotScopeCloseAndRestartReclaimTest = init
    .then(commit(OWNER, [ResourceDeclared(1)]))
    .then(request(0)).then(request(1)).then(request(2)).then(grant).then(grant)
    .expect(view.holders == Set(0) and view.waiters == [1, 2] and resourceCapacity and fifoGrantOrder)
    .then(cancelLease(1)).then(release(0)).then(grant)
    .expect(view.grants == [0, 2] and view.holders == Set(2) and safety)
    .then(restart).then(release(2)).then(request(3)).then(grant)
    .expect(view.grants == [0, 2, 3] and view.holders == Set(3) and resourceCapacity and fifoGrantOrder and safety)
  run sendBackBriefPrecedesQueuedInputTest = claimed.then(reject(0, 2))
    .then(start(0, 1, 0)).then(restart).then(startFirstTurn(1))
    .then(replay([{ host: OWNER, kind: WorkerInputDelivered({ id: 77, session: 1 }) }]))
    .expect(view.firstTurns == [1] and firstTurnValid and safety)

  // --- Logbook (ADR 0119) ---
  pure def notesBy(events: List[Event], author: str): int = events.select(e => match e.kind {
    | LogbookNoted(p) => p.author == author
    | _ => false
  }).length()
  pure def kinds(entries: List[Entry]): List[str] = entries.foldl([], (acc, e) => acc.append(e.kind))
  pure def filedUnder(entries: List[Entry]): List[int] = entries.foldl([], (acc, e) => acc.append(e.attempt))
  run noteWritersAreTheCurrentAttemptTheLeadAndTheUserTest = working
    .then(note(0, 1)).then(note(0, 0)).then(note(0, USER))
    .expect(notesBy(log, "worker") == 1 and notesBy(log, "lead") == 1 and notesBy(log, "you") == 1 and safety)
    // A session outside the Constellation, and Task 0's worker on another Task, are refused.
    .then(note(0, 3)).then(note(1, 1))
    .expect(kinds(logbook(log, 0)) == ["brief", "note", "note", "note"] and kinds(logbook(log, 1)) == ["brief"] and safety)
  run noteChangesNoGraphStateTest = working.then(note(0, 1))
    .expect(view == foldEvents(log.slice(0, log.length() - 1)) and notesBy(log, "worker") == 1 and safety)
  run sentBackAttemptStopsWritingAndTheLogbookSpansAttemptsTest = claimed
    .then(note(0, 1)).then(reject(0, 2)).then(note(0, 1))
    .expect(notesBy(log, "worker") == 1 and safety)
    .then(start(0, 2, 0)).then(note(0, 1)).then(note(0, 2))
    .expect(all {
      kinds(logbook(log, 0)) == ["brief", "claim", "note", "review", "note"],
      filedUnder(logbook(log, 0)) == [-1, 0, 0, 0, 1],
      logbookSpansAttemptsInOrder, safety,
    })
  run readersAreWritersAndWorkersOfDependentTasksTest = claimed.then(accept(0, 2, 42)).then(start(1, 2, -1))
    .expect(all {
      // Task 1 depends on Task 0, and session 2 works Task 1.
      logbookReader(view, 0, 2), logbookReader(view, 1, 2), logbookReader(view, 0, 0), logbookReader(view, 0, USER),
      // Task 0's accepted Attempt is no longer current; Task 2 is not a dependency of Task 1.
      not(logbookReader(view, 0, 1)), not(logbookReader(view, 1, 3)), not(logbookReader(view, 2, 2)),
      logbookWriter(view, 0, 2) == "", safety,
    })
  run readSinceACursorReturnsOnlyLaterEntriesTest = claimed.then(note(0, 1))
    .expect(kinds(logbookSince(log, 0, -1)) == ["brief", "claim", "note"])
    .then(note(0, USER))
    .expect(kinds(logbookSince(log, 0, logbook(log, 0)[2].at)) == ["note"]
      and logbookSince(log, 0, log.length()) == [] and safety)
  run closedConstellationRefusesNotesTest = working.then(setState("completed")).then(note(0, USER)).then(note(0, 0))
    .expect(notesBy(log, "you") == 0 and notesBy(log, "lead") == 0 and safety)
  run newLeadWritesAndTheOldOneDoesNotTest = working.then(handover(3)).then(note(0, 0)).then(note(0, 3))
    .expect(notesBy(log, "lead") == 1 and safety)

  // --- Inspection (ADR 0119) ---
  action inspected = working.then(claimMarked(0, 1, 42, false, true, false, true, false)).expect(safety)
  action inspectedWithGrant = working.then(claimMarked(0, 1, 42, false, true, false, true, true)).expect(safety)
  run markedClaimStartsAnInspectionAndTheLeadHearsNothingTest = inspected
    .expect(view.attempts[0].status == "review" and holding(view, 0) and pending == Set() and safety)
    .then(deliver).expect(view.deliveries == [] and safety)
  run unmarkedClaimIsAnnouncedAtOnceTest = claimed
    .expect(view.inspections == [] and pending == Set(10) and safety)
  run approvalReachesTheLeadWhoStillAcceptsTest = inspected.then(inspect(0, "approve", "", true))
    .expect(all {
      view.inspections[0].state == "approved", view.attempts[0].status == "review", pending == Set(200000),
      kinds(logbook(log, 0)) == ["brief", "claim", "inspection"], safety,
    })
    .then(accept(0, 4, 42)).expect(view.attempts[0].status == "accepted" and safety)
  run grantedApprovalAcceptsTheMergedClaimWithoutTheLeadTest = inspectedWithGrant.then(inspect(0, "approve", "", true))
    .expect(all {
      view.inspections[0].state == "accepted", view.attempts[0].status == "accepted", view.attempts[0].sha == 42,
      taskState(view, 1) == "ready", pending == Set(200001),
      kinds(logbook(log, 0)) == ["brief", "claim", "inspection", "review"], safety,
    })
  run grantedApprovalWhoseMergeWasRefusedGoesToTheLeadTest = inspectedWithGrant.then(inspect(0, "approve", "", false))
    .expect(view.inspections[0].state == "approved" and view.attempts[0].status == "review" and pending == Set(200000) and safety)
  run approvalWithoutTheGrantNeverAcceptsTest = inspected.then(inspect(0, "approve", "", true))
    .expect(view.attempts[0].status == "review" and safety)
  run inspectorSendBackRejectsAndStartsTheNextAttemptTest = inspected.then(inspect(0, "send_back", "fix", false))
    .expect(all {
      view.inspections[0].state == "sent_back", view.attempts[0].status == "rejected", view.attempts.length() == 2,
      view.attempts[1].status == "working", view.attempts[1].session == 1, retryBrief(view, 1).reason == "fix",
      pending == Set(200002), kinds(logbook(log, 0)) == ["brief", "claim", "inspection"], safety,
    })
  run sendBackWithoutAReasonIsRefusedTest = inspected.then(inspect(0, "send_back", "", false))
    .expect(holding(view, 0) and view.attempts.length() == 1 and safety)
  run newerClaimSupersedesAndTheOldInspectorIsRefusedTest = inspected
    .then(claimMarked(0, 3, 43, false, true, false, true, false))
    .expect(view.inspections[0].state == "superseded" and holding(view, 1) and pending == Set() and safety)
    .then(inspect(0, "approve", "", true)).expect(holding(view, 1) and pending == Set() and safety)
    .then(inspect(1, "approve", "", true)).expect(view.inspections[1].state == "approved" and pending == Set(200010) and safety)
  run leadReviewSupersedesTheInspectionTest = inspected.then(reject(0, 3))
    .expect(all {
      view.inspections[0].state == "superseded", view.attempts[0].status == "rejected",
      kinds(logbook(log, 0)) == ["brief", "claim", "review"], safety,
    })
    .then(inspect(0, "approve", "", true)).expect(view.inspections[0].state == "superseded" and pending == Set() and safety)
  run userPauseHoldsInspectorSendBackAcrossRestartTest = inspected.then(setState("paused"))
    .then(inspect(0, "send_back", "fix", false)).then(resumeInspection(0))
    .expect(view.attempts[0].status == "review" and view.attempts.length() == 1 and safety)
    .then(restart).then(setState("running")).then(resumeInspection(0)).then(resumeInspection(0))
    .expect(view.attempts[0].status == "rejected" and view.attempts.length() == 2 and safety)

  run secondVerdictIsRefusedTest = inspected.then(inspect(0, "approve", "", true)).then(inspect(0, "send_back", "fix", false))
    .expect(view.attempts[0].status == "review" and view.attempts.length() == 1 and safety)
  run lostInspectorReleasesTheClaimOnceTest = inspected.then(inspectionLost(0))
    .expect(view.inspections[0].state == "lost" and view.attempts[0].status == "review" and pending == Set(200003) and safety)
    .then(inspectionLost(0)).then(inspect(0, "approve", "", true))
    .expect(view.inspections[0].state == "lost" and pending == Set(200003) and safety)
  run settledAttemptRefusesItsInspectorTest = inspected.then(stop(0, 3))
    .expect(view.attempts[0].status == "lost" and not(holding(view, 0)) and safety)
    .then(inspect(0, "send_back", "fix", false)).expect(view.attempts.length() == 1 and safety)
  // An Attempt waiting on its Inspection is in review: the lease it held while silent cannot settle it.
  run heldClaimHoldsNoLeaseTest = working.then(nudge(0)).then(silentEnd(0))
    .expect(view.leases.contains(0) and safety)
    .then(claimMarked(0, view.attempts[0].revision, 42, false, true, false, true, false)).then(leaseExpire(0))
    .expect(view.attempts[0].status == "review" and holding(view, 0) and safety)
  run gateClaimIsNeverInspectedTest = claimed.then(accept(0, 2, 42))
    .then(start(1, 2, -1)).then(claim(1, 1, 43, false, true)).then(accept(1, 2, 43))
    .then(start(2, 3, -1)).then(claimMarked(2, 1, 44, false, true, false, true, true))
    .expect(view.attempts[2].status == "review" and view.inspections == [] and view.notes.keys().contains(14) and safety)

  // --- Navigator (ADR 0124) ---
  action navigated = base.then(attachNavigator(3)).expect(view.navigator == 3 and oneLead and safety)
  action asked = navigated.then(start(0, 1, -1)).then(askUser(0, 1)).expect(askKind(view, 1) == "navigator_question" and safety)
  run leadNotificationsFollowCurrentAttachmentTest = base.expect(not(quietLead(view, true, 0)))
    .then(attachNavigator(3)).expect(quietLead(view, true, 0) and not(quietLead(view, false, 0)) and not(quietLead(view, true, 3)))
    .then(handover(2)).expect(quietLead(view, true, 2) and not(quietLead(view, true, 0)))
    .then(setState("completed")).expect(not(quietLead(view, true, 2)) and safety)

  run navigatorAttachesOnceAndNeverAsTheLeadTest = init.then(attachNavigator(0)).expect(view.navigator == -1 and safety)
    .then(attachNavigator(3)).expect(view.navigator == 3 and view.lead == 0 and safety)
    .then(attachNavigator(2)).expect(view.navigator == 3 and log.length() == 1 and safety)
  run navigatorIsReleasedAsCompletedWithTasksUnacceptedTest = navigated.then(setState("completed"))
    .expect(view.navigator == -1 and log[log.length() - 1].kind == NavigatorReleased({ session: 3, reason: "completed", finalWatch: true }) and safety)
    .then(attachNavigator(2)).expect(view.navigator == -1 and safety)
    .then(setState("archived")).expect(view.state == "archived" and view.navigator == -1 and safety)
  run navigatorIsReleasedWhenEveryTaskIsAcceptedTest = init.then(attachNavigator(3))
    .then(plan([Add({ task: 0, deps: Set(), parent: -1, gate: false })])).then(setState("running"))
    .then(start(0, 1, -1)).then(claim(0, 1, 42, false, true)).then(accept(0, 2, 42)).then(setState("paused"))
    .expect(view.navigator == 3 and safety)
    .then(setState("completed"))
    .expect(view.navigator == -1 and log[log.length() - 1].kind == NavigatorReleased({ session: 3, reason: "completed", finalWatch: true }) and safety)
  run handoverNeverMakesTheNavigatorLeadTest = navigated.then(handover(3)).expect(view.lead == 0 and safety)
    .then(requestHandover(1)).then(finishHandover(1, 3)).expect(view.lead == 0 and view.handoverRequest == 1 and safety)
    .then(finishHandover(1, 2)).expect(view.lead == 2 and view.navigator == 3 and oneLead and safety)
  run oneWatchTurnPerWindowTest = navigated.then(leadTurnEnd(1)).then(leadTurnEndAt(2, 60000))
    .then(watchAt(DIGEST_CEILING - 1)).expect(view.watches == 0 and view.unwatched == Set(1, 2) and safety)
    .then(watchCeiling).expect(view.watches == 1 and view.watched == Set(1, 2) and view.unwatched == Set() and safety)
    .then(watchCeiling).expect(view.watches == 1 and safety)
    .then(leadTurnEnd(2)).then(watchCeiling).expect(view.watches == 1 and view.unwatched == Set() and safety)
    .then(leadTurnEnd(3)).then(messageNavigator).then(prepareWatchSteer(4, 9, 0))
    .then(sendWatchSteer).then(settleWatchSteer("accepted")).expect(view.watches == 2 and view.watched == Set(1, 2, 3) and safety)
  run emptyAndRiderLeadEndsDoNotWakeTest = navigated
    .then(leadTurnEndKind(1, 0, false, "empty")).then(leadTurnEndKind(2, 0, false, "rider"))
    .then(watchCeiling).expect(view.watches == 0 and view.unwatched == Set(2) and safety)
    .then(messageNavigator).then(watch).then(launchWatch)
    .expect(view.watches == 1 and view.watched == Set(2) and safety)
    .then(watchCeiling).expect(view.watches == 1 and safety)
  run previewlessProseQuestionDoesNotNeedADigestEndTest = navigated
    .then(commit(OWNER, [LeadProseCandidate(1)]))
    .then(watchCeiling).expect(view.watches == 0 and view.unwatched == Set() and safety)
    .then(restart).then(daemonReady).then(commit(OWNER, [NavigatorProseQuestion(1)]))
    .then(watch).then(launchWatch).expect(view.watches == 1 and view.watched == Set() and safety)
  run checkedPreviewlessTurnsRetireAndOnlyReadableRepliesSetCeilingTest = navigated
    .then(commit(OWNER, [LeadProseCandidate(1), LeadProseCandidate(2)]))
    .then(commit(OWNER, [LeadProseChecked(1)])).then(restart).then(daemonReady)
    .expect(view.proseCandidates == Set(2) and view.unwatched == Set() and safety)
    .then(commit(OWNER, [LeadProseChecked(2), LeadTurnEnded({ id: 2, at: 10, reply: false, ceiling: true })]))
    .then(watchCeiling).expect(view.watches == 0 and view.proseCandidates == Set() and safety)
    .then(watchAt(DIGEST_CEILING + 10)).then(launchWatch)
    .expect(view.watches == 1 and view.watched == Set(2) and safety)
  run continuedLeadTurnJoinsOnlyAfterItEndsAgainTest = navigated.then(leadTurnEnd(1)).then(leadTurnReopen(1))
    .then(messageNavigator).then(watch).then(launchWatch).expect(view.watches == 1 and view.watched == Set() and safety)
    .then(leadTurnEndAt(1, 10)).then(watchCeiling).expect(view.watches == 1 and safety)
    .then(watchAt(DIGEST_CEILING + 10)).then(launchWatch).expect(view.watches == 2 and view.watched == Set(1) and safety)
    .then(leadTurnReopen(1)).then(leadTurnEnd(1)).then(watchCeiling)
    .expect(view.watches == 3 and view.watched == Set(1) and safety)
  run replyAndUnfiledProseQuestionAreRealWakesTest = navigated.then(leadTurnEnd(1))
    .then(leadTurnEndAs(2, 20, true)).then(watchAt(20)).then(launchWatch)
    .expect(view.watched == Set(1, 2) and view.watches == 1 and safety)
    .then(leadTurnEndAt(3, 40)).then(commit(OWNER, [NavigatorProseQuestion(3)]))
    .then(watchAt(40)).expect(view.watched == Set(1, 2, 3) and view.watches == 2 and safety)
  run replyReceiptWakesAnAlreadyEndedLeadTurnTest = navigated.then(leadTurnEnd(1))
    .then(watch).expect(view.watches == 0 and safety)
    .then(leadReplyInput(2)).then(watch).expect(view.watches == 0 and safety)
    .then(leadReplyInput(1)).then(restart).then(daemonReady).then(watch).then(launchWatch)
    .expect(view.watched == Set(1) and view.watches == 1 and safety)
    .then(leadTurnEnd(2)).then(watch).expect(view.watched == Set(1, 2) and view.watches == 2 and safety)
  run onlyOneFinalWatchTurnAfterReleaseTest = navigated.then(leadTurnEnd(1)).then(setState("completed"))
    .expect(view.navigator == -1 and view.finalNav == 3 and view.unwatched == Set(1) and safety)
    .then(leadTurnEnd(2)).then(prepareWatchSteer(4, 9, DIGEST_CEILING)).then(sendWatchSteer).then(restart).then(daemonReady)
    .expect(view.watches == 0 and view.finalNav == 3 and view.unwatched == Set(1) and safety)
    .then(watch).expect(view.watches == 1 and view.watched == Set(1) and safety)
    .then(watchCeiling).expect(view.watches == 1 and view.finalNav == -1 and view.unwatched == Set() and safety)
  run steerReceiptSpendsOnlyPreparedPrefixAcrossHandoverAndReleaseTest = navigated
    .then(leadTurnEnd(1)).then(prepareWatchSteer(4, 9, DIGEST_CEILING)).then(sendWatchSteer)
    .then(handover(2)).then(leadTurnEndAt(2, DIGEST_CEILING)).then(setState("completed"))
    .expect(view.watches == 0 and view.finalNav == 3 and view.unwatched == Set(1, 2) and safety)
    .then(settleWatchSteer("accepted")).then(restart)
    .expect(view.watches == 1 and view.finalNav == 3 and view.unwatched == Set(2) and view.navSignal == 1 and safety)
    .then(daemonReady).then(prepareWatchSteer(5, 9, DIGEST_CEILING)).then(sendWatchSteer).then(watch)
    .expect(view.watches == 2 and view.finalNav == -1 and view.watched == Set(1, 2)
      and view.watchExecutions.get(view.lastWatch).key.final and view.watchExecutions.get(view.lastWatch).key.turns == Set(2) and safety)
  run steerRecoveryKeepsWorthyWakeWithoutResendingRoutineDigestTest = navigated
    .then(leadTurnEnd(1)).then(leadReplyInput(2)).then(leadTurnEnd(2)).then(messageNavigator)
    .then(sendWatchSteer).expect(nav.sent == [] and safety)
    .then(prepareWatchSteer(4, 9, 0)).then(sendWatchSteer).then(restart).then(daemonReady).then(sendWatchSteer)
    .then(settleWatchSteer("recovered"))
    .expect(nav.sent == [4] and view.watched == Set(1) and view.unwatched == Set(2) and retryId(view) == 4 and safety)
    .then(watch).expect(view.watches == 1 and view.watched == Set(1, 2) and retryId(view) == -1 and safety)
    .then(launchWatch).then(endWatch("completed")).then(restart).then(daemonReady).then(watch).expect(view.watches == 1 and nav.sent == [4] and safety)
  run routineSteerRecoveryDoesNotRedeliverTest = navigated.then(leadTurnEnd(1))
    .then(prepareWatchSteer(4, 9, DIGEST_CEILING)).then(restart).then(daemonReady).then(sendWatchSteer)
    .then(settleWatchSteer("recovered")).then(watchCeiling)
    .expect(view.watched == Set(1) and view.unwatched == Set() and view.watches == 0 and nav.sent == [] and safety)
  run newWatchWaitsForDaemonReadinessTest = navigated.then(messageNavigator).then(restart)
    .then(watch).then(launchWatch).expect(view.watches == 0 and view.navSignal == 1 and nav.launched == [] and safety)
    .then(daemonReady).then(watch).then(launchWatch).then(launchWatch)
    .expect(view.watches == 1 and nav.launched == [view.lastWatch] and safety)
  action restartAtWatchLaunch = restart.then(prepareWatchRecovery)
  run routineWatchSurvivesRepeatedCrashBeforeLaunchTest = navigated.then(leadTurnEnd(1)).then(watchCeiling)
    .then(restartAtWatchLaunch).then(recoverWatch).then(launchWatch)
    .expect(watchState(view) == "interrupted" and nav.launched == [] and view.watches == 1 and safety)
    .then(leadTurnEnd(2)).then(watchCeiling).then(daemonReady)
    .then(continueWatch(view.lastWatch + 1)).then(launchWatch)
    .expect(watchState(view) == "interrupted" and nav.launched == [] and view.unwatched == Set(2) and safety)
    .then(recoverWatch).expect(watchState(view) == "working" and nav.launched == [] and safety)
    .then(restartAtWatchLaunch).then(daemonReady).then(recoverWatch).then(launchWatch)
    .then(recoverWatch).then(launchWatch).then(endWatch("completed"))
    .expect(nav.launched == [view.lastWatch] and watchState(view) == "completed" and view.watchExecutions.keys().size() == 1
      and view.watches == 1 and view.watched == Set(1) and view.unwatched == Set(2) and safety)
    .then(watchCeiling).then(launchWatch)
    .expect(nav.launched.length() == 2 and nav.launched[1] != nav.launched[0] and view.watches == 2 and view.watched == Set(1, 2) and safety)
  run supersededWatchIsNotLaunchedAfterReadinessTest = navigated.then(messageNavigator).then(watch).then(launchWatch)
    .then(restartAtWatchLaunch).then(daemonReady).then(supersedeWatch)
    .then(continueWatch(nav.launched[0])).then(launchWatch)
    .expect(view.lastWatch == -1 and view.watches == 1 and nav.launched.length() == 1 and safety)
  run recoveryWatchReopensWithoutSpendingItsSteerReceiptAgainTest = navigated
    .then(leadReplyInput(1)).then(leadTurnEnd(1)).then(prepareWatchSteer(4, 9, 0)).then(restart).then(daemonReady)
    .then(settleWatchSteer("recovered"))
    .expect(retryId(view) == 4 and safety)
    .then(watch).then(restartAtWatchLaunch).then(daemonReady).then(recoverWatch).then(launchWatch).then(endWatch("completed"))
    .expect(watchState(view) == "completed" and view.watchExecutions.keys().size() == 1
      and view.watches == 1 and view.watched == Set(1) and retryId(view) == -1 and safety)
  run lateReplyReceiptJoinsTheRecoveredSteerTest = navigated.then(leadTurnEnd(1)).then(leadTurnEnd(2)).then(messageNavigator)
    .then(prepareWatchSteer(4, 9, 0)).then(leadReplyInput(1)).then(restart).then(daemonReady)
    .then(settleWatchSteer("recovered"))
    .expect(view.unwatched == Set(1) and view.watched == Set(2) and view.retryTurns == Set(1) and retryId(view) == 4 and safety)
  run lateReplyReceiptOutlivesAnAcceptedSteerTest = navigated.then(leadTurnEnd(1)).then(leadTurnEnd(2)).then(messageNavigator)
    .then(prepareWatchSteer(4, 9, 0)).then(sendWatchSteer).then(leadReplyInput(1)).then(settleWatchSteer("accepted"))
    .expect(view.unwatched == Set(1) and view.watched == Set(2) and safety)
    .then(watch).expect(view.watched == Set(1, 2) and safety)
  run finalWatchContinuesSameTurnWithoutNotifyingTwiceTest = navigated.then(setState("completed"))
    .then(watch).then(launchWatch).then(notifyFinalWatch).then(restartAtWatchLaunch).then(daemonReady)
    .expect(view.watches == 1 and watchState(view) == "interrupted" and view.watchExecutions.get(view.lastWatch).notified and safety)
    .then(recoverWatch).then(restartAtWatchLaunch).then(daemonReady)
    .then(recoverWatch).then(launchWatch).then(notifyFinalWatch).then(endWatch("completed"))
    .expect(watchState(view) == "completed" and view.watchExecutions.keys().size() == 1 and view.watches == 1 and safety)
    .then(restart).then(daemonReady).then(recoverWatch).then(watch)
    .expect(watchState(view) == "completed" and view.watches == 1 and safety)
  run finalWatchDoesNotContinueAfterOperatorStopTest = navigated.then(setState("completed"))
    .then(watch).then(endWatch("stopped")).then(restart).then(daemonReady).then(recoverWatch).then(watch)
    .expect(watchState(view) == "stopped" and view.watches == 1 and safety)
  run awayNavigatorCatchesUpInOneWakeTest = navigated.then(navigatorAvailability(true)).then(leadTurnEnd(1))
    .then(watchCeiling).expect(view.watches == 0 and view.unwatched == Set(1) and safety)
    .then(leadTurnEnd(2)).then(prepareWatchSteer(4, 9, DIGEST_CEILING)).expect(view.watches == 0 and safety)
    .then(navigatorAvailability(false)).then(watchCeiling)
    .expect(view.watches == 1 and view.watched == Set(1, 2) and witnessCatchUp and safety)
    .then(watchCeiling).expect(view.watches == 1 and safety)
  run handoverAndEscalationWakeWithoutRoutineCeilingTest = asked.then(leadTurnEnd(1))
    .then(watch).then(launchWatch).then(escalate(1, 3)).then(watch).then(launchWatch)
    .expect(view.watches == 2 and view.watched == Set(1) and safety)
    .then(handover(2)).then(watch).expect(view.watches == 3 and safety)
  run leadTurnsWithoutANavigatorOpenNoWindowTest = base.then(leadTurnEnd(1)).then(watch)
    .expect(view.unwatched == Set() and view.watches == 0 and safety)
  run questionToTheUserIsTheUsersOrTheNavigatorsTest = asked
    .expect(routedTo(view, askKind(view, 1), 1) == "navigator")
    .then(answer(1, 0)).then(answer(1, 2)).expect(unanswered(view, 1) and safety)
    .then(answer(1, 3)).expect(view.answers.get(1) == "navigator" and witnessNavigatorAnswer and safety)
    .then(answer(1, USER)).expect(view.answers.get(1) == "navigator" and safety)
  run escalatedQuestionIsOnlyTheUsersTest = asked.then(escalate(1, 0)).expect(view.escalated == Set() and safety)
    .then(escalate(1, 3)).expect(view.escalated == Set(1) and routedTo(view, askKind(view, 1), 1) == "user" and safety)
    .then(escalate(1, 3)).then(answer(1, 3)).then(answer(1, 0)).expect(unanswered(view, 1) and safety)
    .then(answer(1, USER)).expect(view.answers.get(1) == "user" and witnessEscalationAnswered and safety)
    .then(escalate(1, 3)).expect(safety)
  run questionToTheLeadIsNotTheNavigatorsTest = navigated.then(start(0, 1, -1)).then(ask(0, 1))
    .expect(routedTo(view, askKind(view, 1), 1) == "lead")
    .then(answer(1, 3)).then(escalate(1, 3)).expect(unanswered(view, 1) and view.escalated == Set() and safety)
    .then(answer(1, 0)).expect(view.answers.get(1) == "lead" and safety)
  run withoutANavigatorAQuestionToTheUserIsOnlyTheUsersTest = working.then(askUser(0, 1))
    .expect(askKind(view, 1) == "user_question" and routedTo(view, askKind(view, 1), 1) == "user")
    .then(answer(1, 0)).then(answer(1, 3)).then(escalate(1, 3)).expect(unanswered(view, 1) and view.escalated == Set() and safety)
    .then(answer(1, USER)).expect(view.answers.get(1) == "user" and safety)
  run awayNavigatorAnswersNothingAndItsQuestionWaitsTest = asked.then(navigatorAvailability(true))
    .then(answer(1, 3)).then(escalate(1, 3)).expect(unanswered(view, 1) and view.escalated == Set() and safety)
    .then(navigatorAvailability(false)).expect(routedTo(view, askKind(view, 1), 1) == "navigator")
    .then(answer(1, 3)).expect(view.answers.get(1) == "navigator" and safety)
  action oneSignalPage(id: int): bool = commitWatchStart(id, [
    WatchTurnStarted({ key: watchKey(view, id), commanded: false, clean: true }),
    NavigatorWatched({ navigator: watchRecipient(view), turns: Set(), steered: false, watch: id, at: 0,
      retry: -1, page: { signals: 1, questions: Set(), recoveredSignals: 0, more: true } }),
  ])
  run aPageLeavesUnrenderedSignalsOwedTest = navigated.then(messageNavigator).then(messageNavigator)
    .then(oneSignalPage(90)).then(launchWatch)
    .expect(view.watches == 1 and view.navSignal == 1 and safety)
    .then(endWatch("completed")).then(watch).then(launchWatch)
    .expect(view.watches == 2 and view.navSignal == 0 and safety)
  run anAnsweredQuestionIsNoLongerOwedTest = navigated.then(messageNavigator).then(withdrawQuestion(false, false))
    .expect(view.navSignal == 0).then(watch).expect(view.watches == 0 and safety)
    .then(messageNavigator).then(messageNavigator).then(withdrawQuestion(false, false)).then(watch).then(launchWatch)
    .expect(view.watches == 1 and view.navSignal == 0 and safety)
  run aQuestionAnsweredDuringASteerIsSettledOnceTest = navigated.then(messageNavigator).then(messageNavigator)
    .then(prepareWatchSteer(4, 9, 0)).then(withdrawQuestion(false, false)).expect(view.navSignal == 2)
    .then(withdrawQuestion(true, false)).then(sendWatchSteer).then(settleWatchSteer("accepted"))
    .expect(view.navSignal == 0 and view.steer.signals == 0 and safety)
  run aRecoveredSteerForgetsAnAnsweredQuestionTest = navigated.then(messageNavigator).then(prepareWatchSteer(4, 9, 0))
    .then(restart).then(daemonReady).then(settleWatchSteer("recovered")).expect(view.retrySignals == 1)
    .then(withdrawQuestion(false, true)).expect(view.navSignal == 0 and retryId(view) == -1)
    .then(watch).expect(view.watches == 0 and safety)
  run routedQuestionAloneArmsTheWindowTest = asked.expect(view.routed == Set(1) and view.unwatched == Set())
    .then(watch).expect(view.watches == 1 and view.routed == Set() and witnessQuestionWake and safety)
    .then(watch).expect(view.watches == 1 and safety)
  run questionRaisedWhileAwayFallsBackAndIsNotPendingTest = navigated.then(start(0, 1, -1))
    .then(navigatorAvailability(true)).then(askUser(0, 1))
    .expect(askKind(view, 1) == "user_question" and routedTo(view, askKind(view, 1), 1) == "user" and view.routed == Set() and safety)
    .then(navigatorAvailability(false)).then(watch).expect(view.watches == 0 and safety)
    .expect(routedTo(view, askKind(view, 1), 1) == "user")
  run routedQuestionAndLeadTurnsShareOneCatchUpWakeTest = asked.then(navigatorAvailability(true))
    .then(leadTurnEnd(1)).then(watch).expect(view.watches == 0 and safety)
    .then(navigatorAvailability(false)).then(watch)
    .expect(view.watches == 1 and view.routed == Set() and view.watched == Set(1) and safety)
    .then(watch).expect(view.watches == 1 and safety)
  run releasedNavigatorAnswersNothingTest = asked.expect(mayAnswer(view, askKind(view, 1), 1, 3))
    .then(stop(0, 1)).then(setState("completed"))
    .expect(not(mayAnswer(view, askKind(view, 1), 1, 3)) and mayAnswer(view, askKind(view, 1), 1, USER)
      and routedTo(view, askKind(view, 1), 1) == "user" and view.routed == Set() and safety)
    .then(answer(1, 3)).expect(unanswered(view, 1) and safety)
  run permissionApprovalIsNeverTheNavigatorsTest = navigated
    .expect(not(mayAnswer(view, "approval", 0, 3)) and not(mayAnswer(view, "approval", 0, 0))
      and mayAnswer(view, "approval", 0, USER) and routedTo(view, "approval", 0) == "user" and safety)

  // --- Loops (ADR 0122) ---
  // Loop 0 over Tasks 1 → 2; Gate 3 waits on the Loop.
  action looped(cap: int, auto: bool): bool = init.then(plan([
    Add({ task: 0, deps: Set(), parent: -1, gate: false }),
    Add({ task: 1, deps: Set(), parent: 0, gate: false }),
    Add({ task: 2, deps: Set(1), parent: 0, gate: false }),
    Add({ task: 3, deps: Set(0), parent: -1, gate: true }),
    MakeLoop({ task: 0, cap: cap, auto: auto, command: not(auto), bar: { severity: 1, atMost: 2 } }),
  ])).then(setState("running")).expect(safety)
  // Round 1 with Task 2's Claim still in review: its Accept completes the Round.
  action roundOne(cap: int, auto: bool): bool = looped(cap, auto)
    .then(start(1, 1, -1)).then(claim(0, 1, 42, false, true)).then(accept(0, 2, 42))
    .then(start(2, 1, -1)).then(claim(1, 1, 42, false, true)).expect(safety)

  run roundsGiveNewAttemptsAndKeepEveryEdgeTest = roundOne(3, false).then(accept(1, 2, 42))
    .expect(checkDue(view, 0) and taskState(view, 0) == "working" and safety)
    .then(startCheck(0, 7)).then(checkLoop(0, false, true))
    .expect(view.loops.get(0).round == 2 and taskState(view, 1) == "ready" and taskState(view, 2) == "waiting"
      and taskState(view, 0) == "ready" and view.tasks.get(2).deps == Set(1) and view.tasks.get(1).parent == 0
      and graphAcyclic and safety)
    .then(start(1, 2, 0))
    .expect(view.attempts[2].round == 2 and view.attempts[2].ref == 0 and view.attempts[0].status == "accepted" and safety)
    .then(claim(2, 1, 43, false, true)).then(accept(2, 2, 43))
    .expect(taskState(view, 1) == "done" and taskState(view, 2) == "ready" and not(checkDue(view, 0)) and safety)

  run commandLoopExitsWhenItsCheckPassesTest = roundOne(3, false)
    .then(startCheck(0, 7)).then(checkLoop(0, true, true)).expect(not(view.loops.get(0).checked) and safety)
    .then(accept(1, 2, 42)).then(startCheck(0, 7)).then(checkLoop(0, true, true))
    .expect(view.loops.get(0).status == "exited" and taskState(view, 0) == "done" and has(view.promotions, 3) and safety)
    .then(startCheck(0, 7)).then(checkLoop(0, false, true)).then(raiseCap(0, 9)).then(endLoop(0))
    .expect(view.loops.get(0).status == "exited" and view.loops.get(0).cap == 3 and safety)

  run claimsLoopIsCheckedWithTheAcceptTest = roundOne(3, true).then(acceptChecked(1, 2, 42, false))
    .expect(view.loops.get(0).round == 2 and view.loops.get(0).status == "running" and safety)
    .then(start(1, 2, 0)).then(claim(2, 1, 43, false, true)).then(acceptChecked(2, 2, 43, true))
    .expect(view.loops.get(0).status == "running" and safety)
    // The journal never reads a Loop whose condition is on its Claims.
    .then(start(2, 2, 1)).then(claim(3, 1, 43, false, true)).then(startCheck(0, 7)).then(checkLoop(0, true, true))
    .expect(view.loops.get(0).status == "running" and safety)
    .then(acceptChecked(3, 2, 43, true))
    .expect(view.loops.get(0).status == "exited" and view.loops.get(0).round == 2 and has(view.promotions, 3) and safety)

  run capStopsTheLoopForTheLeadAndARaisedCapRunsAnotherRoundTest = roundOne(1, false).then(accept(1, 2, 42))
    .then(startCheck(0, 7)).then(checkLoop(0, false, true))
    .expect(view.loops.get(0).status == "capped" and view.loops.get(0).round == 1 and taskState(view, 0) == "blocked"
      and not(view.loops.get(0).handed) and not(has(view.promotions, 3)) and safety)
    .then(raiseCap(0, 1)).expect(view.loops.get(0).status == "capped" and safety)
    // Session 1 is a worker: only the Lead hands a stopped Loop to the user.
    .then(handUpLoop(0, 1)).expect(not(view.loops.get(0).handed) and safety)
    .then(handUpLoop(0, 0)).expect(view.loops.get(0).handed and safety)
    .then(raiseCap(0, 2))
    .expect(view.loops.get(0).status == "running" and view.loops.get(0).round == 2 and view.loops.get(0).cap == 2
      and not(view.loops.get(0).handed) and taskState(view, 1) == "ready" and safety)

  // Loop 0 exits on a count: neither its Claims nor a command.
  run countLoopIsTightenedAndNeverLoosenedTest = init.then(plan([
      Add({ task: 0, deps: Set(), parent: -1, gate: false }), Add({ task: 1, deps: Set(), parent: 0, gate: false }),
      MakeLoop({ task: 0, cap: 1, auto: false, command: false, bar: { severity: 1, atMost: 2 } }),
    ])).then(setState("running")).then(start(1, 1, -1)).then(claim(0, 1, 42, false, true)).then(accept(0, 2, 42))
    // The same bar, a higher Severity, or a higher bound beside a lower Severity loosens it.
    .then(tighten(0, { severity: 1, atMost: 2 })).then(tighten(0, { severity: 0, atMost: 0 }))
    .then(tighten(0, { severity: 3, atMost: 3 }))
    .expect(view.loops.get(0).bar == { severity: 1, atMost: 2 } and safety)
    .then(tighten(0, { severity: 2, atMost: 2 }))
    .expect(view.loops.get(0).bar == { severity: 2, atMost: 2 } and checkDue(view, 0) and witnessLoopTightened and safety)
    // A Loop stopped at its cap is tightened and stays stopped.
    .then(checkLoop(0, false, true)).then(tighten(0, { severity: 2, atMost: 0 }))
    .expect(view.loops.get(0).status == "capped" and view.loops.get(0).bar.atMost == 0 and safety)
    .then(raiseCap(0, 2)).then(start(1, 2, 0)).then(claim(1, 1, 43, false, true)).then(accept(1, 2, 43))
    .then(checkLoop(0, true, true)).then(tighten(0, { severity: 3, atMost: 0 }))
    .expect(view.loops.get(0).status == "exited" and view.loops.get(0).bar.severity == 2 and safety)

  run commandLoopIsNotTightenedTest = looped(3, false).then(tighten(0, { severity: 3, atMost: 0 }))
    .expect(view.loops.get(0).bar == { severity: 1, atMost: 2 } and safety)

  run detectsALoosenedLoopTest = init.then(plan([
      Add({ task: 0, deps: Set(), parent: -1, gate: false }), Add({ task: 1, deps: Set(), parent: 0, gate: false }),
      MakeLoop({ task: 0, cap: 3, auto: false, command: false, bar: { severity: 1, atMost: 0 } }),
    ])).then(commit(OWNER, [LoopTightened({ task: 0, round: 1, bar: { severity: 2, atMost: 1 } })]))
    .expect(not(loopActionsValid) and not(safety))

  run endedLoopStartsNoRoundAndReadsAsAPlainParentTest = roundOne(3, false).then(accept(1, 2, 42))
    .then(startCheck(0, 7)).then(checkLoop(0, false, true)).expect(not(accepted(view, 0)) and safety)
    .then(endLoop(0))
    .expect(view.loops.get(0).status == "ended" and view.loops.get(0).round == 2 and accepted(view, 0)
      and has(view.promotions, 3) and safety)
    .then(startCheck(0, 7)).then(checkLoop(0, true, true)).then(raiseCap(0, 9)).then(recheck(0)).then(endLoop(0))
    .expect(view.loops.get(0).status == "ended" and view.loops.get(0).cap == 3 and safety)

  run uncheckedLoopStopsUntilRecheckedTest = roundOne(3, false).then(accept(1, 2, 42))
    .then(checkLoop(0, false, false))
    .expect(view.loops.get(0).status == "unchecked" and taskState(view, 0) == "blocked" and safety)
    .then(startCheck(0, 7)).then(checkLoop(0, true, true)).expect(view.loops.get(0).status == "unchecked" and safety)
    .then(recheck(0)).expect(checkDue(view, 0) and safety)
    .then(startCheck(0, 7)).then(checkLoop(0, true, true)).expect(view.loops.get(0).status == "exited" and safety)

  run fixTaskBelongsToOneRoundTest = init.then(plan([
      Add({ task: 0, deps: Set(), parent: -1, gate: false }), Add({ task: 1, deps: Set(), parent: 0, gate: false }),
      MakeLoop({ task: 0, cap: 3, auto: false, command: true, bar: { severity: 1, atMost: 2 } }),
    ])).then(setState("running"))
    .then(start(1, 1, -1)).then(claim(0, 1, 42, false, true)).then(accept(0, 2, 42)).then(startCheck(0, 7)).then(checkLoop(0, false, true))
    .then(plan([Add({ task: 3, deps: Set(), parent: 0, gate: false })]))
    .expect(view.tasks.get(3).round == 2 and safety)
    .then(start(1, 1, 0)).then(claim(1, 1, 43, false, true)).then(accept(1, 2, 43))
    // Round 2 is not complete until its fix Task is accepted too.
    .expect(not(checkDue(view, 0)) and safety)
    .then(start(3, 2, -1)).then(claim(2, 1, 43, false, true)).then(accept(2, 2, 43))
    .expect(checkDue(view, 0) and safety)
    .then(startCheck(0, 7)).then(checkLoop(0, false, true))
    .expect(view.loops.get(0).round == 3 and taskState(view, 3) == "done" and taskState(view, 1) == "ready"
      and roundTasks(view, 0) == Set(1) and safety)

  // Loop 0 over Task 1 alone, its Round 1 complete: a command check is due.
  action dueLoop: bool = init.then(plan([
      Add({ task: 0, deps: Set(), parent: -1, gate: false }), Add({ task: 1, deps: Set(), parent: 0, gate: false }),
      MakeLoop({ task: 0, cap: 3, auto: false, command: true, bar: { severity: 1, atMost: 2 } }),
    ])).then(setState("running"))
    .then(start(1, 1, -1)).then(claim(0, 1, 42, false, true)).then(accept(0, 2, 42))
    .expect(checkDue(view, 0) and safety)

  run commandReadingNeedsARecordedRunTest = dueLoop
    .then(checkLoop(0, true, true)).expect(not(view.loops.get(0).checked) and safety)
    .then(startCheck(0, 7))
    .expect(view.loops.get(0).runId == 0 and view.loops.get(0).runOn == Set(0) and view.loops.get(0).runHead == 7 and safety)
    .then(checkLoop(0, true, true))
    .expect(view.loops.get(0).status == "exited" and view.loops.get(0).runId == -1 and safety)

  run runOfARoundThatGainedAFixTaskReadsNothingTest = dueLoop.then(startCheck(0, 7))
    // The Lead maps a fix Task into the Round the run reads, and it is accepted while the run goes on.
    .then(plan([Add({ task: 2, deps: Set(), parent: 0, gate: false })]))
    .expect(view.tasks.get(2).round == 1 and not(checkDue(view, 0)) and safety)
    .then(readRun(0, 0, true)).expect(not(view.loops.get(0).checked) and safety)
    .then(start(2, 2, -1)).then(claim(1, 1, 43, false, true)).then(accept(1, 2, 43))
    .expect(checkDue(view, 0) and roundBasis(view, 0) == Set(0, 1) and safety)
    // The run passed on the checkout as it was before the fix Task merged: it exits nothing.
    .then(readRun(0, 0, true)).then(checkLoop(0, true, true))
    .expect(view.loops.get(0).status == "running" and not(view.loops.get(0).checked) and safety)
    .then(startCheck(0, 8))
    .expect(view.loops.get(0).runId == 1 and view.loops.get(0).runOn == Set(0, 1) and safety)
    .then(readRun(0, 0, true)).expect(not(view.loops.get(0).checked) and safety)
    .then(readRun(0, 1, true))
    .expect(view.loops.get(0).status == "exited" and loopExitsOnCurrentReading and safety)

  run restartReplacesTheUnreadRunTest = dueLoop.then(startCheck(0, 7))
    // The Daemon restarted with the check unread: it settles run 0 and records the run replacing it.
    .then(startCheck(0, 7))
    .expect(view.loops.get(0).runId == 1 and view.loops.get(0).runs == 2 and loopRunsValid and safety)
    .then(readRun(0, 0, true)).expect(not(view.loops.get(0).checked) and safety)
    .then(readRun(0, 1, false))
    .expect(view.loops.get(0).round == 2 and view.loops.get(0).runId == -1 and safety)

  // The run is recorded before anything is spawned: until its process is recorded it ran nothing.
  run runRecordedBeforeItsProcessReadsNothingTest = dueLoop.then(recordRun(0, 7))
    .expect(view.loops.get(0).runId == 0 and not(view.loops.get(0).spawned) and safety)
    .then(checkLoop(0, true, true)).then(readRun(0, 0, true))
    .expect(not(view.loops.get(0).checked) and view.loops.get(0).runId == 0 and safety)
    .then(spawnRun(0)).expect(view.loops.get(0).spawned and safety)
    // A process is recorded once for a run.
    .then(spawnRun(0)).expect(loopRunsValid and safety)
    .then(readRun(0, 0, true))
    .expect(view.loops.get(0).status == "exited" and not(view.loops.get(0).spawned) and loopRunsValid and safety)

  // The Daemon died between recording the run and spawning it: a restart has nothing to kill.
  run restartSettlesARunWithNoProcessTest = dueLoop.then(recordRun(0, 7)).then(settleRun(0, true))
    .expect(view.loops.get(0).runId == -1 and witnessLoopRunUnspawned and loopRunsValid and safety)
    .then(readRun(0, 0, true)).then(spawnRun(0))
    .expect(not(view.loops.get(0).checked) and not(view.loops.get(0).spawned) and safety)
    .then(startCheck(0, 7)).expect(view.loops.get(0).runId == 1 and view.loops.get(0).spawned and safety)
    .then(checkLoop(0, true, true)).expect(view.loops.get(0).status == "exited" and safety)

  // A run recorded before its Loop ended is no check's to read or replace: a restart still settles it.
  run restartSettlesTheRunOfAnEndedLoopTest = dueLoop.then(startCheck(0, 7)).then(endLoop(0))
    .expect(view.loops.get(0).status == "ended" and view.loops.get(0).runId == 0 and safety)
    .then(readRun(0, 0, true)).expect(view.loops.get(0).runId == 0 and safety)
    .then(settleRun(0, true))
    .expect(view.loops.get(0).runId == -1 and witnessLoopRunSettledAfterEnd and loopRunsValid and safety)
    .then(settleRun(0, true)).then(spawnRun(0)).expect(view.loops.get(0).runId == -1 and safety)

  // The check could not run beside an earlier run it could not confirm ended: the Loop stops
  // unchecked with the run still recorded, and a recheck waits until the run is settled.
  run uncheckedStopKeepsTheRunAndRecheckWaitsTest = dueLoop.then(startCheck(0, 7)).then(checkLoop(0, false, false))
    .expect(view.loops.get(0).status == "unchecked" and view.loops.get(0).runId == 0 and view.loops.get(0).spawned
      and witnessLoopRunKeptUnchecked and loopRunsValid and safety)
    .then(recheck(0)).expect(view.loops.get(0).status == "unchecked" and view.loops.get(0).runId == 0 and safety)
    .then(settleRun(0, true)).expect(view.loops.get(0).runId == -1 and view.loops.get(0).status == "unchecked" and safety)
    .then(recheck(0)).expect(view.loops.get(0).status == "running" and not(view.loops.get(0).checked) and safety)
    .then(startCheck(0, 7)).expect(view.loops.get(0).runId == 1 and safety)
    .then(checkLoop(0, true, true)).expect(view.loops.get(0).status == "exited" and view.loops.get(0).runId == -1 and safety)

  // So is one whose Round gained a fix Task: no check is due, and the run is settled all the same.
  run restartSettlesARunWhoseRoundIsNoLongerDueTest = dueLoop.then(startCheck(0, 7))
    .then(plan([Add({ task: 2, deps: Set(), parent: 0, gate: false })]))
    .expect(not(checkDue(view, 0)) and view.loops.get(0).runId == 0 and safety)
    .then(settleRun(0, false))
    .expect(view.loops.get(0).runId == -1 and view.loops.get(0).status == "running" and loopRunsValid and safety)

  run planRefusesActiveAttemptEnteringLoopTest = init
    .then(plan([Add({ task: 0, deps: Set(), parent: -1, gate: false })]))
    .then(setState("running")).then(start(0, 1, -1))
    .then(plan([
      Add({ task: 1, deps: Set(), parent: -1, gate: false }),
      MakeLoop({ task: 1, cap: 2, auto: false, command: true, bar: { severity: 1, atMost: 2 } }),
      Edit({ task: 0, deps: Set(), parent: 1, gate: false, revision: 1 }),
    ]))
    .expect(view.tasks.get(0).parent == -1 and not(view.tasks.get(1).declared) and safety)
    .then(plan([
      Add({ task: 1, deps: Set(), parent: -1, gate: false }),
      Add({ task: 2, deps: Set(), parent: 1, gate: false }),
      MakeLoop({ task: 1, cap: 2, auto: false, command: true, bar: { severity: 1, atMost: 2 } }),
    ]))
    .then(plan([Edit({ task: 0, deps: Set(), parent: 1, gate: false, revision: 1 })]))
    .expect(view.tasks.get(0).parent == -1 and isLoop(view, 1) and safety)

  run planRefusesEmptyNestedMovedAndClosedLoopsTest = init
    .then(plan([Add({ task: 0, deps: Set(), parent: -1, gate: false }), MakeLoop({ task: 0, cap: 2, auto: false, command: true, bar: { severity: 1, atMost: 2 } })]))
    .expect(not(view.tasks.get(0).declared) and safety)
    .then(plan([
      Add({ task: 0, deps: Set(), parent: -1, gate: false }), Add({ task: 1, deps: Set(), parent: 0, gate: false }),
      MakeLoop({ task: 0, cap: 2, auto: false, command: true, bar: { severity: 1, atMost: 2 } }),
    ]))
    .then(plan([Add({ task: 2, deps: Set(), parent: 1, gate: false }), MakeLoop({ task: 1, cap: 2, auto: false, command: true, bar: { severity: 1, atMost: 2 } })]))
    .expect(not(view.tasks.get(2).declared) and not(isLoop(view, 1)) and safety)
    .then(setState("running")).then(start(1, 1, -1))
    .then(plan([Add({ task: 2, deps: Set(), parent: -1, gate: false }),
      Edit({ task: 1, deps: Set(), parent: 2, gate: false, revision: 1 })]))
    .expect(view.tasks.get(1).parent == 0 and not(view.tasks.get(2).declared) and safety)
    // Once its Tasks started, the Task is no longer a Loop to declare.
    .then(plan([MakeLoop({ task: 0, cap: 5, auto: true, command: false, bar: { severity: 1, atMost: 2 } })])).expect(view.loops.get(0).cap == 2 and safety)
    .then(claim(0, 1, 42, false, true)).then(accept(0, 2, 42)).then(startCheck(0, 7)).then(checkLoop(0, false, true))
    .then(start(1, 1, 0)).then(claim(1, 1, 43, false, true)).then(accept(1, 2, 43)).then(startCheck(0, 7)).then(checkLoop(0, false, true))
    .expect(view.loops.get(0).status == "capped" and safety)
    .then(plan([Add({ task: 3, deps: Set(), parent: 0, gate: false })]))
    .expect(not(view.tasks.get(3).declared) and safety)
}

module constellations_property_test {
  import constellations(
    TASKS = Set(0, 1, 2), SESSIONS = Set(0, 1, 2, 3), IDS = Set(0, 1, 2, 3, 4, 5),
    OWNER = "lead-host", CAPACITY = 2,
  ).* from "./constellations"

  action base = init.then(plan([
    Add({ task: 0, deps: Set(), parent: -1, gate: false }),
    Add({ task: 1, deps: Set(0), parent: -1, gate: false }),
    Add({ task: 2, deps: Set(0, 1), parent: -1, gate: true }),
  ])).then(setState("running")).expect(safety)
  action working = base.then(start(0, 1, -1)).expect(safety)
  action claimed = working.then(claim(0, 1, 42, false, true)).expect(safety)

  run detectsFirstTurnInReviewTest = claimed.then(commit(OWNER, [FirstTurnStarted(0)]))
    .expect(not(firstTurnValid))
  run detectsFirstTurnWhileBlockedTest = working.then(block(0, Set(), 1))
    .then(commit(OWNER, [FirstTurnStarted(0)])).expect(not(firstTurnValid))
  run detectsFirstTurnAfterSettledTest = claimed.then(accept(0, 2, 42))
    .then(commit(OWNER, [FirstTurnStarted(0)])).expect(not(firstTurnValid))
  run detectsUnchangedReclaimTest = claimed.then(commit(OWNER, [AttemptClaimed({ attempt: 0, sha: 42, disposed: false })]))
    .expect(not(claimsValid))
  run detectsUndisposedRejectedHeadReclaimTest = claimed.then(reject(0, 2)).then(start(0, 2, 0))
    .then(commit(OWNER, [AttemptClaimed({ attempt: 1, sha: 42, disposed: false }), NotificationQueued({ id: 12, kind: "settle" })]))
    .expect(not(claimsValid))

  run queuedHandoverSurvivesRestartTest = claimed.then(requestHandover(3)).then(restart)
    .then(finishHandover(3, 3)).then(deliver).expect(view.lead == 3 and handoverRequestOrdered and noOldLeadDelivery and safety)
  run supersededHandoverCannotSwitchTest = claimed.then(requestHandover(3)).then(requestHandover(4))
    .then(finishHandover(3, 3)).expect(view.lead == 0 and view.handoverRequest == 4 and safety)
    .then(finishHandover(4, 3)).then(deliver).expect(view.lead == 3 and safety)
  run cancelledHandoverCannotSwitchTest = claimed.then(requestHandover(3)).then(cancelHandover)
    .then(finishHandover(3, 3)).then(deliver).expect(view.lead == 0 and view.handoverRequest == -1 and safety)
  run detectsCancelledHandoverCompletionTest = claimed.then(requestHandover(3)).then(cancelHandover)
    .then(commit(OWNER, [LeadChanged({ to: 3, request: 3 })])).expect(not(handoverRequestOrdered))
  run detectsSupersededHandoverCompletionTest = claimed.then(requestHandover(3)).then(requestHandover(4))
    .then(commit(OWNER, [LeadChanged({ to: 3, request: 3 })])).expect(not(handoverRequestOrdered))
  run staleIntervalsSurviveRestartTest = working.then(commit(OWNER, [AttemptStale(0)])).then(restart)
    .expect(view.stale.contains(0) and view.attempts[0].status == "working" and safety)
    .then(commit(OWNER, [AttemptFresh(0)])).expect(not(view.stale.contains(0)) and safety)
  run detectsRepeatedWorkerInputTest = working.then(commit(OWNER, [WorkerInputDelivered({ id: 1, session: 1 }), WorkerInputDelivered({ id: 1, session: 1 })]))
    .expect(not(inputDeliveredAtMostOnce))
  // ENG-1145: a message held for Task 0's next Attempt is routed when it starts, then delivered once.
  action messageHeld = working.then(stop(0, 1)).then(holdMessage(5, 0)).expect(view.holds.keys().contains(5) and safety)
  run heldMessageRoutesToNextAttemptAndDeliversOnceTest = messageHeld.then(restart)
    .then(deliverHeld(5)).expect(view.inputs == [] and safety)
    .then(start(0, 2, 0)).expect(view.holds.get(5) == { task: 0, after: 0, session: 2, attempt: 1 } and safety)
    .then(deliverHeld(5)).expect(view.inputs == [{ id: 5, session: 2 }] and safety)
    .then(deliverHeld(5)).expect(view.inputs.length() == 1 and safety)
  run heldMessageKeepsItsRouteWhenItsAttemptSettlesTest = messageHeld.then(start(0, 2, 0)).then(stop(1, 1))
    .then(start(0, 3, 1)).expect(view.holds.get(5).attempt == 1 and safety)
    .then(deliverHeld(5)).expect(view.inputs == [] and safety)
    .then(commit(OWNER, [WorkerInputDelivered({ id: 5, session: 2 })])).expect(safety)
  run detectsHeldMessageDeliveredToAnotherSessionTest = messageHeld.then(start(0, 2, 0))
    .then(commit(OWNER, [WorkerInputDelivered({ id: 5, session: 3 })])).expect(not(heldMessagesRouted))
  run detectsHeldMessageDeliveredTwiceTest = messageHeld.then(start(0, 2, 0)).then(deliverHeld(5))
    .then(commit(OWNER, [WorkerInputDelivered({ id: 5, session: 2 })])).expect(not(heldMessagesRouted))
  run detectsHeldMessageRoutedOutsideAnAttemptStartTest = messageHeld
    .then(commit(OWNER, [MessageRouted({ id: 5, session: 1, attempt: 0 })])).expect(not(heldMessagesRouted))
  run detectsNextAttemptStartedWithoutRoutingItsHoldTest = messageHeld
    .then(commit(OWNER, [AttemptStarted({ task: 0, session: 2, ref: 0, mergeBase: "" })]))
    .expect(not(heldMessagesRouted))
  // The hold skips a2 and is routed when a3 starts: a2's start already broke the rule.
  run detectsHoldRoutedPastTheNextAttemptTest = messageHeld
    .then(commit(OWNER, [AttemptStarted({ task: 0, session: 2, ref: 0, mergeBase: "" })]))
    .then(stop(1, 1)).then(commit(OWNER, [AttemptStarted({ task: 0, session: 3, ref: 1, mergeBase: "" }),
      MessageRouted({ id: 5, session: 3, attempt: 2 })]))
    .expect(not(heldMessagesRouted))
  run detectsMessageHeldForALiveAttemptTest = working
    .then(commit(OWNER, [MessageHeld({ id: 5, task: 0, after: 0 })])).expect(not(heldMessagesRouted))
  run blockedApprovalInterruptionDoesNotContinueTest = working
    .then(replay([{ host: OWNER, kind: AttemptInterrupted({ attempt: 0, interruption: 1, eligible: false }) }]))
    .then(restart).then(recover(0)).expect(view.recoveries == [] and safety)
  run stoppedTurnDoesNotContinueAfterRestartTest = working
    .then(recordInterruption(0, true))
    .then(restart).then(recover(0)).expect(view.recoveries == [] and safety)
  run handoverStopsActiveGateAndSupersedesTest = claimed.then(accept(0, 2, 42))
    .then(start(1, 2, -1)).then(claim(1, 1, 42, false, true)).then(accept(1, 2, 42))
    .then(start(2, 0, -1)).then(requestHandover(4)).then(finishHandover(4, 3))
    .expect(view.lead == 3 and view.attempts[2].status == "lost" and oneLead and safety)
    .then(start(2, 3, 2)).expect(view.attempts.length() == 4 and view.attempts[3].ref == 2 and causesPointBackward and safety)
  run detectsCycleTest = base.then(commit(OWNER, [TaskEdited({ task: 0, deps: Set(1), parent: -1, gate: false })]))
    .expect(not(graphAcyclic))
  action blockedPair = working
    .then(plan([Edit({ task: 1, deps: Set(), parent: -1, gate: false, revision: 1 })]))
    .then(start(1, 2, -1)).then(block(0, Set(1), 1)).expect(safety)
  run detectsMutualBlocksTest = blockedPair
    .then(commit(OWNER, [AttemptBlocked({ attempt: 1, on: Set(0) })]))
    .expect(not(graphAcyclic) and not(blockTransitionsValid))
  run detectsBlockClosingEditTest = blockedPair
    .then(commit(OWNER, [TaskEdited({ task: 1, deps: Set(0), parent: -1, gate: false })]))
    .expect(not(graphAcyclic))
  run detectsForwardCauseTest = base.then(commit(OWNER, [AttemptStarted({ task: 0, session: 1, ref: 1, mergeBase: "" })]))
    .expect(not(causesPointBackward))
  run detectsPrematureGateTest = base.then(commit(OWNER, [GatePromoted(2)]))
    .expect(not(gatePromotedOnlyAfterAccepted))
  run detectsRepeatedGateTest = claimed.then(accept(0, 2, 42)).then(start(1, 2, -1))
    .then(claim(1, 1, 42, false, true)).then(accept(1, 2, 42))
    .then(commit(OWNER, [GatePromoted(2)])).expect(not(gatePromotedOnlyAfterAccepted))
  run detectsSessionReuseRaceTest = working
    .then(commit(OWNER, [AttemptStarted({ task: 1, session: 1, ref: -1, mergeBase: "" })]))
    .expect(not(oneActiveAttemptPerSession))
  run freshLeadQuestionRedeliveryTest = working.then(ask(0, 100)).then(deliver)
    .then(ask(0, 101)).then(deliver).expect(exactlyOnceDelivery)
  run detectsRepeatedNotificationTest = claimed.then(deliver)
    .then(commit(OWNER, [LeadNotified({ ids: Set(10), lead: 0, steered: false, audit: Set(), slots: Set() })]))
    .expect(not(exactlyOnceDelivery))
  run detectsEmptyDeliveryTest = claimed.then(deliver)
    .then(commit(OWNER, [LeadNotified({ ids: Set(), lead: 0, steered: true, audit: Set(), slots: Set() })]))
    .expect(not(auditNamesStalledGates))
  run detectsAuditWithoutStalledGateTest = claimed
    .then(commit(OWNER, [LeadNotified({ ids: Set(10), lead: 0, steered: false, audit: Set(2), slots: Set() })]))
    .expect(not(auditNamesStalledGates))
  run detectsFailedSettleWithoutKindTest = working
    .then(commit(OWNER, [AttemptSettled({ attempt: 0, outcome: "failed", stale: false, commanded: false, kind: "" }), NotificationQueued({ id: 10, kind: "settle" })]))
    .expect(not(failureKindValid))
  run detectsDroppedSettleNotificationTest = working
    .then(commit(OWNER, [AttemptClaimed({ attempt: 0, sha: 42, disposed: false })]))
    .expect(not(exactlyOnceDelivery))
  run detectsSettledAttemptMutationTest = claimed.then(accept(0, 2, 42))
    .then(commit(OWNER, [AttemptProgressed(0)])).expect(not(settledAttemptImmutable))
  run detectsRepeatedOutboxApplyTest = working
    .then(commit(OWNER, [OutboxApplied(0), OutboxApplied(0)]))
    .expect(not(outboxAppliedExactlyOnce))
  run detectsRepeatedRecoveryTest = working
    .then(commit(OWNER, [AttemptRecoveryContinued({ attempt: 0, interruption: 1 }), AttemptRecoveryContinued({ attempt: 0, interruption: 2 })]))
    .expect(not(recoveryAtMostOnce))
  run detectsRetiredSettlementOutcomeTest = working
    .then(commit(OWNER, [AttemptSettled({ attempt: 0, outcome: "settled_unverified", stale: false, commanded: false, kind: "" }), NotificationQueued({ id: 10, kind: "settle" })]))
    .expect(not(settlementOutcomesValid) and not(safety))
  run detectsStaleMechanicalSettleTest = working
    .then(commit(OWNER, [AttemptSettled({ attempt: 0, outcome: "lost", stale: true, commanded: false, kind: "" }), NotificationQueued({ id: 10, kind: "settle" })]))
    .expect(not(staleNeverSettlesWithoutCommand))
  run detectsOldLeadDeliveryTest = claimed.then(handover(3))
    .then(commit(OWNER, [LeadNotified({ ids: Set(10), lead: 0, steered: false, audit: Set(), slots: Set() })]))
    .expect(not(noOldLeadDelivery))
  run detectsCapacityViolationTest = init.then(request(0)).then(request(1)).then(request(2))
    .then(commit(OWNER, [ResourceLeased(0), ResourceLeased(1), ResourceLeased(2)]))
    .expect(not(resourceCapacity))
  run detectsMismatchedMergedHeadTest = claimed.then(commit(OWNER, [AttemptAccepted({ attempt: 0, sha: 43 })]))
    .expect(not(acceptanceMatchesClaim))
  run detectsForeignOwnerTest = working.then(replay([{ host: "worker-host", kind: LeadChanged({ to: 3, request: -1 }) }]))
    .expect(not(onlyOwnerCommits))
  run detectsFifoViolationTest = init.then(request(0)).then(request(1))
    .then(commit(OWNER, [ResourceLeased(1)])).expect(not(fifoGrantOrder))
  run inputBeforeSendBackBriefViolatesFirstTurnTest = claimed.then(reject(0, 2))
    .then(start(0, 1, 0))
    .then(replay([{ host: OWNER, kind: WorkerInputDelivered({ id: 77, session: 1 }) }, { host: OWNER, kind: FirstTurnStarted(1) }]))
    .expect(not(firstTurnValid))

  // --- Logbook (ADR 0119) ---
  run detectsWorkerNoteFromASettledAttemptTest = claimed.then(accept(0, 2, 42))
    .then(commit(OWNER, [LogbookNoted({ task: 0, attempt: 0, author: "worker" })]))
    .expect(not(notesValid) and not(safety))
  run detectsNoteFiledUnderAnEarlierAttemptTest = claimed.then(reject(0, 2)).then(start(0, 2, 0))
    .then(commit(OWNER, [LogbookNoted({ task: 0, attempt: 0, author: "lead" })]))
    .expect(not(notesValid))
  run detectsEntryFiledBehindALaterAttemptTest = claimed.then(reject(0, 2)).then(start(0, 2, 0)).then(note(0, 2))
    .then(commit(OWNER, [LogbookNoted({ task: 0, attempt: 0, author: "lead" })]))
    .expect(not(logbookSpansAttemptsInOrder))
  run detectsNoteOnAnUndeclaredTaskTest = init
    .then(commit(OWNER, [LogbookNoted({ task: 0, attempt: -1, author: "you" })])).expect(not(notesValid))

  // --- Inspection (ADR 0119) ---
  action inspected = working.then(claimMarked(0, 1, 42, false, true, false, true, false)).expect(safety)
  run detectsVerdictFromASupersededInspectionTest = inspected.then(reject(0, 3))
    .then(commit(OWNER, [InspectionRecorded({ inspection: 0, route: "lead" }), NotificationQueued({ id: 900, kind: "settle" })]))
    .expect(not(verdictsAreCurrent) and not(safety))
  run detectsAcceptWithoutTheGrantTest = inspected
    .then(commit(OWNER, [InspectionRecorded({ inspection: 0, route: "accepted" }), AttemptAccepted({ attempt: 0, sha: 42 })]))
    .expect(not(verdictRoutes))
  run detectsSendBackWithNoNextAttemptTest = inspected
    .then(commit(OWNER, [InspectionRecorded({ inspection: 0, route: "sent_back" }), AttemptRejected({ attempt: 0, reason: "fix" })]))
    .expect(not(verdictRoutes))
  run detectsHeldClaimAnnouncedToTheLeadTest = working
    .then(commit(OWNER, [AttemptClaimed({ attempt: 0, sha: 42, disposed: false }),
      InspectionStarted({ attempt: 0, sha: 42, accept: false }), NotificationQueued({ id: 10, kind: "settle" })]))
    .expect(not(heldClaimIsSilent))
  run detectsInspectionOfAnotherHeadTest = working
    .then(commit(OWNER, [AttemptClaimed({ attempt: 0, sha: 42, disposed: false }), InspectionStarted({ attempt: 0, sha: 43, accept: false })]))
    .expect(not(inspectionStartsWithItsClaim))
  run detectsLostInspectionThatNeverReachesTheLeadTest = inspected
    .then(commit(OWNER, [InspectionEnded({ inspection: 0, cause: "lost" })])).expect(not(verdictRoutes))

  // --- Navigator (ADR 0124) ---
  action navigated = base.then(attachNavigator(3)).expect(safety)
  action asked = navigated.then(start(0, 1, -1)).then(askUser(0, 1)).expect(safety)
  pure def forgedWatch(v: View, id: int, turns: Set[int]): List[EventKind] =
    pairedWatch({ ...watchKey(v, id), navigator: 3, turns: turns }, DIGEST_CEILING, -1)
  run detectsSecondNavigatorTest = navigated.then(commit(OWNER, [NavigatorAttached(2)]))
    .expect(not(navigatorAttachedOnce) and not(safety))
  run detectsNavigatorThatIsTheLeadTest = base.then(commit(OWNER, [NavigatorAttached(0)]))
    .expect(not(navigatorAttachedOnce) and not(navigatorIsNotLead))
  run detectsHandoverToTheNavigatorTest = navigated.then(commit(OWNER, [LeadChanged({ to: 3, request: -1 })]))
    .expect(not(navigatorIsNotLead) and not(safety))
  run detectsCompletionThatKeepsItsNavigatorTest = navigated.then(commit(OWNER, [ConstellationStateChanged("completed")]))
    .expect(not(navigatorReleasedAtTheEnd) and not(safety))
  run detectsReleaseOfAnOpenConstellationTest = navigated
    .then(commit(OWNER, [NavigatorReleased({ session: 3, reason: "completed", finalWatch: true })])).expect(not(navigatorReleasedAtTheEnd))
  run detectsReleaseOfAnotherSessionTest = navigated
    .then(commit(OWNER, [ConstellationStateChanged("completed"), NavigatorReleased({ session: 2, reason: "completed", finalWatch: true })]))
    .expect(not(navigatorReleasedAtTheEnd))
  run detectsReservedCanceledReasonTest = navigated
    .then(commit(OWNER, [ConstellationStateChanged("completed"), NavigatorReleased({ session: 3, reason: "canceled", finalWatch: false })]))
    .expect(not(navigatorReleasedAtTheEnd) and not(safety))
  run detectsSecondWatchTurnInOneWindowTest = navigated.then(leadTurnEnd(1)).then(leadTurnEnd(2))
    .then(commit(OWNER, forgedWatch(view, log.length(), Set(1)).concat(forgedWatch(view, log.length() + 1, Set(2))))).expect(not(watchTurnsValid) and not(safety))
  run detectsWatchTurnThatRepeatsALeadTurnTest = navigated.then(leadTurnEnd(1)).then(watchCeiling).then(leadTurnEnd(2))
    .then(commit(OWNER, forgedWatch(view, log.length(), Set(1, 2)))).expect(not(watchTurnsValid))
  run detectsWatchTurnWithNothingToWatchTest = navigated.then(commit(OWNER, forgedWatch(view, log.length(), Set())))
    .expect(not(watchTurnsValid))
  run detectsWatchTurnAfterReleaseTest = navigated.then(leadTurnEnd(1)).then(setState("completed")).then(watch)
    .then(commit(OWNER, forgedWatch(view, log.length(), Set(1)))).expect(not(watchTurnsValid) and not(safety))
  run detectsWatchThatStartedNoTurnTest = navigated.then(leadTurnEnd(1))
    .then(commit(OWNER, [NavigatorWatched({ navigator: 3, turns: Set(1), steered: false, watch: 8, at: DIGEST_CEILING, retry: -1, page: wholeWatch })])).expect(not(watchTurnsValid))
  run detectsSteerReceiptWithNoMatchingIntentTest = navigated.then(leadTurnEnd(1))
    .then(prepareWatchSteer(4, 9, DIGEST_CEILING))
    .then(commit(OWNER, [WatchSteerSettled({ key: { id: 5, navigator: 3, turn: 9, turns: Set(1) }, outcome: "accepted" })]))
    .expect(not(watchSteersValid))
  run detectsAnUnpairedWatchStartTest = navigated.then(messageNavigator)
    .then(commit(OWNER, [WatchTurnStarted({ key: watchKey(view, log.length()), commanded: false, clean: true })]))
    .expect(not(watchRecoveryValid))
  run detectsWatchRecoveryWithNewTurnIdTest = navigated.then(leadTurnEnd(1))
    .then(watchCeiling).then(restart).then(prepareWatchRecovery).then(daemonReady).then(leadTurnEnd(2))
    .then(commit(OWNER, forgedWatch(view, log.length(), Set(2)))).expect(not(watchRecoveryValid))
  run detectsRepeatedNotifyOfContinuedFinalWatchTest = navigated.then(setState("completed"))
    .then(watch).then(launchWatch).then(notifyFinalWatch).then(restart).then(prepareWatchRecovery).then(daemonReady).then(recoverWatch)
    .then(commit(OWNER, [FinalWatchNotified(view.lastWatch)])).expect(not(watchRecoveryValid))
  run detectsNavigatorAnswerAfterEscalationTest = asked.then(escalate(1, 3))
    .then(commit(OWNER, [QuestionAnswered({ id: 1, by: "navigator" })])).expect(not(questionAuthorityValid) and not(safety))
  run detectsNavigatorAnswerToALeadQuestionTest = navigated.then(start(0, 1, -1)).then(ask(0, 1))
    .then(commit(OWNER, [QuestionAnswered({ id: 1, by: "navigator" })])).expect(not(questionAuthorityValid))
  run detectsNavigatorAnswerWithoutANavigatorTest = working.then(askUser(0, 1))
    .then(commit(OWNER, [QuestionAnswered({ id: 1, by: "navigator" })])).expect(not(questionAuthorityValid))
  run detectsLeadAnswerToAUserQuestionTest = asked
    .then(commit(OWNER, [QuestionAnswered({ id: 1, by: "lead" })])).expect(not(questionAuthorityValid))
  run detectsQuestionRoutedToNoNavigatorTest = working
    .then(commit(OWNER, [NotificationQueued({ id: 1, kind: "navigator_question" })])).expect(not(questionAuthorityValid))
  run detectsEmptyWatchTurnAfterItsQuestionWasWatchedTest = asked.then(watch)
    .then(commit(OWNER, forgedWatch(view, log.length(), Set()))).expect(not(watchTurnsValid))
  run detectsSecondAnswerTest = asked.then(answer(1, 3))
    .then(commit(OWNER, [QuestionAnswered({ id: 1, by: "user" })])).expect(not(questionAuthorityValid))
  run detectsEscalationWithoutANavigatorTest = working.then(askUser(0, 1))
    .then(commit(OWNER, [QuestionEscalated(1)])).expect(not(questionAuthorityValid))
  run detectsEscalationOfALeadQuestionTest = navigated.then(start(0, 1, -1)).then(ask(0, 1))
    .then(commit(OWNER, [QuestionEscalated(1)])).expect(not(questionAuthorityValid))

  // --- Loops (ADR 0122) ---
  action loopDue = init.then(plan([
      Add({ task: 0, deps: Set(), parent: -1, gate: false }), Add({ task: 1, deps: Set(), parent: 0, gate: false }),
      MakeLoop({ task: 0, cap: 3, auto: false, command: true, bar: { severity: 1, atMost: 2 } }),
    ])).then(setState("running"))
    .then(start(1, 1, -1)).then(claim(0, 1, 42, false, true)).then(accept(0, 2, 42))
    .expect(checkDue(view, 0) and safety)
  // A run's exit read against a Round that gained an accepted fix Task while it ran.
  run detectsExitOnAStaleReadingTest = loopDue.then(startCheck(0, 7))
    .then(plan([Add({ task: 2, deps: Set(), parent: 0, gate: false })]))
    .then(start(2, 2, -1)).then(claim(1, 1, 43, false, true)).then(accept(1, 2, 43)).expect(safety)
    .then(commit(OWNER, [LoopChecked({ task: 0, round: 1, met: true, ran: true, runId: 0, basis: Set(0), tip: 7 }),
      LoopExited({ task: 0, round: 1 })]))
    .expect(not(loopExitsOnCurrentReading) and not(safety))
  run detectsExitOnAnotherHeadThanTheRunsTest = loopDue.then(startCheck(0, 7))
    .then(commit(OWNER, [LoopChecked({ task: 0, round: 1, met: true, ran: true, runId: 0, basis: Set(0), tip: 8 }),
      LoopExited({ task: 0, round: 1 })]))
    .expect(not(loopExitsOnCurrentReading))
  run detectsCommandExitWithNoRecordedRunTest = loopDue
    .then(commit(OWNER, [LoopChecked({ task: 0, round: 1, met: true, ran: true, runId: -1, basis: Set(0), tip: -1 }),
      LoopExited({ task: 0, round: 1 })]))
    .expect(not(loopExitsOnCurrentReading))
  // A restart that starts a second check without settling and naming the first.
  run detectsARunThatReplacesNothingTest = loopDue.then(startCheck(0, 7))
    .then(commit(OWNER, [LoopCheckStarted({ task: 0, round: 1, runId: 1, basis: Set(0), tip: 7, replaces: -1 })]))
    .expect(not(loopRunsValid) and not(safety))
  // An exit read from a run recorded with nothing spawned: no process ran to give an exit code.
  run detectsAReadingOfARunWithNoProcessTest = loopDue.then(recordRun(0, 7))
    .then(commit(OWNER, [LoopChecked({ task: 0, round: 1, met: true, ran: true, runId: 0, basis: Set(0), tip: 7 }),
      LoopExited({ task: 0, round: 1 })]))
    .expect(not(loopRunsValid) and not(loopExitsOnCurrentReading) and not(safety))
  // A process recorded for no recorded run: spawned before the run was.
  run detectsAProcessRecordedBeforeItsRunTest = loopDue
    .then(commit(OWNER, [LoopCheckSpawned({ task: 0, round: 1, runId: 0 })]))
    .expect(not(loopRunsValid) and not(safety))
  run detectsAProcessRecordedTwiceTest = loopDue.then(startCheck(0, 7))
    .then(commit(OWNER, [LoopCheckSpawned({ task: 0, round: 1, runId: 0 })]))
    .expect(not(loopRunsValid))
  // A settlement of no recorded run, and one that says nothing was spawned for a run with a process.
  run detectsASettlementOfNoRunTest = loopDue
    .then(commit(OWNER, [LoopCheckSettled({ task: 0, round: 1, runId: 0, outcome: "orphaned" })]))
    .expect(not(loopRunsValid) and not(safety))
  // A recheck taken beside a recorded run: a second command could start next to a live one.
  run detectsARecheckBesideARecordedRunTest = loopDue.then(startCheck(0, 7)).then(checkLoop(0, false, false))
    .expect(view.loops.get(0).status == "unchecked" and safety)
    .then(commit(OWNER, [LoopRecheckRequested({ task: 0, round: 1 })]))
    .expect(not(loopActionsValid) and not(safety))
  // A reading that names no run and clears one all the same: the record of a process is lost.
  run detectsARunDroppedWithoutASettlementTest = loopDue.then(startCheck(0, 7)).then(checkLoop(0, false, false))
    .then(commit(OWNER, [LoopRecheckRequested({ task: 0, round: 1 }),
      LoopCheckStarted({ task: 0, round: 1, runId: 1, basis: Set(0), tip: 7, replaces: -1 })]))
    .expect(not(loopRunsValid) and not(safety))
  run detectsAnUnspawnedSettlementOfASpawnedRunTest = loopDue.then(startCheck(0, 7))
    .then(commit(OWNER, [LoopCheckSettled({ task: 0, round: 1, runId: 0, outcome: "unspawned" })]))
    .expect(not(loopRunsValid))
}
