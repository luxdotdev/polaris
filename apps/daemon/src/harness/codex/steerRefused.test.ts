/** The real Engine and Codex driver: a steer Codex doesn't take stays in its Turn, refused (ENG-797). */
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import {
  Command,
  DomainEvent,
  SessionId,
  SessionPlacement,
  type TurnItem,
} from "@polaris/protocol";
import { Deferred, Duration, Effect, Stream } from "effect";
import { Engine } from "../../engine/Engine.ts";
import { cid, engineLayer, fakeRepo, makeFakes, tempDir, waitFor } from "../../engine/testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { type HarnessDriver, HarnessEvent } from "../HarnessDriver.ts";
import { makeCodexDriver } from "./CodexDriver.ts";
import type { FakeAppServer, FakeConnection, Handler } from "./testing/FakeAppServer.ts";
import { startFakeAppServer } from "./testing/FakeAppServer.ts";
import { cleanup, scripted, THREAD, turn } from "./testing/session.ts";

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

const sessionId = SessionId.make("s-steer-refused");

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "test" })
  );

const started = (conn: FakeConnection, id: string) =>
  conn.notify("turn/started", { threadId: THREAD, turn: turn(id) });

const completed = (conn: FakeConnection, id: string) =>
  conn.notify("turn/completed", { threadId: THREAD, turn: turn(id, "completed") });

const WAIT_MS = 15_000;

/** The items recorded in the session's Turns, waiting until `count` have been. */
const items = (count: number) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const deadline = Date.now() + WAIT_MS;

    for (;;) {
      const model = yield* store.model;
      const events = yield* store.readEvents({ after: 0, upTo: model.sequence, sessionId });

      const found = events.flatMap((envelope) =>
        DomainEvent.guards.TurnItemCompleted(envelope.event) ? [envelope.event] : []
      );

      if (found.length >= count) return found;

      if (Date.now() > deadline)
        return yield* Effect.die(
          new Error(`timed out waiting for ${count} items (saw ${found.length})`)
        );
      yield* Effect.sleep(Duration.millis(5));
    }
  });

const refusedIn = (found: ReadonlyArray<{ readonly item: TurnItem }>) =>
  found.flatMap(({ item }) =>
    item.id.startsWith("refused:") || item.id.startsWith("refusal:") ? [item] : []
  );

const runEngine = <A, E>(
  handler: Handler,
  body: (server: FakeAppServer) => Effect.Effect<A, E, Engine | EventStore>,
  wrap: (driver: HarnessDriver) => HarnessDriver = (driver) => driver,
  extraEngine: { readonly steerRecallTimeout?: Duration.Input } = {}
) => {
  const socketDir = newTempDir("pcx-", { short: true });
  cleanup.push(() => removeTempDir(socketDir));
  const socketPath = join(socketDir, "s.sock");
  const server = startFakeAppServer(socketPath, handler);

  cleanup.push(server.stop);

  const program = Effect.gen(function* () {
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
    const model = yield* waitFor((m) => m.workspaces.size > 0, WAIT_MS);
    const workspace = [...model.workspaces.values()][0]!;

    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId,
        workspaceId: workspace.id,
        harness: "codex",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "go",
        attachments: [],
      })
    );

    return yield* body(server);
  });

  return {
    server,
    run: Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const codex = yield* makeCodexDriver({
            socketPath,
            spawnAppServer: false,
            codexPath: "/opt/codex/bin/codex",
          });

          const driver = wrap(codex);

          const layer = engineLayer({
            filename: join(tempDir(), "state.sqlite"),
            fakes: makeFakes(),
            ...extraEngine,
            drivers: [
              {
                driver,
                sessions: [],
                latest: () => undefined,
                server: { restarts: 0 },
                follow: { emit: () => {}, released: [] },
              },
            ],
          });

          return yield* program.pipe(Effect.provide(layer));
        })
      )
    ),
  };
};

