/** A Harness that never opens, or crashes opening, fails its session instead of leaving it Starting. */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { BackgroundTask, Command, SessionId, SessionPlacement } from "@polaris/protocol";
import { Clock, Deferred, Duration, Effect, Layer } from "effect";
import { HarnessError, HarnessEvent, type HarnessDriver } from "../harness/HarnessDriver.ts";
import { Checkpoints } from "../services.ts";
import type { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import { shortHostName } from "../service/hostName.ts";
import {
  cid,
  engineLayer,
  type FakeDriver,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

type Env = Engine | EventStore;

const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env>) =>
  Effect.runPromise(program.pipe(Effect.provide(layer)));

/** Hold only the deadline under test; readiness and timeouts in the test stay live. */
const deadline = (milliseconds: number) => {
  const scheduled = Deferred.makeUnsafe<void>();
  const expire = Deferred.makeUnsafe<void>();
  const live = Effect.runSync(Clock.Clock);

  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe(),
    currentTimeMillis: live.currentTimeMillis,
    currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
    currentTimeNanos: live.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (duration) =>
      Duration.toMillis(duration) === milliseconds
        ? Deferred.succeed(scheduled, undefined).pipe(Effect.andThen(Deferred.await(expire)))
        : live.sleep(duration),
  };

  return { clock, scheduled, expire };
};

const openingTimeout = 2003;

const interruptGrace = 53;

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const withOpen = (fake: FakeDriver, open: HarnessDriver["open"]): FakeDriver => ({
  ...fake,
  driver: { ...fake.driver, open },
});

const startAndFail = (
  driver: FakeDriver,
  sessionId: SessionId,
  checkpoints?: Layer.Layer<Checkpoints>,
  opening?: Deferred.Deferred<void>
) => {
  const timer = deadline(openingTimeout);

  const options = {
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [driver],
    harnessStartTimeout: Duration.millis(openingTimeout),
  };

  return run(
    engineLayer(checkpoints === undefined ? options : { ...options, checkpoints }),
    Effect.gen(function* () {
      const repo = fakeRepo();
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
      const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));
      const workspace = [...model.workspaces.values()].find((w) => w.path === repo)!;
      yield* dispatch(
        Command.cases.StartSession.make({
          sessionId,
          workspaceId: workspace.id,
          harness: "codex",
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "Fix the flaky test",
          attachments: [],
        })
      );

      if (opening !== undefined) {
        yield* Deferred.await(opening);
        yield* Deferred.await(timer.scheduled);
        yield* Deferred.succeed(timer.expire, undefined);
      }

      const failed = yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "failed");

      return failed.sessions.get(sessionId)!;
    }).pipe(Effect.provideService(Clock.Clock, timer.clock))
  );
};

test.each<
  [
    string,
    (opening: Deferred.Deferred<void>) => FakeDriver,
    Layer.Layer<Checkpoints> | undefined,
    string,
  ]
>([
  [
    "a Harness that never finishes opening names itself and the Host",
    (opening) =>
      withOpen(makeFakeDriver("codex"), () =>
        Deferred.succeed(opening, undefined).pipe(Effect.andThen(Effect.never))
      ),
    undefined,
    `Codex didn't start on ${shortHostName()} after 2 seconds. Check that \`codex --version\` runs there, then retry.`,
  ],
  [
    "a Harness that crashes while opening doesn't hang",
    () => withOpen(makeFakeDriver("codex"), () => Effect.die(new Error("spawn codex ENOENT"))),
    undefined,
    `Codex couldn't start on ${shortHostName()}: spawn codex ENOENT`,
  ],
  [
    "a crash before the Harness opens doesn't leave it Starting",
    () => makeFakeDriver("codex"),
    Layer.succeed(Checkpoints)({ capture: () => Effect.die(new Error("git: index.lock exists")) }),
    "The session couldn't start: git: index.lock exists",
  ],
])("%s: the start fails with its line", async (_, driver, checkpoints, lastError) => {
  const opening = Deferred.makeUnsafe<void>();

  const record = await startAndFail(
    driver(opening),
    SessionId.make("s-start-fails"),
    checkpoints,
    lastError.includes("didn't start") ? opening : undefined
  );

  expect(record.session.lastError).toBe(lastError);
  expect(record.turns[0]!.status).toBe("failed");
});

