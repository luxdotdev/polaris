import { Effect, Schema } from "effect";
import { Actor } from "../extensions.ts";
import type { SessionState } from "../domain.ts";
import { HarnessKind } from "../harnesses.ts";
import { HostId, SessionId, Timestamp, TurnId, VulnerabilityId, WorkspaceId } from "../ids.ts";
import {
  ModelId,
  optionalArray,
  optionalNullable,
  ReasoningEffort,
  ServiceTier,
} from "../models.ts";
import { WorkerLiveness } from "./liveness.ts";
import { Severity } from "../review.ts";

export const ConstellationId = Schema.String.pipe(Schema.brand("ConstellationId"));

export type ConstellationId = typeof ConstellationId.Type;

export const TaskId = Schema.NonEmptyString.pipe(Schema.brand("TaskId"));

/**
 * What a new Task id may contain: it names worktree and branch path components (ENG-741).
 * Checked when a Task is declared, not on TaskId, so logs with older ids still decode.
 */
export const taskIdPattern = /^[A-Za-z0-9_-]+$/;

export type TaskId = typeof TaskId.Type;

export const AttemptId = Schema.String.pipe(Schema.brand("AttemptId"));

export type AttemptId = typeof AttemptId.Type;

/** The question namespace for the Lead, which has no worker Attempt. */
export const LEAD_QUESTION_ATTEMPT_ID = AttemptId.make("@lead");

export const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export type Revision = typeof Revision.Type;

export const ConstellationState = Schema.Literals([
  "planning",
  "running",
  "paused",
  "completed",
  "archived",
]);

export type ConstellationState = typeof ConstellationState.Type;

export const AttemptState = Schema.Literals([
  "working",
  "blocked",
  "review",
  "accepted",
  "rejected",
  "lost",
  "failed",
]);

export type AttemptState = typeof AttemptState.Type;

export const TaskState = Schema.Literals([
  "waiting",
  "ready",
  "working",
  "blocked",
  "review",
  "done",
  "canceled",
  "lost",
  "failed",
]);

export type TaskState = typeof TaskState.Type;

export const EvidenceTier = Schema.Literals(["verified", "reported", "asserted"]);

export type EvidenceTier = typeof EvidenceTier.Type;

/** Why a mechanical settle happened; `implementation` is never inferred from a Harness failure. */
export const FailureKind = Schema.Literals(["capacity", "transport", "harness", "implementation"]);

export type FailureKind = typeof FailureKind.Type;

/** What a stall audit found: `key` is stable for one stalled state, so one audit is noted once. */
export class StallAudit extends Schema.Class<StallAudit>("ConstellationStallAudit")({
  key: Schema.NonEmptyString,
  /** Working Attempts with no active Turn and no queued input. */
  working: Schema.Array(TaskId),
  /** Promoted Gates with no active Attempt. */
  gates: Schema.Array(TaskId),
  /** The Lead has no active Turn while Claims, ready Tasks or Gates wait on it. */
  lead: Schema.Boolean,
  /**
   * Working Attempts newly stalled: holding a worker slot with no first Turn past the grace
   * period (`workerPhase`). Each is named once; absent from an older Daemon.
   */
  slots: Schema.optionalKey(Schema.Array(AttemptId)),
}) {}

export const Area = Schema.Array(Schema.NonEmptyString);

export type Area = typeof Area.Type;

export class ConstellationFinding extends Schema.Class<ConstellationFinding>(
  "ConstellationFinding"
)({
  code: Schema.NonEmptyString,
  message: Schema.NonEmptyString,
  fix: Schema.NonEmptyString,
}) {}

export class HarnessSelection extends Schema.Class<HarnessSelection>("HarnessSelection")({
  harness: Schema.optionalKey(HarnessKind),
  model: Schema.optionalKey(ModelId),
  effort: Schema.optionalKey(ReasoningEffort),
  /** Codex's service tier (`priority` is fast mode); a Harness without tiers ignores it (ENG-475). */
  serviceTier: Schema.optionalKey(Schema.NullOr(ServiceTier)),
  /** Daybreak on the worker's session (ADR 0147); absent is off, and only Codex takes it. */
  daybreak: Schema.optionalKey(Schema.Boolean),
}) {}

/**
 * Marks a Task for Inspection (ADR 0119): each Claim on it is read by an Inspector before the
 * Lead hears of it. `accept` grants the Inspector Accept for this Task.
 */
export const TaskInspection = Schema.Struct({ accept: Schema.optionalKey(Schema.Boolean) });

