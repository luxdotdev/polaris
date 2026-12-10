import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { generateTelemetryFixtures } from "../fixtures.ts";
import { checkPlausible } from "../plausibility.ts";
import { decodeTelemetryReportJson } from "../schema.ts";
import { createAxiomQuerySource, queryApl } from "./axiom.ts";
import { createFixtureQuerySource } from "./fixtureSource.ts";
import { TelemetryQueryError, type TelemetryFetcher } from "./types.ts";

const END_HOUR = "2026-12-09T00:00:00Z";

describe("synthetic fixtures and fixture query source", () => {
  test("seeded generator is deterministic and every fixture round-trips and passes plausibility", () => {
    const a = generateTelemetryFixtures({ seed: 42, days: 5, hosts: 12, endHour: END_HOUR });
    const b = generateTelemetryFixtures({ seed: 42, days: 5, hosts: 12, endHour: END_HOUR });

    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(20);

    const endMs = Date.parse(END_HOUR);

    for (const report of a) {
      const decoded = decodeTelemetryReportJson(JSON.stringify(report));

      expect(decoded).toEqual(report);
      expect(checkPlausible(decoded, { now: endMs })).toEqual({ ok: true, violations: [] });
    }
  });

  test("fixture query source produces headline, model share, reach/preference, speed, budgets and funnel", async () => {
    const reports = generateTelemetryFixtures({
      seed: 1380,
      days: 30,
      hosts: 40,
      endHour: END_HOUR,
    });

    const source = createFixtureQuerySource(reports);

    const headline = await source.headline({ rangeDays: 7, endTime: END_HOUR });

    expect(headline.outputTokens).toBeGreaterThan(0);
    expect(headline.turns).toBeGreaterThan(0);
    expect(headline.activeHosts).toBeGreaterThan(0);
    expect(headline.previousOutputTokens).toBeGreaterThan(0);
    expect(headline.medianTokensPerSec).not.toBeNull();

    const unfilteredShare = await source.dailyModelShare({
      rangeDays: 30,
      endTime: END_HOUR,
      minHosts: 1,
    });

    const flooredShare = await source.dailyModelShare({
      rangeDays: 30,
      endTime: END_HOUR,
      minHosts: 25,
    });

    expect(unfilteredShare.length).toBeGreaterThan(0);
    expect(flooredShare.some((row) => row.model === "Other")).toBe(true);

    const rp = await source.reachAndPreference({ rangeDays: 7, endTime: END_HOUR, minHosts: 1 });

    expect(rp.length).toBeGreaterThan(0);

    for (const row of rp) {
      expect(row.reachShare).toBeGreaterThan(0);
      expect(row.reachShare).toBeLessThanOrEqual(1);
      expect(row.preferenceShare).toBeGreaterThanOrEqual(0);
      expect(row.preferenceShare).toBeLessThanOrEqual(1);
    }

    const speed = await source.modelSpeed({ rangeDays: 30, endTime: END_HOUR });

    expect(speed.length).toBeGreaterThan(0);
    expect(speed[0]?.medianTokensPerSec).not.toBeNull();

    const envMix = await source.environmentMix({ rangeDays: 30, endTime: END_HOUR });

    expect(envMix.some((row) => row.dimension === "os")).toBe(true);
    expect(envMix.some((row) => row.dimension === "performanceClass")).toBe(true);
    expect(envMix.some((row) => row.dimension === "harness")).toBe(true);

    const budgets = await source.performanceBudgets({ rangeDays: 7, endTime: END_HOUR });

    expect(budgets.length).toBeGreaterThan(0);

    const features = await source.featureAdoption({ rangeDays: 30, endTime: END_HOUR });

    expect(features.length).toBeGreaterThan(0);

    const funnel = await source.onboardingFunnel({ rangeDays: 30, endTime: END_HOUR });

    expect(funnel.map((f) => f.milestone)).toContain("installed");

    const reliability = await source.reliability({ rangeDays: 30, endTime: END_HOUR });

    expect(reliability.length).toBeGreaterThan(0);
  });
});

