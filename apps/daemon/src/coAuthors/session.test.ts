/** The trailers of a session's Turns, read from a real store (ENG-1328). */
import { expect, test } from "bun:test";
import {
  Actor,
  Comment,
  CommentAnchor,
  CommentId,
  DomainEvent,
  PersonId,
  SessionId,
  ShareId,
  Turn,
  TurnId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { session } from "../constellation/delivery/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { RECENT_TURNS } from "../store/model.ts";
import { CommitIdentities } from "./identities.ts";
import { sessionTrailers } from "./session.ts";

const S = SessionId.make("shared");

const OTHER = SessionId.make("other");

const AT = "2026-12-01T00:00:00.000Z";

const mate = (name: string) =>
  Actor.cases.Teammate.make({
    shareId: ShareId.make(`share-${name}`),
    personId: PersonId.make(name),
    name,
  });

const owner = Actor.cases.Client.make({});

const turn = (index: number, sessionId = S, commentIds?: ReadonlyArray<CommentId>) => {
  const fields = {
    id: TurnId.make(`${sessionId}-${index}`),
    sessionId,
    index,
    prompt: `prompt ${index}`,
    attachments: [],
    model: null,
    effort: null,
    status: "completed" as const,
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: AT,
    endedAt: AT,
    error: null,
  };

  return new Turn(commentIds === undefined ? fields : { ...fields, commentIds });
};

const started = (of: Turn, actor: Actor | null) =>
  DomainEvent.cases.TurnStarted.make({ turn: of, actor });

const comment = (id: string, author: Actor) =>
  new Comment({
    id: CommentId.make(id),
    sessionId: S,
    anchor: CommentAnchor.cases.MessageText.make({
      turnId: TurnId.make(`${S}-0`),
      messageId: "m",
      start: 0,
      end: 1,
      quote: "x",
    }),
    body: "note",
    author,
    createdAt: AT,
  });

const identities = {
  any: Effect.succeed(true),
  identify: (person: { readonly name: string }) =>
    Effect.succeed({ name: person.name, email: `${person.name.toLowerCase()}@x.example` }),
};

const line = (name: string) => `Co-authored-by: ${name} <${name.toLowerCase()}@x.example>`;

test("Turn senders and Comment authors are credited in Turn order, the last start naming the sender", async () => {
  const cleo = comment("c-cleo", mate("Cleo"));
  const unsent = comment("c-unsent", mate("Unsent"));

  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;

      const record = (...events: ReadonlyArray<DomainEvent>) =>
        store.commit({ commandId: null, decide: () => Effect.succeed(events) });

      yield* record(
        DomainEvent.cases.SessionCreated.make({ session: session(OTHER), actor: null }),
        started(turn(0, OTHER), mate("Stranger")),
        DomainEvent.cases.SessionCreated.make({ session: session(S), actor: null }),
        DomainEvent.cases.CommentAdded.make({ comment: cleo }),
        DomainEvent.cases.CommentAdded.make({ comment: unsent }),
        started(turn(0), owner),
        // The owner continued Eve's Turn, and Bob the owner's: the later start counts.
        started(turn(1), mate("Eve")),
        started(turn(1), owner),
        started(turn(2, S, [cleo.id]), owner),
        started(turn(3), owner),
        started(turn(3), mate("Bob")),
        // A start that names nobody leaves the sender it had.
        started(turn(4), mate("Ana")),
        started(turn(4), null),
        // Past what the read model keeps in memory.
        ...Array.from({ length: RECENT_TURNS + 5 }, (_, i) => started(turn(5 + i), owner)),
        started(turn(1, OTHER), mate("Stranger"))
      );

      expect(yield* sessionTrailers(store, S, null)).toEqual(["Cleo", "Bob", "Ana"].map(line));
      expect(yield* sessionTrailers(store, S, [turn(4), turn(3)])).toEqual(
        ["Ana", "Bob"].map(line)
      );
      expect(yield* sessionTrailers(store, SessionId.make("unknown"), null)).toEqual([]);
    }).pipe(
      Effect.provideService(CommitIdentities, identities),
      Effect.provide(EventStore.layerSqlite(":memory:"))
    )
  );
});
