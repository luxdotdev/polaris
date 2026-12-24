/** The real HostDirectory over connections the test publishes Live Sessions on, for terminal closes. */
import {
  type ConnectionStatus,
  type HostConnection,
  HostConnector,
  HostRegistry,
  type LiveSession,
  NotConnected,
} from "@polaris/client";
import { HostId, type NotFound, TerminalId } from "@polaris/protocol";
import { Effect, Exit, Layer, ManagedRuntime, Option, Stream, SubscriptionRef } from "effect";
import { RpcClientDefect, RpcClientError } from "effect/rpc/RpcClientError";
import type { IpcError } from "../../shared/api.ts";
import { HostDirectory, remoteEntry, whenConnected } from "../hosts.ts";
import { type RequestContext, requestHandlers, requestRunner } from "./requests.ts";

export type Close = (input: {
  readonly terminalId: string;
}) => Effect.Effect<void, NotFound | RpcClientError>;

export const clientError = (cause?: unknown) =>
  new RpcClientError({ reason: new RpcClientDefect({ message: "connection lost", cause }) });

/** The link dies during the call. */
export const lost: Close = () => Effect.fail(clientError());

// SAFETY: the terminal handlers read nothing from the request context.
const handlers = requestHandlers({} as RequestContext);

const KEY = "vm";

/** A connection as the directory and the close read it. */
const makeConnection = Effect.gen(function* () {
  const live = yield* SubscriptionRef.make<LiveSession | null>(null);

  const status = yield* SubscriptionRef.make<ConnectionStatus>({
    state: "reconnecting",
    failure: null,
    attempt: 0,
    since: 0,
    nextAttemptAt: null,
    host: null,
    capabilities: [],
    epoch: 0,
    latencyMs: null,
    lastSeenAt: null,
  });

  // SAFETY: the directory and the terminal handlers read only these members of a connection.
  const connection = {
    key: KEY,
    status,
    changes: SubscriptionRef.changes(status),
    session: Effect.flatMap(SubscriptionRef.get(live), (session) =>
      session === null
        ? Effect.flatMap(SubscriptionRef.get(status), (at) => Effect.fail(new NotConnected(at)))
        : Effect.succeed(session)
    ),
    awaitSession: SubscriptionRef.changes(live).pipe(
      Stream.filter((session) => session !== null),
      Stream.runHead,
      Effect.map(Option.getOrThrow)
    ),
    sessionChanges: SubscriptionRef.changes(live),
  } satisfies Partial<HostConnection> as HostConnection;

  return { connection, live, status };
});

type Link = Effect.Success<typeof makeConnection>;

