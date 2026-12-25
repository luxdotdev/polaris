/**
 * The second party to a pre-existing label (ADR 0129, V-76): a labelled record leaves a Loop's
 * count only once another session found it in the same Round, or the Constellation's Lead agreed.
 */
import {
  type Constellation,
  type LabelParty,
  type SessionId,
  type Sweep,
  type TaskId,
  type Vulnerability,
} from "@polaris/protocol";
import { sameChain } from "../constellation/sweeps/index.ts";
import type { ReadModel } from "../store/model.ts";
import { firstSweepOf, type VulnerabilityBook } from "../store/vulnerabilities.ts";
import { countsInLoop } from "./scope.ts";

interface Finder {
  readonly sessionId: SessionId;
  readonly round: number;
}

/** Who swept for this Loop and in which Round; undefined for a report, or with no Round stamped. */
const finderOf = (sweep: Sweep, counts: (sweep: Sweep) => boolean): Finder | undefined => {
  const round = sweep.pairing == null ? sweep.loopOrigin?.round : sweep.pairing.round;

  return sweep.sessionId === null || sweep.source !== null || round == null || !counts(sweep)
    ? undefined
    : { sessionId: sweep.sessionId, round };
};

/** `v` and the records merged into it, each to be agreed on its own; undefined when one is missing. */
const membersOf = (book: VulnerabilityBook, v: Vulnerability) => {
  const merged = v.merged.flatMap((id) => book.vulnerabilities.get(id) ?? []);

  return merged.length === v.merged.length ? [v, ...merged] : undefined;
};

/** The Sweeps that found `v` itself: a merge brings credits, not a second find. */
const ownSweeps = (book: VulnerabilityBook, v: Vulnerability) => {
  const brought = new Set(
    v.merged.flatMap((id) => book.vulnerabilities.get(id)?.credits.map((c) => c.sweepId) ?? [])
  );

  return v.credits.flatMap(({ sweepId }) => {
    const sweep = brought.has(sweepId) ? undefined : book.sweeps.get(sweepId);

    return sweep === undefined ? [] : [sweep];
  });
};

/**
 * Who agreed with `v`'s label for the Loop `loop` of `graph`, or null: then the record counts. The
 * label itself is not checked here; anything that can't be told agrees with nothing.
 */
export const labelAgreement = (
  model: ReadModel,
  book: VulnerabilityBook,
  graph: Constellation,
  loop: TaskId
) => {
  const counts = countsInLoop(model, graph, loop);

  const foundTwice = (v: Vulnerability) => {
    const first = firstSweepOf(v);
    const recorder = first === undefined ? undefined : book.sweeps.get(first)?.sessionId;

    if (recorder == null) return false;
    const finders = ownSweeps(book, v).flatMap((sweep) => finderOf(sweep, counts) ?? []);

    const rounds = new Set(
      finders.filter((f) => f.sessionId === recorder).map(({ round }) => round)
    );

    return finders.some(
      (f) => rounds.has(f.round) && !sameChain(model.sessions, recorder, f.sessionId)
    );
  };

  return (v: Vulnerability): LabelParty | null => {
    if (v.labelAgreement?.lead.constellationId === graph.id) return "lead";

    return membersOf(book, v)?.every(foundTwice) === true ? "session" : null;
  };
};
