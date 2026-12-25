/**
 * The Mobile App's link to one Host's Daemon as a Client: a pluggable byte transport (the dev
 * bridge, later the Polaris Relay), `DaemonRpcs` over it, and `@polaris/client`'s Connection
 * State machine deciding when to try again. Every screen shares one per Host.
 */
import {
  connectionMachine,
  connectionStateOf,
  type ConnectionSnapshot,
  DEFAULT_POLICY,
  initialConnection,
  type ReconnectPolicy,
} from "@polaris/client/connection";
import { ConnectFailure, olderSide } from "@polaris/client/failures";
import {
  type ClientBlobs,
  connectRpc,
  type DaemonClient,
  type RpcConnection,
} from "@polaris/client/rpc";
import { overslept } from "@polaris/client/suspension";
import {
  type ByteTransport,
  type Capability,
  type ConnectionState,
  type HostInfo,
  PROTOCOL_VERSION,
  type Share,
  type ShareRole,
  type TransportError,
} from "@polaris/protocol";
import { Cause, Duration, Effect, Exit, Fiber, Redacted, type Scope } from "effect";
import { selfTracer } from "../selfTraces/index.ts";
import { MOBILE_CAPABILITIES } from "./capabilities.ts";

/** How the bytes reach the Host: the development bridge, or the Polaris Relay. */
export type HostRoute = "dev-bridge" | "relay";

export interface HostTransport {
  readonly route: HostRoute;
  /** One connection's bytes; a TransportError counts as a transient "unreachable". */
  readonly open: Effect.Effect<ByteTransport, ConnectFailure | TransportError, Scope.Scope>;
  /**
   * The app came back to the front: checks or redials what this route shares between Hosts.
   * Every Host calls it, so only the first call may start anything.
   */
  readonly cameToFront?: () => void;
}

export interface HostStatus {
  readonly state: ConnectionState;
  readonly failure: ConnectFailure | null;
  /** Consecutive failed attempts since the last good connection. */
  readonly attempt: number;
  /** When the next attempt starts; null while connected or waiting for `retryNow`. */
  readonly nextAttemptAt: number | null;
  /** The Daemon's own description, from the latest hello; null before the first. */
  readonly host: HostInfo | null;
  readonly capabilities: ReadonlyArray<Capability>;
  /** The connection count; each new connection gets the next one. */
  readonly epoch: number;
  /** One ping right after hello, in ms; null until measured. */
  readonly latencyMs: number | null;
  /** When the Host last answered: the latest hello, or the moment the connection dropped. */
  readonly lastSeenAt: number | null;
  /** When the app last came back to the front (`checkAlive`); null before it ever did. */
  readonly frontAt: number | null;
}

/** A connection that answered hello: its RPC client stays valid until the epoch changes. */
export interface LiveHost {
  readonly epoch: number;
  readonly client: DaemonClient;
  /** Blobs on this connection: ones a response referenced (`git.diff`), and bytes an RPC sends. */
  readonly blobs: ClientBlobs;
  readonly host: HostInfo;
  readonly capabilities: ReadonlyArray<Capability>;
  /** On a Teammate's connection, the person's live Shares on this Host; empty otherwise. */
  readonly shares: ReadonlyArray<Share>;
}

/** A connection to someone else's Host as a Teammate (ADR 0112): who they are there. */
export interface TeammateLink {
  readonly personId: string;
  readonly role: ShareRole;
  /** The owner's name, as their Invite named them. */
  readonly ownerName: string;
}

export class NotConnected extends Error {
  readonly _tag = "NotConnected";

  constructor(readonly hostId: string) {
    super(`${hostId} is not connected`);
  }
}

export interface HostConnection {
  readonly hostId: string;
  readonly name: string;
  readonly route: HostRoute;
  /** Set when this is a Teammate's connection to a Host shared with them. */
  readonly teammate: TeammateLink | null;
  readonly status: () => HostStatus;
  readonly live: () => LiveHost | null;
  /** Called after every status or live change; returns the unsubscribe. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Runs `use` on the live client; rejects with NotConnected when there is none. */
  readonly run: <A, E>(use: (client: DaemonClient) => Effect.Effect<A, E>) => Promise<A>;
  readonly retryNow: () => void;
  /**
   * The app came back to the front (ADR 0167), the one call for it, whatever the state. The
   * route checks its shared socket. A live connection must also answer a ping in time, or it is
   * dropped and reconnected. A Host that isn't live is tried at once, its backoff and Offline
   * clock started afresh, unless only the user can fix its failure.
   */
  readonly checkAlive: () => void;
  readonly close: () => Promise<void>;
}

