import type { TurnId } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { EventStore } from "../store/EventStore.ts";

/** Daemon-recorded Error items (a Failed Turn's own, a refused steer's, an idle crash's): not the Harness's reason. */
const DAEMON_ITEM = /^(failure|refusal|refused|exited):/;

/**
 * Whether the Harness already recorded an Error item in this Turn, read from the stored items
 * so it holds across a Daemon restart and a Continue (ENG-1154). Unknown counts as none.
 */
export const harnessRecordedError = (store: EventStore["Service"], turnId: TurnId) =>
  Effect.gen(function* () {
    const { sequence } = yield* store.model;
    const items = yield* store.readTurnItems({ turnIds: [turnId], upTo: sequence });

    return (items.get(turnId) ?? []).some(
      (item) => Predicate.isTagged(item, "Error") && !DAEMON_ITEM.test(item.id)
    );
  }).pipe(Effect.orElseSucceed(() => false));