test.each([false, true])(
  "Stop while opening ends the undelivered Turn Interrupted (open fails: %s)",
  async (rejects) => {
    const sessionId = SessionId.make("s-stop-opening");
    const fake = makeFakeDriver("codex", { sharedServer: () => true });
    const opening = Deferred.makeUnsafe<void>();
    const resume = Deferred.makeUnsafe<void>();
    const timer = deadline(interruptGrace);

    const driver = withOpen(fake, (options) =>
      Deferred.succeed(opening, undefined).pipe(
        Effect.andThen(Deferred.await(resume)),
        Effect.andThen(
          rejects
            ? new HarnessError({ harness: "codex", message: "open failed" })
            : fake.driver.open(options)
        )
      )
    );

    await run(
      engineLayer({
        filename: join(tempDir(), "state.sqlite"),
        fakes: makeFakes(),
        drivers: [driver],
        interruptGrace: Duration.millis(interruptGrace),
      }),
      Effect.gen(function* () {
        yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
        const model = yield* waitFor((m) => m.workspaces.size === 1);
        yield* dispatch(
          Command.cases.StartSession.make({
            sessionId,
            workspaceId: [...model.workspaces.keys()][0]!,
            harness: "codex",
            placement: SessionPlacement.cases.InPlace.make({}),
            permissionMode: "supervised",
            model: null,
            effort: null,
            prompt: "Do not send this prompt",
            attachments: [],
          })
        );
        yield* Deferred.await(opening);
        const before = yield* waitFor((m) => m.sessions.has(sessionId));
        const turnId = before.sessions.get(sessionId)!.turns[0]!.id;
        yield* dispatch(Command.cases.Interrupt.make({ sessionId }));
        yield* Deferred.succeed(resume, undefined);

        const settled = yield* waitFor((m) => {
          const turn = m.sessions.get(sessionId)?.turns[0];

          return (
            turn !== undefined && (turn.status !== "working" || turn.interruptUnconfirmedAt != null)
          );
        });

        const record = settled.sessions.get(sessionId)!;
        expect(record.session.state).toBe("dormant");
        expect(record.turns).toHaveLength(1);
        expect(record.turns[0]).toMatchObject({ id: turnId, status: "interrupted" });
        expect(record.turns[0]?.interruptRequestedAt).not.toBeNull();
        expect(record.turns[0]?.interruptUnconfirmedAt ?? null).toBeNull();

        if (rejects) expect(fake.latest(sessionId)).toBeUndefined();
        else {
          expect(fake.latest(sessionId)?.turns).toEqual([]);
          expect(fake.latest(sessionId)?.interrupts).toBe(0);
        }
      }).pipe(Effect.provideService(Clock.Clock, timer.clock))
    );
  }
);

test("Stop before reusing a Harness ends only the undelivered Turn and keeps background work attached", async () => {
  const sessionId = SessionId.make("s-stop-before-reuse");
  const fake = makeFakeDriver("codex", { sharedServer: () => true });
  const preparing = Deferred.makeUnsafe<void>();
  const resume = Deferred.makeUnsafe<void>();
  const timer = deadline(interruptGrace);
  let blockCapture = false;
  const task = new BackgroundTask({ id: "watcher", kind: "command", description: "Watch files" });
  await run(
    engineLayer({
      filename: join(tempDir(), "state.sqlite"),
      fakes: makeFakes(),
      drivers: [fake],
      interruptGrace: Duration.millis(interruptGrace),
      checkpoints: Layer.succeed(Checkpoints)({
        capture: ({ label }) =>
          blockCapture && label === "before"
            ? Deferred.succeed(preparing, undefined).pipe(
                Effect.andThen(Deferred.await(resume)),
                Effect.as(null)
              )
            : Effect.succeed(null),
      }),
    }),
    Effect.gen(function* () {
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
      const model = yield* waitFor((m) => m.workspaces.size === 1);
      yield* dispatch(
        Command.cases.StartSession.make({
          sessionId,
          workspaceId: [...model.workspaces.keys()][0]!,
          harness: "codex",
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "Start the watcher",
          attachments: [],
        })
      );
      yield* waitUntil(() => fake.latest(sessionId)?.turns.length === 1);
      const harness = fake.latest(sessionId)!;
      const first = harness.turns[0]!.turnId;
      harness.emit(
        HarnessEvent.BackgroundTasksChanged({ tasks: [task] }),
        HarnessEvent.TurnEnded({ turnId: first, status: "completed", error: null })
      );
      yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "idle");
      blockCapture = true;
      yield* dispatch(
        Command.cases.SendTurn.make({ sessionId, prompt: "Skip this", attachments: [] })
      );
      yield* Deferred.await(preparing);
      const before = yield* waitFor((m) => m.sessions.get(sessionId)?.turns.length === 2);
      const second = before.sessions.get(sessionId)!.turns[1]!.id;
      yield* dispatch(Command.cases.Interrupt.make({ sessionId }));
      yield* Deferred.succeed(resume, undefined);

      const settled = yield* waitFor((m) => {
        const turn = m.sessions.get(sessionId)?.turns[1];

        return turn?.status === "interrupted" || turn?.interruptUnconfirmedAt != null;
      });

      const record = settled.sessions.get(sessionId)!;
      expect(record.turns.map(({ id, status }) => ({ id, status }))).toEqual([
        { id: first, status: "completed" },
        { id: second, status: "interrupted" },
      ]);
      expect(record.session.backgroundTasks).toEqual([task]);
      expect(harness.closed).toBe(false);
      expect(harness.turns.map((turn) => turn.turnId)).toEqual([first]);
      expect(harness.interrupts).toBe(0);
    }).pipe(Effect.provideService(Clock.Clock, timer.clock))
  );
});
