/**
 * The session machine's vocabulary (README.md here): its inputs, Client
 * commands and engine signals, as Effect Schemas, and what it emits.
 */
import {
  Actor,
  AgentSession,
  AttemptId,
  BackgroundTask,
  ApprovalDecision,
  ApprovalRequest,
  type DomainEvent,
  ModelId,
  PermissionMode,
  ReasoningEffort,
  ServiceTier,
  RequestId,
  Subagent,
  SubagentId,
  Turn,
  TurnId,
  TurnTrigger,
  TurnStatus,
  WorktreeSetupRun,
} from "@polaris/protocol";
import { Schema } from "effect";
import type { EventObject } from "xstate";

// Effect Schemas as Standard Schemas: XState v6 infers its event types from them.
const standard = Schema.toStandardSchemaV1;

const At = { at: Schema.String };

const Nothing = standard(Schema.Struct({}));

/** Queued Turns whose sender may no longer send into the session, each with why (`queueAccess.ts`). */
const Barred = Schema.Array(Schema.Struct({ turnId: TurnId, reason: Schema.String }));

export type BarredTurn = (typeof Barred.Type)[number];

export const eventSchemas = {
  // Client commands
  "session.start": standard(
    Schema.Struct({
      session: AgentSession,
      turn: Turn,
      /** Why the Harness can't keep the session's permission mode (ENG-1052); null if it can. */
      modeRefusal: Schema.optionalKey(Schema.NullOr(Schema.String)),
    })
  ),
  "session.fork": standard(Schema.Struct({ session: AgentSession })),
  "turn.send": standard(
    Schema.Struct({
      turn: Turn,
      /** The session's default allows queuing behind a user or Polaris Turn. */
      queue: Schema.optionalKey(Schema.Boolean),
      /** The Client asked to queue, even behind a Harness-started Turn. */
      queueRequested: Schema.optionalKey(Schema.Boolean),
      /** False when its sender holds no `approve` Grant; a queued Turn keeps it. */
      approves: Schema.optionalKey(Schema.Boolean),
    })
  ),
  "queue.cancel": standard(Schema.Struct({ turnId: TurnId, actor: Actor })),
  "queue.edit": standard(Schema.Struct({ turnId: TurnId, prompt: Schema.String, actor: Actor })),
  /** `ResumeQueue`: the head of a paused queue starts. */
  "queue.resume": standard(Schema.Struct({ barred: Barred, ...At })),
  "turn.continue": Nothing,
  "turn.retry": standard(Schema.Struct({ turn: Turn })),
  "turn.steer": standard(
    Schema.Struct({
      canSteer: Schema.Boolean,
      /** False when the steer carries attachments its Harness can't take mid-Turn. */
      takesAttachments: Schema.Boolean,
    })
  ),
  /** `RecallSteer`: it commits nothing; the reactor asks the Harness what became of the steer. */
  "turn.recall": Nothing,
  /**
   * `force`: restart the shared Harness server of a Turn whose Stop went unconfirmed. `turnId`:
   * the Turn the Client means, refused when another is in flight; absent, the Turn in flight.
   */
  "turn.interrupt": standard(
    Schema.Struct({
      force: Schema.Boolean,
      turnId: Schema.optionalKey(Schema.NullOr(TurnId)),
      ...At,
    })
  ),
  "background.stop": standard(
    Schema.Struct({
      taskIds: Schema.NullOr(Schema.Array(Schema.String)),
      canStop: Schema.Boolean,
    })
  ),
  "subagent.stop": standard(Schema.Struct({ subagentId: SubagentId, canStop: Schema.Boolean })),
  "command.background": standard(
    Schema.Struct({
      itemId: Schema.NullOr(Schema.String),
      canBackground: Schema.Boolean,
      running: Schema.Array(Schema.String),
    })
  ),
  "approval.respond": standard(
    Schema.Struct({
      requestId: RequestId,
      decision: ApprovalDecision,
      resolvedBy: Schema.String,
      /** Who answers: an Extension can't always-allow an app (`appDecisionRefusal`). */
      actor: Schema.optionalKey(Schema.NullOr(Actor)),
    })
  ),
  "permissionMode.set": standard(
    Schema.Struct({
      permissionMode: PermissionMode,
      /** Why the session's Harness can't keep the mode (ENG-1052); null if it can. */
      modeRefusal: Schema.optionalKey(Schema.NullOr(Schema.String)),
      argvMode: Schema.NullOr(
        Schema.Struct({
          running: Schema.NullOr(Schema.Struct({ turnId: TurnId, mode: PermissionMode })),
        })
      ),
      ...At,
    })
  ),
  "model.set": standard(
    Schema.Struct({
      model: Schema.NullOr(ModelId),
      effort: Schema.NullOr(ReasoningEffort),
      serviceTier: Schema.NullOr(ServiceTier),
      daybreak: Schema.Boolean,
      daybreakRefusal: Schema.NullOr(Schema.String),
      canSwitchModel: Schema.Boolean,
    })
  ),
  "turns.accept": standard(
    Schema.Struct({
      turnId: TurnId,
      index: Schema.Int,
      /** The Turn's `userTurnNumber`, for `TurnsAccepted.throughUserTurn`. */
      userTurnNumber: Schema.optionalKey(Schema.NullOr(Schema.Int)),
      status: TurnStatus,
      revertLaterTurns: Schema.Boolean,
      acceptedBy: Schema.String,
    })
  ),
  "session.archive": standard(Schema.Struct(At)),
  "session.unarchive": standard(
    Schema.Struct({ permissionCeiling: Schema.NullOr(PermissionMode) })
  ),
  "terminal.open": Nothing,
  "terminal.return": Nothing,
  // Engine signals
  "child.ownerExited": Nothing,
  "child.stopRequested": standard(Schema.Struct(At)),
  "turn.deliver": standard(
    Schema.Struct({ turn: Turn, targetTurnId: TurnId, refusal: Schema.NullOr(Schema.String) })
  ),
  "harness.opened": Nothing,
  "harness.turnStarted": standard(
    Schema.Struct({
      turnId: TurnId,
      prompt: Schema.String,
      trigger: Schema.NullOr(TurnTrigger),
      /** The eligible Attempt whose live slot is pinned at the commit, if any. */
      pinnedAttemptId: Schema.optionalKey(Schema.NullOr(AttemptId)),
      /** The durable assignment at this commit: null for standalone, undefined if not read. */
      assignedAttemptId: Schema.optional(Schema.NullOr(AttemptId)),
      ...At,
    })
  ),
  "grant.approvalRequested": standard(Schema.Struct({ request: ApprovalRequest })),
  "inspector.approvalRequested": standard(Schema.Struct({ request: ApprovalRequest })),
  "data.approvalRequested": standard(Schema.Struct({ request: ApprovalRequest })),
  "harness.approvalRequested": standard(Schema.Struct({ request: ApprovalRequest })),
  /** A quiet Lead's question its Navigator did not take is now the user's (ADR 0124). */
  "approval.handToUser": standard(Schema.Struct({ requestId: RequestId })),
  "harness.approvalWithdrawn": standard(
    Schema.Struct({
      requestId: RequestId,
      /** Default `harness`; `daemon` for a Secret Request that timed out (ADR 0089). */
      withdrawnBy: Schema.optionalKey(Schema.Literals(["harness", "daemon"])),
      reason: Schema.optionalKey(Schema.String),
    })
  ),
  "harness.backgroundTasksChanged": standard(
    Schema.Struct({
      tasks: Schema.Array(BackgroundTask),
      reportsPending: Schema.optionalKey(Schema.Boolean),
    })
  ),
  "harness.subagentStarted": standard(Schema.Struct({ subagent: Subagent })),
  "harness.subagentEnded": standard(
    Schema.Struct({
      subagentId: SubagentId,
      report: Schema.NullOr(Schema.String),
      status: Schema.Literals(["completed", "failed", "interrupted"]),
      ...At,
    })
  ),
  "harness.turnEnded": standard(
    Schema.Struct({
      turnId: TurnId,
      status: Schema.Literals(["completed", "interrupted", "failed"]),
      error: Schema.NullOr(Schema.String),
      checkpoint: Schema.NullOr(Schema.Struct({ ref: Schema.String, commit: Schema.String })),
      /** A failed Turn the Harness ended at a usage limit (the supervisor classifies it). */
      limit: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            resetsAt: Schema.NullOr(Schema.String),
            resetSeat: Schema.optionalKey(Schema.NullOr(Schema.String)),
            fiveHourLimitAt: Schema.optionalKey(Schema.String),
          })
        )
      ),
      barred: Schema.optionalKey(Barred),
      /** The Harness already recorded an Error item in this Turn, so a failure adds none. */
      errorRecorded: Schema.optionalKey(Schema.Boolean),
      ...At,
    })
  ),
  "harness.exited": standard(
    Schema.Struct({
      error: Schema.NullOr(Schema.String),
      errorRecorded: Schema.optionalKey(Schema.Boolean),
      ...At,
    })
  ),
  "harness.resumed": Nothing,
  "terminal.closed": standard(Schema.Struct(At)),
  "idle.timeout": standard(
    Schema.Struct({
      harnessLive: Schema.Boolean,
      backgroundExpired: Schema.optionalKey(Schema.Boolean),
      at: Schema.optionalKey(Schema.String),
    })
  ),
  "session.setup": standard(Schema.Struct({ setup: WorktreeSetupRun })),
  "session.fail": standard(
    Schema.Struct({
      message: Schema.String,
      ...At,
      delivery: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({ turnId: TurnId, currentOwner: Schema.Boolean, uncertain: Schema.Boolean })
        )
      ),
    })
  ),
  "turn.interruptUnattended": standard(
    Schema.Struct({
      ...At,
      target: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({ turnId: TurnId, requestedAt: Schema.String, keepHarness: Schema.Boolean })
        )
      ),
    })
  ),
  /**
   * The Stop of `turnId` asked at `requestedAt` got no answer (`session.interrupt.ts`). `stopped`:
   * closing the Harness ends its work, or a forced restart just did; false leaves the Turn working.
   */
  "turn.interruptExpired": standard(
    Schema.Struct({
      turnId: TurnId,
      requestedAt: Schema.String,
      stopped: Schema.Boolean,
      ...At,
    })
  ),
  /** A forced Stop of `turnId` couldn't restart its Harness server: the Turn stays in flight. */
  "turn.forceStopFailed": standard(
    Schema.Struct({ turnId: TurnId, requestedAt: Schema.String, ...At })
  ),
  "daemon.recover": standard(
    Schema.Struct({
      cause: Schema.Literals(["restart", "upgrade"]),
      ownerStopped: Schema.optionalKey(Schema.Boolean),
      /** What stopped the Daemon, for copy and reasons only; `cause` decides. Defaults to `cause`. */
      stoppedFor: Schema.optionalKey(Schema.Literals(["restart", "upgrade", "harness-restart"])),
      ...At,
    })
  ),
};

