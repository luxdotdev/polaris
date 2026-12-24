import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { inspect } from "node:util";
import { PlanLimit, UsageStreamItem } from "@polaris/protocol";
import { Effect, Layer, Logger, Schema, Stream, Tracer } from "effect";
import { PlanLimitSink } from "../../services.ts";
import { lazyUsage } from "../../transport/lazyUsage.ts";
import { UsageIndex } from "../service.ts";
import { UsageSessions } from "../sessions.ts";
import {
  agyUsedIn,
  codexOutput,
  EMAIL,
  fakeSource,
  ORG,
  printJson,
  withSourcePath,
} from "./testing.ts";
import { publishFile } from "../../../../../tooling/test/publishFile.ts";

const known = PlanLimit.make({
  provider: "antigravity",
  account: null,
  source: "harness",
  harness: "antigravity",
  kind: "five-hour",
  scope: "Gemini Models",
  windowMinutes: 300,
  usedPercent: 50,
  status: "ok",
  resetsAt: null,
  observedAt: "2026-12-07T08:00:00Z",
  plan: null,
});

const sessions = Layer.succeed(UsageSessions, {
  history: Effect.succeed([]),
  current: Effect.succeed([]),
  activity: Stream.empty,
});

const unclassifiedPlan = "Preview Workspace";

const encodeFrame = Schema.encodeSync(Schema.fromJsonString(UsageStreamItem));

const observability = () => {
  const logs: Array<unknown> = [];
  const spans: Array<Tracer.NativeSpan> = [];
  const logger = Logger.layer([Logger.make((entry) => logs.push(entry.message))]);

  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);

      return span;
    },
  });

  return { logger, tracer, inspect: () => inspect({ logs, spans }, { depth: null }) };
};

test.skipIf(process.platform === "win32")(
  "the Usage watch sends persisted cache before the CLI, then publishes only classified labels and hashed identity",
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* withSourcePath;
          const dbPath = join(root, "usage.sqlite");
          const options = { dbPath, env: { HOME: root, CODEX_HOME: root } };
          const gate = join(root, "allow-refresh");
          const out = observability();
          fakeSource(
            root,
            "agy",
            `console.log(${JSON.stringify(`invalid JSON containing ${EMAIL}`)});`
          );
          fakeSource(
            root,
            "codexbar",
            `
      const { existsSync } = require("node:fs");
      while (!existsSync(${JSON.stringify(gate)})) await Bun.sleep(10);
      console.error(${JSON.stringify(`${EMAIL} ${ORG}`)});
      ${printJson(codexOutput(EMAIL, ORG, unclassifiedPlan))}
    `
          );
          yield* Effect.flatMap(PlanLimitSink, (sink) => sink.report(known)).pipe(
            Effect.provide(lazyUsage(options).pipe(Layer.provide(sessions)))
          );

          const reads = yield* Effect.gen(function* () {
            const index = yield* UsageIndex;
            let first = true;

            const frames = yield* index
              .changes(() => true)
              .pipe(
                Stream.filter((frame) => !UsageStreamItem.guards.PlanLimitRemoved(frame)),
                Stream.take(4),
                Stream.tap((frame) =>
                  Effect.sync(() => {
                    if (!first) return;
                    first = false;
                    expect(frame).toMatchObject({
                      limit: { provider: "antigravity", usedPercent: 50 },
                    });
                    publishFile(gate, "go");
                  })
                ),
                Stream.runCollect
              );

            const report = yield* index.query({
              from: known.observedAt,
              to: known.observedAt,
              harness: null,
              sessionId: null,
            });

            expect(report.codexbarFound).toBe(true);
            expect(yield* index.planLimits).toContainEqual(known);

            return frames;
          }).pipe(
            Effect.provide(
              lazyUsage(options, {
                env: agyUsedIn(root),
                fallbackDirs: [],
                codexBarSetting: Effect.succeed(null),
              }).pipe(Layer.provide(sessions))
            ),
            Effect.provide(out.logger),
            Effect.withTracer(out.tracer)
          );

          const codex = reads[1];

          if (codex === undefined || !UsageStreamItem.guards.PlanLimitChanged(codex)) {
            throw new Error("Expected a CodexBar Plan Limit");
          }

          expect(codex.limit).toMatchObject({ provider: "codex", source: "codexbar" });
          expect(codex.limit.account).toMatch(/^[a-f0-9]{64}$/);

          const wire = reads.map((frame) => encodeFrame(frame)).join("\n");
          using db = new Database(dbPath, { readonly: true });

          const stored = JSON.stringify({
            limits: db.query("SELECT * FROM plan_limits").all(),
            history: db.query("SELECT * FROM plan_limit_history").all(),
          });

          expect(stored).toContain(codex.limit.account ?? "missing-account");
          expect(out.inspect()).toContain("usage.planLimit");

          for (const boundary of [wire, stored, out.inspect()]) {
            expect(boundary).not.toContain(unclassifiedPlan);
            expect(boundary.toLowerCase()).not.toContain(EMAIL);
            expect(boundary.toLowerCase()).not.toContain(ORG.toLowerCase());
          }
        }).pipe(Effect.timeout("15 seconds"))
      )
    )
);
