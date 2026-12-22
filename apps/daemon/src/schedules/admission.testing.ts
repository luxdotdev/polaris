import type { CommandId } from "@polaris/protocol";
import { Effect, Latch } from "effect";
import type { EventStore } from "../store/EventStore.ts";
import { requestReceipt } from "./firing.ts";

/** Meet after preflight but before entering the store's serialized commit. */
export const gateFiringCommits = (...requests: ReadonlyArray<CommandId>) => {
  const pending = new Set(requests.map(requestReceipt));
  const arrived = Latch.makeUnsafe(false);
  const release = Latch.makeUnsafe(false);

  const wrapStore = (store: EventStore["Service"]): EventStore["Service"] => ({
    ...store,
    commit: (options) =>
      Effect.suspend(() => {
        if (options.commandId === null || !pending.delete(options.commandId))
          return store.commit(options);

        return (pending.size === 0 ? arrived.open : Effect.void).pipe(
          Effect.andThen(release.await),
          Effect.andThen(store.commit(options))
        );
      }),
  });

  return { arrived: arrived.await, release: release.open, wrapStore };
};