export type TaskInspection = typeof TaskInspection.Type;

/** A Round's number in its Loop, from 1. */
export const RoundNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export type RoundNumber = typeof RoundNumber.Type;

/** What a count exit condition counts. Open Vulnerabilities are the Workspace's (ADR 0123). */
export const CountSource = Schema.TaggedUnion({
  OpenVulnerabilities: { severity: Severity },
});

export type CountSource = typeof CountSource.Type;

/**
 * A Loop's exit condition (ADR 0122): a check the Daemon runs itself after each Round, never a
 * judgement. `Command` must exit 0 in the Loop's checkout; `Count` must be at most `atMost`;
 * `Checks` needs every check on the Round's Claims to pass, and at least one check.
 */
export const ExitCondition = Schema.TaggedUnion({
  Command: { command: Schema.NonEmptyString },
  Count: { of: CountSource, atMost: Revision },
  Checks: {},
});

export type ExitCondition = typeof ExitCondition.Type;

/** A Loop's exit condition and Round cap; the Lead or the user may raise the cap later. */
export const LoopDefinition = Schema.Struct({
  until: ExitCondition,
  cap: RoundNumber,
}).annotate({
  description:
    "Makes this parent a Loop: each round gives its children new Attempts until the Daemon finds until holds after the round, or cap rounds ran. until is { _tag: Command, command } (must exit 0), { _tag: Count, of: { _tag: OpenVulnerabilities, severity }, atMost }, or { _tag: Checks } (every check on the round's Claims passes). Tasks added under a started Loop are that round's fix Tasks.",
});

export type LoopDefinition = typeof LoopDefinition.Type;

/** The most Lead dismissals one count reading lists, and the longest note it carries. */
export const LEAD_DISMISSED_MAX = 50;

export const LEAD_DISMISSED_NOTE_MAX = 500;

/** The second party to a pre-existing label: another session in the same Round, or the Lead. */
export const LabelParty = Schema.Literals(["session", "lead"]);

export type LabelParty = typeof LabelParty.Type;

/** What the Daemon read when it checked an exit condition; whether it held is `LoopRound.met`. */
export const LoopReading = Schema.TaggedUnion({
  /**
   * `command` is the exact text the Daemon ran. `exitCode` null: it did not run or did not
   * finish, and `summary` says why.
   */
  Command: {
    command: Schema.String,
    exitCode: Schema.NullOr(Schema.Int),
    summary: Schema.String,
    /** The count the output reported ("12 errors"), when it named one. */
    count: optionalNullable(Revision),
  },
  /** `count` null: the Daemon could not count, and `summary` says why. */
  Count: {
    count: Schema.NullOr(Revision),
    breakdown: optionalArray(Schema.Struct({ severity: Severity, count: Revision })),
    /**
     * Open Lows and open pre-existing records, for the exit report. `agreedBy`: who agreed with
     * the label, null while it counts; absent on a Low, and on readings from before ENG-1806.
     */
    remaining: optionalArray(
      Schema.Struct({
        id: VulnerabilityId,
        severity: Severity,
        preExisting: Schema.Boolean,
        agreedBy: Schema.optionalKey(Schema.NullOr(LabelParty)),
      })
    ),
    remainingTotal: Schema.optionalKey(Revision),
    /**
     * Records of this Loop its Lead dismissed (ADR 0146), for the exit report: a Lead's
     * dismissal lowers its own count. Highest Severity first, then standing ones, then newest,
     * at most `LEAD_DISMISSED_MAX`, each `note` cut to `LEAD_DISMISSED_NOTE_MAX`;
     * `leadDismissedTotal` counts them all, `leadDismissedBySeverity` how many at each Severity.
     * `reopened`: the user reopened it, so it counts again. `by`: another Constellation whose
     * Lead made it, for a record of this Loop's library (V-412); absent when this one's Lead did.
     */
    leadDismissed: optionalArray(
      Schema.Struct({
        id: VulnerabilityId,
        severity: Severity,
        reason: Schema.String,
        note: Schema.String.check(Schema.isMaxLength(LEAD_DISMISSED_NOTE_MAX)),
        reopened: Schema.Boolean,
        by: Schema.optionalKey(ConstellationId),
      })
    ).check(Schema.isMaxLength(LEAD_DISMISSED_MAX)),
    leadDismissedTotal: Schema.optionalKey(Revision),
    /** Absent on readings from before V-398: a list cut there names no Severity for the rest. */
    leadDismissedBySeverity: Schema.optionalKey(
      Schema.Array(Schema.Struct({ severity: Severity, count: Revision }))
    ),
    summary: optionalNullable(Schema.String),
  },
  /** `failed` names each failed check as "Task: label". */
  Checks: { claims: Revision, checks: Revision, failed: Schema.Array(Schema.String) },
});

