import { expireOnSettlement, expireWorkerMessages } from "./heldMessages.ts";
import { unqueuedLeadQuestions } from "./leadQuestions.ts";
import {
  ConstellationEvent,
  type DomainEvent,
  type AttemptId,
  type FailureKind,
  type LoopBasis,
  type LoopCheckProcess,
  type LoopCheckSettlement,
  type LoopReading,
  type SessionId,
  type StallAudit,
  type TaskId,
  type TurnId,
  NotificationItem,
  inspecting,
} from "@polaris/protocol";
import { Predicate } from "effect";
import type { ConstellationContext } from "../engine/constellation.inputs.ts";
import type { ConstellationDecision } from "../engine/constellation.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import { connectionObserved, inputDelivered, handoverCompleted } from "./journal.delivery.ts";
import { currentAttempt } from "./attempts.ts";
import { endInspection } from "./inspection/decide.ts";
import { GraphDecision, refusal } from "./decision.ts";
import {
  advanceLoops,
  loopChecked,
  loopCheckSettled,
  loopCheckSpawned,
  loopCheckStarted,
} from "./loop/decide.ts";
import { promote } from "./promote.ts";
import { auditIsNew } from "./stall.ts";

/** Trusted Daemon inputs; these are never accepted from an RPC payload. */
export type ConstellationJournalInput =
  | {
      readonly type: "inputDelivered";
      readonly id: string;
      readonly sessionId: SessionId;
      readonly turnId?: TurnId;
      readonly turnEvents: ReadonlyArray<DomainEvent>;
    }
  | { readonly type: "connection"; readonly attemptId: AttemptId; readonly offline: boolean }
  | {
      readonly type: "handoverCompleted";
      readonly requestId: string;
      readonly summary: string;
      readonly turnEvents: ReadonlyArray<DomainEvent>;
    }
  | {
      readonly type: "settle";
      readonly attemptId: AttemptId;
      readonly outcome: "lost" | "failed";
      readonly reason: string;
      readonly failureKind?: FailureKind | null;
      readonly resetsAt?: string | null;
    }
  | {
      readonly type: "notified";
      readonly leadSessionId: SessionId;
      readonly items: ReadonlyArray<string>;
      readonly turnId: TurnId;
      readonly turnEvents: ReadonlyArray<DomainEvent>;
      /** The digest lands in the Lead's working Turn `turnId`; no TurnStarted is committed. */
      readonly steered?: boolean;
      readonly audit?: StallAudit | null;
    }
  | {
      readonly type: "nudged";
      readonly attemptId: AttemptId;
      readonly turnId: TurnId;
      readonly turnEvents: ReadonlyArray<DomainEvent>;
    }
  | { readonly type: "resumeDelivery" }
  | { readonly type: "messageResolved"; readonly id: string }
  /** An Inspector ended, failed or never started with its Inspection still pending. */
  | {
      readonly type: "inspectionLost";
      readonly attemptId: AttemptId;
      readonly inspectionId: string;
      readonly reason: string;
    }
  /** The Daemon's reading of a Loop's command or count after a Round (ADR 0122). */
  | {
      readonly type: "loopChecked";
      readonly taskId: TaskId;
      readonly round: number;
      readonly reading: LoopReading;
      /** The accepted Attempts and checkout head the reading is of. */
      readonly basis: LoopBasis;
      readonly runId: string | null;
    }
  /** The Daemon is about to run a Loop's command: the run, and the earlier one it settled first. */
  | {
      readonly type: "loopCheckStarted";
      readonly taskId: TaskId;
      readonly round: number;
      readonly run: { readonly id: string; readonly basis: LoopBasis };
      readonly replaces: string | null;
    }
  /** The run's process, spawned and held: the command runs once this is committed. */
  | {
      readonly type: "loopCheckSpawned";
      readonly taskId: TaskId;
      readonly round: number;
      readonly runId: string;
      readonly process: LoopCheckProcess;
    }
  /** A run nothing read is over, in a Loop of any status. */
  | {
      readonly type: "loopCheckSettled";
      readonly taskId: TaskId;
      readonly round: number;
      readonly runId: string;
      readonly outcome: LoopCheckSettlement;
    }
  | {
      readonly type: "recoveryContinued";
      readonly attemptId: AttemptId;
      readonly turnId: TurnId;
      readonly interruptionId: string;
      readonly turnEvents: ReadonlyArray<DomainEvent>;
    };

const hasTurn = (events: ReadonlyArray<DomainEvent>, sessionId: SessionId, turnId: TurnId) =>
  events.some(
    (e) =>
      Predicate.isTagged(e, "TurnStarted") && e.turn.sessionId === sessionId && e.turn.id === turnId
  );

