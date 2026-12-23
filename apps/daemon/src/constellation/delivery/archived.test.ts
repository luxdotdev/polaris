import { expect, test } from "bun:test";
import { Deferred, Effect } from "effect";
import { TestClock } from "effect/testing";
import { AT, CID } from "../../engine/constellation.testing.ts";
import { registerWorkerAdmission } from "../../resources/workerAdmission.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationDelivery } from "./index.ts";
import { finish, send, setup, signal, wait, WORKER, world } from "./testing.ts";

test("a worker archived while its nudge waits for a slot settles, and the Lead hears why (ENG-1263)", async () => {
  const w = world();

  await w.run(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const nudging = yield* Deferred.make<void>();
      const slot = yield* Deferred.make<void>();
      yield* setup();
      yield* send(WORKER);
      yield* registerWorkerAdmission(
        store,
        WORKER,
        yield* Effect.scope,
        Deferred.succeed(nudging, undefined).pipe(Effect.andThen(Deferred.await(slot))),
        Effect.succeed(false)
      );
      yield* (yield* ConstellationDelivery).start();
      yield* finish(WORKER);
      yield* Deferred.await(nudging);

      yield* signal(WORKER, { type: "session.archive", at: AT });

      const attempt = Effect.map(
        store.model,
        (model) => model.constellations.get(CID)!.graph.attempts[0]!
      );

      yield* wait(() => Effect.map(attempt, ({ state }) => state === "lost"));
      expect((yield* attempt).settleReason).toContain("Agent Session was archived");

      yield* Deferred.succeed(slot, undefined);
      yield* wait(() =>
        TestClock.adjust("1 second").pipe(
          Effect.map(() => w.prompts.some((text) => text.includes("Agent Session was archived")))
        )
      );
      expect(w.turns.map(({ sessionId }) => sessionId)).not.toContain(WORKER);
    })
  );
});
