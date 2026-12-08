import type { AttemptId, SessionId, Turn } from "@polaris/protocol";
import type { ResetAdmission } from "../../resources/workerAdmission.ts";
import { lastTurn, type ReadModel, type SessionRecord } from "../../store/model.ts";
import { currentLocalAssignment } from "../../store/startupSessions.ts";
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

/** A slot held by a retired or replaced Attempt no longer authorizes work for it. */
export const activeAdmissionAttempt = (
  model: ReadModel,
  sessionId: SessionId,
  admission: ResetAdmission | null,
  purpose: "native" | "reset" = "reset"
): AttemptId | null => {
  if (!admission?.eligible) return null;

  if (admission.mirrored) return admission.attemptId;

  for (const id of model.constellations.keys()) {
    const attempt = currentLocalAssignment(model, sessionId, id);

    if (
      attempt?.id === admission.attemptId &&
      (purpose === "native" || attempt.state === "working")
    )
      return attempt.id;
  }

  return null;
};

/** Keep a coordinator's seat at a quota stop; Attempt ownership stays on the Turn. */
export const resetSeatAtLimit = (model: ReadModel, turn: Turn) =>
  resolveTurnOwner(turn).kind === "session" ? coordinatorSeat(model, turn.sessionId) : null;

const canResume = (
  model: ReadModel,
  record: SessionRecord,
  turn: Turn,
  admission: ResetAdmission | null
) => {
  const owner = resolveTurnOwner(turn);

  switch (owner.kind) {
    case "ambiguous-legacy":
      return false;
    case "attempt":
      return activeAdmissionAttempt(model, turn.sessionId, admission) === owner.attemptId;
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
  assigned?: AttemptId | null
) => {
  const record = model.sessions.get(sessionId);
  const at = record?.session.limitResetsAt;

  if (record === undefined || !limitHeld(record) || at == null || !Number.isFinite(Date.parse(at)))
    return null;
  const turn = lastTurn(record);

  if (turn?.status !== "interrupted" || turn.interruptRequestedAt != null) return null;

  if (assigned !== undefined && turn.workerAttemptId !== assigned) return null;

  if (!canResume(model, record, turn, admission)) return null;

  return { at, key: `resume-at-reset:${sessionId}:${turn.id}:${at}` };
};
