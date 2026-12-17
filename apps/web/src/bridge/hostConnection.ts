/**
 * One Host's Relay connection in the browser, modelled on `apps/mobile/src/runtime/hostConnection.ts`:
 * hybrid Noise over `@polaris/client/relay`, `DaemonRpcs` over `@polaris/client/rpc`, Connection
 * State via `@polaris/client/connection`, and resumable Host/Session feeds via `@polaris/client/resume`.
 */
import {
  connectionMachine,
  connectionStateOf,
  type ConnectionSnapshot,
  DEFAULT_POLICY,
  initialConnection,
  type ReconnectPolicy,
} from "@polaris/client/connection";
import { ConnectFailure } from "@polaris/client/failures";
import { relaySessionTransport, RelaySocket } from "@polaris/client/relay";
import { type LiveSource, openHostFeed, openSessionFeed } from "@polaris/client/resume";
import {
  type ClientBlobs,
  connectRpcWith,
  type DaemonClient,
  type RpcConnection,
} from "@polaris/client/rpc";
import {
  type BlobId,
  type ByteTransport,
  Capability,
  ExtensionDaemonRpcs,
  type HostInfo,
  type HostStreamItem,
  type NotFound,
  type NotGranted,
  PROTOCOL_VERSION,
  encodeWebAppInit,
  webAppHostSupport,
  type SessionId,
  type SessionStreamItem,
  TransportError,
} from "@polaris/protocol";
import { fromBase64Url } from "@polaris/protocol/relay";
import type { RelayIdentity } from "@polaris/protocol/relay/party";
import {
  Predicate,
  Cause,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Redacted,
  Scope,
  Stream,
} from "effect";
import type { RpcGroup } from "effect/rpc";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import type { ConnectionStatusView, HostView } from "../../../desktop/src/shared/api.ts";
import type { SessionSocket } from "../../../../packages/client/src/relay/session.ts";
import { webHostCapabilities } from "./classification.ts";
import type { WebDeviceKeys, WebHostDescriptor, WebRelayCredentials } from "./credentials.ts";

type DeviceClient = RpcConnection<RpcGroup.Rpcs<typeof ExtensionDaemonRpcs>>["client"];

export const WEB_PING_INTERVAL_MS = 15_000;

export const WEB_STATEMENT_REFRESH_MS = 10 * 60_000;

export const WEB_CLIENT_NAME = "Polaris Web";

export const WEB_CLIENT_VERSION = "0.14.0";

/** Live connection to a Host's Daemon; invalid once its epoch changes. */
export interface LiveRelayHost {
  readonly epoch: number;
  readonly client: DeviceClient;
  readonly blobs: ClientBlobs;
  readonly host: HostInfo;
  readonly capabilities: ReadonlyArray<Capability>;
  readonly signal: AbortSignal;
}

export class NotConnectedError extends Error {
  readonly _tag = "NotConnected";

  constructor(readonly hostKey: string) {
    super(`${hostKey} is not connected`);
  }
}

export interface RelayHostConnection {
  readonly update: (next: WebHostDescriptor) => void;
  readonly view: () => HostView;
  readonly live: () => LiveRelayHost | null;
  readonly subscribeStatus: (listener: () => void) => () => void;
  readonly run: <A, E>(use: (live: LiveRelayHost) => Effect.Effect<A, E>) => Promise<A>;
  readonly withBlob: <A, E>(
    bytes: Uint8Array,
    use: (blobId: BlobId, live: LiveRelayHost) => Effect.Effect<A, E>
  ) => Promise<A>;
  readonly hostStream: () => Stream.Stream<HostStreamItem, NotGranted | RpcClientError>;
  readonly sessionStream: (
    sessionId: SessionId,
    turnLimit: number | null
  ) => Stream.Stream<SessionStreamItem, NotFound | NotGranted | RpcClientError>;
  readonly retryNow: () => void;
  readonly close: () => Promise<void>;
}

/** Shared RelaySocket pool keyed by relay URL, closed when the bridge shuts down. */
export class RelaySocketPool {
  private readonly sockets = new Map<string, { socket: SessionSocket; stop: () => void }>();

  constructor(
    private readonly createSocket?: (url: string, identity: RelayIdentity) => SessionSocket
  ) {}

