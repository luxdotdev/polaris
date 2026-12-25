import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  type HarnessKind,
  DomainEvent,
  PlanLimit,
  SessionId,
  TaskId,
  TaskSweep,
  UsageStreamItem,
} from "@polaris/protocol";
import { Effect, Exit, Fiber, Layer, Queue, Stream, Struct, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { send, session, signal, world } from "../../constellation/delivery/testing.ts";
import { checkPairQuotas } from "../../constellation/liveness/quota.ts";
import { paired } from "../../constellation/liveness/quota.testing.ts";
import { startupQuota } from "../../constellation/liveness/startupQuota.ts";
import { pairOf } from "../../constellation/sweeps/declare.ts";
import { planned } from "../../engine/constellation.testing.ts";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { lazyUsage } from "../../transport/lazyUsage.ts";
import { UsageIndex } from "../service.ts";
import { UsageSessions } from "../sessions.ts";
import { agyOutput, agyUsedIn, fakeSource, printJson, withSourcePath } from "./testing.ts";

const AGY = SessionId.make("agy");

const CODEX = SessionId.make("codex");

test("a Harness is in a Turn from its session's first working state to its last", async () => {
  const w = world(join(tempDir("polaris-agy-turns-"), "events.sqlite"));

  await w.run(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const seen = yield* Queue.unbounded<boolean>();
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.SessionCreated.make({ session: session(AGY, "antigravity") }),
            DomainEvent.cases.SessionCreated.make({ session: session(CODEX, "codex") }),
          ]),
      });

      yield* Effect.gen(function* () {
        const sessions = yield* UsageSessions;
        yield* (sessions.inTurn?.("antigravity") ?? Stream.empty).pipe(
          Stream.runForEach((working) => Queue.offer(seen, working)),
          Effect.forkScoped
        );
        expect(yield* Queue.take(seen)).toBe(false);
        yield* send(CODEX);
        yield* send(AGY);
        expect(yield* Queue.take(seen)).toBe(true);
        const turn = (yield* store.model).sessions.get(AGY)!.turns[0]!;
        yield* signal(AGY, { type: "harness.opened" });
        yield* signal(AGY, {
          type: "harness.turnEnded",
          turnId: turn.id,
          status: "completed",
          error: null,
          checkpoint: null,
          at: "2026-12-08T10:15:00.000Z",
        });
        expect(yield* Queue.take(seen)).toBe(false);
        expect(yield* Queue.size(seen)).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(UsageSessions.layer));
    })
  );
});

/** A Host with a working agy and no Client, whose sessions' Turns `turns` says. */
const host = Effect.gen(function* () {
  const root = yield* withSourcePath;
  const turns = yield* Queue.unbounded<boolean>();
  fakeSource(root, "agy", printJson(agyOutput));

  const sessions = Layer.succeed(UsageSessions, {
    history: Effect.succeed([]),
    current: Effect.succeed([]),
    activity: Stream.empty,
    inTurn: (harness: HarnessKind) =>
      harness === "antigravity" ? Stream.fromQueue(turns) : Stream.empty,
  });

  const usage = lazyUsage(
    { dbPath: join(root, "usage.sqlite"), env: { HOME: root, CODEX_HOME: root } },
    { env: agyUsedIn(root), fallbackDirs: [], codexBarSetting: Effect.succeed(null) }
  ).pipe(Layer.provide(sessions));

  return { turns, usage };
});

test.skipIf(process.platform === "win32")(
  "an Antigravity Turn has its limits read with no Client",
  () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { turns, usage } = yield* host;

        yield* Effect.gen(function* () {
          const { cachedQuota, quotaVersion } = yield* UsageIndex;
          yield* Queue.offer(turns, true);
          yield* SubscriptionRef.changes(quotaVersion!).pipe(
            Stream.filter((version) => version > 0),
            Stream.runHead
          );
          expect((yield* cachedQuota!).limits[0]).toMatchObject({ provider: "antigravity" });
        }).pipe(Effect.provide(usage));
      }).pipe(Effect.scoped, Effect.timeout("15 seconds"))
    )
);

test.skipIf(process.platform === "win32")(
  "a Client's watch has them read again every five minutes",
  () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { usage } = yield* host;

        yield* Effect.gen(function* () {
          const index = yield* UsageIndex;
          const times = yield* Queue.unbounded<string>();

          yield* index
            .changes(() => true)
            .pipe(
              Stream.filter(UsageStreamItem.guards.PlanLimitChanged),
              Stream.runForEach(({ limit }) => Queue.offer(times, limit.observedAt)),
              Effect.forkScoped
            );

          const readAt = (at: string): Effect.Effect<void> =>
            Effect.flatMap(Queue.take(times), (time) => (time === at ? Effect.void : readAt(at)));

          yield* readAt("1970-01-01T00:00:00.000Z");
          yield* TestClock.adjust("5 minutes");
          yield* readAt("1970-01-01T00:05:00.000Z");
        }).pipe(Effect.scoped, Effect.provide(usage), Effect.provide(TestClock.layer()));
      }).pipe(Effect.scoped, Effect.timeout("15 seconds"))
    )
);

const reachedAgy = PlanLimit.make({
  provider: "antigravity",
  account: null,
  source: "harness",
  harness: "antigravity",
  kind: "weekly",
  scope: null,
  windowMinutes: 10_080,
  usedPercent: 100,
  status: "reached",
  resetsAt: null,
  observedAt: "2026-12-08T10:00:00.000Z",
  plan: null,
});

test("dispatch asks for a fresh reading, and a startup waiting on the limit keeps it read", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const record = planned([paired]);
      const template = record.graph.tasks.find(({ id }) => id === "S1-1")!;

      const task = Struct.assign(template, {
        sweep: TaskSweep.cases.Pair.make({
          ...pairOf(template)!,
          of: TaskId.make("S1"),
          scope: "parser",
          harness: "antigravity",
        }),
      });

      let asked = 0;
      let holding = 0;
      const quotaVersion = yield* SubscriptionRef.make(0);

      const usage = Layer.mock(UsageIndex)({
        cachedPlanLimits: Effect.succeed([reachedAgy]),
        quotaVersion,
        keepAgyLimits: Effect.acquireRelease(
          Effect.sync(() => {
            asked++;
            holding++;
          }),
          () => Effect.sync(() => void holding--)
        ),
      });

      yield* Effect.gen(function* () {
        const refused = yield* Effect.exit(checkPairQuotas(record, [{ task }]));
        expect(Exit.isFailure(refused)).toBe(true);
        expect([asked, holding]).toEqual([1, 0]);

        const quota = yield* startupQuota(task);
        const wait = yield* quota.watch;
        expect(yield* quota.blocker(session(AGY, "antigravity"))).toEqual({ retryAt: null });
        const waiting = yield* Effect.forkChild(wait(Effect.never));

        while (holding === 0) yield* Effect.yieldNow;
        yield* SubscriptionRef.set(quotaVersion, 1);
        yield* Fiber.join(waiting);
        expect(holding).toBe(0);
      }).pipe(Effect.provide(usage));
    }).pipe(Effect.scoped, Effect.timeout("10 seconds"))
  ));
