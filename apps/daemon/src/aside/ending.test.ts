import { expect, test } from "bun:test";
import { join } from "node:path";
import { Deferred, Effect, Latch, Predicate, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Engine } from "../engine/Engine.ts";
import { tempDir, waitUntil } from "../engine/testing.ts";
import { sessionId } from "../suggestedReply/testing.ts";
import { AsideAnswering } from "./answering.ts";
import type { AsideRunner } from "./runner.ts";
import { Asides, TIMED_OUT, WENT_SILENT } from "./service.ts";
import { asides, eventually, run, seed, world } from "./testing.ts";

/** A runner that writes `chunks`, then waits; its process is reaped only once `letGo` runs. */
const stubborn = (first: string, ...more: ReadonlyArray<string>) => {
  const state = { reaped: false };
  const gone = Latch.makeUnsafe(false);
  const written = Deferred.makeUnsafe<void>();

  const runner: AsideRunner = (_harness, _job, _cwd, progress) =>
    Effect.gen(function* () {
      // Like a process that ignores SIGTERM: the scope stays open until the kill, here `letGo`.
      yield* Effect.addFinalizer(() =>
        // It also writes once more on its way out.
        progress(" LATE").pipe(
          Effect.andThen(gone.await),
          Effect.andThen(Effect.sync(() => (state.reaped = true)))
        )
      );
      yield* progress(first);

      for (const chunk of more) yield* progress(chunk);
      Deferred.doneUnsafe(written, Effect.void);

      return yield* Effect.never;
    });

  return { runner, state, letGo: gone.open, written: Deferred.await(written) };
};

/** Each `AsideDelta` text the session stream carried, as it arrives. */
const deltas = Effect.gen(function* () {
  const seen: Array<string> = [];
  const live = yield* Deferred.make<void>();

  yield* (yield* Engine)
    .subscribeSession({
      sessionId,
      afterSequence: null,
      turnLimit: null,
      capabilities: ["session.asides"],
    })
    .pipe(
      Stream.runForEach((item) =>
        Predicate.isTagged(item, "Synchronized")
          ? Deferred.succeed(live, undefined).pipe(Effect.asVoid)
          : Predicate.isTagged(item, "AsideDelta")
            ? Effect.sync(() => {
                seen.push(item.text);
              })
            : Effect.void
      ),
      Effect.forkScoped
    );
  yield* Deferred.await(live);

  return seen;
});

const entry = Effect.map(asides, (all) => all[0]?.entries[0]);

test("Stop records the answer as stopped while its runner is still being ended, and no later text streams", async () => {
  const { runner, state, letGo, written } = stubborn("Partial", " more");

  const seen = await run(
    { runner, filename: join(tempDir(), "state.sqlite") },
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed();
        const streamed = yield* deltas;
        const service = yield* Asides;
        const { entryId } = yield* service.ask(sessionId, "Status?");
        const answering = yield* AsideAnswering;

        yield* written;
        yield* waitUntil(
          () => answering.current(sessionId)?.text.startsWith("Partial") === true,
          15_000
        );
        yield* service.stop(sessionId, entryId);
        const atStop = { entry: yield* entry, reaped: state.reaped };

        // Another question is taken at once; the first runner is still on its way out.
        const next = yield* Effect.result(service.ask(sessionId, "And now?"));
        const reapedAtNext = state.reaped;

        yield* letGo;
        yield* eventually(
          Effect.sync(() => state.reaped),
          (done) => done,
          "reaped"
        );
        yield* service.clear(sessionId);
        yield* eventually(service.inFlight, (n) => n === 0, "inFlight === 0");

        return {
          atStop,
          streamed: [...streamed],
          next: next._tag,
          reapedAtNext,
          first: (yield* asides)[0]?.entries[0],
        };
      })
    )
  );

  expect(seen.atStop.entry).toMatchObject({ status: "stopped" });
  expect(seen.atStop.entry?.answer).toStartWith("Partial");
  expect(seen.atStop.reaped).toBe(false);
  expect(seen.next).toBe("Success");
  expect(seen.reapedAtNext).toBe(false);
  // What the stopped runner wrote while it was being ended changed nothing.
  expect(seen.first?.answer).toBe(seen.atStop.entry?.answer);
  expect(seen.streamed.join("")).not.toContain("LATE");
  expect(seen.first?.answer).not.toContain("LATE");
});