export type LoopReading = typeof LoopReading.Type;

/**
 * What a reading is of: the Round's accepted Attempts and its check's commit, when known.
 * A reading of a stale Round never decides the Loop.
 */
export const LoopBasis = Schema.Struct({
  attempts: Schema.Array(AttemptId),
  /** A Command's checkout head or a Count's accepted review commit; null when neither applies. */
  head: Schema.NullOr(Schema.String),
  /** A Count's other accepted changes: inside the Loop, in any Round, and under its dependencies. */
  acceptedChanges: Schema.optionalKey(
    Schema.Array(Schema.Struct({ base: Schema.String, head: Schema.String }))
  ),
});

export type LoopBasis = typeof LoopBasis.Type;

/**
 * A command check's process as a restarted Daemon can find it again (ADR 0122). It is signalled
 * only while `pid` still has this start time on this boot: any other process is someone else's.
 */
export const LoopCheckProcess = Schema.Struct({
  pid: Schema.Int,
  /** The process group the command leads; its pid on POSIX. */
  pgid: Schema.Int,
  /** The process's start time, which tells a reused pid apart. */
  started: Schema.NonEmptyString,
  /** The Host's boot the process started in: after another, its pid and group are not its own. */
  boot: Schema.NonEmptyString,
});

export type LoopCheckProcess = typeof LoopCheckProcess.Type;

/**
 * A command check the Daemon runs (ADR 0122). The run is recorded first, with no process
 * (`LoopCheckStarted`); its process is recorded before the command runs (`LoopCheckSpawned`).
 */
export const LoopCheckRun = Schema.Struct({
  id: Schema.NonEmptyString,
  basis: LoopBasis,
  /** Null until the process is recorded: nothing of this run has run yet. */
  process: Schema.NullOr(LoopCheckProcess),
});

export type LoopCheckRun = typeof LoopCheckRun.Type;

/**
 * How a run ended that nothing read: its process was found and killed (`ended`), was gone or
 * no longer its own, so nothing was signalled (`orphaned`), or never existed (`unspawned`).
 */
export const LoopCheckSettlement = Schema.Literals(["ended", "orphaned", "unspawned"]);

export type LoopCheckSettlement = typeof LoopCheckSettlement.Type;

/** One Round of a Loop: when it ran and what the exit condition read after it. */
export class LoopRound extends Schema.Class<LoopRound>("ConstellationLoopRound")({
  round: RoundNumber,
  startedAt: Timestamp,
  /** Null until the Daemon has checked the exit condition after this Round. */
  reading: Schema.NullOr(LoopReading),
  met: Schema.NullOr(Schema.Boolean),
  checkedAt: Schema.NullOr(Timestamp),
  /** The Round's command run that nothing has read, replaced or settled (LoopCheckStarted). */
  run: optionalNullable(LoopCheckRun),
  /** The Task whose acceptance completed the Round, so the check ran after it. */
  after: Schema.NullOr(TaskId),
}) {}

/**
 * `capped`: stopped at its Round cap. `unchecked`: stopped because the Daemon could not run its
 * check. Both wait on the Lead. `ended`: the Lead or the user ended it.
 */
export const LoopStatus = Schema.Literals(["running", "exited", "capped", "unchecked", "ended"]);

export type LoopStatus = typeof LoopStatus.Type;

/** Why a Loop stopped: it reached its Round cap, or the Daemon could not run its check. */
export const LoopStop = Schema.Literals(["cap", "check"]);

export type LoopStop = typeof LoopStop.Type;

/** A Loop's folded state (ADR 0122). Its Task carries the definition; this follows its events. */
export class Loop extends Schema.Class<Loop>("ConstellationLoop")({
  taskId: TaskId,
  until: ExitCondition,
  cap: RoundNumber,
  /** The current Round; the Loop keeps every Round in `rounds`. */
  round: RoundNumber,
  status: LoopStatus,
  rounds: Schema.Array(LoopRound),
  /** Who ended it early (LoopEnded) and why; null otherwise. */
  endedBy: Schema.NullOr(Schema.Literals(["user", "lead"])),
  endedReason: Schema.NullOr(Schema.String),
  /** The Lead handed a stopped Loop up to the user (LoopHandedUp), and why. */
  handedUpAt: Schema.NullOr(Timestamp),
  handedUpReason: Schema.NullOr(Schema.String),
}) {}

