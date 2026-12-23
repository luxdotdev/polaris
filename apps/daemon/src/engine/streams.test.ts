import { expect, test } from "bun:test";
import { join } from "node:path";
import { DomainEvent, Sequence, type SessionStreamItem } from "@polaris/protocol";
import { Effect, Predicate, Stream } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { agentSession, workspace } from "../suggestedReply/testing.ts";
import { Engine } from "./Engine.ts";
import { engineLayer, makeFakes, tempDir } from "./testing.ts";

const session = agentSession();

const sessionId = session.id;

const commit = (store: EventStore["Service"], ...events: ReadonlyArray<DomainEvent>) =>
  store.commit({ commandId: null, decide: () => Effect.succeed(events) }).pipe(Effect.orDie);

const rename = (store: EventStore["Service"], title: string) =>
  commit(store, DomainEvent.cases.SessionRenamed.make({ sessionId, title }));

const observe = (item: SessionStreamItem) => {
  if (Predicate.isTagged(item, "Snapshot")) return [item._tag, item.sequence, item.session.title];

  if (Predicate.isTagged(item, "Synchronized")) return [item._tag, item.sequence];

  if (
    Predicate.isTagged(item, "Event") &&
    Predicate.isTagged(item.envelope.event, "SessionRenamed")
  )
    return [item._tag, item.envelope.sequence, item.envelope.event.title];

  return [item._tag];
};

test.each(["snapshot", "replay"] as const)(
  "raw session stream delivers the %s cut only once",
  async (initial) => {
    const layer = engineLayer({
      filename: join(tempDir(), "state.sqlite"),
      drivers: [],
      fakes: makeFakes(),
      wrapStore: (store) => ({
        ...store,
        subscribe: (options) => {
          const live = store.subscribe(options);

          // Register the real subscriber, then commit before the stream reads its cut.
          return options?.sessionId === sessionId
            ? live.pipe(Effect.tap(() => rename(store, "at cut")))
            : live;
        },
      }),
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const engine = yield* Engine;

        const { sequence } = yield* commit(
          store,
          DomainEvent.cases.WorkspaceRegistered.make({ workspace }),
          DomainEvent.cases.SessionCreated.make({ session })
        );

        if (sequence === null) throw new Error("expected a committed session");

        const items = yield* engine
          .subscribeSession({
            sessionId,
            afterSequence: initial === "replay" ? sequence : null,
            turnLimit: null,
          })
          .pipe(
            Stream.tap((item) =>
              Predicate.isTagged(item, "Synchronized") ? rename(store, "after cut") : Effect.void
            ),
            Stream.map(observe),
            Stream.takeUntil(([kind, , title]) => kind === "Event" && title === "after cut"),
            Stream.runCollect,
            Effect.timeout("2 seconds")
          );

        const cut = Sequence.make(sequence + 1);

        expect(items).toEqual([
          [initial === "replay" ? "Event" : "Snapshot", cut, "at cut"],
          ["Synchronized", cut],
          ["Event", Sequence.make(cut + 1), "after cut"],
        ]);
      }).pipe(Effect.provide(layer))
    );
  }
);
