/**
 * The Polaris Gateway's Noise session served (apps/gateway/README.md, "The RPC group"): only
 * `RemoteAgentRpcs`, each request admitted on its own token. No `hello`, no feeds, nothing of
 * `DaemonRpcs`. Built with the Daemon's handlers; it binds itself into the route's `GatewayPeer`.
 */
import { type ByteTransport, type HarnessKind, RemoteAgentRpcs, makeWire } from "@polaris/protocol";
import {
  Clock,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Queue,
  type Scope,
} from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { FromClientEncoded } from "effect/rpc/RpcMessage";
import { Engine } from "../engine/Engine.ts";
import { Availability } from "../harness/availability/Availability.ts";
import { HarnessModelLists } from "../harness/HarnessRpcs.ts";
import { GatewayPeer } from "../linkedDevices/route.ts";
import { remoteCall, type RemotePorts, remoteSummary } from "../mcp/remote/index.ts";
import { startedBy } from "../mcp/remote/ports.ts";
import { hostSessionDefaultsAt } from "../mcp/sessions/defaults.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { EventStore } from "../store/EventStore.ts";
import { VERSION } from "../service/platform.ts";
import { RemoteAgentRoute } from "./route.ts";

/** The gateway sends small requests; a frame past this is no gateway's. */
const GATEWAY_WIRE = { maxBlobBytes: 0, maxBufferedBlobBytes: 0, maxQueuedJsonBytes: 1024 * 1024 };

/** How long after a failed listing only a listing someone else got is answered. */
export const FAILURE_REMEMBERED = Duration.minutes(1);

const NONE: ReadonlyArray<string> = [];

/**
 * A Harness's Model ids from the Host's shared listing. That listing never caches a failure and
 * asking again may start the Harness, so a failure is remembered here (ENG-1198).
 */
export const listedModels = (list: HarnessModelLists["Service"], scope: Scope.Scope) => {
  const failedAt = new Map<HarnessKind, number>();

  const ask = Effect.fnUntraced(function* (harness: HarnessKind, starts: boolean) {
    const failed = failedAt.get(harness);
    const now = yield* Clock.currentTimeMillis;

    const cacheOnly =
      !starts || (failed !== undefined && now - failed < Duration.toMillis(FAILURE_REMEMBERED));

    return yield* list({ harness, refresh: false }, cacheOnly).pipe(
      Effect.map(({ models }) => models.map((model) => model.id)),
      // A cache-only miss starts nothing, so it doesn't extend the wait.
      Effect.tapError(() =>
        cacheOnly
          ? Effect.void
          : Effect.map(Clock.currentTimeMillis, (at) => void failedAt.set(harness, at))
      ),
      Effect.orElseSucceed(() => NONE)
    );
  });

  /** Empty when the Harness gives none within `patience`; without `starts`, only what is cached. */
  return (harness: HarnessKind, patience: Duration.Input, starts = true) =>
    // Forked: giving up on a slow listing must not cancel the one other askers share.
    ask(harness, starts).pipe(
      Effect.forkIn(scope),
      Effect.flatMap(Fiber.join),
      Effect.timeoutOrElse({ duration: patience, orElse: () => Effect.succeed(NONE) })
    );
};

const makePorts = Effect.gen(function* () {
  const engine = yield* Engine;
  const store = yield* EventStore;
  const availability = Option.getOrNull(yield* Effect.serviceOption(Availability));
  const list = yield* HarnessModelLists;
  const listed = listedModels(list, yield* Effect.scope);

  const ports: RemotePorts = {
    store,
    dispatch: engine.dispatch,
    harnesses: (cached) =>
      availability === null
        ? Effect.succeed([])
        : Effect.map(
            availability.get(cached === undefined ? "without-usage" : "cache-only"),
            (host) =>
              host.harnesses.map((entry) => ({
                kind: entry.harness,
                ready: entry.status === "ready",
                status: entry.status,
              }))
          ),
    // The summary waits less: the gateway gives a Host 5 seconds in all.
    models: (harness, how) =>
      listed(harness, how === "wanted" ? "10 seconds" : "3 seconds", how !== "cached"),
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
