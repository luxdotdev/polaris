/**
 * An Agent Session's Asides (ADR 0125) as the thread folds them: the Snapshot's list, each Aside
 * event through the shared `foldAsideEvent`, and the live `AsideDelta` text of an entry answering.
 */
import {
  Aside,
  AsideEntry,
  type DomainEvent,
  foldAsideEvent,
  type SessionStreamItem,
} from "@polaris/protocol";
import { Match } from "effect";

type Asides = ReadonlyArray<Aside>;

type AsideDelta = Extract<SessionStreamItem, { readonly _tag: "AsideDelta" }>;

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

const appended = (entry: AsideEntry, text: string): AsideEntry =>
  AsideEntry.make({
    id: entry.id,
    question: entry.question,
    answer: entry.answer + text,
    answeredBy: entry.answeredBy,
    status: entry.status,
    error: entry.error,
    askedAt: entry.askedAt,
    endedAt: entry.endedAt,
  });

/** The delta's text after its entry's answer so far; an entry that has ended keeps its own. */
export const appendAsideDelta = (asides: Asides, delta: AsideDelta): Asides =>
  asides.map((aside) =>
    aside.id !== delta.asideId
      ? aside
      : Aside.make({
          id: aside.id,
          sessionId: aside.sessionId,
          openedAt: aside.openedAt,
          clearedAt: aside.clearedAt,
          entries: aside.entries.map((entry) =>
            entry.id === delta.entryId && entry.status === "answering"
              ? appended(entry, delta.text)
              : entry
          ),
        })
  );