const idle = (m: { sessions: ReadonlyMap<SessionId, { session: { state: string } }> }) =>
  m.sessions.get(sessionId)?.session.state === "idle";

test("a steer sent while /compact waits for its turn/started stays in the Turn, refused", async () => {
  // The order `fixtures/slash-turns.jsonl` recorded: compact's reply comes before its turn/started.
  let connection: FakeConnection | null = null;
  const compactStarted = Deferred.makeUnsafe<void>();

  const { server, run } = runEngine(
    scripted((request, conn) => {
      connection = conn;

      if (request.method === "turn/start") {
        conn.reply({ turn: turn("t1") });
        started(conn, "t1");
        completed(conn, "t1");
      }

      if (request.method === "thread/compact/start") {
        conn.reply({});
        Deferred.doneUnsafe(compactStarted, Effect.void);
      }

      if (request.method === "turn/steer") conn.reply({ turnId: "c1" });
    }),
    () =>
      Effect.gen(function* () {
        yield* waitFor(idle, WAIT_MS, "the first Turn ends");
        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId, prompt: "/compact", attachments: [] })
        );
        yield* Deferred.await(compactStarted);

        yield* dispatch(
          Command.cases.Steer.make({ sessionId, text: "then fix the tests", attachments: [] })
        );
        const found = yield* items(2);

        const compactTurn = (yield* waitFor(() => true, WAIT_MS)).sessions
          .get(sessionId)!
          .turns.at(-1)!;

        started(connection!, "c1");
        completed(connection!, "c1");
        yield* waitFor(idle, WAIT_MS, "the compact Turn ends");

        return { found, compactTurn };
      })
  );

  const { found, compactTurn } = await run;

  expect(server.requests("turn/steer")).toHaveLength(0);
  expect(found.every((event) => event.turnId === compactTurn.id)).toBe(true);
  expect(refusedIn(found).map((item) => item._tag)).toEqual(["UserMessage", "Error"]);
  expect(refusedIn(found)).toMatchObject([
    { text: "then fix the tests" },
    { message: "This message didn't reach the agent: No Turn is in progress to steer" },
  ]);
}, 20_000);

test("a steer Codex refuses on its running Turn stays in the Turn, refused", async () => {
  let connection: FakeConnection | null = null;
  const turnStarted = Deferred.makeUnsafe<void>();

  const { server, run } = runEngine(
    scripted((request, conn) => {
      connection = conn;

      if (request.method === "turn/start") {
        conn.reply({ turn: turn("t1") });
        started(conn, "t1");
        Deferred.doneUnsafe(turnStarted, Effect.void);
      }

      // What Codex answers a steer on a compact or review Turn (NonSteerableTurnKind).
      if (request.method === "turn/steer") conn.replyError(-32600, "cannot steer a compact turn");
    }),
    () =>
      Effect.gen(function* () {
        yield* Deferred.await(turnStarted);
        yield* dispatch(
          Command.cases.Steer.make({ sessionId, text: "also lint", attachments: [] })
        );
        const found = yield* items(2);

        completed(connection!, "t1");
        yield* waitFor(idle, WAIT_MS, "the Turn ends");

        return found;
      })
  );

  const found = await run;

  expect(server.requests("turn/steer")).toHaveLength(1);
  expect(refusedIn(found).map((item) => item._tag)).toEqual(["UserMessage", "Error"]);
  expect(refusedIn(found)[0]).toMatchObject({ text: "also lint" });
  expect(refusedIn(found)[1]).toMatchObject({
    message:
      "This message didn't reach the agent: turn/steer: cannot steer a compact turn (code -32600)",
  });
}, 20_000);

/** The driver, with each session's TurnEnded held from the Engine until `release` completes. */
const holdingTurnEnded =
  (held: Deferred.Deferred<void>, release: Deferred.Deferred<void>) =>
  (driver: HarnessDriver): HarnessDriver => ({
    ...driver,
    open: (options) =>
      Effect.map(driver.open(options), (session) => ({
        ...session,
        events: session.events.pipe(
          Stream.tap((event) =>
            HarnessEvent.$is("TurnEnded")(event)
              ? Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release)))
              : Effect.void
          )
        ),
      })),
  });

