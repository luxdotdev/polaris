import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { RpcTest } from "effect/rpc";
import { TraceAvailability, TraceCompareRpcs, TraceComparison } from "@polaris/protocol";
import { TraceStore } from "../../traces/store.ts";
import { TraceSessions } from "../../traces/sessions.ts";
import { TraceCompareRpcsLive } from "../../traces/rpcs.ts";
import { TEST_SESSION } from "../../traces/testing.ts";
import {
  baseline,
  compareContext,
  turnSelector,
  withComparisons,
} from "../../traces/compare.testing.ts";
import { sessionTraceTools } from "../sessions/traces.ts";
import { unavailableSessions } from "../sessions/index.ts";
import { attachSessionTools, constellationTools } from "./index.ts";
import { fakeCommands } from "../testing.ts";
import { bindings } from "./data.testing.ts";
import { compareView } from "./compareFormat.ts";
import { traceTools } from "./traces.ts";

const contextSessions = {
  session: () => Effect.succeed(compareContext),
  workspace: () => Effect.succeed(compareContext),
  active: () => Effect.succeed(true),
  workspaceActive: () => Effect.succeed(true),
};

const toolsFor = (store: TraceStore["Service"]) => {
  const traces = sessionTraceTools(
    store,
    {
      setup: () =>
        Effect.succeed({
          availability: TraceAvailability.cases.Listening.make({}),
          endpoint: null,
          userExported: false,
        }),
    },
    contextSessions
  );

  return { ...unavailableSessions, traces };
};

test("MCP omitted a and real traces.compare RPC expose identical route facts from stored Turns", () =>
  withComparisons(async ({ store, ingest }) => {
    await ingest(1, [100, 120, 130]);
    await ingest(2, [800, 840, 900], { child: { name: "recalculate", ms: 700 } });
    const sessions = toolsFor(store);
    const tool = traceTools(TEST_SESSION, sessions).find((t) => t.name === "turn_compare")!;
    // Turn numbers are one-based: turnSelector(2) is Turn 3.
    const result = await tool.call({ b: { turn: 3 } });

    const rpcResult = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const rpc = yield* RpcTest.makeClient(TraceCompareRpcs);

          return yield* rpc["traces.compare"]({
            sessionId: TEST_SESSION,
            a: baseline,
            b: turnSelector(2),
          });
        })
      ).pipe(
        Effect.provide(TraceCompareRpcsLive),
        Effect.provide(Layer.succeed(TraceStore, store)),
        Effect.provide(Layer.succeed(TraceSessions, TraceSessions.of(contextSessions)))
      )
    );

    expect(result.structuredContent).toEqual(rpcResult);
    expect(result.content[0]!.text.split("\n")[0]).toBe(
      "POST /invoices p95 130 ms → 900 ms (6.9×); 1 route slower by 10% or more."
    );
    expect(result.content[0]!.text).toContain(
      "p50 120 ms → 840 ms  p95 130 ms → 900 ms  runs 3 → 3"
    );
    expect(result.content[0]!.text).toContain("slowest new span: handler");
    expect(result.content).toHaveLength(1);
    expect(rpcResult.routes[0]!.slowestNew).toMatchObject({ durationMs: 900, name: "handler" });
  }));

test("turn_compare takes a range of Turn numbers for b, alongside a Turn and omitted a (ENG-1238)", () =>
  withComparisons(async ({ store, ingest }) => {
    await ingest(0, [100, 120, 130]);
    await ingest(1, [800, 840]);
    await ingest(2, [900]);
    const tool = traceTools(TEST_SESSION, toolsFor(store)).find((t) => t.name === "turn_compare")!;
    const result = await tool.call({ b: { turns: [2, 3] } });

    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain(
      "p50 120 ms → 840 ms  p95 130 ms → 900 ms  runs 3 → 3"
    );
  }));

test("compare is read-only and callable on every Plain/Lead/Worker binding", () =>
  withComparisons(async ({ store, ingest }) => {
    await ingest(2, [840]);

    for (const binding of bindings) {
      const commands = fakeCommands().commands;
      attachSessionTools(commands, toolsFor(store));
      const tool = constellationTools(binding, commands).find((t) => t.name === "turn_compare")!;
      expect(tool.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
      const result = await tool.call({ b: { turn: 3 } });
      expect(result.content[0]!.text).toContain("no baseline  runs 0 → 1");
      expect(result.structuredContent).toMatchObject({
        routes: [{ before: { count: 0, p50Ms: null }, after: { count: 1, p50Ms: null } }],
      });
    }
  }));

test("turn_compare errors include input fixes, unknown Turns and unavailable services", () =>
  withComparisons(async ({ store }) => {
    const tool = traceTools(TEST_SESSION, toolsFor(store)).find((t) => t.name === "turn_compare")!;

    for (const input of [
      {},
      { b: { turn: 0 } },
      // The opaque selector it used to take is refused.
      { b: turnSelector(2) },
      { b: { turns: [3, 2] } },
      { b: { turn: 3 }, checkout: "/forged" },
    ]) {
      const result = await tool.call(input);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ code: "E-INPUT" });
      expect(result.content[0]!.text).toContain("Fix:");
    }

    const result = await tool.call({ a: { trace: "ffffffff" }, b: { trace: "eeeeeeee" } });

    expect(result.structuredContent).toMatchObject({ code: "E-TRACE-NOT-FOUND" });
    expect((await tool.call({ b: { turn: 99 } })).structuredContent).toMatchObject({
      code: "E-TRACE-NOT-FOUND",
      message: "Turn 99 isn't in this agent session.",
    });

    const unavailable = traceTools(TEST_SESSION, unavailableSessions).find(
      (t) => t.name === "turn_compare"
    )!;

    expect((await unavailable.call({ b: { turn: 3 } })).structuredContent).toMatchObject({
      code: "E-TRACE-UNAVAILABLE",
    });
  }));

