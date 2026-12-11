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

/** A Subagent's chain of parents ends within this many links; a longer one is treated as unknown. */
const MAX_DEPTH = 8;

/** The top of a session's Subagent chain; null when a link is not on this Host, or it loops. */
const rootOf = (model: ReadModel, sessionId: SessionId): SessionId | null => {
  let current = sessionId;

  for (let depth = 0; depth <= MAX_DEPTH; depth++) {
    const session = model.sessions.get(current)?.session;

    if (session === undefined) return null;
    const parent = session.subagent?.parentSessionId;

    if (parent === undefined) return current;
    current = parent;
  }

  return null;
};

export const crossBookAccess = (model: ReadModel, sessionId: SessionId): CrossBookAccess => {
  const root = rootOf(model, sessionId);

  if (root === null || pairing(model, root)) return CrossBookAccess.Confined();
  const running = runningRounds(model.constellations);

  return CrossBookAccess.Open({ held: running.sweep, heldContribution: running.contribution });
};

/**
 * The session whose paired-Sweep visibility `sessionId` reads and writes with: the top of its
 * Subagent chain, so a Subagent under a pair is the pair. A chain that leaves this Host stops at
 * its last known link; a session the Host doesn't hold is itself (callers refuse it as NotFound).
 */
export const visibilitySession = (model: ReadModel, sessionId: SessionId): SessionId => {
  let current = sessionId;

  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const parent = model.sessions.get(current)?.session.subagent?.parentSessionId;

    if (parent === undefined) return current;
    current = parent;
  }

  return current;
};
