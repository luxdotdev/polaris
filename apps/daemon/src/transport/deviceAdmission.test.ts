import { expect, test } from "bun:test";
import { join } from "node:path";
import { connectRpc, socketTransport } from "@polaris/client";
import {
  encodeBlobFrame,
  LinkedDevice,
  LinkedDeviceId,
  type LinkedDeviceKind,
} from "@polaris/protocol";
import { toBase64Url } from "@polaris/protocol/relay";
import {
  acceptHandshake,
  generateStaticKeyPair,
  RelayInitiator,
} from "@polaris/protocol/relay/party";
import { Deferred, Effect, Exit, Layer, Queue, Stream } from "effect";
import { makeDevice } from "../linkedDevices/device.testing.ts";
import { DeviceConnections } from "../linkedDevices/route.ts";
import { DeviceSession } from "../linkedDevices/session.ts";
import { scopedTempDir } from "../platform/tempDir.testing.ts";
import { ServerRpcs } from "./rpcs.ts";
import { startServer } from "./server.ts";
import { hello } from "./userAccessServer.testing.ts";

// Hand off an admitted session at the Relay route's boundary. Forward Noise records in memory
// so the test observes the Host ending the session, not a relay socket timeout.
const connectDevice = Effect.fnUntraced(function* (
  connections: DeviceConnections["Service"],
  kind: LinkedDeviceKind
) {
  const device = yield* Effect.promise(makeDevice);
  const host = generateStaticKeyPair();
  const initiator = new RelayInitiator(device.noise, host.publicKey);
  const accepted = acceptHandshake(host, initiator.init, () => true);

  const served = new DeviceSession(device.address, accepted.session, {
    send: async (_, records) => records.forEach((record) => peer.receive(record)),
    ended: () => peer.end(),
  });

  const peer = new DeviceSession(device.address, initiator.finish(accepted.reply), {
    send: async (_, records) => records.forEach((record) => served.receive(record)),
    ended: () => served.end(),
  });

  yield* connections.serve(
    served,
    new LinkedDevice({
      kind,
      id: LinkedDeviceId.make(kind),
      name: kind,
      noiseKey: toBase64Url(device.noise.publicKey),
      relayAddress: device.address,
      createdAt: "2026-01-01T00:00:00.000Z",
      lastUsedAt: null,
      unlinkedAt: null,
    })
  );

  return peer;
});

const setup = Effect.fnUntraced(function* (kind: LinkedDeviceKind | "desktop") {
  const root = yield* scopedTempDir("pl-cap-", { short: true });
  const connections = yield* Deferred.make<DeviceConnections["Service"]>();
  const entered = yield* Queue.unbounded<void>();
  const released = yield* Queue.unbounded<void>();

  const server = yield* startServer({
    root,
    socketPath: join(root, "d.sock"),
    lockPath: join(root, "d.lock"),
    handlers: Layer.merge(
      Layer.effectDiscard(
        Effect.flatMap(DeviceConnections, (service) => Deferred.succeed(connections, service))
      ),
      ServerRpcs.toLayerHandler("subscribeHost", () =>
        Stream.fromEffect(Queue.offer(entered, undefined).pipe(Effect.andThen(Effect.never))).pipe(
          Stream.ensuring(Queue.offer(released, undefined))
        )
      )
    ),
  });

  const transport =
    kind === "desktop"
      ? yield* socketTransport(server.socketPath)
      : yield* connectDevice(yield* Deferred.await(connections), kind);

  const rpc = yield* connectRpc(transport);
  yield* rpc.client.hello(hello());

  return { transport, rpc, entered, released };
});

const devices: LinkedDeviceKind[] = ["web-app", "app"];

test.each(devices)(
  "%s: the 33rd live subscription closes the session and releases all 32 handlers",
  async (kind) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { rpc, entered, released } = yield* setup(kind);

          const subscribe = rpc.client
            .subscribeHost({ afterSequence: null })
            .pipe(Stream.runDrain, Effect.forkScoped);

          for (let i = 0; i < 32; i++) {
            yield* subscribe;
            yield* Queue.take(entered);
          }

          yield* subscribe;

          const result = yield* Effect.race(
            Effect.as(Queue.take(entered), "started"),
            Effect.as(Effect.exit(rpc.wire.closed), "closed")
          );

          expect(result).toBe("closed");

          for (let i = 0; i < 32; i++) yield* Queue.take(released);
        })
      )
    );
  }
);

test.each([...devices, "desktop"] as const)(
  "%s: only remote Wires close above 128 unclaimed blobs",
  async (kind) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { transport, rpc } = yield* setup(kind);
          const frame = (i: number) => encodeBlobFrame(`blob-${i}`, Uint8Array.of(1), true);
          yield* transport.write(Buffer.concat(Array.from({ length: 128 }, (_, i) => frame(i))));
          // Each RPC is a barrier: the Wire must have consumed every preceding blob frame.
          yield* rpc.client["devices.list"]();
          yield* transport.write(frame(128));
          const result = yield* Effect.exit(rpc.client["devices.list"]());
          expect(Exit.isSuccess(result)).toBe(kind === "desktop");

          if (kind !== "desktop") yield* Effect.exit(rpc.wire.closed);
        })
      )
    );
  }
);
