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

/**
 * A session and its Subagent parents, nearest first; null when a link is not on this Host, the
 * chain is longer than `MAX_DEPTH` links, or it loops.
 */
const chainOf = (model: ReadModel, sessionId: SessionId): ReadonlyArray<SessionId> | null => {
  const chain: Array<SessionId> = [];
  let current = sessionId;

  for (let depth = 0; depth <= MAX_DEPTH; depth++) {
    const session = model.sessions.get(current)?.session;

    if (session === undefined || chain.includes(current)) return null;
    chain.push(current);
    const parent = session.subagent?.parentSessionId;

    if (parent === undefined) return chain;
    current = parent;
  }

  return null;
};

/** Confined when any link of the chain is a running pair, or the chain can't be followed. */
export const crossBookAccess = (model: ReadModel, sessionId: SessionId): CrossBookAccess => {
  const chain = chainOf(model, sessionId);

  if (chain === null || chain.some((link) => pairing(model, link)))
    return CrossBookAccess.Confined();
  const running = runningRounds(model.constellations);

  return CrossBookAccess.Open({ held: running.sweep, heldContribution: running.contribution });
};

/**
 * The session whose paired-Sweep visibility `sessionId` reads and writes with: the nearest
 * running pair in its Subagent chain, else the chain's top. A chain this Host can't follow
 * (a parent it doesn't hold, too long, a loop) gives the session itself, and is confined.
 */
export const visibilitySession = (model: ReadModel, sessionId: SessionId): SessionId => {
  const chain = chainOf(model, sessionId);

  if (chain === null) return sessionId;

  return chain.find((link) => pairing(model, link)) ?? chain.at(-1) ?? sessionId;
};
