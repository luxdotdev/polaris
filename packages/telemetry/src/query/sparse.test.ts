import { expect, test } from "bun:test";
import { Schema } from "effect";
import { createAxiomQuerySource } from "./axiom.ts";
import {
  createAxiomInternalQuerySource,
  createAxiomModelShareBySessionStart,
} from "./internalAxiom.ts";
import { createAxiomCrashesBy } from "./internalCrashes.ts";
import type { TelemetryFetcher } from "./types.ts";

const decodeBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ apl: Schema.String }))
);

// Check the operands, not the output names: a summarize can emit droppedFrames safely.
const bareFields = (apl: string): ReadonlyArray<string> => {
  const code = apl.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, "");
  const locals = new Set<string>();

  const keywords = new Set(
    "where extend expand mv summarize by and order asc desc limit project null _time".split(" ")
  );

  return code.split("\n").flatMap((stage) => {
    const operands = Array.from(stage.matchAll(/\b([a-zA-Z_]\w*(?:\.\w+)*)(?![\w.])/g));

    const missing = operands.flatMap(({ 0: field, index }) => {
      const next = stage.slice(index + field.length).trimStart();
      const root = field.split(".")[0] ?? field;

      return next.startsWith("(") || /^=(?!=)/.test(next) || keywords.has(field) || locals.has(root)
        ? []
        : [field];
    });

    for (const [, name] of stage.matchAll(/\b(\w+)\s*=(?!=)/g)) {
      if (name !== undefined) locals.add(name);
    }

    return missing;
  });
};

const filter = {
  rangeDays: 30,
  endTime: "2026-12-10T00:00:00Z",
  origin: "live",
  channel: "stable",
  processKind: "daemon",
  performanceClass: "mid",
  appVersion: "1.2.3",
  sessionStart: "interactive",
} as const;

test("all Axiom query shapes resolve Report fields even on a dataset with no custom columns", async () => {
  const fetch: TelemetryFetcher = async (_url, init) => {
    const { apl } = decodeBody(init.body);

    expect(bareFields(apl)).toEqual([]);
    expect(apl).not.toMatch(/["']hour["']/);

    return Response.json({ status: { isPartial: false }, tables: [] });
  };

  const config = { dataset: "empty", token: "synthetic", fetch };
  const { headline, ...queries } = createAxiomQuerySource(config);
  const internal = createAxiomInternalQuerySource(config);

  expect((await headline(filter)).turns).toBe(0);

  for (const read of Object.values(queries)) expect(await read(filter)).toEqual([]);

  for (const by of ["model", "harness", "performanceClass", "channel"] as const) {
    expect(await internal.latencyBy(filter, by)).toEqual([]);
  }

  for (const by of ["day", "channel", "performanceClass", "appVersion"] as const) {
    expect(await internal.budgetsBy(filter, by)).toEqual([]);
    expect(await internal.errorsBy(filter, by)).toEqual([]);
    expect(await internal.reportingHostsBy(filter, by)).toEqual([]);
  }

  expect(await createAxiomModelShareBySessionStart(config)(filter)).toEqual([]);
  expect(await createAxiomCrashesBy(config)(filter, "day")).toEqual([]);
  expect(await createAxiomCrashesBy(config)(filter, "channel")).toEqual([]);
});
