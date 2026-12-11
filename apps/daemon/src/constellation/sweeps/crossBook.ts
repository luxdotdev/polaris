/**
 * Whether an Agent Session may read another checkout's book (ADR 0146), and which Sweeps such a
 * read leaves out. Fails closed: a session this Host does not hold is confined.
 */
import type { SessionId, Sweep } from "@polaris/protocol";
import { Data } from "effect";
import type { ReadModel } from "../../store/model.ts";
import { type Contribution, pairingVisibility, runningRounds } from "./visibility.ts";

export type CrossBookAccess = Data.TaggedEnum<{
  /** A paired-Sweep worker of a running Round, or a Subagent under one: its own view only. */
  Confined: Record<never, never>;
  /**
   * `held`: a Sweep of a Round still running anywhere; `heldContribution`: a change such a
   * Round's pair wrote to any record. No agent reads either across books.
   */
  Open: {
    readonly held: (sweep: Sweep) => boolean;
    readonly heldContribution: (by: Contribution) => boolean;
  };
}>;

export const CrossBookAccess = Data.taggedEnum<CrossBookAccess>();

/** A pair of a running review Task: it works alone until the review settles (ADR 0123). */
const pairing = (model: ReadModel, sessionId: SessionId) =>
  pairingVisibility(model.constellations, sessionId).sides.length > 0;

export const crossBookAccess = (model: ReadModel, sessionId: SessionId): CrossBookAccess => {
  const session = model.sessions.get(sessionId)?.session;

  if (session === undefined || pairing(model, sessionId)) return CrossBookAccess.Confined();
  const parent = session.subagent?.parentSessionId;

  // A Subagent reads with its parent's confinement; one whose parent is gone is confined.
  if (parent !== undefined && (!model.sessions.has(parent) || pairing(model, parent)))
    return CrossBookAccess.Confined();
  const running = runningRounds(model.constellations);

  return CrossBookAccess.Open({ held: running.sweep, heldContribution: running.contribution });
};

/**
 * The session whose paired-Sweep visibility a session reads with: a Subagent's parent while
 * that parent is a pair of a running review, else the session itself.
 */
export const visibilitySession = (model: ReadModel, sessionId: SessionId): SessionId => {
  const parent = model.sessions.get(sessionId)?.session.subagent?.parentSessionId;

  return parent !== undefined && pairing(model, parent) ? parent : sessionId;
};
