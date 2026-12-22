import { TraceSummary } from "@polaris/protocol";
import { Effect, Schema, Stream } from "effect";
import { AT } from "../../engine/constellation.testing.ts";
import { TraceStore } from "../../traces/index.ts";
import { SELF_CHECKOUT } from "../../traces/self/scope.ts";

export const traceStoreWithSelfSpan = (root: string) => {
  const unused = () => Effect.die("Unexpected TraceStore operation in the Self-Traces fixture");

  const summary = Schema.decodeUnknownSync(TraceSummary)({
    id: "a".repeat(32),
    root,
    rootSpanId: "b".repeat(16),
    service: "daemon",
    startedAt: AT,
    startTimeUnixNano: `${Date.parse(AT)}000000`,
    durationMs: 1,
    spans: 1,
    services: ["daemon"],
    errors: 0,
    status: "ok",
    turn: null,
    sessionId: null,
    linked: false,
    partial: false,
  });

  return TraceStore.of({
    ingest: unused,
    compare: unused,
    list: unused,
    view: unused,
    toolList: (checkout) =>
      checkout === SELF_CHECKOUT
        ? Effect.succeed({ traces: [summary], total: 1, history: {}, errors: {} })
        : unused(),
    toolSpan: unused,
    stats: unused,
    capture: unused,
    errors: unused,
    spanCompare: unused,
    overlapping: unused,
    get: unused,
    span: unused,
    history: unused,
    link: unused,
    watch: () => Stream.die("Unexpected TraceStore watch"),
    changes: unused(),
    flush: unused(),
    notify: unused(),
    workerRunning: Effect.succeed(false),
  });
};
