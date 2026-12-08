import type { AttemptId, SessionId, Turn } from "@polaris/protocol";
import type { ResetAdmission } from "../../resources/workerAdmission.ts";
import { lastTurn, type ReadModel, type SessionRecord } from "../../store/model.ts";
import { limitHeld } from "./limitHeld.ts";
import { resolveTurnOwner } from "./turnOwner.ts";

const SESSION = "session";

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

/** Keep a coordinator's seat at a quota stop; Attempt ownership stays on the Turn. */
export const resetSeatAtLimit = (model: ReadModel, turn: Turn, remoteWorkerHistory: boolean) =>
  resolveTurnOwner(model, turn, remoteWorkerHistory).kind === "session"
    ? coordinatorSeat(model, turn.sessionId)
    : null;

const canResume = (
  model: ReadModel,
  record: SessionRecord,
  turn: Turn,
  admission: ResetAdmission | null,
  remoteWorkerHistory: boolean
) => {
  const owner = resolveTurnOwner(model, turn, remoteWorkerHistory);

  switch (owner.kind) {
    case "ambiguous-worker":
      return false;
    case "attempt":
      return (
        admission?.attemptId === owner.attemptId &&
        admission.eligible &&
        (admission.mirrored || currentLocalWorker(model, turn.sessionId, owner.attemptId))
      );
    case "session": {
      if (admission !== null) return false;
      const seat = coordinatorSeat(model, turn.sessionId) ?? SESSION;

      if (record.limitResetSeat != null && seat !== record.limitResetSeat) return false;

      return seat !== SESSION || record.session.resumeAtReset;
    }
  }
};

/** The Continue the folded Session is due, rechecked under the commit lock after admission. */
export const resumeDue = (
  model: ReadModel,
  sessionId: SessionId,
  admission: ResetAdmission | null,
  remoteWorkerHistory: boolean
) => {
  const record = model.sessions.get(sessionId);
  const at = record?.session.limitResetsAt;

  if (record === undefined || !limitHeld(record) || at == null || !Number.isFinite(Date.parse(at)))
    return null;
  const turn = lastTurn(record);

  if (turn?.status !== "interrupted" || turn.interruptRequestedAt != null) return null;

  if (!canResume(model, record, turn, admission, remoteWorkerHistory)) return null;

  return { at, key: `resume-at-reset:${sessionId}:${turn.id}:${at}` };
};
