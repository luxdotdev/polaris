import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Attempt,
  CommandId,
  HostId,
  MessageTarget,
  RemoteDeliveryPacket,
  ReviewAction,
} from "@polaris/protocol";
import { Effect, Layer, Option, Stream, Struct } from "effect";
import { C, CID, HOST, LEAD, draft, report } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationOwner } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { RemoteDeliveries } from "../transfers/delivery.ts";
import { TransferStorage } from "../transfers/storage.ts";
import { ConstellationDelivery } from "./index.ts";
import { setup, WORKER, world } from "./testing.ts";

const attempt = new Attempt(Struct.assign(draft(), { hostId: HostId.make("remote-worker") }));

const snapshot = <A, E>(stream: Stream.Stream<A, E>) =>
  stream.pipe(Stream.runHead, Effect.map(Option.getOrThrow), Effect.timeout("2 seconds"));

const outbox = (path: string) =>
  RemoteDeliveries.layer.pipe(
    Layer.provide(TransferStorage.layer(path)),
    Layer.provide(Layer.succeed(ConstellationOwner)(HOST))
  );

test("a remote message expires from the relay outbox on settlement and stays expired after a restart", async () => {
  const dir = newTempDir("polaris-remote-msg-expiry-");
  const path = join(dir, "transfers.sqlite");

  try {
    const packet = await Effect.runPromise(
      Effect.gen(function* () {
        const relay = yield* RemoteDeliveries;

        const owner = world(":memory:", {
          attempt,
          remoteSend: (packet) => relay.send(RemoteDeliveryPacket.make(packet)).pipe(Effect.orDie),
          remoteExpire: (id, attemptId) => relay.expire(id, attemptId).pipe(Effect.orDie),
        });

        return yield* Effect.promise(() =>
          owner.run(
            Effect.gen(function* () {
              yield* setup();
              const store = yield* EventStore;
              const graphs = yield* Constellations;
              const delivery = yield* ConstellationDelivery;
              yield* delivery.start();
              yield* graphs.command(
                { kind: "session", sessionId: LEAD },
                CommandId.make("queue-remote"),
                C.Message.make({
                  constellationId: CID,
                  target: MessageTarget.cases.Worker.make({ attemptId: attempt.id }),
                  text: "Queued to the other Host",
                })
              );

              const [queued] = yield* snapshot(
                relay.watch.pipe(Stream.filter((batch) => batch.length > 0))
              );

              yield* graphs.command(
                { kind: "session", sessionId: WORKER },
                CommandId.make("claim-remote"),
                C.WorkerClaim.make({
                  constellationId: CID,
                  attemptId: attempt.id,
                  claim: report(),
                })
              );

              const record = (yield* store.model).constellations.get(CID)!;

              expect(record.graph.attempts[0]?.state).toBe("review");
              expect(record.messages.size).toBe(1);
              yield* graphs.command(
                { kind: "user" },
                CommandId.make("settle-remote"),
                C.Review.make({
                  constellationId: CID,
                  attemptId: attempt.id,
                  revision: record.graph.attempts[0]!.revision,
                  action: ReviewAction.cases.Stop.make({ reason: "Do not restart this worker" }),
                })
              );
              expect(
                yield* snapshot(relay.watch.pipe(Stream.filter((batch) => batch.length === 0)))
              ).toEqual([]);
              yield* delivery.acknowledge(queued!.id, WORKER);

              const settled = (yield* store.model).constellations.get(CID)!;
              expect(settled.messages.size).toBe(0);
              expect(settled.inputDeliveries.size).toBe(0);

              return queued!;
            })
          )
        );
      }).pipe(Effect.provide(outbox(path)))
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const relay = yield* RemoteDeliveries;
        expect(yield* snapshot(relay.watch)).toEqual([]);
        expect(yield* relay.send(packet)).toBe("expired");
      }).pipe(Effect.provide(outbox(path)))
    );
  } finally {
    removeTempDir(dir);
  }
});