export interface HostConnectionOptions {
  readonly hostId: string;
  readonly name: string;
  readonly transport: HostTransport;
  /** Shown to other Clients, e.g. beside an approval this device answered. */
  readonly deviceLabel?: string;
  readonly policy?: Partial<ReconnectPolicy>;
  /** Pings while feeds are open; a link silent for three of these is lost. */
  readonly pingIntervalMs?: number;
  /** How long `checkAlive` waits for the pong. */
  readonly aliveTimeoutMs?: number;
  /** Whether the app is in the background now: failures then don't count towards Offline. */
  readonly isAway?: () => boolean;
  /**
   * A Teammate's statement from their Account Server, fetched fresh for each hello and before
   * the last one lapses (`account.refreshStatement`). Absent for the owner's own Hosts.
   */
  readonly accountStatement?: () => Promise<string>;
  readonly teammate?: TeammateLink;
}

/** A phone's link can die without closing (a network change, a suspended app): ping it. */
export const PING_INTERVAL_MS = 15_000;

export const ALIVE_TIMEOUT_MS = 5_000;

/** Coming back to the front, an attempt this old began before the app left: start it over. */
export const STALE_ATTEMPT_MS = 3_000;

/** A statement lives 15 minutes (`STATEMENT_LIFETIME_S`): a new one goes well before. */
export const STATEMENT_REFRESH_MS = 10 * 60_000;

const CLIENT_NAME = "Polaris Mobile";

const CLIENT_VERSION = "0.0.0";

const transient = (reason: "unreachable" | "timeout" | "connection-lost", detail: string) =>
  new ConnectFailure({ kind: "transient", reason, detail });

const failureOf = (cause: Cause.Cause<unknown>): ConnectFailure => {
  const error = Cause.squash(cause);

  if (error instanceof ConnectFailure) return error;

  return transient("connection-lost", error instanceof Error ? error.message : String(error));
};

/**
 * One ping, answered within `waitMs` or the connection is dropped. A wait the app was suspended
 * in says nothing of the Host, whose pong may be unread still: it pings again.
 */
const provenAlive = (
  connection: Pick<RpcConnection, "roundTrip" | "drop">,
  waitMs: number
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const since = Date.now();

    return connection.roundTrip.pipe(
      Effect.timeoutOrElse({
        duration: waitMs,
        orElse: () =>
          overslept(since, waitMs)
            ? provenAlive(connection, waitMs)
            : connection.drop("the host stopped answering"),
      }),
      Effect.asVoid
    );
  });

/** Waits `delay` ms, or until `wake` is called; null waits only for `wake`. */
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