/** A Sweep's scope as a Task names it; as long as one of `VULNERABILITY_LIMITS.line`. */
const SweepScope = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500));

/** One side of paired Sweeps: the Harness and Model its worker runs on. */
export const SweepPair = Schema.Struct({
  harness: HarnessKind,
  model: ModelId.check(Schema.isMinLength(1)),
  effort: Schema.optionalKey(ReasoningEffort),
  /** Daybreak on this pair's sessions (ADR 0147); absent is off. */
  daybreak: Schema.optionalKey(Schema.Boolean),
  /** This pair's part of the scope, when the Task partitions it; absent for all of it. */
  scope: Schema.optionalKey(SweepScope),
});

export type SweepPair = typeof SweepPair.Type;

/**
 * Paired Sweeps (ENG-1088): one review Task, several workers sweeping independently, each on
 * its own Harness and Model, so what they found can be compared (`sweepAgreements`).
 */
export const TaskSweep = Schema.TaggedUnion({
  /** The review Task the Lead declares; the Daemon declares one worker Task per pair under it. */
  Paired: { scope: SweepScope, pairs: Schema.Array(SweepPair) },
  /** One pair's worker Task under the review Task `of`. Only the Daemon declares it. */
  Pair: {
    of: TaskId,
    scope: SweepScope,
    harness: HarnessKind,
    model: ModelId,
    effort: Schema.NullOr(ReasoningEffort),
    /** The pair's Daybreak; absent, as in logs from before it, is off. */
    daybreak: Schema.optionalKey(Schema.Boolean),
  },
});

export type TaskSweep = typeof TaskSweep.Type;

export class TaskDefinition extends Schema.Class<TaskDefinition>("TaskDefinition")({
  id: TaskId,
  title: Schema.NonEmptyString,
  kind: Schema.Literals(["task", "gate"]),
  deps: optionalArray(TaskId),
  area: optionalArray(Schema.NonEmptyString),
  brief: Schema.String,
  criteria: optionalArray(Schema.String),
  suggested: optionalNullable(HarnessSelection),
  group: optionalNullable(Schema.String),
  parent: optionalNullable(TaskId),
  inspect: optionalNullable(TaskInspection),
  /** Makes this Parent a Loop (ADR 0122): its children run Round after Round until `until` holds. */
  loop: optionalNullable(LoopDefinition),
  /** Set on a paired Sweeps review Task and on its workers' Tasks; an Edit never changes it. */
  sweep: optionalNullable(TaskSweep),
  /**
   * The final Task (ENG-1226): it waits on every other Task, and accepting it completes the
   * Constellation. At most one per Constellation; absent in older logs.
   */
  final: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
    Schema.withConstructorDefault(Effect.succeed(false))
  ),
}) {}

/**
 * An Edit's changes: an omitted field keeps its value, null or [] clears it (ENG-412).
 * `id`, when given, must match the edited Task.
 */
export const TaskPatch = Schema.Struct({
  id: Schema.optionalKey(TaskId),
  title: Schema.optionalKey(Schema.NonEmptyString),
  kind: Schema.optionalKey(TaskDefinition.fields.kind),
  deps: Schema.optionalKey(Schema.NullOr(Schema.Array(TaskId))),
  area: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.NonEmptyString))),
  brief: Schema.optionalKey(Schema.NullOr(Schema.String)),
  criteria: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  suggested: Schema.optionalKey(Schema.NullOr(HarnessSelection)),
  group: Schema.optionalKey(Schema.NullOr(Schema.String)),
  parent: Schema.optionalKey(Schema.NullOr(TaskId)),
  inspect: Schema.optionalKey(Schema.NullOr(TaskInspection)),
  loop: Schema.optionalKey(Schema.NullOr(LoopDefinition)),
  final: Schema.optionalKey(Schema.Boolean),
});

export type TaskPatch = typeof TaskPatch.Type;

/** Task state and Gate readiness are derived from Attempts, never written here. */
export class Task extends Schema.Class<Task>("ConstellationTask")({
  ...TaskDefinition.fields,
  revision: Revision,
  canceled: Schema.Boolean,
  /** A fix Task mapped inside a started Loop belongs to this one Round; null for fixed children. */
  round: optionalNullable(RoundNumber),
}) {}