type EventSchemas = typeof eventSchemas;

/** An input to the session machine: a Client command or an engine signal. */
export type SessionInput = {
  [K in keyof EventSchemas]: { readonly type: K } & EventSchemas[K]["Type"];
}[keyof EventSchemas];

/** Something the engine does after the events commit. */
export type SessionEffect =
  /** The session went Idle: stop its Harness after `EngineConfig.idleTimeout`. */
  | "scheduleIdleStop"
  /** The idle timer fired and the session went Dormant: stop its Harness now. */
  | "stopHarness"
  /** The unsolicited Turn lacks its owner's admission: interrupt only the emitting Harness. */
  | "interruptNativeTurn"
  /** The deferred input lane waits outside the reactor lock, then signals delivery again. */
  | { readonly type: "waitForTurn"; readonly turnId: TurnId }
  /** The Turn before it ended and this queued Turn started: hand it to the Harness. */
  | { readonly type: "runQueuedTurn"; readonly turnId: TurnId };

export type Emitted =
  | { readonly type: "domain"; readonly event: DomainEvent }
  | { readonly type: "rejected"; readonly reason: string }
  | { readonly type: "effect"; readonly effect: SessionEffect };

const EMITTED: ReadonlySet<string> = new Set<Emitted["type"]>(["domain", "rejected", "effect"]);

