/**
 * Sessions that may schedule nothing now, whatever Grant they hold (ADR 0145): a pair of a
 * running paired Sweep works alone until it settles, and an Inspector only gives its verdict.
 */
import { inspecting, type SessionId } from "@polaris/protocol";
import { pairingVisibility } from "../constellation/sweeps/visibility.ts";
import type { ReadModel } from "../store/model.ts";

const inspects = (model: ReadModel, sessionId: SessionId) =>
  [...model.constellations.values()].some(({ graph }) =>
    graph.attempts.some(
      (attempt) => attempt.inspection?.sessionId === sessionId && inspecting(attempt)
    )
  );

/** Why `sessionId` may make, change, resume or run no Schedule now; null when it may. */
export const scheduleWithheld = (model: ReadModel, sessionId: SessionId): string | null => {
  const reviews = pairingVisibility(model.constellations, sessionId).sides.map((s) => s.review);

  if (reviews.length > 0)
    return `This session is a pair of ${reviews.join(", ")}'s paired Sweeps and works alone until they settle: it can't schedule work.`;

  return inspects(model, sessionId)
    ? "This session is an Inspector: it gives its verdict and schedules nothing."
    : null;
};
