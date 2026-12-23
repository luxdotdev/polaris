import { DomainEvent } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { EventStore, LiveItem } from "../store/EventStore.ts";
import { started } from "./approvals.testing.ts";

/** Observe admission at the Event Store boundary, before asynchronous consumers read an item. */
export const observeSubscriptions = (
  onStart: (index: number) => Effect.Effect<unknown> = () => Effect.void
) => {
  const admitted: LiveItem[][] = [];

  const subscribe =
    (store: EventStore["Service"]): EventStore["Service"]["subscribe"] =>
    (options) =>
      Effect.suspend(() => {
        const items: LiveItem[] = [];
        const index = admitted.push(items) - 1;

        return store
          .subscribe({
            ...options,
            filter: (item) => {
              if (options?.filter?.(item) === false) return false;
              items.push(item);

              return true;
            },
          })
          .pipe(Effect.map(Stream.onStart(onStart(index))));
      });

  return { subscribe, admitted };
};

export const publishUnrelatedActivity = Effect.fnUntraced(function* (store: EventStore["Service"]) {
  for (let n = 0; n < 64; n++) {
    yield* store.publishEphemeral(
      LiveItem.Delta({
        sessionId: started.session.id,
        turnId: started.turns[0]!.id,
        itemId: "streaming-message",
        field: "text",
        text: "delta",
        subagentId: null,
      })
    );
  }

  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.SessionRenamed.make({
          sessionId: started.session.id,
          title: "Unrelated change",
        }),
      ]),
  });
});
