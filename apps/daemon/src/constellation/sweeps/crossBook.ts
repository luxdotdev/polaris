/**
 * Whether an Agent Session may read another checkout's book (ADR 0146), and which Sweeps such a
 * read leaves out. Fails closed: a session this Host does not hold is confined.
 */
import type { SessionId, Sweep } from "@polaris/protocol";
import { Data } from "effect";
import type { ReadModel } from "../../store/model.ts";
import { type Contribution, pairingVisibility, runningRounds, sessionChain } from "./visibility.ts";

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

/** Confined when any link of the chain is a running pair, or the chain can't be followed. */
export const crossBookAccess = (model: ReadModel, sessionId: SessionId): CrossBookAccess => {
  const chain = sessionChain(model.sessions, sessionId);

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
  const chain = sessionChain(model.sessions, sessionId);

  if (chain === null) return sessionId;

  return chain.find((link) => pairing(model, link)) ?? chain.at(-1) ?? sessionId;
};