export const AttemptCause = Schema.TaggedUnion({
  Initial: {},
  SentBack: { ref: AttemptId },
  MergeConflict: { ref: AttemptId, base: Schema.NonEmptyString },
  Recover: { ref: AttemptId },
  Followup: { ref: AttemptId },
  Superseded: { ref: AttemptId },
});

export type AttemptCause = typeof AttemptCause.Type;

/** Verified receipts reference the persisted item; callers cannot supply its output as proof. */
export class ToolCallReference extends Schema.Class<ToolCallReference>("ToolCallReference")({
  hostId: HostId,
  sessionId: SessionId,
  turnId: TurnId,
  itemId: Schema.NonEmptyString,
}) {}

export const CheckReceipt = Schema.TaggedUnion({
  Verified: {
    label: Schema.NonEmptyString,
    item: ToolCallReference,
    /** The recorded command, cut to size; the deciding Host writes it, never the caller (V-92). */
    command: Schema.optionalKey(Schema.String),
    /** Whose command it was (V-103); like `command`, absent in older logs. */
    ranBy: Schema.optionalKey(Schema.Literals(["worker", "lead"])),
  },
  Reported: {
    label: Schema.NonEmptyString,
    text: Schema.NonEmptyString,
    command: optionalNullable(Schema.String),
    exitCode: optionalNullable(Schema.Int),
  },
});

export type CheckReceipt = typeof CheckReceipt.Type;

export class ConstellationQuestion extends Schema.Class<ConstellationQuestion>(
  "ConstellationQuestion"
)({
  id: Schema.NonEmptyString,
  to: Schema.Literals(["lead", "user"]),
  text: Schema.NonEmptyString,
  blocking: Schema.Boolean,
}) {}

/** A worker's question without an id: the deciding Host mints the next `q<n>` (ENG-1234). */
export class QuestionDraft extends Schema.Class<QuestionDraft>("ConstellationQuestionDraft")({
  to: ConstellationQuestion.fields.to,
  text: ConstellationQuestion.fields.text,
  blocking: ConstellationQuestion.fields.blocking,
}) {}

/**
 * Where a question to the user waits under a Navigator (ADR 0124): on the Navigator, or on the
 * user when it was away as the question was asked. Null without a Navigator and in older logs.
 */
export const QuestionRoute = Schema.Literals(["navigator", "user"]);

export type QuestionRoute = typeof QuestionRoute.Type;

/** A worker's question waiting on its answer; it closes when answered or its Attempt settles. */
export class OpenQuestion extends Schema.Class<OpenQuestion>("ConstellationOpenQuestion")({
  attemptId: AttemptId,
  question: ConstellationQuestion,
  askedAt: Timestamp,
  /** "navigator" until it escalates the question or is released; then "user". */
  routedTo: optionalNullable(QuestionRoute),
}) {}

/** Whether an open question waits on the user: one to the user that no Navigator holds. */
export const waitsOnUser = (q: {
  readonly question: { readonly to: "lead" | "user" };
  readonly routedTo?: QuestionRoute | null | undefined;
}) => q.question.to === "user" && q.routedTo !== "navigator";

export class AreaException extends Schema.Class<AreaException>("AreaException")({
  path: Schema.NonEmptyString,
  reason: Schema.NonEmptyString,
}) {}

export class Claim extends Schema.Class<Claim>("ConstellationClaim")({
  branch: Schema.NonEmptyString,
  head: Schema.NonEmptyString,
  commits: Schema.Array(Schema.NonEmptyString),
  receipts: Schema.Array(CheckReceipt),
  notDone: Schema.Array(Schema.String),
  followups: Schema.Array(Schema.String),
  questions: Schema.Array(ConstellationQuestion),
  outsideArea: Schema.Array(AreaException),
  decisions: Schema.Array(Schema.String),
  summary: Schema.String,
}) {}

/**
 * An Inspection (ADR 0119): a step on a Claim's review, never a Task. `pending` holds the Claim
 * from the Lead; `approved` sent the verdict to the Lead, `accepted` merged under the Lead's
 * grant, `sent_back` started the next Attempt; `superseded` and `lost` ended with no verdict.
 */