/** The Host under one key: which machine answers, whether it is there, and its settings. */
export const fixture = async () => {
  const links: Array<Link> = [];
  /** Every close a Host answered, as `host:terminal`. */
  const closed: Array<string> = [];
  const listeners = new Set<() => void>();
  let forwardAgent = false;
  let dialling: Promise<void> | null = null;

  const connector = Layer.succeed(HostConnector)(
    HostConnector.of({
      connect: () =>
        Effect.gen(function* () {
          if (dialling !== null) yield* Effect.promise(() => dialling ?? Promise.resolve());
          const link = yield* makeConnection;
          links.push(link);
          // As the real one does: a connection removed or replaced drops its session.
          yield* Effect.addFinalizer(() => SubscriptionRef.set(link.live, null));

          return link.connection;
        }),
    })
  );

  const entry = () => remoteEntry({ alias: KEY, forwardAgent });

  const runtime = ManagedRuntime.make(
    HostDirectory.layer({
      entries: [entry()],
      identity: { name: "Polaris", version: "0", deviceLabel: "Mac", capabilities: [] },
    }).pipe(Layer.provideMerge(HostRegistry.layer), Layer.provide(connector))
  );

  await runtime.runPromise(HostDirectory.use((dir) => SubscriptionRef.get(dir.views)));

  const link = () => {
    const last = links.at(-1);

    if (last === undefined) throw new Error("the Host was never dialled");

    return last;
  };

  const answering =
    (hostId: string): Close =>
    ({ terminalId }) =>
      Effect.sync(() => {
        closed.push(`${hostId}:${terminalId}`);

        for (const listener of listeners) listener();
      });

  const sessionWith = (hostId: string, epoch: number, terminalId: string, close: Close) => {
    const methods = {
      "terminal.open": () => Effect.succeed({ terminalId: TerminalId.make(terminalId) }),
      "terminal.close": close,
    };

    // SAFETY: the terminal handlers call only these two methods, and pass them no options.
    const client = methods as Pick<LiveSession["client"], keyof typeof methods>;
    const host: Pick<LiveSession["host"], "hostId"> = { hostId: HostId.make(hostId) };

    // SAFETY: the terminal handlers and the directory read only these members of a session.
    return { epoch, client, host } as LiveSession;
  };

  const add = Effect.suspend(() => HostDirectory.use((dir) => dir.add(entry())));

  const request = <A>(effect: Effect.Effect<A, IpcError, never>) => runtime.runPromiseExit(effect);

  return {
    closed,
    /** Resolves once a Host has answered `count` closes. */
    closes: (count: number) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (closed.length < count) return;
          listeners.delete(check);
          resolve();
        };

        listeners.add(check);
        check();
      }),
    /** Lets fibers run until no close is answered for a few turns of the event loop. */
    quiet: async () => {
      let last = -1;

      for (let stable = 0; stable < 5;) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        stable = closed.length === last ? stable + 1 : 0;
        last = closed.length;
      }
    },
    /** The next Live Session, of machine `hostId`; `terminal.open` on it answers `terminalId`. */
    connect: ({
      hostId = "a",
      close = answering(hostId),
      terminalId = "t1",
    }: { hostId?: string; close?: Close; terminalId?: string } = {}) =>
      runtime.runPromise(
        Effect.gen(function* () {
          const { live, status } = link();
          const { epoch } = yield* SubscriptionRef.get(status);
          const session = sessionWith(hostId, epoch + 1, terminalId, close);

          yield* SubscriptionRef.update(status, (now) => ({
            ...now,
            state: "connected" as const,
            host: session.host,
            epoch: session.epoch,
          }));
          yield* SubscriptionRef.set(live, session);
          yield* whenConnected(KEY);
        })
      ),
    disconnect: () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const { live, status } = link();

          yield* SubscriptionRef.set(live, null);
          yield* SubscriptionRef.update(status, (now) => ({
            ...now,
            state: "reconnecting" as const,
          }));
        })
      ),
    /** The user changes agent forwarding: the directory replaces the connection. */
    replace: () => {
      forwardAgent = !forwardAgent;

      return runtime.runPromise(add);
    },
    /** `replace`, stopped after the old connection went until `finish`. */
    replaceSlowly: async () => {
      const gate = Promise.withResolvers<void>();

      dialling = gate.promise;
      forwardAgent = !forwardAgent;
      const replaced = runtime.runPromise(add);

      await runtime.runPromise(
        HostDirectory.use((dir) =>
          Effect.gen(function* () {
            while (Exit.isSuccess(yield* Effect.exit(dir.connection(KEY)))) yield* Effect.sleep(1);
          })
        )
      );

      return {
        finish: async () => {
          dialling = null;
          gate.resolve();
          await replaced;
        },
      };
    },
    remove: () => runtime.runPromise(HostDirectory.use((dir) => dir.remove(KEY))),
    open: () =>
      request(
        // SAFETY: the terminal handlers use only HostDirectory of the client services.
        requestRunner(
          handlers,
          "terminal.open"
        )({
          hostKey: KEY,
          cwd: "/",
          argv: ["claude", "auth", "login"],
          cols: 80,
          rows: 24,
        }) as Effect.Effect<unknown, IpcError, never>
      ),
    close: (terminalId = "t1") =>
      request(
        // SAFETY: as above.
        requestRunner(
          handlers,
          "terminal.close"
        )({
          hostKey: KEY,
          terminalId: TerminalId.make(terminalId),
        }) as Effect.Effect<null, IpcError, never>
      ),
    [Symbol.asyncDispose]: () => runtime.dispose(),
  };
};
