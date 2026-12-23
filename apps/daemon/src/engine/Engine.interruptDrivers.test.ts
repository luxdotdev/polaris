/**
 * Stop against the real drivers (README.md, "Stop"): each one's fake Harness takes the
 * interrupt and never ends the Turn. Where closing ends the work the Engine closes it once
 * the grace runs out; on a shared server the Turn stays in flight until Stop is forced.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Command, CommandRejected, SessionId, SessionPlacement } from "@polaris/protocol";
import { Clock, Duration, Effect, Latch, Layer, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { makeClaudeDriver } from "../harness/claude/ClaudeDriver.ts";
import { FakeClaude, holdClaudeProcess } from "../harness/claude/fakeClaude.ts";
import { makeCodexDriver } from "../harness/codex/CodexDriver.ts";
import { startFakeAppServer } from "../harness/codex/testing/FakeAppServer.ts";
import { scripted, THREAD, turn } from "../harness/codex/testing/session.ts";
import type { HarnessDriver } from "../harness/HarnessDriver.ts";
import { makeOpenCodeDriver } from "../harness/opencode/OpenCodeDriver.ts";
import { events as openCodeEvents } from "../harness/opencode/testing/events.ts";
import { FAKE_SESSION_ID, makeFakeServer } from "../harness/opencode/testing/FakeServer.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import { cid, engineLayer, fakeRepo, makeFakes, tempDir, waitFor, waitUntil } from "./testing.ts";

const S = SessionId.make("s-stop");

const cleanup: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

/** A driver on its fake Harness, and what the fake saw of the Stop. */
interface Case {
  readonly driver: Effect.Effect<HarnessDriver, never, Scope.Scope>;
  /** Completes the protocol setup after sendTurn returns. */
  readonly begin: Effect.Effect<unknown>;
  /** The Harness was asked to interrupt. */
  readonly asked: () => boolean;
  /** Polaris let go of the Harness's session. */
  readonly closed: () => boolean;
  /** How many times Polaris restarted the Harness's server. */
  readonly restarts: () => number;
}

const claude = (onQuery?: (fake: FakeClaude) => void): Case => {
  const fake = new FakeClaude();

  return {
    driver: Effect.succeed(
      makeClaudeDriver({
        query: (params) => {
          const query = fake.query(params);
          onQuery?.(fake);

          return query;
        },
        claudePath: () => "/opt/bin/claude",
        stagingDir: "/tmp/polaris-staging",
      })
    ),
    begin: Effect.promise(() => fake.nextInput(0)),
    asked: () => fake.interrupts === 1,
    closed: () => fake.closed,
    restarts: () => 0,
  };
};

const codex = (): Case => {
  // Socket paths must stay under ~104 bytes.
  const dir = newTempDir("pcx-", { short: true });
  const path = join(dir, "s.sock");

  const server = startFakeAppServer(
    path,
    scripted((request, conn) => {
      if (request.method !== "turn/start") return;
      conn.reply({ turn: turn("t1") });
      conn.notify("turn/started", { threadId: THREAD, turn: turn("t1") });
      // `turn/interrupt` falls through: app-server never answers it, nor ends the Turn.
    })
  );

  cleanup.push(server.stop, () => removeTempDir(dir));

  return {
    driver: makeCodexDriver({
      socketPath: path,
      spawnAppServer: false,
      codexPath: "/opt/codex/bin/codex",
    }),
    begin: Effect.void,
    asked: () => server.requests("turn/interrupt").length === 1,
    closed: () => server.requests("thread/unsubscribe").length === 1,
    restarts: () => 0,
  };
};

/** OpenCode on its server; `shared` holds a second lease, as another session on it does. */
const opencode = (shared: boolean) => (): Case => {
  const fake = makeFakeServer();
  cleanup.push(fake.stop);

  const driver = makeOpenCodeDriver({
    opencodePath: () => "/usr/local/bin/opencode",
    server: fake.asServer(),
    modelsDirectory: tempDir(),
  });

  return {
    driver: shared ? Effect.andThen(Effect.orDie(fake.asServer().lease), driver) : driver,
    // OpenCode has no Turn id: the Turn is the run the server says it started.
    begin: waitUntil(() => fake.openStreams() > 0).pipe(
      Effect.andThen(Effect.sync(() => fake.emit(openCodeEvents(FAKE_SESSION_ID).started())))
    ),
    asked: () => fake.sent(`POST /api/session/${FAKE_SESSION_ID}/interrupt`).length === 1,
    closed: () => fake.openStreams() === 0,
    restarts: fake.restarts,
  };
};

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const NO_FOLLOW = { emit: () => {}, released: [] };

const NO_SERVER = { restarts: 0 };

const GRACE = Duration.millis(120);

