import type { DomainEvent, ShareId } from "@polaris/protocol";
import { Effect, Option, Predicate, Queue, Result, Stream } from "effect";
import { EventStore } from "../store/EventStore.ts";
import type { TeammateDevice } from "./connection.ts";
import { Shares } from "./service.ts";

/** Wait for an exact Share listing when the fixture gives each Teammate a distinct relay address. */
export const waitForListing = Effect.fnUntraced(function* (
  shareId: ShareId,
  device: TeammateDevice,
  listed = true
) {
  const shares = yield* Shares;

  const changes = Stream.callback<void>(
    (queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const notify = () => Queue.offerUnsafe(queue, undefined);
          const unwatch = shares.guests.watch(notify);
          notify();

          return unwatch;
        }),
        (unwatch) => Effect.sync(unwatch)
      ),
    { bufferSize: 1, strategy: "sliding" }
  );

  yield* changes.pipe(
    Stream.filter(() => shares.sharesOf(device).some((share) => share.id === shareId) === listed),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () =>
        Effect.die(new Error(`Share ${shareId} did not ${listed ? "list" : "unlist"} the device`)),
    })
  );
});

/** Subscribe before the trigger, then return its first matching committed event. */
export const committed = <A, E, R, B extends DomainEvent>(
  trigger: Effect.Effect<A, E, R>,
  matches: (event: DomainEvent) => event is B,
  what: string
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const store = yield* EventStore;

      const changes = yield* store.subscribe({
        filter: (item) => Predicate.isTagged(item, "Event") && matches(item.envelope.event),
      });

      yield* trigger;

      return yield* changes.pipe(
        Stream.filterMap((item) =>
          Predicate.isTagged(item, "Event") && matches(item.envelope.event)
            ? Result.succeed(item.envelope.event)
            : Result.failVoid
        ),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () => Effect.die(new Error(`no committed event for ${what}`)),
        })
      );
    })
  );
