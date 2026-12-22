import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
import { Deferred, Effect, Context, Exit, Layer, Stream, Predicate, Option, Scope } from "effect";
import { HostRegistry } from "../../../../../packages/client/src/HostRegistry.ts";
import {
  HostConnector,
  HostTarget,
  makeHostConnection,
} from "../../../../../packages/client/src/HostConnection.ts";
import { ConstellationRelay } from "../../../../../packages/client/src/constellation/relay.ts";
import { CID, draft } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { applyWorkerDelivery, ConstellationSessionEffects } from "../delivery/index.ts";
import { finish, signal, WORKER } from "../delivery/testing.ts";
import { fakeHost, testIdentity } from "../transfers/fakeHost.testing.ts";
import { transferError } from "../worktrees.ts";
import { pendingInputs } from "../delivery/messages.ts";
import { watchInputDelivered } from "./remoteDelivery.testing.ts";
import { validateRemoteDelivery } from "./remoteDelivery.ts";
import {
  blockedPair,
  acceptFeed,
  startOwnerDelivery,
  localRetryRelay,
  type TestHost,
} from "./remoteOwnerReconnect.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";

const startClient = Effect.fnUntraced(function* (
  roots: { owner: string; worker: string },
  onWatch: (epoch: number) => void,
  onAck: (epoch: number) => void
) {
  let ownerEpoch = 0;

  const connector = Layer.succeed(HostConnector)({
    connect: (options) =>
      Effect.gen(function* () {
        const connection = yield* makeHostConnection(options);

        if (options.key !== "owner") return connection;
        const epoch = ++ownerEpoch;

        const awaitSession = yield* Effect.cached(
          connection.awaitSession.pipe(
            Effect.map((session) => {
              const watch = session.client["constellation.delivery.watch"];
              const ack = session.client["constellation.delivery.ack"];

              const client = { ...session.client };
              Object.defineProperties(client, {
                "constellation.delivery.watch": {
                  value: (...args: Parameters<typeof watch>) => {
                    onWatch(epoch);

                    return watch(...args);
                  },
                },
                "constellation.delivery.ack": {
                  value: (...args: Parameters<typeof ack>) => {
                    onAck(epoch);

                    return ack(...args);
                  },
                },
              });

              return { ...session, client };
            })
          )
        );

        return { ...connection, awaitSession };
      }),
  });

  const services = yield* Layer.build(HostRegistry.layer.pipe(Layer.provide(connector)));
  const registry = Context.get(services, HostRegistry);
  yield* Layer.build(ConstellationRelay.layer.pipe(Layer.provide(Layer.succeedContext(services))));

  for (const [key, root] of Object.entries(roots)) {
    const connection = yield* registry.add({
      key,
      name: key,
      target: HostTarget.Local({ socketPath: join(root, "daemon.sock") }),
      identity: testIdentity,
    });

    yield* connection.awaitSession;
  }

  return registry;
});

const checkRetryBudget = async (owner: TestHost, worker: TestHost, count: () => number) => {
  const scheduler = new EffectStepScheduler();

  const scope = Scope.makeUnsafe();

  try {
    const relay = await scheduler.runNow(localRetryRelay(owner, worker).pipe(Scope.provide(scope)));

    const state = () =>
      scheduler.runNow(
        Effect.map(
          owner.store.model,
          (model) => model.constellations.get(CID)!.graph.attempts[0]!.state
        )
      );

    await scheduler.settleOrThrow();
    expect(count()).toBe(2);
    expect(await state()).toBe("blocked");
    await scheduler.runNow(relay.retry);
    await scheduler.settleOrThrow();
    expect(count()).toBe(4);
    expect(await state()).toBe("blocked");
  } finally {
    try {
      await scheduler.runNow(Scope.close(scope, Exit.void));
    } finally {
      scheduler.teardown();
    }
  }
};

const recordTrace = Effect.fnUntraced(function* (owner: TestHost, worker: TestHost) {
  const dir = process.env.POLARIS_TRACE_DIR;

  if (dir === undefined) return;

  const events = yield* owner.store.readConstellationEvents({
    constellationId: CID,
    after: 0,
    upTo: (yield* owner.store.model).sequence,
  });

  const turns = yield* worker.store.readEvents({
    after: 0,
    upTo: (yield* worker.store.model).sequence,
    sessionId: WORKER,
  });

  const batches = [...Map.groupBy(events, (e) => e.commandId ?? "ack").values()];
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "constellation-owner-reconnect.json"),
    JSON.stringify({
      version: 1,
      ownerHostId: owner.host.hostId,
      batches: batches.flatMap((batch) => [
        ...(batch.some((e) => Predicate.isTagged(e.event, "AttemptUnblocked"))
          ? [{ hostId: worker.host.hostId, events: turns.map((e) => e.event) }]
          : []),
        { hostId: owner.host.hostId, events: batch.map((e) => e.event) },
      ]),
    })
  );
});