export class Inspection extends Schema.Class<Inspection>("ConstellationInspection")({
  /** The token a verdict must name; a new Claim starts a new Inspection with a new id. */
  id: Schema.NonEmptyString,
  /** The Inspector's session: the Constellation's own, holding no Attempt. */
  sessionId: SessionId,
  /** The claimed head it reads. */
  head: Schema.NonEmptyString,
  /** Whether the Lead had granted the Inspector Accept on this Task when the Claim arrived. */
  accept: Schema.Boolean,
  state: Schema.Literals(["pending", "approved", "accepted", "sent_back", "superseded", "lost"]),
  /** The verdict's reason, or why it ended without one; null while pending. */
  reason: Schema.NullOr(Schema.String),
  /** Why a granted Accept went to the Lead instead: the merge's refusal. */
  mergeRefusal: optionalNullable(Schema.String),
  startedAt: Timestamp,
  endedAt: Schema.NullOr(Timestamp),
}) {}

/** A Loop and the Round that belongs to it, recorded as one pair. */
export const LoopMembership = Schema.Struct({ taskId: TaskId, round: RoundNumber });

export class Attempt extends Schema.Class<Attempt>("ConstellationAttempt")({
  id: AttemptId,
  taskId: TaskId,
  revision: Revision,
  cause: AttemptCause,
  by: SessionId,
  sessionId: SessionId,
  hostId: HostId,
  worktree: Schema.NonEmptyString,
  branch: Schema.NonEmptyString,
  base: Schema.NonEmptyString,
  /** The prepared Session's Harness, including for placements on another Host. */
  workerHarness: Schema.optionalKey(HarnessKind),
  /** The Round of its Task's Loop this Attempt runs in; null outside a Loop. */
  round: optionalNullable(RoundNumber),
  /** Captured at dispatch so acceptance cannot borrow another Loop's Round. */
  dispatchedInLoop: optionalNullable(LoopMembership),
  /** Deferred setup policy, used before the durable first-Turn receipt. */
  startupSetup: optionalNullable(
    Schema.Struct({
      command: Schema.NullOr(Schema.String),
      force: Schema.optionalKey(Schema.Boolean),
    })
  ),
  state: AttemptState,
  claim: optionalNullable(Claim),
  mergedHead: optionalNullable(Schema.String),
  acceptedInLoop: optionalNullable(LoopMembership),
  receipts: optionalArray(CheckReceipt),
  evidence: optionalNullable(EvidenceTier),
  /** What Accept recorded about its merge, e.g. notices it may have left stale (ENG-276). */
  acceptFindings: optionalArray(ConstellationFinding),
  /** The labels of checks that failed on the accepted Claim (AttemptAccepted.failedChecks). */
  failedChecks: optionalArray(Schema.String),
  /** When the worker claimed (AttemptClaimed); null before. */
  claimedAt: Schema.NullOr(Timestamp),
  /**
   * The Attempt revision its current Claim made (AttemptClaimed). A review sent at this
   * revision or later saw this Claim; bumps that leave the Claim alone don't make it stale.
   */
  claimRevision: optionalNullable(Revision),
  /**
   * The Constellation revision that recorded the current Claim. A review naming a Constellation
   * revision from then on (as tool results report it) saw this Claim.
   */
  claimConstellationRevision: optionalNullable(Revision),
  /** The head this Claim amended while in review (a re-claim on the same Attempt); null otherwise. */
  previousClaimHead: optionalNullable(Schema.String),
  /** The user's verdict (ClaimApproved); the Lead still merges and accepts. */
  approvedByUserAt: Schema.NullOr(Timestamp),
  /** The Lead handed the Claim up to the user (ClaimHandedUp), and why. */
  handedUpAt: Schema.NullOr(Timestamp),
  handedUpReason: Schema.NullOr(Schema.String),
  /** The verbatim SendBack feedback (the Lead's or the user's), retained beside the rejected Claim. */
  rejectionReason: optionalNullable(Schema.String),
  /** Who sent the Claim back; null before this was recorded. */
  rejectedBy: optionalNullable(Schema.Literals(["user", "lead", "inspector"])),
  /** The Inspection of the current Claim, or the last one this Attempt had; null with none. */
  inspection: optionalNullable(Inspection),
  /** The Teammate who approved or sent back the Claim through a Share; null for the owner. */
  reviewedBy: optionalNullable(Actor),
  /** The one automatic nudge after a silent end (AttemptNudged). */
  nudgedAt: Schema.NullOr(Timestamp),
  /** Why a lost or failed Attempt settled (AttemptSettled.reason); null while active. */
  settleReason: optionalNullable(Schema.String),
  /** The classified cause of a failed settle; null for lost, accepted or active Attempts. */
  failureKind: optionalNullable(FailureKind),
  /** A capacity failure's Plan Limit reset, when the Harness reported one; null when unknown. */
  resetsAt: optionalNullable(Timestamp),
  blockedOn: optionalArray(TaskId),
  blockedReason: optionalNullable(Schema.String),
  blockedAt: optionalNullable(Timestamp),
  startedAt: Timestamp,
  endedAt: optionalNullable(Timestamp),
}) {}

