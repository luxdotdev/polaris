import { expect, test } from "bun:test";
import { join } from "node:path";
import { Deferred, Effect, Fiber } from "effect";
import { tempDir } from "../engine/testing.ts";
import { sessionId } from "../suggestedReply/testing.ts";
import { Asides } from "./service.ts";
import { eventually, run, scripted, seed, statuses } from "./testing.ts";

test("an ask cancelled while its question commits still gets its runner, and the next question isn't blocked", async () => {
  const fake = scripted({ chunks: ["Parsing."] });
  let asking: Fiber.Fiber<unknown, unknown> | null = null;

  const result = await run(
    {
      runner: fake.runner,
      filename: join(tempDir(), "state.sqlite"),
      // The RPC is cancelled right after the question committed, before its runner is registered.
      afterCommit: () =>
        Effect.suspend(() => {
          const fiber = asking;

          if (fiber === null) return Effect.void;
          asking = null;

          return Effect.forkDetach(Fiber.interrupt(fiber)).pipe(
            Effect.andThen(Effect.sleep("20 millis"))
          );
        }),
    },
    Effect.gen(function* () {
      yield* seed();
      const service = yield* Asides;
      const gate = yield* Deferred.make<void>();

      const fiber = yield* Effect.forkDetach(
        Deferred.await(gate).pipe(Effect.andThen(service.ask(sessionId, "What is it doing?")))
      );

      asking = fiber;
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.await(fiber);
      yield* eventually(
        Effect.sync(() => fake.calls.length),
        (n) => n === 1
      );
      const whileRunning = yield* service.inFlight;

      yield* fake.release;
      const ended = yield* eventually(statuses, (s) => s.length === 1 && s[0] !== "answering");
      const next = yield* Effect.result(service.ask(sessionId, "And now?"));

      return { whileRunning, ended, next: next._tag };
    })
  );

  expect(result).toEqual({ whileRunning: 1, ended: ["answered"], next: "Success" });
});