/** What the machine emits is ours: every `enq.emit` here passes an `Emitted`. */
export const isEmitted = (event: EventObject): event is Emitted => EMITTED.has(event.type);

export const normalizedInput = (input: SessionInput, at: string) => {
  if (input.type === "idle.timeout")
    return { ...input, backgroundExpired: input.backgroundExpired ?? false, at: input.at ?? at };

  if (input.type === "turn.send")
    return {
      ...input,
      queue: input.queue ?? false,
      queueRequested: input.queueRequested ?? false,
      approves: input.approves ?? true,
    };

  if (input.type === "session.fail") return { ...input, delivery: input.delivery ?? null };

  if (input.type === "approval.respond") return { ...input, actor: input.actor ?? null };

  if (input.type === "turn.interrupt") return { ...input, turnId: input.turnId ?? null };

  if (input.type === "session.start" || input.type === "permissionMode.set")
    return { ...input, modeRefusal: input.modeRefusal ?? null };

  if (input.type === "daemon.recover")
    return {
      ...input,
      stoppedFor: input.stoppedFor ?? input.cause,
      ownerStopped: input.ownerStopped ?? false,
    };

  if (input.type === "harness.approvalWithdrawn")
    return {
      ...input,
      withdrawnBy: input.withdrawnBy ?? "harness",
      reason: input.reason ?? "The Harness withdrew the request",
    };

  if (input.type === "harness.backgroundTasksChanged")
    return { ...input, reportsPending: input.reportsPending ?? false };

  if (input.type === "turns.accept")
    return { ...input, userTurnNumber: input.userTurnNumber ?? null };

  if (input.type === "harness.turnStarted")
    return {
      ...input,
      pinnedAttemptId: input.pinnedAttemptId ?? null,
      assignedAttemptId: input.assignedAttemptId,
    };

  if (input.type === "harness.exited")
    return { ...input, errorRecorded: input.errorRecorded ?? false };

  if (input.type === "turn.interruptUnattended") return { ...input, target: input.target ?? null };

  return input.type === "harness.turnEnded"
    ? {
        ...input,
        limit: input.limit ?? null,
        barred: input.barred ?? [],
        errorRecorded: input.errorRecorded ?? false,
      }
    : input;
};
