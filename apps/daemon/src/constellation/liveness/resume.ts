import type { AttemptId, SessionId } from "@polaris/protocol";
import type { ResetAdmission } from "../../resources/workerAdmission.ts";
import { lastTurn, type ReadModel } from "../../store/model.ts";
import { limitHeld } from "./limitHeld.ts";

const SESSION = "session";

const workerSeat = (id: AttemptId) => `worker:${id}`;

const coordinatorSeat = (model: ReadModel, sessionId: SessionId): string | null => {
  for (const { graph } of model.constellations.values()) {
    if (graph.state === "completed" || graph.state === "archived") continue;

    if (graph.leadSessionId === sessionId) return `lead:${graph.id}`;

    if (graph.navigatorSessionId === sessionId) return `navigator:${graph.id}`;
  }

  return null;
};

const currentLocalWorker = (model: ReadModel, sessionId: SessionId, attemptId: AttemptId) => {
  for (const { graph, stale } of model.constellations.values()) {
    if (graph.state === "completed" || graph.state === "archived") continue;
    const attempt = graph.attempts.findLast((a) => a.sessionId === sessionId);

    if (
      attempt?.id === attemptId &&
      attempt.state === "working" &&
      !stale.has(attempt.id) &&
      graph.attempts.findLast((a) => a.taskId === attempt.taskId)?.id === attempt.id
    )
      return true;
  }

  return false;
};

/** Persist the seat, rather than inferring it again once the assignment may be gone. */
export const resetSeatAtLimit = (
  model: ReadModel,
  sessionId: SessionId,
  admission: ResetAdmission | null
): string | null =>
  admission === null ? coordinatorSeat(model, sessionId) : workerSeat(admission.attemptId);

const eligibleSeat = (model: ReadModel, sessionId: SessionId, admission: ResetAdmission | null) => {
  if (admission === null) return coordinatorSeat(model, sessionId) ?? SESSION;

  return admission.eligible &&
    (admission.mirrored || currentLocalWorker(model, sessionId, admission.attemptId))
    ? workerSeat(admission.attemptId)
    : null;
};

/** The Continue the folded Session is due, rechecked under the commit lock after admission. */
export const resumeDue = (
  model: ReadModel,
  sessionId: SessionId,
  admission: ResetAdmission | null
) => {
  const record = model.sessions.get(sessionId);
  const at = record?.session.limitResetsAt;

  if (record === undefined || !limitHeld(record) || at == null || !Number.isFinite(Date.parse(at)))
    return null;
  const { session } = record;
  const turn = lastTurn(record);

  if (turn?.status !== "interrupted" || turn.interruptRequestedAt != null) return null;
  const seat = eligibleSeat(model, sessionId, admission);

  if (seat === null || (record.limitResetSeat != null && seat !== record.limitResetSeat))
    return null;

  if (record.limitResetSeat == null && admission !== null) return null;

  if (seat === SESSION && !session.resumeAtReset) return null;

  return { at, key: `resume-at-reset:${session.id}:${turn.id}:${at}` };
};
