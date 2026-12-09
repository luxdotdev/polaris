import { expect, test } from "bun:test";
import { join } from "node:path";
import { CommandId, DomainEvent, TurnId } from "@polaris/protocol";
import { Effect, Fiber, Latch, Layer, Result, Stream } from "effect";
import { TestClock } from "effect/testing";
import { CID, draft, planned } from "../../engine/constellation.testing.ts";
import { registerWorkerAdmission } from "../../resources/workerAdmission.ts";
import { PlanLimitSink } from "../../services.ts";
import { EventStore } from "../../store/EventStore.ts";
import { UsageIndexLive } from "../../usage/UsageIndex.ts";
import { UsageSessions } from "../../usage/sessions.ts";
import { fixtureHost } from "../../usage/testing.ts";
import { startAttempt } from "../composition/workers.ts";
import { ConstellationSessionEffects } from "../delivery/inputs.ts";
import { world } from "../delivery/testing.ts";
import { limitHeld } from "./limitHeld.ts";
import { checkPairQuotas } from "./quota.ts";
import {
  exhaustedClaude,
  maxFiveHour,
  NOW,
  paired,
  reachedUltraWeekly,
  ultraWeekly,
} from "./quota.testing.ts";

for (const weeklyRace of [false, true])
  test(`an Existing Ultra startup commits a fresh Turn under a slot (weekly race: ${weeklyRace})`, async () => {
    const host = fixtureHost();

    try {
      const record = planned([paired]);
      const task = record.graph.tasks.find(({ id }) => id === "S1-1")!;
      const attempt = draft(task.id);
      const id = attempt.sessionId;
      const start = CommandId.make(`${attempt.id}:start`);
      let held = false;

      const w = world(join(host.root, "events.sqlite"), {
        onRun: () => Effect.sync(() => expect(held).toBe(true)),
      });

      const usage = UsageIndexLive({ dbPath: join(host.root, "usage.sqlite"), env: host.env }).pipe(
        Layer.provide(
          Layer.succeed(UsageSessions)({
            current: Effect.succeed([]),
            history: Effect.succeed([]),
            activity: Stream.empty,
          })
        )
      );

      await w.run(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(NOW));
          const store = yield* EventStore;
          const sink = yield* PlanLimitSink;
          yield* store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                ...exhaustedClaude(id, [maxFiveHour]),
                DomainEvent.cases.ConstellationStarted.make({
                  constellationId: CID,
                  revision: record.graph.revision,
                  constellation: record.graph,
                }),
                DomainEvent.cases.AttemptStarted.make({
                  constellationId: CID,
                  revision: record.graph.revision + 1,
                  attempt,
                }),
              ]),
          });
          yield* sink.report(maxFiveHour);
          const existing = (yield* store.model).sessions.get(id)!.session;
          expect(existing.state).toBe("limited");
          yield* sink.report(ultraWeekly);
          expect(
            Result.isSuccess(yield* Effect.result(checkPairQuotas(record, [{ task, existing }])))
          ).toBe(true);
          expect(yield* store.hasCommandReceipt(start)).toBe(false);
          const graph = (yield* store.model).constellations.get(CID)!.graph;
          const released = Latch.makeUnsafe(false);
          yield* registerWorkerAdmission(
            store,
            id,
            yield* Effect.scope,
            Effect.acquireRelease(
              Effect.sync(() => {
                held = true;
              }),
              () =>
                Effect.sync(() => {
                  held = false;
                  released.openUnsafe();
                })
            ),
            Effect.map(store.model, (m) => limitHeld(m.sessions.get(id)))
          );
          expect(held).toBe(false);
          const effects = yield* ConstellationSessionEffects;
          const atRetire = Latch.makeUnsafe(false);
          const proceed = Latch.makeUnsafe(!weeklyRace);

          const startup = yield* startAttempt(graph, attempt).pipe(
            Effect.provideService(ConstellationSessionEffects, {
              ...effects,
              retire: () => Effect.andThen(Latch.open(atRetire), proceed.await),
            }),
            Effect.forkChild
          );

          if (weeklyRace) {
            yield* atRetire.await;
            yield* sink.report(reachedUltraWeekly);
            proceed.openUnsafe();
            // The commit has to refuse this startup and release its slot, not send its brief.
            yield* released.await;
            expect(held).toBe(false);
            expect(yield* store.hasCommandReceipt(start)).toBe(false);
            expect((yield* store.model).sessions.get(id)!.session.state).toBe("limited");
            expect(w.turns).toHaveLength(0);
            yield* sink.report(ultraWeekly);
          }

          yield* Fiber.join(startup);
          expect(yield* store.hasCommandReceipt(start)).toBe(true);
          expect(w.turns.map(({ id }) => id)).toEqual([TurnId.make(start)]);
          expect((yield* store.model).sessions.get(id)!.turns.map(({ status }) => status)).toEqual([
            "interrupted",
            "working",
          ]);
        }).pipe(Effect.provide(usage))
      );
    } finally {
      host.cleanup();
    }
  });
