import type { SessionId } from "@polaris/protocol";
import type { ResetAdmission } from "../../resources/workerAdmission.ts";
import { lastTurn, type ReadModel } from "../../store/model.ts";
import { limitHeld } from "./limitHeld.ts";

const currentLocalSeat = (model: ReadModel, sessionId: SessionId, admitted: boolean): boolean => {
  for (const { graph, stale } of model.constellations.values()) {
    if (graph.state === "completed" || graph.state === "archived") continue;

    if (graph.leadSessionId === sessionId || graph.navigatorSessionId === sessionId) return true;

    if (!admitted) continue;
    const attempt = graph.attempts.findLast((a) => a.sessionId === sessionId);

    if (
      attempt?.state === "working" &&
      !stale.has(attempt.id) &&
      graph.attempts.findLast((a) => a.taskId === attempt.taskId)?.id === attempt.id
    )
      return true;
  }

  return false;
};

/** The Continue the folded Session is due, rechecked under the commit lock after admission. */
export const resumeDue = (model: ReadModel, sessionId: SessionId, admission: ResetAdmission) => {
  const record = model.sessions.get(sessionId);

  const at = record?.session.limitResetsAt;

  if (record === undefined || !limitHeld(record) || at == null || !Number.isFinite(Date.parse(at)))
    return null;
  const { session } = record;
  const turn = lastTurn(record);

  if (turn === undefined || turn.status !== "interrupted") return null;

  if (
    !session.resumeAtReset &&
    admission !== "mirrored" &&
    !currentLocalSeat(model, sessionId, admission === "local")
  )
    return null;

  return {
    at,
    key: `resume-at-reset:${session.id}:${turn.id}:${at}`,
  };
};