for (const [failure, name] of [
  [
    "owner-reconnect",
    "an owner reconnect during a busy Turn acknowledges on the new session, never the stale one",
  ],
  ["assignment", "a retryable E-ASSIGNMENT refusal is retried until one Turn is delivered"],
  [
    "persistent",
    "a persistent E-ASSIGNMENT refusal stops after two applies per relay pass and stays blocked until relay.retry",
  ],
] as const) {
  test(
    name,
    async () => {
      const roots = {
        owner: newTempDir("block-cycles-owner-", { short: true }),
        worker: newTempDir("block-cycles-worker-", { short: true }),
      };

      try {
        await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const arrived = yield* Deferred.make<void>();
              let applications = 0;
              let turns = 0;
              const reconnected = yield* Deferred.make<void>();
              const ackEpochs: number[] = [];

              const effects = ConstellationSessionEffects.of({
                canSteer: () => Effect.succeed(true),
                runTurn: (turn) =>
                  Effect.gen(function* () {
                    turns++;
                    yield* signal(turn.sessionId, { type: "harness.opened" }).pipe(
                      Effect.provideService(EventStore, worker.store),
                      Effect.orDie
                    );
                  }),
                steer: () => Effect.succeed(true),
                interrupt: () => Effect.void,
                retire: () => Effect.void,
              });

              const worker: TestHost = yield* fakeHost(roots.worker, {
                delivery: {
                  apply: (packet) =>
                    Effect.gen(function* () {
                      applications++;

                      if (
                        failure === "persistent" ||
                        (failure === "assignment" && applications === 1)
                      )
                        return yield* transferError(
                          "E-ASSIGNMENT",
                          "Assignment mirror is not ready",
                          true
                        );
                      yield* applyWorkerDelivery(packet, (p, model) =>
                        Effect.gen(function* () {
                          yield* validateRemoteDelivery(
                            p,
                            model,
                            yield* worker.storage.assignments.pipe(Effect.orDie)
                          );
                          yield* Deferred.succeed(arrived, undefined);
                        })
                      ).pipe(
                        Effect.provideService(EventStore, worker.store),
                        Effect.provideService(ConstellationSessionEffects, effects),
                        Effect.mapError((error) => transferError("E-DELIVERY", error.message))
                      );
                    }),
                },
              });

              const owner = yield* fakeHost(roots.owner);
              yield* blockedPair(owner, worker);
              const delivery = yield* startOwnerDelivery(owner);
              yield* acceptFeed(owner);
              const inputDelivered = yield* watchInputDelivered(owner.store, CID, WORKER);
              yield* owner.deliveries.watch.pipe(
                Stream.filter((packets) => packets.some((packet) => packet.sessionId === WORKER)),
                Stream.take(1),
                Stream.runDrain
              );

              if (failure === "persistent") {
                yield* Effect.promise(() => checkRetryBudget(owner, worker, () => applications));

                return;
              }

              const registry = yield* startClient(
                roots,
                (epoch) => {
                  if (epoch === 2) Deferred.doneUnsafe(reconnected, Effect.void);
                },
                (epoch) => ackEpochs.push(epoch)
              );

              yield* Deferred.await(arrived);
              const record = (yield* owner.store.model).constellations.get(CID)!;
              expect(record.graph.attempts[0]!.state).toBe("blocked");
              const input = pendingInputs(record).find((pending) => pending.sessionId === WORKER)!;

              if (failure === "owner-reconnect") {
                const old = Option.getOrThrow(yield* registry.get("owner"));
                const prior = yield* old.awaitSession;
                yield* registry.remove("owner");

                const next = yield* registry.add({
                  key: "owner",
                  name: "owner",
                  target: HostTarget.Local({ socketPath: join(roots.owner, "daemon.sock") }),
                  identity: testIdentity,
                });

                expect(yield* next.awaitSession).not.toBe(prior);
                yield* Deferred.await(reconnected);
              }

              yield* finish(WORKER).pipe(Effect.provideService(EventStore, worker.store));
              yield* inputDelivered(input.id);
              expect(turns).toBe(1);

              expect(ackEpochs).toEqual([failure === "owner-reconnect" ? 2 : 1]);

              const events = yield* owner.store.readConstellationEvents({
                constellationId: CID,
                after: 0,
                upTo: (yield* owner.store.model).sequence,
              });

              expect(
                events.filter((e) => Predicate.isTagged(e.event, "AttemptUnblocked"))
              ).toHaveLength(1);
              expect(
                events.filter((e) => Predicate.isTagged(e.event, "WorkerInputDelivered"))
              ).toHaveLength(1);
              expect(
                (yield* owner.deliveries.watch.pipe(Stream.take(1), Stream.runCollect))[0]
              ).toEqual([]);

              if (failure === "assignment") expect(applications).toBeGreaterThanOrEqual(2);
              yield* delivery.flush();
              expect(turns).toBe(1);
              expect(
                (yield* owner.store.model).constellations
                  .get(CID)!
                  .graph.attempts.find((a) => a.id === draft().id)!.blockedOn
              ).toEqual([]);

              if (failure === "owner-reconnect") yield* recordTrace(owner, worker);
            })
          )
        );
      } finally {
        removeTempDir(roots.owner);
        removeTempDir(roots.worker);
      }
    },
    15_000
  );
}