test("compare caps long multi-route text and retains full structured rows and retrieval ids", () => {
  const comparison = TraceComparison.make({
    a: baseline,
    b: turnSelector(2),
    routes: Array.from({ length: 100 }, (_, i) => ({
      service: "ledger-api",
      route: `POST /route-${i}` + "x".repeat(2000),
      before: { count: 3, p50Ms: 120, p95Ms: 130 },
      after: { count: 3, p50Ms: 840, p95Ms: 900 },
    })),
  });

  const view = compareView(comparison);
  expect(view.text.length).toBeLessThanOrEqual(16000);
  expect(view.text).toContain("routes not shown; pass route to read one.");
  expect(view.text).toContain("chars omitted; full name in structuredContent");
  expect(view.data.routes).toHaveLength(100);
  expect(view.data.routes[0]!.route.length).toBeGreaterThan(2000);
});

// The boundary character occupies two UTF-16 units and must survive clipping intact.
test("finding P8-1: compare text never ends a clipped route name on a lone surrogate", () => {
  const route = `${"a".repeat(239)}\u{1F600}${"b".repeat(20)}`;

  const comparison = TraceComparison.make({
    a: baseline,
    b: turnSelector(2),
    routes: [
      {
        service: "ledger-api",
        route,
        before: { count: 0, p50Ms: null, p95Ms: null },
        after: { count: 1, p50Ms: null, p95Ms: null },
      },
    ],
  });

  const text = compareView(comparison).text;

  expect(text.isWellFormed()).toBe(true);
  expect(text).toContain(`${"a".repeat(239)}\u{1F600}`);
});

test("turn_compare leads with the most-regressed route even when it sorts last and the cap cuts the rest (ENG-1238)", () => {
  const flat = Array.from({ length: 100 }, (_, i) => ({
    service: "ledger-api",
    route: `GET /a-${i}` + "x".repeat(400),
    before: { count: 3, p50Ms: 100, p95Ms: 100 },
    after: { count: 3, p50Ms: 100, p95Ms: 101 },
  }));

  const comparison = TraceComparison.make({
    a: baseline,
    b: turnSelector(2),
    routes: [
      ...flat,
      {
        service: "ledger-api",
        route: "POST /zz-checkout",
        before: { count: 3, p50Ms: 100, p95Ms: 120 },
        after: { count: 3, p50Ms: 700, p95Ms: 840 },
      },
    ],
  });

  const lines = compareView(comparison).text.split("\n");

  expect(lines[0]).toBe(
    "POST /zz-checkout p95 120 ms → 840 ms (7×); 1 route slower by 10% or more."
  );
  expect(lines[2]).toStartWith("POST /zz-checkout");
  expect(lines.at(-1)).toMatch(/^… \d+ routes not shown; pass route to read one\.$/);
});

test("turn_compare's route narrows the comparison to matching routes (ENG-1238)", () =>
  withComparisons(async ({ store, ingest }) => {
    await ingest(1, [100, 120, 130]);
    await ingest(1, [100, 120, 130], { route: "GET /health" });
    await ingest(2, [800, 840, 900]);
    await ingest(2, [100, 120, 130], { route: "GET /health" });
    const tool = traceTools(TEST_SESSION, toolsFor(store)).find((t) => t.name === "turn_compare")!;
    const result = await tool.call({ a: { turn: 2 }, b: { turn: 3 }, route: "health" });

    expect(result.structuredContent).toMatchObject({ routes: [{ route: "GET /health" }] });
    expect(result.content[0]!.text.split("\n")[0]).toStartWith("No route is 10% slower or more");
  }));

test("turn_compare refuses a trace paired with a Turn or the default baseline, with a fix in its own forms (ENG-1238)", () =>
  withComparisons(async ({ store }) => {
    let compared = 0;
    const sessions = toolsFor(store);

    const traces = {
      ...sessions.traces,
      compare: (...args: Parameters<typeof sessions.traces.compare>) => {
        compared += 1;

        return sessions.traces.compare(...args);
      },
    };

    const tool = traceTools(TEST_SESSION, { ...sessions, traces }).find(
      (t) => t.name === "turn_compare"
    )!;

    for (const input of [
      { b: { trace: "4f1c9a2e" } },
      { a: { turn: 3 }, b: { trace: "4f1c9a2e" } },
    ]) {
      const result = await tool.call(input);

      expect(result.structuredContent).toMatchObject({
        code: "E-INPUT",
        fix: 'Pass {trace: "<id>"} as both a and b, or Turns as both: {turn: 12} or {turns: [10, 12]}; omit a only with a Turn b.',
      });
    }

    expect(compared).toBe(0);
  }));
