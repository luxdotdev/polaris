/**
 * Frequent's ranking from this device's intentional visits (ADR 0140: Client state, never sent
 * to the Daemon). Owned by S (ENG-1357); stubs.
 */

/** A visit counts once the place stayed in view this long. */
export const INTENTIONAL_VISIT_MS = 5000;

/** Visit times per item id, epoch ms, newest last. */
export type VisitLog = Readonly<Record<string, ReadonlyArray<number>>>;

export const EMPTY_VISITS: VisitLog = {};

export const recordVisit = (log: VisitLog, _id: string, _at: number): VisitLog => log;

export const frecencyScores = (_log: VisitLog, _now: number): ReadonlyMap<string, number> =>
  new Map();
