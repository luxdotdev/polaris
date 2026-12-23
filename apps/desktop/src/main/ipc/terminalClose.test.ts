import { expect, test } from "bun:test";
import { type HostConnection, type LiveSession, NotConnected } from "@polaris/client";
import { Deferred, Effect, Exit, Layer, ManagedRuntime, SubscriptionRef } from "effect";
import type { HostView, IpcError } from "../../shared/api.ts";
import { HostDirectory } from "../hosts.ts";
import { type RequestContext, requestHandlers, requestRunner } from "./requests.ts";

const closed: Array<string> = [];

const firstClose = Promise.withResolvers<void>();

const client: Pick<LiveSession["client"], "terminal.close"> = {
  "terminal.close": ({ terminalId }) =>
    Effect.sync(() => {
      closed.push(terminalId);
      firstClose.resolve();
    }),
};

const fixture = Effect.gen(function* () {
  const back = yield* Deferred.make<LiveSession>();
  let live: LiveSession | null = null;

  // SAFETY: closeTerminal reads only `session` and `awaitSession` of a connection.
  const connection = {
    key: "vm",
    session: Effect.suspend(() =>
      live === null
        ? Effect.fail(new NotConnected({ state: "reconnecting" } as never))
        : Effect.succeed(live)
    ),
    awaitSession: Deferred.await(back),
  } satisfies Pick<HostConnection, "key" | "session" | "awaitSession"> as HostConnection;

  const views = yield* SubscriptionRef.make<ReadonlyArray<HostView>>([]);

  const directory = Layer.succeed(HostDirectory)(
    HostDirectory.of({
      views,
      entry: () => undefined,
      connection: () => Effect.succeed(connection),
      add: () => Effect.void,
      remove: () => Effect.void,
    })
  );

  // SAFETY: the Host returns with a session whose client answers only `terminal.close`.
  const session = { client } as LiveSession;

  const reconnect = Effect.sync(() => {
    live = session;
  }).pipe(Effect.andThen(Deferred.succeed(back, session)));

  return { directory, reconnect };
});

// SAFETY: the terminal.close handler reads nothing from the request context.
const handlers = requestHandlers({} as RequestContext);

test("V-343: a terminal closed while its Host is away is closed on the Host when it reconnects", async () => {
  const { directory, reconnect } = await Effect.runPromise(fixture);
  const runtime = ManagedRuntime.make(directory);
  const close = requestRunner(handlers, "terminal.close");

  // SAFETY: the terminal.close handler uses only HostDirectory of the client services.
  const closing = close({ hostKey: "vm", terminalId: "t1" }) as Effect.Effect<
    null,
    IpcError,
    HostDirectory
  >;

  const exit = await runtime.runPromiseExit(closing);

  expect(Exit.isSuccess(exit)).toBeTrue();
  expect(closed).toEqual([]);

  await Effect.runPromise(reconnect);
  await firstClose.promise;

  expect(closed).toEqual(["t1"]);
  await runtime.dispose();
});
