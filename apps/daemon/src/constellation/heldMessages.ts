/**
 * Operator messages held for a Task's next Attempt (ENG-1145). `OperatorMessageHeld` records the
 * hold; the decision that starts the Task's next Attempt records `OperatorMessageRouted` with the
 * recipient Session before anything is sent, so only that Session's acknowledgement resolves it.
 */
import { ConstellationEvent, MessageHold, MessageRoute, type TaskId } from "@polaris/protocol";
import type { Attempt, SessionId } from "@polaris/protocol";
import { Predicate } from "effect";
import {
  inputDeliveryKey,
  type ConstellationRecord,
  type MessageHoldState,
} from "../store/constellation.ts";
import type { GraphDecision } from "./decision.ts";
import { activeAttempt } from "./projections.ts";

type OperatorMessage = Extract<ConstellationEvent, { _tag: "OperatorMessageSent" }>;

/** How many messages a Task may hold for its next Attempt before more are refused. */
export const HELD_PER_TASK = 5;

const heldTask = (state: MessageHoldState) =>
  MessageHold.match(state.hold, { NextAttempt: ({ taskId }) => taskId });

/** The held messages still waiting for `taskId`'s next Attempt, by id. */
export const waitingFor = (record: ConstellationRecord, taskId: TaskId): ReadonlyArray<string> =>
  [...record.holds].flatMap(([id, state]) =>
    state.route === null && heldTask(state) === taskId ? [id] : []
  );

/** Live workers by Task id, for a refusal that has to name who can hear a message now. */
export const liveWorkers = (record: ConstellationRecord): string => {
  const live = [...new Set(record.graph.attempts.filter(activeAttempt).map((a) => a.taskId))];

  return live.length === 0 ? "none" : live.join(", ");
};

/** Hold a message just sent to `taskId`'s settled `after` Attempt for the Task's next one. */
export const holdForNextAttempt = (d: GraphDecision, id: string, after: Attempt) =>
  d.emit(
    ConstellationEvent.cases.OperatorMessageHeld.make({
      ...d.fields(),
      id,
      hold: MessageHold.cases.NextAttempt.make({ taskId: after.taskId, after: after.id }),
    })
  );

/** Route the Task's held messages to `attempt`, in the decision that starts it. */
export const routeHeld = (d: GraphDecision, attempt: Attempt) => {
  for (const id of waitingFor(d.record, attempt.taskId))
    d.emit(
      ConstellationEvent.cases.OperatorMessageRouted.make({
        ...d.fields(),
        id,
        sessionId: attempt.sessionId,
        route: MessageRoute.cases.Attempt.make({ attemptId: attempt.id }),
      })
    );
};

/** Close the Task's held messages with a reason when it is canceled: no Attempt will hear them. */
export const releaseHeld = (d: GraphDecision, taskId: TaskId) => {
  for (const id of waitingFor(d.record, taskId))
    d.emit(
      ConstellationEvent.cases.OperatorMessageResolved.make({
        ...d.fields(),
        id,
        reason: `Task ${taskId} was canceled before its next Attempt, so the held message was not delivered.`,
      })
    );
};

/** The actual Attempt recipients, never a later Attempt reusing the same Session. */
export const workerMessageAttempts = (record: ConstellationRecord, message: OperatorMessage) => {
  const state = record.holds.get(message.id);
  const target = message.target;
  const route = state?.route?.route;

  if (state?.route === null) return [];

  const ids =
    route !== undefined
      ? [MessageRoute.match(route, { Attempt: ({ attemptId }) => attemptId })]
      : Predicate.isTagged(target, "Worker")
        ? [target.attemptId]
        : (record.broadcastAttempts.get(message.id) ?? []);

  return record.graph.attempts.filter((a) => ids.includes(a.id));
};

/** Undelivered operator messages for this exact Attempt, including answers and amendments. */
export const pendingWorkerMessages = (record: ConstellationRecord, attempt: Attempt) =>
  [...record.messages.values()].filter(
    (m) =>
      !record.inputDeliveries.has(inputDeliveryKey(m.id, attempt.sessionId)) &&
      workerMessageAttempts(record, m).some((a) => a.id === attempt.id)
  );

export const expiredMessageReason = (record: ConstellationRecord, message: OperatorMessage) => {
  const undelivered = workerMessageAttempts(record, message).filter(
    (a) => !record.inputDeliveries.has(inputDeliveryKey(message.id, a.sessionId))
  );

  if (undelivered.length === 0 || undelivered.some(activeAttempt)) return null;

  return `Message ${message.id} expired before delivery; the recipient Attempt settled (${undelivered.map((a) => a.taskId).join(", ")}).`;
};

export const expireWorkerMessages = (d: GraphDecision) => {
  for (const message of d.record.messages.values()) {
    const reason = expiredMessageReason(d.record, message);

    if (reason !== null)
      d.emit(
        ConstellationEvent.cases.OperatorMessageResolved.make({
          ...d.fields(),
          id: message.id,
          reason,
        })
      );
  }
};

export const expireOnSettlement = (d: GraphDecision) => {
  if (
    d.events.some(
      (e) =>
        Predicate.isTagged(e, "AttemptAccepted") ||
        Predicate.isTagged(e, "AttemptRejected") ||
        Predicate.isTagged(e, "AttemptSettled")
    )
  )
    expireWorkerMessages(d);
};

/** The Sessions an operator message goes to: the Lead, or the recipients folded from events. */
export const operatorRecipients = (
  record: ConstellationRecord,
  message: OperatorMessage
): ReadonlyArray<SessionId> =>
  Predicate.isTagged(message.target, "Lead")
    ? [record.graph.leadSessionId]
    : (record.messageTargets.get(message.id) ?? []);

/** An in-transit message calls out a worker who claimed before receiving it. */
export const transitState = (record: ConstellationRecord, id: string) => {
  const state = record.holds.get(id);

  if (state?.route === null) return `held for ${heldTask(state)}'s next Attempt`;
  const message = record.messages.get(id);

  if (message === undefined) return "in transit";

  if (expiredMessageReason(record, message) !== null) return "expired undelivered";

  const reviewing = workerMessageAttempts(record, message).filter(
    (a) => a.state === "review" && !record.inputDeliveries.has(inputDeliveryKey(id, a.sessionId))
  );

  return reviewing.length === 0
    ? "in transit"
    : `undelivered after claim (${reviewing.map((a) => a.taskId).join(", ")}); expires when the Attempt settles`;
};
