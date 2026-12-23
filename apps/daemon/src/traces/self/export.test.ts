/** The Daemon's Spans reach the real trace store only while Developer Mode is effectively on. */
import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { harnessEnv } from "../../harness/environment.ts";
import { developerMode as modeOf, makeTestDeveloperMode, observeSelfExport } from "./testing.ts";
import { TraceStore } from "../store.ts";
import { withTraceFixture } from "../testing.ts";
import { selfTraceExportFor } from "./export.ts";
import { SELF_CHECKOUT } from "./scope.ts";
import { VERSION } from "../../service/platform.ts";

const leased = modeOf({ leases: 1 });

test("Daemon Spans are stored as polaris-daemon Self-Traces only while Developer Mode is on, switching live", () =>
  withTraceFixture(async (f) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const developerMode = yield* makeTestDeveloperMode();
          const { tracer, transition, batch, store } = yield* observeSelfExport(f.store);
          yield* Layer.build(
            selfTraceExportFor(tracer).pipe(
              Layer.provide(Layer.merge(developerMode.layer, Layer.succeed(TraceStore, store)))
            )
          );

          const traced = (name: string) =>
            Effect.withSpan(Effect.withSpan(Effect.void, `${name}.child`), name).pipe(
              Effect.withTracer(tracer)
            );

          const roots = Effect.gen(function* () {
            yield* f.store.flush;
            const page = yield* f.store.list(SELF_CHECKOUT);

            return page.traces.map((trace) => [trace.root, trace.service, trace.spans]);
          });

          expect(yield* transition).toBe(false);

          yield* traced("while.off");
          expect(tracer.exporting).toBe(false);
          // Off, nothing wakes the lazy store worker.
          expect(yield* f.store.workerRunning).toBe(false);

          yield* developerMode.set(leased);
          expect(yield* transition).toBe(true);
          yield* traced("while.leased");
          yield* developerMode.set(modeOf());
          expect(yield* transition).toBe(false);
          expect(yield* batch).toBe(2);
          yield* traced("after.release");
          yield* developerMode.set(modeOf({ stored: true }));
          expect(yield* transition).toBe(true);
          yield* traced("while.stored");
          yield* Effect.sync(() => tracer.flush());
          expect(yield* batch).toBe(2);

          expect(yield* roots).toEqual([
            ["while.stored", "polaris-daemon", 2],
            ["while.leased", "polaris-daemon", 2],
          ]);
          // Self-Traces never join a checkout's own Traces.
          expect((yield* f.store.list(f.root)).total).toBe(0);

          // The build's version rides on the resource, so trace_compare can compare builds.
          const [newest] = (yield* f.store.list(SELF_CHECKOUT)).traces;
          const detail = yield* f.store.get(SELF_CHECKOUT, newest!.id);

          expect(detail.spans[0]!.resource).toEqual({
            "service.name": "polaris-daemon",
            "service.version": VERSION,
          });
        })
      )
    );
  }));

test("a Daemon exporting Self-Traces still launches Harnesses without trace context", () =>
  withTraceFixture(async (f) => {
    const source = { PATH: "/usr/bin", POLARIS_OTEL_ENDPOINT: "http://127.0.0.1:4319" };
    const off = harnessEnv(source);

    const on = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const developerMode = yield* makeTestDeveloperMode(leased);
          const { tracer, transition, store } = yield* observeSelfExport(f.store);
          yield* Layer.build(
            selfTraceExportFor(tracer).pipe(
              Layer.provide(Layer.merge(developerMode.layer, Layer.succeed(TraceStore, store)))
            )
          );
          expect(yield* transition).toBe(true);

          return yield* Effect.sync(() => harnessEnv(source)).pipe(
            Effect.withSpan("harness.launch"),
            Effect.withTracer(tracer)
          );
        })
      )
    );

    expect(on).toEqual(off);
    expect(
      Object.keys(on).filter((key) => /^(POLARIS_OTEL_|TRACEPARENT|TRACESTATE)/i.test(key))
    ).toEqual([]);
  }));
