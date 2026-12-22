import { type DomainEvent, type Turn } from "@polaris/protocol";
import { Effect, Option, Queue, Stream } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { LiveItem } from "../store/hub.ts";

/** Subscribe before the triggering action; the returned effect waits for its committed event. */
export const committedEvent = Effect.fnUntraced(function* (
  matches: (event: DomainEvent) => boolean
) {
  const events = yield* (yield* EventStore).subscribe({ includeConstellation: true });

  return events.pipe(
    Stream.filter(LiveItem.$is("Event")),
    Stream.map((item) => item.envelope.event),
    Stream.filter(matches),
    Stream.runHead,
    Effect.map(Option.getOrThrowWith(() => new Error("Event subscription ended before the match")))
  );
});

/** `world.onRun` runs after the fake Harness has opened the Turn. */
export const turnRuns = () => {
  const ready = Effect.runSync(Queue.unbounded<Turn>());

  return {
    onRun: (turn: Turn) => Queue.offer(ready, turn).pipe(Effect.asVoid),
    next: Queue.take(ready),
  };
};
