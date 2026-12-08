import type { AttemptId, Turn } from "@polaris/protocol";
import type { ReadModel } from "../../store/model.ts";

export type TurnOwner =
  | { readonly kind: "attempt"; readonly attemptId: AttemptId }
  | { readonly kind: "ambiguous-worker" }
  | { readonly kind: "session" };

/** Historical assignments establish ambiguity, never the identity of this Turn's Attempt. */
export const resolveTurnOwner = (
  model: ReadModel,
  turn: Pick<Turn, "sessionId" | "workerAttemptId">,
  remoteWorkerHistory = false
): TurnOwner => {
  const { sessionId, workerAttemptId } = turn;

  if (workerAttemptId === null) return { kind: "session" };

  if (workerAttemptId !== undefined) return { kind: "attempt", attemptId: workerAttemptId };

  const worker = model.sessions.get(sessionId)?.session.worker;

  if (
    remoteWorkerHistory ||
    (worker != null && worker.role !== "inspector") ||
    [...model.constellations.values()].some(({ graph }) =>
      graph.attempts.some((attempt) => attempt.sessionId === sessionId)
    )
  )
    return { kind: "ambiguous-worker" };

  return { kind: "session" };
};
