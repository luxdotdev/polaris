import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { generateTelemetryFixtures } from "../fixtures.ts";
import { HISTOGRAM_SPECS } from "../histograms.ts";
import { isHourlyReport } from "../schema.ts";
import { createFixtureQuerySource } from "./fixtureSource.ts";
import { createFixtureInternalQuerySource } from "./internal.ts";
import { createAxiomInternalQuerySource } from "./internalAxiom.ts";
import type { TelemetryFetcher } from "./types.ts";

const decodeBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ apl: Schema.String }))
);

const END_HOUR = "2026-12-09T00:00:00Z";

const live = generateTelemetryFixtures({ seed: 3, days: 4, hosts: 10, endHour: END_HOUR });

const seed = generateTelemetryFixtures({
  seed: 4,
  days: 4,
  hosts: 6,
  endHour: END_HOUR,
  origin: "seed",
});

const reports = [...live, ...seed];

const window = { rangeDays: 7, endTime: END_HOUR } as const;

describe("origin and processKind filters", () => {
  test("origin keeps live and seeded Reports apart, and omitting it counts both", async () => {
    const source = createFixtureQuerySource(reports);

    const turns = async (origin?: "live" | "seed") =>
      (await source.headline(origin === undefined ? window : { ...window, origin })).turns;

    const [liveTurns, seedTurns, bothTurns] = await Promise.all([
      turns("live"),
      turns("seed"),
      turns(),
    ]);

    expect(liveTurns).toBeGreaterThan(0);
    expect(seedTurns).toBeGreaterThan(0);
    expect(bothTurns).toBe(liveTurns + seedTurns);
  });

  test("processKind narrows budgets to the Desktop App's Reports", async () => {
    const internal = createFixtureInternalQuerySource(reports);
    const clientReports = reports.filter((r) => isHourlyReport(r) && r.processKind === "client");

    const [all, clients] = await Promise.all([
      internal.budgetsBy(window, "channel"),
      internal.budgetsBy({ ...window, processKind: "client" }, "channel"),
    ]);

    const count = (rows: typeof all) => rows.reduce((sum, row) => sum + row.reports, 0);

    expect(count(clients)).toBe(clientReports.length);
    expect(count(all)).toBeGreaterThan(count(clients));
  });
});

describe("fixture internal queries", () => {
  test("latency histograms by channel add up to the same Turns as the whole", async () => {
    const internal = createFixtureInternalQuerySource(live);
    const rows = await internal.latencyBy(window, "channel");
    const headline = await createFixtureQuerySource(live).headline(window);

    expect(rows.reduce((sum, row) => sum + row.turns, 0)).toBe(headline.turns);

    for (const row of rows) {
      expect(row.turnDurationMs.length).toBe(HISTOGRAM_SPECS.turnDurationMs.bounds.length + 1);
    }
  });

  test("minHosts drops buckets seen on too few Hosts", async () => {
    const internal = createFixtureInternalQuerySource(live);
    const all = await internal.latencyBy(window, "model");
    const floored = await internal.latencyBy({ ...window, minHosts: 1000 }, "model");

    expect(all.length).toBeGreaterThan(0);
    expect(floored).toEqual([]);
  });

  test("errors and reporting Hosts break down by day", async () => {
    const internal = createFixtureInternalQuerySource(live);

    const [errors, hosts] = await Promise.all([
      internal.errorsBy(window, "day"),
      internal.reportingHostsBy(window, "day"),
    ]);

    const days = new Set(hosts.map((row) => row.bucket));

    expect(days.size).toBe(4);

    for (const row of errors) expect(days.has(row.bucket)).toBe(true);
  });
});

describe("Axiom internal queries", () => {
  const tabular = (fields: ReadonlyArray<string>, columns: ReadonlyArray<ReadonlyArray<unknown>>) =>
    Response.json({ tables: [{ fields: fields.map((name) => ({ name })), columns }] });

  test("sums each histogram bucket by index and reassembles the counts", async () => {
    const requests: Array<string> = [];
    const buckets = HISTOGRAM_SPECS.ttftMs.bounds.length + 1;

    const fetcher: TelemetryFetcher = async (_url, init) => {
      requests.push(decodeBody(init.body).apl);

      const names = ["bucket", "turns", "activeHosts"];
      const values: Array<ReadonlyArray<unknown>> = [["claude-opus-5-5"], [12], [3]];

      for (let i = 0; i < buckets; i += 1) {
        names.push(`ttftMs_${i}`);
        values.push([i]);
      }

      return tabular(names, values);
    };

    const source = createAxiomInternalQuerySource({ token: "t", dataset: "d", fetch: fetcher });
    const [row] = await source.latencyBy({ ...window, origin: "seed" }, "model");

    expect(row?.ttftMs).toEqual(Array.from({ length: buckets }, (_, i) => i));
    expect(row?.tokensPerSec.every((count) => count === 0)).toBe(true);

    const apl = requests[0] ?? "";

    expect(apl).toContain(`origin == "seed"`);
    expect(apl).toContain("ttftMs_0 = sum(tolong(usage.ttftMs.counts[0]))");
    expect(apl).toContain(`by bucket = tostring(usage.model)`);
  });

  test("an unknown error tag from Axiom is a failure, not a silent bucket", async () => {
    const fetcher: TelemetryFetcher = async () =>
      tabular(
        ["bucket", "tag", "totalCount", "affectedHosts"],
        [["stable"], ["made-up"], [1], [1]]
      );

    const source = createAxiomInternalQuerySource({ token: "t", dataset: "d", fetch: fetcher });

    const failed = await source.errorsBy(window, "channel").then(
      () => false,
      () => true
    );

    expect(failed).toBe(true);
  });
});
