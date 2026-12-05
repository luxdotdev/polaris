/**
 * The Polaris Gateway's Noise session served (apps/gateway/README.md, "The RPC group"): only
 * `RemoteAgentRpcs`, each request admitted on its own token. No `hello`, no feeds, nothing of
 * `DaemonRpcs`. Built with the Daemon's handlers; it binds itself into the route's `GatewayPeer`.
 */
import { type ByteTransport, type HarnessKind, RemoteAgentRpcs, makeWire } from "@polaris/protocol";
import { Effect, Layer, Option, Predicate, Queue } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { FromClientEncoded } from "effect/rpc/RpcMessage";
import { Engine } from "../engine/Engine.ts";
import { Availability } from "../harness/availability/Availability.ts";
import { modelListing } from "../harness/modelListing.ts";
import { GatewayPeer } from "../linkedDevices/route.ts";
import { remoteCall, type RemotePorts, remoteSummary } from "../mcp/remote/index.ts";
import { startedBy } from "../mcp/remote/ports.ts";
import { hostSessionDefaultsAt } from "../mcp/sessions/defaults.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { HarnessRegistry } from "../services.ts";
import { EventStore } from "../store/EventStore.ts";
import { VERSION } from "../service/platform.ts";
import { RemoteAgentRoute } from "./route.ts";

/** The gateway sends small requests; a frame past this is no gateway's. */
const GATEWAY_WIRE = { maxBlobBytes: 0, maxBufferedBlobBytes: 0, maxQueuedJsonBytes: 1024 * 1024 };

const makePorts = Effect.gen(function* () {
  const engine = yield* Engine;
  const store = yield* EventStore;
  const availability = Option.getOrNull(yield* Effect.serviceOption(Availability));
  const registry = yield* Effect.serviceOption(HarnessRegistry);

  const listed = new Map<HarnessKind, ReadonlyArray<string>>();

  const ask = (harness: HarnessKind) =>
    Option.match(registry, {
      onNone: () => Effect.succeed<ReadonlyArray<string>>([]),
      onSome: (harnesses) =>
        harnesses.get(harness).pipe(
          Effect.flatMap(modelListing),
          Effect.map(({ models }) => models.map((model) => model.id)),
          Effect.tap((ids) => Effect.sync(() => listed.set(harness, ids))),
          Effect.timeout("10 seconds"),
          Effect.orElseSucceed(() => [])
        ),
    });

  const ports: RemotePorts = {
    store,
    dispatch: engine.dispatch,
    harnesses: () =>
      availability === null
        ? Effect.succeed([])
        : Effect.map(availability.get(false), (host) =>
            host.harnesses.map((entry) => ({
              kind: entry.harness,
              ready: entry.status === "ready",
              status: entry.status,
            }))
          ),
    models: (harness, wanted) => {
      const cached = listed.get(harness);

      return cached !== undefined || !wanted ? Effect.succeed(cached ?? []) : ask(harness);
    },
    defaults: hostSessionDefaultsAt(),
    idempotency: idempotency(),
    version: VERSION,
  };

  return ports;
});

const handlersFor = (ports: RemotePorts, route: RemoteAgentRoute["Service"]) =>
  RemoteAgentRpcs.toLayer({
    "remoteAgent.summary": ({ token }) =>
      Effect.flatMap(route.admit(token), (caller) => remoteSummary(ports, caller)),
    "remoteAgent.call": ({ token, tool, input }) =>
      Effect.flatMap(route.admit(token), (caller) => remoteCall(ports, caller, tool, input)),
  });

const serialization = RpcSerialization.json;

/** One gateway session: a Wire over the Noise session and an RPC server with one client. */
const serveSession = (transport: ByteTransport, handlers: ReturnType<typeof handlersFor>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const parser = serialization.makeUnsafe();
      const disconnects = yield* Queue.unbounded<number>();

      let deliver: ((clientId: number, data: FromClientEncoded) => Effect.Effect<void>) | null =
        null;

      const onJson = (text: string) =>
        Effect.suspend(() => {
          let messages: ReadonlyArray<FromClientEncoded>;

          try {
            // SAFETY: as in effect/rpc's own protocols, the envelope is trusted and RpcServer
            // decodes each payload against its Rpc schema.
            messages = parser.decode(text) as ReadonlyArray<FromClientEncoded>;
          } catch {
            return transport.close;
          }

          return Effect.forEach(messages, (message) => deliver?.(0, message) ?? Effect.void, {
            discard: true,
          });
        });

      const wire = yield* makeWire(transport, onJson, { ...GATEWAY_WIRE, blobIdPrefix: "d" });

      const protocol = yield* RpcServer.Protocol.make((write) => {
        deliver = write;

        return Effect.succeed({
          disconnects,
          send: (_clientId, response) => {
            const text = parser.encode(response);

            return Predicate.isString(text) ? Effect.ignore(wire.sendJson(text)) : Effect.void;
          },
          end: () => transport.close,
          clientIds: Effect.succeed(new Set([0])),
          initialMessage: Effect.succeedNone,
          supportsAck: true,
          supportsTransferables: false,
          supportsSpanPropagation: false,
          supportsNotifications: false,
          codecFor: serialization.codecFor,
        });
      });

      yield* RpcServer.make(RemoteAgentRpcs, { disableFatalDefects: true, concurrency: 8 }).pipe(
        Effect.provideService(RpcServer.Protocol, protocol),
        Effect.provide(handlers),
        Effect.forkScoped
      );

      yield* Effect.ignore(wire.closed);
      yield* Queue.offer(disconnects, 0);
    })
  ).pipe(Effect.ensuring(transport.close));

/** Binds the gateway's sessions to their server, and the route's per-agent session counts. */
export const RemoteAgentServing = Layer.effectDiscard(
  Effect.gen(function* () {
    const peer = yield* GatewayPeer;
    const route = yield* RemoteAgentRoute;
    const ports = yield* makePorts;
    const handlers = handlersFor(ports, route);
    const context = yield* Effect.context<never>();
    const runFork = Effect.runForkWith(context);
    const model = Effect.runSyncWith(context);

    route.bindSessions((clientId) => {
      let count = 0;

      for (const { session } of model(ports.store.model).sessions.values())
        if (session.state !== "archived" && startedBy(session.starter, { clientId })) count++;

      return count;
    });

    peer.setServe((session) => {
      route.seen();
      runFork(serveSession(session, handlers));
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => peer.setServe((session) => session.end())));
  })
);
