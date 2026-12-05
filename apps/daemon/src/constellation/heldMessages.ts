/**
 * Operator messages held for a Task's next Attempt (ENG-1145). A message to a worker whose
 * Attempt has settled waits in the fold and goes to the Task's next active Attempt; nothing
 * but the folded graph decides where it goes, so a held message survives a Daemon restart.
 */
import type { Attempt, ConstellationEvent, SessionId, TaskId } from "@polaris/protocol";
import { MessageTarget } from "@polaris/protocol";
import type { ConstellationRecord } from "../store/constellation.ts";
import { activeAttempt } from "./projections.ts";

type OperatorMessage = Extract<ConstellationEvent, { _tag: "OperatorMessageSent" }>;

/** Where a held message waits: the Task, and the settled Attempt it was sent to. */
export interface MessageHold {
  readonly taskId: TaskId;
  readonly after: Attempt["id"];
}

/** The Task's live Attempt that follows `after`, if one has started. */
const nextAttempt = (record: ConstellationRecord, hold: MessageHold) => {
  const attempts = record.graph.attempts;
  const from = attempts.findIndex((a) => a.id === hold.after);
  const latest = attempts.findLast((a) => a.taskId === hold.taskId);

  if (latest === undefined || attempts.indexOf(latest) <= from || !activeAttempt(latest))
    return undefined;

  return latest;
};

/** The hold a worker message is under: its Attempt is no longer live; null when it is. */
export const messageHold = (
  record: ConstellationRecord,
  message: OperatorMessage
): MessageHold | null =>
  MessageTarget.match(message.target, {
    Lead: () => null,
    All: () => null,
    Worker: ({ attemptId }) => {
      const target = record.graph.attempts.find((a) => a.id === attemptId);

      if (target === undefined || activeAttempt(target)) return null;

      return { taskId: target.taskId, after: target.id };
    },
  });

/**
 * The Sessions an operator message goes to now. A held message goes to the Task's next live
 * Attempt once it starts, and to no one before; the rest keep the recipients folded when sent.
 */
export const operatorRecipients = (
  record: ConstellationRecord,
  message: OperatorMessage
): ReadonlyArray<SessionId> => {
  if (MessageTarget.guards.Lead(message.target)) return [record.graph.leadSessionId];
  const hold = messageHold(record, message);

  if (hold === null) return record.messageTargets.get(message.id) ?? [];
  const next = nextAttempt(record, hold);

  return next === undefined ? [] : [next.sessionId];
};

/** Live workers by Task id, for a refusal that has to name who can hear a message now. */
export const liveWorkers = (record: ConstellationRecord): string => {
  const live = record.graph.attempts.filter(activeAttempt).map((a) => a.taskId);

  return live.length === 0 ? "none" : [...new Set(live)].join(", ");
};
