/**
 * An Agent Session's Asides (ADR 0125) as the renderer folds them: the snapshot's list, each
 * `Aside*` event through the protocol's `foldAsideEvent`, and the live `AsideDelta` text.
 */
import { applyAsideDelta, type Aside, foldAsideEvent, type DomainEvent } from "@polaris/protocol";
import { Match } from "effect";
import type { Plain } from "./plain.ts";

export type SessionAside = Plain<Aside>;

type Asides = ReadonlyArray<SessionAside>;

/** `asides` after `event`; the same array for events that aren't an Aside's. */
export const foldAsides = (asides: Asides, event: DomainEvent): Asides =>
  Match.value(event).pipe(
    Match.tags({
      AsideAsked: (e) => foldAsideEvent(asides, e),
      AsideAnswered: (e) => foldAsideEvent(asides, e),
      AsideFailed: (e) => foldAsideEvent(asides, e),
      AsideStopped: (e) => foldAsideEvent(asides, e),
      AsideCleared: (e) => foldAsideEvent(asides, e),
    }),
    Match.orElse(() => asides)
  );

/** An `AsideDelta`: text placed at its offset in an entry still answering; others are left alone. */
export const withAsideDelta = (
  asides: Asides,
  delta: {
    readonly asideId: string;
    readonly entryId: string;
    readonly offset: number;
    readonly text: string;
  }
): Asides => {
  const aside = asides.find((a) => a.id === delta.asideId);
  const entry = aside?.entries.find((e) => e.id === delta.entryId);

  if (aside === undefined || entry === undefined || entry.status !== "answering") return asides;

  const grown = {
    id: entry.id,
    question: entry.question,
    answer: applyAsideDelta(entry.answer, delta.offset, delta.text),
    answeredBy: entry.answeredBy,
    status: entry.status,
    error: entry.error,
    askedAt: entry.askedAt,
    endedAt: entry.endedAt,
  };

  return asides.map((a) =>
    a === aside ? { ...a, entries: a.entries.map((e) => (e === entry ? grown : e)) } : a
  );
};