export class ConstellationSettings extends Schema.Class<ConstellationSettings>(
  "ConstellationSettings"
)({
  branchPrefix: Schema.optionalKey(Schema.NonEmptyString),
  transfer: Schema.optionalKey(Schema.Literals(["bundle", "origin"])),
  defaults: optionalNullable(HarnessSelection),
  backend: optionalNullable(HarnessSelection),
  ui: optionalNullable(HarnessSelection),
  /** The Inspector's Harness and Model; null uses the Lead's. */
  inspector: optionalNullable(HarnessSelection),
  claimCoalescingMs: Schema.optionalKey(Revision),
  questionCoalescingMs: Schema.optionalKey(Revision),
  /** Experimental: the session that starts the Constellation becomes its Navigator (ADR 0124). */
  navigator: Schema.optionalKey(Schema.Boolean),
  /** Override the fresh Lead seat when an existing Session becomes the Navigator (ADR 0130). */
  navigatorLead: Schema.optionalKey(Schema.NullOr(HarnessSelection)),
}) {}

export const NotificationItem = Schema.TaggedUnion({
  Blocked: {
    taskId: TaskId,
    attemptId: AttemptId,
    on: Schema.Array(TaskId),
    reason: Schema.NonEmptyString,
  },
  Stopped: { taskId: TaskId, attemptId: AttemptId },
  Settled: {
    attemptId: AttemptId,
    state: AttemptState,
    failureKind: optionalNullable(Schema.suspend(() => FailureKind)),
    resetsAt: optionalNullable(Timestamp),
  },
  /** The user approved a Claim; the Lead merges its head and accepts it. */
  Approved: { attemptId: AttemptId },
  /** `routedTo`: set when the question is asked under a Navigator (ADR 0124). */
  Question: {
    attemptId: AttemptId,
    question: ConstellationQuestion,
    routedTo: optionalNullable(QuestionRoute),
    /** The Lead Turn that asked this question, when it was asked during a Turn. */
    leadTurnId: Schema.optionalKey(TurnId),
  },
  Proposal: { attemptId: AttemptId, proposalId: Schema.String },
  /** `actor`: a Teammate who sent it through a Share; null for the owner. */
  OperatorMessage: {
    messageId: Schema.String,
    text: Schema.String,
    actor: optionalNullable(Actor),
  },
  QuestionAnswered: {
    attemptId: AttemptId,
    questionId: Schema.String,
    text: Schema.String,
    actor: optionalNullable(Actor),
  },
  /**
   * A Loop's news for the Lead: `round` started the next Round (its Tasks are ready again),
   * `exited` met the exit condition, `capped` stopped at the Round cap, `unchecked` stopped
   * because the Daemon could not run the check.
   */
  Loop: {
    taskId: TaskId,
    round: RoundNumber,
    outcome: Schema.Literals(["round", "exited", "capped", "unchecked"]),
  },
});

export type NotificationItem = typeof NotificationItem.Type;

export class ConstellationNotification extends Schema.Class<ConstellationNotification>(
  "ConstellationNotification"
)({
  id: Schema.NonEmptyString,
  item: NotificationItem,
  queuedAt: Timestamp,
}) {}

export class Constellation extends Schema.Class<Constellation>("Constellation")({
  id: ConstellationId,
  workspaceId: WorkspaceId,
  hostId: HostId,
  leadSessionId: SessionId,
  /** The Navigator watching the Lead (ADR 0124); null without one or once it is released. */
  navigatorSessionId: optionalNullable(SessionId),
  /**
   * The branch Accept merges into, recorded at start from the Lead's checkout (ADR 0099).
   * Absent on graphs started before it was recorded.
   */
  leadBranch: Schema.optional(Schema.NonEmptyString),
  /**
   * The checkout that stands in for the Lead session's own once a retarget names one
   * (ADR 0099). Absent until then.
   */
  leadCheckout: Schema.optional(Schema.NonEmptyString),
  name: Schema.NonEmptyString,
  state: ConstellationState,
  /** Who paused it, while it is paused (ENG-1640); absent on a pause from before it was recorded. */
  pausedBy: Schema.optional(Schema.Literals(["user", "lead"])),
  /** Attempts created by the owner's SendBack during this pause, folded for worker Hosts. */
  pausedStarts: Schema.optional(Schema.Array(AttemptId)),
  revision: Revision,
  settings: ConstellationSettings,
  tasks: Schema.Array(Task),
  attempts: Schema.Array(Attempt),
  pendingNotifications: Schema.Array(ConstellationNotification),
  /** Kept apart from the Lead's delivery queue, which each digest empties. */
  openQuestions: optionalArray(OpenQuestion),
  /** Each Loop's Round counter, readings and status, folded from its events (ADR 0122). */
  loops: optionalArray(Loop),
  createdAt: Timestamp,
  updatedAt: Timestamp,
}) {}

