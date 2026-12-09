import { expect, test } from "bun:test";
import { join } from "node:path";
import { CommandId, DomainEvent, MessageTarget, watchTriggered } from "@polaris/protocol";
import { Clock, Deferred, Effect, Exit } from "effect";
import { TestClock } from "effect/testing";
import { C, CID, HOST } from "../../engine/constellation.testing.ts";
import { recoverSession } from "../../engine/recovery.constellation.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { lastTurn } from "../../store/model.ts";
import { LEAD, NAV, navigator, seed, start } from "../navigator/navigator.testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { DIGEST_DEBOUNCE_MS } from "./format.ts";
import { ConstellationDelivery, ConstellationSessionEffects } from "./index.ts";
import { finish, send, signal, world } from "./testing.ts";
import { deliverWatch } from "./watchTurn.ts";

const text = "Please decide whether the missing rows need backfill.";

const restartMarker = "redelivered after a Daemon restart";

const clock = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());

const delivery = deliverWatch(CID, undefined).pipe(Effect.provideService(ConstellationOwner, HOST));

const lastWatch = Effect.gen(function* () {
  const record = (yield* (yield* EventStore).model).sessions.get(NAV)!;
  const turn = lastTurn(record);

  if (turn === undefined || !watchTriggered(turn.trigger)) throw new Error("Expected a Watch Turn");

  return turn;
});

const recover = Effect.gen(function* () {
  const store = yield* EventStore;
  yield* recoverSession({ store }, NAV, "restart", yield* clock);
});

const setupWake = Effect.fnUntraced(function* (marked: boolean) {
  const graphs = yield* Constellations;
  yield* seed;
  yield* graphs.command(navigator, CommandId.make("plan"), start());

  if (marked) {
    yield* send(NAV, "Keep the Navigator busy");
    yield* signal(NAV, { type: "harness.opened" });
  }

  yield* graphs.command(
    { kind: "session", sessionId: LEAD },
    CommandId.make("direct-message"),
    C.Message.make({ constellationId: CID, target: MessageTarget.cases.Navigator.make({}), text })
  );
  yield* TestClock.adjust(DIGEST_DEBOUNCE_MS);
});

const cutSteer = Effect.gen(function* () {
  const effects = yield* ConstellationSessionEffects;

  const crash = yield* delivery.pipe(
    Effect.provideService(ConstellationSessionEffects, {
      ...effects,
      steer: () => Effect.die("cut after steer acceptance"),
    }),
    Effect.exit
  );

  expect(Exit.isFailure(crash)).toBe(true);
});

const startDelivery = Effect.gen(function* () {
  const observer = yield* ConstellationDelivery;
  yield* observer.start();
  yield* observer.flush();
});

test.each([false, true])(
  "a Watch committed before its Harness launch retries on the same Turn across restarts on either side of readiness (marked: %s)",
  async (marked) => {
    const dir = newTempDir("watch-launch-cut-");
    const file = join(dir, "state.sqlite");
    const now = Date.now();
    const due = now + DIGEST_DEBOUNCE_MS;

    try {
      if (marked) {
        await world(file).run(
          Effect.gen(function* () {
            yield* TestClock.setTime(now);
            yield* setupWake(true);
            yield* cutSteer;
          })
        );
      }

      const first = world(file, { cutBeforeRun: (turn) => watchTriggered(turn.trigger) });

      const original = await first.run(
        Effect.gen(function* () {
          yield* TestClock.setTime(marked ? due + 1 : now);

          if (marked) {
            yield* recover;
            yield* signal(NAV, { type: "turn.continue" });
            yield* finish(NAV, "completed", yield* clock);
          } else yield* setupWake(false);
          yield* startDelivery;
          const turn = yield* lastWatch;
          expect(turn.status).toBe("working");
          expect(turn.prompt).toContain(text);
          expect(turn.prompt.includes(restartMarker)).toBe(marked);
          expect(first.turns.filter((t) => t.sessionId === NAV)).toEqual([]);

          return turn;
        })
      );

      const notListening = world(file, { listening: Effect.never });
      await notListening.run(
        Effect.gen(function* () {
          yield* recover;
          yield* (yield* ConstellationDelivery).start();
          expect(yield* lastWatch).toMatchObject({
            id: original.id,
            status: "interrupted",
            finalWatchInterrupted: true,
          });
          expect(notListening.turns).toHaveLength(0);
        })
      );

      const attempts: string[] = [];
      await world(file, {
        cutBeforeRun: (turn, prompt) => {
          if (turn.id !== original.id) return false;
          attempts.push(prompt);

          return true;
        },
      }).run(
        Effect.gen(function* () {
          yield* TestClock.setTime(due + 2);
          yield* recover;
          yield* startDelivery;
          expect((yield* lastWatch).status).toBe("working");
          expect(attempts).toHaveLength(1);
        })
      );

      const reopened = world(file);
      await reopened.run(
        Effect.gen(function* () {
          yield* TestClock.setTime(due + 3);
          yield* recover;
          yield* startDelivery;
          expect(reopened.turns.map(({ id }) => id)).toEqual([original.id]);
          expect(reopened.prompts).toEqual(attempts);
          expect(attempts[0]).toContain(`Navigator Watch Turn ${original.id}: ${restartMarker}`);
          expect(attempts[0]).toContain(original.prompt);
          yield* finish(NAV, "completed", yield* clock);
          yield* startDelivery;
          expect(reopened.turns).toHaveLength(1);

          const events = yield* (yield* EventStore).readConstellationEvents({
            constellationId: CID,
            after: 0,
            upTo: Number.MAX_SAFE_INTEGER,
          });

          const receipts = events
            .map(({ event }) => event)
            .filter(DomainEvent.guards.NavigatorWatched);

          expect(receipts.filter(({ steered }) => !steered).map(({ turnId }) => turnId)).toEqual([
            original.id,
          ]);
        })
      );
    } finally {
      removeTempDir(dir);
    }
  }
);

test("a user Continue before delivery drains does not launch the queued Watch again", async () => {
  const listening = Deferred.makeUnsafe<void>();
  const w = world(":memory:", { listening: Deferred.await(listening) });
  await w.run(
    Effect.gen(function* () {
      yield* setupWake(false);
      yield* delivery;
      const original = yield* lastWatch;
      yield* recover;
      const observer = yield* ConstellationDelivery;
      yield* observer.start();
      yield* signal(NAV, { type: "turn.continue" });
      yield* finish(NAV, "completed", yield* clock);
      yield* send(NAV, "A new user Turn");
      yield* Deferred.succeed(listening, undefined);
      yield* observer.flush();
      expect(w.turns.filter((turn) => turn.sessionId === NAV).map((turn) => turn.id)).toEqual([
        original.id,
      ]);
      const current = lastTurn((yield* (yield* EventStore).model).sessions.get(NAV)!);
      expect(current).toMatchObject({ prompt: "A new user Turn", status: "working" });
    })
  );
});
