import { expect, test } from "bun:test";
import {
  applyPlanLimitChange,
  type Capability,
  PlanLimit,
  UsageStreamItem,
} from "@polaris/protocol";
import { Effect, Layer, Stream } from "effect";
import { Headers } from "effect/http";
import { Rpc, RpcMessage } from "effect/rpc";
import { ClientCapabilities } from "../engine/rpc.ts";
import { PlanLimitSink } from "../services.ts";
import { ConnectionUserAccess } from "../userAccess/connection.ts";
import { emptyCodexBar, LimitSourceCache } from "./sources/cache.ts";
import { UsageSessions } from "./sessions.ts";
import { UsageIndexLive } from "./UsageIndex.ts";
import { UsageRpcs, UsageRpcsLive } from "./UsageRpcs.ts";

const limit = PlanLimit.make({
  provider: "codex",
  account: "synthetic-account-hash",
  source: "codexbar",
  harness: "codex",
  kind: "weekly",
  scope: null,
  windowMinutes: 10_080,
  usedPercent: 18,
  status: "ok",
  resetsAt: null,
  observedAt: "2026-12-07T10:00:00Z",
  plan: null,
});

const watch = UsageRpcs.accessHandler("usage.watch");

const request = (client: Rpc.ServerClient) => ({
  client,
  requestId: RpcMessage.RequestId(1),
  headers: Headers.empty,
});

const run = <A, E>(
  check: Effect.Effect<A, E, Effect.Services<typeof watch> | PlanLimitSink | LimitSourceCache>,
  refresh = Effect.void
) => {
  const usage = UsageIndexLive({ dbPath: ":memory:", env: {}, refreshLimitSources: refresh }).pipe(
    Layer.provide(
      Layer.succeed(UsageSessions, {
        history: Effect.succeed([]),
        current: Effect.succeed([]),
        activity: Stream.empty,
      })
    )
  );

  return Effect.runPromise(
    check.pipe(Effect.provide(UsageRpcsLive.pipe(Layer.provideMerge(usage))))
  );
};

const client = (
  holds: () => boolean,
  capabilities: ReadonlyArray<Capability> = [
    "usage.plan-limit-sources",
    "usage.plan-limit-removals",
  ]
) =>
  new Rpc.ServerClient(1)
    .annotate(ClientCapabilities, capabilities)
    .annotate(ConnectionUserAccess, {
      holds,
      refused: () => !holds(),
    });

const framesFrom = (handler: Effect.Success<typeof watch>, from: Rpc.ServerClient) => {
  const stream = handler({}, request(from));

  if (!Stream.isStream(stream)) throw new Error("Expected the server handler to return a Stream");

  return stream;
};

const read = (from: Rpc.ServerClient) =>
  Effect.flatMap(watch, (handler) => Stream.runHead(framesFrom(handler, from)));

test("only a usage watch with user access requests a CLI refresh", async () => {
  let refreshes = 0;
  await run(
    Effect.gen(function* () {
      yield* (yield* PlanLimitSink).report(limit);
      const denied = yield* read(client(() => false));
      expect(denied).toMatchObject({ value: { limit: { usedPercent: 18 } } });
      expect(refreshes).toBe(0);
      const allowed = yield* read(client(() => true));
      expect(allowed).toMatchObject({ value: { limit: { usedPercent: 18 } } });
      expect(refreshes).toBe(1);
    }),
    Effect.sync(() => {
      refreshes++;
    })
  );
});

test("usage watch includes the same account hash only while user access is held", () =>
  run(
    Effect.gen(function* () {
      const sink = yield* PlanLimitSink;
      yield* sink.report(limit);
      const handler = yield* watch;
      let allowed = true;

      const frames = yield* framesFrom(
        handler,
        client(() => allowed)
      ).pipe(
        Stream.take(3),
        Stream.tap((frame) =>
          Effect.gen(function* () {
            if (!UsageStreamItem.guards.PlanLimitChanged(frame) || frame.limit.usedPercent !== 18)
              return;
            allowed = false;
            yield* sink.report(
              PlanLimit.make({ ...limit, observedAt: "2026-12-07T11:00:00Z", usedPercent: 19 })
            );
            yield* sink.noFiveHour({ ...limit, observedAt: "2026-12-07T11:00:00Z" });
          })
        ),
        Stream.runCollect
      );

      expect(frames).toMatchObject([
        { limit: { account: limit.account, usedPercent: 18 } },
        { limit: { account: null, usedPercent: 19 } },
        UsageStreamItem.cases.PlanLimitRemoved.make({
          provider: "codex",
          account: null,
          kind: "five-hour",
        }),
      ]);
    })
  ));

test.each([false, true])("only opted-in Clients receive exact window removals: %s", (exact) =>
  run(
    Effect.gen(function* () {
      const sink = yield* PlanLimitSink;
      const cache = yield* LimitSourceCache;

      const retained = PlanLimit.make({
        ...limit,
        account: null,
        source: "harness",
        usedPercent: 12,
      });

      yield* sink.report(retained);
      yield* sink.report(limit);
      const handler = yield* watch;

      const capabilities: Array<Capability> = [
        "usage.plan-limit-sources",
        "usage.plan-limit-removals",
      ];

      if (exact) capabilities.push("usage.plan-limit-window-removals");

      const frames = yield* framesFrom(
        handler,
        client(() => false, capabilities)
      ).pipe(
        Stream.tap((frame) =>
          Effect.gen(function* () {
            if (!UsageStreamItem.guards.PlanLimitChanged(frame) || frame.limit.usedPercent !== 18)
              return;
            yield* cache.reconcile(emptyCodexBar);
            yield* sink.report(
              PlanLimit.make({ ...retained, scope: "heartbeat", usedPercent: 99 })
            );
          })
        ),
        Stream.takeUntil(
          (frame) =>
            UsageStreamItem.guards.PlanLimitChanged(frame) && frame.limit.scope === "heartbeat"
        ),
        Stream.runCollect
      );

      const removed = frames.filter(UsageStreamItem.guards.PlanLimitRemoved);
      expect(removed).toEqual(
        exact
          ? [
              UsageStreamItem.cases.PlanLimitRemoved.make({
                provider: "codex",
                account: null,
                kind: "weekly",
                scope: null,
              }),
            ]
          : []
      );

      if (exact) {
        const windows = frames
          .filter((frame) => !UsageStreamItem.guards.UsageChanged(frame))
          .reduce<ReadonlyArray<PlanLimit>>(applyPlanLimitChange, []);

        expect(windows.find((window) => window.scope === null)).toEqual(retained);
      }
    })
  )
);