describe("Axiom APL query client", () => {
  test.each([
    undefined,
    { isPartial: true },
    { isPartial: false, continuationToken: "next" },
    { isPartial: false, isEstimate: true },
  ])("rejects non-final results with status %j", async (status) => {
    const fakeFetch: TelemetryFetcher = async () =>
      Response.json({ status, tables: [{ fields: [{ name: "n" }], columns: [[25]] }] });

    await Promise.resolve(
      expect(
        queryApl(
          { token: "fake", dataset: "ds", fetch: fakeFetch },
          { apl: '["ds"]' },
          Schema.Struct({ n: Schema.Number })
        )
      ).rejects.toBeInstanceOf(TelemetryQueryError)
    );
  });

  test("sends authenticated tabular APL request and decodes typed rows", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];

    const fakeFetch: TelemetryFetcher = async (url, init) => {
      calls.push({ url, init });

      return Response.json({
        status: { isPartial: false },
        tables: [
          {
            name: "0",
            fields: [
              { name: "feature", type: "string" },
              { name: "totalCount", type: "integer" },
              { name: "activeHosts", type: "integer" },
            ],
            columns: [
              ["orchestrator", "review"],
              [42, 19],
              [12, 8],
            ],
          },
        ],
      });
    };

    const source = createAxiomQuerySource({
      token: "xaat-test",
      dataset: "polaris-telemetry",
      orgId: "org-1",
      fetch: fakeFetch,
    });

    const rows = await source.featureAdoption({
      rangeDays: 7,
      endTime: END_HOUR,
      channel: "nightly",
      performanceClass: "high",
    });

    expect(rows).toEqual([
      { feature: "orchestrator", totalCount: 42, activeHosts: 12 },
      { feature: "review", totalCount: 19, activeHosts: 8 },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.axiom.co/v1/datasets/_apl?format=tabular");
    expect(calls[0]?.init.headers).toEqual({
      Authorization: "Bearer xaat-test",
      "Content-Type": "application/json",
      "X-Axiom-Org-Id": "org-1",
    });

    const { apl } = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Struct({ apl: Schema.String }))
    )(calls[0]?.init.body);

    expect(apl).toContain('column_ifexists("channel", "") == "nightly"');
  });

  test("uses the query endpoint on an explicitly configured edge domain", async () => {
    const domain = "eu-central-1.aws.edge.axiom.co";

    const fakeFetch: TelemetryFetcher = async (url) => {
      expect(url).toBe(`https://${domain}/v1/query/_apl?format=tabular`);

      return Response.json({ status: { isPartial: false }, tables: [] });
    };

    expect(
      await queryApl(
        { token: "fake", dataset: "ds", domain, fetch: fakeFetch },
        { apl: '["ds"]' },
        Schema.Struct({ n: Schema.Number })
      )
    ).toEqual([]);
  });

  test("rejects a table at the requested result cap, even if the status isn't partial", async () => {
    const fakeFetch: TelemetryFetcher = async () =>
      Response.json({
        status: { isPartial: false },
        tables: [{ fields: [{ name: "n" }], columns: [[1, 2]] }],
      });

    await Promise.resolve(
      expect(
        queryApl(
          { token: "fake", dataset: "ds", fetch: fakeFetch },
          { apl: '["ds"] | limit 2', rowLimit: 2 },
          Schema.Struct({ n: Schema.Number })
        )
      ).rejects.toThrow("result cap")
    );
  });

  test("rejects HTTP failures and schema-mismatched rows with TelemetryQueryError", async () => {
    const failingFetch: TelemetryFetcher = async () =>
      new Response("unauthorized", { status: 401 });

    await Promise.resolve(
      expect(
        queryApl(
          { token: "bad", dataset: "ds", fetch: failingFetch },
          { apl: '["ds"]' },
          Schema.Struct({ n: Schema.Number })
        )
      ).rejects.toBeInstanceOf(TelemetryQueryError)
    );

    const badRowFetch: TelemetryFetcher = async () =>
      Response.json({
        status: { isPartial: false },
        tables: [
          {
            fields: [{ name: "n" }],
            columns: [["not-a-number"]],
          },
        ],
      });

    await Promise.resolve(
      expect(
        queryApl(
          { token: "ok", dataset: "ds", fetch: badRowFetch },
          { apl: '["ds"]' },
          Schema.Struct({ n: Schema.Number })
        )
      ).rejects.toBeInstanceOf(TelemetryQueryError)
    );
  });
});
