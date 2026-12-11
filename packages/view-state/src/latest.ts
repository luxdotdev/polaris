/**
 * Latest wins: of the requests for one slot (a subject, a record), only the newest one's answer
 * counts. An answer whose request is no longer current, or whose slot was cancelled, is dropped.
 */
import { Option } from "effect";

/** One request for a slot; current until a newer `begin` or a `cancel` for that slot. */
export interface Ticket<S> {
  readonly slot: S;
  readonly generation: number;
}

export interface Latest<S> {
  /** Starts a request for `slot`, superseding any before it. */
  readonly begin: (slot: S) => Ticket<S>;
  readonly isCurrent: (ticket: Ticket<S>) => boolean;
  /** No request for `slot` is current any more (its view closed); late answers are dropped. */
  readonly cancel: (slot: S) => void;
  /** Begins, awaits `task` and answers `Some` only while still current. */
  readonly run: <A>(slot: S, task: () => Promise<A>) => Promise<Option.Option<A>>;
}

export const createLatest = <S>(): Latest<S> => {
  const current = new Map<S, number>();
  let generations = 0;

  const begin = (slot: S): Ticket<S> => {
    const generation = ++generations;

    current.set(slot, generation);

    return { slot, generation };
  };

  const isCurrent = (ticket: Ticket<S>) => current.get(ticket.slot) === ticket.generation;

  const cancel = (slot: S) => void current.delete(slot);

  const run = async <A>(slot: S, task: () => Promise<A>) => {
    const ticket = begin(slot);
    const answer = await task();

    return isCurrent(ticket) ? Option.some(answer) : Option.none();
  };

  return { begin, isCurrent, cancel, run };
};
