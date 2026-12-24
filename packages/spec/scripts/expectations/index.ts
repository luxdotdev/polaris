/** What `check.ts` expects of the simulations: the witnesses to reach and the findings to find. */

/** States the simulation must reach, or its checks prove little (see polaris.qnt). */

export const WITNESSES = [
  "witnessDropped",
  "witnessFeedFailed",
  "witnessDuplicateAnswered",
  "witnessRetryAfterCrash",
  "witnessHarnessWithdrew",
  "witnessRestartWithdrew",
  "witnessLimited",
  "witnessBatchOfTwo",
  "witnessArchived",
  "witnessUnarchived",
  "witnessArchiveRefused",
  "witnessLateRequest",
];

/**
 * `current` under `feedStep` (ENG-1479): caches overflowing and connections closing. Resumes from
 * a cursor are rare under `step` once a close ends every stream on the connection.
 */
export const FEED_WITNESSES = [
  "witnessOverflowResumed",
  "witnessReconnected",
  "witnessResumedAfterDrop",
];

/** The same for the `review` instance (Clients accepting Turns and recording Verdicts). */

export const REVIEW_WITNESSES = ["witnessAccepted", "witnessAcceptRefused", "witnessVerdict"];

/** The same for the `removal` instance (Clients removing the Workspace, ADR 0086). */

export const REMOVAL_WITNESSES = ["witnessRemoveRefused"];

/** The same for the `stop` instance (Clients stopping Turns, ENG-1131). */

export const STOP_WITNESSES = ["witnessStopPending", "witnessServerLost"];

/** The same for the `current` instance with Harnesses that crash (ENG-1172). */

export const CRASH_WITNESSES = ["witnessIdleCrash"];

/** The `current_constellations` instance, one entry per step that drives it (constellations.qnt). */

export const CONSTELLATION_WITNESSES: ReadonlyArray<{
  readonly step: string;
  readonly witnesses: ReadonlyArray<string>;
}> = [
  {
    step: "step",
    witnesses: [
      "witnessGate",
      "witnessHandover",
      "witnessAudit",
      "witnessRelay",
      "witnessLease",
      "witnessNote",
    ],
  },
  // Inspection has its own step too: `step` did not reach a verdict in 3000 traces (ENG-1014).
  {
    step: "inspectionStep",
    witnesses: ["witnessInspection", "witnessInspectorAccept", "witnessInspectorSendBack"],
  },
  // `step` has too many options to reach a steered delivery in 3000 traces.
  { step: "deliveryStep", witnesses: ["witnessDelivery", "witnessSteeredDelivery"] },
  // `step` reached recovery in 1 of 3000 traces; its own step keeps it covered (ENG-352).
  { step: "recoveryStep", witnesses: ["witnessRecovery"] },
  // A held message needs a settled Attempt, a message, a retry and a delivery in a row (ENG-1145).
  { step: "heldStep", witnesses: ["witnessHeldDelivered"] },
  // Leases need a nudge, a Stopped notice and a quiet Host in a row (ENG-1015).
  { step: "leaseStep", witnesses: ["witnessLeaseLost"] },
  // A Navigator's Watch Turns, answers and release need it attached first (ADR 0124).
  {
    step: "navigatorStep",
    witnesses: [
      "witnessNavigator",
      "witnessWatch",
      "witnessCatchUp",
      "witnessQuestionWake",
      "witnessNavigatorReleased",
    ],
  },
  // A Loop needs a parent, a complete Round and a check in a row (ENG-1089).
  {
    step: "loopStep",
    witnesses: [
      "witnessLoopRound",
      "witnessLoopExited",
      "witnessLoopChecksExit",
      "witnessLoopCapped",
      "witnessLoopUnchecked",
      "witnessLoopEnded",
      "witnessLoopRaised",
      "witnessLoopHandedUp",
      "witnessFixTask",
      "witnessLoopRunReplaced",
      "witnessLoopRunStale",
      "witnessLoopRunUnspawned",
    ],
  },
  // Only a count Loop tightens; in `loopStep` it would crowd out the command runs (ENG-1255).
  { step: "tightenStep", witnesses: ["witnessLoopTightened", "witnessLoopRound"] },
];

/** The `unseen` instance (ADR 0140): Clients also mark sessions seen. */
export const UNSEEN_WITNESSES = ["witnessSeen", "witnessUnseenIdle", "witnessSeenNoop"];

/** Mutants (not findings): the simulator must find each one's violation, or `safety` misses it. */
export const MUTANTS: ReadonlyArray<{
  readonly main: string;
  readonly invariant: string;
  readonly what: string;
  readonly step?: string;
}> = [
  {
    main: "unseen_recommits_mutant",
    invariant: "seenOnlyClearsUnseen",
    what: "seeing a seen session commits again",
  },
  {
    main: "late_item_reopens_turn_mutant",
    invariant: "itemsPreserveSession",
    what: "a late item reopens its ended Turn",
  },
  {
    main: "feed_fresh_once_mutant",
    invariant: "feedsResumeFromABase",
    what: "a feed resumes from a cursor with no Snapshot after an overflow",
    step: "feedStep",
  },
  {
    main: "subscriber_skips_mutant",
    invariant: "feedsAreCommittedPrefixes",
    what: "a full subscriber queue skips events without ending the stream",
  },
  {
    main: "no_batch_receipts_mutant",
    invariant: "retriesApplyOnce",
    what: "two copies of a command in the same batch are both decided",
  },
  {
    main: "no_restart_withdrawal_mutant",
    invariant: "restartWithdrawsApprovals",
    what: "an approval remains pending after restart",
  },
  {
    main: "answer_without_pending_mutant",
    invariant: "approvalsCloseOnce",
    what: "an answer resolves a request that is not pending",
  },
  {
    main: "no_feed_dedupe_mutant",
    invariant: "feedsAreCommittedPrefixes",
    what: "events covered by the stream cut are delivered and applied again",
  },
];

/** Simulator findings; finding4 is proved by continueReopensAnAcceptedTurnTest instead. */
export const FINDINGS = [
  { main: "finding1", invariant: "hostFeedCanProgress", what: "the host feed stalls on a gap" },
  { main: "finding2", invariant: "archivedIsClosed", what: "Archive leaves a Turn in flight" },
  { main: "finding3", invariant: "approvalsNeedATurn", what: "a late request is recorded" },
  {
    main: "finding5",
    invariant: "feedsFailVisibly",
    what: "an upstream defect leaves the feed silent",
  },
];
