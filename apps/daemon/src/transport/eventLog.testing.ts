/** The Host event log the transport tests serve, and how they follow it. */
import {
  DomainEvent,
  EventEnvelope,
  HostStreamItem,
  Sequence,
  WorkspaceId,
} from "@polaris/protocol";
import { Deferred, Effect, Predicate, PubSub, Stream } from "effect";

export const isEvent = HostStreamItem.isAnyOf(["Event"]);

/** A tiny event log standing in for the store: survives server restarts. */
export const makeLog = Effect.gen(function* () {
  const pubsub = yield* PubSub.unbounded<EventEnvelope>();
  const events: Array<EventEnvelope> = [];

  const append = Effect.suspend(() => {
    const envelope = new EventEnvelope({
      sequence: Sequence.make(events.length + 1),
      occurredAt: new Date().toISOString(),
      commandId: null,
      event: DomainEvent.cases.WorkspaceRemoved.make({
        workspaceId: WorkspaceId.make(`w${events.length + 1}`),
      }),
    });

    events.push(envelope);

    return PubSub.publish(pubsub, envelope);
  });

  const subscribeHost = (afterSequence: number | null): Stream.Stream<HostStreamItem> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const live = yield* PubSub.subscribe(pubsub);
        const upTo = events.length;

        const head: Array<HostStreamItem> =
          afterSequence === null
            ? [
                HostStreamItem.cases.Snapshot.make({
                  sequence: Sequence.make(upTo),
                  workspaces: [],
                  worktrees: [],
                  sessions: [],
                }),
              ]
            : events
                .slice(afterSequence, upTo)
                .map((envelope) => HostStreamItem.cases.Event.make({ envelope }));

        return Stream.concat(
          Stream.fromIterable([
            ...head,
            HostStreamItem.cases.Synchronized.make({ sequence: Sequence.make(upTo) }),
          ]),
          Stream.fromSubscription(live).pipe(
            Stream.filter((envelope) => envelope.sequence > upTo),
            Stream.map((envelope) => HostStreamItem.cases.Event.make({ envelope }))
          )
        );
      })
    );

  return { append, subscribeHost, events };
});

/** `conn`'s host events; `live` is done once the Daemon's stream has caught up and is live. */
export const eventsOf = (
  conn: { readonly subscribeHost: Stream.Stream<HostStreamItem> },
  live: Deferred.Deferred<void>
) =>
  conn.subscribeHost.pipe(
    Stream.tap((item) =>
      Predicate.isTagged(item, "Synchronized") ? Deferred.succeed(live, undefined) : Effect.void
    ),
    Stream.filter(isEvent)
  );

export type Log = Effect.Success<typeof makeLog>;
