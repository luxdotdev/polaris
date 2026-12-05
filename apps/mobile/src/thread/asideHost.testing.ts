/**
 * The fake Host's Asides (ADR 0125): `aside.ask`, `aside.stop` and `aside.clear` answered like
 * the Daemon, with their events and `AsideDelta`s on the session's feed. A test writes the
 * answers (`answerAside`); the Asides are folded with the same code as the thread's.
 */
import {
  type Aside,
  AsideAnswerer,
  AsideEntryId,
  AsideId,
  AsideRefused,
  DomainEvent,
  SessionStreamItem,
  openAside,
} from "@polaris/protocol";
import { Deferred, Effect } from "effect";
import { appendAsideDelta, foldAsides } from "./asideFold.ts";

type AsideRefusal = AsideRefused["reason"];

export interface FakeAsides {
  /** Everything asked, in order. */
  readonly asked: ReadonlyArray<string>;
  /** The next `aside.ask` is refused with `reason`. */
  readonly refuseNextAside: (reason: AsideRefusal) => void;
  /** Streams `text` into the entry answering, then ends it as `end` says; nothing when none is. */
  readonly answerAside: (
    text: string,
    end?: "answered" | "failed" | "streaming"
  ) => Effect.Effect<void>;
  /** The open Aside's Harness and Model when answering; the session's own by default. */
  readonly answerWith: (answerer: AsideAnswerer) => void;
  /** Holds `aside.ask`'s answers until `releaseAsides`. */
  readonly holdAsides: () => void;
  readonly releaseAsides: () => Effect.Effect<void>;
}

interface Feed {
  readonly sessionId: Aside["sessionId"];
  readonly at: string;
  /** Pushes a live item onto the session's feed. */
  readonly push: (item: SessionStreamItem) => Effect.Effect<void>;
  /** Pushes a domain event with the next sequence. */
  readonly commit: (event: DomainEvent) => Effect.Effect<void>;
}

export const fakeAsides = (feed: Feed) => {
  const { sessionId, at } = feed;
  let asides: ReadonlyArray<Aside> = [];
  let refusal: AsideRefusal | null = null;
  let answerer = new AsideAnswerer({ harness: "claude", model: null });
  let count = 0;
  const asked: Array<string> = [];
  let gate: Deferred.Deferred<void> | null = null;

  const answering = () => {
    const open = openAside(asides);
    const entry = open?.entries.find((held) => held.status === "answering");

    return open === undefined || entry === undefined ? null : { open, entry };
  };

  const commit = (event: DomainEvent) =>
    Effect.suspend(() => {
      asides = foldAsides(asides, event);

      return feed.commit(event);
    });

  const stopAnswering = Effect.suspend(() => {
    const held = answering();

    return held === null
      ? Effect.void
      : commit(
          DomainEvent.cases.AsideStopped.make({
            sessionId,
            asideId: held.open.id,
            entryId: held.entry.id,
            answer: held.entry.answer,
            endedAt: at,
          })
        );
  });

  const handlers = {
    "aside.ask": ({ question }: { readonly question: string }) =>
      Effect.andThen(gate === null ? Effect.void : Deferred.await(gate), () => {
        const refused = refusal ?? (answering() === null ? null : "answering");
        refusal = null;

        if (refused !== null)
          return Effect.fail(new AsideRefused({ reason: refused, message: `refused: ${refused}` }));
        count++;
        asked.push(question);
        const asideId = openAside(asides)?.id ?? AsideId.make(`aside-${count}`);
        const entryId = AsideEntryId.make(`entry-${count}`);

        return Effect.as(
          commit(
            DomainEvent.cases.AsideAsked.make({
              sessionId,
              asideId,
              entryId,
              question,
              answeredBy: answerer,
              askedAt: at,
            })
          ),
          { asideId, entryId }
        );
      }),
    "aside.stop": () => stopAnswering,
    "aside.clear": () =>
      Effect.suspend(() => {
        const open = openAside(asides);

        return open === undefined
          ? Effect.void
          : Effect.andThen(
              stopAnswering,
              commit(
                DomainEvent.cases.AsideCleared.make({ sessionId, asideId: open.id, clearedAt: at })
              )
            );
      }),
  };

  const answerAside: FakeAsides["answerAside"] = (text, end = "answered") =>
    Effect.suspend(() => {
      const held = answering();

      if (held === null) return Effect.void;
      const ids = { sessionId, asideId: held.open.id, entryId: held.entry.id };

      const delta = SessionStreamItem.cases.AsideDelta.make({
        asideId: ids.asideId,
        entryId: ids.entryId,
        offset: held.entry.answer.length,
        text,
      });

      asides = appendAsideDelta(asides, delta);
      const answer = held.entry.answer + text;
      const streamed = feed.push(delta);

      if (end === "streaming") return streamed;

      return Effect.andThen(
        streamed,
        commit(
          end === "failed"
            ? DomainEvent.cases.AsideFailed.make({
                ...ids,
                answer,
                error: "Timed out",
                endedAt: at,
              })
            : DomainEvent.cases.AsideAnswered.make({ ...ids, answer, endedAt: at })
        )
      );
    });

  const controls: FakeAsides = {
    asked,
    refuseNextAside: (reason) => {
      refusal = reason;
    },
    answerAside,
    answerWith: (next) => {
      answerer = next;
    },
    holdAsides: () => {
      gate = Deferred.makeUnsafe<void>();
    },
    releaseAsides: () =>
      Effect.suspend(() => {
        const held = gate;
        gate = null;

        return held === null ? Effect.void : Effect.asVoid(Deferred.succeed(held, undefined));
      }),
  };

  return { handlers, controls };
};