const notified = (
  d: GraphDecision,
  input: Extract<ConstellationJournalInput, { type: "notified" }>
) => {
  if (
    input.leadSessionId !== d.record.graph.leadSessionId ||
    d.record.graph.state === "paused" ||
    d.record.graph.state === "archived"
  )
    d.reject(
      "E-DELIVERY-LEAD",
      "The current Lead cannot receive this digest",
      "Keep the notifications queued for the current Lead."
    );
  const pending = new Set(d.record.graph.pendingNotifications.map((n) => n.id));
  const audit = input.audit ?? null;

  if (
    new Set(input.items).size !== input.items.length ||
    input.items.some((id) => !pending.has(id))
  )
    d.reject(
      "E-DELIVERY-ITEMS",
      "Delivery contains unknown or already delivered items",
      "Deliver each pending notification once."
    );

  if ((audit?.slots ?? []).some((attemptId) => d.record.slotStalls.has(attemptId)))
    d.reject(
      "E-DELIVERY-AUDIT",
      "The stall audit names a slot stall the Lead already heard",
      "Name each stalled slot holder once."
    );

  if (input.items.length === 0 && (audit === null || !auditIsNew(d.record, audit)))
    d.reject(
      "E-DELIVERY-EMPTY",
      "Delivery carries no pending items and no new stall audit",
      "Deliver pending notifications or a stall audit the Lead has not seen."
    );

  if (
    input.steered === true
      ? input.turnEvents.length > 0
      : !hasTurn(input.turnEvents, input.leadSessionId, input.turnId)
  )
    d.reject(
      "E-DELIVERY-TURN",
      input.steered === true
        ? "A steered delivery lands in the Lead's working Turn and starts none"
        : "Delivery requires its session-machine TurnStarted in this commit",
      "Commit the digest Turn and LeadNotified atomically, or steer into the working Turn."
    );

  d.emit(
    ConstellationEvent.cases.LeadNotified.make({
      ...d.fields(),
      leadSessionId: input.leadSessionId,
      items: [...input.items],
      turnId: input.turnId,
      steered: input.steered === true,
      audit,
    })
  );
};

const recoveryContinued = (
  d: GraphDecision,
  input: Extract<ConstellationJournalInput, { type: "recoveryContinued" }>,
  ctx: ConstellationContext
): ReadonlyArray<DomainEvent> => {
  const key = JSON.stringify([input.attemptId, input.interruptionId]);

  if (d.record.recoveries.has(key)) return [];

  if (d.record.graph.state === "paused")
    d.reject(
      "E-STATE",
      "Cannot continue an interrupted Attempt while the Constellation is paused",
      "Keep the interruption queued until the Constellation resumes."
    );
  const attempt = currentAttempt(d, input.attemptId);

  if ([...d.record.recoveries].some((id) => id.startsWith(`[${JSON.stringify(input.attemptId)},`)))
    d.reject(
      "E-RECOVERY-LIMIT",
      "This Attempt has already been automatically continued",
      "Show attention for the user to continue or send back."
    );

  const proof = d.record.interruptions.get(input.attemptId);

  if (
    proof === undefined ||
    !proof.eligible ||
    proof.interruptionId !== input.interruptionId ||
    proof.turnId !== input.turnId
  )
    d.reject(
      "E-RECOVERY-PROOF",
      "Recovery requires this Attempt's eligible interrupted Turn proof",
      "Record Session daemon recovery before continuing."
    );

  if (
    attempt !== undefined &&
    (attempt.state !== "working" ||
      ctx.offlineSessionIds.has(attempt.sessionId) ||
      !hasTurn(input.turnEvents, attempt.sessionId, input.turnId))
  )
    d.reject(
      "E-RECOVERY-TURN",
      "Recovery requires the working Attempt's session-machine TurnStarted",
      "Commit its Continue and recovery marker atomically."
    );

  if (attempt !== undefined)
    d.emit(
      ConstellationEvent.cases.AttemptRecoveryContinued.make({
        ...d.fields(),
        attemptId: attempt.id,
        attemptRevision: attempt.revision + 1,
        turnId: input.turnId,
        interruptionId: input.interruptionId,
        cause: "recover",
      })
    );

  return input.turnEvents;
};

