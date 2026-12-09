import { expect, test } from "bun:test";
import { TelemetryInstallationId } from "@polaris/protocol";
import {
  generateTelemetryFixtures,
  isHourlyReport,
  type HourlyTelemetryReport,
} from "@polaris/telemetry";
import type { StoredCrash } from "@polaris/telemetry/query";
import { Schema } from "effect";
import { crashRatesByChannel } from "./crashes";
import { fixtureSources, sourcesFromEnv } from "./sources";
import { crashesView, regressionsView } from "./views";

const endTime = "2026-12-09T12:00:00Z";

const template = generateTelemetryFixtures({ seed: 42, days: 3, hosts: 4, endHour: endTime }).find(
  isHourlyReport
);

if (template === undefined) throw new Error("expected an hourly fixture");

const stable: HourlyTelemetryReport = {
  ...template,
  hour: "2026-12-07T11:00:00Z",
  channel: "stable",
  appVersion: "1.2.3",
  origin: "live",
  environment: { ...template.environment, performanceClass: "mid" },
  errors: [{ tag: "crash-uncaught", count: 20 }],
};

const nightly = {
  ...stable,
  channel: "nightly",
  installationId: TelemetryInstallationId.make("a".repeat(32)),
} as const;

const anotherNightly = { ...nightly, installationId: TelemetryInstallationId.make("b".repeat(32)) };

const older = {
  ...stable,
  hour: "2026-11-01T11:00:00Z",
  installationId: TelemetryInstallationId.make("c".repeat(32)),
};

const seed = {
  ...stable,
  origin: "seed",
  installationId: TelemetryInstallationId.make("d".repeat(32)),
} as const;

const crash = (report: HourlyTelemetryReport, reportId: string): StoredCrash => ({
  appVersion: report.appVersion,
  channel: report.channel,
  hour: report.hour,
  installationId: report.installationId,
  performanceClass: report.environment.performanceClass,
  processKind: report.processKind,
  tag: "crash-uncaught",
  reportId,
});

const filter = { rangeDays: 90, endTime, appVersion: "1.2.3", performanceClass: "mid" } as const;

const sources = fixtureSources(
  [stable, nightly, anotherNightly, seed, older, { ...stable, hour: "2026-12-08T11:00:00Z" }],
  [
    crash(stable, "stable/1"),
    crash(stable, "stable/1"),
    crash(nightly, "nightly/1"),
    crash(nightly, "nightly/2"),
    crash(nightly, "nightly/3"),
    { ...crash(nightly, "unmatched"), performanceClass: "low" },
    { ...crash(older, "expired"), tag: "crash-native-signal" },
  ]
);

test("standalone crash reports count once by report ID, separately from hourly errors", async () => {
  const { crashData, errors } = await crashesView(sources, filter);

  expect(crashData.rangeDays).toBe(30);
  expect(crashData.byDay).toEqual([
    { bucket: "2026-12-07", tag: "crash-uncaught", totalCount: 4, affectedHosts: 2 },
  ]);
  expect(crashRatesByChannel(crashData)).toEqual({
    stable: { reports: 1, installations: 1, rate: 100 },
    nightly: { reports: 3, installations: 2, rate: 150 },
  });
  expect(errors.reduce((sum, row) => sum + row.totalCount, 0)).toBe(120);
});

test("regressions compare rates for both channels and never use hourly crash-tag counts", async () => {
  const result = await regressionsView(sources, { ...filter, channel: "nightly" });

  expect(result.crashRate).toEqual({ stable: 100, nightly: 150, pct: 50 });
});

test("zero reports and missing denominator are different", async () => {
  const source = fixtureSources([stable], [crash(nightly, "crash-before-first-hourly-report")]);
  const result = await regressionsView(source, filter);

  expect(result.crashRate).toEqual({ stable: 0, nightly: null, pct: null });
  expect((await regressionsView(source, { ...filter, origin: "seed" })).crashStatus).toBe(
    "seed-only"
  );
});

const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ apl: Schema.String }))
);

test("standard Axiom config queries telemetry-crashes, and an unavailable query can recover", async () => {
  const seen: Array<string> = [];

  const source = sourcesFromEnv(
    {
      NODE_ENV: "production",
      TELEMETRY_AXIOM_DATASET: "report-test",
      TELEMETRY_AXIOM_QUERY_TOKEN: "crash-test",
    },
    async (_url, init) => {
      const { apl } = decodeRequest(init.body);

      seen.push(apl);

      if (seen.length === 1) return new Response(null, { status: 503 });

      return Response.json({
        status: { isPartial: false },
        tables: [
          {
            fields: [
              { name: "bucket" },
              { name: "tag" },
              { name: "totalCount" },
              { name: "affectedHosts" },
            ],
            columns: [["nightly"], ["crash-uncaught"], [3], [1]],
          },
        ],
      });
    }
  );

  if (source === null) throw new Error("configured source unexpectedly absent");

  const error = await source.crashesBy(filter, "channel").then(
    () => null,
    (error: Error) => error.message
  );

  expect(error).toContain("HTTP 503");
  expect(await source.crashesBy(filter, "channel")).toEqual([
    { bucket: "nightly", tag: "crash-uncaught", totalCount: 3, affectedHosts: 1 },
  ]);
  expect(seen).toHaveLength(2);
  expect(seen[0]).toStartWith('["telemetry-crashes"]');
});