test("a timeout records the failure with the partial answer before its runner is reaped", async () => {
  const { runner, state, letGo, written } = stubborn("Half an answer");

  const seen = await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed();
      const service = yield* Asides;

      yield* service.ask(sessionId, "Status?");
      yield* written;
      yield* TestClock.adjust("60 millis");

      const failed = yield* eventually(entry, (e) => e?.status === "failed", "timeout failure");
      const reaped = state.reaped;
      const left = yield* service.inFlight;

      yield* letGo;
      yield* eventually(service.inFlight, (n) => n === 0, "inFlight === 0");

      return { failed, reaped, left, reapedInTheEnd: state.reaped };
    }).pipe(
      Effect.provide(
        world({ runner, filename: join(tempDir(), "state.sqlite"), timeout: "60 millis" })
      ),
      Effect.provide(TestClock.layer())
    )
  );

  expect(seen.failed).toMatchObject({ status: "failed", error: TIMED_OUT });
  expect(seen.failed?.answer).toStartWith("Half an answer");
  expect(seen.reaped).toBe(false);
  expect(seen.left).toBe(1);
  expect(seen.reapedInTheEnd).toBe(true);
});

/** Text once, then `ticks` signs of life 20 ms apart without any text, then nothing at all. */
const thenSilent = (ticks: number) => {
  const state = { ticks: 0 };
  const started = Deferred.makeUnsafe<void>();

  const runner: AsideRunner = (_harness, _job, _cwd, progress, alive) =>
    Effect.gen(function* () {
      yield* progress("Thinking");
      Deferred.doneUnsafe(started, Effect.void);

      while (state.ticks < ticks) {
        yield* Effect.sleep("20 millis");
        yield* alive;
        state.ticks += 1;
      }

      return yield* Effect.never;
    });

  return { runner, state, started: Deferred.await(started) };
};

test("a runner that goes silent fails early with its own message; one that only thinks is left alone", async () => {
  const { runner, state, started } = thenSilent(15);

  const failed = await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed();
      const service = yield* Asides;

      yield* service.ask(sessionId, "Status?");
      yield* started;

      // Advance 20 ms at a time for 15 ticks (300 ms, over twice the 120 ms silence limit).
      for (let i = 0; i < 15; i++) {
        yield* TestClock.adjust("20 millis");
        yield* eventually(
          Effect.sync(() => state.ticks),
          (n) => n >= i + 1,
          `tick ${i + 1}`
        );
      }

      expect((yield* entry)?.status).toBe("answering");
      // Now go silent past the 120 ms limit.
      yield* TestClock.adjust("120 millis");
      const ended = yield* eventually(entry, (e) => e?.status === "failed", "silence failure");

      yield* eventually(service.inFlight, (n) => n === 0, "inFlight === 0");

      return ended;
    }).pipe(
      Effect.provide(
        world({
          runner,
          filename: join(tempDir(), "state.sqlite"),
          silence: "120 millis",
          timeout: "30 seconds",
        })
      ),
      Effect.provide(TestClock.layer())
    )
  );

  // It showed life for 300 ms without text, over twice the limit, and was cut only after that.
  expect(state.ticks).toBe(15);
  expect(failed).toMatchObject({ status: "failed", error: WENT_SILENT, answer: "Thinking" });
});

test("a Stop whose commit batch fails and is retried keeps every delta it published", async () => {
  const { runner, letGo, written } = stubborn("Partial", " more");
  let failNext = false;

  const seen = await run(
    {
      runner,
      filename: join(tempDir(), "state.sqlite"),
      failFirstBatch: () => {
        const fails = failNext;

        failNext = false;

        return fails;
      },
    },
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed();
        const streamed = yield* deltas;
        const service = yield* Asides;
        const { entryId } = yield* service.ask(sessionId, "Status?");
        const answering = yield* AsideAnswering;

        yield* written;
        yield* waitUntil(
          () => answering.current(sessionId)?.text.includes(" more") === true,
          15_000
        );
        failNext = true;
        yield* service.stop(sessionId, entryId);
        const stopped = yield* entry;

        yield* letGo;
        yield* eventually(service.inFlight, (n) => n === 0, "inFlight === 0");

        return { stopped, streamed: [...streamed], left: answering.size() };
      })
    )
  );

  expect(seen.stopped).toMatchObject({ status: "stopped" });
  expect(seen.stopped?.answer).toStartWith("Partial more");
  expect(seen.stopped?.answer).toBe(seen.streamed.join(""));
  expect(seen.left).toBe(0);
});
