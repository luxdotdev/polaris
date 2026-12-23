/** A settable Developer Mode for Self-Trace tests. */
import { DeveloperMode, type SelfSpan, type WorkspaceId } from "@polaris/protocol";
import { Effect, Layer, Queue, SubscriptionRef } from "effect";
import { DeveloperModeState } from "../../developerMode/service.ts";
import { TraceStore } from "../storeService.ts";
import { SelfTracer, type SelfTraceSink } from "./tracer.ts";

export const observeSelfExport = Effect.fnUntraced(function* (store: TraceStore["Service"]) {
  const transitions = yield* Queue.unbounded<boolean>();
  const batches = yield* Queue.unbounded<number>();
  let submitted = 0;

  class TestTracer extends SelfTracer {
    override setSink(sink: SelfTraceSink | null): void {
      super.setSink(sink);
      Queue.offerUnsafe(transitions, this.exporting);
    }
  }

  return {
    tracer: new TestTracer({ warn: () => {}, error: () => {} }),
    transition: Queue.take(transitions),
    batch: Queue.take(batches),
    submitted: () => submitted,
    store: TraceStore.of({
      ...store,
      ingest: (request) => {
        submitted++;

        return store.ingest(request).pipe(Effect.tap((count) => Queue.offer(batches, count)));
      },
    }),
  };
});

/** A valid Developer Mode: `effective` follows from the rest, as the Host derives it. */
export const developerMode = (
  options: {
    readonly stored?: boolean;
    readonly leases?: number;
    readonly fromSource?: boolean;
    readonly polarisWorkspaceId?: WorkspaceId | null;
  } = {}
) => {
  const stored = options.stored ?? false;
  const leases = options.leases ?? 0;
  const fromSource = options.fromSource ?? false;
  const polarisWorkspaceId = options.polarisWorkspaceId ?? null;

  return DeveloperMode.make({
    stored,
    leases,
    fromSource,
    effective: stored || leases > 0 || fromSource,
    polarisWorkspaceId,
    polarisWorkspaceSource: polarisWorkspaceId === null ? null : "remote",
  });
};

/** `set` publishes to every `changes` subscriber, as the live Layer does. */
export const makeTestDeveloperMode = Effect.fnUntraced(function* (
  initial: DeveloperMode = developerMode()
) {
  const ref = yield* SubscriptionRef.make(initial);

  const state = DeveloperModeState.of({
    current: SubscriptionRef.get(ref),
    changes: SubscriptionRef.changes(ref),
  });

  return {
    layer: Layer.succeed(DeveloperModeState, state),
    set: (mode: DeveloperMode) => SubscriptionRef.set(ref, mode),
  };
});

/** Runs `effect` and returns the Self-Spans that ended under it. */
export const spansOf = Effect.fnUntraced(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
  const tracer = new SelfTracer({ warn: () => {}, error: () => {} });
  const spans: Array<SelfSpan> = [];
  tracer.setSink((batch) => void spans.push(...batch));
  yield* effect.pipe(
    Effect.withTracer(tracer),
    Effect.ensuring(Effect.sync(() => tracer.setSink(null)))
  );

  return spans;
});
