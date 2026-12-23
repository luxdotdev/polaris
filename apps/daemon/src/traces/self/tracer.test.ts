/** An idle Host with Developer Mode on leaves the trace store's worker asleep (ENG-721). */
import { expect, test } from "bun:test";
import type { SelfSpan } from "@polaris/protocol";
import { Cause, Effect, Layer, Stream } from "effect";
import { TraceStore } from "../store.ts";
import { withTraceFixture } from "../testing.ts";
import { selfTraceExportFor } from "./export.ts";
import { SELF_CHECKOUT } from "./scope.ts";
import { developerMode as modeOf, makeTestDeveloperMode, observeSelfExport } from "./testing.ts";
import { BATCH_SPANS, SelfTracer } from "./tracer.ts";

const spanIn = (tracer: SelfTracer, name: string, child = `${name}.child`) =>
  Effect.withSpan(Effect.withSpan(Effect.void, child), name).pipe(Effect.withTracer(tracer));

test("hello, auth and lease renewals, with their children, never wake the trace store", () =>
  withTraceFixture(async (f) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const developerMode = yield* makeTestDeveloperMode(modeOf({ leases: 1 }));
          const { tracer, transition, batch, store, submitted } = yield* observeSelfExport(f.store);
          yield* Layer.build(
            selfTraceExportFor(tracer).pipe(
              Layer.provide(Layer.merge(developerMode.layer, Layer.succeed(TraceStore, store)))
            )
          );
          expect(yield* transition).toBe(true);

          yield* spanIn(tracer, "polaris.rpc.hello", "authenticateConnection");
          yield* spanIn(tracer, "authenticateConnection");
          yield* spanIn(tracer, "polaris.rpc.presence.report");
          yield* spanIn(tracer, "polaris.rpc.developerMode.lease");
          yield* Effect.sync(() => tracer.flush());
          expect(submitted()).toBe(0);
          expect(yield* f.store.workerRunning).toBe(false);

          yield* spanIn(tracer, "polaris.rpc.sessions.send");
          yield* Effect.sync(() => tracer.flush());
          expect(yield* batch).toBe(2);
          yield* f.store.flush;
          const page = yield* f.store.list(SELF_CHECKOUT);
          expect(page.traces.map((trace) => [trace.root, trace.spans])).toEqual([
            ["polaris.rpc.sessions.send", 2],
          ]);
        })
      )
    );
  }));

test("a completed stream is OK, but a failing finalizer is an error", async () => {
  const tracer = new SelfTracer({ warn: () => {}, error: () => {} });
  const spans: SelfSpan[] = [];
  tracer.setSink((batch) => void spans.push(...batch));

  const values = await Effect.runPromise(
    Effect.gen(function* () {
      const pull = yield* Stream.toPull(Stream.make(1));
      const values = yield* pull;
      yield* pull.pipe(Effect.withSpan("finite.watch"), Effect.exit);

      return values;
    }).pipe(Effect.scoped, Effect.withTracer(tracer))
  );

  await Effect.runPromiseExit(
    Effect.failCause(
      Cause.combine(Cause.fail(Cause.Done()), Cause.die(new Error("close failed")))
    ).pipe(Effect.withSpan("broken.watch"), Effect.withTracer(tracer))
  );
  tracer.setSink(null);

  expect(values).toEqual([1]);
  expect(spans.find((span) => span.name === "finite.watch")).toMatchObject({
    status: "ok",
    statusMessage: "",
  });
  const broken = spans.find((span) => span.name === "broken.watch");

  expect(broken?.status).toBe("error");
  expect(broken?.statusMessage).toContain("close failed");
  expect(broken?.statusMessage).not.toContain("Cause/Done");
});

test("Self-Spans wait in memory until a batch fills", () => {
  const tracer = new SelfTracer({ warn: () => {}, error: () => {} });
  const batches: Array<ReadonlyArray<SelfSpan>> = [];
  tracer.setSink((spans) => void batches.push(spans));

  const traced = (name: string) =>
    Effect.runSync(Effect.void.pipe(Effect.withSpan(name), Effect.withTracer(tracer)));

  traced("first");
  expect(batches).toEqual([]);

  for (let i = 1; i < BATCH_SPANS; i++) traced(`span.${i}`);

  expect(batches.map((batch) => batch.length)).toEqual([BATCH_SPANS]);
  tracer.setSink(null);
});
