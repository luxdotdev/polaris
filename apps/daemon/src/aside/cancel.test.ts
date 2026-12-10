import { expect, test } from "bun:test";
import { join } from "node:path";
import { Deferred, Effect, Fiber, Queue } from "effect";
import { tempDir, waitUntil } from "../engine/testing.ts";
import { HarnessError } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { sessionId } from "../suggestedReply/testing.ts";
import { AsideAnswering } from "./answering.ts";
import type { AsideRunner } from "./runner.ts";
import { Asides } from "./service.ts";
import { asides, eventually, run, scripted, seed, statuses } from "./testing.ts";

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

test("a Stop cancelled while its commit waits for the writer still stops the answer, so no later text is lost", async () => {
  const steps = Effect.runSync(Queue.unbounded<"more" | "fail">());
  let commits = 0;

  // Writes `first`, then ` plus second` and a failure, each when the test says.
  const runner: AsideRunner = (harness, _job, _cwd, progress) =>
    Effect.gen(function* () {
      yield* progress("first");

      while (true) {
        if ((yield* Queue.take(steps)) === "fail")
          return yield* new HarnessError({ harness, message: "runner failed" });
        yield* progress(" plus second");
      }
    });

  const seen = await run(
    {
      runner,
      filename: join(tempDir(), "state.sqlite"),
      beforeCommit: () => commits++,
    },
    Effect.gen(function* () {
      yield* seed();
      const service = yield* Asides;
      const store = yield* EventStore;
      const answering = yield* AsideAnswering;
      const { entryId } = yield* service.ask(sessionId, "Status?");

      yield* waitUntil(() => answering.current(sessionId)?.text === "first");

      // The writer is busy with a commit whose decide waits for the gate.
      const gate = yield* Deferred.make<void>();
      let writing = false;

      yield* Effect.forkDetach(
        store.commit({
          commandId: null,
          decide: () =>
            Effect.sync(() => (writing = true)).pipe(
              Effect.andThen(Deferred.await(gate)),
              Effect.as([])
            ),
        })
      );
      yield* waitUntil(() => writing);
      const queuedBefore = commits;
      const stopping = yield* Effect.forkDetach(service.stop(sessionId, entryId));

      yield* waitUntil(() => commits > queuedBefore);
      // The RPC is cancelled while its commit is queued behind the busy writer.
      stopping.interruptUnsafe();
      yield* Effect.sleep("20 millis");
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.await(stopping);
      const afterStop = (yield* asides)[0]?.entries[0];
      // Its runner is ended without being told anything more.
      const reaped = yield* eventually(service.inFlight, (n) => n === 0);

      yield* Queue.offer(steps, "more");
      yield* Queue.offer(steps, "fail");
      yield* eventually(service.inFlight, (n) => n === 0);

      return { afterStop, reaped, ended: (yield* asides)[0]?.entries[0], left: answering.size() };
    })
  );

  // The Stop is recorded whole, then its runner ended: no text is dropped from an answer that goes on.
  expect(seen.afterStop).toMatchObject({ status: "stopped", answer: "first" });
  expect(seen.reaped).toBe(0);
  expect(seen.ended).toMatchObject({ status: "stopped", answer: "first" });
  expect(seen.left).toBe(0);
});