  get(url: string, identity: RelayIdentity): SessionSocket {
    const existing = this.sockets.get(url);

    if (existing !== undefined) return existing.socket;

    if (this.createSocket !== undefined) {
      const socket = this.createSocket(url, identity);

      this.sockets.set(url, { socket, stop: () => {} });

      return socket;
    }

    const socket = new RelaySocket({ url, identity, reconnect: true });

    this.sockets.set(url, { socket, stop: () => socket.stop() });

    return socket;
  }

  retain(urls: ReadonlySet<string>): void {
    for (const [url, entry] of this.sockets) {
      if (urls.has(url)) continue;
      this.sockets.delete(url);
      entry.stop();
    }
  }

  close(): void {
    this.retain(new Set());
  }
}

const transient = (reason: "unreachable" | "timeout" | "connection-lost", detail: string) =>
  new ConnectFailure({ kind: "transient", reason, detail });

const mismatch = (version: number) =>
  new ConnectFailure({
    kind: "needs-attention",
    reason: "protocol-mismatch",
    detail:
      version > PROTOCOL_VERSION
        ? "Reload the web app to reach this host."
        : "Update this host from the desktop app.",
    older: version > PROTOCOL_VERSION ? "client" : "daemon",
  });

const failureOf = (cause: Cause.Cause<unknown>): ConnectFailure => {
  const error = Cause.squash(cause);

  return error instanceof ConnectFailure
    ? error
    : transient("connection-lost", error instanceof Error ? error.message : String(error));
};

const sleeper = () => {
  let wake = () => {};

  const sleep = (delay: number | null) =>
    new Promise<void>((resolve) => {
      const timer = delay === null ? null : setTimeout(resolve, delay);

      wake = () => {
        if (timer !== null) clearTimeout(timer);
        resolve();
      };
    });

  return { sleep, wake: () => wake() };
};

const openHostTransport = (
  descriptor: WebHostDescriptor,
  credentials: WebRelayCredentials,
  pool: RelaySocketPool,
  keys: WebDeviceKeys,
  proof: string | null
): Effect.Effect<ByteTransport, TransportError, Scope.Scope> => {
  if (credentials.openTransport !== undefined) return credentials.openTransport(descriptor);

  const noiseKey = Option.getOrNull(fromBase64Url(descriptor.hostNoiseKey));

  if (noiseKey === null)
    return Effect.fail(new TransportError({ message: "the Host's Noise key is malformed" }));

  const socket = pool.get(descriptor.relayUrl, keys.identity);

  return relaySessionTransport(
    socket,
    { address: descriptor.hostAddress, noiseKey },
    keys.noise,
    proof === null ? undefined : encodeWebAppInit(proof)
  );
};

export interface RelayHostConnectionOptions {
  readonly descriptor: WebHostDescriptor;
  readonly credentials: WebRelayCredentials;
  readonly pool: RelaySocketPool;
  readonly policy?: Partial<ReconnectPolicy> | undefined;
  readonly pingIntervalMs?: number | undefined;
  readonly version?: string | undefined;
}

const sameTransport = (a: WebHostDescriptor, b: WebHostDescriptor) =>
  a.hostId === b.hostId &&
  a.protocolVersion === b.protocolVersion &&
  a.relayUrl === b.relayUrl &&
  a.hostAddress === b.hostAddress &&
  a.hostNoiseKey === b.hostNoiseKey;

