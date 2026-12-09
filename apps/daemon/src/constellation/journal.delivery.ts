import {
  ConstellationEvent,
  type DomainEvent,
  type SessionId,
  type Attempt,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { inputDeliveryKey } from "../store/constellation.ts";
import { acceptedBlockInput, unblocksAttempt } from "./blocked.ts";
import { expiredMessageReason, operatorRecipients, workerMessageAttempts } from "./heldMessages.ts";
import { activeAttempt } from "./projections.ts";
import { stopLeadGates } from "./handover/gates.ts";
import type { GraphDecision } from "./decision.ts";
import type { ConstellationJournalInput } from "./journal.ts";

export const messageRecipients = (d: GraphDecision, id: string): ReadonlyArray<SessionId> => {
  const message = d.record.messages.get(id);

  if (message === undefined) {
    const blocked = d.record.graph.attempts.find((a) => acceptedBlockInput(d.record, a)?.id === id);

    if (blocked !== undefined) return [blocked.sessionId];
    const peer = d.record.peers.get(id);
    const attempt = d.record.graph.attempts.find((a) => a.id === peer?.to);

    return attempt === undefined ? [] : [attempt.sessionId];
  }

  return operatorRecipients(d.record, message);
};

type InputDelivery = Extract<ConstellationJournalInput, { type: "inputDelivered" }>;

export const unblockForInput = (
  d: GraphDecision,
  input: InputDelivery,
  attempt: Attempt,
  deferred = false
) => {
  const acceptance = acceptedBlockInput(d.record, attempt)?.id === input.id;
  const leadMessage = unblocksAttempt(d.record, attempt, input.id);

  if (!acceptance && !leadMessage) {
    d.reject(
      "E-UNBLOCK-INPUT",
      "This input does not address the blocked Attempt after its block",
      "Send a new Lead message to this worker after the Attempt blocked."
    );

    return false;
  }

  if (
    attempt.hostId === d.record.graph.hostId &&
    !input.turnEvents.some(
      (e) => Predicate.isTagged(e, "TurnStarted") && e.turn.sessionId === attempt.sessionId
    )
  ) {
    d.reject(
      "E-UNBLOCK-TURN",
      "Unblocking requires the worker's TurnStarted",
      "Commit the unblock marker and Turn atomically."
    );

    return false;
  }

  const fields: Omit<Extract<ConstellationEvent, { _tag: "AttemptUnblocked" }>, "_tag"> = {
    ...d.fields(),
    attemptId: attempt.id,
    attemptRevision: attempt.revision + 1,
    cause: acceptance ? "Accepted" : "Lead",
    at: d.ctx.now,
  };

  d.emit(
    ConstellationEvent.cases.AttemptUnblocked.make(
      deferred ? { ...fields, queuedInputId: input.id } : fields
    )
  );

  return true;
};

const recordReceipt = (d: GraphDecision, input: InputDelivery) => {
  const { id, sessionId, turnId } = input;
  const receipt = { ...d.fields(), id, sessionId, at: d.ctx.now };

  d.emit(
    ConstellationEvent.cases.WorkerInputDelivered.make(
      turnId === undefined ? receipt : { ...receipt, turnId }
    )
  );
};

const closeDelivered = (d: GraphDecision, id: string, recipients: ReadonlyArray<SessionId>) => {
  const message = d.record.messages.get(id);

  if (message === undefined) return;
  const reason = expiredMessageReason(d.record, message);

  if (
    reason !== null ||
    recipients.every((s) => d.record.inputDeliveries.has(inputDeliveryKey(id, s)))
  )
    d.emit(ConstellationEvent.cases.OperatorMessageResolved.make({ ...d.fields(), id, reason }));
};

const obsolete = (d: GraphDecision, { id, sessionId }: InputDelivery) => {
  if (d.record.inputDeliveries.has(inputDeliveryKey(id, sessionId))) return true;
  const pending = d.record.messages.get(id);

  // A late acknowledgement from an expired transmission cannot revive the message.
  if (pending === undefined) {
    const peer = d.record.peers.get(id);

    return peer !== undefined
      ? d.record.graph.attempts.some(
          (a) => a.id === peer.to && a.sessionId === sessionId && !activeAttempt(a)
        )
      : (d.record.messageTargets.get(id) ?? []).includes(sessionId) &&
          d.record.sentMessages.has(id);
  }

  return workerMessageAttempts(d.record, pending).some(
    (a) => a.sessionId === sessionId && !activeAttempt(a)
  );
};

export const inputDelivered = (d: GraphDecision, input: InputDelivery) => {
  if (obsolete(d, input)) return [];
  const recipients = messageRecipients(d, input.id);

  if (!recipients.includes(input.sessionId)) {
    d.reject(
      "E-MESSAGE-TARGET",
      "The input does not belong to this Session",
      "Keep it queued for its intended recipient."
    );

    return [];
  }

  const attempt = d.record.graph.attempts.findLast(
    (a) => a.sessionId === input.sessionId && a.state === "blocked"
  );

  const localSteer = input.turnId !== undefined && input.turnEvents.length === 0;

  if (attempt !== undefined && !localSteer && !unblockForInput(d, input, attempt)) return [];

  recordReceipt(d, input);
  closeDelivered(d, input.id, recipients);

  return input.turnEvents;
};

export const connectionObserved = (
  d: GraphDecision,
  input: Extract<ConstellationJournalInput, { type: "connection" }>
) => {
  const attempt = d.record.graph.attempts.find((a) => a.id === input.attemptId);

  if (attempt === undefined || !activeAttempt(attempt)) return;

  if (input.offline && !d.record.stale.has(attempt.id))
    d.emit(
      ConstellationEvent.cases.AttemptStale.make({
        ...d.fields(),
        attemptId: attempt.id,
        hostId: attempt.hostId,
        at: d.ctx.now,
      })
    );

  if (!input.offline && d.record.stale.has(attempt.id))
    d.emit(
      ConstellationEvent.cases.AttemptFresh.make({
        ...d.fields(),
        attemptId: attempt.id,
        at: d.ctx.now,
      })
    );
};

export const handoverCompleted = (
  d: GraphDecision,
  input: Extract<ConstellationJournalInput, { type: "handoverCompleted" }>
): ReadonlyArray<DomainEvent> => {
  const request = d.record.handoverRequest;

  if (
    request?.requestId !== input.requestId ||
    request.from !== d.record.graph.leadSessionId ||
    d.record.graph.state === "completed" ||
    d.record.graph.state === "archived"
  )
    return [];
  const to = d.ctx.newLeadSessionId;

  if (
    to === null ||
    to === request.from ||
    d.ctx.occupiedSessions.has(to) ||
    d.record.graph.attempts.some((a) => activeAttempt(a) && a.sessionId === to)
  ) {
    d.reject(
      "E-LEAD",
      "Handover requires a fresh Lead Session",
      "Prepare a fresh Session in the same checkout."
    );

    return [];
  }

  if (
    !input.turnEvents.some((e) => Predicate.isTagged(e, "TurnStarted") && e.turn.sessionId === to)
  ) {
    d.reject(
      "E-HANDOVER-TURN",
      "Handover requires the new Lead's first Turn",
      "Commit the header Turn with LeadChanged."
    );

    return [];
  }

  stopLeadGates(d);

  d.emit(
    ConstellationEvent.cases.LeadChanged.make({
      ...d.fields(),
      from: request.from,
      to,
      summary: input.summary,
      requestId: request.requestId,
    })
  );

  return input.turnEvents;
};
