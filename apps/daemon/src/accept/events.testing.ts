import { Effect, Option, Predicate, Stream } from "effect";
import { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";

/** Subscribe before reading the model so a commit between those steps is not missed. */
export const waitForModel = (matches: (model: ReadModel) => boolean) =>
  Effect.scoped(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const commits = yield* store.subscribe({ filter: Predicate.isTagged("Event") });
      const current = yield* store.model;

      if (matches(current)) return current;

      const next = yield* commits.pipe(
        Stream.mapEffect(() => store.model),
        Stream.filter(matches),
        Stream.runHead
      );

      return Option.getOrThrow(next);
    })
  );
