import type { AttemptId, SessionId, Turn } from "@polaris/protocol";
import type { ResetAdmission } from "../../resources/workerAdmission.ts";
import { lastTurn, type ReadModel, type SessionRecord } from "../../store/model.ts";
import { currentLocalAssignment } from "../../store/startupSessions.ts";
import { limitHeld } from "./limitHeld.ts";
import { resolveTurnOwner } from "./turnOwner.ts";
import { resetTime } from "./resetTime.ts";

const SESSION = "session";

const coordinatorRole = (
  lead: SessionId,
  navigator: SessionId | null | undefined,
  id: SessionId
) => {
  if (lead === id) return "lead";

  return navigator === id ? "navigator" : null;
};

const coordinatorSeat = (model: ReadModel, sessionId: SessionId) => {
  let seat: { key: string; paused: boolean } | null = null;

  for (const { graph } of model.constellations.values()) {
    if (graph.state === "completed" || graph.state === "archived") continue;
    const role = coordinatorRole(graph.leadSessionId, graph.navigatorSessionId, sessionId);

    if (role === null) continue;
    const key = `${role}:${graph.id}`;

    if (graph.state === "paused") return { key: seat?.key ?? key, paused: true };
    seat ??= { key, paused: false };
  }

  return seat;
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

  for (const [id, { graph }] of model.constellations) {
    if (purpose === "reset" && graph.state === "paused") continue;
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
  resolveTurnOwner(turn).kind === "session"
    ? (coordinatorSeat(model, turn.sessionId)?.key ?? null)
    : null;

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
      const coordinator = coordinatorSeat(model, turn.sessionId);

      if (coordinator?.paused) return false;
      const seat = coordinator?.key ?? SESSION;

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

  if (record === undefined || !limitHeld(record)) return null;
  const turn = lastTurn(record);

  if (turn?.status !== "interrupted" || turn.interruptRequestedAt != null || turn.endedAt === null)
    return null;
  const endedAt = Date.parse(turn.endedAt);
  const at = resetTime(record.session.limitResetsAt, endedAt);

  if (at === null || (assigned !== undefined && turn.workerAttemptId !== assigned)) return null;

  if (!canResume(model, record, turn, admission)) return null;

  return { at, endedAt, turnId: turn.id, key: JSON.stringify([turn.id, endedAt, at]) };
};