const ENDED: ReadonlySet<ConstellationState> = new Set(["completed", "archived"]);

/** Whether a Constellation that hasn't ended lost its Lead: the Lead's Agent Session is archived. */
export const isLeaderless = (
  constellation: { readonly state: ConstellationState },
  leadState: SessionState | undefined
) => leadState === "archived" && !ENDED.has(constellation.state);

/** Whether an Inspector still holds this Attempt's Claim from the Lead. */
export const inspecting = (attempt: {
  readonly state: string;
  readonly inspection?: { readonly state: string } | null;
}) => attempt.state === "review" && attempt.inspection?.state === "pending";

const LIVE_ATTEMPT: ReadonlySet<string> = new Set(["working", "blocked", "review"]);

/** Lead questions have no Attempt; worker questions close when their Attempt settles. */
export const liveQuestions = <Q extends { readonly attemptId: string }>(
  questions: ReadonlyArray<Q>,
  attempts: ReadonlyArray<{ readonly id: string; readonly state: string }>
): ReadonlyArray<Q> =>
  questions.filter(
    (q) =>
      q.attemptId === LEAD_QUESTION_ATTEMPT_ID ||
      attempts.some((a) => a.id === q.attemptId && LIVE_ATTEMPT.has(a.state))
  );

export class TaskProjection extends Schema.Class<TaskProjection>("ConstellationTaskProjection")({
  taskId: TaskId,
  state: TaskState,
  latestAttemptId: Schema.NullOr(AttemptId),
  blockedBy: Schema.Array(TaskId),
  children: optionalArray(TaskId),
  gatePromoted: Schema.Boolean,
  stale: Schema.Boolean,
  branchFetched: Schema.Boolean,
  /** The latest Attempt's observed liveness; null when nothing has been observed. */
  liveness: Schema.NullOr(WorkerLiveness),
}) {}

/** A graph as the Host feed lists it; its contents come from `constellation.subscribe`. */
export class ConstellationSummary extends Schema.Class<ConstellationSummary>(
  "ConstellationSummary"
)({
  id: ConstellationId,
  workspaceId: WorkspaceId,
  hostId: HostId,
  leadSessionId: SessionId,
  navigatorSessionId: optionalNullable(SessionId),
  /** Navigator setting captured at start; absent on older Daemons. */
  navigatorEnabled: Schema.optionalKey(Schema.Boolean),
  name: Schema.NonEmptyString,
  state: ConstellationState,
  createdAt: Timestamp,
}) {}

export const constellationSummaryOf = (c: Constellation): ConstellationSummary =>
  new ConstellationSummary({
    id: c.id,
    workspaceId: c.workspaceId,
    hostId: c.hostId,
    leadSessionId: c.leadSessionId,
    navigatorSessionId: c.navigatorSessionId,
    navigatorEnabled: c.settings.navigator === true,
    name: c.name,
    state: c.state,
    createdAt: c.createdAt,
  });

export class ConstellationGraphSlice extends Schema.Class<ConstellationGraphSlice>(
  "ConstellationGraphSlice"
)({
  constellationId: ConstellationId,
  revision: Revision,
  tasks: Schema.Array(Task),
  attempts: Schema.Array(Attempt),
  projections: optionalArray(TaskProjection),
}) {}

export class HostResource extends Schema.Class<HostResource>("HostResource")({
  hostId: HostId,
  name: Schema.NonEmptyString,
  capacity: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  holdLimitMs: Schema.optionalKey(Revision),
}) {}

export class ResourceLease extends Schema.Class<ResourceLease>("ResourceLease")({
  id: Schema.NonEmptyString,
  hostId: HostId,
  resource: Schema.NonEmptyString,
  sessionId: optionalNullable(SessionId),
  attemptId: optionalNullable(AttemptId),
  command: Schema.Array(Schema.String),
  processId: Schema.Int,
  processIdentity: Schema.optionalKey(Schema.String),
  acquiredAt: Timestamp,
}) {}
