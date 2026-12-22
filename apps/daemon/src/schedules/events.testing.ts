import { type DomainEvent, type SessionId } from "@polaris/protocol";
import { Effect, Option, Stream } from "effect";
import { EventStore, LiveItem } from "../store/EventStore.ts";

export { waitForModel } from "../engine/testing.ts";

/** A committed event, even if it landed before the test began waiting for it. */
export const waitForEvent = <E extends DomainEvent>(
  guard: (event: DomainEvent) => event is E,
  matches: (event: E) => boolean,
  filter: { readonly types: ReadonlyArray<E["_tag"]>; readonly sessionId?: SessionId }
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const relevant = (event: DomainEvent): event is E => guard(event) && matches(event);

      const commits = yield* store.subscribe({
        ...(filter.sessionId !== undefined && { sessionId: filter.sessionId }),
        filter: (item) => LiveItem.$is("Event")(item) && relevant(item.envelope.event),
      });

      const { sequence } = yield* store.model;

      const history = yield* store
        .readEvents({
          after: 0,
          upTo: sequence,
          sessionId: filter.sessionId ?? null,
          eventTypes: filter.types,
          includeAllStreams: true,
        })
        .pipe(Effect.orDie);

      const past = history.map(({ event }) => event).find(relevant);

      if (past !== undefined) return past;

      const next = yield* commits.pipe(
        Stream.filter(LiveItem.$is("Event")),
        Stream.map(({ envelope }) => envelope.event),
        Stream.filter(relevant),
        Stream.runHead
      );

      return Option.getOrThrow(next);
    })
  );
