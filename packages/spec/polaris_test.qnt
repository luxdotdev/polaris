// -*- mode: Bluespec; -*-
/**
 * Scenario tests for polaris.qnt (`quint test`). Each run is one interleaving
 * written out by hand; `safety` must hold after every step of it.
 */
module polaris_test {
  import quota_ownership.* from "./quota-ownership"
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = true,
    USAGE_LIMITS = true,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = true,
    FEED_DEFECT = "fails",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1", "r2", "memory"),
    REQUEST_SESSION = Map("r1" -> "s1", "r2" -> "s1", "memory" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 20,
    MAX_CRASHES = 2,
  ).* from "./polaris"

  pure val r1 = Respond({ session: "s1", req: "r1" })

  /** A Turn in s1 with its Harness running. */
  action turnRunning =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))

  pure val sessionFeed = ("mac", "s1")
  val canReplayReadiness = feeds.get(sessionFeed).synchronized

  action synchronizedFeed =
    turnRunning
      .then(subscribe("mac", "s1")).then(readCut("mac", "s1"))
      .then(deliver("mac", "s1")).then(deliver("mac", "s1"))
      .expect(canReplayReadiness and safety)

  run idleFeedLosesReadinessNotTranscriptTest =
    synchronizedFeed
      .then(feedGoesIdle("mac", "s1"))
      .expect(not(canReplayReadiness) and feeds.get(sessionFeed).seen == [1, 2] and safety)
      .then(subscribe("mac", "s1")).then(readCut("mac", "s1"))
      .expect(not(canReplayReadiness) and subs.get(sessionFeed).after == 2 and safety)
      .then(deliver("mac", "s1"))
      .expect(canReplayReadiness and safety)

  run restartedFeedWaitsForFreshReadinessTest =
    synchronizedFeed
      .then(crash)
      .expect(not(canReplayReadiness) and feeds.get(sessionFeed).seen == [1, 2] and safety)
      .then(restart)
      .then(subscribe("mac", "s1")).then(readCut("mac", "s1"))
      .then(deliver("mac", "s1")).then(deliver("mac", "s1"))
      .expect(not(canReplayReadiness) and feeds.get(sessionFeed).seen == [1, 2, 3, 4] and safety)
      .then(deliver("mac", "s1"))
      .expect(canReplayReadiness and safety)

  run queuedUserInputAfterAutonomousEndTest =
    turnRunning
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch).then(publishBatch)
      .then(harnessReports("s1", HTurnStarted))
      .then(commitBatch).then(publishBatch)
      .then(clientSends("mac", "k2", SendTurn("s1")))
      .then(commitBatch).then(publishBatch)
      .expect(answers.get("k2") == [Ok(0)] and safety)
      .then(clientSends("mac", "k3", SendTurn("s1")))
      .then(commitBatch).then(publishBatch)
      .expect(answers.get("k3") == [Ok(0)] and safety)
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch).then(publishBatch)
      .then(harnessReports("s1", HUserTurnStarted))
      .then(commitBatch).then(publishBatch)
      .expect(viewOf(log, "s1").turns == 3 and not(viewOf(log, "s1").autonomous) and safety)
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch).then(publishBatch)
      .then(harnessReports("s1", HUserTurnStarted))
      .then(commitBatch).then(publishBatch)
      .expect(viewOf(log, "s1").turns == 4 and not(viewOf(log, "s1").autonomous) and safety)

  run deferredInputRefusalAfterArchiveTest =
    turnRunning
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch).then(publishBatch)
      .then(clientSends("mac", "k2", Archive("s1")))
      .then(commitBatch).then(publishBatch)
      .then(reactorRuns("s1"))
      // The refused prompt and its Error are durable items on the original Turn.
      .then(harnessReports("s1", HInputRefused))
      .then(commitBatch).then(publishBatch)
      .then(harnessReports("s1", HInputRefused))
      .then(commitBatch).then(publishBatch)
      .expect(viewOf(log, "s1").state == "archived" and viewOf(log, "s1").turns == 1 and safety)

  run deferredInputRefusalAfterFailureTest =
    turnRunning
      .then(harnessReports("s1", HTurnFailed))
      .then(commitBatch).then(publishBatch)
      .then(harnessReports("s1", HInputRefused))
      .then(commitBatch).then(publishBatch)
      .then(harnessReports("s1", HInputRefused))
      .then(commitBatch).then(publishBatch)
      .expect(viewOf(log, "s1").state == "failed" and viewOf(log, "s1").turns == 1 and safety)

  run steerRefusalKeepsWorkingTurnTest =
    turnRunning
      .then(harnessReports("s1", HInputRefused))
      .then(commitBatch).then(publishBatch)
      .then(harnessReports("s1", HInputRefused))
      .then(commitBatch).then(publishBatch)
      .expect(viewOf(log, "s1").state == "working" and viewOf(log, "s1").turns == 1 and safety)
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch).then(publishBatch)
      .expect(viewOf(log, "s1").state == "idle" and safety)

  /** …that asked for approval r1: seq 3 ApprovalRequested, seq 4 Needs You. */
  action waitingOnApproval =
    turnRunning
      .then(harnessReports("s1", HRequest("r1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(viewOf(log, "s1").state == "needs-you" and safety)

  // `memory` abstracts a Daemon-owned question; `mac` abstracts live enrolled owner authority.
  pure val memoryDecision = Respond({ session: "s1", req: "memory" })

  action waitingOnMemory = turnRunning
    .then(harnessReports("s1", HRequest("memory")))
    .then(commitBatch).then(publishBatch)

  run memoryApprovalRequiresEnrolledOwnerTest = waitingOnMemory
    .then(clientSends("phone", "k2", memoryDecision))
    .then(commitBatch).then(publishBatch)
    .expect(answers.get("k2") == [Rejected] and viewOf(log, "s1").pending == Set("memory"))
    .then(clientSends("mac", "k3", memoryDecision))
    .then(commitBatch).then(publishBatch)
    .expect(viewOf(log, "s1").pending == Set() and safety)

  run stopWinsBeforeMemoryApprovalOpensTest = turnRunning
    .then(clientSends("mac", "k2", Interrupt("s1")))
    .then(harnessReports("s1", HRequest("memory")))
    .then(commitBatch).then(publishBatch)
    .expect(viewOf(log, "s1").pending == Set() and viewOf(log, "s1").stopAsked and safety)

  run stopWinsBeforeMemoryApprovalTest = waitingOnMemory
    .then(clientSends("mac", "k2", Interrupt("s1")))
    .then(commitBatch).then(publishBatch)
    .then(clientSends("mac", "k3", memoryDecision))
    .then(commitBatch).then(publishBatch)
    .expect(answers.get("k3") == [Rejected] and viewOf(log, "s1").stopAsked)
    .then(harnessReports("s1", HExpire("memory")))
    .then(commitBatch).then(publishBatch)
    .expect(viewOf(log, "s1").pending == Set() and safety)

  run groupCommitDecidesInOrderTest =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(clientSends("phone", "k2", SendTurn("s1")))
      .then(clientRetries("k1"))
      .then(commitBatch)
      .then(publishBatch)
      // One batch: k1 wins, k2 is decided against k1's events, the retry is answered from the batch.
      .expect(all {
        answers.get("k1") == [Ok(2), Dup(2)],
        answers.get("k2") == [Rejected],
        log.length() == 2,
        safety,
      })

  run retryAfterCrashIsAnsweredFromTheReceiptTest =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      // Committed, then the Daemon dies before anyone hears of it.
      .then(crash)
      .then(restart)
      .expect(all {
        answers.get("k1") == [],
        viewOf(log, "s1") == {
          turn: "interrupted",
          owner: Standalone,
          autonomous: false,
          state: "needs-you",
          pending: Set(),
          requested: [],
          turns: 1,
          archivedSinceTurn: false,
          accepted: 0,
          removed: false,
          stopAsked: false,
          stuck: false,
          // Recovery ended the Turn, so it is Unseen too (ADR 0140).
          unseen: true,
        },
        harness == Set(),
        safety,
      })
      .then(clientRetries("k1"))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all { answers.get("k1") == [Dup(2)], log.length() == 4, reactor == Set(), safety })
      // Nothing continued on its own; the user does.
      .then(clientSends("mac", "k2", Continue("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))
      .expect(all { answers.get("k2") == [Ok(6)], harness == Set("s1"), witnessContinued, safety })

  /** Retry only after a Failed Turn: a new Turn, and a restart leaves Failed alone. */
  run retrySendsAFailedTurnAgainTest =
    waitingOnApproval
      .then(clientSends("mac", "k2", Retry("s1")))
      .then(harnessReports("s1", HTurnFailed))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        answers.get("k2") == [Rejected],
        log[4].kind == ApprovalWithdrawn({ req: "r1", by: "harness" }),
        log[5].kind == TurnEnded("failed"),
        log[6].kind == StateChanged("failed"),
        safety,
      })
      .then(crash)
      .then(restart)
      .expect(all { log.length() == 7, viewOf(log, "s1").state == "failed", safety })
      .then(clientSends("phone", "k3", Retry("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))
      .expect(all {
        answers.get("k3") == [Ok(9)],
        viewOf(log, "s1").turns == 2,
        viewOf(log, "s1").state == "working",
        harness == Set("s1"),
        witnessRetried,
        safety,
      })

  /** A limit hold survives restart; the reset timer dispatches the same Continue as a Client (ADR 0130). */
  run aUsageLimitWaitsForContinueTest =
    waitingOnApproval
      .then(harnessReports("s1", HTurnLimited))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        log[4].kind == ApprovalWithdrawn({ req: "r1", by: "harness" }),
        log[5].kind == TurnEnded("interrupted"),
        log[6].kind == StateChanged("limited"),
        safety,
      })
      .then(crash)
      .then(restart)
      .expect(all { log.length() == 7, viewOf(log, "s1").state == "limited", safety })
      .then(clientSends("mac", "k2", Retry("s1")))
      .then(clientSends("phone", "k3", Continue("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))
      .expect(all {
        answers.get("k2") == [Rejected],
        answers.get("k3") == [Ok(9)],
        viewOf(log, "s1").turns == 1,
        viewOf(log, "s1").state == "working",
        harness == Set("s1"),
        witnessLimitContinued,
        safety,
      })

  run aStopWinsTheQuotaRaceTest =
    waitingOnApproval
      .then(clientSends("mac", "k2", Interrupt("s1")))
      .then(commitBatch).then(publishBatch)
      .then(harnessReports("s1", HTurnLimited))
      .then(commitBatch).then(publishBatch)
      .expect(all {
        viewOf(log, "s1").turn == "interrupted",
        viewOf(log, "s1").state == "idle",
        viewOf(log, "s1").stopAsked,
        not(witnessLimited),
        safety,
      })

  run twoDevicesAnswerAtOnceTest =
    waitingOnApproval
      .then(clientSends("mac", "k2", r1))
      .then(clientSends("phone", "k3", r1))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        answers.get("k2") == [Ok(6)],
        answers.get("k3") == [Rejected],
        log[4].kind == ApprovalResolved({ req: "r1", by: "mac" }),
        viewOf(log, "s1").state == "working",
        witnessAnswerRace,
        safety,
      })

  run harnessWithdrawalBeforeTheAnswerTest =
    waitingOnApproval
      .then(harnessReports("s1", HWithdraw("r1")))
      .then(clientSends("phone", "k2", r1))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        log[4].kind == ApprovalWithdrawn({ req: "r1", by: "harness" }),
        answers.get("k2") == [Rejected],
        safety,
      })

  run secretRequestTimeoutTest =
    waitingOnApproval
      .then(harnessReports("s1", HExpire("r1")))
      .then(clientSends("phone", "k2", r1))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        log[4].kind == ApprovalWithdrawn({ req: "r1", by: "daemon" }),
        // The timeout closed the last request of a Turn in flight: back to work.
        viewOf(log, "s1").state == "working",
        answers.get("k2") == [Rejected],
        safety,
      })

  run answerBeforeTheHarnessWithdrawalTest =
    waitingOnApproval
      .then(clientSends("phone", "k2", r1))
      .then(harnessReports("s1", HWithdraw("r1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        log[4].kind == ApprovalResolved({ req: "r1", by: "phone" }),
        // The withdrawal found nothing pending and recorded nothing.
        log.length() == 6,
        answers.get("k2") == [Ok(6)],
        safety,
      })

  run restartWithdrawsAndInterruptsTest =
    waitingOnApproval
      .then(crash)
      .then(restart)
      .expect(all {
        log[4].kind == TurnEnded("interrupted"),
        log[5].kind == ApprovalWithdrawn({ req: "r1", by: "daemon" }),
        log[6].kind == StateChanged("needs-you"),
        harness == Set(),
        safety,
      })
      // A late answer from a Client that had not heard is rejected.
      .then(clientSends("phone", "k2", r1))
      .then(commitBatch)
      .then(publishBatch)
      .expect(answers.get("k2") == [Rejected] and safety)

  run slowSubscriberIsDroppedAndResumesWithoutGapsTest =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(subscribe("phone", "s1"))
      .then(readCut("phone", "s1"))
      .then(reactorRuns("s1"))
      .then(3.reps(_ => harnessReports("s1", HItem).then(commitBatch).then(publishBatch)))
      .expect(all { subs.get(("phone", "s1")).dropped, witnessDropped, safety })
      // Snapshot, Synchronized, then the two buffered events; the stream then ends.
      .then(4.reps(_ => deliver("phone", "s1")))
      .then(streamEnds("phone", "s1"))
      .then(subscribe("phone", "s1"))
      .then(readCut("phone", "s1"))
      // Replays (4, 5], then Synchronized.
      .expect(witnessResumedAfterDrop and safety)
      .then(2.reps(_ => deliver("phone", "s1")))
      .expect(all {
        feeds.get(("phone", "s1")).seen == streamSeqs(log, "s1"),
        safety,
      })

  run hostFeedSkipsSessionOnlyEventsTest =
    init
      .then(subscribe("mac", HOST))
      .then(readCut("mac", HOST))
      .then(2.reps(_ => deliver("mac", HOST)))
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(2.reps(_ => deliver("mac", HOST)))
      .then(reactorRuns("s1"))
      .then(harnessReports("s1", HItem))
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch)
      .then(publishBatch)
      .then(2.reps(_ => deliver("mac", HOST)))
      // Without the gap check the host feed sees 1, 2, 4, 5: seq 3 is an ItemCompleted.
      .expect(feeds.get(("mac", HOST)).seen == [1, 2, 4, 5] and hostFeedCanProgress and safety)

  /** ENG-492: a defect on a stream's upstream fails the feed visibly; it never resubscribes. */
  run upstreamDefectFailsTheFeedTest =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(subscribe("phone", "s1"))
      .then(readCut("phone", "s1"))
      .then(2.reps(_ => deliver("phone", "s1")))
      .then(upstreamDefect("phone", "s1"))
      .expect(all {
        feeds.get(("phone", "s1")).failed,
        subs.get(("phone", "s1")).phase == "closed",
        feedsFailVisibly,
        safety,
      })
      .expect(not(canSubscribe("phone", "s1")))
      .then(crash)
      .then(restart)
      .expect(not(canSubscribe("phone", "s1")))
      // The device's other feeds carry on.
      .then(subscribe("phone", "s2"))
      .expect(subs.get(("phone", "s2")).phase == "registered" and safety)

  /**
   * ENG-1479: an interrupted upstream is a disconnect; the feed waits for the next connection
   * epoch, then resumes from its last sequence. Its other streams on that connection end too.
   */
  run upstreamInterruptedResumesTheFeedTest =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(subscribe("phone", "s1"))
      .then(readCut("phone", "s1"))
      .then(2.reps(_ => deliver("phone", "s1")))
      .then(subscribe("phone", "s2"))
      .then(upstreamInterrupted("phone", "s1"))
      .expect(all {
        not(feeds.get(("phone", "s1")).failed),
        feeds.get(("phone", "s1")).minEpoch == 2,
        // Not on the connection that closed: it waits for the reconnect.
        not(canSubscribe("phone", "s1")),
        // The close ended the device's other stream on that connection too.
        subs.get(("phone", "s2")).phase == "closed",
        feeds.get(("phone", "s2")).minEpoch == 2,
        safety,
      })
      .then(reconnect("phone"))
      .then(subscribe("phone", "s1"))
      .expect(all {
        subs.get(("phone", "s1")).after == feeds.get(("phone", "s1")).last,
        subs.get(("phone", "s1")).epoch == 2,
        safety,
      })

  /**
   * ENG-1479: after its cache overflows, the feed asks for a fresh Snapshot, and keeps asking
   * until one lands, however often the reopened stream is interrupted before it.
   */
  run overflowKeepsAskingForASnapshotTest =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(subscribe("phone", "s1"))
      .then(readCut("phone", "s1"))
      .then(2.reps(_ => deliver("phone", "s1")))
      .then(cacheOverflows("phone", "s1"))
      .expect(not(feeds.get(("phone", "s1")).base) and feeds.get(("phone", "s1")).last != NONE)
      .then(subscribe("phone", "s1"))
      .expect(subs.get(("phone", "s1")).after == NONE and safety)
      .then(readCut("phone", "s1"))
      .then(upstreamInterrupted("phone", "s1"))
      .then(reconnect("phone"))
      .then(subscribe("phone", "s1"))
      .expect(subs.get(("phone", "s1")).after == NONE and feedsResumeFromABase and safety)
      .then(readCut("phone", "s1"))
      .expect(subs.get(("phone", "s1")).pre.head() == Snap(log.length()))
      .then(deliver("phone", "s1"))
      .expect(all {
        feeds.get(("phone", "s1")).base,
        feeds.get(("phone", "s1")).seen == streamSeqs(log, "s1"),
        safety,
      })

  /** ENG-1479: a restarted failed feed starts empty, so it reopens with a Snapshot, not a replay. */
  run failedFeedRestartsEmptyTest =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(subscribe("phone", "s1"))
      .then(readCut("phone", "s1"))
      .then(2.reps(_ => deliver("phone", "s1")))
      .then(upstreamDefect("phone", "s1"))
      .then(feedRestarts("phone", "s1"))
      .expect(feeds.get(("phone", "s1")) == emptyFeed)
      .then(subscribe("phone", "s1"))
      .then(readCut("phone", "s1"))
      .expect(subs.get(("phone", "s1")).pre.head() == Snap(log.length()) and safety)
      .then(deliver("phone", "s1"))
      .expect(feeds.get(("phone", "s1")).seen == streamSeqs(log, "s1") and feedsFailVisibly and safety)

  /** Finding 2: Archive waits for the Turn in flight (and its request) to end. */
  run archiveIsRefusedWithATurnInFlightTest =
    waitingOnApproval
      .then(clientSends("mac", "k2", Archive("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all { answers.get("k2") == [Rejected], viewOf(log, "s1").state == "needs-you", safety })
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch)
      .then(publishBatch)
      .then(clientSends("mac", "k3", Archive("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))
      .expect(all {
        answers.get("k3") == [Ok(8)],
        viewOf(log, "s1").state == "archived",
        viewOf(log, "s1").pending == Set(),
        // Archive stopped the Harness.
        harness == Set(),
        safety,
      })
      // A Turn is refused until Unarchive; a restart leaves the session Archived.
      .then(clientSends("mac", "k4", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(crash)
      .then(restart)
      .expect(all { answers.get("k4") == [Rejected], viewOf(log, "s1").state == "archived", log.length() == 8, safety })

  run unarchiveThenANewTurnTest =
    turnRunning
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch)
      .then(publishBatch)
      .then(clientSends("mac", "k2", Archive("s1")))
      .then(clientSends("phone", "k3", Unarchive("s1")))
      .then(clientSends("mac", "k4", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))
      .expect(all {
        answers.get("k2") == [Ok(5)],
        answers.get("k3") == [Ok(6)],
        answers.get("k4") == [Ok(8)],
        viewOf(log, "s1").state == "working",
        harness == Set("s1"),
        safety,
      })

  /** Finding 3: a request the Harness sends after its Turn ended is not recorded. */
  run lateRequestIsIgnoredTest =
    turnRunning
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch)
      .then(publishBatch)
      .then(harnessReports("s1", HRequest("r1")))
      .expect(witnessLateRequest)
      // Decided: nothing to record, so nothing to publish.
      .then(commitBatch)
      .expect(all { log.length() == 4, toPublish == [], viewOf(log, "s1").state == "idle", safety })
      .then(clientSends("mac", "k2", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(answers.get("k2") == [Ok(6)] and safety)

  /** …and one reported during the Turn but decided after a later Turn started is not either. */
  run requestForAnEarlierTurnIsIgnoredTest =
    turnRunning
      // In one batch: Turn 1 ends, a Client starts Turn 2, then Turn 1's request is decided.
      .then(harnessReports("s1", HTurnEnded))
      .then(clientSends("mac", "k2", SendTurn("s1")))
      .then(harnessReports("s1", HRequest("r1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        answers.get("k2") == [Ok(6)],
        log.length() == 6,
        viewOf(log, "s1").turn == "working",
        viewOf(log, "s1").pending == Set(),
        safety,
      })
      // A request reported during a Turn and decided before it ends is recorded, and the end withdraws it.
      .then(harnessReports("s1", HRequest("r2")))
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        log[6].kind == ApprovalRequested("r2"),
        log[8].kind == ApprovalWithdrawn({ req: "r2", by: "harness" }),
        viewOf(log, "s1").pending == Set(),
        safety,
      })

  /** s1's first Turn completed and its Harness running. */
  action turnCompleted =
    turnRunning
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch)
      .then(publishBatch)

  /** Unseen (ADR 0140): a Turn ending leaves the session Unseen until any Client sees it. */
  run unseenUntilSeenTest =
    turnCompleted
      .expect(all { viewOf(log, "s1").unseen, witnessUnseenIdle, not(viewOf(log, "s2").unseen), safety })
      .then(clientSends("phone", "k2", MarkSeen("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        answers.get("k2") == [Ok(log.length())],
        log[log.length() - 1].kind == SeenChanged,
        witnessSeen,
        // Every Client hears it on the host stream, and the Session State is untouched.
        inStream(log[log.length() - 1], HOST),
        viewOf(log, "s1").state == "idle",
        not(viewOf(log, "s1").unseen),
        safety,
      })
      // Seen on one device is seen everywhere: the other's mark commits nothing.
      .then(clientSends("mac", "k3", MarkSeen("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all { answers.get("k3") == [Ok(0)], witnessSeenNoop, safety })
      .then(crash)
      .then(restart)
      .expect(all { not(viewOf(log, "s1").unseen), safety })
      .then(clientSends("mac", "k4", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))
      .expect(not(viewOf(log, "s1").unseen))
      .then(harnessReports("s1", HTurnFailed))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all { viewOf(log, "s1").unseen, witnessUnseenAgain, safety })

  /** A session no Turn has ended in is not Unseen: seeing it is accepted and commits nothing. */
  run seeingANewSessionCommitsNothingTest =
    init
      .then(clientSends("mac", "k1", MarkSeen("s2")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all { answers.get("k1") == [Ok(0)], log.length() == 0, safety })

  run acceptTurnsTest =
    turnRunning
      // Not while the Turn is in flight.
      .then(clientSends("mac", "k2", AcceptTurns({ session: "s1", through: 1 })))
      .then(commitBatch)
      .then(publishBatch)
      .expect(answers.get("k2") == [Rejected])
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch)
      .then(publishBatch)
      // A Turn that doesn't exist yet is refused; the one that does is accepted, once.
      .then(clientSends("mac", "k3", AcceptTurns({ session: "s1", through: 2 })))
      .then(clientSends("phone", "k4", AcceptTurns({ session: "s1", through: 1 })))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        answers.get("k3") == [Rejected],
        answers.get("k4") == [Ok(log.length())],
        viewOf(log, "s1").accepted == 1,
        log[log.length() - 1].kind == TurnsAccepted(1),
        safety,
      })

  run acceptingMovesForwardTest =
    turnCompleted
      .then(clientSends("mac", "k2", AcceptTurns({ session: "s1", through: 1 })))
      .then(clientSends("mac", "k3", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch)
      .then(publishBatch)
      .then(clientSends("phone", "k4", AcceptTurns({ session: "s1", through: 2 })))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        viewOf(log, "s1").accepted == 2,
        log.indices().filter(i => match log[i].kind { | TurnsAccepted(_) => true | _ => false }).size() == 2,
        acceptedOnlyForward,
        safety,
      })

  run verdictsStayOffTheHostStreamTest =
    turnCompleted
      .then(clientSends("mac", "k2", RecordVerdict))
      .then(commitBatch)
      .then(publishBatch)
      .then(subscribe("phone", HOST))
      .then(readCut("phone", HOST))
      .then(deliver("phone", HOST))
      .expect(all {
        log[log.length() - 1].kind == ReviewRecorded,
        streamSeqs(log, HOST).select(x => x == log.length()).length() == 0,
        streamSeqs(log, "s1").select(x => x == log.length()).length() == 0,
        safety,
      })

  run acceptedInterruptedTurnIsNotContinuedTest =
    turnRunning
      .then(crash)
      .then(restart)
      .expect(viewOf(log, "s1").turn == "interrupted")
      .then(clientSends("mac", "k2", AcceptTurns({ session: "s1", through: 1 })))
      .then(commitBatch)
      .then(publishBatch)
      .then(clientSends("mac", "k3", Continue("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all { answers.get("k3") == [Rejected], acceptedNeverInFlight, safety })
  run promptDuringAutonomousTurnSteersTest =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch)
      .then(publishBatch)
      .then(harnessReports("s1", HTurnStarted))
      .then(commitBatch)
      .then(publishBatch)
      .then(clientSends("mac", "k2", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all { answers.get("k2") == [Ok(0)], viewOf(log, "s1").turns == 2, viewOf(log, "s1").state == "working", safety })

  run backgroundReportStartsFreshTurnTest =
    turnRunning
      .then(harnessReports("s1", HTurnEnded)).then(commitBatch).then(publishBatch)
      .then(harnessReports("s1", HTurnStarted)).then(commitBatch).then(publishBatch)
      .expect(viewOf(log, "s1").turns == 2 and viewOf(log, "s1").state == "working" and safety)
      .then(harnessReports("s1", HTurnEnded)).then(commitBatch).then(publishBatch)
      .expect(viewOf(log, "s1").state == "idle" and safety)

  run aNativeBackgroundReportStartsFromLimitedTest =
    turnRunning
      .then(harnessReports("s1", HTurnLimited)).then(commitBatch).then(publishBatch)
      .then(harnessReports("s1", HTurnStarted)).then(commitBatch).then(publishBatch)
      .expect(viewOf(log, "s1").turns == 2 and viewOf(log, "s1").state == "working" and safety)

  /** Fold the original TurnStarted stamp as if replaying a worker or legacy log. */
  pure def heldView(owner: OwnerStamp): SessionView = viewOf([
    { seq: 1, session: "s1", cmd: "k1", kind: TurnStarted({ continued: false, owner: owner }) },
    { seq: 2, session: "s1", cmd: "", kind: TurnEnded("interrupted") },
    { seq: 3, session: "s1", cmd: "", kind: StateChanged("limited") },
  ], "s1")

  run aHeldAttemptNeedsItsOwnLivePinTest = init.expect(all {
    nativeStartEvents(heldView(AttemptStamp(1)), 2, Pinned(2)) == [],
    nativeStartEvents(heldView(AttemptStamp(1)), 2, NoAssignment) == [],
    nativeStartEvents(heldView(AttemptStamp(1)), 2, Pinned(1)) ==
      [TurnStarted({ continued: false, owner: AttemptStamp(1) }), StateChanged("working")],
  })
  run aNewAssignmentRequiresTheReportingHarnessPinTest = init.expect(all {
    nativeStartEvents(heldView(Standalone), 2, capacityAtCommit(NoAssignment, Unavailable)) == [],
    nativeStartEvents(heldView(Standalone), 2, capacityAtCommit(NoAssignment, Pinned(2))) == [],
    nativeStartEvents(heldView(Standalone), 2, capacityAtCommit(Pinned(1), Pinned(2))) == [],
    nativeStartEvents(heldView(Standalone), 2, capacityAtCommit(Pinned(2), Pinned(2))) ==
      [TurnStarted({ continued: false, owner: AttemptStamp(2) }), StateChanged("working")],
  })
  run aLegacyTurnStaysUnstampedOnManualContinueTest = init.expect(all {
    nativeStartEvents(heldView(MissingStamp), 2, NoAssignment) == [],
    decideClient(heldView(MissingStamp), Continue("s1"), "mac") ==
      Accept([TurnStarted({ continued: true, owner: MissingStamp }), StateChanged("working")]),
  })

  /** ENG-1131: Stop is recorded once, and the Harness that ends the Turn leaves the session Idle. */
  run aStopIsRecordedAndConfirmedTest =
    turnRunning
      .then(clientSends("mac", "k2", Interrupt("s1")))
      .then(clientSends("phone", "k3", Interrupt("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        log[2] == { seq: 3, session: "s1", cmd: "k2", kind: InterruptRequested },
        answers.get("k2") == [Ok(3)],
        // The second Stop of the same Turn is accepted and records nothing.
        answers.get("k3") == [Ok(0)],
        log.length() == 3,
        witnessStopPending,
        witnessStopAgain,
        safety,
      })
      .then(harnessReports("s1", HTurnInterrupted))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        log[3].kind == TurnEnded("interrupted"),
        log[4].kind == StateChanged("idle"),
        viewOf(log, "s1").stopAsked,
        harness == Set("s1"),
        witnessStopConfirmed,
        safety,
      })
      // Nothing is in flight to stop any more.
      .then(clientSends("mac", "k4", Interrupt("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(answers.get("k4") == [Rejected] and safety)

  run anItemNeedsAnExistingTurnTest =
    turnRunning.then(harnessReportsFor("s1", HItem, 2)).fail()

  run aDetachedHarnessCannotReportAnItemTest =
    turnRunning
      .then(clientSends("mac", "k2", Interrupt("s1")))
      .then(commitBatch).then(publishBatch)
      .then(harnessReports("s1", HStopExpired))
      .then(commitBatch).then(publishBatch)
      .then(reactorRuns("s1"))
      .then(harnessReportsFor("s1", HItem, 1)).fail()

  run unattendedStopDuringFirstOpenTest =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch).then(publishBatch)
      .then(clientSends("mac", "k2", Interrupt("s1")))
      .then(commitBatch).then(publishBatch)
      .expect(reactor.contains("s1") and not(harness.contains("s1")) and safety)
      .then(harnessReports("s1", HStopUnattended))
      .then(commitBatch).then(publishBatch)
      .then(reactorRuns("s1"))
      .expect(all {
        viewOf(log, "s1").turns == 1,
        viewOf(log, "s1").turn == "interrupted",
        viewOf(log, "s1").state == "dormant",
        not(harness.contains("s1")),
        safety,
      })

  run unattendedStopKeepsAttachedHarnessTest =
    turnRunning
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch).then(publishBatch)
      .then(clientSends("mac", "k2", SendTurn("s1")))
      .then(commitBatch).then(publishBatch)
      .then(clientSends("mac", "k3", Interrupt("s1")))
      .then(commitBatch).then(publishBatch)
      .then(harnessReports("s1", HRequest("r1")))
      .then(commitBatch).then(publishBatch)
      .then(harnessReports("s1", HStopUnattendedAttached))
      .then(commitBatch).then(publishBatch)
      .then(reactorRuns("s1"))
      .expect(all {
        viewOf(log, "s1").turns == 2,
        viewOf(log, "s1").turn == "interrupted",
        viewOf(log, "s1").state == "idle",
        log.indices().exists(i => log[i].kind == ApprovalWithdrawn({ req: "r1", by: "daemon" })),
        harness.contains("s1"),
        safety,
      })

  /** ENG-1252: a pending start reactor and a Stop that cancels its reconnect. */
  action unattendedStopPending =
    turnRunning
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch).then(publishBatch)
      .then(clientSends("mac", "k2", SendTurn("s1")))
      .then(commitBatch).then(publishBatch)
      .then(clientSends("mac", "k3", Interrupt("s1")))
      .then(commitBatch).then(publishBatch)
      .expect(reactor.contains("s1") and harness.contains("s1") and safety)
      .then(harnessReports("s1", HStopUnattended))

  run unattendedStopSerializesStartTest =
    unattendedStopPending.then(reactorRuns("s1")).fail()

  run unattendedStopLeavesNoHarnessTest =
    unattendedStopPending
      .then(commitBatch).then(publishBatch)
      .then(reactorRuns("s1"))
      .expect(all {
        viewOf(log, "s1").turns == 2,
        viewOf(log, "s1").turn == "interrupted",
        viewOf(log, "s1").state == "dormant",
        not(harness.contains("s1")),
        safety,
      })
      .then(harnessReports("s1", HUserTurnStarted)).fail()

  /**
   * ENG-1131: a Harness that never ends the Turn. The grace runs out, the Daemon withdraws
   * what is pending, ends the Turn Interrupted, goes Dormant and closes the Harness; Continue
   * then reopens the Turn on a fresh Harness with the request cleared.
   */
  run anUnconfirmedStopClosesTheHarnessTest =
    waitingOnApproval
      .then(clientSends("mac", "k2", Interrupt("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(harnessReports("s1", HStopExpired))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        log[5].kind == ApprovalWithdrawn({ req: "r1", by: "daemon" }),
        log[6].kind == TurnEnded("interrupted"),
        log[7].kind == StateChanged("dormant"),
        reactor == Set("s1"),
        witnessStopExpired,
        safety,
      })
      .then(reactorRuns("s1"))
      .expect(harness == Set() and safety)
      .then(clientSends("mac", "k3", Continue("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))
      .expect(all {
        answers.get("k3") == [Ok(10)],
        viewOf(log, "s1").turn == "working",
        not(viewOf(log, "s1").stopAsked),
        viewOf(log, "s1").turns == 1,
        harness == Set("s1"),
        witnessStopContinued,
        safety,
      })

  /**
   * ENG-1131: a Harness on a server that closing wouldn't stop. The grace runs out and the Turn
   * stays in flight with its approval and its Harness, so no new Turn starts; a forced Stop
   * restarts the server, and only then the Turn ends Interrupted and the session goes Dormant.
   */
  run aStopThatDidntStopBlocksUntilForcedTest =
    waitingOnApproval
      .then(clientSends("mac", "k2", Interrupt("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(harnessReports("s1", HStopStuck))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        log[5] == { seq: 6, session: "s1", cmd: "", kind: InterruptUnconfirmed },
        log.length() == 6,
        viewOf(log, "s1").turn == "working",
        viewOf(log, "s1").state == "needs-you",
        viewOf(log, "s1").pending == Set("r1"),
        harness == Set("s1"),
        reactor == Set(),
        witnessStopStuck,
        safety,
      })
      .then(clientSends("phone", "k3", SendTurn("s1")))
      .then(clientSends("mac", "k4", ForceStop("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        answers.get("k3") == [Rejected],
        answers.get("k4") == [Ok(0)],
        log.length() == 6,
        safety,
      })
      .then(harnessReports("s1", HStopForced))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        log[6].kind == ApprovalWithdrawn({ req: "r1", by: "daemon" }),
        log[7].kind == TurnEnded("interrupted"),
        log[8].kind == StateChanged("dormant"),
        reactor == Set("s1"),
        witnessStopForced,
        not(witnessStopExpired),
        safety,
      })
      .then(reactorRuns("s1"))
      .expect(harness == Set() and safety)

  /**
   * ENG-1685: a Stop that names its Turn. The phone still shows Turn 1 when the Mac has started
   * Turn 2: its Stop of Turn 1 is refused and Turn 2 goes on; a Stop naming Turn 2 is recorded.
   */
  run aStopNamingAnotherTurnIsRefusedTest =
    turnRunning
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch)
      .then(publishBatch)
      .then(clientSends("mac", "k2", SendTurn("s1")))
      .then(clientSends("phone", "k3", InterruptTurn({ session: "s1", turn: 1 })))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        answers.get("k3") == [Rejected],
        viewOf(log, "s1").turn == "working",
        viewOf(log, "s1").turns == 2,
        not(viewOf(log, "s1").stopAsked),
        safety,
      })
      .then(clientSends("phone", "k4", InterruptTurn({ session: "s1", turn: 2 })))
      .then(commitBatch)
      .then(publishBatch)
      .expect(viewOf(log, "s1").stopAsked and log[log.length() - 1].kind == InterruptRequested and safety)

  /**
   * ENG-1181: a forced Stop whose restart fails. The command was already acknowledged, so the
   * Daemon records an Error item on the Turn, which stays in flight until a restart works.
   */
  run aForcedStopThatCantRestartSaysSoOnTheTurnTest =
    waitingOnApproval
      .then(clientSends("mac", "k2", Interrupt("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(harnessReports("s1", HStopStuck))
      .then(commitBatch)
      .then(publishBatch)
      .then(clientSends("mac", "k3", ForceStop("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(harnessReports("s1", HStopForceFailed))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        answers.get("k3") == [Ok(0)],
        log[6] == { seq: 7, session: "s1", cmd: "", kind: ItemCompleted(1) },
        log.length() == 7,
        viewOf(log, "s1").turn == "working",
        viewOf(log, "s1").stuck,
        viewOf(log, "s1").state == "needs-you",
        viewOf(log, "s1").pending == Set("r1"),
        harness == Set("s1"),
        reactor == Set(),
        safety,
      })
      .then(harnessReports("s1", HStopForced))
      .then(commitBatch)
      .then(publishBatch)
      .expect(viewOf(log, "s1").turn == "interrupted" and viewOf(log, "s1").state == "dormant" and safety)

  /**
   * ENG-1131: the session beside a forced Stop loses its Harness with the server. Its Turn is
   * Interrupted by the recovery rule, so it Needs You: no Turn ends unnoticed, none continues.
   */
  run aForcedStopInterruptsTheSessionBesideItTest =
    turnRunning
      .then(clientSends("mac", "k2", SendTurn("s2")))
      .then(clientSends("mac", "k3", Interrupt("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s2"))
      .then(harnessReports("s1", HStopStuck))
      .then(commitBatch)
      .then(publishBatch)
      .then(clientSends("mac", "k4", ForceStop("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(harnessReports("s1", HStopForced))
      .then(harnessReports("s2", HServerLost))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        viewOf(log, "s1").turn == "interrupted",
        viewOf(log, "s1").state == "dormant",
        viewOf(log, "s2").turn == "interrupted",
        viewOf(log, "s2").state == "needs-you",
        witnessServerLost,
        safety,
      })

  /**
   * ENG-1172: a Harness that crashes while Idle fails no Turn. The completed one keeps its status
   * and gains the Notice, the session is Dormant, and the next message runs as usual.
   */
  run aCrashWhileIdleLeavesTheSessionDormantTest =
    turnRunning
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch)
      .then(publishBatch)
      .then(harnessReports("s1", HCrashed))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        viewOf(log, "s1").turn == "completed",
        viewOf(log, "s1").state == "dormant",
        harness == Set(),
        witnessIdleCrash,
        safety,
      })
      .then(clientSends("mac", "k2", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))
      .expect(viewOf(log, "s1").turns == 2 and viewOf(log, "s1").state == "working" and safety)

  /** ENG-1172: a crash with a Turn in flight still fails the Turn and the session. */
  run aCrashWithATurnInFlightFailsItTest =
    turnRunning
      .then(harnessReports("s1", HCrashed))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        viewOf(log, "s1").turn == "failed",
        viewOf(log, "s1").state == "failed",
        harness == Set(),
        safety,
      })

  /** ENG-1131: force is refused before a Stop and inside its grace; the grace is taken once. */
  run forceIsOnlyForATurnThatDidntStopTest =
    turnRunning
      .then(clientSends("mac", "k2", ForceStop("s1")))
      .then(clientSends("mac", "k3", Interrupt("s1")))
      .then(clientSends("phone", "k4", ForceStop("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        answers.get("k2") == [Rejected],
        answers.get("k4") == [Rejected],
        log.length() == 3,
        safety,
      })
      // Both outcomes of one grace reported: the first decides, the second finds it taken.
      .then(harnessReports("s1", HStopStuck))
      .then(harnessReports("s1", HStopExpired))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        log.length() == 4,
        log[3].kind == InterruptUnconfirmed,
        viewOf(log, "s1").turn == "working",
        reactor == Set(),
        safety,
      })
      // The work was only slow to stop: the Harness ending the Turn frees the session.
      .then(harnessReports("s1", HTurnInterrupted))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        viewOf(log, "s1").turn == "interrupted",
        viewOf(log, "s1").state == "idle",
        harness == Set("s1"),
        witnessStuckEnded,
        safety,
      })

  /** ENG-1131: the grace of a Turn that ended meanwhile ends nothing, and stops no Harness. */
  run aLateExpiryIsIgnoredTest =
    turnRunning
      .then(clientSends("mac", "k2", Interrupt("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(harnessReports("s1", HStopExpired))
      .then(harnessReports("s1", HTurnInterrupted))
      .then(commitBatch)
      .then(publishBatch)
      // Decided in order: the expiry wins, the Harness's own end finds no Turn in flight.
      .expect(all { log.length() == 5, log[4].kind == StateChanged("dormant"), safety })
      .then(reactorRuns("s1"))
      .then(clientSends("mac", "k3", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))
      .then(clientSends("mac", "k4", Interrupt("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all { viewOf(log, "s1").turns == 2, viewOf(log, "s1").stopAsked, safety })
      .then(harnessReports("s1", HTurnInterrupted))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        viewOf(log, "s1").state == "idle",
        harness == Set("s1"),
        reactor == Set(),
        safety,
      })

  /** ADR 0086: a Workspace with a session that isn't Archived is not removed. */
  run removalWaitsForEverySessionTest =
    init
      .then(clientSends("mac", "k1", Archive("s1")))
      .then(clientSends("mac", "k2", RemoveWorkspace))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        answers.get("k1") == [Ok(1)],
        answers.get("k2") == [Rejected],
        not(viewOf(log, "s2").removed),
        witnessRemoveRefused,
        safety,
      })

  /**
   * ADR 0086: removal purges every session; the log keeps their events, nothing reaches
   * them again (Unarchive is NotFound), and a restart recovers nothing for them.
   */
  run removalPurgesAndIsFinalTest =
    init
      .then(clientSends("mac", "k1", Archive("s1")))
      .then(clientSends("mac", "k2", Archive("s2")))
      .then(clientSends("phone", "k3", RemoveWorkspace))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        answers.get("k3") == [Ok(3)],
        log[2] == { seq: 3, session: HOST, cmd: "k3", kind: WorkspaceRemoved },
        SESSIONS.forall(s => viewOf(log, s).removed),
        witnessRemoved,
        safety,
      })
      .then(clientSends("mac", "k4", Unarchive("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(crash)
      .then(restart)
      .expect(all { answers.get("k4") == [Rejected], log.length() == 3, witnessPurgedRefused, safety })
}

/** Finding 1: the host feed with the gap check `HostConnection` used before the fix. */
module polaris_finding1_test {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = true,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = true,
    USAGE_LIMITS = true,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1", "r2"),
    REQUEST_SESSION = Map("r1" -> "s1", "r2" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).* from "./polaris"

  run hostFeedGetsStuckOnASessionOnlyEventTest =
    init
      .then(subscribe("mac", HOST))
      .then(readCut("mac", HOST))
      .then(2.reps(_ => deliver("mac", HOST)))
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(2.reps(_ => deliver("mac", HOST)))
      .then(reactorRuns("s1"))
      .then(harnessReports("s1", HItem))
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch)
      .then(publishBatch)
      // seq 4 after 2: a gap, so the feed reopens from 2…
      .then(deliver("mac", HOST))
      .expect(subs.get(("mac", HOST)).phase == "closed" and feeds.get(("mac", HOST)).last == 2)
      // …the replay of (2, 5] starts at 4 again, and so on forever.
      .then(subscribe("mac", HOST))
      .then(readCut("mac", HOST))
      .then(deliver("mac", HOST))
      .expect(all {
        subs.get(("mac", HOST)).phase == "closed",
        feeds.get(("mac", HOST)).last == 2,
        not(hostFeedCanProgress),
        feedsAreCommittedPrefixes,
      })
}

/** The ENG-1479 mutant: the fresh-Snapshot request after an overflow lasted one open. */
module polaris_feed_fresh_once_test {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "freshOnce",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1", "r2"),
    REQUEST_SESSION = Map("r1" -> "s1", "r2" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).* from "./polaris"

  run overflowThenInterruptResumesWithNoBaseTest =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(subscribe("phone", "s1"))
      .then(readCut("phone", "s1"))
      .then(2.reps(_ => deliver("phone", "s1")))
      .then(cacheOverflows("phone", "s1"))
      .then(subscribe("phone", "s1"))
      .expect(subs.get(("phone", "s1")).after == NONE)
      .then(readCut("phone", "s1"))
      .then(upstreamInterrupted("phone", "s1"))
      .then(reconnect("phone"))
      .then(subscribe("phone", "s1"))
      // The request was spent on the interrupted open: this one resumes from a cursor, no base.
      .expect(all {
        subs.get(("phone", "s1")).after == feeds.get(("phone", "s1")).last,
        not(feeds.get(("phone", "s1")).base),
        not(feedsResumeFromABase),
        feedsAreCommittedPrefixes,
      })
}

/** Finding 5 (ENG-492): an upstream defect ended the pump and left the feed open and silent. */
module polaris_finding5_test {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = true,
    USAGE_LIMITS = true,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "freezes",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1", "r2"),
    REQUEST_SESSION = Map("r1" -> "s1", "r2" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).* from "./polaris"

  run upstreamDefectFreezesTheFeedTest =
    init
      .then(subscribe("phone", "s1"))
      .then(readCut("phone", "s1"))
      .then(upstreamDefect("phone", "s1"))
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      // Nothing more reaches the feed, and it neither fails nor reopens.
      .expect(all {
        subs.get(("phone", "s1")).phase == "frozen",
        not(canSubscribe("phone", "s1")),
        not(feeds.get(("phone", "s1")).failed),
        not(feedsFailVisibly),
        feedsAreCommittedPrefixes,
      })
}

/** Finding 2: Archive accepted with a Turn in flight, as In Terminal and Starting did. */
module polaris_finding2_test {
  import quota_ownership.* from "./quota-ownership"
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = true,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = true,
    USAGE_LIMITS = true,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1", "r2"),
    REQUEST_SESSION = Map("r1" -> "s1", "r2" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).* from "./polaris"

  run archiveMidTurnLeavesItOpenTest =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))
      .then(harnessReports("s1", HRequest("r1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(clientSends("mac", "k2", Archive("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        viewOf(log, "s1") == {
          turn: "working",
          owner: Standalone,
          autonomous: false,
          state: "archived",
          pending: Set("r1"),
          requested: ["r1"],
          turns: 1,
          archivedSinceTurn: true,
          accepted: 0,
          removed: false,
          stopAsked: false,
          stuck: false,
          unseen: false,
        },
        not(archivedIsClosed),
      })
}

/** Finding 3: late approval requests recorded. */
module polaris_finding3_test {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = true,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = true,
    USAGE_LIMITS = true,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1", "r2"),
    REQUEST_SESSION = Map("r1" -> "s1", "r2" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).* from "./polaris"

  run lateRequestLeavesWorkingWithNoTurnTest =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(reactorRuns("s1"))
      .then(harnessReports("s1", HTurnEnded))
      .then(commitBatch)
      .then(publishBatch)
      .then(harnessReports("s1", HRequest("r1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(viewOf(log, "s1").state == "needs-you" and not(approvalsNeedATurn))
      // Answering it moves the session Working with no Turn…
      .then(clientSends("mac", "k2", Respond({ session: "s1", req: "r1" })))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all {
        viewOf(log, "s1").state == "working",
        viewOf(log, "s1").turn == "completed",
        not(workingHasATurn),
      })
      // …and a new Turn is refused.
      .then(clientSends("mac", "k3", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(answers.get("k3") == [Rejected])
}

/** Finding 4: Continue reopened an accepted Interrupted Turn. */
module polaris_finding4_test {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = true,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = true,
    USAGE_LIMITS = true,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1", "r2"),
    REQUEST_SESSION = Map("r1" -> "s1", "r2" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).* from "./polaris"

  run continueReopensAnAcceptedTurnTest =
    init
      .then(clientSends("mac", "k1", SendTurn("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .then(crash)
      .then(restart)
      .then(clientSends("mac", "k2", AcceptTurns({ session: "s1", through: 1 })))
      .then(commitBatch)
      .then(publishBatch)
      .then(clientSends("mac", "k3", Continue("s1")))
      .then(commitBatch)
      .then(publishBatch)
      .expect(all { viewOf(log, "s1").turn == "working", not(acceptedNeverInFlight) })


}

/** The `unseen_recommits_mutant`: seeing a seen session commits again, which `safety` refuses. */
module polaris_unseen_recommits_test {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = true,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "recommits",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1"],
    CMD_IDS = Set("k1"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 1,
  ).* from "./polaris"

  run seenTwiceTest =
    init
      .then(clientSends("mac", "k1", MarkSeen("s1")))
      .then(commitBatch)
      .expect(all { log[0].kind == SeenChanged, not(seenOnlyClearsUnseen) })
}
