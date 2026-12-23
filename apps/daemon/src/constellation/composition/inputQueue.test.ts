import { makeFakes, makeFakeDriver } from "../../engine/testing.ts";
import { expect, test } from "bun:test";
import { mkdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { Attempt, Command, CommandId, TurnId, WorktreeSetup } from "@polaris/protocol";
import { Deferred, Effect, Exit, Fiber, Layer, Struct } from "effect";
import { Engine } from "../../engine/Engine.ts";
import { CID, draft } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { InputWaits, inputQueueWorld, inputWaitsLayer } from "./inputQueue.testing.ts";
import { SessionBoundaryWaits, sessionBoundaryWaitsLayer } from "./sessionBoundaryWaits.testing.ts";
import { awaitSessionWait } from "./sessionWait.testing.ts";
import { finish, send, setup, wait } from "../delivery/testing.ts";
import { sendbackWorld } from "../../mcp/sendback.testing.ts";
import { recordSendbackTrace } from "../../mcp/sendback.trace.testing.ts";
import { sendBack } from "./sendback.testing.ts";
import { startAttempt } from "./workers.ts";
import { WorktreeSetupService } from "../setup/index.ts";
import { tempDir, removeTempDir } from "../../git/testing.ts";

test("queued new prompts keep arrival order and later prompts join behind the active prompt", async () => {
  const { driver, layer } = inputQueueWorld(makeFakes(), makeFakeDriver("codex", { steer: true }));
  await sendbackWorld(":memory:", false).run(
    Effect.gen(function* () {
      yield* setup();
      const engine = yield* Engine;
      const store = yield* EventStore;
      const sid = draft().sessionId;
      yield* send(sid, "Old Turn");
      const old = (yield* store.model).sessions.get(sid)!.turns.at(-1)!;
      yield* engine.runCommittedTurn(old, old.prompt);
      const attempt = yield* sendBack();
      const graph = (yield* store.model).constellations.get(CID)!.graph;

      const submit = (prompt: string) =>
        engine
          .dispatch({
            commandId: CommandId.make(prompt),
            deviceLabel: "test",
            command: Command.cases.SendTurn.make({ sessionId: sid, prompt, attachments: [] }),
          })
          .pipe(Effect.forkChild);

      const waits = yield* SessionBoundaryWaits;
      const first = yield* submit("First prompt");
      yield* awaitSessionWait(waits.input, first);
      const second = yield* submit("Second prompt");
      yield* awaitSessionWait(waits.contended, second);
      const startup = yield* startAttempt(graph, attempt).pipe(Effect.forkChild);
      yield* awaitSessionWait(waits.startup, startup);
      yield* finish(sid);
      yield* Fiber.join(startup);
      expect(driver.latest(sid)!.turns.map((t) => t.turnId)).toEqual([
        TurnId.make(`${attempt.id}:start`),
      ]);
      yield* finish(sid);
      yield* Fiber.join(first);
      yield* wait(() => Effect.succeed(driver.latest(sid)!.turns.length === 2));
      const third = yield* submit("Third prompt");
      yield* awaitSessionWait(waits.contended, third);
      expect(yield* store.hasCommandReceipt(CommandId.make("Third prompt"))).toBe(false);
      expect(driver.latest(sid)!.turns).toHaveLength(2);
      yield* finish(sid);
      yield* Fiber.join(second);
      yield* wait(() => Effect.succeed(driver.latest(sid)!.turns.length === 3));
      yield* finish(sid);
      yield* Fiber.join(third);
      yield* wait(() => Effect.succeed(driver.latest(sid)!.turns.length === 4));
      expect(
        driver
          .latest(sid)!
          .turns.slice(1)
          .map((t) => t.prompt)
      ).toEqual(["First prompt", "Second prompt", "Third prompt"]);
      yield* recordSendbackTrace("fifo-prompts");
    }).pipe(
      Effect.provide(layer.pipe(Layer.provideMerge(sessionBoundaryWaitsLayer(draft().sessionId))))
    )
  );
}, 60_000);

for (const failure of ["nonzero exit", "unreadable setup input"])
  test(`setup failure clears startup fence for input and Retry: ${failure}`, async () => {
    const root = tempDir();
    const manifest = join(root, "package.json");

    const { driver, layer } = inputQueueWorld(
      makeFakes(),
      makeFakeDriver("codex", { steer: true })
    );

    try {
      if (failure === "unreadable setup input") mkdirSync(manifest);
      await sendbackWorld(":memory:", false).run(
        Effect.gen(function* () {
          yield* setup();
          const store = yield* EventStore;
          const engine = yield* Engine;
          const sid = draft().sessionId;
          yield* send(sid, "Old Turn");
          const old = (yield* store.model).sessions.get(sid)!.turns.at(-1)!;
          yield* engine.runCommittedTurn(old, old.prompt);
          const attempt = yield* sendBack();
          const graph = (yield* store.model).constellations.get(CID)!.graph;

          const retry = Attempt.make(
            Struct.assign(attempt, {
              worktree: root,
              startupSetup: {
                command: failure === "nonzero exit" ? "exit 7" : "exit 0",
                force: true,
              },
            })
          );

          const worktreeSetup = yield* WorktreeSetupService;
          const entered = yield* Deferred.make<void>();
          const releaseSetup = yield* Deferred.make<void>();

          const startup = yield* startAttempt(graph, retry).pipe(
            Effect.provideService(WorktreeSetupService, {
              run: (...args) =>
                Deferred.succeed(entered, undefined).pipe(
                  Effect.andThen(Deferred.await(releaseSetup)),
                  Effect.andThen(worktreeSetup.run(...args))
                ),
            }),
            Effect.exit,
            Effect.forkChild
          );

          yield* finish(sid);
          yield* awaitSessionWait(Deferred.await(entered), startup);

          const prompt = yield* engine
            .dispatch({
              commandId: CommandId.make("waiting-prompt"),
              deviceLabel: "test",
              command: Command.cases.SendTurn.make({
                sessionId: sid,
                prompt: "After failed setup",
                attachments: [],
              }),
            })
            .pipe(Effect.exit, Effect.forkChild);

          const waits = yield* InputWaits;
          yield* awaitSessionWait(waits(), prompt);
          expect(yield* store.hasCommandReceipt(CommandId.make("waiting-prompt"))).toBe(false);
          yield* Deferred.succeed(releaseSetup, undefined);
          expect(Exit.isFailure(yield* Fiber.join(startup))).toBe(true);
          const setupFailure = (yield* store.model).sessions.get(sid)!.session.worktreeSetup;
          expect(setupFailure?.status).toBe("failed");

          if (failure === "nonzero exit") expect(setupFailure?.exitCode).toBe(7);
          else expect(setupFailure?.output).toBe("Could not read setup input package.json.");
          expect(Exit.isSuccess(yield* Fiber.join(prompt))).toBe(true);
          yield* wait(() => Effect.succeed(driver.latest(sid)!.turns.length === 2));
          yield* finish(sid, "failed");

          if (failure === "unreadable setup input") rmdirSync(manifest);
          yield* worktreeSetup.run(
            sid,
            "manual-repair",
            root,
            WorktreeSetup.cases.Command.make({ command: "exit 0" }),
            CID,
            attempt.taskId
          );
          expect((yield* store.model).sessions.get(sid)!.session.worktreeSetup?.status).toBe(
            "completed"
          );
          expect(
            yield* store.hasCommandReceipt(CommandId.make(`${attempt.id}:startup-failed`))
          ).toBe(true);
          // Retry must reach the Session decider even if setup failed before a brief receipt.

          const result = yield* engine
            .dispatch({
              commandId: CommandId.make("after-failure-retry"),
              deviceLabel: "test",
              command: Command.cases.Retry.make({ sessionId: sid }),
            })
            .pipe(Effect.exit);

          expect(Exit.isSuccess(result)).toBe(true);
          yield* wait(() => Effect.succeed(driver.latest(sid)!.turns.length === 3));
          expect(driver.latest(sid)!.turns[2]!.prompt).toBe("After failed setup");
          expect(yield* store.hasCommandReceipt(CommandId.make(`${attempt.id}:start`))).toBe(false);
          expect(driver.latest(sid)!.turns.every((t) => t.turnId !== `${attempt.id}:start`)).toBe(
            true
          );
        }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(inputWaitsLayer(draft().sessionId)))))
      );
    } finally {
      removeTempDir(root);
    }
  }, 60_000);
