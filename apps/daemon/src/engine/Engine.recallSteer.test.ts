/** Recalling a steer (ENG-1135): `dispatch` answers what became of it and commits nothing. */
import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command, type CommandId, SessionId, SessionPlacement } from "@polaris/protocol";
import { Clock, Duration, Effect, Fiber, Latch, Layer, Predicate } from "effect";
import { HarnessError } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  completesTurns,
  engineLayer,
  fakeRepo,
  type FakeDriver,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const SHELL_RUN_MS = 10_000;

const RECALL_TIMEOUT = "3 seconds";

const send = (command: Command, commandId: CommandId = cid()) =>
  Effect.flatMap(Engine, (engine) => engine.dispatch({ commandId, command, deviceLabel: "test" }));

/** A session on `driver` once its first Turn reaches `state`, and its directory. */
const run = <A, E>(
  driver: FakeDriver,
  state: "idle" | "working",
  program: (
    sessionId: SessionId,
    cwd: string,
    expire: Effect.Effect<void>
  ) => Effect.Effect<A, E, Engine | EventStore>
) => {
  const sessionId = SessionId.make(`s-recall-${driver.driver.kind}`);
  const armed = Latch.makeUnsafe();
  const elapsed = Latch.makeUnsafe();
  const live = Effect.runSync(Clock.Clock);

  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe(),
    currentTimeMillis: live.currentTimeMillis,
    currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
    currentTimeNanos: live.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (duration) =>
      Duration.toMillis(duration) === Duration.toMillis(RECALL_TIMEOUT)
        ? armed.open.pipe(Effect.andThen(elapsed.await))
        : live.sleep(duration),
  };

  const expire = armed.await.pipe(Effect.andThen(elapsed.open));

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [driver],
    steerRecallTimeout: RECALL_TIMEOUT,
  }).pipe(Layer.provide(Layer.succeed(Clock.Clock)(clock)));

  return Effect.runPromise(
    Effect.gen(function* () {
      const cwd = fakeRepo();
      yield* send(Command.cases.RegisterWorkspace.make({ path: cwd, name: null }));
      const model = yield* waitFor((m) => m.workspaces.size > 0);
      const workspace = [...model.workspaces.values()][0]!;

      yield* send(
        Command.cases.StartSession.make({
          sessionId,
          workspaceId: workspace.id,
          harness: driver.driver.kind,
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "go",
          attachments: [],
        })
      );
      yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === state);
      yield* waitUntil(() => driver.latest(sessionId)?.turns.length === 1);

      return yield* program(sessionId, cwd, expire);
    }).pipe(Effect.provide(layer), Effect.provideService(Clock.Clock, clock))
  );
};

const sequence = Effect.flatMap(EventStore, (store) =>
  Effect.map(store.model, (model) => model.sequence)
);

test("a steer the Harness drops is withdrawn; a retried recall answers the same without asking again", async () => {
  const driver = makeFakeDriver("claude", {
    steer: true,
    recallSteer: () => Effect.succeed(true),
  });

  await run(driver, "working", (sessionId) =>
    Effect.gen(function* () {
      const steerId = cid("steer");
      const recallId = cid("recall");
      const recall = Command.cases.RecallSteer.make({ sessionId, steerId });

      yield* send(Command.cases.Steer.make({ sessionId, text: "use tabs" }), steerId);
      const before = yield* sequence;
      const first = yield* send(recall, recallId);
      const harness = driver.latest(sessionId)!;

      expect(first.recall).toBe("withdrawn");
      // The Harness is asked for the steer by the id its Steer gave it.
      expect(harness.steerIds).toEqual([steerId]);
      expect(harness.recalls).toEqual([steerId]);

      expect((yield* send(recall, recallId)).recall).toBe("withdrawn");
      expect(harness.recalls).toEqual([steerId]);
      expect(yield* sequence).toBe(before);
    })
  );
});

