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

/** Each ENG-209 finding: the instance of the code before its fix, and the property it breaks. */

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