/** Runs `body` on an Engine with the case's driver, once its Turn was stopped and never ended. */
const stopped = <A, E>(
  make: () => Case,
  body: (
    fake: Case,
    expire: Effect.Effect<void>,
    childExitWait: Effect.Effect<void>
  ) => Effect.Effect<A, E, Engine | EventStore>,
  releaseChild = Effect.void
) => {
  const fake = make();

  const program = Effect.gen(function* () {
    const clock = yield* TestClock.make({ warningDelay: "1 minute" });
    const graceArmed = Latch.makeUnsafe();
    const childExitWait = Latch.makeUnsafe();
    const handed = Latch.makeUnsafe();

    const observed: Clock.Clock = {
      ...clock,
      sleep: (duration) => {
        const millis = Duration.toMillis(duration);

        const entered =
          millis === Duration.toMillis(GRACE)
            ? graceArmed.open
            : millis === 5000
              ? childExitWait.open
              : Effect.void;

        return entered.pipe(Effect.andThen(clock.sleep(duration)));
      },
    };

    const real = yield* fake.driver;

    const driver: HarnessDriver = {
      ...real,
      open: (options) =>
        real.open(options).pipe(
          Effect.map((session) => ({
            ...session,
            sendTurn: (input) => session.sendTurn(input).pipe(Effect.tap(() => handed.open)),
          }))
        ),
    };

    const expire = graceArmed.await.pipe(Effect.andThen(clock.adjust(GRACE)));

    return yield* Effect.gen(function* () {
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
      const model = yield* waitFor((m) => m.workspaces.size === 1);

      yield* dispatch(
        Command.cases.StartSession.make({
          sessionId: S,
          workspaceId: [...model.workspaces.keys()][0]!,
          harness: driver.kind,
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "run the whole suite",
          attachments: [],
        })
      );
      yield* handed.await;
      yield* fake.begin;
      yield* waitFor((m) => m.sessions.get(S)?.session.state === "working");

      yield* dispatch(Command.cases.Interrupt.make({ sessionId: S }));
      yield* waitUntil(fake.asked, undefined, "the Harness is asked to interrupt");
      expect(fake.closed()).toBe(false);

      return yield* body(fake, expire, childExitWait.await);
    }).pipe(
      Effect.ensuring(releaseChild),
      Effect.provide(
        engineLayer({
          filename: join(tempDir(), "state.sqlite"),
          fakes: makeFakes(),
          drivers: [
            { driver, sessions: [], latest: () => undefined, server: NO_SERVER, follow: NO_FOLLOW },
          ],
          interruptGrace: GRACE,
        }).pipe(Layer.provide(Layer.succeed(Clock.Clock)(observed)))
      ),
      Effect.provideService(Clock.Clock, observed)
    );
  });

  return Effect.runPromise(Effect.scoped(program));
};

const send = dispatch(
  Command.cases.SendTurn.make({ sessionId: S, prompt: "next", attachments: [] })
);

describe("Stop, with a Harness that never ends the Turn", () => {
  test("Claude's query closes before its dedicated child exits: the Turn stays open until exit", async () => {
    let release: (() => Promise<void>) | undefined;

    const make = () =>
      claude((fake) => {
        release = holdClaudeProcess(fake.options!);
      });

    await stopped(
      make,
      (fake, expire, childExitWait) =>
        Effect.gen(function* () {
          yield* expire;
          yield* childExitWait;
          expect(fake.closed()).toBe(true);
          expect((yield* (yield* EventStore).model).sessions.get(S)?.turns[0]).toMatchObject({
            status: "working",
            endedAt: null,
          });
          yield* Effect.promise(() => release!());
          const settled = yield* waitFor((m) => m.sessions.get(S)?.session.state === "dormant");
          expect(settled.sessions.get(S)?.turns[0]?.status).toBe("interrupted");
        }),
      Effect.promise(async () => await release?.())
    );
  });

  test("opencode, the only session on its server, is closed after the grace and its Turn ends Interrupted", () =>
    stopped(opencode(false), (fake, expire) =>
      Effect.gen(function* () {
        yield* expire;
        const model = yield* waitFor((m) => m.sessions.get(S)?.session.state === "dormant");
        const last = model.sessions.get(S)!.turns[0]!;

        expect(last.status).toBe("interrupted");
        expect(last.interruptRequestedAt).not.toBeNull();
        expect(last.interruptUnconfirmedAt ?? null).toBeNull();
        expect(last.endedAt).not.toBeNull();
        yield* waitUntil(fake.closed, undefined, "the Harness's session is closed");
        expect(fake.restarts()).toBe(0);
      })
    ));

  // Closing these would leave the server running the Turn: it stays in flight and blocks the next.
  test.each([
    ["claude, without a witnessed child", () => claude()],
    ["codex", codex],
    ["opencode, beside another session on its server", opencode(true)],
  ] as const)("%s keeps its Turn in flight after the grace, and takes no new Turn", (_, make) =>
    stopped(make, (fake, expire) =>
      Effect.gen(function* () {
        yield* expire;

        const model = yield* waitFor(
          (m) => m.sessions.get(S)?.turns[0]?.interruptUnconfirmedAt != null,
          undefined,
          "the Stop is recorded unconfirmed"
        );

        expect(model.sessions.get(S)!.turns[0]).toMatchObject({ status: "working", endedAt: null });
        expect(model.sessions.get(S)!.session.state).toBe("working");
        expect(yield* Effect.flip(send)).toBeInstanceOf(CommandRejected);

        expect(fake.closed()).toBe(false);
        expect((yield* (yield* EventStore).model).sessions.get(S)!.turns).toHaveLength(1);
      })
    )
  );

  test("opencode beside another session: a forced Stop restarts the server and ends the Turn", () =>
    stopped(opencode(true), (fake, expire) =>
      Effect.gen(function* () {
        const force = dispatch(Command.cases.Interrupt.make({ sessionId: S, force: true }));

        // Inside the grace the Harness may still stop it: the server isn't restarted for that.
        expect(yield* Effect.flip(force)).toBeInstanceOf(CommandRejected);
        yield* expire;
        yield* waitFor((m) => m.sessions.get(S)?.turns[0]?.interruptUnconfirmedAt != null);
        expect(fake.restarts()).toBe(0);

        yield* force;
        const model = yield* waitFor((m) => m.sessions.get(S)?.session.state === "dormant");

        expect(model.sessions.get(S)!.turns[0]).toMatchObject({ status: "interrupted" });
        expect(fake.restarts()).toBe(1);
        yield* waitUntil(fake.closed, undefined, "the Harness's session is closed");
      })
    ));
});