test.each<[string, Parameters<typeof makeFakeDriver>[1]]>([
  ["has already read", { steer: true, recallSteer: () => Effect.succeed(false) }],
  ["can't take back", { steer: true }],
  [
    "fails to take back",
    {
      steer: true,
      recallSteer: () => Effect.fail(new HarnessError({ harness: "codex", message: "no" })),
    },
  ],
])("a steer the Harness %s is reported taken in", async (_, options) => {
  const driver = makeFakeDriver("codex", options);

  await run(driver, "working", (sessionId) =>
    Effect.gen(function* () {
      const steerId = cid("steer");

      yield* send(Command.cases.Steer.make({ sessionId, text: "use tabs" }), steerId);
      const answer = yield* send(Command.cases.RecallSteer.make({ sessionId, steerId }));

      expect(answer.recall).toBe("taken-in");
      const harness = driver.latest(sessionId)!;
      expect(harness.steers).toEqual(["use tabs"]);
      expect(harness.recalls).toEqual(options?.recallSteer === undefined ? [] : [steerId]);
    })
  );
});

test("a steer held behind a shell command is withdrawn and never reaches the Harness", async () => {
  const driver = makeFakeDriver("claude", {
    shellCommand: true,
    steer: true,
    onTurn: completesTurns(),
  });

  await run(driver, "idle", (sessionId, cwd) => {
    const release = Effect.sync(() => writeFileSync(join(cwd, "go"), ""));

    return Effect.gen(function* () {
      const command = "touch started; while [ -e started ] && [ ! -e go ]; do :; done";
      const steerId = cid("steer");

      yield* send(Command.cases.RunShellCommand.make({ sessionId, command }));
      yield* waitUntil(() => existsSync(join(cwd, "started")), SHELL_RUN_MS, "the shell started");
      yield* send(Command.cases.Steer.make({ sessionId, text: "drop me" }), steerId);
      yield* send(Command.cases.Steer.make({ sessionId, text: "keep me" }));
      const answer = yield* send(Command.cases.RecallSteer.make({ sessionId, steerId }));

      expect(answer.recall).toBe("withdrawn");
      yield* release;
      const harness = driver.latest(sessionId)!;
      yield* waitUntil(() => harness.steers.length === 1, SHELL_RUN_MS, "the kept steer");
      yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "idle", SHELL_RUN_MS);

      expect(harness.steers).toEqual(["keep me"]);
    }).pipe(Effect.ensuring(release));
  });
}, 60_000);

test("a recall with no Turn in flight is refused", async () => {
  const driver = makeFakeDriver("claude", { steer: true, onTurn: completesTurns() });

  const reason = await run(driver, "idle", (sessionId) =>
    Effect.flip(send(Command.cases.RecallSteer.make({ sessionId, steerId: cid("steer") }))).pipe(
      Effect.map((error) =>
        Predicate.isTagged(error, "CommandRejected") ? error.reason : error._tag
      )
    )
  );

  expect(reason).toBe("there is no Turn in flight to recall a steer from");
});

test("a Harness that never answers a recall is given up on: taken in, and the session takes an Interrupt", async () => {
  const entered = Latch.makeUnsafe();
  const cancelled = Latch.makeUnsafe();

  const driver = makeFakeDriver("claude", {
    steer: true,
    recallSteer: () =>
      entered.open.pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => cancelled.open)
      ),
  });

  await run(driver, "working", (sessionId, _cwd, expire) =>
    Effect.gen(function* () {
      const steerId = cid("steer");

      yield* send(Command.cases.Steer.make({ sessionId, text: "use tabs" }), steerId);

      const recall = yield* Effect.forkChild(
        send(Command.cases.RecallSteer.make({ sessionId, steerId }))
      );

      yield* entered.await;
      yield* expire;
      const answer = yield* Fiber.join(recall);
      yield* cancelled.await;
      const harness = driver.latest(sessionId)!;

      expect(answer.recall).toBe("taken-in");
      expect(harness.recalls).toEqual([steerId]);

      // The recall let go of the session's reactor lock.
      yield* send(Command.cases.Interrupt.make({ sessionId }));
      yield* waitUntil(() => harness.interrupts === 1, undefined, "the Interrupt");
    })
  );
});
