import { expect } from "bun:test";
import type { Turn } from "@polaris/protocol";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import {
  queuedWatchRecoveries,
  resumeQueuedWatch,
} from "../constellation/delivery/watchRecovery.ts";
import { CID, HOST } from "../engine/constellation.testing.ts";
import { recoverSession } from "../engine/recovery.constellation.ts";
import { EventStore } from "../store/EventStore.ts";

/** Split the replay at readiness so the model can observe both sides of a restart. */
export const stageWatchRestart = Effect.fnUntraced(function* (turn: Turn) {
  const store = yield* EventStore;
  yield* TestClock.adjust(1);
  const at = new Date(yield* Clock.currentTimeMillis).toISOString();
  yield* recoverSession({ store }, turn.sessionId, "restart", at);
  const queued = queuedWatchRecoveries(yield* store.model, HOST).get(CID) ?? [];
  expect(queued.map((watch) => watch.turnId)).toEqual([turn.id]);

  return Effect.forEach(queued, (watch) => resumeQueuedWatch(watch.sessionId, watch.turnId), {
    discard: true,
  });
});
