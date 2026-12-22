import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { connectRpc, socketTransport } from "@polaris/client";
import { localEndpoint } from "@polaris/protocol/endpoint";
import {
  DomainEvent,
  MessageTarget,
  SessionStreamItem,
  SetConstellationStateAction,
  TurnId,
  Workspace,
  watchTriggered,
} from "@polaris/protocol";
import { Effect, Option, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { AT, C, CID, HOST, WS } from "../../engine/constellation.testing.ts";
import { makeRepo, tempDir } from "../../git/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { patchSession } from "../../store/model.ts";
import { TEST_USER_KEY } from "../../transport/userAccess.testing.ts";
import {
  LEAD,
  NAV,
  commandId,
  navigator,
  setState,
  start,
  user,
} from "../navigator/navigator.testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { DIGEST_DEBOUNCE_MS } from "./format.ts";
import { finish, session, world } from "./testing.ts";
import { deliverWatch } from "./watchTurn.ts";

type Wake = "final" | "direct";

const seed = (file: string, repo: string, wake: Wake) =>
  world(file, { cutBeforeRun: (turn) => watchTriggered(turn.trigger) }).run(
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const store = yield* EventStore;
      const graphs = yield* Constellations;
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.WorkspaceRegistered.make({
              workspace: new Workspace({
                id: WS,
                path: repo,
                name: "test",
                isGitRepo: true,
                worktreeRoot: repo,
                hidden: false,
                registeredAt: AT,
              }),
            }),
            DomainEvent.cases.SessionCreated.make({
              session: patchSession(session(NAV), { cwd: repo }),
            }),
          ]),
      });
      yield* graphs.command(navigator, commandId("plan"), start());
      yield* finish(LEAD);

      if (wake === "final") {
        yield* graphs.command(
          user,
          commandId("resume"),
          setState(SetConstellationStateAction.cases.Resume.make({}))
        );
        yield* graphs.command(
          user,
          commandId("complete"),
          setState(SetConstellationStateAction.cases.Complete.make({}))
        );
      } else {
        yield* graphs.command(
          { kind: "session", sessionId: LEAD },
          commandId("message"),
          C.Message.make({
            constellationId: CID,
            target: MessageTarget.cases.Navigator.make({}),
            text: "Please decide about the backfill.",
          })
        );
      }

      yield* TestClock.adjust(DIGEST_DEBOUNCE_MS);
      yield* deliverWatch(CID, undefined).pipe(Effect.provideService(ConstellationOwner, HOST));
      const turn = (yield* store.model).sessions.get(NAV)?.turns.at(-1);

      if (!turn || !watchTriggered(turn.trigger))
        throw new Error("Seed did not commit a Watch Turn");
      expect(turn.status).toBe("working");
      expect(turn.trigger.final === true).toBe(wake === "final");

      return turn.id;
    })
  );

const observeCompletion = Effect.fnUntraced(function* (socket: string, original: TurnId) {
  const { client } = yield* connectRpc(yield* socketTransport(socket));
  yield* client.hello({
    clientName: "watch-restart-test",
    clientVersion: "0",
    deviceLabel: "test",
    capabilities: [],
    ...TEST_USER_KEY,
  });

  const ended = yield* client
    .subscribeSession({ sessionId: NAV, afterSequence: null, turnLimit: null })
    .pipe(
      Stream.filter((item) => {
        if (SessionStreamItem.guards.Snapshot(item))
          return item.turns.some(({ turn }) => turn.id === original && turn.status === "completed");

        if (!SessionStreamItem.guards.Event(item)) return false;
        const { event } = item.envelope;

        return (
          DomainEvent.guards.TurnEnded(event) &&
          event.turn.id === original &&
          event.turn.status === "completed"
        );
      }),
      Stream.runHead
    );

  Option.getOrThrow(ended);
});

const ready = "Daemon listening on";

const opened = `session ${NAV}: opening `;

const decodeRecovery = Schema.decodeUnknownEffect(
  Schema.Struct({ recoverySentTurns: Schema.Array(TurnId) })
);

const serve = async (home: string, original?: TurnId) => {
  const socket = localEndpoint(home);
  const recovery = Promise.withResolvers<unknown>();

  const daemon = Bun.spawn(
    [process.execPath, resolve(import.meta.dir, "watchRecovery.serve.fixture.ts")],
    {
      env: {
        ...process.env,
        HOME: home,
        POLARIS_HOME: home,
        POLARIS_HOST_SOCKET: socket,
        POLARIS_BENCH_HARNESS: "1",
        CLAUDE_CONFIG_DIR: join(home, "claude"),
        CODEX_HOME: join(home, "codex"),
        POLARIS_SESSION_ID: undefined,
        POLARIS_BINARY: undefined,
      },
      ipc: recovery.resolve,
      stdout: "pipe",
      stderr: "pipe",
    }
  );

  const stdout = new Response(daemon.stdout).text();
  const stderr = new Response(daemon.stderr).text();

  const exited = daemon.exited.then((code) => {
    throw new Error(`Daemon exited before recovery (status ${code})`);
  });

  try {
    const { recoverySentTurns } = await Effect.runPromise(
      Effect.promise(() => Promise.race([recovery.promise, exited])).pipe(
        Effect.flatMap(decodeRecovery),
        Effect.timeout("15 seconds")
      )
    );

    expect(recoverySentTurns).toEqual(original === undefined ? [] : [original]);

    if (original !== undefined)
      await Effect.runPromise(
        observeCompletion(socket, original).pipe(Effect.scoped, Effect.timeout("15 seconds"))
      );
  } finally {
    daemon.kill("SIGKILL");
    await daemon.exited;
    const errors = await stderr;

    if (errors) console.error(errors);
  }

  return stdout;
};

const history = (file: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const range = { after: 0, upTo: (yield* store.model).sequence };

      const events = (yield* store.readEvents({ ...range, sessionId: NAV })).map(
        ({ event }) => event
      );

      const graph = (yield* store.readConstellationEvents({ ...range, constellationId: CID })).map(
        ({ event }) => event
      );

      return {
        starts: events.filter(DomainEvent.guards.TurnStarted).map(({ turn }) => turn.id),
        completions: events
          .filter(DomainEvent.guards.TurnEnded)
          .filter(({ turn }) => turn.status === "completed")
          .map(({ turn }) => turn.id),
        receipts: graph.filter(DomainEvent.guards.NavigatorWatched).map(({ turnId }) => turnId),
      };
    }).pipe(Effect.provide(EventStore.layerSqlite(file)))
  );

const wakes: Wake[] = ["final", "direct"];

test.each(wakes)(
  "serve recovers a committed %s Watch once on its original Turn, after listening",
  async (wake) => {
    const home = tempDir("pl-watch-", { short: true });
    const file = join(home, "state.sqlite");
    await Bun.write(join(home, "host-id"), `${HOST}\n`);
    const original = await seed(file, await makeRepo(), wake);
    const first = await serve(home, original);
    expect(first).toContain(ready);
    expect(first.indexOf(opened)).toBeGreaterThan(first.indexOf(ready));
    expect(first.lastIndexOf(opened)).toBe(first.indexOf(opened));
    expect(await serve(home)).toContain(ready);
    expect(await history(file)).toEqual({
      starts: [original, original],
      completions: [original],
      receipts: [original],
    });
  },
  75_000
);
