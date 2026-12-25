/** What a pair's worker of running paired Sweeps may not read of this Host's own records (ENG-1102). */
import type { SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import {
  type HeldRefusal,
  hostRecordsHeld,
  turnRecordsHeld,
} from "../../constellation/sweeps/index.ts";
import type { EventStore } from "../../store/EventStore.ts";

/**
 * The refusal for `what` (the Daemon's logs, its own traces, the Desktop App's view), read from
 * the graphs as they stand at the call; null when the session may read it. No store, no pairs.
 */
export const heldFromPairs =
  (store: EventStore["Service"] | undefined) =>
  (
    sessionId: SessionId,
    what: string,
    /** It can show any session's Turns: while a Round runs no agent reads it (V-403). */
    showsTurns = false
  ): Effect.Effect<HeldRefusal | null> =>
    store === undefined
      ? Effect.succeed(null)
      : Effect.map(store.model, (model) =>
          (showsTurns ? turnRecordsHeld : hostRecordsHeld)(model, sessionId, what)
        );
