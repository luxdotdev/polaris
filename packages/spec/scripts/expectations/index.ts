/** What `check.ts` expects of the simulations: the witnesses to reach and the findings to find. */

/** States the simulation must reach, or its checks prove little (see polaris.qnt). */

export const WITNESSES = [
  "witnessDropped",
  "witnessFeedFailed",
  "witnessResumedAfterDrop",
  "witnessDuplicateAnswered",
  "witnessRetryAfterCrash",
  "witnessAnswerRace",
  "witnessHarnessWithdrew",
  "witnessRestartWithdrew",
  "witnessContinued",
  "witnessLimited",
  "witnessRetried",
  "witnessBatchOfTwo",
  "witnessArchived",
  "witnessUnarchived",
  "witnessArchiveRefused",
  "witnessLateRequest",
];

/** The same for the `review` instance (Clients accepting Turns and recording Verdicts). */

export const REVIEW_WITNESSES = ["witnessAccepted", "witnessAcceptRefused", "witnessVerdict"];

/** The same for the `removal` instance (Clients removing the Workspace, ADR 0086). */

export const REMOVAL_WITNESSES = ["witnessRemoved", "witnessRemoveRefused", "witnessPurgedRefused"];

/** The same for the `stop` instance (Clients stopping Turns, ENG-1131). */

export const STOP_WITNESSES = [
  "witnessStopPending",
  "witnessStopConfirmed",
  "witnessStopExpired",
  "witnessStopStuck",
  "witnessStopForced",
  "witnessStuckEnded",
  "witnessServerLost",
  "witnessStopAgain",
  "witnessStopContinued",
];

/** The `current_constellations` instance, one entry per step that drives it (constellations.qnt). */

export const CONSTELLATION_WITNESSES: ReadonlyArray<{
  readonly step: string;
  readonly witnesses: ReadonlyArray<string>;
}> = [
  {
    step: "step",
    witnesses: [
      "witnessClaim",
      "witnessAccepted",
      "witnessGate",
      "witnessHandover",
      "witnessAudit",
      "witnessSlotAudit",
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
      "witnessNavigatorAnswer",
      "witnessEscalationAnswered",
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
      "witnessLoopRunSettledAfterEnd",
      "witnessLoopRunKeptUnchecked",
    ],
  },
];

/** Each ENG-209 finding: the instance of the code before its fix, and the property it breaks. */

/** The `unseen` instance (ADR 0140): Clients also mark sessions seen. */
export const UNSEEN_WITNESSES = [
  "witnessSeen",
  "witnessUnseenIdle",
  "witnessUnseenAgain",
  "witnessSeenNoop",
];

/** Mutants (not findings): the simulator must find each one's violation, or `safety` misses it. */
export const MUTANTS = [
  {
    main: "unseen_recommits_mutant",
    invariant: "seenOnlyClearsUnseen",
    what: "seeing a seen session commits again",
  },
];

export const FINDINGS = [
  { main: "finding1", invariant: "hostFeedCanProgress", what: "the host feed stalls on a gap" },
  { main: "finding2", invariant: "archivedIsClosed", what: "Archive leaves a Turn in flight" },
  { main: "finding3", invariant: "approvalsNeedATurn", what: "a late request is recorded" },
  {
    main: "finding4",
    invariant: "acceptedNeverInFlight",
    what: "Continue reopens an accepted Turn",
  },
  {
    main: "finding5",
    invariant: "feedsFailVisibly",
    what: "an upstream defect leaves the feed silent",
  },
];
