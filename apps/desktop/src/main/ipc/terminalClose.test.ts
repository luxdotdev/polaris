import { expect, test } from "bun:test";
import { DaemonDefect, type HostConnection, type LiveSession, NotConnected } from "@polaris/client";
import { NotFound, Unsupported } from "@polaris/protocol";
import { Effect, Exit, Layer, ManagedRuntime, Stream, SubscriptionRef } from "effect";
import { RpcClientDefect, RpcClientError } from "effect/rpc/RpcClientError";
import type { HostView, IpcError } from "../../shared/api.ts";
import { HostDirectory } from "../hosts.ts";
import { type RequestContext, requestHandlers, requestRunner } from "./requests.ts";

type Close = (input: {
  readonly terminalId: string;
}) => Effect.Effect<void, NotFound | RpcClientError>;

const clientError = (cause?: unknown) =>
  new RpcClientError({ reason: new RpcClientDefect({ message: "connection lost", cause }) });

const lost: Close = () => Effect.fail(clientError());

// SAFETY: the terminal.close handler reads nothing from the request context.
const handlers = requestHandlers({} as RequestContext);

/** A Host whose published Live Session the test replaces, as a reconnect does. */
const fixture = async () => {
  const live = await Effect.runPromise(SubscriptionRef.make<LiveSession | null>(null));
  const closed: Array<string> = [];
  const firstClose = Promise.withResolvers<void>();
  let epoch = 0;

  const publish = (session: LiveSession | null) =>
    Effect.runPromise(SubscriptionRef.set(live, session));

  const sessionWith = (close: Close) => {
    // SAFETY: closeTerminal calls no other method, and passes this one no options.
    const answer = close as LiveSession["client"]["terminal.close"];
    const client: Pick<LiveSession["client"], "terminal.close"> = { "terminal.close": answer };

    // SAFETY: closeTerminal reads only a session's epoch and client.
    return { epoch: ++epoch, client } as LiveSession;
  };

  const answers: Close = ({ terminalId }) =>
    Effect.sync(() => {
      closed.push(terminalId);
      firstClose.resolve();
    });

  // SAFETY: closeTerminal reads only these members of a connection.
  const connection = {
    key: "vm",
    session: Effect.flatMap(SubscriptionRef.get(live), (session) =>
      session === null
        ? Effect.fail(new NotConnected({ state: "reconnecting" } as never))
        : Effect.succeed(session)
    ),
    awaitSession: SubscriptionRef.changes(live).pipe(
      Stream.filter((session) => session !== null),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
      Effect.orDie
    ),
    sessionChanges: SubscriptionRef.changes(live),
  } satisfies Partial<HostConnection> as HostConnection;

  const views = await Effect.runPromise(SubscriptionRef.make<ReadonlyArray<HostView>>([]));

  const runtime = ManagedRuntime.make(
    Layer.succeed(HostDirectory)(
      HostDirectory.of({
        views,
        entry: () => undefined,
        connection: () => Effect.succeed(connection),
        add: () => Effect.void,
        remove: () => Effect.void,
      })
    )
  );

  const close = () =>
    runtime.runPromiseExit(
      // SAFETY: the terminal.close handler uses only HostDirectory of the client services.
      requestRunner(
        handlers,
        "terminal.close"
      )({
        hostKey: "vm",
        terminalId: "t1",
      }) as Effect.Effect<null, IpcError, HostDirectory>
    );

  return {
    close,
    closed,
    firstClose: firstClose.promise,
    /** The next Live Session, answering `terminal.close` unless given another answer. */
    connect: (answer: Close = answers) => publish(sessionWith(answer)),
    disconnect: () => publish(null),
    [Symbol.asyncDispose]: () => runtime.dispose(),
  };
};

test("V-343: a terminal closed while its Host is away is closed on the Host when it reconnects", async () => {
  await using host = await fixture();

  expect(Exit.isSuccess(await host.close())).toBeTrue();
  expect(host.closed).toEqual([]);

  await host.connect();
  await host.firstClose;

  expect(host.closed).toEqual(["t1"]);
});

test("V-343: a close whose link is lost during the call is sent once the Host is back", async () => {
  await using host = await fixture();
  let attempts = 0;

  const failing: Close = (input) =>
    Effect.suspend(() => {
      attempts++;

      return lost(input);
    });

  // The lost session is still the published one when its call fails.
  await host.connect(failing);
  expect(Exit.isSuccess(await host.close())).toBeTrue();
  await host.disconnect();
  // That one is lost during the call too.
  await host.connect(failing);

  while (attempts < 2) await Bun.sleep(1);
  await host.disconnect();
  await host.connect();
  await host.firstClose;

  expect(host.closed).toEqual(["t1"]);
  expect(attempts).toBe(2);
});

for (const [name, error] of [
  ["the terminal is gone", new NotFound({ what: "terminal", id: "t1" })],
  ["the Daemon can't close terminals", clientError(new Unsupported({ capability: "terminals" }))],
  ["the call breaks the connection", clientError(new DaemonDefect({ defect: "unknown tag" }))],
] as const) {
  test(`a close the Host answers is not kept: ${name}`, async () => {
    await using host = await fixture();

    await host.connect(() => Effect.fail(error));
    expect(Exit.isFailure(await host.close())).toBeTrue();
  });
}