test("a steer sent after turn/completed, before the Engine folds TurnEnded, stays in the Turn, refused", async () => {
  let connection: FakeConnection | null = null;
  const held = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void>();
  const turnStarted = Deferred.makeUnsafe<void>();

  const { server, run } = runEngine(
    scripted((request, conn) => {
      connection = conn;

      if (request.method === "turn/start") {
        conn.reply({ turn: turn("t1") });
        started(conn, "t1");
        Deferred.doneUnsafe(turnStarted, Effect.void);
      }

      if (request.method === "turn/steer") conn.reply({ turnId: "t1" });
    }),
    () =>
      Effect.gen(function* () {
        yield* Deferred.await(turnStarted);
        yield* waitFor(
          (m) => m.sessions.get(sessionId)?.turns.length === 1,
          WAIT_MS,
          "the Turn starts"
        );

        completed(connection!, "t1");
        // The driver has ended the Turn; the Engine hasn't folded it, so it still takes the steer.
        yield* Deferred.await(held);
        yield* dispatch(
          Command.cases.Steer.make({ sessionId, text: "and the docs", attachments: [] })
        );
        const found = yield* items(2);
        const before = (yield* waitFor(() => true, WAIT_MS)).sessions.get(sessionId)!;

        yield* Deferred.succeed(release, undefined);
        const after = yield* waitFor(idle, WAIT_MS, "the Turn ends");

        return { found, before, ended: after.sessions.get(sessionId)!.turns.at(-1)! };
      }),
    holdingTurnEnded(held, release)
  );

  const { found, before, ended } = await run;

  expect(before.session.state).toBe("working");
  expect(server.requests("turn/steer")).toHaveLength(0);
  expect(found.every((event) => event.turnId === ended.id)).toBe(true);
  expect(refusedIn(found).map((item) => item._tag)).toEqual(["UserMessage", "Error"]);
  expect(refusedIn(found)).toMatchObject([
    { text: "and the docs" },
    { message: "This message didn't reach the agent: No Turn is in progress to steer" },
  ]);
  expect(ended).toMatchObject({ status: "completed" });
}, 20_000);

test("a recalled steer is reported taken in (ENG-1135): Codex can't drop it, and its Turn shows it", async () => {
  let connection: FakeConnection | null = null;
  const turnStarted = Deferred.makeUnsafe<void>();

  const { server, run } = runEngine(
    scripted((request, conn) => {
      connection = conn;

      if (request.method === "turn/start") {
        conn.reply({ turn: turn("t1") });
        started(conn, "t1");
        Deferred.doneUnsafe(turnStarted, Effect.void);
      }

      if (request.method === "turn/steer") conn.reply({ turnId: "t1" });
    }),
    () =>
      Effect.gen(function* () {
        const engine = yield* Engine;
        const steerId = cid("steer");

        yield* Deferred.await(turnStarted);
        yield* engine.dispatch({
          commandId: steerId,
          command: Command.cases.Steer.make({ sessionId, text: "also lint", attachments: [] }),
          deviceLabel: "test",
        });
        const answer = yield* dispatch(Command.cases.RecallSteer.make({ sessionId, steerId }));

        completed(connection!, "t1");
        yield* waitFor(idle, WAIT_MS, "the Turn ends");

        return { answer, found: yield* items(1) };
      }),
    undefined,
    { steerRecallTimeout: "15 seconds" }
  );

  const { answer, found } = await run;

  expect(answer.recall).toBe("taken-in");
  expect(server.requests("turn/steer")).toHaveLength(1);
  expect(found.map(({ item }) => [item._tag, "text" in item && item.text])).toEqual([
    ["UserMessage", "also lint"],
  ]);
  expect(refusedIn(found)).toEqual([]);
}, 20_000);
