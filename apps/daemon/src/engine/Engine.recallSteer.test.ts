/** Recalling a steer (ENG-1135): `dispatch` answers what became of it and commits nothing. */
import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command, type CommandId, SessionId, SessionPlacement } from "@polaris/protocol";
import { type Duration, Effect, Predicate } from "effect";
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

const send = (command: Command, commandId: CommandId = cid()) =>
  Effect.flatMap(Engine, (engine) => engine.dispatch({ commandId, command, deviceLabel: "test" }));

/** A session on `driver` once its first Turn reaches `state`, and its directory. */
const run = <A, E>(
  driver: FakeDriver,
  state: "idle" | "working",
  program: (sessionId: SessionId, cwd: string) => Effect.Effect<A, E, Engine | EventStore>,
  steerRecallTimeout: Duration.Input = "3 seconds"
) => {
  const sessionId = SessionId.make(`s-recall-${driver.driver.kind}`);

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [driver],
    steerRecallTimeout,
  });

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

      return yield* program(sessionId, cwd);
    }).pipe(Effect.provide(layer))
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
      expect(driver.latest(sessionId)!.steers).toEqual(["use tabs"]);
    })
  );
});

test("a steer held behind a shell command is withdrawn and never reaches the Harness", async () => {
  const driver = makeFakeDriver("claude", {
    shellCommand: true,
    steer: true,
    onTurn: completesTurns(),
  });

  await run(driver, "idle", (sessionId, cwd) =>
    Effect.gen(function* () {
      const command = "touch started; while [ ! -e go ]; do sleep 0.02; done";
      const steerId = cid("steer");

      yield* send(Command.cases.RunShellCommand.make({ sessionId, command }));
      yield* waitUntil(() => existsSync(join(cwd, "started")), SHELL_RUN_MS, "the shell started");
      yield* send(Command.cases.Steer.make({ sessionId, text: "drop me" }), steerId);
      yield* send(Command.cases.Steer.make({ sessionId, text: "keep me" }));
      const answer = yield* send(Command.cases.RecallSteer.make({ sessionId, steerId }));

      expect(answer.recall).toBe("withdrawn");
      writeFileSync(join(cwd, "go"), "");
      const harness = driver.latest(sessionId)!;
      yield* waitUntil(() => harness.steers.length === 1, SHELL_RUN_MS, "the kept steer");
      yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "idle", SHELL_RUN_MS);

      expect(harness.steers).toEqual(["keep me"]);
    })
  );
});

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
  const driver = makeFakeDriver("claude", { steer: true, recallSteer: () => Effect.never });

  await run(
    driver,
    "working",
    (sessionId) =>
      Effect.gen(function* () {
        const steerId = cid("steer");

        yield* send(Command.cases.Steer.make({ sessionId, text: "use tabs" }), steerId);
        const answer = yield* send(Command.cases.RecallSteer.make({ sessionId, steerId }));
        const harness = driver.latest(sessionId)!;

        expect(answer.recall).toBe("taken-in");
        expect(harness.recalls).toEqual([steerId]);

        // The recall let go of the session's reactor lock.
        yield* send(Command.cases.Interrupt.make({ sessionId }));
        yield* waitUntil(() => harness.interrupts === 1, 2000, "the Interrupt");
      }),
    "40 millis"
  );
});