export const openHostConnection = (options: HostConnectionOptions): HostConnection => {
  const policy = { ...DEFAULT_POLICY, ...options.policy };
  let snapshot: ConnectionSnapshot = initialConnection(policy, Date.now());
  let live: LiveHost | null = null;
  let host: HostInfo | null = null;
  let capabilities: ReadonlyArray<Capability> = [];
  let latencyMs: number | null = null;
  let lastSeenAt: number | null = null;
  let nextAttemptAt: number | null = null;
  let frontAt: number | null = null;
  let closed = false;
  let current: Fiber.Fiber<never, unknown> | null = null;
  let attemptedAt = 0;
  /** The attempt in flight was given up for a new one, so its end is no failure. */
  let startOver = false;
  const listeners = new Set<() => void>();
  const waiting = sleeper();
  /** The live connection's pong, timed out into dropping it: `checkAlive`. */
  let alive: Effect.Effect<void> | null = null;

  const statement = Effect.tryPromise({
    try: () => options.accountStatement?.() ?? Promise.resolve(null),
    catch: (error) =>
      transient("unreachable", error instanceof Error ? error.message : String(error)),
  });

  const statusNow = (): HostStatus => ({
    state: connectionStateOf(snapshot),
    failure: snapshot.context.failure,
    attempt: snapshot.context.attempt,
    nextAttemptAt,
    host,
    capabilities,
    epoch: snapshot.context.epoch,
    latencyMs,
    lastSeenAt,
    frontAt,
  });

  let status = statusNow();

  const changed = () => {
    status = statusNow();

    for (const listener of listeners) listener();
  };

  /** Opens the transport and says hello: the `mobile.connect` Span while tracing. */
  const connect = (epoch: number) =>
    Effect.gen(function* () {
      const transport = yield* options.transport.open.pipe(
        Effect.mapError((error) =>
          error instanceof ConnectFailure ? error : transient("unreachable", error.message)
        )
      );

      const connection = yield* connectRpc(transport, {
        keepAliveStreams: true,
        pingIntervalMs: options.pingIntervalMs ?? PING_INTERVAL_MS,
      });

      const lost = connection.lost.pipe(
        Effect.mapError((error) => transient("connection-lost", error.message))
      );
      // A connection that drops before hello is sent never fails the request: race it.

      const proof = yield* statement;

      const payload: Parameters<DaemonClient["hello"]>[0] = {
        clientName: CLIENT_NAME,
        clientVersion: CLIENT_VERSION,
        deviceLabel: options.deviceLabel ?? "iPhone",
        capabilities: MOBILE_CAPABILITIES,
      };

      const hello = yield* connection.client
        .hello(proof === null ? payload : { ...payload, accountStatement: Redacted.make(proof) })
        .pipe(
          Effect.mapError((error) => transient("unreachable", error.message)),
          Effect.raceFirst(lost),
          Effect.timeoutOrElse({
            duration: policy.helloTimeoutMs,
            orElse: () => Effect.fail(transient("timeout", "the daemon did not answer hello")),
          })
        );

      if (hello.protocolVersion !== PROTOCOL_VERSION)
        return yield* new ConnectFailure({
          kind: "needs-attention",
          reason: "protocol-mismatch",
          detail: `the daemon speaks protocol ${hello.protocolVersion}, this app ${PROTOCOL_VERSION}`,
          older: olderSide(hello.protocolVersion, PROTOCOL_VERSION),
        });

      return { connection, hello, lost };
    }).pipe((connecting) =>
      selfTracer.traced(
        "mobile.connect",
        { "polaris.host.route": options.transport.route, "polaris.connection.epoch": epoch },
        connecting
      )
    );

  /** Presents a new statement before the last lapses; one the Host refuses ends the connection. */
  const refreshing = (client: DaemonClient, epoch: number) =>
    Effect.forever(
      Effect.gen(function* () {
        yield* Effect.sleep(Duration.millis(STATEMENT_REFRESH_MS));
        const proof = yield* statement;

        if (proof === null) return;

        const renewed = yield* client["account.refreshStatement"]({
          statement: Redacted.make(proof),
        });

        if (live?.epoch === epoch) {
          live = { ...live, shares: renewed.shares };
          changed();
        }
      })
    ).pipe(Effect.ignore);

  const attempt = (epoch: number) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { connection, hello, lost } = yield* connect(epoch);

        snapshot = connectionMachine.transition(snapshot, { type: "connected", epoch })[0];
        host = hello.host;
        capabilities = hello.capabilities;
        lastSeenAt = Date.now();
        alive = provenAlive(connection, options.aliveTimeoutMs ?? ALIVE_TIMEOUT_MS);
        live = {
          epoch,
          client: connection.client,
          blobs: connection.blobs,
          host: hello.host,
          capabilities,
          shares: hello.shares ?? [],
        };
        changed();

        if (options.accountStatement !== undefined)
          yield* Effect.forkScoped(refreshing(connection.client, epoch));

        latencyMs = Math.round(yield* connection.roundTrip.pipe(Effect.raceFirst(lost)));
        changed();

        return yield* lost;
      })
    );

  const failed = (failure: ConnectFailure) => {
    if (live !== null) lastSeenAt = Date.now();
    live = null;
    alive = null;
    snapshot = connectionMachine.transition(snapshot, {
      type: "failed",
      failure,
      now: Date.now(),
      jitter: Math.random(),
      away: options.isAway?.() ?? false,
    })[0];
    const { delay } = snapshot.context;
    nextAttemptAt = delay === null ? null : Date.now() + delay;
    changed();

    return delay;
  };

  const loop = async () => {
    for (let epoch = 1; !closed; epoch += 1) {
      startOver = false;
      attemptedAt = Date.now();
      const fiber = Effect.runFork(attempt(epoch));
      current = fiber;
      const exit = await Effect.runPromise(Fiber.await(fiber));
      current = null;

      if (closed) return;

      if (startOver && live === null) continue;

      const delay = failed(
        Exit.isFailure(exit) ? failureOf(exit.cause) : transient("connection-lost", "closed")
      );

      await waiting.sleep(delay);

      if (closed) return;

      // The next attempt starts now: its countdown goes, and every subscriber hears so (19-6).
      if (nextAttemptAt !== null) {
        nextAttemptAt = null;
        changed();
      }
    }
  };

  void loop();

  return {
    hostId: options.hostId,
    name: options.name,
    route: options.transport.route,
    teammate: options.teammate ?? null,
    status: () => status,
    live: () => live,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    run: (use) => {
      const now = live;

      return now === null
        ? Promise.reject(new NotConnected(options.hostId))
        : Effect.runPromise(use(now.client));
    },
    checkAlive: () => {
      if (closed) return;
      frontAt = Date.now();
      options.transport.cameToFront?.();

      if (alive !== null) {
        changed();
        Effect.runFork(alive);

        return;
      }

      snapshot = connectionMachine.transition(snapshot, { type: "resumed", now: frontAt })[0];

      // Only the user can fix it: the machine left it waiting for them.
      if (connectionStateOf(snapshot) === "needs-attention") {
        changed();

        return;
      }

      nextAttemptAt = null;
      changed();
      waiting.wake();

      if (current !== null && Date.now() - attemptedAt >= STALE_ATTEMPT_MS) {
        startOver = true;
        Effect.runFork(Fiber.interrupt(current));
      }
    },
    retryNow: () => {
      if (closed || live !== null) return;
      snapshot = connectionMachine.transition(snapshot, { type: "retry" })[0];
      nextAttemptAt = null;
      changed();
      waiting.wake();
    },
    // Its listeners go with it: a closed connection is already out of the registry (hosts.tsx).
    close: async () => {
      closed = true;
      waiting.wake();
      live = null;
      alive = null;

      if (current !== null) await Effect.runPromise(Fiber.interrupt(current));
      listeners.clear();
    },
  };
};
