/**
 * Operator messages held for a Task's next Attempt (ENG-1145). `OperatorMessageHeld` records the
 * hold; the decision that starts the Task's next Attempt records `OperatorMessageRouted` with the
 * recipient Session before anything is sent, so only that Session's acknowledgement resolves it.
 */
import { ConstellationEvent, MessageHold, MessageRoute, type TaskId } from "@polaris/protocol";
import type { Attempt, SessionId } from "@polaris/protocol";
import { Predicate } from "effect";
import type { ConstellationRecord, MessageHoldState } from "../store/constellation.ts";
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

/**
 * A routed message whose Attempt has since settled: it may already be on its way, so it is not
 * sent again, and its recipient's acknowledgement still resolves it.
 */
export const awaitingAcknowledgement = (record: ConstellationRecord, id: string) => {
  const route = record.holds.get(id)?.route?.route;

  if (route === undefined) return false;
  const attemptId = MessageRoute.match(route, { Attempt: (r) => r.attemptId });
  const attempt = record.graph.attempts.find((a) => a.id === attemptId);

  return attempt === undefined || !activeAttempt(attempt);
};

/** The Sessions an operator message goes to: the Lead, or the recipients folded from events. */
export const operatorRecipients = (
  record: ConstellationRecord,
  message: OperatorMessage
): ReadonlyArray<SessionId> =>
  Predicate.isTagged(message.target, "Lead")
    ? [record.graph.leadSessionId]
    : (record.messageTargets.get(message.id) ?? []);

/** How status reads a message in transit: held, awaiting an acknowledgement, or on its way. */
export const transitState = (record: ConstellationRecord, id: string) => {
  const state = record.holds.get(id);

  if (state === undefined) return "in transit";

  if (state.route === null) return `held for ${heldTask(state)}'s next Attempt`;

  return awaitingAcknowledgement(record, id)
    ? "routed to an Attempt that has settled; awaiting its acknowledgement"
    : "in transit";
};
