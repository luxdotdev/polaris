import type { ConstellationId, SessionId } from "@polaris/protocol";
import { Effect, Predicate, Stream } from "effect";
import type { EventStore } from "../../store/EventStore.ts";

export const watchInputDelivered = (
  store: EventStore["Service"],
  constellationId: ConstellationId,
  sessionId: SessionId
) =>
  store
    .subscribe({
      filter: (item) =>
        Predicate.isTagged(item, "Event") &&
        Predicate.isTagged(item.envelope.event, "WorkerInputDelivered") &&
        item.envelope.event.constellationId === constellationId &&
        item.envelope.event.sessionId === sessionId,
    })
    .pipe(
      Effect.map(
        (live) => (id: string) =>
          live.pipe(
            Stream.filter(
              (item) =>
                Predicate.isTagged(item, "Event") &&
                Predicate.isTagged(item.envelope.event, "WorkerInputDelivered") &&
                item.envelope.event.id === id
            ),
            Stream.take(1),
            Stream.runDrain
          )
      )
    );