const settle = (
  d: GraphDecision,
  input: Extract<ConstellationJournalInput, { type: "settle" }>,
  ctx: ConstellationContext
) => {
  const attempt = currentAttempt(d, input.attemptId);

  if (attempt !== undefined) {
    if (ctx.offlineSessionIds.has(attempt.sessionId) && !ctx.commanded)
      d.reject(
        "E-STALE",
        "An offline worker cannot settle mechanically",
        "Keep it stale until the Host returns or the user or Lead issues a command."
      );
    const failureKind = input.outcome === "failed" ? (input.failureKind ?? "harness") : null;
    const resetsAt = failureKind === "capacity" ? (input.resetsAt ?? null) : null;
    d.emit(
      ConstellationEvent.cases.AttemptSettled.make({
        ...d.fields(),
        attemptId: attempt.id,
        attemptRevision: attempt.revision + 1,
        outcome: input.outcome,
        reason: input.reason,
        failureKind,
        resetsAt,
      })
    );
    d.notify(
      NotificationItem.cases.Settled.make({
        attemptId: attempt.id,
        state: input.outcome,
        failureKind,
        resetsAt,
      })
    );
  }
};

const nudged = (
  d: GraphDecision,
  input: Extract<ConstellationJournalInput, { type: "nudged" }>,
  ctx: ConstellationContext
): ReadonlyArray<DomainEvent> => {
  if (d.record.graph.attempts.some((a) => a.id === input.attemptId && a.nudgedAt !== null))
    return [];

  const attempt = currentAttempt(d, input.attemptId);

  if (attempt !== undefined && attempt.nudgedAt === null) {
    if (
      attempt.state !== "working" ||
      ctx.offlineSessionIds.has(attempt.sessionId) ||
      !hasTurn(input.turnEvents, attempt.sessionId, input.turnId)
    )
      d.reject(
        "E-NUDGE-TURN",
        "A nudge requires the working Attempt's session-machine TurnStarted",
        "Commit the nudge Turn and marker atomically."
      );
    else {
      d.emit(
        ConstellationEvent.cases.AttemptNudged.make({
          ...d.fields(),
          attemptId: attempt.id,
          attemptRevision: attempt.revision + 1,
          at: ctx.now,
        })
      );

      return input.turnEvents;
    }
  }

  return [];
};

/** A lost Inspector releases the Claim it held: the Lead hears of it and reviews it itself. */
const inspectionLost = (
  d: GraphDecision,
  input: Extract<ConstellationJournalInput, { type: "inspectionLost" }>
) => {
  const attempt = d.record.graph.attempts.find((a) => a.id === input.attemptId);

  if (
    attempt === undefined ||
    !inspecting(attempt) ||
    attempt.inspection?.id !== input.inspectionId
  )
    return;

  endInspection(d, attempt, "lost", input.reason);
  d.notify(NotificationItem.cases.Settled.make({ attemptId: attempt.id, state: "review" }));
};

/** Delivery/recovery markers commit in the same batch as their session-machine Turn events. */
export const decideConstellationJournal = (
  record: ConstellationRecord,
  input: ConstellationJournalInput,
  ctx: ConstellationContext
): ConstellationDecision => {
  const d = new GraphDecision(record, ctx);

  if (record.graph.hostId !== ctx.hostId)
    d.reject(
      "E-OWNER",
      "Only the owning Daemon may write the journal",
      "Relay to the Lead's Host."
    );
  let companion: ReadonlyArray<DomainEvent> = [];

  switch (input.type) {
    case "inputDelivered":
      companion = inputDelivered(d, input);
      break;
    case "connection":
      connectionObserved(d, input);
      break;
    case "handoverCompleted":
      companion = handoverCompleted(d, input);
      break;
    case "settle":
      settle(d, input, ctx);
      break;
    case "nudged":
      companion = nudged(d, input, ctx);
      break;

    case "notified":
      notified(d, input);
      companion = input.turnEvents;
      break;

    case "resumeDelivery":
      expireWorkerMessages(d);

      for (const item of unqueuedLeadQuestions(d.record)) d.notify(item, true);
      break;
    case "messageResolved":
      if (!record.messages.has(input.id))
        d.reject(
          "E-MESSAGE",
          "The message is unknown or already resolved",
          "Resolve a message still in transit."
        );
      else
        d.emit(
          ConstellationEvent.cases.OperatorMessageResolved.make({ ...d.fields(), id: input.id })
        );
      break;
    case "recoveryContinued":
      companion = recoveryContinued(d, input, ctx);
      break;
    case "inspectionLost":
      inspectionLost(d, input);
      break;
    case "loopChecked":
      loopChecked(d, input);
      break;
    case "loopCheckStarted":
      loopCheckStarted(d, input);
      break;
    case "loopCheckSpawned":
      loopCheckSpawned(d, input);
      break;
    case "loopCheckSettled":
      loopCheckSettled(d, input);
      break;
  }

  // An exit can complete a Loop's dependents, as an Accept does.
  if (d.findings.length === 0 && input.type === "loopChecked") {
    advanceLoops(d);
    promote(d);
  }

  expireOnSettlement(d);

  return d.findings.length > 0
    ? { events: [], rejection: refusal(record, d.findings) }
    : { events: [...companion, ...d.events], rejection: null };
};