export const openRelayHostConnection = (
  options: RelayHostConnectionOptions
): RelayHostConnection => {
  const { credentials, pool } = options;
  let descriptor = options.descriptor;
  let generation = 0;
  const policy = { ...DEFAULT_POLICY, ...options.policy };
  let snapshot: ConnectionSnapshot = initialConnection(policy, Date.now());
  let since = Date.now();
  let live: LiveRelayHost | null = null;
  let host: HostInfo | null = null;
  let capabilities: ReadonlyArray<Capability> = [];
  let latencyMs: number | null = null;
  let lastSeenAt: number | null = null;
  let nextAttemptAt: number | null = null;
  let closed = false;
  let current: Fiber.Fiber<never, unknown> | null = null;
  const statusListeners = new Set<() => void>();
  const liveWaiters = new Set<{ minEpoch: number; resolve: (l: LiveRelayHost) => void }>();
  const waiting = sleeper();
  const feedScope = Effect.runSync(Scope.make());

  const buildStatus = (): ConnectionStatusView => ({
    state: connectionStateOf(snapshot),
    failure:
      snapshot.context.failure === null
        ? null
        : {
            kind: snapshot.context.failure.kind,
            reason: snapshot.context.failure.reason,
            detail: snapshot.context.failure.detail,
            older: snapshot.context.failure.older,
          },
    attempt: snapshot.context.attempt,
    since,
    nextAttemptAt,
    host,
    capabilities,
    epoch: snapshot.context.epoch,
    latencyMs,
    lastSeenAt,
  });

  const buildView = (): HostView => ({
    key: descriptor.key,
    label: descriptor.label,
    colour: descriptor.colour ?? null,
    alias: null,
    kind: "relay",
    proofHarness: false,
    status: buildStatus(),
  });

  let currentView = buildView();

  const notifyChanged = () => {
    currentView = buildView();

    for (const listener of statusListeners) listener();

    if (live !== null) {
      for (const waiter of Array.from(liveWaiters)) {
        if (live.epoch >= waiter.minEpoch) {
          liveWaiters.delete(waiter);
          waiter.resolve(live);
        }
      }
    }
  };

  const deviceSource: LiveSource<DeviceClient> = {
    next: (minEpoch) =>
      Effect.callback((resume) => {
        if (live !== null && live.epoch >= minEpoch) {
          resume(Effect.succeed({ epoch: live.epoch, client: live.client, signal: live.signal }));

          return;
        }

        const waiter = {
          minEpoch,
          resolve: (nextLive: LiveRelayHost) =>
            resume(
              Effect.succeed({
                epoch: nextLive.epoch,
                client: nextLive.client,
                signal: nextLive.signal,
              })
            ),
        };

        liveWaiters.add(waiter);

        return Effect.sync(() => {
          liveWaiters.delete(waiter);
        });
      }),
  };

  // SAFETY: resume uses only subscribeHost and subscribeSession, with identical payloads and items.
  // It passes through all failures other than disconnects to the IPC error mapper.
  const liveSource = deviceSource as LiveSource<DaemonClient>;
  const hostFeed = Effect.runSync(Scope.provide(feedScope)(openHostFeed(liveSource)));

  const fetchStatement = Effect.tryPromise({
    try: () => credentials.statement?.(descriptor.hostId) ?? Promise.resolve(null),
    catch: (error) =>
      transient("unreachable", error instanceof Error ? error.message : String(error)),
  });

  const refreshLoop = (client: DeviceClient) =>
    Effect.forever(
      Effect.gen(function* () {
        yield* Effect.sleep(Duration.millis(WEB_STATEMENT_REFRESH_MS));
        const proof = yield* fetchStatement;

        if (proof === null) return;

        yield* client["webAppAccess.refreshStatement"]({ statement: Redacted.make(proof) });
      })
    ).pipe(
      Effect.mapError(() => transient("connection-lost", "Could not renew access to this host."))
    );

  const attempt = (epoch: number) =>
    Effect.scoped(
      Effect.gen(function* () {
        const keys = yield* Effect.tryPromise({
          try: () => credentials.deviceKeys(),
          catch: (error) =>
            transient("unreachable", error instanceof Error ? error.message : String(error)),
        });

        const proof = yield* fetchStatement;

        const transport = yield* openHostTransport(descriptor, credentials, pool, keys, proof).pipe(
          Effect.mapError(() =>
            descriptor.protocolVersion !== undefined &&
            descriptor.protocolVersion < PROTOCOL_VERSION
              ? mismatch(descriptor.protocolVersion)
              : transient("unreachable", "This host did not answer.")
          )
        );

        // Plain DaemonRpcs would decode the Grant gate's NotGranted as a SchemaError.
        const connection = yield* connectRpcWith(ExtensionDaemonRpcs, transport, {
          keepAliveStreams: true,
          pingIntervalMs: options.pingIntervalMs ?? WEB_PING_INTERVAL_MS,
        });

        const lost = connection.lost.pipe(
          Effect.mapError((error) => transient("connection-lost", error.message))
        );

        const baseHello: Parameters<DaemonClient["hello"]>[0] = {
          clientName: WEB_CLIENT_NAME,
          clientVersion: options.version ?? WEB_CLIENT_VERSION,
          deviceLabel: credentials.deviceLabel ?? "Web browser",
          capabilities: Capability.literals,
        };

        const hello = yield* connection.client.hello(baseHello).pipe(
          Effect.mapError((error) => transient("unreachable", error.message)),
          Effect.raceFirst(lost),
          Effect.timeoutOrElse({
            duration: policy.helloTimeoutMs,
            orElse: () => Effect.fail(transient("timeout", "the Daemon did not answer hello")),
          })
        );

        if (hello.host.hostId !== descriptor.hostId) {
          host = null;
          capabilities = [];

          return yield* new ConnectFailure({
            kind: "needs-attention",
            reason: "daemon-untrusted",
            detail: "A different host answered this connection.",
          });
        }

        const support = webAppHostSupport(hello);

        if (!Predicate.isTagged(support, "Supported")) {
          // Your hosts shows its real Daemon version; the Host stays Needs Attention.
          host = hello.host;

          return yield* mismatch(hello.protocolVersion);
        }

        const abort = new AbortController();

        yield* Effect.addFinalizer(() => Effect.sync(() => abort.abort()));
        snapshot = connectionMachine.transition(snapshot, { type: "connected", epoch })[0];
        since = Date.now();
        host = hello.host;
        capabilities = webHostCapabilities(hello.capabilities);
        lastSeenAt = Date.now();
        live = {
          epoch,
          client: connection.client,
          blobs: connection.blobs,
          host: hello.host,
          capabilities: hello.capabilities,
          signal: abort.signal,
        };
        notifyChanged();

        latencyMs = Math.round(yield* connection.roundTrip.pipe(Effect.raceFirst(lost)));
        notifyChanged();

        return yield* proof === null
          ? lost
          : Effect.raceFirst(lost, refreshLoop(connection.client));
      })
    );

  const onFailed = (failure: ConnectFailure) => {
    if (live !== null) lastSeenAt = Date.now();
    live = null;
    snapshot = connectionMachine.transition(snapshot, {
      type: "failed",
      failure,
      now: Date.now(),
      jitter: Math.random(),
    })[0];
    since = Date.now();
    const { delay } = snapshot.context;

    nextAttemptAt = delay === null ? null : Date.now() + delay;
    notifyChanged();

    return delay;
  };

  const loop = async () => {
    for (let epoch = 1; !closed; epoch += 1) {
      const started = generation;
      const fiber = Effect.runFork(attempt(epoch));

      current = fiber;
      const exit = await Effect.runPromise(Fiber.await(fiber));

      current = null;

      if (closed) return;

      if (started !== generation) continue;

      const delay = onFailed(
        Exit.isFailure(exit) ? failureOf(exit.cause) : transient("connection-lost", "closed")
      );

      if (!closed && started === generation) await waiting.sleep(delay);
      nextAttemptAt = null;
    }
  };

  void loop();

  return {
    update: (next) => {
      const changed = !sameTransport(descriptor, next);
      descriptor = next;

      if (changed) {
        // Keep the feed scope and epoch counter. Only the old attempt ends; resume waits for its successor.
        generation++;
        live = null;
        latencyMs = null;
        nextAttemptAt = null;
        since = Date.now();
        snapshot = initialConnection(policy, since);
        current?.interruptUnsafe();
        waiting.wake();
      }

      currentView = buildView();
    },
    view: () => currentView,
    live: () => live,
    subscribeStatus: (listener) => {
      statusListeners.add(listener);

      return () => {
        statusListeners.delete(listener);
      };
    },
    run: (fn) => {
      const now = live;

      return now === null
        ? Promise.reject(new NotConnectedError(descriptor.key))
        : Effect.runPromise(fn(now));
    },
    withBlob: (bytes, fn) => {
      const now = live;

      if (now === null) return Promise.reject(new NotConnectedError(descriptor.key));

      return Effect.runPromise(
        Effect.flatMap(now.blobs.offer(Stream.make(bytes)), (blobId) => fn(blobId, now))
      );
    },
    hostStream: () => hostFeed.stream,
    sessionStream: (sessionId, turnLimit) =>
      Stream.unwrap(
        Scope.provide(feedScope)(
          Effect.map(openSessionFeed(liveSource, sessionId, turnLimit), (feed) => feed.stream)
        )
      ),
    retryNow: () => {
      if (live !== null) return;
      snapshot = connectionMachine.transition(snapshot, { type: "retry" })[0];
      waiting.wake();
    },
    close: async () => {
      closed = true;
      waiting.wake();
      live = null;

      if (current !== null) await Effect.runPromise(Fiber.interrupt(current));
      await Effect.runPromise(Scope.close(feedScope, Exit.void));
      statusListeners.clear();
      liveWaiters.clear();
    },
  };
};
