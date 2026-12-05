/** The witnesses `check.ts` asks each simulation to reach. */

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
      "witnessDelivery",
      "witnessSteeredDelivery",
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
  // `step` reached recovery in 1 of 3000 traces; its own step keeps it covered (ENG-352).
  { step: "recoveryStep", witnesses: ["witnessRecovery"] },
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
